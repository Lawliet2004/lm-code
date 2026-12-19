//! Codex (OpenAI) provider driver.
//!
//! Matches T3 Code's Codex architecture:
//! - Live `codex app-server` JSON-RPC 2.0 discovery (`model/list`, `account/read`)
//! - Native persistent-protocol streaming turns (`thread/start`, `thread/resume`,
//!   `turn/start`, `turn/interrupt`)
//! - Shadow home symlink overlay (`shadow_home_path`) isolating `auth.json` and
//!   `models_cache.json` per instance while sharing sessions/skills/plugins
//! - Zero hardcoded model lists.

use super::native::{input, require_model, Rpc, Turn};
use crate::provider_hub::{
    process::{
        extract_content_text, non_empty_str, probe_cli_version, resolve_binary,
        DEFAULT_PROBE_TIMEOUT,
    },
    registry::{
        BoxFuture, DriverAuthCommand, DriverProbeOutput, NativeTurnContext, ProtocolTurnResult,
        ProviderDriver,
    },
    shadow_home::{materialize_codex_shadow_home, resolve_codex_home_layout},
    types::{
        CliInvocation, DriverDescriptor, DriverEnvFieldDescriptor, DriverFieldDescriptor,
        ProviderAuthStatus, ProviderDriverKind, ProviderInstanceConfig, ProviderModelInfo,
    },
};
use serde_json::{json, Value};
use std::{collections::HashSet, path::Path, time::Duration};
use tokio::process::Command;

pub struct CodexDriver;

const AUTH_ENV: &[&str] = &["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"];

/// Resolve automatic selection once per app launch. All operations use the
/// same executable, including login, discovery, new turns and session resume.
/// Only the per-operation copy is changed, never the saved path.
pub(crate) async fn select_cli(instance: &mut ProviderInstanceConfig) {
    if instance.driver != ProviderDriverKind::Codex || !instance.binary_path.trim().is_empty() {
        return;
    }
    let bundled = [
        "/usr/lib/chatgpt/resources/codex",
        "/Applications/ChatGPT.app/Contents/Resources/codex",
        "/Applications/Codex.app/Contents/Resources/codex",
    ]
    .into_iter()
    .map(Path::new)
    .find(|path| super::super::process::is_executable_file(path));
    let Some(bundled) = bundled else {
        return;
    };
    if let Some(installed) = resolve_binary(Some("codex"), "") {
        if installed == bundled {
            return;
        }
        static USE_BUNDLED: tokio::sync::OnceCell<bool> = tokio::sync::OnceCell::const_new();
        let newer = USE_BUNDLED
            .get_or_init(|| async {
                let (cli, app) = tokio::join!(
                    probe_cli_version(&installed, &[], &[]),
                    probe_cli_version(bundled, &[], &[])
                );
                version_parts(app.as_deref().ok()) > version_parts(cli.as_deref().ok())
            })
            .await;
        if !newer {
            return;
        }
    }
    instance.binary_path = bundled.to_string_lossy().into_owned();
}

fn version_parts(version: Option<&str>) -> Option<[u32; 3]> {
    let mut parts = version?.split('-').next()?.split('.');
    Some([
        parts.next()?.parse().ok()?,
        parts.next()?.parse().ok()?,
        parts.next().unwrap_or("0").parse().ok()?,
    ])
}

fn inherited_codex_home(resolved_env: &[(String, String)]) -> Option<String> {
    resolved_env
        .iter()
        .rev()
        .find(|(k, _)| k == "CODEX_HOME")
        .map(|(_, v)| v.clone())
        .or_else(|| std::env::var("CODEX_HOME").ok())
}

fn build_codex_env(
    instance: &ProviderInstanceConfig,
    resolved_env: &[(String, String)],
) -> Vec<(String, String)> {
    let mut env = resolved_env.to_vec();
    let layout = resolve_codex_home_layout(
        &instance.home_path,
        &instance.shadow_home_path,
        inherited_codex_home(resolved_env).as_deref(),
    );
    if let Some(effective) = layout.effective_home {
        env.retain(|(k, _)| k != "CODEX_HOME");
        env.push((
            "CODEX_HOME".into(),
            effective.to_string_lossy().into_owned(),
        ));
    }
    env
}

