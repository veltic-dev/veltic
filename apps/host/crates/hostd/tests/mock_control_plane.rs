/* End to end against a tiny in-process mock control plane: enroll over
HTTP, `hello` over the WebSocket, start a real agentd (the actual files
from packages/sandbox/agentd, run by the system node), talk HTTP to it
through a stream, then stop and destroy. Also covers expiry, pause
refusing starts, streams to unknown workspaces, and revocation (4401). */

use futures_util::{SinkExt, StreamExt};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;
use veltic_host_protocol::{
    decode_frame, encode_frame, EnrollInput, HostErrorCode, HostMessage, ServerMessage,
    WorkspaceState,
};
use veltic_hostd::connection::Daemon;
use veltic_hostd::paths::Paths;
use veltic_hostd::HostdOptions;

const HOST_ID: &str = "9a1f3e7c-2b4d-4c8e-a6f0-1d2e3f4a5b6c";
const DEVICE_TOKEN: &str = "vh_test_device_token_0123456789abcdef";
const WORKSPACE_ID: &str = "0b7d6a52-3c1e-4f7a-9d2b-5e8f1a6c4b39";
const AGENTD_TOKEN: &str = "agentd-token-0123456789abcdef";

type ServerSocket = WebSocketStream<TcpStream>;

struct MockControlPlane {
    server_url: String,
    enrolls: Arc<Mutex<Vec<EnrollInput>>>,
    connections: mpsc::UnboundedReceiver<ServerSocket>,
}

async fn start_mock() -> MockControlPlane {
    let listener = TcpListener::bind(("127.0.0.1", 0))
        .await
        .expect("bind mock");
    let port = listener.local_addr().expect("addr").port();
    let enrolls: Arc<Mutex<Vec<EnrollInput>>> = Arc::new(Mutex::new(Vec::new()));
    let (connections_tx, connections_rx) = mpsc::unbounded_channel();
    let enrolls_clone = enrolls.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let enrolls = enrolls_clone.clone();
            let connections = connections_tx.clone();
            tokio::spawn(async move {
                handle_conn(stream, enrolls, connections).await;
            });
        }
    });
    MockControlPlane {
        server_url: format!("http://127.0.0.1:{port}"),
        enrolls,
        connections: connections_rx,
    }
}

#[allow(clippy::result_large_err)]
async fn handle_conn(
    mut stream: TcpStream,
    enrolls: Arc<Mutex<Vec<EnrollInput>>>,
    connections: mpsc::UnboundedSender<ServerSocket>,
) {
    let mut peek = [0u8; 64];
    let n = stream.peek(&mut peek).await.unwrap_or(0);
    let head = String::from_utf8_lossy(&peek[..n]).into_owned();
    if head.starts_with("POST /host/v1/enroll") {
        handle_enroll(stream, enrolls).await;
    } else if head.starts_with("GET /hosts/connect") {
        let mut authorization: Option<String> = None;
        let callback =
            |request: &tokio_tungstenite::tungstenite::handshake::server::Request,
             response: tokio_tungstenite::tungstenite::handshake::server::Response| {
                assert!(
                    !request.headers().contains_key("origin"),
                    "the native daemon does not send a browser Origin"
                );
                assert!(!request.headers().contains_key("cookie"));
                authorization = request
                    .headers()
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .map(|v| v.to_string());
                Ok(response)
            };
        match tokio_tungstenite::accept_hdr_async(stream, callback).await {
            Ok(socket) => {
                assert_eq!(
                    authorization.as_deref(),
                    Some(format!("Bearer {DEVICE_TOKEN}").as_str()),
                    "the daemon must send its device token as a bearer header"
                );
                let _ = connections.send(socket);
            }
            Err(error) => panic!("websocket handshake failed: {error}"),
        }
    } else if head.starts_with("GET / ") || head.starts_with("GET / HTTP") {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n")
            .await;
    }
}

async fn handle_enroll(mut stream: TcpStream, enrolls: Arc<Mutex<Vec<EnrollInput>>>) {
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 4096];
    let (header_end, content_length) = loop {
        let n = stream.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            return;
        }
        buffer.extend_from_slice(&chunk[..n]);
        let text = String::from_utf8_lossy(&buffer).into_owned();
        if let Some(at) = text.find("\r\n\r\n") {
            let length: usize = text[..at]
                .lines()
                .find_map(|line| {
                    line.to_lowercase()
                        .strip_prefix("content-length:")
                        .map(|v| v.trim().to_string())
                })
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            break (at + 4, length);
        }
    };
    while buffer.len() < header_end + content_length {
        let n = stream.read(&mut chunk).await.unwrap_or(0);
        if n == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..n]);
    }
    let body = &buffer[header_end..header_end + content_length];
    let input: EnrollInput =
        serde_json::from_slice(body).expect("enroll body must fit the contract types");
    assert_eq!(input.code, "K7QF-2M9X");
    enrolls.lock().await.push(input);
    let json = serde_json::json!({
        "hostId": HOST_ID,
        "token": DEVICE_TOKEN,
        "owner": { "name": "Pawel" },
        "account": { "name": "Larkspur" }
    })
    .to_string();
    let response = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{json}",
        json.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
}

