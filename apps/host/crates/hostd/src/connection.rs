//! The single outbound WebSocket to the control plane, and the daemon state
//! around it. Reconnects with jittered backoff, pings every 25 s, and
//! honours the contract's close codes: 4401 removed (stop the workspaces,
//! keep the folders, wait for a fresh pairing), 4409 replaced by another
//! instance of hostd (stand down), 4426 too old (stand down).

use crate::config::{load_token, Config};
use crate::paths::Paths;
use crate::streams::Streams;
use crate::workspaces::{RequestError, WorkspaceManager};
use crate::{log, Result, VERSION};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, Mutex, Notify, RwLock};
use tokio_tungstenite::tungstenite::Message;
use veltic_host_protocol::{
    decode_frame, HostArch, HostCapabilities, HostError, HostErrorCode, HostMessage, HostOs,
    HostReadings, HostRequest, ServerMessage, CLOSE_REPLACED, CLOSE_TOO_OLD, CLOSE_UNAUTHORIZED,
    HOST_PROTOCOL,
};

#[derive(Debug)]
pub enum OutFrame {
    Text(String),
    Binary(Vec<u8>),
    Ping,
    Pong(Vec<u8>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionState {
    Unpaired,
    Connecting,
    Online,
    Offline,
    Removed,
    Replaced,
    TooOld,
}

impl ConnectionState {
    pub fn as_str(&self) -> &'static str {
        match self {
            ConnectionState::Unpaired => "unpaired",
            ConnectionState::Connecting => "connecting",
            ConnectionState::Online => "online",
            ConnectionState::Offline => "offline",
            ConnectionState::Removed => "removed",
            ConnectionState::Replaced => "replaced",
            ConnectionState::TooOld => "tooOld",
        }
    }
}

pub struct Daemon {
    pub paths: Paths,
    pub config: RwLock<Config>,
    pub connection: RwLock<ConnectionState>,
    pub workspaces: WorkspaceManager,
    pub streams: Arc<Streams>,
    outbox: RwLock<Option<mpsc::Sender<OutFrame>>>,
    pub capabilities: RwLock<Option<HostCapabilities>>,
    pub readings: RwLock<Option<HostReadings>>,
    pub wake: Notify,
    workspace_events: Mutex<Option<mpsc::UnboundedReceiver<veltic_host_protocol::HostWorkspace>>>,
}

impl Daemon {
    pub async fn new(paths: Paths) -> Result<Daemon> {
        let config = Config::load(&paths);
        let (events_tx, events_rx) = mpsc::unbounded_channel();
        let workspaces = WorkspaceManager::new(paths.clone(), events_tx);
        let initial = if config.paired() {
            ConnectionState::Offline
        } else {
            ConnectionState::Unpaired
        };
        Ok(Daemon {
            paths,
            config: RwLock::new(config),
            connection: RwLock::new(initial),
            workspaces,
            streams: Arc::new(Streams::new()),
            outbox: RwLock::new(None),
            capabilities: RwLock::new(None),
            readings: RwLock::new(None),
            wake: Notify::new(),
            workspace_events: Mutex::new(Some(events_rx)),
        })
    }

