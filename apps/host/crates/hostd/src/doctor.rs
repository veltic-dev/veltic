//! `veltic-host doctor`: each check answers one question the owner would ask
//! when an agent cannot start on this device, in plain words. Nothing here
//! changes the machine; fixes are printed for the owner to run themselves
//! (accepting the Xcode licence needs sudo, and hostd never runs as root).

use crate::capabilities;
use crate::config::{token_storage, Config, TokenStorage};
use crate::paths::Paths;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CheckStatus {
    Ok,
    Warn,
    Fail,
    Info,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub name: String,
    pub status: CheckStatus,
    pub detail: String,
}

fn ok(name: &str, detail: String) -> Check {
    Check {
        name: name.into(),
        status: CheckStatus::Ok,
        detail,
    }
}
fn warn(name: &str, detail: String) -> Check {
    Check {
        name: name.into(),
        status: CheckStatus::Warn,
        detail,
    }
}
fn fail(name: &str, detail: String) -> Check {
    Check {
        name: name.into(),
        status: CheckStatus::Fail,
        detail,
    }
}
fn info(name: &str, detail: String) -> Check {
    Check {
        name: name.into(),
        status: CheckStatus::Info,
        detail,
    }
}

/// True for addresses a Mac treats as the local network (which need the
/// Local Network permission) as opposed to loopback, public or Tailscale
/// VPN addresses.
pub fn is_lan_server(server_url: &str) -> bool {
    let host = server_url
        .split("://")
        .nth(1)
        .unwrap_or("")
        .split(['/', ':', '?'])
        .next()
        .unwrap_or("");
    if host == "localhost" || host.starts_with("127.") || host == "::1" {
        return false;
    }
    let parts: Vec<i64> = host.split('.').filter_map(|p| p.parse().ok()).collect();
    if parts.len() == 4 {
        let (a, b) = (parts[0], parts[1]);
        if a == 100 && (64..=127).contains(&b) {
            return false; // Tailscale CGNAT range rides a VPN interface.
        }
        return a == 10
            || a == 192 && b == 168
            || a == 172 && (16..=31).contains(&b)
            || a == 169 && b == 254;
    }
    host.ends_with(".local")
}

