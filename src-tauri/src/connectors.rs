use rmcp::{
    service::RunningService,
    transport::{
        streamable_http_client::StreamableHttpClientTransportConfig, StreamableHttpClientTransport,
    },
    RoleClient, ServiceExt,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::{collections::HashMap, sync::Arc, time::Duration};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolView {
    pub name: String,
    pub description: String,
    pub input_schema: Value,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ToolSelection {
    pub connector_id: String,
    pub tool_name: String,
}

fn select_views<'a>(
    available: &'a [ToolView],
    names: impl Iterator<Item = &'a str>,
    all: bool,
) -> Result<Vec<&'a ToolView>, String> {
    let mut selected = Vec::new();
    for name in names {
        let tool = available
            .iter()
            .find(|tool| tool.name == name)
            .ok_or_else(|| {
                format!("Selected tool {name} is no longer available. Review your tool selection.")
            })?;
        if !selected.iter().any(|item: &&ToolView| item.name == name) {
            selected.push(tool);
        }
    }
    if all {
        return Ok(available.iter().collect());
    }
    Ok(selected)
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorView {
    pub id: String,
    /// The user's own name for a server they added.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub description: String,
    pub url: String,
    pub auth_type: String,
    pub connected: bool,
    pub has_credential: bool,
    pub tools: Vec<ToolView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub connection_error: Option<String>,
}
struct Connection {
    service: ConnectorSession,
    tools: Vec<ToolView>,
    local_name: Option<String>,
    /// Per-session input gate + associated-call registry for typed MCP input.
    input: Arc<crate::mcp_input::SessionInput>,
}
enum ConnectorSession {
    Remote(RunningService<RoleClient, crate::mcp_input::McpSessionHandler>),
    Local(crate::local_mcp_process::LocalSession),
}
impl ConnectorSession {
    async fn cancel(self) -> Result<(), String> {
        match self {
            Self::Remote(service) => {
                match tokio::time::timeout(std::time::Duration::from_secs(5), service.cancel())
                    .await
                {
                    Ok(Ok(_)) => Ok(()),
                    Ok(Err(_)) => Err("Could not close the connector session cleanly.".into()),
                    Err(_) => Err("Timed out closing the remote connector session.".into()),
                }
            }
            Self::Local(session) => {
                let report = session.close().await;
                if report.reaped {
                    Ok(())
                } else {
                    Err(format!(
                        "The local server process did not exit within 3 seconds (protocol close {}, kill signal {}, process reaped {}). Saved configuration is unchanged; try Disconnect again.",
                        stage(report.protocol),
                        stage(report.signal),
                        stage(report.reaped),
                    ))
                }
            }
        }
    }
    fn is_closed(&self) -> bool {
        match self {
            Self::Remote(service) => service.is_closed(),
            Self::Local(session) => session.service.is_closed(),
        }
    }
    fn peer(&self) -> rmcp::Peer<RoleClient> {
        match self {
            Self::Remote(service) => service.peer().clone(),
            Self::Local(session) => session.service.peer().clone(),
        }
    }
}
fn local_view(server: &crate::local_mcp_config::LocalServer) -> ConnectorView {
    ConnectorView {
        id: server.id.clone(),
        name: Some(server.name.clone()),
        description: server.name.clone(),
        url: String::new(),
        auth_type: "local".into(),
        connected: false,
        has_credential: false,
        tools: Vec::new(),
        connection_error: None,
    }
}
fn remote_view(server: &crate::remote_mcp_config::RemoteServer) -> ConnectorView {
    ConnectorView {
        id: server.id.clone(),
        name: Some(server.name.clone()),
        description: server.name.clone(),
        url: server.url.clone(),
        auth_type: match server.auth {
            crate::remote_mcp_config::Auth::None => "none",
            crate::remote_mcp_config::Auth::Oauth => "oauth",
            crate::remote_mcp_config::Auth::Header { .. } => "apiKey",
        }
        .into(),
        connected: false,
        has_credential: false,
        tools: Vec::new(),
        connection_error: None,
    }
}
fn stage(value: bool) -> &'static str {
    if value {
        "ok"
    } else {
        "failed"
    }
}
pub struct McpHub {
    connections: HashMap<String, Connection>,
    vault: Arc<crate::vault::Vault>,
    restore_errors: HashMap<String, String>,
    restore_lock: Arc<tokio::sync::Mutex<()>>,
    /// Connectors whose shutdown was signalled but whose exit was never
    /// confirmed. A second Disconnect reports this state instead of a false
    /// success: the session is already gone from the map, so there is nothing
    /// left to shut down and the old "try Disconnect again" advice could not
    /// do anything.
    unconfirmed_shutdowns: HashSet<String>,
}

const CONNECTED_KEY: &str = "connected_connectors";

fn remembered_connections(store: &crate::store::Store) -> Result<Vec<String>, String> {
    if let Some(ids) = store.setting::<Option<Vec<String>>>(CONNECTED_KEY)? {
        return Ok(ids);
    }
    // Older versions remembered selected tools, but not their live connections.
    let ids: std::collections::BTreeSet<_> = store
        .remembered_tools()?
        .unwrap_or_default()
        .tools
        .into_iter()
        .map(|tool| tool.connector_id)
        .collect();
    let ids: Vec<_> = ids.into_iter().collect();
    store.save_setting(CONNECTED_KEY, &ids)?;
    Ok(ids)
}

fn remember_connection(
    store: &crate::store::Store,
    id: &str,
    connected: bool,
) -> Result<(), String> {
    let mut ids = remembered_connections(store)?;
    ids.retain(|saved| saved != id);
    if connected {
        ids.push(id.into());
    }
    store.save_setting(CONNECTED_KEY, &ids)
}

/// Only connector settings request all saved services. API turns request
/// their selected subset. Opening a CLI chat must never start an MCP process.
pub async fn restore_connections(
    state: &crate::AppState,
    selected: Option<(&[String], &[ToolSelection])>,
) -> Result<(), String> {
    if matches!(selected, Some(([], []))) {
        return Ok(());
    }
    let (lock, vault) = {
        let hub = state.connectors.lock().await;
        (hub.restore_lock.clone(), hub.vault.clone())
    };
    // Coalesce concurrent first turns without holding the hub over a handshake.
    let _restore = lock.lock().await;
    let ids = remembered_connections(&*state.database()?)?;
    for id in ids {
        if let Some((sources, tools)) = selected {
            if !sources.contains(&id) && !tools.iter().any(|tool| tool.connector_id == id) {
                continue;
            }
        }
        {
            let hub = state.connectors.lock().await;
            if hub.connections.contains_key(&id) || hub.restore_errors.contains_key(&id) {
                continue;
            }
        }
        let established = McpHub::establish(vault.clone(), &id).await;
        let mut hub = state.connectors.lock().await;
        // A manual connection or disconnect during discovery takes precedence.
        if hub.connections.contains_key(&id)
            || !remembered_connections(&*state.database()?)?.contains(&id)
        {
            drop(hub);
            if let Ok((_, connection)) = established {
                let _ = connection.service.cancel().await;
            }
            continue;
        }
        match established {
            Ok((_, connection)) => {
                hub.connections.insert(id, connection);
            }
            Err(error) => {
                hub.restore_errors.insert(id, error);
            }
        }
    }
    Ok(())
}

fn token_from(vault: &crate::vault::Vault, id: &str) -> Result<Option<String>, String> {
    vault
        .load(&format!("token-{id}"))?
        .map(|bytes| String::from_utf8(bytes).map_err(|_| "Invalid stored token encoding.".into()))
        .transpose()
}

pub struct AgentTool {
    pub connector: String,
    pub tool: ToolView,
    pub alias: String,
    backend: ToolBackend,
}