/// Parse `codex app-server` `model/list` into dynamic models.
pub fn parse_codex_app_server_models(result: &Value) -> Vec<ProviderModelInfo> {
    let list = result
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| result.get("models").and_then(Value::as_array))
        .or_else(|| result.as_array());
    let Some(items) = list else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for item in items {
        let id = non_empty_str(item.get("id"))
            .or_else(|| non_empty_str(item.get("model")))
            .or_else(|| non_empty_str(item.get("slug")));
        let Some(id) = id else {
            continue;
        };
        if item["hidden"] == true || !seen.insert(id.clone()) {
            continue;
        }
        let name = non_empty_str(item.get("displayName"))
            .or_else(|| non_empty_str(item.get("display_name")))
            .or_else(|| non_empty_str(item.get("name")))
            .unwrap_or_else(|| id.clone());
        let description = non_empty_str(item.get("description")).unwrap_or_default();
        let is_default = item
            .get("isDefault")
            .or_else(|| item.get("is_default"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let default_effort = non_empty_str(item.get("defaultReasoningEffort"))
            .or_else(|| non_empty_str(item.get("default_reasoning_level")));
        let supported_efforts = item
            .get("supportedReasoningEfforts")
            .or_else(|| item.get("supported_reasoning_levels"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|entry| {
                        entry
                            .as_str()
                            .map(str::to_owned)
                            .or_else(|| non_empty_str(entry.get("reasoningEffort")))
                            .or_else(|| non_empty_str(entry.get("effort")))
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();

        out.push(ProviderModelInfo {
            id,
            name,
            description,
            is_default,
            is_custom: false,
            hidden: false,
            supported_efforts,
            default_effort,
        });
    }
    out
}

/// Parse `codex app-server` `account/read` into structured `ProviderAuthStatus`.
pub fn parse_codex_account_read(result: &Value) -> ProviderAuthStatus {
    let Some(account) = result.get("account").filter(|v| !v.is_null()) else {
        return ProviderAuthStatus {
            status: "unauthenticated".into(),
            usage_label: None,
            email: None,
            plan_label: None,
            method: None,
            hint: "Sign in with ChatGPT or an OpenAI API key.".into(),
        };
    };
    let kind = non_empty_str(account.get("type")).unwrap_or_default();
    let email = non_empty_str(account.get("email"));
    let plan =
        non_empty_str(account.get("planType")).or_else(|| non_empty_str(account.get("plan_type")));

    let plan_label = match plan.as_deref().map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("free") => "ChatGPT Free".to_string(),
        Some("plus") => "ChatGPT Plus".to_string(),
        Some("pro") => "ChatGPT Pro".to_string(),
        Some("team") => "ChatGPT Team".to_string(),
        Some("enterprise") => "ChatGPT Enterprise".to_string(),
        _ if kind.eq_ignore_ascii_case("chatgpt") => "ChatGPT Subscription".to_string(),
        _ if kind.eq_ignore_ascii_case("apikey") || kind.eq_ignore_ascii_case("api_key") => {
            "OpenAI API Key".to_string()
        }
        _ => "ChatGPT account".to_string(),
    };

    ProviderAuthStatus {
        status: "authenticated".into(),
        usage_label: None,
        email,
        plan_label: Some(plan_label.clone()),
        method: (!kind.is_empty()).then_some(kind),
        hint: plan_label,
    }
}

/// Every page is read on this profile's authenticated connection. Never use a
/// local cache or accept a partial catalog if pagination stalls.
async fn live_models(rpc: &mut Rpc) -> Result<Vec<ProviderModelInfo>, String> {
    let mut params = json!({"includeHidden":false});
    let mut cursors = HashSet::new();
    let mut ids = HashSet::new();
    let mut models = Vec::new();
    loop {
        let page = rpc.call("model/list", params.clone()).await?;
        models.extend(
            parse_codex_app_server_models(&page)
                .into_iter()
                .filter(|m| ids.insert(m.id.clone())),
        );
        let Some(next) = page["nextCursor"].as_str().filter(|s| !s.is_empty()) else {
            return Ok(models);
        };
        if !cursors.insert(next.to_owned()) || cursors.len() > 100 {
            return Err("ChatGPT returned an invalid model list cursor.".into());
        }
        params["cursor"] = json!(next);
    }
}

/// Only label windows the app-server actually returned. Plan duration and
/// usage are account data and can vary independently of the plan name.
fn usage_label(response: &Value) -> Option<String> {
    let limits = response
        .pointer("/rateLimitsByLimitId/codex")
        .filter(|v| v.is_object())
        .or_else(|| response.get("rateLimits"))?;
    let labels = [("primary", "Primary"), ("secondary", "Secondary")]
        .into_iter()
        .filter_map(|(window, fallback)| {
            let limit = limits.get(window)?;
            let used = limit.get("usedPercent")?.as_u64()?;
            let period = match limit.get("windowDurationMins").and_then(Value::as_u64) {
                None | Some(0) => fallback.to_owned(),
                Some(n) if n % 1440 == 0 => format!("{}d", n / 1440),
                Some(n) if n % 60 == 0 => format!("{}h", n / 60),
                Some(n) => format!("{n}m"),
            };
            Some(format!("{period} {used}% used"))
        })
        .collect::<Vec<_>>();
    (!labels.is_empty()).then(|| labels.join(" · "))
}

async fn probe_codex_app_server(
    executable: &Path,
    env: &[(String, String)],
    launch_args: &[String],
) -> Result<(Option<String>, ProviderAuthStatus, Vec<ProviderModelInfo>), String> {
    let mut cmd = Command::new(executable);
    cmd.args(["app-server", "-c", "thread_unload_delay_secs=0"])
        .args(launch_args);
    for key in AUTH_ENV {
        cmd.env_remove(key);
    }
    cmd.envs(env.iter().map(|(k, v)| (k, v)));
    let mut rpc = Rpc::spawn(cmd, "ChatGPT")?;
    let probe = async {
        let init = rpc.call("initialize", json!({
            "clientInfo": {"name":"lm-code", "title":"LM Code", "version":env!("CARGO_PKG_VERSION")},
            "capabilities": {"experimentalApi":true}
        })).await?;
        let version = init["userAgent"]
            .as_str()
            .and_then(|ua| ua.split('/').nth(1)?.split_whitespace().next())
            .map(str::to_owned);
        rpc.send(json!({"jsonrpc":"2.0", "method":"initialized", "params":{}}))
            .await?;
        let account = rpc.call("account/read", json!({})).await?;
        let auth = parse_codex_account_read(&account);
        let mut models = Vec::new();
        if auth.is_authenticated() {
            models = live_models(&mut rpc).await?;
        }
        Ok((version, auth, models))
    };
    let mut result = tokio::time::timeout(DEFAULT_PROBE_TIMEOUT, probe).await;
    // Optional usage data must never invalidate a completed account check.
    if let Ok(Ok((_, auth, _))) = &mut result {
        if auth.is_authenticated() && auth.method.as_deref() == Some("chatgpt") {
            if let Ok(Ok(limits)) = tokio::time::timeout(
                Duration::from_secs(2),
                rpc.call("account/rateLimits/read", json!({})),
            )
            .await
            {
                auth.usage_label = usage_label(&limits);
            }
        }
    }
    rpc.stop().await;
    result.map_err(|_| "ChatGPT account check timed out.".to_string())?
}

pub(crate) fn thread_policy(mode: &str) -> (&'static str, &'static str) {
    match mode {
        "plan" | "read-only" => ("never", "read-only"),
        "full-auto" | "danger-full-access" | "bypassPermissions" => ("never", "danger-full-access"),
        "auto-edit" | "workspace-write" | "accept-edits" | "acceptEdits" | "auto" => {
            ("never", "workspace-write")
        }
        _ => ("on-request", "workspace-write"),
    }
}

pub(crate) async fn initialize(rpc: &mut Rpc) -> Result<(), String> {
    rpc.call(
        "initialize",
        json!({
            "clientInfo":{"name":"lm-code","title":"LM Code","version":env!("CARGO_PKG_VERSION")},
            "capabilities":{"experimentalApi":true}
        }),
    )
    .await?;
    rpc.send(json!({"jsonrpc":"2.0","method":"initialized","params":{}}))
        .await?;
    Ok(())
}

// Thread totals include previous turns. Only charge the last request,
// ignoring repeated snapshots of the same cumulative total.
fn request_usage(
    tokens: &Value,
    last_total: &mut Option<u64>,
) -> Option<crate::inference::InferenceUsage> {
    let total = tokens["total"]["totalTokens"].as_u64();
    if total.is_some() && *last_total == total {
        return None;
    }
    let last = &tokens["last"];
    let mut usage = crate::inference::InferenceUsage::default();
    usage.input_tokens = last["inputTokens"].as_u64();
    usage.cached_tokens = last["cachedInputTokens"].as_u64();
    usage.output_tokens = last["outputTokens"].as_u64();
    if !usage.reported() {
        return None;
    }
    *last_total = total;
    Some(usage)
}

async fn run_codex_app_server_turn(
    ctx: NativeTurnContext<'_>,
) -> Result<ProtocolTurnResult, String> {
    let input = input(&ctx)?;
    let mut rpc = Rpc::launch(&ctx)?;
    initialize(&mut rpc).await?;

    if let Some(model) = ctx.model {
        let account = rpc.call("account/read", json!({})).await?;
        if !parse_codex_account_read(&account).is_authenticated() {
            return Err("Sign in to ChatGPT to use this account.".into());
        }
        let models = tokio::time::timeout(DEFAULT_PROBE_TIMEOUT, live_models(&mut rpc))
            .await
            .map_err(|_| "ChatGPT model discovery timed out.".to_string())??;
        require_model(model, &models, &ctx.instance.hidden_models)?;
    }
    let (approval, sandbox) = thread_policy(ctx.approval_mode);
    let mut params = json!({"cwd":ctx.cwd,"approvalPolicy":approval,"approvalsReviewer":"user","sandbox":sandbox,"model":ctx.model});
    let thread = if let Some(saved) = ctx.resume_session_id {
        params["threadId"] = json!(saved);
        params["excludeTurns"] = json!(true);
        rpc.call("thread/resume", params).await.map_err(|err| {
            format!("{err} Start a new chat or clear this account’s saved session to start fresh.")
        })?
    } else {
        rpc.call("thread/start", params).await?
    };
    let id =
        non_empty_str(thread.pointer("/thread/id")).ok_or("ChatGPT did not return a thread ID.")?;
    let mut turn = Turn::new(ctx, id.clone())?;
    let start_id=rpc.request("turn/start",json!({
        "threadId":id,"input":input,"cwd":turn.ctx.cwd,"model":turn.ctx.model,"effort":turn.ctx.effort,
        "approvalPolicy":approval,"approvalsReviewer":"user"
    })).await?;
    let mut turn_id = None;
    let mut last_total = None;
    let mut current_message = None;
    loop {
        if turn.result.cancelled || *turn.ctx.cancellation.borrow() {
            turn.result.cancelled = true;
            if let Some(tid) = turn_id {
                let _ = rpc
                    .request("turn/interrupt", json!({"threadId":id,"turnId":tid}))
                    .await;
            }
            break;
        }
        let msg = tokio::select! {
            biased;
            _=turn.ctx.cancellation.changed()=>{turn.result.cancelled=true;continue;},
            result=rpc.next()=>match result {
                Ok(msg)=>msg,
                Err(e)=>{turn.result.error=Some(e);break;}
            },
        };
        let method = msg["method"].as_str().unwrap_or_default();
        let params = &msg["params"];
        if method.is_empty() && msg["id"] == start_id {
            if msg.get("error").is_some() {
                turn.result.error = Some(
                    non_empty_str(msg.pointer("/error/message"))
                        .unwrap_or_else(|| "ChatGPT rejected this turn.".into()),
                );
                break;
            }
            turn_id = non_empty_str(msg.pointer("/result/turn/id"));
            continue;
        }
        if params["threadId"].as_str().is_some_and(|s| s != id) {
            if let Some(key) = msg.get("id") {
                rpc.unsupported(key).await?;
            }
            continue;
        }
        if let Some(key) = msg.get("id") {
            let result = match method {
                "item/commandExecution/requestApproval"
                | "item/fileChange/requestApproval"
                | "item/permissions/requestApproval" => {
                    let item = params["itemId"].as_str().unwrap_or("approval");
                    let name = method.split('/').nth(1).unwrap_or("approval");
                    let allowed = turn.approve(item, name, params).await?;
                    if name == "permissions" {
                        let permissions = if allowed {
                            params["permissions"].clone()
                        } else {
                            json!({})
                        };
                        json!({"permissions":permissions,"scope":"turn"})
                    } else {
                        json!({"decision":if allowed{"accept"}else{"decline"}})
                    }
                }
                "item/tool/requestUserInput" => {
                    codex_questions(&mut turn, &params["questions"]).await?
                }
                _ => {
                    rpc.unsupported(key).await?;
                    continue;
                }
            };
            rpc.send(json!({"jsonrpc":"2.0","id":key,"result":result}))
                .await?;
            continue;
        }
        match method {
            "turn/started" => turn_id = non_empty_str(params.pointer("/turn/id")),
            "item/agentMessage/delta" | "item/plan/delta" => {
                let item = non_empty_str(params.get("itemId"));
                if current_message != item && !turn.result.answer.is_empty() {
                    turn.delta("\n\n", false);
                }
                current_message = item;
                turn.delta(params["delta"].as_str().unwrap_or_default(), false);
            }
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                turn.delta(params["delta"].as_str().unwrap_or_default(), true)
            }
            "item/started" | "item/completed" => {
                let item = &params["item"];
                let Some(call) = item["id"].as_str() else {
                    continue;
                };
                let kind = item["type"].as_str().unwrap_or_default();
                let finished = method == "item/completed";
                if matches!(kind, "agentMessage" | "plan")
                    && finished
                    && current_message.as_deref() != Some(call)
                {
                    if let Some(text) = non_empty_str(item.get("text")) {
                        if !turn.result.answer.is_empty() {
                            turn.delta("\n\n", false);
                        }
                        turn.delta(&text, false);
                        current_message = Some(call.into());
                    }
                } else if matches!(
                    kind,
                    "commandExecution"
                        | "fileChange"
                        | "mcpToolCall"
                        | "webSearch"
                        | "dynamicToolCall"
                        | "collabAgentToolCall"
                        | "imageView"
                ) {
                    let mut args = item.clone();
                    for field in ["aggregatedOutput", "result", "results", "contentItems"] {
                        args.as_object_mut().unwrap().remove(field);
                    }
                    turn.start(call, kind, non_empty_str(item.get("command")), args);
                    if finished {
                        let output = item["aggregatedOutput"]
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| {
                                extract_content_text(item.pointer("/result/content"))
                            });
                        turn.output(call, &output, true);
                        let exit = item["exitCode"].as_i64().map(|n| n as i32);
                        let error = non_empty_str(item.pointer("/error/message")).or_else(|| {
                            match item["status"].as_str() {
                                Some(status @ ("failed" | "declined" | "cancelled")) => {
                                    Some(format!("{kind} {status}."))
                                }
                                _ => None,
                            }
                        });
                        let mut data = json!({"durationMs":item["durationMs"]});
                        if kind == "webSearch" {
                            data["sources"] = item["results"].clone();
                            data["query"] = item["query"].clone();
                        }
                        if item["status"] == "declined" {
                            turn.deny(call, kind, item);
                        }
                        if kind == "fileChange" && error.is_none() {
                            data["changes"] = item["changes"].clone();
                        }
                        turn.finish(call, exit, error, data);
                    }
                }
            }
            "item/commandExecution/outputDelta" => {
                if let (Some(call), Some(text)) =
                    (params["itemId"].as_str(), params["delta"].as_str())
                {
                    turn.output(call, text, false);
                }
            }
            "thread/tokenUsage/updated" => {
                if matches!((turn_id.as_deref(), params["turnId"].as_str()), (Some(a), Some(b)) if a != b)
                {
                    continue;
                }
                if let Some(usage) = request_usage(&params["tokenUsage"], &mut last_total) {
                    turn.result.usage.push(usage);
                }
            }
            "turn/completed" => {
                match params.pointer("/turn/status").and_then(Value::as_str) {
                    Some("completed") => {}
                    Some("interrupted") => turn.result.cancelled = true,
                    _ => {
                        turn.result.error = Some(
                            non_empty_str(params.pointer("/turn/error/message"))
                                .unwrap_or_else(|| "ChatGPT turn failed.".into()),
                        )
                    }
                }
                break;
            }
            "error" if params["willRetry"] != true => {
                turn.result.error = Some(
                    non_empty_str(params.pointer("/error/message"))
                        .or_else(|| non_empty_str(params.get("message")))
                        .unwrap_or_else(|| "The ChatGPT connection failed.".into()),
                );
                break;
            }
            _ => {}
        }
    }
    rpc.stop().await;
    Ok(turn.complete())
}

async fn codex_questions(turn: &mut Turn<'_>, questions: &Value) -> Result<Value, String> {
    let mut answers = json!({});
    for question in questions.as_array().into_iter().flatten() {
        let (Some(key), Some(text)) = (question["id"].as_str(), question["question"].as_str())
        else {
            continue;
        };
        if question["isSecret"] == true || *turn.ctx.cancellation.borrow() {
            continue;
        }
        let options: Vec<_> = question["options"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|o| o["label"].as_str())
            .collect();
        let ctx = &mut turn.ctx;
        let (id, decision) = ctx.state.ask_user.request_choice()?;
        let _guard = ctx.state.ask_user.guard(&id);
        let prompt = json!({"kind":"ask_user","id":id,"connector":"ChatGPT","name":"ask_user","arguments":{"question":text,"options":options}});
        ctx.channel
            .send(crate::chat::ChatEvent::progress(
                &ctx.run.id,
                "external_tool",
                ctx.assistant_id,
                "Awaiting answer",
                Some(prompt),
            ))
            .map_err(|e| e.to_string())?;
        let answer = tokio::select! {
            _=ctx.cancellation.changed()=>None,
            result=tokio::time::timeout(crate::approval::CHOICE_WAIT,decision)=>result.ok().and_then(Result::ok).flatten(),
        };
        let _ = ctx.channel.send(crate::chat::ChatEvent::progress(
            &ctx.run.id,
            "external_tool",
            ctx.assistant_id,
            "Question closed",
            Some(json!({"id":id,"closed":true})),
        ));
        if let Some(choice) = answer {
            answers[key] = json!({"answers":[choice]});
        }
    }
    Ok(json!({"answers":answers}))
}

impl ProviderDriver for CodexDriver {
    fn kind(&self) -> ProviderDriverKind {
        ProviderDriverKind::Codex
    }

    fn descriptor(&self) -> DriverDescriptor {
        DriverDescriptor {
            kind: ProviderDriverKind::Codex,
            display_name: "ChatGPT".into(),
            short_description: "Sign in with ChatGPT through the official `codex` CLI.".into(),
            protocol_label: "App Server".into(),
            default_binary: "codex".into(),
            default_home_dir: "~/.codex".into(),
            supports_multiple_instances: true,
            supports_shadow_home: true,
            supports_in_app_auth: true,
            featured: true,
            safety_note: "Connects to the official `codex` CLI over App Server (`codex app-server`) using your own ChatGPT/OpenAI login or API key. Never spoofs client IDs, user-agents or OAuth apps, and never reads tokens from other apps.".into(),
            runtime_fields: vec![
                DriverFieldDescriptor {
                    key: "binaryPath".into(),
                    label: "Binary path".into(),
                    description: "Path to the `codex` executable for this account.".into(),
                    placeholder: "codex".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "homePath".into(),
                    label: "CODEX_HOME path".into(),
                    description: "Directory for this account’s settings and credentials.".into(),
                    placeholder: "~/.codex".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "shadowHomePath".into(),
                    label: "Shadow home path".into(),
                    description: "Keeps auth.json separate while sharing state from CODEX_HOME.".into(),
                    placeholder: "~/.codex-t3/personal".into(),
                    control: "path".into(),
                    options: Vec::new(),
                },
                DriverFieldDescriptor {
                    key: "launchArgs".into(),
                    label: "Launch arguments".into(),
                    description: "Additional CLI arguments passed to codex app-server on session start.".into(),
                    placeholder: "Optional".into(),
                    control: "args".into(),
                    options: Vec::new(),
                },
            ],
            env_fields: vec![
                DriverEnvFieldDescriptor {
                    name: "OPENAI_API_KEY".into(),
                    label: "OpenAI API key".into(),
                    description: "Optional. Overrides ChatGPT browser login for this instance.".into(),
                    placeholder: "sk-...".into(),
                    sensitive: true,
                },
                DriverEnvFieldDescriptor {
                    name: "OPENAI_BASE_URL".into(),
                    label: "OpenAI Base URL".into(),
                    description: "Optional custom OpenAI-compatible API endpoint.".into(),
                    placeholder: "https://api.openai.com/v1".into(),
                    sensitive: false,
                },
            ],
        }
    }

    fn prepare_runtime(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<(), String> {
        let layout = resolve_codex_home_layout(
            &instance.home_path,
            &instance.shadow_home_path,
            inherited_codex_home(resolved_env).as_deref(),
        );
        if let Some(home) = &layout.effective_home {
            crate::provider_hub::process::prepare_account_dir(home)?;
        }
        materialize_codex_shadow_home(&layout)
    }

    fn probe<'a>(
        &'a self,
        instance: &'a ProviderInstanceConfig,
        resolved_env: &'a [(String, String)],
        _probe_cwd: &'a Path,
    ) -> BoxFuture<'a, DriverProbeOutput> {
        Box::pin(async move {
            let mut out = DriverProbeOutput {
                supported_modes: vec![
                    "default".into(),
                    "plan".into(),
                    "auto-edit".into(),
                    "full-auto".into(),
                ],
                ..Default::default()
            };
            if !instance.enabled {
                out.auth = ProviderAuthStatus {
                    status: "unknown".into(),
                    hint: "Disabled in Providers settings.".into(),
                    ..Default::default()
                };
                return out;
            }
            let env = build_codex_env(instance, resolved_env);
            let resolved = resolve_binary(Some("codex"), &instance.binary_path);
            out.installed = resolved.is_some();
            out.resolved_path = resolved.clone();

            let Some(bin) = resolved else {
                out.auth = ProviderAuthStatus {
                    status: "not_installed".into(),
                    hint: "Install the `codex` CLI or set its path.".into(),
                    ..Default::default()
                };
                return out;
            };

            if let Err(err) = self.prepare_runtime(instance, resolved_env) {
                out.auth.hint = err.clone();
                out.error = Some(err);
                return out;
            }
            match probe_codex_app_server(&bin, &env, &instance.launch_args).await {
                Ok((ver, auth, models)) => {
                    out.version = ver;
                    out.auth = auth;
                    out.models = models;
                }
                Err(error) => {
                    out.auth.hint = error.clone();
                    out.error = Some(error);
                    return out;
                }
            }

            if out.version.is_none() {
                match probe_cli_version(&bin, &env, &[]).await {
                    Ok(v) => out.version = Some(v),
                    Err(err) => out.error = Some(err),
                }
            }

            out
        })
    }

    fn build_cli_invocation(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
        _prompt: &str,
        cwd: &Path,
        _resume_session_id: Option<&str>,
    ) -> Result<CliInvocation, String> {
        if !instance.enabled {
            return Err(format!(
                "{} provider is disabled in Providers settings.",
                instance.effective_display_name()
            ));
        }
        self.prepare_runtime(instance, resolved_env)?;
        let executable = resolve_binary(Some("codex"), &instance.binary_path).ok_or_else(|| {
            "The `codex` CLI was not found. Install it or set Binary path in Settings → Connected agents."
                .to_string()
        })?;
        let env_vars = build_codex_env(instance, resolved_env);

        let mut args = vec!["app-server".to_string()];
        args.extend(instance.launch_args.iter().cloned());
        Ok(CliInvocation {
            executable,
            args,
            env_vars,
            env_removals: AUTH_ENV.iter().map(|key| key.to_string()).collect(),
            stdin_prompt: None,
            cwd: cwd.to_path_buf(),
        })
    }

    fn run_native_turn<'a>(
        &'a self,
        ctx: NativeTurnContext<'a>,
    ) -> Option<BoxFuture<'a, Result<ProtocolTurnResult, String>>> {
        Some(Box::pin(run_codex_app_server_turn(ctx)))
    }

    fn build_login_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Result<DriverAuthCommand, String> {
        self.prepare_runtime(instance, resolved_env)?;
        let executable = resolve_binary(Some("codex"), &instance.binary_path)
            .ok_or_else(|| "The `codex` CLI was not found on PATH.".to_string())?;
        let env_vars = build_codex_env(instance, resolved_env);
        let args = vec!["login".into()];
        let display_command = format!("{} login", executable.display());
        Ok(DriverAuthCommand {
            executable,
            args,
            env_vars,
            env_removals: AUTH_ENV.iter().map(|k| k.to_string()).collect(),
            display_command,
            requires_tty: false,
            accepts_stdin: false,
            input_prompt: None,
            suppress_auto_browser: false,
        })
    }

    fn build_logout_command(
        &self,
        instance: &ProviderInstanceConfig,
        resolved_env: &[(String, String)],
    ) -> Option<Result<DriverAuthCommand, String>> {
        Some((|| {
            self.prepare_runtime(instance, resolved_env)?;
            let executable = resolve_binary(Some("codex"), &instance.binary_path)
                .ok_or_else(|| "The `codex` CLI was not found on PATH.".to_string())?;
            let env_vars = build_codex_env(instance, resolved_env);
            let args = vec!["logout".into()];
            let display_command = format!("{} logout", executable.display());
            Ok(DriverAuthCommand {
                executable,
                args,
                env_vars,
                env_removals: AUTH_ENV.iter().map(|k| k.to_string()).collect(),
                display_command,
                requires_tty: false,
                accepts_stdin: false,
                input_prompt: None,
                suppress_auto_browser: false,
            })
        })())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_usage_excludes_prior_turns_and_repeated_updates() {
        let mut total = None;
        let mut tokens = json!({
            "total": {"totalTokens": 12000},
            "last": {"inputTokens": 100, "cachedInputTokens": 70,
                     "outputTokens": 15, "reasoningOutputTokens": 5}
        });
        let usage = request_usage(&tokens, &mut total).unwrap();
        assert_eq!(usage.input_tokens, Some(100));
        assert_eq!(usage.cached_tokens, Some(70));
        assert_eq!(usage.output_tokens, Some(15));
        assert!(request_usage(&tokens, &mut total).is_none());
        tokens["total"]["totalTokens"] = json!(12115);
        assert!(request_usage(&tokens, &mut total).is_some());
    }

    #[test]
    fn compares_numeric_cli_versions_and_ignores_invalid_versions() {
        assert!(version_parts(Some("0.177.3")) > version_parts(Some("0.175.0")));
        assert!(version_parts(Some("0.177.9")) < version_parts(Some("0.177.10")));
        assert!(version_parts(Some("0.177.3")) < version_parts(Some("1.0.0")));
        assert_eq!(version_parts(Some("unavailable")), None);
    }

    #[tokio::test]
    async fn respects_manually_selected_executables() {
        let mut instance = ProviderInstanceConfig::default_for(ProviderDriverKind::Codex, true);
        instance.binary_path = "/custom/bin/codex".into();
        select_cli(&mut instance).await;
        assert_eq!(instance.binary_path, "/custom/bin/codex");
    }

    #[test]
    fn parses_codex_account_and_models_without_hardcoded_fallback() {
        let acct = parse_codex_account_read(&json!({
            "account": {
                "type": "chatgpt",
                "email": "dev@example.com",
                "planType": "free"
            }
        }));
        assert!(acct.is_authenticated());
        assert_eq!(acct.email.as_deref(), Some("dev@example.com"));
        assert_eq!(acct.plan_label.as_deref(), Some("ChatGPT Free"));

        let unauth = parse_codex_account_read(&json!({ "account": null }));
        assert!(!unauth.is_authenticated());

        let models = parse_codex_app_server_models(&json!({
            "data": [{
                "id": "gpt-5.4",
                "displayName": "GPT-5.4",
                "isDefault": true,
                "defaultReasoningEffort": "high",
                "supportedReasoningEfforts": [
                    { "reasoningEffort": "low" },
                    { "reasoningEffort": "high" }
                ]
            }]
        }));
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "gpt-5.4");
        assert_eq!(models[0].supported_efforts, vec!["low", "high"]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn profile_is_consistent_for_login_probe_usage_and_logout() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let binary = temp.path().join("codex");
        std::fs::write(&binary, r#"#!/bin/sh
while read -r line; do
  case "$line" in
    *'"method":"initialize"'*) echo '{"id":1,"result":{"userAgent":"lm-code/0.175.0"}}';;
    *'"method":"account/read"'*) echo '{"id":2,"result":{"account":{"type":"chatgpt","email":"work@example.org","planType":"pro"}}}';;
    *'"cursor":"more"'*) echo '{"id":4,"result":{"data":[{"id":"live"},{"id":"second","isDefault":true}]}}';;
    *'"method":"model/list"'*) echo '{"id":3,"result":{"data":[{"id":"private","hidden":true,"isDefault":true},{"id":"live"}],"nextCursor":"more"}}';;
    *'"method":"account/rateLimits/read"'*) echo '{"id":5,"result":{"rateLimits":{"primary":{"usedPercent":12,"windowDurationMins":300},"secondary":{"usedPercent":80,"windowDurationMins":10080}}}}';;
  esac