    /// Background work: workspace crash reports, readings every 10 s,
    /// capability refreshes every few minutes, and first-start tool
    /// installation on a Mac.
    pub fn spawn_background(self: &Arc<Self>) {
        let daemon = self.clone();
        tokio::spawn(async move {
            let mut events = match daemon.workspace_events.lock().await.take() {
                Some(events) => events,
                None => return,
            };
            while let Some(workspace) = events.recv().await {
                daemon.send(&HostMessage::Workspace { workspace }).await;
            }
        });

        let daemon = self.clone();
        tokio::spawn(async move {
            let mut sampler = crate::readings::Sampler::new(daemon.paths.workspaces_dir.clone());
            loop {
                let pids = daemon.workspaces.running_pids().await;
                let sample = sampler.sample(&pids).await;
                *daemon.readings.write().await = Some(sample.clone());
                daemon
                    .send(&HostMessage::Readings { readings: sample })
                    .await;
                tokio::time::sleep(Duration::from_secs(10)).await;
            }
        });

        let daemon = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(300)).await;
                let fresh = crate::capabilities::detect(&daemon.paths).await;
                let changed = {
                    let mut current = daemon.capabilities.write().await;
                    let changed = current.as_ref() != Some(&fresh);
                    *current = Some(fresh.clone());
                    changed
                };
                if changed {
                    daemon
                        .send(&HostMessage::Capabilities {
                            capabilities: fresh,
                        })
                        .await;
                }
            }
        });

        let daemon = self.clone();
        tokio::spawn(async move {
            // First start installs the pinned tools on a Mac. Agent-side
            // simulator work needs them; a failure here must never stop the
            // daemon, and `doctor` reports the state either way.
            match crate::tools::install_all(&daemon.paths).await {
                Ok(lines) => {
                    for line in lines {
                        log::line(&format!("tools: {line}"));
                    }
                }
                Err(e) => log::line(&format!(
                    "tools: install failed, continuing without them: {e}"
                )),
            }
        });
    }

    /// Sends one host message if connected. Returns false when offline, in
    /// which case the message is dropped: readings are periodic anyway, and
    /// the next `hello` re-states workspaces and paused.
    pub async fn send(&self, message: &HostMessage) -> bool {
        let outbox = self.outbox.read().await.clone();
        match outbox {
            Some(sender) => {
                let text = serde_json::to_string(message).unwrap_or_default();
                sender.send(OutFrame::Text(text)).await.is_ok()
            }
            None => false,
        }
    }

    pub async fn outbox(&self) -> Option<mpsc::Sender<OutFrame>> {
        self.outbox.read().await.clone()
    }

    async fn set_connection(&self, state: ConnectionState) {
        *self.connection.write().await = state;
    }

    /// Pausing stops every agentd and refuses starts until resumed. The flag
    /// persists across daemon restarts. `announce` sends the tray's `state`
    /// message; a control-plane pause gets its answer as a response instead.
    pub async fn set_paused(&self, paused: bool, announce: bool) {
        {
            let mut config = self.config.write().await;
            config.paused = paused;
            if let Err(e) = config.save(&self.paths) {
                log::line(&format!("saving the paused flag failed: {e}"));
            }
        }
        if paused {
            self.workspaces.stop_all().await;
        }
        log::line(if paused {
            "hosting paused"
        } else {
            "hosting resumed"
        });
        if announce {
            self.send(&HostMessage::State { paused }).await;
        }
    }

    pub async fn refresh_capabilities(&self) -> HostCapabilities {
        let fresh = crate::capabilities::detect(&self.paths).await;
        *self.capabilities.write().await = Some(fresh.clone());
        fresh
    }
}

/* ---------- The connection loop ---------- */

enum SessionEnd {
    Retry(String),
    Removed(String),
    Replaced,
    TooOld(String),
    Unpaired,
}

pub async fn run(daemon: Arc<Daemon>) {
    let mut attempt: u32 = 0;
    loop {
        {
            let config = daemon.config.read().await;
            if !config.paired() {
                daemon.set_connection(ConnectionState::Unpaired).await;
            }
        }
        match session(&daemon).await {
            SessionEnd::Unpaired => {
                daemon.set_connection(ConnectionState::Unpaired).await;
                daemon.wake.notified().await;
            }
            SessionEnd::Removed(reason) => {
                log::line(&format!("the control plane removed this host: {reason}"));
                daemon.set_connection(ConnectionState::Removed).await;
                daemon.workspaces.stop_all().await;
                daemon.wake.notified().await;
            }
            SessionEnd::Replaced => {
                log::line("another veltic-hostd instance connected as this host, standing down");
                daemon.set_connection(ConnectionState::Replaced).await;
                daemon.wake.notified().await;
            }
            SessionEnd::TooOld(reason) => {
                log::line(&format!("this hostd is too old for the server: {reason}"));
                daemon.set_connection(ConnectionState::TooOld).await;
                daemon.wake.notified().await;
            }
            SessionEnd::Retry(reason) => {
                attempt = attempt.saturating_add(1);
                daemon.set_connection(ConnectionState::Offline).await;
                let base = (1u64 << attempt.min(5)).min(30);
                let jitter = (std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.subsec_nanos() as u64)
                    .unwrap_or(0)
                    % 1000)
                    + 250;
                let delay = Duration::from_millis(base * 1000 + jitter);
                log::line(&format!(
                    "disconnected: {reason}; retrying in {:.1}s",
                    delay.as_secs_f64()
                ));
                tokio::select! {
                    _ = tokio::time::sleep(delay) => {}
                    _ = daemon.wake.notified() => {}
                }
                continue;
            }
        }
        attempt = 0;
    }
}