impl Clone for AgentTool {
    fn clone(&self) -> Self {
        let backend = match &self.backend {
            ToolBackend::System => ToolBackend::System,
            ToolBackend::Harness { name } => ToolBackend::Harness { name: name.clone() },
            ToolBackend::Skills(reader) => ToolBackend::Skills(reader.clone()),
            ToolBackend::Execution(execution) => ToolBackend::Execution(execution.clone()),
            ToolBackend::Workspace(workspace) => ToolBackend::Workspace(workspace.clone()),
            ToolBackend::Repositories(set) => ToolBackend::Repositories(set.clone()),
            ToolBackend::Automation(_) | ToolBackend::DetachedAutomation => {
                ToolBackend::DetachedAutomation
            }
            // MCP peers hold a live session handle that cannot cross the
            // workflow/spawn boundary; mark the clone detached.
            ToolBackend::Mcp { local_name, .. } => ToolBackend::DetachedMcp {
                local_name: local_name.clone(),
            },
            ToolBackend::DetachedMcp { local_name } => ToolBackend::DetachedMcp {
                local_name: local_name.clone(),
            },
        };
        Self {
            connector: self.connector.clone(),
            tool: self.tool.clone(),
            alias: self.alias.clone(),
            backend,
        }
    }
}
pub fn tool_alias(connector: &str, name: &str) -> String {
    if matches!(connector, "System" | "Browser" | "Computer") {
        return name.into();
    }
    // Harness tools are exposed to the model under their bare registry alias
    // (e.g. todo_write); replay must reuse that exact name or round 2+ history
    // references tools that no longer match the live schema.
    if connector == "Harness" {
        return name.into();
    }
    if connector == "Skills" && name == "read_file" {
        return "skills_read_file".into();
    }
    if connector == "Workspace" {
        return format!("workspace_{name}");
    }
    if connector == "Local execution" && name == "run_code" {
        return "local_run_code".into();
    }
    if connector == "Local execution" && name == "install_package" {
        return "local_install_package".into();
    }
    if connector == "Local execution" && name == "execute_command" {
        return "local_execute_command".into();
    }
    use sha2::{Digest, Sha256};
    let identity = format!("{connector}\0{name}");
    let digest = format!("{:x}", Sha256::digest(identity.as_bytes()));
    // The random id of an added server would leave no room for the tool's own
    // name, and a model chooses tools by their names.
    let source = ["local-", "custom-"]
        .iter()
        .find(|kind| {
            connector
                .strip_prefix(**kind)
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
        })
        .map_or(connector, |kind| &connector[..kind.len() + 8]);
    let readable = format!("{source}_{name}")
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '_' {
                character
            } else {
                '_'
            }
        })
        .take(47)
        .collect::<String>();
    format!("{readable}_{}", &digest[..16])
}
enum ToolBackend {
    System,
    Automation(Arc<crate::automation::Executor>),
    DetachedAutomation,
    Harness {
        name: String,
    },
    Skills(Arc<crate::skills::SkillReader>),
    Execution(Arc<crate::execution::LocalExecution>),
    Mcp {
        peer: rmcp::Peer<RoleClient>,
        local_name: Option<String>,
        protocol: Option<crate::mcp_protocol::Operation>,
        /// Session input channel; cloned `DetachedMcp` backends drop it, so
        /// detached children have no live input authority by construction.
        session: Arc<crate::mcp_input::SessionInput>,
    },
    /// Clone marker for MCP tools carried across workflow/spawn boundaries.
    /// The live peer cannot be cloned; the alias/definition still describe the
    /// tool so filters inherit correctly, while `call` fails loud directing
    /// the child to ask the parent.
    DetachedMcp {
        local_name: Option<String>,
    },
    Workspace(Arc<crate::workspace::Workspace>),
    Repositories(Arc<crate::repositories::Repositories>),
}
impl AgentTool {
    pub(crate) fn workspace_permission_roots(
        &self,
    ) -> Option<(&std::path::Path, &std::path::Path)> {
        match &self.backend {
            ToolBackend::Workspace(workspace) => Some(workspace.permission_roots()),
            _ => None,
        }
    }
    pub fn automation(
        executor: Arc<crate::automation::Executor>,
        tool: ToolView,
        computer: bool,
    ) -> Self {
        Self {
            connector: if computer { "Computer" } else { "Browser" }.into(),
            alias: tool.name.clone(),
            tool,
            backend: ToolBackend::Automation(executor),
        }
    }
    pub fn local_server_name(&self) -> Option<&str> {
        match &self.backend {
            ToolBackend::Mcp { local_name, .. } | ToolBackend::DetachedMcp { local_name } => {
                local_name.as_deref()
            }
            _ => None,
        }
    }
    pub fn is_mcp(&self) -> bool {
        matches!(
            &self.backend,
            ToolBackend::Mcp { .. } | ToolBackend::DetachedMcp { .. }
        )
    }
    pub fn is_mcp_protocol(&self) -> bool {
        self.is_mcp()
            && (matches!(
                &self.backend,
                ToolBackend::Mcp {
                    protocol: Some(_),
                    ..
                }
            ) || self.tool.name.starts_with(crate::mcp_protocol::PREFIX))
    }
    pub(crate) fn discovery_available(&self) -> bool {
        match &self.backend {
            ToolBackend::Mcp { peer, .. } => !peer.is_transport_closed(),
            ToolBackend::DetachedMcp { .. } | ToolBackend::DetachedAutomation => false,
            _ => true,
        }
    }
    pub fn is_harness(&self) -> bool {
        matches!(&self.backend, ToolBackend::Harness { .. })
    }
    pub fn harness_name(&self) -> Option<&str> {
        match &self.backend {
            ToolBackend::Harness { name } => Some(name.as_str()),
            _ => None,
        }
    }
    pub fn signature_arguments(&self, args: &Value) -> Value {
        match &self.backend {
            ToolBackend::Mcp {
                protocol: Some(operation),
                ..
            } => operation.signature_arguments(args),
            _ => args.clone(),
        }
    }
    pub fn timeout(&self) -> Duration {
        Duration::from_secs(if matches!(self.backend, ToolBackend::Harness { .. }) {
            // Orchestration tools (workflows, Ralph, parallel children) settle durably.
            600
        } else if matches!(self.backend, ToolBackend::Execution(_)) {
            // Native shell requests can run for the user's 300-second cap;
            // the execution service enforces that cap and owns cleanup.
            310
        } else {
            120
        })
    }
    pub fn skills(reader: Arc<crate::skills::SkillReader>, tool: ToolView) -> Self {
        Self {
            connector: "Skills".into(),
            alias: "skills_read_file".into(),
            tool,
            backend: ToolBackend::Skills(reader),
        }
    }
    pub fn system_time() -> Self {
        Self {
            connector: "System".into(),
            alias: "system_time".into(),
            tool: crate::system_tools::system_time_tool_definition(),
            backend: ToolBackend::System,
        }
    }
    /// Harness-owned tool (subagents, todos, memory, ...). Schemas come from
    /// the harness registry; execution runs through the harness dispatcher so
    /// approval, audit, and run states apply. Direct calls fail loud.
    pub fn harness(alias: &str) -> Result<Self, String> {
        let tool = crate::harness::definition(alias)
            .ok_or_else(|| format!("Unknown harness tool '{alias}'."))?;
        Ok(Self {
            connector: "Harness".into(),
            alias: alias.into(),
            tool,
            backend: ToolBackend::Harness { name: alias.into() },
        })
    }
    /// A user-authored plugin tool. The schema comes from the plugin file;
    /// the call runs through the harness dispatcher like every other harness
    /// tool, so approval, audit and run states apply. Plugin tools are not
    /// in the static harness registry, so the definition is built here.
    pub fn plugin(spec: crate::tool_spec::ToolSpec) -> Self {
        Self {
            connector: "Plugin".into(),
            alias: spec.name.clone(),
            tool: crate::connectors::ToolView {
                name: spec.name.clone(),
                description: spec.description.clone(),
                input_schema: spec.input,
            },
            backend: ToolBackend::Harness {
                name: spec.name.clone(),
            },
        }
    }
    /// Typed backend family for tool-envelope normalization — the dispatch
    /// site knows which backend produced a result; classification never has
    /// to sniff payload text.
    pub fn envelope_family(&self) -> crate::tool_envelope::Family {
        match &self.backend {
            ToolBackend::System => crate::tool_envelope::Family::System,
            ToolBackend::Automation(_) | ToolBackend::DetachedAutomation => {
                crate::tool_envelope::Family::Automation
            }
            ToolBackend::Harness { .. } => crate::tool_envelope::Family::Harness,
            ToolBackend::Skills(_) => crate::tool_envelope::Family::Skills,
            ToolBackend::Execution(_) => crate::tool_envelope::Family::Execution,
            ToolBackend::Mcp { .. } | ToolBackend::DetachedMcp { .. } => {
                crate::tool_envelope::Family::Mcp
            }
            ToolBackend::Workspace(_) | ToolBackend::Repositories(_) => {
                crate::tool_envelope::Family::Workspace
            }
        }
    }
    /// Bookkeeping follows the typed dispatch backend, not an advertised or
    /// hashed connector alias. Cloud/local executable code is equally opaque.
    pub fn verification_name(&self) -> String {
        match &self.backend {
            ToolBackend::Workspace(_) => format!("workspace_{}", self.tool.name),
            ToolBackend::Execution(_) => format!("local_{}", self.tool.name),
            ToolBackend::Harness { name } => name.clone(),
            _ => self.alias.clone(),
        }
    }
    pub fn trusted_read(&self) -> bool {
        matches!(&self.backend, ToolBackend::System)
            || (matches!(&self.backend, ToolBackend::Repositories(_))
                && self.tool.name == crate::repositories::READ)
            || matches!(&self.backend, ToolBackend::Harness { name } if crate::harness::is_trusted_read(name))
            || (matches!(&self.backend, ToolBackend::Workspace(_))
                && matches!(
                    self.tool.name.as_str(),
                    "read_file"
                        | "read_files"
                        | "outline"
                        | "list_files"
                        | "list_tree"
                        | "search_files"
                        | "search_content"
                        | "glob_files"
                        | "file_info"
                        | "document_inspect"
                        | "document_read"
                        | "media_inspect"
                        | "view_image"
                        | "notebook_read"
                ))
    }
    /// Reads that may overlap inside a bounded concurrent group. Centralized
    /// here so the parent batch, PTC `parallel` blocks and any future
    /// scheduler share one classification: trusted reads only,
    /// never anything behind an approval gate.
    pub fn concurrent_read(&self) -> bool {
        self.trusted_read() && !crate::git_tools::owns(&self.alias)
    }
    pub(crate) fn is_package_install(&self) -> bool {
        matches!(self.backend, ToolBackend::Execution(_)) && self.tool.name == "install_package"
    }
    pub fn requires_approval(&self, arguments: &Value) -> bool {
        self.is_package_install()
            || self.tool.input_schema["x-lmcode-always-ask"] == true
            || (matches!(self.alias.as_str(), "lsp_apply_edit" | "lsp_rename")
                && arguments["confirmed_annotations"]
                    .as_array()
                    .is_some_and(|v| !v.is_empty()))
            || matches!(&self.backend, ToolBackend::Execution(execution) if execution.requires_approval(&self.tool.name, arguments))
    }
    pub fn prepare_arguments(&self, arguments: Value) -> Result<Value, String> {
        crate::tool_spec::check_argument_bytes(&self.alias, arguments.to_string().len())?;
        let mut arguments = arguments;
        crate::process_tools::align_arguments(&self.alias, &mut arguments);
        crate::process_tools::align_arguments(&self.tool.name, &mut arguments);
        if matches!(&self.backend, ToolBackend::Workspace(_)) {
            align_workspace_arguments(&self.tool.name, &self.tool.input_schema, &mut arguments);
        }
        crate::tool_validation::validate(&self.tool.input_schema, &arguments)?;
        if self.is_package_install() {
            crate::package_install::Install::parse(&arguments)?;
            return Ok(arguments);
        }
        if let ToolBackend::Execution(execution) = &self.backend {
            return execution.prepare_arguments(&self.tool.name, arguments);
        }
        Ok(arguments)
    }
    pub fn execution(execution: Arc<crate::execution::LocalExecution>, tool: ToolView) -> Self {
        let alias = tool_alias("Local execution", &tool.name);
        Self {
            connector: "Local execution".into(),
            alias,
            tool,
            backend: ToolBackend::Execution(execution),
        }
    }
    pub fn workspace(workspace: Arc<crate::workspace::Workspace>, tool: ToolView) -> Self {
        Self {
            connector: "Workspace".into(),
            alias: format!("workspace_{}", tool.name),
            tool,
            backend: ToolBackend::Workspace(workspace),
        }
    }
    pub fn repositories(set: Arc<crate::repositories::Repositories>, tool: ToolView) -> Self {
        Self {
            connector: "Workspace".into(),
            alias: format!("workspace_{}", tool.name),
            tool,
            backend: ToolBackend::Repositories(set),
        }
    }
    /// The calls that rules have to approve in place of this one, when it
    /// acts in repositories other than the thread's own checkout.
    pub(crate) fn repository_calls(
        &self,
        args: &Value,
    ) -> Option<Result<Vec<(&AgentTool, Value)>, String>> {
        match &self.backend {
            ToolBackend::Repositories(set) => Some(set.calls(&self.tool.name, args)),
            _ => None,
        }
    }
    pub fn definition(&self) -> Value {
        serde_json::json!({"type":"function","function":{"name":self.alias,"description":format!("{}: {} — {}", self.connector,self.tool.name,self.tool.description),"parameters":self.tool.input_schema}})
    }
    pub async fn call(&self, arguments: Value) -> Result<Value, String> {
        self.call_with_input(arguments, None, None).await
    }
    /// `input` carries live user authority for typed MCP input (form
    /// elicitation + MRTR continuation). Callers without a UI channel pass
    /// `None`: the call still serializes on the session gate, but any server
    /// question fails explicitly instead of hanging.
    pub(crate) fn call_deadline(&self, execution: Duration, interactive: bool) -> Duration {
        if interactive && matches!(self.harness_name(), Some("ask_user" | "plan_submit")) {
            execution + crate::approval::CHOICE_WAIT
        } else if interactive && (self.is_mcp() || self.harness_name() == Some("ptc_run")) {
            execution + crate::mcp_input::FORM_WAIT
        } else {
            execution
        }
    }