pub async fn run(paths: &Paths, config: &Config) -> Vec<Check> {
    let mut checks = Vec::new();

    let node = capabilities::find_node().await;
    match (&node.usable, &node.too_old) {
        (Some(node), _) => checks.push(ok("Node", format!("{} at {}", node.version, node.path))),
        (None, Some(old)) => checks.push(fail(
            "Node",
            format!("found {} at {}, but agentd needs Node 22 or later", old.version, old.path),
        )),
        (None, None) => checks.push(fail(
            "Node",
            "no Node found (looked in Homebrew, Volta, nvm, fnm and PATH). Install Node 22 or later.".into(),
        )),
    }

    match capabilities::find_program("git") {
        Some(path) => checks.push(ok("git", format!("at {}", path.display()))),
        None => checks.push(fail(
            "git",
            "git not found; agents need it for repositories".into(),
        )),
    }

    if cfg!(target_os = "macos") {
        let xcode = capabilities::detect_xcode().await;
        match &xcode.info {
            Some(info) => {
                checks.push(ok("Xcode", format!("{} ({}) at {}", info.version, info.build, info.path)));
                if !info.license_accepted {
                    checks.push(fail(
                        "Xcode licence",
                        "not accepted yet. Run it yourself in Terminal: sudo xcodebuild -license accept".into(),
                    ));
                } else if !xcode.first_launch_done {
                    checks.push(fail(
                        "Xcode first launch",
                        "first launch has not finished. Run it yourself: sudo xcodebuild -runFirstLaunch".into(),
                    ));
                } else {
                    checks.push(ok("Xcode licence", "accepted, first launch done".into()));
                }
                if xcode.simulators.is_empty() {
                    checks.push(warn(
                        "iOS Simulators",
                        "none available. Install a runtime with: xcodebuild -downloadPlatform iOS".into(),
                    ));
                } else {
                    let booted = xcode
                        .simulators
                        .iter()
                        .filter(|s| matches!(s.state, veltic_host_protocol::SimulatorState::Booted))
                        .count();
                    checks.push(ok(
                        "iOS Simulators",
                        format!("{} available, {booted} booted", xcode.simulators.len()),
                    ));
                }
            }
            None => checks.push(warn(
                "Xcode",
                "not found (xcode-select has no developer directory). iOS and macOS apps cannot build here until Xcode is installed and selected.".into(),
            )),
        }
    }

    match capabilities::detect_android().await {
        Some(android) => {
            let mut detail = if android.emulators.is_empty() {
                format!("SDK at {}, no emulators (AVDs) created", android.sdk_path)
            } else {
                format!(
                    "SDK at {}, emulators: {}",
                    android.sdk_path,
                    android.emulators.join(", ")
                )
            };
            /* android: what an emulator preview needs on top of the SDK. */
            detail.push_str(&format!(
                ", system images: {}, Java: {}, KVM: {}",
                if android.system_images.is_empty() {
                    "none".to_string()
                } else {
                    android.system_images.join(", ")
                },
                android.java.as_deref().unwrap_or("not found"),
                match android.kvm {
                    Some(true) => "available",
                    Some(false) => "unavailable",
                    None => "n/a",
                },
            ));
            checks.push(ok("Android SDK", detail));
        }
        None => checks.push(info(
            "Android SDK",
            "not found, Android previews are unavailable here".into(),
        )),
    }

    for line in crate::tools::status_lines(paths) {
        let status = if line.contains("not installed") {
            CheckStatus::Warn
        } else if line.contains("only") {
            CheckStatus::Info
        } else {
            CheckStatus::Ok
        };
        let first = line.split(' ').next().unwrap_or("");
        let name = if first == "axe" || first == "serve-sim" {
            format!("Pinned tool {first}")
        } else {
            "Pinned tools".to_string()
        };
        checks.push(Check {
            name,
            status,
            detail: line,
        });
    }

    match &config.host_id {
        Some(host_id) => match token_storage(paths, host_id) {
            TokenStorage::Keychain => {
                checks.push(ok("Device token", "stored in the OS keychain".into()))
            }
            TokenStorage::File => checks.push(warn(
                "Device token",
                format!(
                    "no keychain was available, so the token is in {} with mode 0600",
                    paths.token_file().display()
                ),
            )),
            TokenStorage::None => checks.push(fail(
                "Device token",
                "missing: this device looks paired but has no token. Run veltic-host pair again."
                    .into(),
            )),
        },
        None => checks.push(info(
            "Device token",
            "not paired yet, so there is no token".into(),
        )),
    }

    match &config.server_url {
        Some(server) => {
            let probe = probe_server(server).await;
            match probe {
                Ok(()) => checks.push(ok("Server", format!("{server} answers"))),
                Err(detail) => {
                    checks.push(fail("Server", format!("{server} did not answer: {detail}")))
                }
            }
            if cfg!(target_os = "macos") && is_lan_server(server) {
                checks.push(warn(
                    "Local Network",
                    "the server is on your local network, so macOS asks for Local Network permission for Veltic Host before the daemon can connect. Allow it in System Settings, Privacy and Security, Local Network. A Tailscale address does not need it.".into(),
                ));
            }
            match &config.host_id {
                Some(host_id) => {
                    if crate::config::load_token(paths, host_id).is_some() {
                        checks.push(ok("Pairing", format!("paired as host {host_id}")));
                    }
                }
                None => checks.push(warn(
                    "Pairing",
                    "a server is set but this device is not paired".into(),
                )),
            }
        }
        None => checks.push(info(
            "Server",
            "no server set. Pair with: veltic-host pair --server <url> --code XXXX-XXXX".into(),
        )),
    }

    checks.push(info("Data folder", paths.data_dir.display().to_string()));
    checks.push(info(
        "Workspaces folder",
        paths.workspaces_dir.display().to_string(),
    ));
    checks
}

/// Any HTTP answer at all counts as reachable: the root path may 404, and
/// that still proves the server is there.
async fn probe_server(server: &str) -> std::result::Result<(), String> {
    let server = crate::enroll::normalize_server(server).map_err(|e| e.to_string())?;
    let client = crate::enroll::http_client_for(&server, Some(std::time::Duration::from_secs(5)))
        .map_err(|e| e.to_string())?;
    match client.get(&server).send().await {
        Ok(_) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