done
"#).unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
        let mut instance = ProviderInstanceConfig::default_for(ProviderDriverKind::Codex, true);
        instance.id = "work".into();
        instance.binary_path = binary.to_string_lossy().into_owned();
        instance.home_path = temp.path().join("work").to_string_lossy().into_owned();
        let login = CodexDriver.build_login_command(&instance, &[]).unwrap();
        let logout = CodexDriver
            .build_logout_command(&instance, &[])
            .unwrap()
            .unwrap();
        assert_eq!(login.env_vars, logout.env_vars);
        assert!(login
            .env_vars
            .contains(&("CODEX_HOME".into(), instance.home_path.clone())));
        assert!(login.env_removals.contains(&"OPENAI_API_KEY".into()));
        let status = CodexDriver.probe(&instance, &[], temp.path()).await;
        assert!(status.auth.is_authenticated(), "{:?}", status.error);
        assert_eq!(
            status.auth.usage_label.as_deref(),
            Some("5h 12% used · 7d 80% used")
        );
        assert_eq!(status.models.len(), 2);
        assert_eq!(status.models[0].id, "live");
        assert!(!status.models[0].is_default);
        assert_eq!(status.models[1].id, "second");
        assert!(status.models[1].is_default);
        assert!(require_model("private", &status.models, &[]).is_err());
        assert!(require_model("second", &status.models, &[]).is_ok());
        assert!(require_model("second", &status.models, &["second".into()]).is_err());
        assert!(usage_label(&json!({"rateLimits":{}})).is_none());
    }

    #[tokio::test]
    async fn disabled_codex_returns_zero_models() {
        let driver = CodexDriver;
        let inst = ProviderInstanceConfig::default_for(ProviderDriverKind::Codex, false);
        let out = driver.probe(&inst, &[], Path::new(".")).await;
        assert!(out.models.is_empty());
    }
}