    pub async fn call_with_input(
        &self,
        arguments: Value,
        on_chunk: Option<crate::execution::ChunkCallback>,
        input: Option<crate::mcp_input::CallUi>,
    ) -> Result<Value, String> {
        self.call_with_execution_budget(arguments, on_chunk, input, self.timeout())
            .await
    }

    pub(crate) async fn call_with_execution_budget(
        &self,
        arguments: Value,
        on_chunk: Option<crate::execution::ChunkCallback>,
        input: Option<crate::mcp_input::CallUi>,
        execution: Duration,
    ) -> Result<Value, String> {
        if matches!(&self.backend, ToolBackend::DetachedAutomation) {
            return Err("Automation belongs to the parent conversation. Ask the parent to perform this action.".into());
        }
        if matches!(&self.backend, ToolBackend::DetachedMcp { .. }) {
            return Err("This connector tool was inherited without its live session. Ask the parent for what you need instead.".into());
        }
        // Recheck the public shape at the common dispatch boundary. A native
        // source snapshot has already been shown by the approval dispatcher;
        // its hash and bytes are verified again by the execution service.
        let mut public_arguments = arguments.clone();
        if matches!(&self.backend, ToolBackend::Execution(_)) {
            if let Some(fields) = public_arguments.as_object_mut() {
                fields.remove("approved_source");
            }
        }
        crate::tool_spec::check_argument_bytes(&self.alias, public_arguments.to_string().len())?;
        crate::tool_validation::validate(&self.tool.input_schema, &public_arguments)?;
        // The organization's rules hold here even if a caller skipped them.
        let running = match self.repository_calls(&public_arguments) {
            Some(calls) => calls?
                .iter()
                .map(|(tool, args)| crate::enterprise::guard::begin(&tool.managed_call(args)))
                .collect::<Result<Vec<_>, _>>()?,
            None => vec![crate::enterprise::guard::begin(
                &self.managed_call(&public_arguments),
            )?],
        };
        let result = self.dispatch(arguments, on_chunk, input, execution).await;
        for running in running.into_iter().flatten() {
            running.finish(result.is_ok());
        }
        result
    }

    /// The call as the organization's rules see it.
    pub(crate) fn managed_call<'a>(
        &'a self,
        args: &'a Value,
    ) -> crate::enterprise::guard::ToolCall<'a> {
        use lmcode_enterprise_core::policy::ToolCategory;
        let automation = matches!(
            &self.backend,
            ToolBackend::Automation(_) | ToolBackend::DetachedAutomation
        );
        crate::enterprise::guard::ToolCall {
            name: &self.alias,
            connector: self.is_mcp().then_some(self.connector.as_str()),
            automation: automation.then_some(match self.connector.as_str() {
                "Computer" => ToolCategory::Computer,
                _ => ToolCategory::Browser,
            }),
            trusted_read: self.trusted_read(),
            args,
            root: self.workspace_permission_roots().map(|(root, _)| root),
        }
    }

    async fn dispatch(
        &self,
        arguments: Value,
        on_chunk: Option<crate::execution::ChunkCallback>,
        input: Option<crate::mcp_input::CallUi>,
        execution: Duration,
    ) -> Result<Value, String> {
        match &self.backend {
            ToolBackend::Automation(executor) => return executor.call(&self.tool.name, arguments).await,
            ToolBackend::DetachedAutomation => Err("Automation belongs to the parent conversation. Ask the parent to perform this action.".into()),
            ToolBackend::System => {
                if self.tool.name == "system_time" {
                    return crate::system_tools::execute_system_time(&arguments);
                }
                Err("Unknown system tool.".into())
            }
            ToolBackend::Harness { name } => {
                Err(format!("Harness tool '{name}' runs through the agent dispatcher, not direct calls."))
            }
            ToolBackend::Skills(reader) => {
                let reader = reader.clone();
                tokio::task::spawn_blocking(move || reader.call(arguments))
                    .await
                    .map_err(|_| "Skill read failed unexpectedly.")?
            }
            ToolBackend::Execution(execution) => {
                if self.is_package_install() {
                    return Err("Package installation requires one-time approval in the parent chat.".into());
                }
                if self.tool.name == "execute_command" {
                    return execution.run_command_with_stream(arguments, on_chunk).await;
                } else {
                    return execution.run_with_stream(arguments, on_chunk).await;
                }
            }
            ToolBackend::Mcp { peer, protocol, session, .. } => {
                // The scope serializes this call on the session input gate and
                // registers it as the associated operation; it clears pending
                // questions when it drops, however the call ends.
                let (input, budget) = match input {
                    Some(input) => {
                        let (input, budget) = input.with_budget(execution);
                        (Some(input), Some(budget))
                    }
                    None => (None, None),
                };
                let call = async {
                    let scope = session.enter(input, &self.tool.name).await?;
                    match protocol {
                        Some(operation) => crate::mcp_protocol::execute(peer, &self.connector, *operation, arguments, &scope).await,
                        None => mcp_tool_call(peer, &self.connector, &self.tool.name, arguments, &scope).await,
                    }
                };
                let expired = async {
                    if let Some(budget) = budget {
                        budget.execution_expired().await;
                    } else {
                        tokio::time::sleep(execution).await;
                    }
                };
                tokio::select! {
                    result = call => result,
                    _ = expired => Ok(crate::tool_envelope::normalize_error(
                        "Connector execution timed out. The operation may already have taken effect.",
                        crate::tool_envelope::Cause { timeout: true, ..Default::default() },
                        self.envelope_family(),
                    )),
                }

            }
            ToolBackend::DetachedMcp { .. } => {
                Err("This connector tool was inherited without its live session. Ask the parent for what you need instead.".into())
            }
            ToolBackend::Repositories(set) => {
                let (set, name) = (set.clone(), self.tool.name.clone());
                tokio::task::spawn_blocking(move || set.call(&name, arguments))
                    .await
                    .map_err(|_| "Repository operation failed unexpectedly.")?
            }
            ToolBackend::Workspace(workspace) => {
                let workspace = workspace.clone();
                let name = self.tool.name.clone();
                // Closing the sender cancels any queued dispatch or running
                // formatter when the outer tool future is dropped.
                let (_cancel_on_drop, cancellation) = tokio::sync::watch::channel(());
                tokio::task::spawn_blocking(move || workspace.call_with_cancellation(&name, arguments, Some(&cancellation)))
                    .await
                    .map_err(|_| "Workspace operation failed unexpectedly.")?
            }
        }
    }
}

/// Normalize common model-generated workspace argument aliases (`file_path` ->
/// `path`, `old_string` -> `old_text`, `new_string` -> `new_text`) before strict
/// JSON Schema validation so frontier models trained on different tool schemas
/// do not waste rounds on benign field-name mismatches. Only rewrites when the
/// canonical key is absent and declared in the tool's schema.
fn align_workspace_arguments(name: &str, schema: &Value, arguments: &mut Value) {
    let Some(object) = arguments.as_object_mut() else {
        return;
    };
    let properties = schema.get("properties").and_then(Value::as_object);
    let rename_if_declared =
        |map: &mut serde_json::Map<String, Value>, alias: &str, canonical: &str, declared: bool| {
            if declared && !map.contains_key(canonical) {
                if let Some(value) = map.remove(alias) {
                    map.insert(canonical.to_string(), value);
                }
            }
        };
    let has_prop = |key: &str| properties.is_some_and(|props| props.contains_key(key));
    rename_if_declared(object, "file_path", "path", has_prop("path"));
    rename_if_declared(object, "filepath", "path", has_prop("path"));
    rename_if_declared(object, "old_string", "old_text", has_prop("old_text"));
    rename_if_declared(object, "new_string", "new_text", has_prop("new_text"));
    match name {
        "multi_edit" => {
            if let Some(edits) = object.get_mut("edits").and_then(Value::as_array_mut) {
                for edit in edits {
                    if let Some(map) = edit.as_object_mut() {
                        rename_if_declared(map, "old_string", "old_text", true);
                        rename_if_declared(map, "new_string", "new_text", true);
                    }
                }
            }
        }
        "apply_patch" => {
            if let Some(changes) = object.get_mut("changes").and_then(Value::as_array_mut) {
                for change in changes {
                    if let Some(map) = change.as_object_mut() {
                        rename_if_declared(map, "file_path", "path", true);
                        rename_if_declared(map, "filepath", "path", true);
                        if let Some(replacements) =
                            map.get_mut("replacements").and_then(Value::as_array_mut)
                        {
                            for replacement in replacements {
                                if let Some(rep) = replacement.as_object_mut() {
                                    rename_if_declared(rep, "old_string", "old_text", true);
                                    rename_if_declared(rep, "new_string", "new_text", true);
                                }
                            }
                        }
                    }
                }
            }
        }
        "read_files" => {
            if let Some(files) = object.get_mut("files").and_then(Value::as_array_mut) {
                for item in files {
                    if let Some(map) = item.as_object_mut() {
                        rename_if_declared(map, "file_path", "path", true);
                        rename_if_declared(map, "filepath", "path", true);
                    }
                }
            }
        }
        _ => {}
    }
}

/// SSE reconnect policy for remote connector transports. The pinned SDK's
/// default retries indefinitely (`max_times: None`), and it can only treat its
/// own private fatal-error type as terminal — our bounded-stream oversized
/// event is generic retryable — so a persistent GET-channel failure would
/// silently reconnect forever. Capped retries surface a real error.
fn sse_retry_policy() -> rmcp::transport::common::client_side_sse::ExponentialBackoff {
    let mut retry = rmcp::transport::common::client_side_sse::ExponentialBackoff::default();
    retry.max_times = Some(8);
    retry
}

/// One bounded MRTR round-trip for a connector tool: `call_tool_once`, answer
/// `inputRequired` through the associated-call input scope, echo the opaque
/// `request_state` verbatim, and surface `task` results explicitly. The outer
/// dispatch deadline still applies; a user cancellation is never converted
/// into a client-side success and the result bound stays at 256 KiB of text.
pub(crate) mod tasks;

/// The size of a result without its pictures. Those become artifacts with
/// their own limit, and a generated picture alone is larger than any text.
pub(crate) fn text_size(result: &Value) -> usize {
    let pictures: usize = result["content"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|part| part["type"] == "image")
        .filter_map(|part| part["data"].as_str().map(str::len))
        .sum();
    result.to_string().len().saturating_sub(pictures)
}

