//! One agentd per workspace, as a normal process in the workspace's folder.
//! hostd writes the agentd bundle the control plane sent, spawns `node
//! agentd.mjs` in its own process group with the contract's environment
//! (credentials scrubbed), waits for its health endpoint, and later stops
//! the whole group. A crash is reported to the connection loop, which tells
//! the control plane.

use crate::paths::{checked_workspace_dir, Paths};
use crate::Error;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{mpsc, Mutex};
use veltic_host_protocol::{
    HostErrorCode, HostWorkspace, WorkspaceLabel, WorkspaceStartParams, WorkspaceState,
};

#[derive(Clone, Debug)]
pub struct RequestError {
    pub code: HostErrorCode,
    pub message: String,
}

impl RequestError {
    pub fn failed(message: impl Into<String>) -> RequestError {
        RequestError {
            code: HostErrorCode::Failed,
            message: message.into(),
        }
    }
    pub fn missing(message: impl Into<String>) -> RequestError {
        RequestError {
            code: HostErrorCode::Missing,
            message: message.into(),
        }
    }
}

impl From<Error> for RequestError {
    fn from(e: Error) -> RequestError {
        RequestError::failed(e.0)
    }
}

impl From<std::io::Error> for RequestError {
    fn from(e: std::io::Error) -> RequestError {
        RequestError::failed(e.to_string())
    }
}

pub type RequestResult<T> = std::result::Result<T, RequestError>;

#[derive(Clone)]
struct Running {
    pid: u32,
    port: u16,
}

#[derive(Clone)]
struct Record {
    label: Option<WorkspaceLabel>,
    state: WorkspaceState,
    version: Option<String>,
    started_at: Option<String>,
    error: Option<String>,
    running: Option<Running>,
    stopping: bool,
}

