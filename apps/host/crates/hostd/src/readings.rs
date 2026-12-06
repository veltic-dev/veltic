//! Periodic device readings: whole-machine CPU, memory and disk beside the
//! share Veltic itself uses (every agentd's process tree, and the
//! workspaces folder on disk), plus battery and thermal state where the
//! platform offers a cheap answer. Samples are taken at most every 10 s by
//! the connection loop; the folder-size walk is cached for two minutes.

use crate::timefmt::now_rfc3339;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use sysinfo::{
    CpuRefreshKind, Disks, MemoryRefreshKind, Pid, ProcessRefreshKind, ProcessesToUpdate,
    RefreshKind, System,
};
use veltic_host_protocol::{
    BatteryReadings, CpuReadings, DiskReadings, HostReadings, MemoryReadings, Thermal,
};

const GB: f64 = 1_000_000_000.0;
const MB: u64 = 1_000_000;

pub struct Sampler {
    system: System,
    disks: Disks,
    workspaces_dir: PathBuf,
    veltic_disk: Option<(Instant, f64)>,
}

impl Sampler {
    pub fn new(workspaces_dir: PathBuf) -> Sampler {
        let system = System::new_with_specifics(
            RefreshKind::nothing()
                .with_cpu(CpuRefreshKind::everything())
                .with_memory(MemoryRefreshKind::everything()),
        );
        Sampler {
            system,
            disks: Disks::new_with_refreshed_list(),
            workspaces_dir,
            veltic_disk: None,
        }
    }

    pub async fn sample(&mut self, agentd_pids: &[u32]) -> HostReadings {
        self.system.refresh_cpu_usage();
        self.system.refresh_memory();
        // Parent links plus cpu and memory only: no command lines, no disk IO.
        self.system.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_cpu().with_memory(),
        );
        let cores = self.system.cpus().len().max(1) as f64;
        let tree = process_tree(&self.system, agentd_pids);
        let mut veltic_cpu = 0f64;
        let mut veltic_bytes = 0u64;
        for pid in &tree {
            if let Some(process) = self.system.process(*pid) {
                veltic_cpu += process.cpu_usage() as f64 / cores;
                veltic_bytes += process.memory();
            }
        }
        self.disks.refresh(false);
        let (total_gb, free_gb) = self.disk_for_workspaces();
        let veltic_gb = self.veltic_disk_gb().await;
        HostReadings {
            at: now_rfc3339(),
            cpu: CpuReadings {
                cores: cores as u64,
                used_percent: clamp_percent(self.system.global_cpu_usage() as f64),
                veltic_percent: clamp_percent(veltic_cpu),
            },
            memory: MemoryReadings {
                total_mb: self.system.total_memory() / MB,
                used_mb: self.system.used_memory() / MB,
                veltic_mb: veltic_bytes / MB,
            },
            disk: DiskReadings {
                total_gb,
                free_gb,
                veltic_gb,
            },
            battery: battery().await,
            thermal: thermal().await,
        }
    }

    fn disk_for_workspaces(&self) -> (f64, f64) {
        let mut best: Option<(&sysinfo::Disk, usize)> = None;
        for disk in self.disks.list() {
            let mount = disk.mount_point();
            let mount_str = mount.to_string_lossy();
            if self.workspaces_dir.starts_with(mount) || mount_str == "/" {
                let depth = mount_str.len();
                if best.map(|(_, d)| depth > d).unwrap_or(true) {
                    best = Some((disk, depth));
                }
            }
        }
        match best {
            Some((disk, _)) => (
                disk.total_space() as f64 / GB,
                disk.available_space() as f64 / GB,
            ),
            None => (0.0, 0.0),
        }
    }

    async fn veltic_disk_gb(&mut self) -> f64 {
        if let Some((at, gb)) = self.veltic_disk {
            if at.elapsed() < Duration::from_secs(120) {
                return gb;
            }
        }
        let dir = self.workspaces_dir.clone();
        let measured = tokio::task::spawn_blocking(move || dir_size_bytes(&dir))
            .await
            .unwrap_or(0) as f64
            / GB;
        self.veltic_disk = Some((Instant::now(), measured));
        measured
    }
}

