//! Enrollment: trade a single-use pairing code for this device's host id and
//! token (`POST {server}/host/v1/enroll`), then store both. Shared by the
//! daemon's control socket and the CLI's direct-pair fallback.

use crate::capabilities::{default_device_name, os_version};
use crate::config::{store_token, Config, TokenStorage};
use crate::paths::Paths;
use crate::{err, Error, Result, VERSION};
use veltic_host_protocol::{EnrollInput, EnrollResult, HostArch, HostOs};

/// True for loopback, private LAN, link-local and Tailscale (CGNAT)
/// addresses, plus `.local` names: the servers a developer pairs with
/// directly, which an HTTP proxy from the environment must never intercept.
pub fn is_direct_server(server: &str) -> bool {
    let Ok(server) = normalize_server(server)
        .and_then(|url| reqwest::Url::parse(&url).map_err(|e| Error(e.to_string())))
    else {
        return false;
    };
    let host = server.host_str().unwrap_or("").trim_matches(['[', ']']);
    if host == "localhost" || host == "::1" || host.ends_with(".local") || host.ends_with(".ts.net")
    {
        return true;
    }
    let parts: Vec<i64> = host.split('.').filter_map(|p| p.parse().ok()).collect();
    if parts.len() == 4 {
        let (a, b) = (parts[0], parts[1]);
        return a == 127
            || a == 10
            || a == 192 && b == 168
            || a == 172 && (16..=31).contains(&b)
            || a == 169 && b == 254
            || a == 100 && (64..=127).contains(&b);
    }
    false
}

/// An HTTP client for talking to a Veltic server: environment proxies are
/// honored for public servers and bypassed for direct ones (a proxy would
/// refuse or misroute a LAN pairing, as anyone with HTTP_PROXY set and a
/// localhost dev server has learned).
pub fn http_client_for(
    server: &str,
    timeout: Option<std::time::Duration>,
) -> Result<reqwest::Client> {
    let mut builder =
        reqwest::Client::builder().use_preconfigured_tls(crate::tls::client_config()?);
    if is_direct_server(server) {
        builder = builder.no_proxy();
    }
    if let Some(timeout) = timeout {
        builder = builder.timeout(timeout);
    }
    Ok(builder.build()?)
}

pub struct Paired {
    pub host_id: String,
    pub owner_name: String,
    pub account_name: String,
    pub token_storage: TokenStorage,
}

/// Joins a server base URL (`http://localhost:8790`, LAN or `https://...`)
/// with an API path.
pub fn server_join(server: &str, path: &str) -> String {
    format!("{}{}", server.trim_end_matches('/'), path)
}

/// The app's HTTPS origin, or the older local listener's HTTP origin or
/// `host:port` address. Credentials and paths do not belong in this field.
pub fn normalize_server(server: &str) -> Result<String> {
    let server = server.trim();
    let candidate = if server.contains("://") {
        server.to_string()
    } else {
        format!("http://{server}")
    };
    let url = reqwest::Url::parse(&candidate)
        .map_err(|_| Error("enter an HTTPS server address or a local host:port".to_string()))?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return err("enter the server address without credentials, a path, query or fragment");
    }
    if url.scheme() == "http" {
        let host = url.host_str().unwrap_or("").trim_matches(['[', ']']);
        let local = host == "localhost"
            || match host.parse::<std::net::IpAddr>() {
                Ok(std::net::IpAddr::V4(ip)) => {
                    ip.is_loopback()
                        || ip.is_private()
                        || ip.is_link_local()
                        || (ip.octets()[0] == 100 && (64..=127).contains(&ip.octets()[1]))
                }
                Ok(std::net::IpAddr::V6(ip)) => ip.is_loopback() || ip.is_unicast_link_local(),
                Err(_) => false,
            };
        if !local {
            return err(
                "use HTTPS for a public server; HTTP is allowed only for local network addresses",
            );
        }
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}

/// URL origins use the API endpoint; a bare host:port uses the local listener.
pub fn connect_url(server: &str) -> Result<String> {
    let legacy = !server.trim().contains("://");
    let server = if let Some(rest) = server.strip_prefix("wss://") {
        format!("https://{rest}")
    } else if let Some(rest) = server.strip_prefix("ws://") {
        format!("http://{rest}")
    } else {
        server.to_string()
    };
    let base = normalize_server(&server)?;
    if let Some(rest) = base.strip_prefix("https://") {
        return Ok(format!("wss://{rest}/hosts/connect"));
    }
    Ok(format!(
        "ws://{}{}",
        base.strip_prefix("http://").unwrap_or_default(),
        if legacy {
            "/host/v1/connect"
        } else {
            "/hosts/connect"
        }
    ))
}

pub fn validate_pairing_code(code: &str) -> Result<String> {
    let code = code.trim().to_ascii_uppercase();
    let valid = code.len() == 9
        && code.as_bytes().get(4) == Some(&b'-')
        && code
            .chars()
            .enumerate()
            .all(|(i, c)| i == 4 || c.is_ascii_uppercase() || c.is_ascii_digit());
    if valid {
        Ok(code)
    } else {
        err("a pairing code looks like XXXX-XXXX (letters and digits)")
    }
}

