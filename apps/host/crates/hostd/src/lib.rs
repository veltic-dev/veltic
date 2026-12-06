//! veltic-hostd: the daemon that makes the owner's own device a Veltic host.
//! It runs as the user (never root), opens no inbound port, and keeps one
//! outbound WebSocket to the control plane. Each workspace placed on this
//! device gets a folder and its own agentd process on a loopback port, and
//! the control plane reaches that agentd only through streams on the
//! WebSocket. The tray app and the `veltic-host` CLI talk to the daemon over
//! a same-user local socket (see `control`).
//!
//! The protocol is `packages/shared/src/domain/hosts.ts`, mirrored by the
//! `veltic-host-protocol` crate.

pub mod capabilities;
pub mod config;
pub mod connection;
pub mod control;
pub mod doctor;
pub mod enroll;
pub mod log;
pub mod paths;
pub mod readings;
pub mod service;
pub mod streams;
pub mod timefmt;
pub mod tls;
pub mod tools;
pub mod workspaces;

use std::fmt;
use std::path::PathBuf;
use std::sync::Arc;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Installs rustls's ring crypto provider (idempotent). Every TLS user in
/// this crate calls this first: nothing here links a default provider, so a
/// from-source build never needs CMake for aws-lc.
pub fn ensure_tls_provider() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[derive(Debug)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Error {
        Error(e.to_string())
    }
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Error {
        Error(e.to_string())
    }
}

impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Error {
        Error(e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

pub fn err<T>(message: impl Into<String>) -> Result<T> {
    Err(Error(message.into()))
}

/// Where the daemon keeps its state. The binary fills these from
/// `VELTIC_HOST_DATA_DIR` and `VELTIC_HOST_WORKSPACES_DIR` when set, which is
/// how tests and local development run a throwaway daemon beside a real one.
#[derive(Clone, Debug, Default)]
pub struct HostdOptions {
    pub data_dir: Option<PathBuf>,
    pub workspaces_dir: Option<PathBuf>,
}

impl HostdOptions {
    pub fn from_env() -> HostdOptions {
        HostdOptions {
            data_dir: std::env::var_os("VELTIC_HOST_DATA_DIR").map(PathBuf::from),
            workspaces_dir: std::env::var_os("VELTIC_HOST_WORKSPACES_DIR").map(PathBuf::from),
        }
    }
}

/// Runs the daemon until SIGINT or SIGTERM: the control socket, the
/// connection loop, and the periodic readings and capability refreshes.
pub async fn run_daemon(options: HostdOptions) -> Result<()> {
    ensure_tls_provider();
    let paths = paths::Paths::resolve(&options)?;
    paths.ensure()?;
    log::init(paths.logs_dir.join("hostd.log"));
    log::line(&format!(
        "veltic-hostd {VERSION} starting, data in {}",
        paths.data_dir.display()
    ));
    let daemon = Arc::new(connection::Daemon::new(paths).await?);
    daemon.spawn_background();
    let connection_task = {
        let daemon = daemon.clone();
        tokio::spawn(async move { connection::run(daemon).await })
    };
    let control_task = {
        let daemon = daemon.clone();
        tokio::spawn(async move {
            if let Err(e) = control::serve(daemon).await {
                log::line(&format!("control socket stopped: {e}"));
            }
        })
    };
    wait_for_shutdown().await;
    log::line("shutting down, stopping workspaces");
    daemon.workspaces.stop_all().await;
    connection_task.abort();
    control_task.abort();
    Ok(())
}

async fn wait_for_shutdown() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut term = match signal(SignalKind::terminate()) {
            Ok(s) => s,
            Err(_) => {
                let _ = tokio::signal::ctrl_c().await;
                return;
            }
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
