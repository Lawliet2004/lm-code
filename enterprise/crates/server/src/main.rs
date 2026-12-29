use lmcode_enterprise_server::{app, audit, config::Config, crypto, db, error::Error, jobs, master_key, organization};
use std::process::ExitCode;
use std::time::Duration;

const HELP: &str = "LM Code Enterprise server

Usage: lmcode-enterprise-server <command>

  serve                                     Start the server
  migrate                                   Update the database, then exit
  generate-key                              Print a new master key
  create-organization <id> <name> <email>   Create an organization and print
                                            the owner's one-time setup code
  recover <id> <email>                      Print a recovery code for an owner
  reencrypt                                 Finish a change of the master key
  verify-audit <id>                         Check the audit trail
  health                                    Check a running server (for containers)

Settings are read from the environment. See docs/ENTERPRISE_DEPLOYMENT.md.";

fn text(error: Error) -> String {
    match error {
        Error::Internal(detail) => detail,
        other => other.parts().2,
    }
}

async fn stopped() {
    let interrupt = async { tokio::signal::ctrl_c().await.ok() };
    #[cfg(unix)]
    {
        let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signal handler");
        tokio::select! { _ = interrupt => {}, _ = terminate.recv() => {} }
    }
    #[cfg(not(unix))]
    interrupt.await;
}

async fn serve(config: Config) -> Result<(), String> {
    let pool = db::connect(&config.database_url, config.database_connections).await.map_err(text)?;
    db::check_role(&pool, config.allow_privileged_database_role).await.map_err(text)?;
    if !db::is_current(&pool).await {
        return Err("The database is not up to date. Run the migrate command first.".into());
    }
    let (listen, run_jobs) = (config.listen, config.run_jobs);
    let app = app::App::new(config, pool.clone()).map_err(text)?;
    master_key::check(&app).await.map_err(text)?;
    let listener = tokio::net::TcpListener::bind(listen).await.map_err(|error| format!("Cannot listen on {listen}: {error}"))?;
    let (stop, stopping) = tokio::sync::watch::channel(false);
    let tasks = if run_jobs { jobs::start(&app, stopping.clone()) } else { Vec::new() };
    tracing::info!(%listen, version = env!("CARGO_PKG_VERSION"), jobs = run_jobs, "started");
    let service = app::router(app).into_make_service_with_connect_info::<std::net::SocketAddr>();
    let mut wait = stopping.clone();
    let server = tokio::spawn(async move { axum::serve(listener, service).with_graceful_shutdown(async move { wait.changed().await.ok(); }).await });
    stopped().await;
    tracing::info!("stopping");
    stop.send(true).ok();
    // Open streams get time to finish. A hold that is cut off is settled later.
    if tokio::time::timeout(Duration::from_secs(25), server).await.is_err() {
        tracing::warn!("some requests did not finish in time");
    }
    for task in tasks {
        tokio::time::timeout(Duration::from_secs(2), task).await.ok();
    }
    pool.close().await;
    Ok(())
}

async fn health() -> Result<(), String> {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listen: std::net::SocketAddr = std::env::var("LMCODE_LISTEN").unwrap_or("127.0.0.1:8787".into()).parse().map_err(|_| "LMCODE_LISTEN is not valid.")?;
    let address = if listen.ip().is_unspecified() { std::net::SocketAddr::from(([127, 0, 0, 1], listen.port())) } else { listen };
    let check = async {
        let mut stream = tokio::net::TcpStream::connect(address).await?;
        stream.write_all(b"GET /readyz HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").await?;
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await?;
        Ok::<_, std::io::Error>(answer)
    };
    let answer = tokio::time::timeout(Duration::from_secs(5), check).await.map_err(|_| "No answer.")?.map_err(|error| error.to_string())?;
    if answer.starts_with("HTTP/1.1 200") { Ok(()) } else { Err("Not ready.".into()) }
}

async fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["generate-key"] => {
            use base64::Engine;
            println!("{}", base64::engine::general_purpose::STANDARD.encode(crypto::random_bytes::<32>().map_err(text)?));
            return Ok(());
        }
        ["health"] => return health().await,
        ["serve" | "migrate" | "reencrypt"] | ["create-organization", _, _, _] | ["recover", _, _] | ["verify-audit", _] => {}
        _ => {
            println!("{HELP}");
            return if args.is_empty() || matches!(args[0], "help" | "--help" | "-h") { Ok(()) } else { Err("Unknown command.".into()) };
        }
    }
    let config = Config::from_env()?;
    if args == ["serve"] {
        return serve(config).await;
    }
    let pool = db::connect(&config.database_url, 2).await.map_err(text)?;
    if args == ["migrate"] {
        db::migrate(&pool).await.map_err(text)?;
        println!("The database is up to date.");
        return Ok(());
    }
    db::check_role(&pool, config.allow_privileged_database_role).await.map_err(text)?;
    let app = app::App::new(config, pool).map_err(text)?;
    master_key::check(&app).await.map_err(text)?;
    match args.as_slice() {
        ["create-organization", slug, name, email] => {
            let (id, code) = organization::create(&app, slug, name, email).await.map_err(text)?;
            println!("Organization: {slug} ({id})\nOwner: {email}\nSetup code (works once, for 72 hours):\n{code}\n\nOpen {} and choose \"Use a setup code\".", app.url("/sign-in"));
        }
        ["recover", slug, email] => {
            let mut tx = db::system(&app.pool).await.map_err(text)?;
            let (org, user): (uuid::Uuid, uuid::Uuid) = sqlx::query_as("SELECT u.org_id, u.id FROM users u JOIN organizations o ON o.id = u.org_id JOIN role_assignments a ON a.org_id = u.org_id AND a.user_id = u.id AND a.builtin = 'owner' WHERE o.slug = $1 AND u.email = lower($2) AND u.status <> 'deactivated'")
                .bind(slug).bind(email).fetch_one(&mut *tx).await.map_err(|_| "No active owner with this address was found.")?;
            let code = organization::setup_code(&mut tx, org, user, "recovery", None, 1).await.map_err(text)?;
            let event = lmcode_enterprise_core::audit::AuditEvent::new(lmcode_enterprise_core::audit::Category::Authentication, "recovery.codeCreated").target(format!("user:{user}"));
            audit::append(&mut tx, org, "server", Default::default(), event).await.map_err(text)?;
            tx.commit().await.map_err(|error| error.to_string())?;
            println!("Recovery code (works once, for 1 hour):\n{code}");
        }
        ["reencrypt"] => println!("{} values now use the current master key. You can remove LMCODE_MASTER_KEY_PREVIOUS.", master_key::reencrypt(&app).await.map_err(text)?),
        ["verify-audit", slug] => {
            let mut tx = db::system(&app.pool).await.map_err(text)?;
            let org: uuid::Uuid = sqlx::query_scalar("SELECT id FROM organizations WHERE slug = $1").bind(slug).fetch_one(&mut *tx).await.map_err(|_| "This organization does not exist.")?;
            let result = audit::verify(&mut tx, org).await.map_err(text)?;
            println!("{}", serde_json::to_string_pretty(&result).map_err(|error| error.to_string())?);
            if !result.ok {
                return Err("The audit trail was changed.".into());
            }
        }
        _ => unreachable!("commands were checked above"),
    }
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    let filter = tracing_subscriber::EnvFilter::try_from_env("LMCODE_LOG").unwrap_or_else(|_| "info".into());
    if std::env::var("LMCODE_LOG_FORMAT").as_deref() == Ok("text") {
        tracing_subscriber::fmt().with_env_filter(filter).with_writer(std::io::stderr).init();
    } else {
        tracing_subscriber::fmt().json().with_env_filter(filter).with_writer(std::io::stderr).init();
    }
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
