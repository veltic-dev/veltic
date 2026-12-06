//! The local control socket: how the tray app and the `veltic-host` CLI
//! talk to the daemon. A Unix socket at `<data>/run/control.sock` (mode
//! 0600) on macOS and Linux, a named pipe on Windows, speaking one JSON
//! request per line and one JSON response per line. Same-user only, and no
//! other host can reach it: this is a local interface, not a network one.
//!
//! Methods: `status`, `pair`, `unpair`, `pause`, `resume`, `workspaces`,
//! `logs`, `doctor`, `capabilities.refresh`, `tools.install`.

use crate::config::{token_storage, TokenStorage};
use crate::connection::{ConnectionState, Daemon};
use crate::paths::Paths;
use crate::{err, Error, Result, VERSION};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use veltic_host_protocol::{HostCapabilities, HostReadings, HostWorkspace};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ControlRequest {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ControlResponse {
    pub id: u64,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusInfo {
    pub version: String,
    pub paired: bool,
    pub host_id: Option<String>,
    pub name: Option<String>,
    pub server_url: Option<String>,
    pub owner_name: Option<String>,
    pub account_name: Option<String>,
    pub connection: String,
    pub paused: bool,
    pub data_dir: String,
    pub workspaces_dir: String,
    pub token_storage: TokenStorage,
    pub workspaces: Vec<HostWorkspace>,
    pub capabilities: Option<HostCapabilities>,
    pub readings: Option<HostReadings>,
    pub streams: usize,
}

pub async fn status_of(daemon: &Daemon) -> StatusInfo {
    let config = daemon.config.read().await.clone();
    let token_storage = match &config.host_id {
        Some(host_id) => token_storage(&daemon.paths, host_id),
        None => TokenStorage::None,
    };
    StatusInfo {
        version: VERSION.to_string(),
        paired: config.paired(),
        host_id: config.host_id,
        name: config.name,
        server_url: config.server_url,
        owner_name: config.owner_name,
        account_name: config.account_name,
        connection: daemon.connection.read().await.as_str().to_string(),
        paused: config.paused,
        data_dir: daemon.paths.data_dir.display().to_string(),
        workspaces_dir: daemon.paths.workspaces_dir.display().to_string(),
        token_storage,
        workspaces: daemon.workspaces.list().await,
        capabilities: daemon.capabilities.read().await.clone(),
        readings: daemon.readings.read().await.clone(),
        streams: daemon.streams.count().await,
    }
}

async fn dispatch(
    daemon: &Arc<Daemon>,
    request: &ControlRequest,
) -> std::result::Result<Value, String> {
    let paths = &daemon.paths;
    match request.method.as_str() {
        "status" => Ok(serde_json::to_value(status_of(daemon).await).unwrap_or_default()),
        "workspaces" => {
            Ok(serde_json::to_value(daemon.workspaces.list().await).unwrap_or_default())
        }
        "pair" => {
            let server = str_param(&request.params, "server").ok_or("pair needs a server URL")?;
            let code = str_param(&request.params, "code").ok_or("pair needs a pairing code")?;
            let name = str_param(&request.params, "name");
            let mut config = daemon.config.read().await.clone();
            // A fresh pairing replaces the old one; drop the old token first
            // so a half-finished re-pair never points at the wrong host.
            if let Some(old) = config.host_id.take() {
                crate::config::delete_token(paths, &old);
            }
            let paired = crate::enroll::pair(paths, &mut config, &server, &code, name)
                .await
                .map_err(|e: Error| e.0)?;
            *daemon.config.write().await = config;
            *daemon.connection.write().await = ConnectionState::Offline;
            daemon.wake.notify_waiters();
            Ok(serde_json::json!({
                "hostId": paired.host_id,
                "ownerName": paired.owner_name,
                "accountName": paired.account_name,
                "tokenStorage": paired.token_storage,
            }))
        }
        "unpair" => {
            daemon.workspaces.stop_all().await;
            let mut config = daemon.config.write().await;
            crate::enroll::unpair(paths, &mut config).map_err(|e: Error| e.0)?;
            drop(config);
            *daemon.connection.write().await = ConnectionState::Unpaired;
            daemon.wake.notify_waiters();
            Ok(serde_json::json!({ "ok": true }))
        }
        "pause" => {
            daemon.set_paused(true, true).await;
            Ok(serde_json::json!({ "paused": true }))
        }
        "resume" => {
            daemon.set_paused(false, true).await;
            Ok(serde_json::json!({ "paused": false }))
        }
        "logs" => {
            let lines = request
                .params
                .get("lines")
                .and_then(|v| v.as_u64())
                .unwrap_or(200)
                .min(5000) as usize;
            let path = match str_param(&request.params, "workspaceId") {
                Some(workspace_id) => {
                    if !crate::paths::valid_workspace_id(&workspace_id) {
                        return Err(format!("invalid workspace id {workspace_id:?}"));
                    }
                    paths.workspace_log(&workspace_id)
                }
                None => paths.logs_dir.join("hostd.log"),
            };
            Ok(
                serde_json::json!({ "path": path.display().to_string(), "text": crate::workspaces::log_tail(&path, lines) }),
            )
        }
        "doctor" => {
            let config = daemon.config.read().await.clone();
            let checks = crate::doctor::run(paths, &config).await;
            Ok(serde_json::to_value(checks).unwrap_or_default())
        }
        "capabilities.refresh" => {
            let capabilities = daemon.refresh_capabilities().await;
            Ok(serde_json::to_value(capabilities).unwrap_or_default())
        }
        "tools.install" => {
            let lines = crate::tools::install_all(paths)
                .await
                .map_err(|e: Error| e.0)?;
            daemon.refresh_capabilities().await;
            Ok(serde_json::json!({ "lines": lines }))
        }
        other => Err(format!("unknown control method {other:?}")),
    }
}

fn str_param(params: &Value, key: &str) -> Option<String> {
    params
        .get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

async fn serve_conn<S>(daemon: Arc<Daemon>, stream: S)
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (reader, mut writer) = tokio::io::split(stream);
    let mut lines = BufReader::new(reader).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<ControlRequest>(&line) {
            Ok(request) => {
                let (ok, result, error) = match dispatch(&daemon, &request).await {
                    Ok(result) => (true, Some(result), None),
                    Err(error) => (false, None, Some(error)),
                };
                ControlResponse {
                    id: request.id,
                    ok,
                    result,
                    error,
                }
            }
            Err(e) => ControlResponse {
                id: 0,
                ok: false,
                result: None,
                error: Some(format!("bad request: {e}")),
            },
        };
        let mut text = serde_json::to_string(&response).unwrap_or_default();
        text.push('\n');
        if writer.write_all(text.as_bytes()).await.is_err() {
            break;
        }
    }
}

#[cfg(unix)]
pub async fn serve(daemon: Arc<Daemon>) -> Result<()> {
    let socket_path = daemon.paths.control_socket();
    if let Some(parent) = socket_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // A leftover socket file from a crashed daemon would block the bind; one
    // from a live daemon must not be stolen.
    if socket_path.exists() {
        match tokio::net::UnixStream::connect(&socket_path).await {
            Ok(_) => {
                return err(format!(
                    "another veltic-hostd is already listening on {}",
                    socket_path.display()
                ))
            }
            Err(_) => {
                let _ = std::fs::remove_file(&socket_path);
            }
        }
    }
    let listener = tokio::net::UnixListener::bind(&socket_path)?;
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&socket_path, std::fs::Permissions::from_mode(0o600));
    }
    crate::log::line(&format!("control socket at {}", socket_path.display()));
    loop {
        let (stream, _addr) = listener.accept().await?;
        let daemon = daemon.clone();
        tokio::spawn(async move { serve_conn(daemon, stream).await });
    }
}