/// Enrolls against the server and persists the result into `config`. The
/// caller saves the config and restarts the connection.
pub async fn pair(
    paths: &Paths,
    config: &mut Config,
    server: &str,
    code: &str,
    name: Option<String>,
) -> Result<Paired> {
    let legacy = !server.trim().contains("://");
    let server = normalize_server(server)?;
    let name = match name {
        Some(name) if !name.trim().is_empty() => name.trim().to_string(),
        _ => config.name.clone().unwrap_or_else(default_device_name),
    };
    let input = EnrollInput {
        code: validate_pairing_code(code)?,
        name: name.clone(),
        os: HostOs::current(),
        arch: HostArch::current(),
        os_version: os_version().await,
        version: VERSION.to_string(),
    };
    let url = server_join(&server, "/host/v1/enroll");
    let response = http_client_for(&server, Some(std::time::Duration::from_secs(30)))?
        .post(&url)
        .json(&input)
        .send()
        .await
        .map_err(|e| Error(format!("could not reach {url}: {e}")))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        let detail: String = body.chars().take(400).collect();
        return err(format!("enrollment failed with HTTP {status}: {detail}"));
    }
    let result: EnrollResult = response.json().await.map_err(|e| {
        Error(format!(
            "the server answered enrollment with something hostd cannot read: {e}"
        ))
    })?;
    let token_storage = store_token(paths, &result.host_id, &result.token)?;
    config.server_url = Some(if legacy {
        server
            .strip_prefix("http://")
            .unwrap_or(&server)
            .to_string()
    } else {
        server
    });
    config.host_id = Some(result.host_id.clone());
    config.name = Some(name);
    config.owner_name = Some(result.owner.name.clone());
    config.account_name = Some(result.account.name.clone());
    config.save(paths)?;
    crate::log::line(&format!(
        "paired as host {} for {} ({})",
        result.host_id, result.owner.name, result.account.name
    ));
    Ok(Paired {
        host_id: result.host_id,
        owner_name: result.owner.name,
        account_name: result.account.name,
        token_storage,
    })
}

/// Removes pairing from this device: the token is deleted and the config
/// forgets the server. Workspace folders stay where they are.
pub fn unpair(paths: &Paths, config: &mut Config) -> Result<()> {
    if let Some(host_id) = &config.host_id {
        crate::config::delete_token(paths, host_id);
    }
    config.host_id = None;
    config.owner_name = None;
    config.account_name = None;
    config.save(paths)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosted_origin_uses_the_main_api_socket() {
        assert_eq!(
            connect_url("https://app.veltic.dev").unwrap(),
            "wss://app.veltic.dev/hosts/connect"
        );
        assert_eq!(
            connect_url("  https://APP.VELTIC.DEV:9443/  ").unwrap(),
            "wss://app.veltic.dev:9443/hosts/connect"
        );
        assert_eq!(
            server_join(
                &normalize_server("https://app.veltic.dev/").unwrap(),
                "/host/v1/enroll"
            ),
            "https://app.veltic.dev/host/v1/enroll"
        );
    }

    #[test]
    fn local_listener_accepts_urls_and_host_port_addresses() {
        for server in ["localhost:8790", "http://localhost:8790/"] {
            assert_eq!(normalize_server(server).unwrap(), "http://localhost:8790");
        }
        assert_eq!(
            connect_url("localhost:8790").unwrap(),
            "ws://localhost:8790/host/v1/connect"
        );
        assert_eq!(
            connect_url("http://localhost:8790/").unwrap(),
            "ws://localhost:8790/hosts/connect"
        );
        assert_eq!(
            connect_url("http://localhost:5180").unwrap(),
            "ws://localhost:5180/hosts/connect"
        );
        assert_eq!(
            connect_url("192.168.1.20:8790").unwrap(),
            "ws://192.168.1.20:8790/host/v1/connect"
        );
        assert_eq!(
            connect_url("[::1]:8790").unwrap(),
            "ws://[::1]:8790/host/v1/connect"
        );
    }

    #[test]
    fn rejects_addresses_that_could_leak_credentials_or_target_another_path() {
        for server in [
            "",
            "https://",
            "ftp://app.veltic.dev",
            "https://user:password@app.veltic.dev",
            "https://app.veltic.dev/hosts/connect",
            "https://app.veltic.dev?token=secret",
            "https://app.veltic.dev/#other",
        ] {
            assert!(normalize_server(server).is_err(), "accepted {server}");
        }
    }

    #[test]
    fn local_addresses_bypass_environment_proxies() {
        for server in [
            "http://localhost:8790",
            "http://[::1]:8790",
            "http://192.168.1.20:8790",
            "http://100.64.0.1:8790",
            "https://developer.local:8790",
            "https://developer.ts.net:8790",
        ] {
            assert!(is_direct_server(server), "did not bypass proxy: {server}");
        }
        assert!(!is_direct_server("https://app.veltic.dev"));
    }

    #[test]
    fn public_servers_require_https() {
        for server in [
            "http://app.veltic.dev",
            "app.veltic.dev:8790",
            "http://8.8.8.8",
            "http://[2001:4860:4860::8888]",
            "http://developer.local",
        ] {
            assert!(
                normalize_server(server).is_err(),
                "accepted insecure public server: {server}"
            );
        }
        for server in [
            "http://127.0.0.1",
            "http://10.1.2.3",
            "http://172.16.1.1",
            "http://192.168.2.2",
            "http://169.254.2.3",
            "http://100.64.0.1",
            "http://100.127.255.254",
            "http://[::1]",
            "http://[fe80::1]",
        ] {
            assert!(
                normalize_server(server).is_ok(),
                "rejected local server: {server}"
            );
        }
        assert!(normalize_server("https://app.veltic.dev").is_ok());
    }
}
