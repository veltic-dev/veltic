//! Streams: one TCP connection to a workspace's agentd per stream, its
//! bytes carried as binary WebSocket frames. Flow control is the contract's
//! credit scheme: each direction starts with 1 MiB, a sender stops at zero,
//! and the receiver returns `credit` after writing bytes out. The credit
//! arithmetic lives in the protocol crate (`Credit`), this module is the
//! plumbing: bounded queues between the socket tasks and the one WebSocket
//! writer, so a slow stream only ever parks itself.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, Mutex, Notify};
use veltic_host_protocol::{encode_frame, Credit, HostMessage, HOST_FRAME_MAX};

use crate::connection::OutFrame;

/// Frames queued toward one agentd before its writer task is the bottleneck
/// (16 frames of 64 KiB is the whole 1 MiB credit window).
const STREAM_QUEUE: usize = 16;
/// A peer that grants far beyond the window is broken or hostile; close.
const MAX_CREDIT: u64 = 64 * 1024 * 1024;

/// The agentd-to-control-plane direction's credit, waited on by the reader
/// task and granted by the connection's credit messages.
#[derive(Debug)]
pub struct CreditGate {
    credit: Mutex<Credit>,
    notify: Notify,
    closed: Notify,
}

impl CreditGate {
    fn new() -> CreditGate {
        CreditGate {
            credit: Mutex::new(Credit::new()),
            notify: Notify::new(),
            closed: Notify::new(),
        }
    }

    pub fn grant(&self, bytes: u64) {
        // Granting is called from the synchronous message dispatch; the lock
        // is only ever held for arithmetic, so try_lock churn is fine.
        if let Ok(mut credit) = self.credit.try_lock() {
            credit.grant(bytes);
        }
        self.notify.notify_waiters();
    }

    async fn wait_sendable(&self, want: usize) -> usize {
        loop {
            // Register interest before checking, so a grant that lands
            // between the check and the wait is not missed.
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let sendable = {
                let credit = self.credit.lock().await;
                credit.sendable(want)
            };
            if sendable > 0 {
                return sendable;
            }
            notified.await;
        }
    }

    async fn record_sent(&self, sent: u64) {
        self.credit.lock().await.record_sent(sent);
    }

    async fn available(&self) -> u64 {
        self.credit.lock().await.available()
    }

    fn close(&self) {
        self.closed.notify_waiters();
        self.notify.notify_waiters();
    }
}

struct StreamHandle {
    to_agentd: mpsc::Sender<Vec<u8>>,
    gate: Arc<CreditGate>,
}

#[derive(Default)]
pub struct Streams {
    handles: Mutex<HashMap<u32, StreamHandle>>,
}

impl Streams {
    pub fn new() -> Streams {
        Streams::default()
    }

    /// Opens a stream to 127.0.0.1:`port` (and nowhere else, ever: the caller
    /// got the port from the workspace manager, never from the wire).
    pub async fn open(
        self: &Arc<Self>,
        stream: u32,
        port: u16,
        outbox: mpsc::Sender<OutFrame>,
    ) -> std::result::Result<(), String> {
        {
            let handles = self.handles.lock().await;
            if handles.contains_key(&stream) {
                return Err(format!("stream {stream} is already open"));
            }
        }
        let tcp = match tokio::time::timeout(
            Duration::from_secs(5),
            TcpStream::connect(("127.0.0.1", port)),
        )
        .await
        {
            Ok(Ok(tcp)) => tcp,
            Ok(Err(e)) => return Err(format!("connecting to agentd on 127.0.0.1:{port}: {e}")),
            Err(_) => {
                return Err(format!(
                    "connecting to agentd on 127.0.0.1:{port}: timed out"
                ))
            }
        };
        let _ = tcp.set_nodelay(true);
        let (mut reader, mut writer) = tcp.into_split();
        let gate = Arc::new(CreditGate::new());
        let (to_agentd, mut from_ws) = mpsc::channel::<Vec<u8>>(STREAM_QUEUE);
        self.handles.lock().await.insert(
            stream,
            StreamHandle {
                to_agentd,
                gate: gate.clone(),
            },
        );

        // agentd -> control plane: read at most what credit allows.
        {
            let streams = self.clone();
            let gate = gate.clone();
            let outbox = outbox.clone();
            tokio::spawn(async move {
                let mut buffer = vec![0u8; HOST_FRAME_MAX];
                loop {
                    let allowed = tokio::select! {
                        allowed = gate.wait_sendable(HOST_FRAME_MAX) => allowed,
                        _ = gate.closed.notified() => break,
                    };
                    if allowed == 0 {
                        continue;
                    }
                    let read = tokio::select! {
                        read = reader.read(&mut buffer[..allowed]) => read,
                        _ = gate.closed.notified() => break,
                    };
                    match read {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            gate.record_sent(n as u64).await;
                            let frame = encode_frame(stream, &buffer[..n]);
                            if outbox.send(OutFrame::Binary(frame)).await.is_err() {
                                break;
                            }
                        }
                    }
                }
                let _ = outbox
                    .send(OutFrame::Text(
                        serde_json::to_string(&HostMessage::Close { stream }).unwrap_or_default(),
                    ))
                    .await;
                streams.remove(stream).await;
            });
        }