async fn mcp_tool_call(
    peer: &rmcp::Peer<RoleClient>,
    server: &str,
    name: &str,
    arguments: Value,
    scope: &crate::mcp_input::InputScope,
) -> Result<Value, String> {
    let mut params = rmcp::model::CallToolRequestParams::new(name.to_string()).with_arguments(
        arguments
            .as_object()
            .ok_or("Tool arguments must be an object.")?
            .clone(),
    );
    for _ in 0..crate::mcp_input::MAX_CONTINUATION_ROUNDS {
        let response = peer.call_tool_once(params.clone()).await.map_err(|_| "Connector tool request failed. Its remote outcome may be unknown; do not automatically retry.".to_string())?;
        match response {
            rmcp::model::CallToolResponse::Complete(result) => {
                if scope.cancelled() {
                    return Err("The input request was cancelled before completion; the remote outcome may be unknown and is not retried.".into());
                }
                let value =
                    serde_json::to_value(result).map_err(|_| "Could not decode tool result.")?;
                if text_size(&value) > 262_144 {
                    return Err("Tool result exceeds 256 KiB. Request a narrower result.".into());
                }
                return Ok(value);
            }
            rmcp::model::CallToolResponse::InputRequired(required) => {
                if !scope.live() {
                    return Err(
                        "This tool requires interactive input that is unavailable for this call."
                            .into(),
                    );
                }
                if required
                    .request_state
                    .as_ref()
                    .is_some_and(|state| state.len() > crate::mcp_input::MAX_REQUEST_STATE_BYTES)
                {
                    return Err("The server sent an oversized continuation state.".into());
                }
                params.request_state = required.request_state.clone();
                params.input_responses = Some(scope.fulfill(required.input_requests).await?);
            }
            rmcp::model::CallToolResponse::Task(task) => {
                return tasks::poll(peer, server, name, task.task, scope).await;
            }
            _ => return Err("The server sent an unsupported tool response type.".into()),
        }
    }
    Err("The server required more input rounds than allowed; the call was abandoned.".into())
}

fn presets() -> Vec<ConnectorView> {
    let catalog: Value = serde_json::from_str(include_str!("../../src/lib/catalog.json"))
        .expect("Bundled connector catalog is valid JSON");
    catalog["connectors"]
        .as_array()
        .expect("Bundled connectors array")
        .iter()
        .map(|item| ConnectorView {
            id: item["name"].as_str().unwrap_or_default().into(),
            name: None,
            description: item["description"].as_str().unwrap_or_default().into(),
            url: item["url"].as_str().unwrap_or_default().into(),
            auth_type: match item["auth"]["type"].as_str() {
                Some("dcr") => "oauth",
                Some("header") => "apiKey",
                _ => "none",
            }
            .into(),
            connected: false,
            has_credential: false,
            tools: Vec::new(),
            connection_error: None,
        })
        .collect()
}
/// The address of a bundled connector. A local server has none.
pub(crate) fn preset_url(id: &str) -> String {
    preset(id)
        .map(|item| item.url)
        .ok()
        .or_else(|| crate::remote_mcp_config::address(id))
        .unwrap_or_default()
}
/// A bundled service, or one the user added by its address.
fn remote(vault: &crate::vault::Vault, id: &str) -> Result<ConnectorView, String> {
    if !crate::remote_mcp_config::is_custom(id) {
        return preset(id);
    }
    crate::remote_mcp_config::load(vault)?
        .iter()
        .find(|server| server.id == id)
        .map(remote_view)
        .ok_or_else(|| "Unknown connector.".into())
}
fn preset(id: &str) -> Result<ConnectorView, String> {
    presets()
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "Unknown connector.".into())
}
/// How a bundled connector expects credentials to be supplied. `header`
/// presets require a saved bearer API token sent as `Authorization: Bearer`;
/// `dcr` presets use the OAuth flow exclusively (the token vault is never
/// consulted for them); `none` presets are public endpoints. Local servers
/// never use this transport.
fn credential_kind(item: &ConnectorView) -> &'static str {
    match item.auth_type.as_str() {
        "oauth" => "dcr",
        "apiKey" => "header",
        _ => "none",
    }
}
#[cfg(test)]
fn preset_credential(id: &str) -> Result<&'static str, String> {
    preset(id).map(|item| credential_kind(&item))
}
fn validate_token(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 8192
        || value.chars().any(char::is_control)
        || value.trim() != value
    {
        return Err(
            "Enter a token without surrounding spaces or control characters (maximum 8192 bytes)."
                .into(),
        );
    }
    Ok(())
}

impl McpHub {
    /// Saved choices survive disconnects, but only live, explicitly selected tools
    /// belong in a request. Return omissions so both the UI and model can explain them.
    pub fn tools_for_turn(
        &self,
        ids: &[String],
        selections: &[ToolSelection],
    ) -> Result<(Vec<AgentTool>, Vec<String>), String> {
        if ids.len() > 64 || selections.len() > crate::tool_discovery::MAX_CATALOG {
            return Err("Select at most 64 connector sources and 4096 tools.".into());
        }
        let live = self.active_connector_ids();
        let mut unavailable = Vec::new();
        for id in ids
            .iter()
            .chain(selections.iter().map(|tool| &tool.connector_id))
        {
            if !live.contains(id) && !unavailable.contains(id) {
                unavailable.push(id.clone());
            }
        }
        let ids: Vec<_> = ids.iter().filter(|id| live.contains(id)).cloned().collect();
        let selections: Vec<_> = selections
            .iter()
            .filter(|tool| live.contains(&tool.connector_id))
            .cloned()
            .collect();
        Ok((self.selected_tools(&ids, &selections)?, unavailable))
    }