fn clamp_percent(value: f64) -> f64 {
    if value.is_finite() {
        value.clamp(0.0, 100.0)
    } else {
        0.0
    }
}

/// Each agentd pid plus every descendant, so commands the agent runs count
/// as Veltic's share.
fn process_tree(system: &System, roots: &[u32]) -> Vec<Pid> {
    let mut children: HashMap<Pid, Vec<Pid>> = HashMap::new();
    for (pid, process) in system.processes() {
        if let Some(parent) = process.parent() {
            children.entry(parent).or_default().push(*pid);
        }
    }
    let mut seen: HashSet<Pid> = HashSet::new();
    let mut stack: Vec<Pid> = roots.iter().map(|pid| Pid::from_u32(*pid)).collect();
    let mut tree = Vec::new();
    while let Some(pid) = stack.pop() {
        if !seen.insert(pid) {
            continue;
        }
        if system.process(pid).is_none() {
            continue;
        }
        tree.push(pid);
        if let Some(kids) = children.get(&pid) {
            stack.extend(kids.iter().copied());
        }
    }
    tree
}

fn dir_size_bytes(dir: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&current) else {
            continue;
        };
        for entry in entries.filter_map(|e| e.ok()) {
            let Ok(meta) = entry.metadata() else { continue };
            if meta.is_dir() {
                stack.push(entry.path());
            } else {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

#[cfg(target_os = "macos")]
async fn battery() -> Option<BatteryReadings> {
    let out = crate::capabilities::cmd_stdout(Path::new("/usr/bin/pmset"), &["-g", "batt"]).await?;
    parse_pmset_batt(&out)
}

#[cfg(target_os = "macos")]
fn parse_pmset_batt(text: &str) -> Option<BatteryReadings> {
    let percent_at = text.find('%')?;
    let start = text[..percent_at].rfind(|c: char| !(c.is_ascii_digit() || c == '.'))? + 1;
    let percent: f64 = text[start..percent_at].parse().ok()?;
    let charging =
        text.contains("AC Power") || text.contains("charging") || text.contains("charged");
    Some(BatteryReadings { percent, charging })
}

#[cfg(target_os = "linux")]
async fn battery() -> Option<BatteryReadings> {
    let base = Path::new("/sys/class/power_supply");
    let entries = std::fs::read_dir(base).ok()?;
    for entry in entries.filter_map(|e| e.ok()) {
        let dir = entry.path();
        let read = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap_or_default();
        // Mice, keyboards and headsets report batteries too, with scope "Device".
        if read("type").trim() == "Battery" && read("scope").trim() != "Device" {
            let percent: f64 = std::fs::read_to_string(dir.join("capacity"))
                .ok()?
                .trim()
                .parse()
                .ok()?;
            let status = std::fs::read_to_string(dir.join("status")).unwrap_or_default();
            let charging = status.trim() == "Charging" || status.trim() == "Full";
            return Some(BatteryReadings { percent, charging });
        }
    }
    None
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
async fn battery() -> Option<BatteryReadings> {
    None
}

#[cfg(target_os = "macos")]
async fn thermal() -> Option<Thermal> {
    let out =
        crate::capabilities::cmd_stdout(Path::new("/usr/bin/pmset"), &["-g", "therm"]).await?;
    if out.contains("No thermal warning level") {
        Some(Thermal::Nominal)
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
async fn thermal() -> Option<Thermal> {
    // Approximate from the hottest thermal zone: under 60 nominal, then 15
    // degree steps. Honest as a hint only; Linux gives no named level.
    let mut hottest = 0f64;
    let entries = std::fs::read_dir("/sys/class/thermal").ok()?;
    for entry in entries.filter_map(|e| e.ok()) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with("thermal_zone") {
            if let Ok(text) = std::fs::read_to_string(entry.path().join("temp")) {
                if let Ok(milli) = text.trim().parse::<f64>() {
                    hottest = hottest.max(milli / 1000.0);
                }
            }
        }
    }
    match hottest {
        0.0 => None,
        t if t < 60.0 => Some(Thermal::Nominal),
        t if t < 75.0 => Some(Thermal::Fair),
        t if t < 85.0 => Some(Thermal::Serious),
        _ => Some(Thermal::Critical),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
async fn thermal() -> Option<Thermal> {
    None
}