        // control plane -> agentd: write what arrives, then return credit.
        {
            let streams = self.clone();
            let outbox = outbox.clone();
            tokio::spawn(async move {
                while let Some(bytes) = from_ws.recv().await {
                    if writer.write_all(&bytes).await.is_err() {
                        break;
                    }
                    let credit = HostMessage::Credit {
                        stream,
                        bytes: bytes.len() as u64,
                    };
                    let text = serde_json::to_string(&credit).unwrap_or_default();
                    if outbox.send(OutFrame::Text(text)).await.is_err() {
                        break;
                    }
                }
                let _ = writer.shutdown().await;
                streams.remove(stream).await;
            });
        }

        let opened = serde_json::to_string(&HostMessage::Opened { stream }).unwrap_or_default();
        outbox
            .send(OutFrame::Text(opened))
            .await
            .map_err(|_| "the WebSocket writer is gone".to_string())?;
        Ok(())
    }

    async fn remove(&self, stream: u32) {
        if let Some(handle) = self.handles.lock().await.remove(&stream) {
            handle.gate.close();
        }
    }

    /// Bytes from the control plane for an open stream. A full queue means
    /// the peer is ignoring credit: the stream is closed rather than letting
    /// it grow without bound.
    pub async fn deliver(&self, stream: u32, payload: Vec<u8>) {
        let sender = {
            let handles = self.handles.lock().await;
            handles.get(&stream).map(|h| h.to_agentd.clone())
        };
        if let Some(sender) = sender {
            if sender.try_send(payload).is_err() {
                crate::log::line(&format!(
                    "stream {stream}: control plane overran its credit, closing"
                ));
                self.close(stream).await;
            }
        }
    }

    pub async fn grant_credit(&self, stream: u32, bytes: u64) {
        let gate = {
            let handles = self.handles.lock().await;
            handles.get(&stream).map(|h| h.gate.clone())
        };
        if let Some(gate) = gate {
            gate.grant(bytes);
            if gate.available().await > MAX_CREDIT {
                crate::log::line(&format!("stream {stream}: credit beyond reason, closing"));
                self.close(stream).await;
            }
        }
    }

    pub async fn close(&self, stream: u32) {
        self.remove(stream).await;
    }

    pub async fn close_all(&self) {
        let ids: Vec<u32> = self.handles.lock().await.keys().copied().collect();
        for id in ids {
            self.remove(id).await;
        }
    }

    pub async fn count(&self) -> usize {
        self.handles.lock().await.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn gate_parks_at_zero_and_wakes_on_grant() {
        let gate = CreditGate::new();
        gate.record_sent(veltic_host_protocol::HOST_STREAM_CREDIT)
            .await;
        let waiting =
            tokio::time::timeout(Duration::from_millis(50), gate.wait_sendable(4096)).await;
        assert!(waiting.is_err(), "no credit means no send");
        gate.grant(128);
        let allowed = tokio::time::timeout(Duration::from_secs(1), gate.wait_sendable(4096))
            .await
            .expect("grant wakes the reader");
        assert_eq!(allowed, 128);
    }

    #[tokio::test]
    async fn a_slow_stream_never_blocks_a_fast_one() {
        // Two streams against two echo servers. The slow one's credit is
        // never granted back beyond its window; the fast one still completes.
        use tokio::net::TcpListener;
        async fn echo_server() -> u16 {
            let listener = TcpListener::bind(("127.0.0.1", 0)).await.expect("bind");
            let port = listener.local_addr().expect("addr").port();
            tokio::spawn(async move {
                while let Ok((mut socket, _)) = listener.accept().await {
                    tokio::spawn(async move {
                        let (mut r, mut w) = socket.split();
                        let _ = tokio::io::copy(&mut r, &mut w).await;
                    });
                }
            });
            port
        }
        let streams = Arc::new(Streams::new());
        let (outbox, mut incoming) = mpsc::channel(1024);
        let slow_port = echo_server().await;
        let fast_port = echo_server().await;
        streams
            .open(1, slow_port, outbox.clone())
            .await
            .expect("open slow");
        streams
            .open(2, fast_port, outbox.clone())
            .await
            .expect("open fast");
        // Push 2,060,000 bytes through stream 1 in 64 KiB chunks, more than
        // the 1 MiB credit window on return.
        let payload = vec![7u8; 65_536];
        for _ in 0..32 {
            streams.deliver(1, payload.clone()).await;
        }
        // Stream 2 still answers promptly.
        streams.deliver(2, b"ping".to_vec()).await;
        let mut fast_echo = false;
        let mut slow_returned = 0usize;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_millis(200), incoming.recv()).await {
                Ok(Some(OutFrame::Binary(frame))) => {
                    let (stream, body) = veltic_host_protocol::decode_frame(&frame).expect("frame");
                    if stream == 2 && body == b"ping" {
                        fast_echo = true;
                        break;
                    }
                    if stream == 1 {
                        slow_returned += body.len();
                    }
                }
                Ok(Some(_)) => {}
                _ => break,
            }
        }
        assert!(
            fast_echo,
            "the fast stream answered while the slow one was parked"
        );
        assert!(
            slow_returned <= veltic_host_protocol::HOST_STREAM_CREDIT as usize,
            "the slow stream never sent past its credit (sent {slow_returned})"
        );
        streams.close_all().await;
    }
}