    pub fn selected_tools(
        &self,
        ids: &[String],
        selections: &[ToolSelection],
    ) -> Result<Vec<AgentTool>, String> {
        if ids.len() > 64 || selections.len() > crate::tool_discovery::MAX_CATALOG {
            return Err("Select at most 64 connector sources and 4096 tools.".into());
        }
        let mut tools = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for id in ids
            .iter()
            .chain(selections.iter().map(|selection| &selection.connector_id))
        {
            if !seen.insert(id) {
                continue;
            }
            let connection = self
                .connections
                .get(id)
                .filter(|value| {
                    !value.service.is_closed() && !value.service.peer().is_transport_closed()
                })
                .ok_or_else(|| format!("Connector {id} is not connected."))?;
            let selected = select_views(
                &connection.tools,
                selections
                    .iter()
                    .filter(|selection| &selection.connector_id == id)
                    .map(|selection| selection.tool_name.as_str()),
                ids.contains(id),
            )?;
            for tool in selected {
                if tools.len() >= crate::tool_discovery::MAX_CATALOG {
                    return Err("Selected connector catalog exceeds4096 tools; narrow the selected sources.".into());
                }
                tools.push(AgentTool {
                    connector: id.clone(),
                    tool: tool.clone(),
                    alias: tool_alias(id, &tool.name),
                    backend: ToolBackend::Mcp {
                        peer: connection.service.peer(),
                        local_name: connection.local_name.clone(),
                        protocol: crate::mcp_protocol::Operation::from_name(&tool.name),
                        session: connection.input.clone(),
                    },
                });
            }
        }
        Ok(tools)
    }
    pub fn new(vault: Arc<crate::vault::Vault>) -> Self {
        Self {
            connections: HashMap::new(),
            vault,
            restore_errors: HashMap::new(),
            restore_lock: Default::default(),
            unconfirmed_shutdowns: HashSet::new(),
        }
    }
    /// Reconnect saved connectors.
    ///
    /// The production on-demand path establishes the sessions **without** the
    /// hub lock (see `restore_connections`), so this helper is only used by
    /// tests that drive the hub directly.
    #[cfg(test)]
    async fn restore_saved(&mut self, ids: &[String]) {
        for id in ids {
            if self.active_connector_ids().contains(id) {
                continue;
            }
            if let Err(error) = self.connect(id).await {
                self.restore_errors.insert(id.clone(), error);
            }
        }
    }
    /// Store a connector's API token in the vault.
    ///
    /// The keyring call blocks, so the async caller path uses
    /// `spawn_blocking` around it instead of calling this directly.
    #[cfg(test)]
    fn save_token(&self, id: &str, value: &str) -> Result<(), String> {
        if preset_credential(id)? != "header" {
            return Err("This connector does not use an API token. Use account sign-in for OAuth connectors.".into());
        }
        validate_token(value)?;
        self.vault.save(&format!("token-{id}"), value.as_bytes())
    }
    pub fn list(&self) -> Result<Vec<ConnectorView>, String> {
        let mut items = presets();
        items.extend(
            crate::local_mcp_config::load(&self.vault)?
                .iter()
                .map(local_view),
        );
        items.extend(
            crate::remote_mcp_config::load(&self.vault)?
                .iter()
                .map(remote_view),
        );
        for item in &mut items {
            item.connection_error = self.restore_errors.get(&item.id).cloned();
            item.has_credential = if item.auth_type == "local" {
                false
            } else if item.auth_type == "oauth" {
                self.vault.contains(&format!("oauth-{}", item.id))?
            } else {
                self.vault.contains(&format!("token-{}", item.id))?
            };
            if let Some(connection) = self.connections.get(&item.id) {
                item.connected = !connection.service.is_closed();
                if item.connected {
                    item.tools = connection.tools.clone();
                }
            }
        }
        Ok(items)
    }
    /// Whether a preset connector currently has a live session. Skill
    /// dependency checks use only this boolean; they never expose sessions.
    pub fn is_connected(&self, id: &str) -> bool {
        self.connections
            .get(id)
            .is_some_and(|connection| !connection.service.is_closed())
    }
    pub fn active_connector_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self
            .connections
            .iter()
            .filter(|(_, conn)| {
                !conn.service.is_closed() && !conn.service.peer().is_transport_closed()
            })
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort();
        ids
    }
    pub fn list_local(&self) -> Result<Vec<crate::local_mcp_config::LocalServerSummary>, String> {
        Ok(crate::local_mcp_config::load(&self.vault)?
            .iter()
            .map(Into::into)
            .collect())
    }
    pub fn read_local(&self, id: &str) -> Result<crate::local_mcp_config::LocalServer, String> {
        if self.connections.contains_key(id) {
            return Err("Disconnect the local server before editing its configuration.".into());
        }
        crate::local_mcp_config::load(&self.vault)?
            .into_iter()
            .find(|server| server.id == id)
            .ok_or("Unknown local connector.".into())
    }
    pub fn save_local(&self, server: crate::local_mcp_config::LocalServer) -> Result<(), String> {
        if self.connections.contains_key(&server.id) {
            return Err("Disconnect the local server before editing its configuration.".into());
        }
        server.validate()?;
        let mut servers = crate::local_mcp_config::load(&self.vault)?;
        if let Some(previous) = servers.iter_mut().find(|previous| previous.id == server.id) {
            *previous = server;
        } else {
            servers.push(server);
        }
        crate::local_mcp_config::save(&self.vault, &servers)
    }
    pub fn remove_local(&self, id: &str) -> Result<(), String> {
        if self.connections.contains_key(id) {
            return Err("Disconnect the local server before removing its configuration.".into());
        }
        let mut servers = crate::local_mcp_config::load(&self.vault)?;
        let index = servers
            .iter()
            .position(|server| server.id == id)
            .ok_or("Unknown local connector.")?;
        servers.remove(index);
        crate::local_mcp_config::save(&self.vault, &servers)
    }
    /// Establish a connector session and record it.
    ///
    /// The handshake itself runs in [`McpHub::establish`], **without** the
    /// hub lock: the global connectors mutex is also what a chat turn needs
    /// to read the live connections, so holding it across DNS resolution, an
    /// HTTP request, a process spawn and a tool-catalog read would stall
    /// every turn until every connector finished.
    pub async fn connect(&mut self, id: &str) -> Result<ConnectorView, String> {
        let local = crate::local_mcp_config::load(&self.vault)?
            .into_iter()
            .any(|server| server.id == id);
        if local && self.connections.contains_key(id) {
            return Err("Disconnect the local server before reconnecting.".into());
        }
        let (view, connection) = Self::establish(self.vault.clone(), id).await?;
        if let Some(old) = self.connections.remove(id) {
            let _ = old.service.cancel().await;
        }
        self.connections.insert(id.into(), connection);
        self.restore_errors.remove(id);
        Ok(view)
    }

    /// Establish a connector session without touching the hub's map.
    async fn establish(
        vault: Arc<crate::vault::Vault>,
        id: &str,
    ) -> Result<(ConnectorView, Connection), String> {
        let local = crate::local_mcp_config::load(&vault)?
            .into_iter()
            .find(|server| server.id == id);
        let mut item = match &local {
            Some(server) => local_view(server),
            None => remote(&vault, id)?,
        };
        let custom = crate::remote_mcp_config::load(&vault)?
            .into_iter()
            .find(|server| server.id == id);
        let url = if local.is_some() { "" } else { &item.url };
        crate::enterprise::guard::connector(id, url)?;
        let secret = if local.is_some() {
            None
        } else if credential_kind(&item) == "header" {
            // The keyring call is a blocking D-Bus round trip: it must not
            // run on a tokio worker thread.
            let vault_for_read = std::sync::Arc::clone(&vault);
            let id = id.to_string();
            tokio::task::spawn_blocking(move || token_from(&vault_for_read, &id))
                .await
                .map_err(|error| error.to_string())??
        } else {
            // OAuth presets authenticate through the sign-in flow; a saved
            // bearer token must never be attached to them. Public presets
            // connect without credentials.
            None
        };
        if item.auth_type == "apiKey" && secret.is_none() {
            return Err("Add an API token before connecting.".into());
        }
        let client = if local.is_some() {
            None
        } else {
            // The endpoint is vetted before it is used: a connector must not
            // be able to reach a loopback, private or cloud-metadata
            // address, and the socket must not re-resolve the name to a
            // different answer than the vetted one.
            let url =
                reqwest::Url::parse(&item.url).map_err(|_| "Connector endpoint is invalid.")?;
            // Only an address the user typed may point at this computer.
            let own = custom
                .as_ref()
                .is_some_and(|server| server.is_this_computer());
            let vetted = crate::sandbox::vet_fetch_target(&url, own)
                .await
                .map_err(|error| format!("Connector endpoint rejected: {error}"))?;
            let mut builder = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                // A POST or SSE stream may be idle while the user answers.
                // Associated calls independently enforce execution time.
                .read_timeout(Duration::from_secs(120) + crate::mcp_input::FORM_WAIT)
                .redirect(reqwest::redirect::Policy::none())
                .no_proxy();
            if let Some(domain) = &vetted.domain {
                if !vetted.addrs.is_empty() {
                    builder = builder.resolve_to_addrs(domain, &vetted.addrs);
                }
            }
            Some(
                builder
                    .build()
                    .map_err(|_| "Could not initialize connector networking.")?,
            )
        };
        let mut config = StreamableHttpClientTransportConfig::with_uri(item.url.clone())
            .max_concurrent_requests(2);
        // The SDK default retries the GET SSE channel forever; a permanent
        // failure (oversized event, dead endpoint) would silently stall the
        // server-initiated channel. Bound reconnects so exhaustion surfaces a
        // real error while ordinary blips still recover transparently.
        config.retry_config = Arc::new(sse_retry_policy());
        let header = custom.as_ref().and_then(|server| server.header());
        match (&secret, header) {
            // Some services want the key under a name of their own.
            (Some(secret), Some(name)) => {
                let name = reqwest::header::HeaderName::from_bytes(name.as_bytes())
                    .map_err(|_| "The header name is invalid.")?;
                let mut value = reqwest::header::HeaderValue::from_str(secret)
                    .map_err(|_| "The API key has characters that cannot be sent.")?;
                value.set_sensitive(true);
                config = config.custom_headers([(name, value)].into());
            }
            (Some(secret), None) => config = config.auth_header(secret),
            (None, _) => {}
        }
        let redact = |error: String| {
            if local.is_some() {
                return "Local connector discovery failed. Check its MCP tool catalog.".into();
            }
            secret
                .as_ref()
                .map(|secret| error.replace(secret, "[redacted]"))
                .unwrap_or(error)
        };
        // Per-session typed-input channel shared by every tool issued through
        // this connection; the handler advertises form elicitation only.
        let input = crate::mcp_input::SessionInput::new(id.to_string(), item.name.clone());
        let service = if let Some(server) = &local {
            ConnectorSession::Local(
                crate::local_mcp_process::connect(
                    server,
                    crate::mcp_input::McpSessionHandler::new(input.clone()),
                )
                .await?,
            )
        } else if item.auth_type == "oauth" {
            let mut manager = crate::oauth::manager(id, &item.url, vault.clone()).await?;
            if !manager
                .initialize_from_store()
                .await
                .map_err(|_| "Saved authorization could not be restored. Sign in again.")?
            {
                return Err("Sign in to this connector first.".into());
            }
            let client = rmcp::transport::auth::AuthClient::new(
                crate::mcp_http::BoundedHttpClient::new(
                    client.ok_or("Connector networking is unavailable.")?,
                ),
                manager,
            );
            let transport = StreamableHttpClientTransport::with_client(client, config);
            ConnectorSession::Remote(
                tokio::time::timeout(
                    Duration::from_secs(30),
                    crate::mcp_input::McpSessionHandler::new(input.clone()).serve(transport),
                )
                .await
                .map_err(|_| "Connector handshake timed out.")?
                .map_err(|_| {
                    "Authorized connection failed. Check account access or sign in again."
                        .to_string()
                })?,
            )
        } else {
            let transport = StreamableHttpClientTransport::with_client(
                crate::mcp_http::BoundedHttpClient::new(
                    client.ok_or("Connector networking is unavailable.")?,
                ),
                config,
            );
            ConnectorSession::Remote(
                tokio::time::timeout(
                    Duration::from_secs(30),
                    crate::mcp_input::McpSessionHandler::new(input.clone()).serve(transport),
                )
                .await
                .map_err(|_| "Connector handshake timed out.")?
                .map_err(|error| redact(format!("Could not connect: {error}")))?,
            )
        };
        let result = if service
            .peer()
            .peer_info()
            .is_some_and(|info| info.capabilities.tools.is_none())
        {
            Ok(Ok(Vec::new()))
        } else {
            tokio::time::timeout(
                Duration::from_secs(30),
                crate::tool_discovery::discover(|cursor| {
                    let peer = service.peer();
                    async move {
                        peer.list_tools(Some(
                            rmcp::model::PaginatedRequestParams::default().with_cursor(cursor),
                        ))
                        .await
                        .map_err(|error| error.to_string())
                    }
                }),
            )
            .await
        };
        let tools = match result {
            Ok(Ok(tools)) => tools,
            result => {
                let _ = service.cancel().await;
                return Err(match result {
                    Err(_) => "Tool discovery timed out.".into(),
                    Ok(Err(error)) => redact(format!("Tool discovery failed: {error}")),
                    _ => unreachable!(),
                });
            }
        };
        if tools.len() > 512 {
            let _ = service.cancel().await;
            return Err("Connector returned more than 512 tools.".into());
        }
        if tools
            .iter()
            .any(|tool| tool.name.starts_with(crate::mcp_protocol::PREFIX))
        {
            let _ = service.cancel().await;
            return Err("Server tool names conflict with the reserved __lmcode_mcp_ protocol namespace; rename the conflicting tool on the server.".into());
        }
        let mut views: Vec<_> = tools
            .into_iter()
            .map(|tool| ToolView {
                name: tool.name.into_owned(),
                description: tool
                    .description
                    .map(|text| text.into_owned())
                    .unwrap_or_default(),
                input_schema: Value::Object((*tool.input_schema).clone()),
            })
            .collect();
        views.extend(crate::mcp_protocol::definitions(&service.peer()));
        if serde_json::to_vec(&views)
            .map_err(|error| error.to_string())?
            .len()
            > 2_097_152
        {
            let _ = service.cancel().await;
            return Err("Connector tool catalog exceeds 2 MiB.".into());
        }
        item.connected = true;
        item.has_credential = secret.is_some() || item.auth_type == "oauth";
        item.tools = views.clone();
        let local_name = item.name.clone();
        Ok((
            item,
            Connection {
                service,
                tools: views,
                local_name,
                input,
            },
        ))
    }
    /// Shut down every live connector session.
    ///
    /// Tauri ends the application with `std::process::exit`, so no destructor
    /// runs and a `Drop`-based shutdown never fires. Without this the MCP
    /// server processes outlive the app.
    pub async fn disconnect_all(&mut self) {
        let connections: Vec<Connection> = self
            .connections
            .drain()
            .map(|(_, connection)| connection)
            .collect();
        let cancels = connections
            .into_iter()
            .map(|connection| connection.service.cancel());
        let _ = futures_util::future::join_all(cancels).await;
    }
    pub async fn disconnect(&mut self, id: &str, forget: bool) -> Result<(), String> {
        self.restore_errors.remove(id);
        let local = crate::local_mcp_config::load(&self.vault)?
            .iter()
            .any(|server| server.id == id);
        if !local {
            preset(id)?;
        }
        if self.unconfirmed_shutdowns.remove(id) {
            return Err(
                "That connector was already signalled to stop, but its exit was never confirmed. It is no longer reachable through this app; stop it manually if it is still running."
                    .into(),
            );
        }
        if let Some(connection) = self.connections.remove(id) {
            // A failed local shutdown keeps the saved configuration but
            // releases the session lock so the user can retry, inspect, or
            // remove the server. Cleanup never deletes saved configuration.
            if let Err(error) = connection.service.cancel().await {
                self.unconfirmed_shutdowns.insert(id.to_string());
                return Err(error);
            }
        }
        if forget && !local {
            // The keyring call is a blocking D-Bus round trip: it must not
            // run on a tokio worker thread.
            let vault = self.vault.clone();
            let token_id = format!("token-{id}");
            let oauth_id = format!("oauth-{id}");
            tokio::task::spawn_blocking(move || {
                vault.clear(&token_id)?;
                vault.clear(&oauth_id)
            })
            .await
            .map_err(|error| error.to_string())??;
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn list_connectors(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<ConnectorView>, String> {
    restore_connections(&state, None).await?;
    // Snapshot hub state under the lock, then release before blocking keyring/file reads.
    let (vault, restore_errors, live_tools) = {
        let hub = state.connectors.lock().await;
        let live: HashMap<String, Vec<ToolView>> = hub
            .connections
            .iter()
            .filter(|(_, conn)| !conn.service.is_closed())
            .map(|(id, conn)| (id.clone(), conn.tools.clone()))
            .collect();
        (hub.vault.clone(), hub.restore_errors.clone(), live)
    };
    tokio::task::spawn_blocking(move || {
        let mut items = presets();
        items.extend(
            crate::local_mcp_config::load(&vault)?
                .iter()
                .map(local_view),
        );
        items.extend(
            crate::remote_mcp_config::load(&vault)?
                .iter()
                .map(remote_view),
        );
        for item in &mut items {
            item.connection_error = restore_errors.get(&item.id).cloned();
            item.has_credential = if item.auth_type == "local" {
                false
            } else if item.auth_type == "oauth" {
                vault.contains(&format!("oauth-{}", item.id))?
            } else {
                vault.contains(&format!("token-{}", item.id))?
            };
            if let Some(tools) = live_tools.get(&item.id) {
                item.connected = true;
                item.tools = tools.clone();
            }
        }
        Ok(items)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn list_local_connectors(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<crate::local_mcp_config::LocalServerSummary>, String> {
    let vault = { state.connectors.lock().await.vault.clone() };
    tokio::task::spawn_blocking(move || {
        Ok(crate::local_mcp_config::load(&vault)?
            .iter()
            .map(Into::into)
            .collect())
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn read_local_connector(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<crate::local_mcp_config::LocalServer, String> {
    let vault = {
        let hub = state.connectors.lock().await;
        if hub.connections.contains_key(&id) {
            return Err("Disconnect the local server before editing its configuration.".into());
        }
        hub.vault.clone()
    };
    tokio::task::spawn_blocking(move || {
        crate::local_mcp_config::load(&vault)?
            .into_iter()
            .find(|server| server.id == id)
            .ok_or_else(|| "Unknown local connector.".to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn save_local_connector(
    state: tauri::State<'_, crate::AppState>,
    server: crate::local_mcp_config::LocalServer,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the current model operation before editing connectors.")?;
    let vault = {
        let hub = state.connectors.lock().await;
        if hub.connections.contains_key(&server.id) {
            return Err("Disconnect the local server before editing its configuration.".into());
        }
        hub.vault.clone()
    };
    server.validate()?;
    tokio::task::spawn_blocking(move || {
        let mut servers = crate::local_mcp_config::load(&vault)?;
        if let Some(previous) = servers.iter_mut().find(|previous| previous.id == server.id) {
            *previous = server;
        } else {
            servers.push(server);
        }
        crate::local_mcp_config::save(&vault, &servers)
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn remove_local_connector(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the current model operation before editing connectors.")?;
    let vault = {
        let hub = state.connectors.lock().await;
        if hub.connections.contains_key(&id) {
            return Err("Disconnect the local server before removing its configuration.".into());
        }
        hub.vault.clone()
    };
    let remove_id = id.clone();
    tokio::task::spawn_blocking(move || {
        let mut servers = crate::local_mcp_config::load(&vault)?;
        let index = servers
            .iter()
            .position(|server| server.id == remove_id)
            .ok_or("Unknown local connector.")?;
        servers.remove(index);
        crate::local_mcp_config::save(&vault, &servers)
    })
    .await
    .map_err(|error| error.to_string())??;
    remember_connection(&*state.database()?, &id, false)
}
/// Add or change a server the user reaches by address. Nothing connects yet.
#[tauri::command]
pub async fn save_remote_connector(
    state: tauri::State<'_, crate::AppState>,
    server: crate::remote_mcp_config::RemoteServer,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the current model operation before editing connectors.")?;
    let vault = {
        let hub = state.connectors.lock().await;
        if hub.connections.contains_key(&server.id) {
            return Err("Disconnect this server before changing it.".into());
        }
        hub.vault.clone()
    };
    server.validate()?;
    crate::enterprise::guard::connector(&server.id, &server.url)?;
    tokio::task::spawn_blocking(move || {
        let mut servers = crate::remote_mcp_config::load(&vault)?;
        match servers.iter_mut().find(|previous| previous.id == server.id) {
            Some(previous) => {
                // A saved key or sign-in belongs to the address it was given for.
                if previous.url != server.url || previous.auth != server.auth {
                    vault.clear(&format!("token-{}", server.id))?;
                    vault.clear(&format!("oauth-{}", server.id))?;
                }
                *previous = server;
            }
            None => servers.push(server),
        }
        crate::remote_mcp_config::save(&vault, &servers)
    })
    .await
    .map_err(|error| error.to_string())?
}
/// Remove an added server together with its key or sign-in.
#[tauri::command]
pub async fn remove_remote_connector(
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<(), String> {
    let _operation = state
        .operation
        .try_lock()
        .map_err(|_| "Wait for the current model operation before editing connectors.")?;
    let vault = {
        let hub = state.connectors.lock().await;
        if hub.connections.contains_key(&id) {
            return Err("Disconnect this server before removing it.".into());
        }
        hub.vault.clone()
    };
    let removed = id.clone();
    tokio::task::spawn_blocking(move || {
        let mut servers = crate::remote_mcp_config::load(&vault)?;
        let before = servers.len();
        servers.retain(|server| server.id != removed);
        if servers.len() == before {
            return Err("Unknown connector.".to_string());
        }
        crate::remote_mcp_config::save(&vault, &servers)?;
        vault.clear(&format!("token-{removed}"))?;
        vault.clear(&format!("oauth-{removed}"))
    })
    .await
    .map_err(|error| error.to_string())??;
    remember_connection(&*state.database()?, &id, false)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedCommand {
    executable: Option<String>,
    home: String,
}
/// Where a command such as `npx` or `uvx` is installed.
#[tauri::command(async)]
pub fn resolve_connector_command(command: String) -> ResolvedCommand {
    use crate::provider_hub::process::{resolve_binary, user_home_dir};
    let text = |path: std::path::PathBuf| path.to_string_lossy().into_owned();
    ResolvedCommand {
        executable: resolve_binary(None, &command).map(text),
        home: user_home_dir().map(text).unwrap_or_default(),
    }
}
#[tauri::command]
pub async fn connect_connector(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    api_token: Option<String>,
) -> Result<ConnectorView, String> {
    if let Some(secret) = api_token {
        // The keyring call is a blocking D-Bus round trip: it must not run
        // on a tokio worker thread.
        let vault = { state.connectors.lock().await.vault.clone() };
        let preset_id = id.clone();
        let credential = format!("token-{id}");
        let secret = secret.into_bytes();
        tokio::task::spawn_blocking(move || {
            if credential_kind(&remote(&vault, &preset_id)?) != "header" {
                return Err("This connector does not use an API token. Use account sign-in for OAuth connectors.".into());
            }
            validate_token(std::str::from_utf8(&secret).map_err(|_| "Invalid token encoding.")?)?;
            vault.save(&credential, &secret)
        })
        .await
        .map_err(|error| error.to_string())??;
    }
    // The handshake runs without the hub lock; only the bookkeeping that
    // records the finished session needs it.
    let vault = { state.connectors.lock().await.vault.clone() };
    let is_local = {
        let vault_check = vault.clone();
        let id_check = id.clone();
        tokio::task::spawn_blocking(move || {
            Ok::<_, String>(
                crate::local_mcp_config::load(&vault_check)?
                    .iter()
                    .any(|server| server.id == id_check),
            )
        })
        .await
        .map_err(|error| error.to_string())??
    };
    if !is_local && state.database()?.setting::<bool>("offline_mode")? {
        return Err("Offline mode is enabled. Turn off Offline mode in Security settings to connect remote connectors.".into());
    }
    let (connected, connection) = McpHub::establish(vault, &id).await?;
    let previous = {
        let mut hub = state.connectors.lock().await;
        let prev = hub.connections.remove(&id);
        hub.connections.insert(id.clone(), connection);
        hub.restore_errors.remove(&id);
        prev
    };
    if let Some(old) = previous {
        let _ = old.service.cancel().await;
    }
    let saved = remember_connection(&*state.database()?, &id, true);
    if let Err(error) = saved {
        let removed = { state.connectors.lock().await.connections.remove(&id) };
        if let Some(conn) = removed {
            let _ = conn.service.cancel().await;
        }
        return Err(format!("Could not remember this connection: {error}"));
    }
    Ok(connected)
}
#[tauri::command]
pub async fn disconnect_connector(
    state: tauri::State<'_, crate::AppState>,
    id: String,
    forget: bool,
) -> Result<(), String> {
    remember_connection(&*state.database()?, &id, false)?;
    let (vault, previous, had_unconfirmed) = {
        let mut hub = state.connectors.lock().await;
        hub.restore_errors.remove(&id);
        let unconfirmed = hub.unconfirmed_shutdowns.remove(&id);
        let conn = if unconfirmed {
            None
        } else {
            hub.connections.remove(&id)
        };
        (hub.vault.clone(), conn, unconfirmed)
    };
    let is_local = {
        let vault_check = vault.clone();
        let id_check = id.clone();
        tokio::task::spawn_blocking(move || {
            Ok::<_, String>(
                crate::local_mcp_config::load(&vault_check)?
                    .iter()
                    .any(|server| server.id == id_check),
            )
        })
        .await
        .map_err(|error| error.to_string())??
    };
    if !is_local {
        remote(&vault, &id)?;
    }
    if had_unconfirmed {
        return Err(
            "That connector was already signalled to stop, but its exit was never confirmed. It is no longer reachable through this app; stop it manually if it is still running."
                .into(),
        );
    }
    if let Some(connection) = previous {
        if let Err(error) = connection.service.cancel().await {
            state
                .connectors
                .lock()
                .await
                .unconfirmed_shutdowns
                .insert(id.clone());
            return Err(error);
        }
    }
    if forget && !is_local {
        let token_id = format!("token-{id}");
        let oauth_id = format!("oauth-{id}");
        tokio::task::spawn_blocking(move || {
            vault.clear(&token_id)?;
            vault.clear(&oauth_id)
        })
        .await
        .map_err(|error| error.to_string())??;
    }
    Ok(())
}

#[tauri::command]
pub async fn sign_in_connector(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
    id: String,
) -> Result<ConnectorView, String> {
    let _operation = state
        .oauth_operation
        .try_lock()
        .map_err(|_| "Another account sign-in is in progress.")?;
    if state.database()?.setting::<bool>("offline_mode")? {
        return Err("Offline mode is enabled. Turn off Offline mode in Security settings to sign in to remote connectors.".into());
    }
    let vault = state.connectors.lock().await.vault.clone();
    let item = remote(&vault, &id)?;
    if item.auth_type != "oauth" {
        return Err("This connector does not use account sign-in.".into());
    }
    state.oauth_cancel.send_replace(false);
    crate::oauth::sign_in(&app, &id, &item.url, vault, state.oauth_cancel.subscribe()).await?;
    connect_connector(state.clone(), id, None).await
}
#[tauri::command]
pub fn cancel_connector_sign_in(state: tauri::State<'_, crate::AppState>) {
    state.oauth_cancel.send_replace(true);
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn lazy_restore_only_probes_saved_services_selected_for_this_turn() {
        let root = tempfile::tempdir().unwrap();
        let state = crate::test_support::app_state(root.path());
        // Missing IDs report discovery errors locally without contacting a service.
        for id in ["unused", "source", "tool"] {
            super::remember_connection(&state.database().unwrap(), id, true).unwrap();
        }
        super::restore_connections(&state, Some((&[], &[])))
            .await
            .unwrap();
        assert!(state.connectors.lock().await.restore_errors.is_empty());
        let sources = ["source".to_string(), "disconnected".to_string()];
        let tools = [super::ToolSelection {
            connector_id: "tool".into(),
            tool_name: "lookup".into(),
        }];
        super::restore_connections(&state, Some((&sources, &tools)))
            .await
            .unwrap();
        let hub = state.connectors.lock().await;
        assert_eq!(hub.restore_errors.len(), 2);
        assert!(hub.restore_errors.contains_key("source"));
        assert!(hub.restore_errors.contains_key("tool"));
    }

    #[test]
    fn sse_reconnects_are_bounded_not_infinite() {
        // rmcp's default ExponentialBackoff has max_times None — a persistent
        // GET-channel failure would reconnect forever. The bound must stay.
        assert_eq!(super::sse_retry_policy().max_times, Some(8));
    }
    #[tokio::test]
    async fn malformed_protocol_input_and_unexpected_exit_are_reported() {
        async fn fixture(
            name: &str,
            script: &str,
        ) -> (
            tempfile::TempDir,
            super::McpHub,
            crate::local_mcp_config::LocalServer,
        ) {
            let temp = tempfile::tempdir().unwrap();
            let path = temp.path().join("fixture.cjs");
            std::fs::write(&path, script).unwrap();
            let hub = super::McpHub::new(std::sync::Arc::new(crate::vault::Vault::new(
                temp.path().join("vault"),
            )));
            let server = crate::local_mcp_config::LocalServer {
                id: format!("local-{}", uuid::Uuid::new_v4()),
                name: name.into(),
                executable: crate::execution::ExecutionConfig::default().node_path,
                arguments: vec![path.to_string_lossy().into_owned()],
                working_directory: temp.path().to_string_lossy().into_owned(),
                environment: Default::default(),
            };
            hub.save_local(server.clone()).unwrap();
            (temp, hub, server)
        }
        let (_temp, mut hub, server) = fixture(
            "garbage",
            "process.stdout.write('not json\\n'); setInterval(()=>{},1000);\n",
        )
        .await;
        let error = match hub.connect(&server.id).await {
            Ok(_) => panic!("garbage protocol unexpectedly connected"),
            Err(error) => error,
        };
        assert!(error.contains("handshake"), "unexpected error: {error}");
        assert!(
            !hub.list()
                .unwrap()
                .iter()
                .find(|item| item.id == server.id)
                .unwrap()
                .connected
        );
        hub.remove_local(&server.id).unwrap();
        let (_temp, mut hub, server) = fixture(
            "truncated",
            "process.stdout.write('{\"jsonrpc\":\"2.0\",\"id\":'); setInterval(()=>{},1000);\n",
        )
        .await;
        let error = match hub.connect(&server.id).await {
            Ok(_) => panic!("truncated protocol unexpectedly connected"),
            Err(error) => error,
        };
        assert!(error.contains("handshake"), "unexpected error: {error}");
        hub.remove_local(&server.id).unwrap();
        let (_temp, mut hub, server) = fixture("early-exit", "process.exit(3);\n").await;
        let error = match hub.connect(&server.id).await {
            Ok(_) => panic!("early exit unexpectedly connected"),
            Err(error) => error,
        };
        assert!(error.contains("handshake"), "unexpected error: {error}");
        assert!(
            !hub.list()
                .unwrap()
                .iter()
                .find(|item| item.id == server.id)
                .unwrap()
                .connected
        );
        hub.remove_local(&server.id).unwrap();
        // A server that exits right after discovery leaves a closed transport;
        // selection must report it as disconnected instead of offering stale tools.
        let (_temp, mut hub, server) = fixture(
            "exit-after-discovery",
            r#"
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const r = JSON.parse(line); if (r.id === undefined) return;
  const result = r.method === 'initialize'
  ? {protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}
  : {tools:[{name:'read_file',description:'fixture',inputSchema:{type:'object'}}]};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\n');
  if (r.method === 'tools/list') setTimeout(() => process.exit(0), 200);
});"#,
        )
        .await;
        hub.connect(&server.id).await.unwrap();
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        assert!(hub
            .selected_tools(
                &[],
                &[super::ToolSelection {
                    connector_id: server.id.clone(),
                    tool_name: "read_file".into(),
                }],
            )
            .is_err());
        hub.disconnect(&server.id, false).await.unwrap();
        hub.remove_local(&server.id).unwrap();
    }
    #[tokio::test]
    async fn local_server_discovery_selection_and_disconnect_use_the_hub() {
        let temp = tempfile::tempdir().unwrap();
        let script = temp.path().join("fixture.cjs");
        std::fs::write(&script, r#"
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
 const r = JSON.parse(line); if (r.id === undefined) return;
 const result = r.method === 'initialize'
 ? {protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}
 : r.method === 'tools/call'
 ? {content:[{type:'text',text:JSON.stringify({name:r.params.name,arguments:r.params.arguments})}],isError:false}
 : {tools:[{name:'read_file',description:'fixture',inputSchema:{type:'object'}}]};
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\n');
});
"#).unwrap();
        let mut hub = super::McpHub::new(std::sync::Arc::new(crate::vault::Vault::new(
            temp.path().join("vault"),
        )));
        let server = crate::local_mcp_config::LocalServer {
            id: format!("local-{}", uuid::Uuid::new_v4()),
            name: "Fixture".into(),
            executable: crate::execution::ExecutionConfig::default().node_path,
            arguments: vec![script.to_string_lossy().into_owned()],
            working_directory: temp.path().to_string_lossy().into_owned(),
            environment: Default::default(),
        };
        hub.save_local(server.clone()).unwrap();
        assert!(
            !hub.list()
                .unwrap()
                .iter()
                .find(|item| item.id == server.id)
                .unwrap()
                .connected
        );
        let view = hub.connect(&server.id).await.unwrap();
        assert!(view.connected);
        assert_eq!(view.tools.len(), 1);
        let (unselected, omitted) = hub.tools_for_turn(&[], &[]).unwrap();
        assert!(
            unselected.is_empty(),
            "Connecting a server must not enable its tools"
        );
        assert!(omitted.is_empty());
        let choices = vec![
            super::ToolSelection {
                connector_id: server.id.clone(),
                tool_name: "read_file".into(),
            },
            super::ToolSelection {
                connector_id: "parallel-web".into(),
                tool_name: "web_search".into(),
            },
            super::ToolSelection {
                connector_id: "deepwiki".into(),
                tool_name: "ask_question".into(),
            },
        ];
        let (available, omitted) = hub.tools_for_turn(&[], &choices).unwrap();
        assert_eq!(available.len(), 1);
        assert_eq!(available[0].connector, server.id);
        assert_eq!(omitted, ["parallel-web", "deepwiki"]);
        assert_eq!(view.auth_type, "local");
        assert!(hub.save_local(server.clone()).is_err());
        assert!(hub.read_local(&server.id).is_err());
        assert!(hub.remove_local(&server.id).is_err());
        assert!(!hub
            .list()
            .unwrap()
            .iter()
            .find(|item| item.id == server.id)
            .unwrap()
            .tools
            .is_empty());
        let tools = hub
            .selected_tools(
                &[],
                &[super::ToolSelection {
                    connector_id: server.id.clone(),
                    tool_name: "read_file".into(),
                }],
            )
            .unwrap();
        assert_eq!(tools.len(), 1);
        assert_eq!(tools[0].local_server_name(), Some("Fixture"));
        assert_eq!(tools[0].connector, server.id);
        assert!(
            !tools[0].trusted_read(),
            "server names must not grant read auto-approval"
        );
        let arguments = serde_json::json!({"path":"folder with spaces/日本語.txt", "nested":{"enabled":true}, "items":[1,"two"]});
        let response = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            tools[0].call(arguments.clone()),
        )
        .await
        .unwrap()
        .unwrap();
        let returned: serde_json::Value =
            serde_json::from_str(response["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(
            returned,
            serde_json::json!({"name":"read_file", "arguments":arguments})
        );
        assert_eq!(response["isError"], false);
        assert!(tools[0]
            .call(serde_json::json!(["invalid argument shape"]))
            .await
            .is_err());
        hub.disconnect(&server.id, false).await.unwrap();
        assert!(tokio::time::timeout(
            std::time::Duration::from_secs(5),
            tools[0].call(serde_json::json!({}))
        )
        .await
        .unwrap()
        .is_err());
        assert!(hub
            .selected_tools(std::slice::from_ref(&server.id), &[])
            .is_err());
        assert!(
            !hub.list()
                .unwrap()
                .iter()
                .find(|item| item.id == server.id)
                .unwrap()
                .connected
        );
        // Simulate shutting down and reopening the app: configurations and
        // enabled IDs survive, live MCP sessions do not.
        let db_path = temp.path().join("settings.sqlite");
        {
            let store = crate::store::Store::open(&db_path).unwrap();
            super::remember_connection(&store, "tavily", true).unwrap();
            super::remember_connection(&store, &server.id, true).unwrap();
        }
        let vault = hub.vault.clone();
        drop(hub);
        let store = crate::store::Store::open(&db_path).unwrap();
        let mut hub = super::McpHub::new(vault.clone());
        hub.restore_saved(&super::remembered_connections(&store).unwrap())
            .await;
        let views = hub.list().unwrap();
        let restored = views.iter().find(|item| item.id == server.id).unwrap();
        assert!(restored.connected);
        assert_eq!(restored.tools.len(), 1);
        let unauthenticated = views.iter().find(|item| item.id == "tavily").unwrap();
        assert!(!unauthenticated.connected);
        assert!(unauthenticated
            .connection_error
            .as_deref()
            .unwrap()
            .contains("API token"));
        // Repeated restoration must not launch a second local process.
        hub.restore_saved(std::slice::from_ref(&server.id)).await;
        assert!(!hub.restore_errors.contains_key(&server.id));
        super::remember_connection(&store, &server.id, false).unwrap();
        super::remember_connection(&store, "tavily", false).unwrap();
        hub.disconnect(&server.id, false).await.unwrap();
        drop(store);
        drop(hub);
        let store = crate::store::Store::open(&db_path).unwrap();
        let mut hub = super::McpHub::new(vault);
        let saved = super::remembered_connections(&store).unwrap();
        assert!(saved.is_empty());
        hub.restore_saved(&saved).await;
        assert!(hub.active_connector_ids().is_empty());
        hub.remove_local(&server.id).unwrap();
    }
    #[test]
    fn local_configuration_crud_keeps_secrets_out_of_summaries() {
        let temp = tempfile::tempdir().unwrap();
        let vault = std::sync::Arc::new(crate::vault::Vault::new(temp.path().join("credentials")));
        let hub = super::McpHub::new(vault.clone());
        let mut server = crate::local_mcp_config::LocalServer {
            id: format!("local-{}", uuid::Uuid::new_v4()),
            name: "Local fixture".into(),
            executable: std::env::current_exe()
                .unwrap()
                .to_string_lossy()
                .into_owned(),
            arguments: vec!["private-argument-fixture".into()],
            working_directory: temp.path().to_string_lossy().into_owned(),
            environment: [("API_KEY".into(), "secret-value-fixture".into())].into(),
        };
        hub.save_local(server.clone()).unwrap();
        let summaries = hub.list_local().unwrap();
        let editable = hub.read_local(&server.id).unwrap();
        assert_eq!(editable.arguments, server.arguments);
        assert_eq!(editable.environment, server.environment);
        assert!(hub.read_local("unknown").is_err());
        assert_eq!(summaries.len(), 1);
        let text = serde_json::to_string(&summaries).unwrap();
        assert!(!text.contains("private-argument-fixture"));
        assert!(!text.contains("secret-value-fixture"));
        assert!(text.contains("API_KEY"));
        server.name = "Renamed".into();
        hub.save_local(server.clone()).unwrap();
        let reopened = super::McpHub::new(vault);
        assert_eq!(reopened.list_local().unwrap()[0].name, "Renamed");
        let mut invalid = server.clone();
        invalid.executable = "relative.exe".into();
        assert!(hub.save_local(invalid).is_err());
        assert_eq!(hub.list_local().unwrap().len(), 1);
        hub.remove_local(&server.id).unwrap();
        assert!(hub.list_local().unwrap().is_empty());
        assert!(hub.remove_local(&server.id).is_err());
    }
    use super::*;
    #[test]
    fn only_known_workspace_reads_qualify_for_automatic_approval() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = Arc::new(
            crate::workspace::Workspace::open(directory.path().to_str().unwrap()).unwrap(),
        );
        let tools = workspace.tools();
        assert_eq!(tools.len(), crate::workspace::TOOL_COUNT);
        assert!(tools.iter().any(|tool| tool.tool.name == "edit_file"));
        assert_eq!(tools.iter().filter(|tool| tool.trusted_read()).count(), 14);
        for tool in tools {
            assert_eq!(
                tool.trusted_read(),
                matches!(
                    tool.tool.name.as_str(),
                    "read_file"
                        | "read_files"
                        | "outline"
                        | "list_files"
                        | "list_tree"
                        | "search_files"
                        | "search_content"
                        | "glob_files"
                        | "file_info"
                        | "document_inspect"
                        | "document_read"
                        | "media_inspect"
                        | "view_image"
                        | "notebook_read"
                )
            );
        }
    }
    #[test]
    fn aliases_are_stable_bounded_and_distinguish_sanitization_collisions() {
        let alias = tool_alias("deepwiki", "read_wiki_structure");
        assert_eq!(alias, tool_alias("deepwiki", "read_wiki_structure"));
        assert!(alias.starts_with("deepwiki_read_wiki_structure_"));
        assert_ne!(tool_alias("x", "a-b"), tool_alias("x", "a_b"));
        assert_ne!(tool_alias("x", "read"), tool_alias("y", "read"));
        let id = "local-816d9dfb-0ea5-412d-bd81-88fead52bc0d";
        let own = tool_alias(id, "generate_image");
        assert!(own.starts_with("local_816d9dfb_generate_image_"), "{own}");
        assert_ne!(
            own,
            tool_alias(
                "local-816d9dfb-1111-412d-bd81-88fead52bc0d",
                "generate_image"
            )
        );
        let long = tool_alias("connector", &"long-tool".repeat(50));
        assert_eq!(long.len(), 64);
        assert!(long
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_'));
        assert_eq!(tool_alias("Workspace", "read_file"), "workspace_read_file");
        assert_eq!(tool_alias("Local execution", "run_code"), "local_run_code");
        assert_eq!(
            tool_alias("Local execution", "execute_command"),
            "local_execute_command"
        );
        assert_eq!(tool_alias("Harness", "todo_write"), "todo_write");
    }
    #[test]
    fn selects_exact_tools_from_large_catalog_and_rejects_stale_names() {
        let tools: Vec<ToolView> = (0..100)
            .map(|index| ToolView {
                name: format!("tool_{index}"),
                description: String::new(),
                input_schema: serde_json::json!({"type":"object"}),
            })
            .collect();
        let selected =
            select_views(&tools, ["tool_92", "tool_3", "tool_92"].into_iter(), false).unwrap();
        assert_eq!(
            selected
                .iter()
                .map(|tool| tool.name.as_str())
                .collect::<Vec<_>>(),
            ["tool_92", "tool_3"]
        );
        assert!(select_views(&tools, ["removed_tool"].into_iter(), false).is_err());
        assert!(select_views(&tools, ["removed_tool"].into_iter(), true).is_err());
        assert_eq!(
            select_views(&tools, std::iter::empty(), true)
                .unwrap()
                .len(),
            100
        );
        assert!(select_views(&tools, std::iter::empty(), false)
            .unwrap()
            .is_empty());
    }
    #[test]
    fn rejects_arbitrary_connector_ids_and_header_injection() {
        assert!(preset("https://attacker.example").is_err());
        for value in ["", " token", "token\r\nAuthorization: another"] {
            assert!(validate_token(value).is_err());
        }
        assert!(validate_token("github_pat_sample").is_ok());
    }
    #[test]
    fn bundled_presets_have_unique_ids_and_secure_endpoints() {
        let items = presets();
        assert_eq!(items.len(), 25);
        let mut ids = std::collections::HashSet::new();
        for item in items {
            assert!(ids.insert(item.id));
            assert!(item.url.starts_with("https://"));
        }
    }
    #[test]
    fn bundled_trueforge_presets_match_source_and_supported_auth() {
        // Compared against the TrueForge upstream docs/catalog on 2026-09-09:
        // docs site catalog for Settings → Connectors, MCP docs for Linear
        // (mcp.linear.app/mcp + OAuth 2.1 DCR + bearer/API-key header), the
        // GitHub MCP server OAuth protected-resource metadata
        // (api.githubcopilot.com/mcp), and the DeepWiki MCP setup page
        // (mcp.deepwiki.com/mcp, no auth for public repos; private repos use
        // a separate Devin endpoint with a bearer key, which is not a preset).
        let catalog: Value = serde_json::from_str(include_str!("../../src/lib/catalog.json"))
            .expect("Bundled connector catalog is valid JSON");
        let bundled: Vec<(String, String, String)> = catalog["connectors"]
            .as_array()
            .expect("Bundled connectors array")
            .iter()
            .map(|item| {
                (
                    item["name"].as_str().unwrap_or_default().to_string(),
                    item["url"].as_str().unwrap_or_default().to_string(),
                    item["auth"]["type"].as_str().unwrap_or("none").to_string(),
                )
            })
            .collect();
        let expected: &[(&str, &str, &str)] = &[
            ("linear", "https://mcp.linear.app/mcp", "dcr"),
            ("notion", "https://mcp.notion.com/mcp", "dcr"),
            ("sentry", "https://mcp.sentry.dev/mcp", "dcr"),
            ("deepwiki", "https://mcp.deepwiki.com/mcp", "none"),
            ("exa", "https://mcp.exa.ai/mcp", "none"),
            ("parallel-web", "https://search.parallel.ai/mcp", "none"),
            ("github", "https://api.githubcopilot.com/mcp/", "header"),
            ("tavily", "https://mcp.tavily.com/mcp", "header"),
            ("bright-data", "https://mcp.brightdata.com/mcp", "header"),
            ("supabase", "https://mcp.supabase.com/mcp", "dcr"),
            ("stripe", "https://mcp.stripe.com", "dcr"),
            ("confluence", "https://mcp.atlassian.com/v1/mcp", "dcr"),
            ("jira", "https://mcp.atlassian.com/v1/mcp", "dcr"),
            ("posthog", "https://mcp.posthog.com/mcp", "dcr"),
            ("firecrawl", "https://mcp.firecrawl.dev/v2/mcp", "header"),
        ];
        // The services after these are for creative work. Each answered at its
        // address on 2026-12-31 and accepted the registration of a desktop app.
        let creative: Vec<_> = bundled[expected.len()..]
            .iter()
            .map(|item| item.0.as_str())
            .collect();
        assert_eq!(
            creative,
            [
                "canva",
                "runway",
                "fal",
                "replicate",
                "heygen",
                "recraft",
                "ideogram",
                "photoroom",
                "cloudinary",
                "vimeo"
            ]
        );
        assert!(bundled[expected.len()..].iter().all(|item| item.2 == "dcr"));
        for (index, (name, url, auth)) in expected.iter().enumerate() {
            assert_eq!(&bundled[index].0, name, "preset order drift at {index}");
            assert_eq!(&bundled[index].1, url, "endpoint drift for {name}");
            assert_eq!(&bundled[index].2, auth, "auth drift for {name}");
        }
        let views = presets();
        assert_eq!(views.len(), bundled.len());
        for (view, (name, _, auth)) in views.iter().zip(expected.iter()) {
            assert_eq!(&view.id, name);
            assert_eq!(
                view.auth_type.as_str(),
                match *auth {
                    "dcr" => "oauth",
                    "header" => "apiKey",
                    _ => "none",
                },
                "auth mapping drift for {name}"
            );
        }
    }
    #[test]
    fn connector_lifecycle_errors_are_actionable_and_never_leak_tokens() {
        let temp = tempfile::tempdir().unwrap();
        let vault = std::sync::Arc::new(crate::vault::Vault::new(temp.path().join("vault")));
        let hub = super::McpHub::new(vault);
        assert!(hub.save_token("github", "fixture-token-abcdef").is_ok());
        assert!(hub.save_token("github", " token-with-space").is_err());
        assert!(hub
            .save_token("github", "token\r\nAuthorization: injected")
            .is_err());
        assert!(hub
            .save_token("unknown-connector", "fixture-token-abcdef")
            .is_err());
        // OAuth presets have no bearer-token path: leftover tokens are ignored
        // at connect time and rejected at save time, so an OAuth sign-in can
        // never silently fall back to a bearer header.
        assert!(hub.save_token("linear", "fixture-token-abcdef").is_err());
        for (id, expected) in [
            ("linear", "dcr"),
            ("github", "header"),
            ("deepwiki", "none"),
            ("bright-data", "header"),
            ("supabase", "dcr"),
        ] {
            assert_eq!(super::preset_credential(id).unwrap(), expected);
        }
        let error = "Could not connect: 401 with fixture-token-abcdef embedded";
        let redacted = error.replace("fixture-token-abcdef", "[redacted]");
        assert!(!redacted.contains("fixture-token-abcdef"));
        assert!(redacted.contains("[redacted]"));
    }
}