fn temp_dir(tag: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "veltic-host-test-{tag}-{}-{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("temp dir");
    dir
}

fn agentd_bundle() -> (String, BTreeMap<String, String>) {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../packages/sandbox/agentd");
    // Every module agentd ships, as the control plane's bundle carries them.
    let mut files = BTreeMap::new();
    for entry in std::fs::read_dir(&dir).expect("agentd dir") {
        let name = entry
            .expect("agentd entry")
            .file_name()
            .to_string_lossy()
            .into_owned();
        if !name.ends_with(".mjs") {
            continue;
        }
        let text = std::fs::read_to_string(dir.join(&name))
            .unwrap_or_else(|e| panic!("reading {name}: {e}"));
        files.insert(name, text);
    }
    ("testbundle1".to_string(), files)
}

async fn next_host_message(socket: &mut ServerSocket) -> HostMessage {
    loop {
        let item = tokio::time::timeout(Duration::from_secs(30), socket.next())
            .await
            .expect("timed out waiting for a host message")
            .expect("socket closed")
            .expect("socket error");
        match item {
            Message::Text(text) => {
                return serde_json::from_str(text.as_str()).expect("host sent a contract message");
            }
            Message::Binary(_) => continue,
            Message::Ping(_) | Message::Pong(_) => continue,
            other => panic!("unexpected frame while waiting for a message: {other:?}"),
        }
    }
}

async fn wait_response(
    socket: &mut ServerSocket,
    id: &str,
) -> (
    bool,
    Option<serde_json::Value>,
    Option<veltic_host_protocol::HostError>,
) {
    loop {
        if let HostMessage::Response {
            id: got,
            ok,
            result,
            error,
        } = next_host_message(socket).await
        {
            if got == id {
                return (ok, result, error);
            }
        }
    }
}

async fn send(socket: &mut ServerSocket, message: &ServerMessage) {
    let text = serde_json::to_string(message).expect("serialize");
    socket
        .send(Message::Text(text.into()))
        .await
        .expect("send to host");
}

fn request(id: &str, expires_in: i64, request: serde_json::Value) -> ServerMessage {
    let at = std::time::SystemTime::now()
        + if expires_in >= 0 {
            Duration::from_secs(expires_in as u64)
        } else {
            Duration::ZERO
        }
        - if expires_in < 0 {
            Duration::from_secs((-expires_in) as u64)
        } else {
            Duration::ZERO
        };
    let expires_at = veltic_hostd::timefmt::format_rfc3339(at);
    serde_json::from_value(serde_json::json!({
        "type": "request", "id": id, "expiresAt": expires_at, "request": request
    }))
    .expect("request shape")
}

fn start_request(id: &str, expires_in: i64) -> ServerMessage {
    let (version, files) = agentd_bundle();
    request(
        id,
        expires_in,
        serde_json::json!({
            "method": "workspace.start",
            "params": { "workspaceId": WORKSPACE_ID, "token": AGENTD_TOKEN, "agentd": { "version": version, "files": files } }
        }),
    )
}