impl Record {
    fn stopped(version: Option<String>, label: Option<WorkspaceLabel>) -> Record {
        Record {
            label,
            state: WorkspaceState::Stopped,
            version,
            started_at: None,
            error: None,
            running: None,
            stopping: false,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedWorkspace {
    workspace_id: String,
    agentd_version: Option<String>,
    #[serde(default)]
    label: Option<WorkspaceLabel>,
}

#[derive(Clone)]
pub struct WorkspaceManager {
    paths: Paths,
    records: Arc<Mutex<HashMap<String, Record>>>,
    events: mpsc::UnboundedSender<HostWorkspace>,
}

impl WorkspaceManager {
    pub fn new(paths: Paths, events: mpsc::UnboundedSender<HostWorkspace>) -> WorkspaceManager {
        let mut records: HashMap<String, Record> = HashMap::new();
        if let Ok(text) = std::fs::read_to_string(paths.workspaces_file()) {
            if let Ok(saved) = serde_json::from_str::<Vec<PersistedWorkspace>>(&text) {
                for entry in saved {
                    if paths.workspace_dir(&entry.workspace_id).is_dir() {
                        records.insert(
                            entry.workspace_id,
                            Record::stopped(entry.agentd_version, entry.label),
                        );
                    }
                }
            }
        }
        if let Ok(entries) = std::fs::read_dir(&paths.workspaces_dir) {
            for entry in entries.filter_map(|e| e.ok()) {
                let name = entry.file_name().to_string_lossy().into_owned();
                if entry.path().is_dir() && crate::paths::valid_workspace_id(&name) {
                    records
                        .entry(name)
                        .or_insert_with(|| Record::stopped(None, None));
                }
            }
        }
        WorkspaceManager {
            paths,
            records: Arc::new(Mutex::new(records)),
            events,
        }
    }

    fn snapshot(&self, id: &str, record: &Record) -> HostWorkspace {
        HostWorkspace {
            workspace_id: id.to_string(),
            label: record.label.clone(),
            state: record.state,
            path: self.paths.workspace_dir(id).display().to_string(),
            agentd_version: record.version.clone(),
            started_at: record.started_at.clone(),
            error: record.error.clone(),
        }
    }

    pub async fn list(&self) -> Vec<HostWorkspace> {
        let records = self.records.lock().await;
        let mut list: Vec<HostWorkspace> =
            records.iter().map(|(id, r)| self.snapshot(id, r)).collect();
        list.sort_by(|a, b| a.workspace_id.cmp(&b.workspace_id));
        list
    }

    pub async fn status(&self, workspace_id: &str) -> Option<HostWorkspace> {
        let records = self.records.lock().await;
        match records.get(workspace_id) {
            Some(record) => Some(self.snapshot(workspace_id, record)),
            None => {
                if crate::paths::valid_workspace_id(workspace_id)
                    && self.paths.workspace_dir(workspace_id).is_dir()
                {
                    Some(self.snapshot(workspace_id, &Record::stopped(None, None)))
                } else {
                    None
                }
            }
        }
    }

    pub async fn port_for(&self, workspace_id: &str) -> Option<u16> {
        let records = self.records.lock().await;
        records
            .get(workspace_id)
            .and_then(|r| r.running.as_ref().map(|run| run.port))
    }

    pub async fn running_pids(&self) -> Vec<u32> {
        let records = self.records.lock().await;
        records
            .values()
            .filter_map(|r| r.running.as_ref().map(|run| run.pid))
            .collect()
    }

    async fn persist(&self) {
        let saved: Vec<PersistedWorkspace> = {
            let records = self.records.lock().await;
            records
                .iter()
                .map(|(id, r)| PersistedWorkspace {
                    workspace_id: id.clone(),
                    agentd_version: r.version.clone(),
                    label: r.label.clone(),
                })
                .collect()
        };
        if let Ok(text) = serde_json::to_string_pretty(&saved) {
            let _ = std::fs::write(self.paths.workspaces_file(), text);
        }
    }

    async fn set_and_snapshot(&self, workspace_id: &str, record: Record) -> HostWorkspace {
        let snapshot = self.snapshot(workspace_id, &record);
        self.records
            .lock()
            .await
            .insert(workspace_id.to_string(), record);
        self.persist().await;
        snapshot
    }

    /* ---------- start ---------- */

    pub async fn start(&self, params: &WorkspaceStartParams) -> RequestResult<HostWorkspace> {
        let workspace_id = params.workspace_id.clone();
        let dir = checked_workspace_dir(&self.paths, &workspace_id)
            .map_err(|e| RequestError::failed(e.0))?;
        // Idempotent (re)start: a running agentd is replaced, so the bundle
        // and token from this request are the ones in force.
        if self.port_for(&workspace_id).await.is_some() {
            let _ = self.stop(&workspace_id).await;
        }
        write_agentd_bundle(&self.paths, &params.agentd.version, &params.agentd.files)?;
        std::fs::create_dir_all(&dir)?;
        let temp_dir = workspace_temp_dir(&dir)?;

        let node = crate::capabilities::find_node().await;
        let node = match node.usable {
            Some(info) => info,
            None => {
                let message = match node.too_old {
                    Some(old) => format!("Node {} at {} is too old: agentd needs Node 22 or later", old.version, old.path),
                    None => "no Node 22 or later found on this device (looked in Homebrew, Volta, nvm, fnm and PATH)".to_string(),
                };
                let record = Record {
                    label: params.label.clone(),
                    state: WorkspaceState::Failed,
                    version: Some(params.agentd.version.clone()),
                    started_at: None,
                    error: Some(message.clone()),
                    running: None,
                    stopping: false,
                };
                self.set_and_snapshot(&workspace_id, record).await;
                return Err(RequestError::failed(message));
            }
        };

        let port = free_loopback_port()?;
        let agentd_dir = self.paths.agentd_dir.join(&params.agentd.version);
        let log_path = self.paths.workspace_log(&workspace_id);
        if let Some(parent) = log_path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let log_file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)?;
        let log_file_err = log_file.try_clone()?;

        let started_at = crate::timefmt::now_rfc3339();
        self.set_and_snapshot(
            &workspace_id,
            Record {
                label: params.label.clone(),
                state: WorkspaceState::Starting,
                version: Some(params.agentd.version.clone()),
                started_at: Some(started_at.clone()),
                error: None,
                running: None,
                stopping: false,
            },
        )
        .await;

        let mut command = tokio::process::Command::new(&node.path);
        command
            .arg(agentd_dir.join("agentd.mjs"))
            .current_dir(&dir)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::from(log_file))
            .stderr(std::process::Stdio::from(log_file_err))
            .kill_on_drop(false);
        command.env_clear();
        for (key, value) in scrubbed_env() {
            command.env(key, value);
        }
        command.env("VELTIC_ROOT", &dir);
        command.env("VELTIC_AGENTD_HOST", "127.0.0.1");
        command.env("VELTIC_AGENTD_PORT", port.to_string());
        command.env("VELTIC_AGENTD_TOKEN", &params.token);
        command.env(
            "VELTIC_AGENTD_SOCKET",
            self.paths.agentd_socket(&workspace_id),
        );
        command.env("VELTIC_AGENTD_DIR", &agentd_dir);
        command.env("VELTIC_HOST", "1");
        command.env("VELTIC_TOOLS_DIR", &self.paths.tools_dir);
        for key in ["TMPDIR", "TMP", "TEMP"] {
            command.env(key, &temp_dir);
        }
        command.env("PATH", agentd_path_env(&self.paths, Path::new(&node.path)));
        #[cfg(unix)]
        unsafe {
            command.pre_exec(|| {
                // Own session, so the daemon's exit (or its terminal
                // closing) never takes the workspace's processes with it,
                // and one group signal stops the whole tree.
                if libc::setsid() == -1 {
                    return Err(std::io::Error::last_os_error());
                }
                Ok(())
            });
        }

        let mut child = command
            .spawn()
            .map_err(|e| RequestError::failed(format!("starting agentd: {e}")))?;
        let pid = child
            .id()
            .ok_or_else(|| RequestError::failed("agentd exited before it had a pid"))?;

        {
            let mut records = self.records.lock().await;
            if let Some(record) = records.get_mut(&workspace_id) {
                record.running = Some(Running { pid, port });
            }
        }
        let manager = self.clone();
        let waiter_id = workspace_id.clone();
        tokio::spawn(async move {
            let status = child.wait().await;
            manager.on_agentd_exit(&waiter_id, pid, status).await;
        });

        crate::log::line(&format!(
            "workspace {workspace_id}: agentd pid {pid} on 127.0.0.1:{port}, waiting for health"
        ));
        match wait_for_health(
            port,
            &params.token,
            &self.paths.workspace_log(&workspace_id),
        )
        .await
        {
            Ok(()) => {
                let mut records = self.records.lock().await;
                match records.get_mut(&workspace_id) {
                    Some(record) if record.running.is_some() => {
                        record.state = WorkspaceState::Running;
                        let snapshot = self.snapshot(&workspace_id, record);
                        drop(records);
                        self.persist().await;
                        Ok(snapshot)
                    }
                    _ => Err(RequestError::failed("agentd stopped while starting")),
                }
            }
            Err(message) => {
                self.kill_running(&workspace_id, true).await;
                let record = Record {
                    label: params.label.clone(),
                    state: WorkspaceState::Failed,
                    version: Some(params.agentd.version.clone()),
                    started_at: Some(started_at),
                    error: Some(message.clone()),
                    running: None,
                    stopping: false,
                };
                self.set_and_snapshot(&workspace_id, record).await;
                Err(RequestError::failed(message))
            }
        }
    }

    async fn on_agentd_exit(
        &self,
        workspace_id: &str,
        pid: u32,
        status: std::io::Result<std::process::ExitStatus>,
    ) {
        let snapshot = {
            let mut records = self.records.lock().await;
            let Some(record) = records.get_mut(workspace_id) else {
                return;
            };
            if record.running.as_ref().map(|r| r.pid) != Some(pid) {
                return;
            }
            record.running = None;
            if record.stopping {
                record.state = WorkspaceState::Stopped;
                record.error = None;
            } else {
                record.state = WorkspaceState::Failed;
                record.error = Some(match &status {
                    Ok(status) => match status.code() {
                        Some(code) => format!("agentd exited with code {code}"),
                        None => "agentd was killed by a signal".to_string(),
                    },
                    Err(e) => format!("agentd exited ({e})"),
                });
            }
            record.stopping = false;
            self.snapshot(workspace_id, record)
        };
        self.persist().await;
        crate::log::line(&format!(
            "workspace {workspace_id}: agentd stopped ({})",
            snapshot.error.as_deref().unwrap_or("clean stop")
        ));
        let _ = self.events.send(snapshot);
    }

    /* ---------- stop and destroy ---------- */

    /// Signals the workspace's process group. Returns the pid signalled.
    async fn kill_running(&self, workspace_id: &str, force: bool) -> Option<u32> {
        let pid = {
            let mut records = self.records.lock().await;
            let record = records.get_mut(workspace_id)?;
            record.stopping = true;
            record.running.as_ref().map(|r| r.pid)?
        };
        signal_tree(pid, force);
        Some(pid)
    }

    pub async fn stop(&self, workspace_id: &str) -> RequestResult<HostWorkspace> {
        checked_workspace_dir(&self.paths, workspace_id).map_err(|e| RequestError::failed(e.0))?;
        let known = self.records.lock().await.contains_key(workspace_id);
        if !known && !self.paths.workspace_dir(workspace_id).is_dir() {
            return Err(RequestError::missing(format!(
                "no workspace {workspace_id} on this device"
            )));
        }
        if self.kill_running(workspace_id, false).await.is_some() {
            // Give the group a moment to exit on TERM before KILL.
            for _ in 0..50 {
                if self.port_for(workspace_id).await.is_none() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            if self.port_for(workspace_id).await.is_some() {
                self.kill_running(workspace_id, true).await;
                for _ in 0..30 {
                    if self.port_for(workspace_id).await.is_none() {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        }
        {
            let mut records = self.records.lock().await;
            let record = records
                .entry(workspace_id.to_string())
                .or_insert_with(|| Record::stopped(None, None));
            record.running = None;
            record.stopping = false;
            if record.state != WorkspaceState::Failed {
                record.state = WorkspaceState::Stopped;
                record.error = None;
            }
        }
        self.status(workspace_id).await.ok_or_else(|| {
            RequestError::missing(format!("no workspace {workspace_id} on this device"))
        })
    }

    pub async fn stop_all(&self) {
        let ids: Vec<String> = {
            let records = self.records.lock().await;
            records
                .iter()
                .filter(|(_, r)| r.running.is_some())
                .map(|(id, _)| id.clone())
                .collect()
        };
        for id in ids {
            let _ = self.stop(&id).await;
        }
    }

    pub async fn destroy(&self, workspace_id: &str) -> RequestResult<()> {
        let dir = checked_workspace_dir(&self.paths, workspace_id)
            .map_err(|e| RequestError::failed(e.0))?;
        let _ = self.stop(workspace_id).await;
        if dir.exists() {
            // Refuse anything whose resolved parent is not the workspaces
            // root, so a symlink planted in the root cannot redirect a
            // delete elsewhere on the owner's disk.
            let root = std::fs::canonicalize(&self.paths.workspaces_dir)?;
            let resolved = std::fs::canonicalize(&dir)?;
            if resolved.parent() != Some(root.as_path()) {
                return Err(RequestError::failed(format!(
                    "refusing to delete {}: it is not directly inside {}",
                    resolved.display(),
                    root.display()
                )));
            }
            std::fs::remove_dir_all(&dir)?;
        }
        self.records.lock().await.remove(workspace_id);
        self.persist().await;
        let _ = std::fs::remove_file(self.paths.agentd_socket(workspace_id));
        Ok(())
    }
}

/* ---------- helpers ---------- */

fn agentd_file_name_ok(name: &str) -> bool {
    // The contract's shape: a lowercase word plus ".mjs".
    name.len() > 4
        && name.ends_with(".mjs")
        && name[..name.len() - 4]
            .chars()
            .all(|c| c.is_ascii_lowercase())
}

fn write_agentd_bundle(
    paths: &Paths,
    version: &str,
    files: &std::collections::BTreeMap<String, String>,
) -> RequestResult<PathBuf> {
    if version.is_empty()
        || version.len() > 80
        || !version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        || version.contains("..")
    {
        return Err(RequestError::failed(format!(
            "invalid agentd version {version:?}"
        )));
    }
    if !files.contains_key("agentd.mjs") {
        return Err(RequestError::failed("the agentd bundle has no agentd.mjs"));
    }
    let dir = paths.agentd_dir.join(version);
    std::fs::create_dir_all(&dir)?;
    for (name, content) in files {
        if !agentd_file_name_ok(name) {
            return Err(RequestError::failed(format!(
                "refusing to write agentd file {name:?}"
            )));
        }
        let target = dir.join(name);
        let current = std::fs::read_to_string(&target).ok();
        if current.as_deref() != Some(content.as_str()) {
            let tmp = dir.join(format!(".{name}.tmp"));
            std::fs::write(&tmp, content)?;
            std::fs::rename(&tmp, &target)?;
        }
    }
    Ok(dir)
}

fn workspace_temp_dir(workspace: &Path) -> std::io::Result<PathBuf> {
    let temp = workspace.join(".veltic").join("tmp");
    std::fs::create_dir_all(&temp)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&temp, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(temp)
}

/// The owner's environment minus credentials, per the contract. Anything
/// that smells like a token, key or secret stays out, along with the SSH
/// agent and Veltic's own variables (the caller sets fresh ones).
pub fn scrubbed_env() -> Vec<(String, String)> {
    std::env::vars()
        .filter(|(key, _)| !is_credential_name(key))
        .collect()
}

pub fn is_credential_name(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    if matches!(
        upper.as_str(),
        "SSH_AUTH_SOCK" | "SSH_AGENT_PID" | "GPG_AGENT_INFO" | "GNUPGHOME"
    ) {
        return true;
    }
    if upper.starts_with("VELTIC_") {
        return true;
    }
    for prefix in [
        "AWS_",
        "GITHUB_",
        "GH_",
        "FLY_",
        "OPENAI_",
        "ANTHROPIC_",
        "GOOGLE_APPLICATION_",
        "AZURE_",
    ] {
        if upper.starts_with(prefix) {
            return true;
        }
    }
    for suffix in [
        "_TOKEN",
        "_KEY",
        "_SECRET",
        "_PASSWORD",
        "_PASSWD",
        "_API_KEY",
        "_PRIVATE_KEY",
    ] {
        if upper.ends_with(suffix) {
            return true;
        }
    }
    upper == "API_KEY" || upper == "SECRET" || upper.contains("_CREDENTIALS")
}

/// Homebrew, the system, Xcode's tools, Node and the pinned tools, in that
/// spirit and deduplicated. Windows keeps its own PATH with Node and the
/// tools in front.
pub fn agentd_path_env(paths: &Paths, node_binary: &Path) -> String {
    let mut entries: Vec<PathBuf> = Vec::new();
    let mut push = |entry: PathBuf| {
        if !entries.contains(&entry) {
            entries.push(entry);
        }
    };
    push(paths.tools_bin());
    if let Some(parent) = node_binary.parent() {
        push(parent.to_path_buf());
    }
    if cfg!(target_os = "macos") {
        push(PathBuf::from("/opt/homebrew/bin"));
        push(PathBuf::from("/usr/local/bin"));
        if let Some(dev) = std::env::var_os("DEVELOPER_DIR") {
            push(PathBuf::from(dev).join("usr/bin"));
        }
        push(PathBuf::from(
            "/Applications/Xcode.app/Contents/Developer/usr/bin",
        ));
    }
    for dir in crate::capabilities::extra_bin_dirs() {
        push(dir);
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for entry in std::env::split_paths(&path_var) {
            push(entry);
        }
    }
    if !cfg!(windows) {
        for entry in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
            push(PathBuf::from(entry));
        }
    }
    std::env::join_paths(entries.iter().filter(|e| !e.as_os_str().is_empty()))
        .map(|joined| joined.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn free_loopback_port() -> RequestResult<u16> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
    Ok(listener.local_addr()?.port())
}

async fn wait_for_health(
    port: u16,
    token: &str,
    log_path: &Path,
) -> std::result::Result<(), String> {
    // Loopback agentd, always direct: an environment proxy must never see it.
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .no_proxy()
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("http://127.0.0.1:{port}/health");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
    loop {
        match client.get(&url).bearer_auth(token).send().await {
            Ok(response) if response.status().is_success() => return Ok(()),
            Ok(response) => {
                if response.status().is_client_error() {
                    return Err(format!(
                        "agentd answered /health with {} (log: {})",
                        response.status(),
                        log_tail(log_path, 5)
                    ));
                }
            }
            Err(_) => {}
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(format!(
                "agentd did not answer /health within 20 seconds (log: {})",
                log_tail(log_path, 5)
            ));
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

pub fn log_tail(path: &Path, lines: usize) -> String {
    let Ok(text) = std::fs::read_to_string(path) else {
        return String::new();
    };
    let tail: Vec<&str> = text.lines().rev().take(lines).collect();
    tail.into_iter().rev().collect::<Vec<_>>().join("\n")
}

#[cfg(unix)]
fn signal_tree(pid: u32, force: bool) {
    let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
    // Safe: plain kill(2) on a process group we created (setsid, so the
    // group id is the agentd pid). A race with exit just yields ESRCH.
    unsafe {
        if libc::kill(-(pid as i32), signal) != 0 {
            libc::kill(pid as i32, signal);
        }
    }
}

#[cfg(windows)]
fn signal_tree(pid: u32, _force: bool) {
    // No process groups to signal: taskkill /T takes the whole tree. It has
    // no graceful form for console trees, so stop is immediate on Windows.
    let _ = std::process::Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_temp_directories_are_private_and_separate() {
        let root = std::env::temp_dir().join(format!("veltic-temp-test-{}", std::process::id()));
        let first = workspace_temp_dir(&root.join("first")).expect("first workspace temp");
        let second = workspace_temp_dir(&root.join("second")).expect("second workspace temp");
        assert_ne!(first, second);
        assert!(first.ends_with("first/.veltic/tmp"));
        assert!(first.is_dir() && second.is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&first).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
        std::fs::remove_dir_all(root).expect("clean temp directories");
    }

    #[test]
    fn credential_names_are_scrubbed() {
        for name in [
            "GITHUB_TOKEN",
            "FLY_API_TOKEN",
            "ANTHROPIC_API_KEY",
            "AWS_SECRET_ACCESS_KEY",
            "SOME_PASSWORD",
            "SSH_AUTH_SOCK",
            "VELTIC_AGENTD_TOKEN",
            "MY_CREDENTIALS_FILE",
            "SERVICE_PRIVATE_KEY",
        ] {
            assert!(is_credential_name(name), "{name} should be scrubbed");
        }
        for name in [
            "PATH",
            "HOME",
            "LANG",
            "TERM",
            "DEVELOPER_DIR",
            "ANDROID_HOME",
            "MONKEY",
            "KEYBOARD_LAYOUT",
        ] {
            assert!(!is_credential_name(name), "{name} should stay");
        }
    }

    #[test]
    fn bundle_file_names_follow_the_contract() {
        assert!(agentd_file_name_ok("agentd.mjs"));
        assert!(agentd_file_name_ok("mcp.mjs"));
        assert!(!agentd_file_name_ok("../agentd.mjs"));
        assert!(!agentd_file_name_ok("Agentd.mjs"));
        assert!(!agentd_file_name_ok("agentd.js"));
    }
}