async fn session(daemon: &Arc<Daemon>) -> SessionEnd {
    let (server, host_id, name, paused) = {
        let config = daemon.config.read().await;
        match (config.server_url.clone(), config.host_id.clone()) {
            (Some(server), Some(host_id)) => (
                server,
                host_id,
                config
                    .name
                    .clone()
                    .unwrap_or_else(crate::capabilities::default_device_name),
                config.paused,
            ),
            _ => return SessionEnd::Unpaired,
        }
    };
    let Some(token) = load_token(&daemon.paths, &host_id) else {
        log::line("paired but no device token found, not connecting");
        return SessionEnd::Unpaired;
    };
    let url = match crate::enroll::connect_url(&server) {
        Ok(url) => url,
        Err(e) => return SessionEnd::Retry(e.0),
    };
    let request = match tokio_tungstenite::tungstenite::http::Request::builder()
        .uri(&url)
        .header("authorization", format!("Bearer {token}"))
        .header("host", host_header(&url))
        .header("connection", "Upgrade")
        .header("upgrade", "websocket")
        .header("sec-websocket-version", "13")
        .header(
            "sec-websocket-key",
            tokio_tungstenite::tungstenite::handshake::client::generate_key(),
        )
        .body(())
    {
        Ok(request) => request,
        Err(e) => return SessionEnd::Retry(format!("building the connect request: {e}")),
    };

    daemon.set_connection(ConnectionState::Connecting).await;
    let connector = match crate::tls::websocket_connector() {
        Ok(connector) => connector,
        Err(e) => return SessionEnd::Retry(e.0),
    };
    let (socket, _response) = match tokio_tungstenite::connect_async_tls_with_config(
        request,
        None,
        false,
        Some(connector),
    )
    .await
    {
        Ok(pair) => pair,
        Err(tokio_tungstenite::tungstenite::Error::Http(response)) => {
            let status = response.status().as_u16();
            if status == 401 || status == 403 {
                return SessionEnd::Removed(format!(
                    "the server refused the device token (HTTP {status})"
                ));
            }
            return SessionEnd::Retry(format!(
                "the server answered HTTP {status} to the WebSocket upgrade"
            ));
        }
        Err(e) => return SessionEnd::Retry(e.to_string()),
    };
    log::line(&format!("connected to {server} as host {host_id}"));

    let (mut sink, mut source) = socket.split();
    let (outbox_tx, mut outbox_rx) = mpsc::channel::<OutFrame>(256);
    // Other tasks (readings, workspace events) get the outbox only after
    // `hello` is queued, so `hello` is always the first message.
    let writer = tokio::spawn(async move {
        while let Some(frame) = outbox_rx.recv().await {
            let message = match frame {
                OutFrame::Text(text) => Message::Text(text.into()),
                OutFrame::Binary(bytes) => Message::Binary(bytes.into()),
                OutFrame::Ping => Message::Ping(Vec::new().into()),
                OutFrame::Pong(bytes) => Message::Pong(bytes.into()),
            };
            if sink.send(message).await.is_err() {
                break;
            }
        }
    });
    let pinger = {
        let outbox = outbox_tx.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(25)).await;
                if outbox.send(OutFrame::Ping).await.is_err() {
                    break;
                }
            }
        })
    };

    let capabilities = daemon.refresh_capabilities().await;
    let hello = HostMessage::Hello {
        protocol: HOST_PROTOCOL,
        host_id: host_id.clone(),
        version: VERSION.to_string(),
        name: name.clone(),
        os: HostOs::current(),
        arch: HostArch::current(),
        os_version: crate::capabilities::os_version().await,
        paused,
        capabilities,
        workspaces: daemon.workspaces.list().await,
    };
    let hello_text = serde_json::to_string(&hello).unwrap_or_default();
    if outbox_tx.send(OutFrame::Text(hello_text)).await.is_err() {
        finish(daemon, writer, pinger).await;
        return SessionEnd::Retry("the socket closed while saying hello".to_string());
    }
    *daemon.outbox.write().await = Some(outbox_tx.clone());
    daemon.set_connection(ConnectionState::Online).await;

    let mut end = SessionEnd::Retry("the socket closed".to_string());
    while let Some(item) = source.next().await {
        match item {
            Ok(Message::Text(text)) => {
                handle_text(daemon, text.as_str(), &name).await;
            }
            Ok(Message::Binary(bytes)) => match decode_frame(&bytes) {
                Some((stream, payload)) => {
                    let payload = payload.to_vec();
                    daemon.streams.deliver(stream, payload).await;
                }
                None => log::line("ignored a binary frame shorter than its header"),
            },
            Ok(Message::Ping(payload)) => {
                if let Some(outbox) = daemon.outbox().await {
                    let _ = outbox.send(OutFrame::Pong(payload.to_vec())).await;
                }
            }
            Ok(Message::Pong(_)) => {}
            Ok(Message::Close(frame)) => {
                end = match frame {
                    Some(frame) => {
                        let code: u16 = frame.code.into();
                        let reason = frame.reason.to_string();
                        match code {
                            CLOSE_UNAUTHORIZED => SessionEnd::Removed(if reason.is_empty() {
                                "token unknown or revoked".to_string()
                            } else {
                                reason
                            }),
                            CLOSE_REPLACED => SessionEnd::Replaced,
                            CLOSE_TOO_OLD => SessionEnd::TooOld(reason),
                            _ => {
                                SessionEnd::Retry(format!("closed by the server with code {code}"))
                            }
                        }
                    }
                    None => SessionEnd::Retry("closed by the server".to_string()),
                };
                break;
            }
            Ok(Message::Frame(_)) => {}
            Err(e) => {
                end = SessionEnd::Retry(e.to_string());
                break;
            }
        }
    }
    finish(daemon, writer, pinger).await;
    end
}