#[cfg(windows)]
pub async fn serve(daemon: Arc<Daemon>) -> Result<()> {
    use tokio::net::windows::named_pipe::ServerOptions;
    let pipe = pipe_name(&daemon.paths);
    crate::log::line(&format!("control pipe at {pipe}"));
    let mut first = true;
    loop {
        let server = ServerOptions::new()
            .first_pipe_instance(first)
            .create(&pipe)
            .map_err(Error::from)?;
        first = false;
        server.connect().await?;
        let daemon = daemon.clone();
        tokio::spawn(async move { serve_conn(daemon, server).await });
    }
}

#[cfg(windows)]
pub fn pipe_name(paths: &Paths) -> String {
    // Distinct data dirs (a test daemon beside a real one) get distinct pipes.
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in paths.data_dir.to_string_lossy().bytes() {
        hash ^= byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!(r"\\.\pipe\veltic-host-control-{hash:08x}")
}

/* ---------- Client, used by the CLI and the tray app ---------- */

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

pub async fn call(paths: &Paths, method: &str, params: Value) -> Result<Value> {
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    let request = ControlRequest {
        id,
        method: method.to_string(),
        params,
    };
    let text = format!("{}\n", serde_json::to_string(&request)?);
    let line = round_trip(paths, &text).await?;
    let response: ControlResponse = serde_json::from_str(&line)?;
    if response.ok {
        Ok(response.result.unwrap_or(Value::Null))
    } else {
        err(response
            .error
            .unwrap_or_else(|| "the daemon reported an error".to_string()))
    }
}

#[cfg(unix)]
async fn round_trip(paths: &Paths, text: &str) -> Result<String> {
    let stream = tokio::net::UnixStream::connect(paths.control_socket())
        .await
        .map_err(|e| {
            Error(format!(
                "veltic-hostd is not running (no answer on {}): {e}",
                paths.control_socket().display()
            ))
        })?;
    exchange(stream, text).await
}

#[cfg(windows)]
async fn round_trip(paths: &Paths, text: &str) -> Result<String> {
    use tokio::net::windows::named_pipe::ClientOptions;
    let pipe = pipe_name(paths);
    let mut last_error = None;
    // A freshly started daemon may take a moment to offer a pipe instance.
    for _ in 0..20 {
        match ClientOptions::new().open(&pipe) {
            Ok(stream) => return exchange(stream, text).await,
            Err(e) => {
                last_error = Some(e);
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
        }
    }
    err(format!(
        "veltic-hostd is not running (no answer on {pipe}): {}",
        last_error.map(|e| e.to_string()).unwrap_or_default()
    ))
}

async fn exchange<S>(stream: S, text: &str) -> Result<String>
where
    S: AsyncRead + AsyncWrite + Unpin,
{
    let (reader, mut writer) = tokio::io::split(stream);
    writer.write_all(text.as_bytes()).await?;
    let mut lines = BufReader::new(reader).lines();
    match lines.next_line().await? {
        Some(line) => Ok(line),
        None => err("veltic-hostd closed the control connection without answering"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::HostdOptions;

    /* The whole request/response cycle over a duplex stream: the same code
    the Unix socket and the Windows pipe run, testable in sandboxes that
    ban AF_UNIX outright. */
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn control_api_answers_status_pause_and_unknown_methods() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let data_dir = std::env::temp_dir().join(format!("veltic-host-control-test-{nanos}"));
        let paths = Paths::resolve(&HostdOptions {
            data_dir: Some(data_dir),
            workspaces_dir: None,
        })
        .expect("paths");
        paths.ensure().expect("dirs");
        let daemon = Arc::new(Daemon::new(paths).await.expect("daemon"));
        let (server_side, client_side) = tokio::io::duplex(64 * 1024);
        tokio::spawn(async move { serve_conn(daemon.clone(), server_side).await });
        let (reader, mut writer) = tokio::io::split(client_side);
        let mut lines = BufReader::new(reader).lines();

        async fn ask(
            writer: &mut (impl AsyncWrite + Unpin),
            lines: &mut tokio::io::Lines<BufReader<tokio::io::ReadHalf<tokio::io::DuplexStream>>>,
            id: u64,
            method: &str,
        ) -> ControlResponse {
            let text = serde_json::json!({ "id": id, "method": method, "params": {} }).to_string();
            writer
                .write_all(format!("{text}\n").as_bytes())
                .await
                .expect("write request");
            let line = tokio::time::timeout(std::time::Duration::from_secs(10), lines.next_line())
                .await
                .expect("timeout")
                .expect("read line")
                .expect("a response line");
            serde_json::from_str(&line).expect("response json")
        }

        let status = ask(&mut writer, &mut lines, 1, "status").await;
        assert!(status.ok);
        let result = status.result.expect("status result");
        assert_eq!(result["paired"], false);
        assert_eq!(result["connection"], "unpaired");

        let paused = ask(&mut writer, &mut lines, 2, "pause").await;
        assert!(paused.ok);
        assert_eq!(paused.result.expect("pause result")["paused"], true);

        let unknown = ask(&mut writer, &mut lines, 3, "nope").await;
        assert!(!unknown.ok);
        assert!(unknown
            .error
            .expect("error")
            .contains("unknown control method"));
    }
}