/* Some sandboxes (this repo's shell included) seccomp-deny AF_UNIX sockets
outright, which would kill both hostd's control socket and agentd's
local socket before the test says anything about the protocol. When a
probe bind fails, pair through the library (the control API itself is
covered by a duplex-stream unit test in control.rs) and give node a
preload that turns agentd's local-socket listen into a no-op. The TCP
server under test stays entirely real. On a normal machine neither
workaround triggers. */
fn avoid_unix_sockets_if_banned(dir: &Path) -> bool {
    #[cfg(unix)]
    {
        let probe = dir.join("probe.sock");
        match std::os::unix::net::UnixListener::bind(&probe) {
            Ok(_) => {
                let _ = std::fs::remove_file(&probe);
                return false;
            }
            Err(_) => {
                let shim = dir.join("no-unix-sockets.mjs");
                let _ = std::fs::write(
                    &shim,
                    "import net from 'node:net';\n\
                     const listen = net.Server.prototype.listen;\n\
                     net.Server.prototype.listen = function (...args) {\n\
                       if (typeof args[0] === 'string') {\n\
                         const cb = args.find((a) => typeof a === 'function');\n\
                         queueMicrotask(() => cb && cb());\n\
                         return this;\n\
                       }\n\
                       return listen.apply(this, args);\n\
                     };\n",
                );
                std::env::set_var(
                    "NODE_OPTIONS",
                    format!("--import file://{}", shim.display()),
                );
                return true;
            }
        }
    }
    #[allow(unreachable_code)]
    false
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn enroll_start_stream_stop_destroy_and_revoke() {
    let mut mock = start_mock().await;
    let data_dir = temp_dir("e2e");
    avoid_unix_sockets_if_banned(&data_dir);
    let options = HostdOptions {
        data_dir: Some(data_dir.clone()),
        workspaces_dir: None,
    };
    let paths = Paths::resolve(&options).expect("paths");
    paths.ensure().expect("dirs");
    veltic_hostd::log::init(paths.logs_dir.join("hostd.log"));
    let daemon = Arc::new(Daemon::new(paths.clone()).await.expect("daemon"));
    daemon.spawn_background();
    let connection_task = {
        let daemon = daemon.clone();
        tokio::spawn(async move { veltic_hostd::connection::run(daemon).await })
    };
    let control_task = {
        let daemon = daemon.clone();
        tokio::spawn(async move {
            let _ = veltic_hostd::control::serve(daemon).await;
        })
    };

    // Pair through the same enroll path the control socket's pair uses.
    let paired = {
        let mut config = daemon.config.read().await.clone();
        let paired = veltic_hostd::enroll::pair(
            &paths,
            &mut config,
            &mock.server_url,
            "K7QF-2M9X",
            Some("Test Mac".to_string()),
        )
        .await
        .expect("pairing");
        *daemon.config.write().await = config;
        daemon.wake.notify_waiters();
        paired
    };
    assert_eq!(paired.host_id, HOST_ID);
    assert_eq!(mock.enrolls.lock().await.len(), 1);

    let mut socket = tokio::time::timeout(Duration::from_secs(15), mock.connections.recv())
        .await
        .expect("the daemon connects after pairing")
        .expect("a connection");

    // hello carries real capabilities.
    let hello = next_host_message(&mut socket).await;
    let HostMessage::Hello {
        host_id,
        name,
        paused,
        capabilities,
        workspaces,
        ..
    } = hello
    else {
        panic!("expected hello, got {hello:?}");
    };
    assert_eq!(host_id, HOST_ID);
    assert_eq!(name, "Test Mac");
    assert!(!paused);
    assert!(
        capabilities.node.is_some(),
        "this machine has Node for the test"
    );
    assert_eq!(
        capabilities.isolation,
        veltic_host_protocol::Isolation::None
    );
    assert!(workspaces.is_empty());

    send(
        &mut socket,
        &serde_json::from_value(serde_json::json!({
            "type": "welcome", "hostId": HOST_ID,
            "owner": { "name": "Pawel" }, "account": { "name": "Larkspur" },
            "serverTime": veltic_hostd::timefmt::now_rfc3339(), "minVersion": "0.1.0"
        }))
        .expect("welcome shape"),
    )
    .await;

    // An expired request is answered, not run.
    send(&mut socket, &start_request("expired-1", -60)).await;
    let (ok, _, error) = wait_response(&mut socket, "expired-1").await;
    assert!(!ok);
    assert_eq!(error.expect("error").code, HostErrorCode::Expired);

    // Start the workspace with a real agentd bundle.
    send(&mut socket, &start_request("start-1", 120)).await;
    let (ok, result, error) = wait_response(&mut socket, "start-1").await;
    assert!(ok, "workspace.start failed: {error:?}");
    let started: veltic_host_protocol::HostWorkspace =
        serde_json::from_value(result.expect("workspace result")).expect("workspace shape");
    assert_eq!(started.state, WorkspaceState::Running);
    let workspace_dir = Path::new(&started.path).to_path_buf();
    assert!(workspace_dir.is_dir());

    // A stream to an unknown workspace is refused.
    send(
        &mut socket,
        &ServerMessage::Open {
            stream: 41,
            workspace_id: "11111111-2222-4333-8444-555555555555".to_string(),
        },
    )
    .await;
    loop {
        match next_host_message(&mut socket).await {
            HostMessage::Refused { stream, reason } => {
                assert_eq!(stream, 41);
                assert!(reason.contains("No running workspace"), "reason: {reason}");
                break;
            }
            _ => continue,
        }
    }

    // Open a stream to the real agentd and speak HTTP through it.
    send(
        &mut socket,
        &ServerMessage::Open {
            stream: 7,
            workspace_id: WORKSPACE_ID.to_string(),
        },
    )
    .await;
    loop {
        match next_host_message(&mut socket).await {
            HostMessage::Opened { stream } => {
                assert_eq!(stream, 7);
                break;
            }
            _ => continue,
        }
    }
    let http = format!(
        "GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {AGENTD_TOKEN}\r\nConnection: close\r\n\r\n"
    );
    socket
        .send(Message::Binary(encode_frame(7, http.as_bytes()).into()))
        .await
        .expect("send through stream");
    let mut received = Vec::new();
    let mut host_credited_our_bytes = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    while tokio::time::Instant::now() < deadline {
        let item = tokio::time::timeout(Duration::from_secs(5), socket.next())
            .await
            .expect("timeout")
            .expect("socket")
            .expect("frame");
        match item {
            Message::Binary(bytes) => {
                let (stream, payload) = decode_frame(&bytes).expect("binary frame");
                assert_eq!(stream, 7);
                // The mock, like the real control plane, returns credit.
                send(
                    &mut socket,
                    &ServerMessage::Credit {
                        stream: 7,
                        bytes: payload.len() as u64,
                    },
                )
                .await;
                received.extend_from_slice(payload);
                let text = String::from_utf8_lossy(&received);
                if text.contains("\"ok\":true") {
                    break;
                }
            }
            Message::Text(text) => {
                if let Ok(HostMessage::Credit { stream, bytes }) =
                    serde_json::from_str::<HostMessage>(text.as_str())
                {
                    if stream == 7 && bytes == http.len() as u64 {
                        host_credited_our_bytes = true;
                    }
                }
            }
            _ => {}
        }
    }
    let received_text = String::from_utf8_lossy(&received).into_owned();
    assert!(
        received_text.starts_with("HTTP/1.1 200"),
        "agentd answered 200 through the stream: {received_text:.120}"
    );
    assert!(
        received_text.contains("\"ok\":true"),
        "health body: {received_text:.200}"
    );
    assert!(
        host_credited_our_bytes,
        "hostd returned credit for the request bytes"
    );

    // Pause: stops the workspace and refuses new starts.
    send(
        &mut socket,
        &request(
            "pause-1",
            60,
            serde_json::json!({ "method": "host.pause", "params": {} }),
        ),
    )
    .await;
    let (ok, result, _) = wait_response(&mut socket, "pause-1").await;
    assert!(ok);
    assert_eq!(result.expect("paused result")["paused"], true);
    send(&mut socket, &start_request("start-while-paused", 60)).await;
    let (ok, _, error) = wait_response(&mut socket, "start-while-paused").await;
    assert!(!ok);
    assert_eq!(error.expect("paused error").code, HostErrorCode::Paused);

    send(
        &mut socket,
        &request(
            "resume-1",
            60,
            serde_json::json!({ "method": "host.resume", "params": {} }),
        ),
    )
    .await;
    let (ok, result, _) = wait_response(&mut socket, "resume-1").await;
    assert!(ok);
    assert_eq!(result.expect("resumed result")["paused"], false);

    // Start again, then revoke: 4401 stops the agentd but keeps the folder.
    send(&mut socket, &start_request("start-2", 120)).await;
    let (ok, _, error) = wait_response(&mut socket, "start-2").await;
    assert!(ok, "restart after resume failed: {error:?}");

    socket
        .send(Message::Close(Some(CloseFrame {
            code: CloseCode::from(4401u16),
            reason: "revoked".into(),
        })))
        .await
        .expect("send revocation close");
    let mut stopped_after_revoke = false;
    for _ in 0..100 {
        let status = daemon.workspaces.status(WORKSPACE_ID).await;
        let connection = *daemon.connection.read().await;
        if status.map(|s| s.state) == Some(WorkspaceState::Stopped)
            && connection == veltic_hostd::connection::ConnectionState::Removed
        {
            stopped_after_revoke = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    assert!(stopped_after_revoke, "revocation stopped the workspace");
    assert!(
        workspace_dir.is_dir(),
        "revocation keeps the workspace folder"
    );
    assert!(
        tokio::time::timeout(Duration::from_millis(1500), mock.connections.recv())
            .await
            .is_err(),
        "a removed host must not keep reconnecting"
    );

    // Destroy through the daemon internals (the socket is closed now).
    daemon
        .workspaces
        .destroy(WORKSPACE_ID)
        .await
        .expect("destroy");
    assert!(!workspace_dir.exists(), "destroy removed the folder");
    assert!(daemon.workspaces.status(WORKSPACE_ID).await.is_none());

    connection_task.abort();
    control_task.abort();
    daemon.workspaces.stop_all().await;
}
