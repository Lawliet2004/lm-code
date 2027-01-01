//! MCP servers the user adds by address. The list is sealed like the local
//! ones, because an address can contain a private key. Saving never connects.
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::{LazyLock, Mutex, PoisonError},
};

const FILE: &str = "remote-mcp-configs";
const PREFIX: &str = "custom-";
const MAX_SERVERS: usize = 32;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Auth {
    None,
    /// Account sign-in in the browser.
    Oauth,
    /// A key, sent as `Authorization: Bearer` or under a name of its own.
    Header {
        name: Option<String>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoteServer {
    pub id: String,
    pub name: String,
    pub url: String,
    pub auth: Auth,
}

pub fn is_custom(id: &str) -> bool {
    id.starts_with(PREFIX)
}

impl RemoteServer {
    pub fn header(&self) -> Option<&str> {
        match &self.auth {
            Auth::Header { name } => name.as_deref(),
            _ => None,
        }
    }

    /// Servers of desktop programs listen on this computer without a certificate.
    pub fn is_this_computer(&self) -> bool {
        reqwest::Url::parse(&self.url)
            .is_ok_and(|url| matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
    }

    pub fn validate(&self) -> Result<(), String> {
        let id = self.id.strip_prefix(PREFIX);
        if id.and_then(|id| uuid::Uuid::parse_str(id).ok()).is_none() {
            return Err("Invalid connector identifier.".into());
        }
        if self.name.trim().is_empty()
            || self.name.len() > 160
            || self.name.chars().any(char::is_control)
        {
            return Err("Use a name between 1 and 160 bytes without control characters.".into());
        }
        let url = reqwest::Url::parse(&self.url)
            .ok()
            .filter(|url| self.url.len() <= 4096 && url.has_host())
            .ok_or("Enter the full address of the server, starting with https://.")?;
        if !url.username().is_empty() || url.password().is_some() {
            return Err("Leave the user name and password out of the address.".into());
        }
        if url.scheme() != "https" && !(url.scheme() == "http" && self.is_this_computer()) {
            return Err(
                "Use an https:// address. Only a server on this computer may use http://.".into(),
            );
        }
        if let Some(name) = self.header() {
            let reserved = [
                "host",
                "content-length",
                "content-type",
                "accept",
                "connection",
                "transfer-encoding",
            ];
            if reqwest::header::HeaderName::from_bytes(name.as_bytes()).is_err()
                || reserved.contains(&name.to_ascii_lowercase().as_str())
                || name.to_ascii_lowercase().starts_with("mcp-")
            {
                return Err(
                    "Enter the name of the header that carries the key, such as X-API-Key.".into(),
                );
            }
        }
        Ok(())
    }
}

/// Addresses seen in this session, for rules that check where a call goes.
static ADDRESSES: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

pub fn address(id: &str) -> Option<String> {
    ADDRESSES
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .get(id)
        .cloned()
}

fn check(servers: &[RemoteServer]) -> Result<(), String> {
    if servers.len() > MAX_SERVERS {
        return Err(format!(
            "At most {MAX_SERVERS} servers can be added by address."
        ));
    }
    let mut ids = HashSet::new();
    for server in servers {
        server.validate()?;
        if !ids.insert(&server.id) {
            return Err("Duplicate connector identifier.".into());
        }
    }
    ADDRESSES
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .extend(
            servers
                .iter()
                .map(|server| (server.id.clone(), server.url.clone())),
        );
    Ok(())
}

pub fn load(vault: &crate::vault::Vault) -> Result<Vec<RemoteServer>, String> {
    let servers: Vec<RemoteServer> = match vault.load(FILE)? {
        Some(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| "The saved list of added servers is damaged.")?,
        None => Vec::new(),
    };
    check(&servers)?;
    Ok(servers)
}

pub fn save(vault: &crate::vault::Vault, servers: &[RemoteServer]) -> Result<(), String> {
    check(servers)?;
    let bytes = serde_json::to_vec(servers).map_err(|_| "Could not save the server list.")?;
    vault.save(FILE, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(url: &str, auth: Auth) -> RemoteServer {
        RemoteServer {
            id: format!("custom-{}", uuid::Uuid::new_v4()),
            name: "Studio".into(),
            url: url.into(),
            auth,
        }
    }

    #[test]
    fn only_safe_addresses_are_accepted() {
        for url in [
            "https://mcp.example.com/mcp",
            "http://127.0.0.1:3845/mcp",
            "http://localhost:9876/mcp",
            "http://[::1]:80/mcp",
        ] {
            server(url, Auth::None).validate().unwrap();
        }
        for url in [
            "http://mcp.example.com/mcp",
            "http://192.168.1.4/mcp",
            "https://user:key@example.com/mcp",
            "ftp://example.com",
            "mcp.example.com",
            "file:///etc/passwd",
            "http://localhost.example.com/mcp",
        ] {
            assert!(server(url, Auth::None).validate().is_err(), "{url}");
        }
        let named = |name: &str| {
            server(
                "https://a.example/mcp",
                Auth::Header {
                    name: Some(name.into()),
                },
            )
            .validate()
        };
        named("X-API-Key").unwrap();
        for name in ["Host", "Mcp-Session-Id", "bad name", "a\r\nb", ""] {
            assert!(named(name).is_err(), "{name:?}");
        }
        let mut other = server("https://a.example/mcp", Auth::Oauth);
        other.id = "github".into();
        assert!(
            other.validate().is_err(),
            "an added server must not replace a bundled one"
        );
    }

    #[test]
    fn the_list_is_sealed_and_its_addresses_are_known() {
        let temp = tempfile::tempdir().unwrap();
        let vault = crate::vault::Vault::new(temp.path().join("vault"));
        let one = server(
            "https://mcp.example.com/k/fixture-private-part",
            Auth::Header { name: None },
        );
        save(&vault, std::slice::from_ref(&one)).unwrap();
        assert_eq!(load(&vault).unwrap(), std::slice::from_ref(&one));
        assert_eq!(address(&one.id).as_deref(), Some(one.url.as_str()));
        let stored = std::fs::read(temp.path().join("vault/remote-mcp-configs.sealed")).unwrap();
        assert!(!String::from_utf8_lossy(&stored).contains("fixture-private-part"));
        assert!(save(&vault, &[one.clone(), one]).is_err());
    }
}
