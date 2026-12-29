//! Settings from environment variables.
//!
//! Every variable also accepts a `_FILE` form that names a file. Docker and
//! Kubernetes mount secrets that way, so secrets need not be in the environment.

use std::path::PathBuf;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outbound {
    /// Public addresses, plus the hosts listed as internal.
    Public,
    /// Only the hosts listed as internal. For restricted networks.
    Internal,
}

#[derive(Clone)]
pub struct Config {
    pub listen: std::net::SocketAddr,
    pub database_url: String,
    pub database_connections: u32,
    /// The URL people and devices use. Sign-in redirects are built from it.
    pub public_url: url::Url,
    /// 32-byte key that seals credentials in the database.
    pub master_key: Vec<u8>,
    /// Accepted for reading while a key is being replaced.
    pub previous_master_key: Option<Vec<u8>>,
    pub platform_token: Option<String>,
    pub metrics_token: Option<String>,
    pub console_dir: Option<PathBuf>,
    pub data_dir: PathBuf,
    pub outbound: Outbound,
    /// Hosts on a private network this server may contact.
    pub internal_hosts: Vec<String>,
    /// Use the address a reverse proxy reports for rate limits.
    pub trust_proxy: bool,
    pub allow_privileged_database_role: bool,
    pub run_jobs: bool,
}

fn read(name: &str) -> Result<Option<String>, String> {
    if let Some(path) = std::env::var_os(format!("{name}_FILE")) {
        let path = PathBuf::from(path);
        return std::fs::read_to_string(&path)
            .map(|text| Some(text.trim().to_string()))
            .map_err(|error| format!("{name}_FILE: cannot read {}: {error}", path.display()));
    }
    Ok(std::env::var(name).ok().map(|value| value.trim().to_string()).filter(|value| !value.is_empty()))
}

fn flag(name: &str, default: bool) -> Result<bool, String> {
    match read(name)?.as_deref() {
        None => Ok(default),
        Some("true" | "1" | "yes") => Ok(true),
        Some("false" | "0" | "no") => Ok(false),
        Some(other) => Err(format!("{name}: expected true or false, found \"{other}\".")),
    }
}

pub fn decode_key(name: &str, value: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(value)
        .map_err(|_| format!("{name}: expected Base64."))?;
    if bytes.len() != 32 {
        return Err(format!("{name}: expected 32 bytes, found {}.", bytes.len()));
    }
    Ok(bytes)
}

fn long_secret(name: &str) -> Result<Option<String>, String> {
    match read(name)? {
        Some(value) if value.len() < 32 => Err(format!("{name}: use at least 32 characters.")),
        other => Ok(other),
    }
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let required = |name: &str| read(name)?.ok_or(format!("{name} is required."));
        let public_url: url::Url = required("LMCODE_PUBLIC_URL")?.parse().map_err(|error| format!("LMCODE_PUBLIC_URL: {error}"))?;
        let loopback = matches!(public_url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        if public_url.scheme() != "https" && !loopback {
            return Err("LMCODE_PUBLIC_URL must use https. Only a loopback address may use http.".into());
        }
        Ok(Self {
            listen: read("LMCODE_LISTEN")?.unwrap_or("127.0.0.1:8787".into()).parse().map_err(|_| "LMCODE_LISTEN: expected address:port.")?,
            database_url: required("DATABASE_URL")?,
            database_connections: read("LMCODE_DATABASE_CONNECTIONS")?.map_or(Ok(20), |n| n.parse()).map_err(|_| "LMCODE_DATABASE_CONNECTIONS: expected a number.")?,
            public_url,
            master_key: decode_key("LMCODE_MASTER_KEY", &required("LMCODE_MASTER_KEY")?)?,
            previous_master_key: read("LMCODE_MASTER_KEY_PREVIOUS")?.map(|value| decode_key("LMCODE_MASTER_KEY_PREVIOUS", &value)).transpose()?,
            platform_token: long_secret("LMCODE_PLATFORM_TOKEN")?,
            metrics_token: long_secret("LMCODE_METRICS_TOKEN")?,
            console_dir: read("LMCODE_CONSOLE_DIR")?.map(PathBuf::from),
            data_dir: read("LMCODE_DATA_DIR")?.map_or_else(std::env::temp_dir, PathBuf::from),
            outbound: match read("LMCODE_OUTBOUND")?.as_deref() {
                None | Some("public") => Outbound::Public,
                Some("internal") => Outbound::Internal,
                Some(other) => return Err(format!("LMCODE_OUTBOUND: expected public or internal, found \"{other}\".")),
            },
            internal_hosts: read("LMCODE_INTERNAL_HOSTS")?
                .map(|list| list.split(',').map(|host| host.trim().to_ascii_lowercase()).filter(|host| !host.is_empty()).collect())
                .unwrap_or_default(),
            trust_proxy: flag("LMCODE_TRUST_PROXY", false)?,
            allow_privileged_database_role: flag("LMCODE_ALLOW_PRIVILEGED_DB_ROLE", false)?,
            run_jobs: flag("LMCODE_RUN_JOBS", true)?,
        })
    }
}
