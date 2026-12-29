//! Outbound requests with protection against server-side request forgery.
//!
//! Addresses come from administrators of any tenant, so names are resolved
//! here and private addresses are refused unless the operator listed the
//! host. The check runs on the address that is actually used, which also
//! covers DNS answers that change between the check and the connection.

use crate::config::{Config, Outbound};
use crate::error::{Error, Result};
use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

#[derive(Clone)]
pub struct Client {
    inner: reqwest::Client,
    guard: Arc<Guard>,
}

struct Guard {
    outbound: Outbound,
    internal: Vec<String>,
}

impl Guard {
    fn listed(&self, host: &str) -> bool {
        self.internal.iter().any(|entry| lmcode_enterprise_core::pattern::host(entry, host))
    }
    fn permits(&self, host: &str, ip: IpAddr) -> bool {
        self.listed(host) || (self.outbound == Outbound::Public && is_public(ip))
    }
}

struct Resolver(Arc<Guard>);

impl reqwest::dns::Resolve for Resolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let guard = self.0.clone();
        Box::pin(async move {
            let host = name.as_str().to_string();
            let found: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0)).await?.filter(|address| guard.permits(&host, address.ip())).collect();
            if found.is_empty() {
                return Err("this address is not permitted by the server's outbound settings".into());
            }
            Ok(Box::new(found.into_iter()) as reqwest::dns::Addrs)
        })
    }
}

/// Globally routable unicast addresses.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            !(v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_documentation()
                || v4.is_multicast()
                || a == 0
                || a >= 240
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 198 && (b == 18 || b == 19)))
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_public(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            // Only 2000::/3 is global unicast. 2002::/16 and 64:ff9b::/96 embed
            // IPv4 addresses and could point back inside.
            (0x2000..0x4000).contains(&first) && first != 0x2002 && !(first == 0x2001 && v6.segments()[1] < 0x0200)
        }
    }
}

impl Client {
    pub fn new(config: &Config) -> Result<Self> {
        let guard = Arc::new(Guard { outbound: config.outbound, internal: config.internal_hosts.clone() });
        let inner = reqwest::Client::builder()
            .dns_resolver(Arc::new(Resolver(guard.clone())))
            // A redirect could carry a credential to another host.
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(10))
            .user_agent(concat!("lmcode-enterprise/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(Error::internal)?;
        Ok(Self { inner, guard })
    }

    /// Validate a URL an administrator entered. Plain HTTP is accepted only
    /// for hosts the operator listed.
    pub fn check(&self, url: &str) -> Result<url::Url> {
        let parsed: url::Url = url.parse().map_err(|_| Error::bad("Enter a complete URL, such as https://example.com."))?;
        let host = parsed.host_str().unwrap_or_default().trim_matches(['[', ']']).to_string();
        let listed = self.guard.listed(&host);
        if !(parsed.scheme() == "https" || (parsed.scheme() == "http" && listed)) {
            return Err(Error::bad("Use an https URL. Plain http is only accepted for hosts listed in LMCODE_INTERNAL_HOSTS."));
        }
        if !parsed.username().is_empty() || parsed.password().is_some() {
            return Err(Error::bad("Do not put credentials in the URL."));
        }
        let blocked = match host.parse::<IpAddr>() {
            Ok(ip) => !self.guard.permits(&host, ip),
            Err(_) => self.guard.outbound == Outbound::Internal && !listed,
        };
        if blocked || host.eq_ignore_ascii_case("localhost") && !listed {
            return Err(Error::bad("This server is not allowed to contact that host. An operator can add it to LMCODE_INTERNAL_HOSTS."));
        }
        Ok(parsed)
    }

    /// One permitted address of a host, for programs that connect themselves.
    pub async fn resolve(&self, host: &str, port: u16) -> Result<IpAddr> {
        let plain = host.trim_matches(['[', ']']);
        tokio::net::lookup_host((plain, port))
            .await
            .map_err(|_| Error::Upstream("The host name could not be found.".into()))?
            .map(|address| address.ip())
            .find(|ip| self.guard.permits(plain, *ip))
            .ok_or(Error::bad("This server is not allowed to contact that host. An operator can add it to LMCODE_INTERNAL_HOSTS."))
    }

    pub fn request(&self, method: reqwest::Method, url: &str) -> Result<reqwest::RequestBuilder> {
        Ok(self.inner.request(method, self.check(url)?))
    }
    pub fn get(&self, url: &str) -> Result<reqwest::RequestBuilder> {
        Ok(self.request(reqwest::Method::GET, url)?.timeout(Duration::from_secs(60)))
    }
    pub fn post(&self, url: &str) -> Result<reqwest::RequestBuilder> {
        self.request(reqwest::Method::POST, url)
    }
}

/// Read a response body with an upper bound.
pub async fn body(mut response: reqwest::Response, limit: usize) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| Error::Upstream("The connection was interrupted.".into()))? {
        if out.len() + chunk.len() > limit {
            return Err(Error::Upstream("The response is too large.".into()));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

/// Describe a failed request without the URL, which can carry a token.
pub fn describe(error: reqwest::Error) -> String {
    if error.is_timeout() {
        return "The request timed out.".into();
    }
    let error = error.without_url();
    let mut text = error.to_string();
    let mut source = std::error::Error::source(&error);
    while let Some(next) = source {
        text = next.to_string();
        source = next.source();
    }
    format!("Could not connect: {text}.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_and_special_addresses_are_not_public() {
        for ip in ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "::ffff:10.0.0.1", "64:ff9b::a00:1", "2002:a00:1::1"] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["1.1.1.1", "8.8.8.8", "2606:4700::1111"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
    }
}