async fn finish(
    daemon: &Arc<Daemon>,
    writer: tokio::task::JoinHandle<()>,
    pinger: tokio::task::JoinHandle<()>,
) {
    *daemon.outbox.write().await = None;
    daemon.streams.close_all().await;
    writer.abort();
    pinger.abort();
}

fn host_header(url: &str) -> String {
    url.split("://")
        .nth(1)
        .unwrap_or("")
        .split('/')
        .next()
        .unwrap_or("")
        .to_string()
}

async fn handle_text(daemon: &Arc<Daemon>, text: &str, device_name: &str) {
    let message: ServerMessage = match serde_json::from_str(text) {
        Ok(message) => message,
        Err(e) => {
            let shown: String = text.chars().take(120).collect();
            log::line(&format!(
                "ignored an unreadable server message ({e}): {shown}"
            ));
            return;
        }
    };
    match message {
        ServerMessage::Welcome {
            owner,
            account,
            min_version,
            server_time,
            ..
        } => {
            crate::timefmt::set_server_time(&server_time);
            log::line(&format!(
                "welcomed by the control plane for {} ({})",
                owner.name, account.name
            ));
            if !min_version.is_empty() && version_less(VERSION, &min_version) {
                log::line(&format!(
                    "note: the server asks for hostd {min_version} or later, this is {VERSION}"
                ));
            }
            let mut config = daemon.config.write().await;
            config.owner_name = Some(owner.name);
            config.account_name = Some(account.name);
            let _ = config.save(&daemon.paths);
        }
        ServerMessage::Request {
            id,
            expires_at,
            request,
        } => {
            let daemon = daemon.clone();
            let device_name = device_name.to_string();
            tokio::spawn(async move {
                handle_request(&daemon, id, expires_at, request, &device_name).await;
            });
        }
        ServerMessage::Open {
            stream,
            workspace_id,
        } => {
            let daemon = daemon.clone();
            tokio::spawn(async move {
                open_stream(&daemon, stream, workspace_id).await;
            });
        }
        ServerMessage::Credit { stream, bytes } => {
            daemon.streams.grant_credit(stream, bytes).await;
        }
        ServerMessage::Close { stream } => {
            daemon.streams.close(stream).await;
        }
    }
}

