//! The Veltic Host wire protocol in Rust: a serde mirror of
//! `packages/shared/src/domain/hosts.ts`, which is the contract. Both sides
//! test against `packages/shared/fixtures/host-protocol/` (see
//! `tests/fixtures.rs`). If the two ever disagree, the TypeScript file wins
//! until the contract itself is changed.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const HOST_PROTOCOL: u32 = 1;
/// Credit each direction of a stream starts with, in bytes.
pub const HOST_STREAM_CREDIT: u64 = 1024 * 1024;
/// Largest payload in one binary frame.
pub const HOST_FRAME_MAX: usize = 64 * 1024;

pub const CLOSE_UNAUTHORIZED: u16 = 4401;
pub const CLOSE_REPLACED: u16 = 4409;
pub const CLOSE_TOO_OLD: u16 = 4426;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HostOs {
    #[serde(rename = "macos")]
    Macos,
    Linux,
    Windows,
}

impl HostOs {
    pub fn current() -> HostOs {
        if cfg!(target_os = "macos") {
            HostOs::Macos
        } else if cfg!(target_os = "windows") {
            HostOs::Windows
        } else {
            HostOs::Linux
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum HostArch {
    #[serde(rename = "arm64")]
    Arm64,
    #[serde(rename = "x64")]
    X64,
}

impl HostArch {
    pub fn current() -> HostArch {
        if cfg!(target_arch = "aarch64") {
            HostArch::Arm64
        } else {
            HostArch::X64
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SimulatorState {
    Booted,
    Shutdown,
    Other,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostSimulator {
    pub udid: String,
    pub name: String,
    pub runtime: String,
    pub state: SimulatorState,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeInfo {
    pub version: String,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XcodeInfo {
    pub version: String,
    pub build: String,
    pub path: String,
    pub license_accepted: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidInfo {
    pub sdk_path: String,
    pub emulators: Vec<String>,
    /* android: what an emulator preview needs beyond the SDK itself. */
    #[serde(default)]
    pub java: Option<String>,
    #[serde(default)]
    pub kvm: Option<bool>,
    #[serde(default)]
    pub system_images: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CliVersions {
    pub claude: Option<String>,
    pub codex: Option<String>,
    pub grok: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muse: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Isolation {
    None,
    Vm,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostCapabilities {
    pub node: Option<NodeInfo>,
    pub git: Option<String>,
    pub xcode: Option<XcodeInfo>,
    pub simulators: Vec<HostSimulator>,
    pub android: Option<AndroidInfo>,
    pub clis: CliVersions,
    pub isolation: Isolation,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<BTreeMap<String, String>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CpuReadings {
    pub cores: u64,
    pub used_percent: f64,
    pub veltic_percent: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryReadings {
    pub total_mb: u64,
    pub used_mb: u64,
    pub veltic_mb: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskReadings {
    pub total_gb: f64,
    pub free_gb: f64,
    pub veltic_gb: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryReadings {
    pub percent: f64,
    pub charging: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Thermal {
    Nominal,
    Fair,
    Serious,
    Critical,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostReadings {
    pub at: String,
    pub cpu: CpuReadings,
    pub memory: MemoryReadings,
    pub disk: DiskReadings,
    pub battery: Option<BatteryReadings>,
    pub thermal: Option<Thermal>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WorkspaceState {
    Starting,
    Running,
    Stopped,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostWorkspace {
    pub workspace_id: String,
    /// The workspace's name and project, as the control plane last sent them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<WorkspaceLabel>,
    pub state: WorkspaceState,
    pub path: String,
    pub agentd_version: Option<String>,
    pub started_at: Option<String>,
    pub error: Option<String>,
}

/* ---------- Enrollment (HTTP) ---------- */

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrollInput {
    pub code: String,
    pub name: String,
    pub os: HostOs,
    pub arch: HostArch,
    pub os_version: String,
    pub version: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NamedParty {
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnrollResult {
    pub host_id: String,
    pub token: String,
    pub owner: NamedParty,
    pub account: NamedParty,
}

/* ---------- Requests from the control plane ---------- */

/// agentd's files for one version, sent with every start.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AgentdBundle {
    pub version: String,
    pub files: BTreeMap<String, String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkspaceLabel {
    pub name: String,
    pub project: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceStartParams {
    pub workspace_id: String,
    pub token: String,
    pub agentd: AgentdBundle,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<WorkspaceLabel>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceParams {
    pub workspace_id: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EmptyParams {}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "method")]
pub enum HostRequest {
    #[serde(rename = "workspace.start")]
    WorkspaceStart { params: WorkspaceStartParams },
    #[serde(rename = "workspace.stop")]
    WorkspaceStop { params: WorkspaceParams },
    #[serde(rename = "workspace.destroy")]
    WorkspaceDestroy { params: WorkspaceParams },
    #[serde(rename = "workspace.status")]
    WorkspaceStatus { params: WorkspaceParams },
    #[serde(rename = "host.pause")]
    HostPause { params: EmptyParams },
    #[serde(rename = "host.resume")]
    HostResume { params: EmptyParams },
    #[serde(rename = "capabilities.refresh")]
    CapabilitiesRefresh { params: EmptyParams },
}

impl HostRequest {
    pub fn method_name(&self) -> &'static str {
        match self {
            HostRequest::WorkspaceStart { .. } => "workspace.start",
            HostRequest::WorkspaceStop { .. } => "workspace.stop",
            HostRequest::WorkspaceDestroy { .. } => "workspace.destroy",
            HostRequest::WorkspaceStatus { .. } => "workspace.status",
            HostRequest::HostPause { .. } => "host.pause",
            HostRequest::HostResume { .. } => "host.resume",
            HostRequest::CapabilitiesRefresh { .. } => "capabilities.refresh",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OkResult {
    pub ok: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PausedResult {
    pub paused: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HostErrorCode {
    Expired,
    Paused,
    Missing,
    Unsupported,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct HostError {
    pub code: HostErrorCode,
    pub message: String,
}

/* ---------- Messages ---------- */

/// Everything the host sends to the control plane as a text frame.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum HostMessage {
    #[serde(rename = "hello", rename_all = "camelCase")]
    Hello {
        protocol: u32,
        host_id: String,
        version: String,
        name: String,
        os: HostOs,
        arch: HostArch,
        os_version: String,
        paused: bool,
        capabilities: HostCapabilities,
        workspaces: Vec<HostWorkspace>,
    },
    #[serde(rename = "readings")]
    Readings { readings: HostReadings },
    #[serde(rename = "capabilities")]
    Capabilities { capabilities: HostCapabilities },
    #[serde(rename = "state")]
    State { paused: bool },
    #[serde(rename = "workspace")]
    Workspace { workspace: HostWorkspace },
    #[serde(rename = "response")]
    Response {
        id: String,
        ok: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        result: Option<serde_json::Value>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        error: Option<HostError>,
    },
    #[serde(rename = "opened")]
    Opened { stream: u32 },
    #[serde(rename = "refused")]
    Refused { stream: u32, reason: String },
    #[serde(rename = "credit")]
    Credit { stream: u32, bytes: u64 },
    #[serde(rename = "close")]
    Close { stream: u32 },
}

/// Everything the control plane sends to the host as a text frame.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ServerMessage {
    #[serde(rename = "welcome", rename_all = "camelCase")]
    Welcome {
        host_id: String,
        owner: NamedParty,
        account: NamedParty,
        server_time: String,
        min_version: String,
    },
    #[serde(rename = "request", rename_all = "camelCase")]
    Request {
        id: String,
        expires_at: String,
        request: HostRequest,
    },
    #[serde(rename = "open", rename_all = "camelCase")]
    Open { stream: u32, workspace_id: String },
    #[serde(rename = "credit")]
    Credit { stream: u32, bytes: u64 },
    #[serde(rename = "close")]
    Close { stream: u32 },
}

/* ---------- Binary frames and stream credit ---------- */

/// A binary frame: the stream id as 4 big-endian bytes, then the payload.
pub fn encode_frame(stream: u32, payload: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(4 + payload.len());
    frame.extend_from_slice(&stream.to_be_bytes());
    frame.extend_from_slice(payload);
    frame
}

/// Splits a binary frame into its stream id and payload, if it has a header.
pub fn decode_frame(frame: &[u8]) -> Option<(u32, &[u8])> {
    if frame.len() < 4 {
        return None;
    }
    let stream = u32::from_be_bytes([frame[0], frame[1], frame[2], frame[3]]);
    Some((stream, &frame[4..]))
}

/// One direction's send credit: a sender stops at zero until the receiver
/// returns `credit` for bytes it has written out. Pure arithmetic, so the
/// daemon can wrap it in whatever lock it likes and tests need no runtime.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Credit {
    available: u64,
}

impl Credit {
    pub fn new() -> Credit {
        Credit {
            available: HOST_STREAM_CREDIT,
        }
    }

    pub fn with(available: u64) -> Credit {
        Credit { available }
    }

    pub fn available(&self) -> u64 {
        self.available
    }

    /// How much of a `want`-sized chunk may be sent now, capped at the frame max.
    pub fn sendable(&self, want: usize) -> usize {
        let capped = (want as u64).min(HOST_FRAME_MAX as u64);
        capped.min(self.available) as usize
    }

    /// Records `sent` bytes going out. The caller must not send more than
    /// `sendable` allowed; oversending saturates to zero rather than wrapping.
    pub fn record_sent(&mut self, sent: u64) {
        self.available = self.available.saturating_sub(sent);
    }

    pub fn grant(&mut self, bytes: u64) {
        self.available = self.available.saturating_add(bytes);
    }
}

impl Default for Credit {
    fn default() -> Credit {
        Credit::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_versions_accept_hosts_without_muse() {
        let old = r#"{"claude":null,"codex":"0.54.0","grok":null}"#;
        let clis: CliVersions = serde_json::from_str(old).expect("older host CLI report");
        assert_eq!(clis.muse, None);
        assert_eq!(serde_json::to_string(&clis).expect("serialize"), old);
        let updated = CliVersions {
            muse: Some("1.4.10".into()),
            ..clis
        };
        let round_trip: CliVersions =
            serde_json::from_str(&serde_json::to_string(&updated).expect("serialize"))
                .expect("updated host CLI report");
        assert_eq!(round_trip, updated);
    }

    #[test]
    fn frames_round_trip() {
        let frame = encode_frame(7, b"hello");
        assert_eq!(frame[..4], [0, 0, 0, 7]);
        assert_eq!(decode_frame(&frame), Some((7, &b"hello"[..])));
        assert_eq!(decode_frame(&[1, 2]), None);
        assert_eq!(
            decode_frame(&encode_frame(u32::MAX, &[])),
            Some((u32::MAX, &[][..]))
        );
    }

    #[test]
    fn credit_starts_at_one_mib_and_stops_at_zero() {
        let mut credit = Credit::new();
        assert_eq!(credit.available(), HOST_STREAM_CREDIT);
        assert_eq!(credit.sendable(usize::MAX), HOST_FRAME_MAX);
        credit.record_sent(HOST_STREAM_CREDIT - 10);
        assert_eq!(credit.sendable(4096), 10);
        credit.record_sent(10);
        assert_eq!(credit.sendable(4096), 0);
        credit.record_sent(100);
        assert_eq!(credit.available(), 0);
        credit.grant(64 * 1024);
        assert_eq!(credit.sendable(4096), 4096);
        credit.grant(u64::MAX);
        assert_eq!(credit.available(), u64::MAX);
    }
}