async fn open_stream(daemon: &Arc<Daemon>, stream: u32, workspace_id: String) {
    let refuse = |reason: String| {
        let daemon = daemon.clone();
        async move {
            daemon.send(&HostMessage::Refused { stream, reason }).await;
        }
    };
    let Some(outbox) = daemon.outbox().await else {
        return;
    };
    match daemon.workspaces.port_for(&workspace_id).await {
        Some(port) => {
            if let Err(reason) = daemon.streams.open(stream, port, outbox).await {
                refuse(reason).await;
            }
        }
        None => {
            refuse(format!(
                "No running workspace {workspace_id} on this device."
            ))
            .await
        }
    }
}

async fn handle_request(
    daemon: &Arc<Daemon>,
    id: String,
    expires_at: String,
    request: HostRequest,
    device_name: &str,
) {
    if crate::timefmt::is_expired(&expires_at) {
        respond_error(
            daemon,
            &id,
            HostErrorCode::Expired,
            format!("request expired at {expires_at}"),
        )
        .await;
        return;
    }
    let paused = daemon.config.read().await.paused;
    let outcome: std::result::Result<serde_json::Value, RequestError> = async {
        match request {
            HostRequest::WorkspaceStart { params } => {
                if paused {
                    Err(RequestError {
                        code: HostErrorCode::Paused,
                        message: format!("Hosting is paused on {device_name}."),
                    })
                } else {
                    let workspace = daemon.workspaces.start(&params).await?;
                    Ok(serde_json::to_value(workspace).unwrap_or_default())
                }
            }
            HostRequest::WorkspaceStop { params } => {
                let workspace = daemon.workspaces.stop(&params.workspace_id).await?;
                Ok(serde_json::to_value(workspace).unwrap_or_default())
            }
            HostRequest::WorkspaceDestroy { params } => {
                daemon.workspaces.destroy(&params.workspace_id).await?;
                Ok(serde_json::json!({ "ok": true }))
            }
            HostRequest::WorkspaceStatus { params } => {
                let status = daemon.workspaces.status(&params.workspace_id).await;
                Ok(serde_json::to_value(status).unwrap_or(serde_json::Value::Null))
            }
            HostRequest::HostPause { .. } => {
                daemon.set_paused(true, false).await;
                Ok(serde_json::json!({ "paused": true }))
            }
            HostRequest::HostResume { .. } => {
                daemon.set_paused(false, false).await;
                Ok(serde_json::json!({ "paused": false }))
            }
            HostRequest::CapabilitiesRefresh { .. } => {
                let capabilities = daemon.refresh_capabilities().await;
                Ok(serde_json::to_value(capabilities).unwrap_or_default())
            }
        }
    }
    .await;
    match outcome {
        Ok(result) => {
            daemon
                .send(&HostMessage::Response {
                    id,
                    ok: true,
                    result: Some(result),
                    error: None,
                })
                .await;
        }
        Err(error) => respond_error(daemon, &id, error.code, error.message).await,
    }
}

async fn respond_error(daemon: &Arc<Daemon>, id: &str, code: HostErrorCode, message: String) {
    let message: String = message.chars().take(2000).collect();
    daemon
        .send(&HostMessage::Response {
            id: id.to_string(),
            ok: false,
            result: None,
            error: Some(HostError { code, message }),
        })
        .await;
}

/// Semver-ish comparison for the welcome note; only ever a hint in the log.
fn version_less(current: &str, minimum: &str) -> bool {
    let parse = |text: &str| -> Vec<u32> {
        text.trim_start_matches('v')
            .split(['.', '-'])
            .map(|part| part.parse::<u32>().unwrap_or(0))
            .collect()
    };
    parse(current) < parse(minimum)
}
