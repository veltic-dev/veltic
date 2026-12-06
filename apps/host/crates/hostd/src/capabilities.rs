//! What this device can do: Node, git, Xcode, simulators, the Android SDK,
//! the official coding CLIs and the pinned tools. Detection shells out to
//! the platforms' own tools with short timeouts and reports facts only: a
//! missing piece is a setup state for `doctor` to explain, never something
//! hostd fixes silently.
//!
//! A LaunchAgent or systemd user unit starts with a minimal PATH, so
//! everything is searched in the places developers actually install it
//! (Homebrew, Volta, nvm, fnm), not just on PATH.

use crate::paths::{home_dir, Paths};
use std::path::{Path, PathBuf};
use std::time::Duration;
use veltic_host_protocol::{
    AndroidInfo, CliVersions, HostCapabilities, HostSimulator, Isolation, NodeInfo, SimulatorState,
    XcodeInfo,
};

const CMD_TIMEOUT: Duration = Duration::from_secs(8);

/// Runs a command and returns its trimmed stdout when it exits 0.
pub async fn cmd_stdout(program: &Path, args: &[&str]) -> Option<String> {
    let output = cmd_output(program, args).await?;
    if output.0 {
        Some(output.1.trim().to_string())
    } else {
        None
    }
}

/// Runs a command and returns (success, stdout), or None on spawn failure or timeout.
pub async fn cmd_output(program: &Path, args: &[&str]) -> Option<(bool, String)> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    match tokio::time::timeout(CMD_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => Some((
            output.status.success(),
            String::from_utf8_lossy(&output.stdout).into_owned(),
        )),
        _ => None,
    }
}

fn is_executable(path: &Path) -> bool {
    if !path.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        match std::fs::metadata(path) {
            Ok(meta) => meta.permissions().mode() & 0o111 != 0,
            Err(_) => false,
        }
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Directories a developer's tools live in beyond PATH, most specific first.
pub fn extra_bin_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let push = |dirs: &mut Vec<PathBuf>, dir: PathBuf| {
        if dir.is_dir() && !dirs.contains(&dir) {
            dirs.push(dir);
        }
    };
    if cfg!(target_os = "macos") {
        push(&mut dirs, PathBuf::from("/opt/homebrew/bin"));
        push(&mut dirs, PathBuf::from("/usr/local/bin"));
    }
    if let Some(home) = home_dir() {
        push(&mut dirs, home.join(".volta").join("bin"));
        push(&mut dirs, home.join(".local").join("bin"));
        // nvm: ~/.nvm/versions/node/vX/bin, newest first.
        push_version_bins(
            &mut dirs,
            &home.join(".nvm").join("versions").join("node"),
            "bin",
        );
        // fnm: <fnm dir>/node-versions/vX/installation/bin, newest first.
        for base in [
            home.join(".local").join("share").join("fnm"),
            home.join("Library").join("Application Support").join("fnm"),
        ] {
            push_version_bins(&mut dirs, &base.join("node-versions"), "installation/bin");
        }
        if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local_app_data).join("fnm");
            push_version_bins(&mut dirs, &base.join("node-versions"), "installation");
        }
    }
    if cfg!(windows) {
        push(&mut dirs, PathBuf::from(r"C:\Program Files\nodejs"));
    }
    dirs
}

fn push_version_bins(dirs: &mut Vec<PathBuf>, parent: &Path, leaf: &str) {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    let mut versions: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    versions.sort_by_key(|path| std::cmp::Reverse(version_key(path)));
    for version in versions {
        let bin = version.join(leaf);
        if bin.is_dir() && !dirs.contains(&bin) {
            dirs.push(bin);
        }
    }
}

/// Sortable key for names like `v24.11.0`: the numeric parts.
fn version_key(path: &Path) -> Vec<u32> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    name.trim_start_matches('v')
        .split(['.', '-'])
        .map(|part| part.parse::<u32>().unwrap_or(0))
        .collect()
}

/// Finds a program in the extra dirs, then on PATH.
pub fn find_program(name: &str) -> Option<PathBuf> {
    let file_names: Vec<String> = if cfg!(windows) {
        vec![
            format!("{name}.exe"),
            format!("{name}.cmd"),
            name.to_string(),
        ]
    } else {
        vec![name.to_string()]
    };
    let mut dirs = extra_bin_dirs();
    if let Some(path_var) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_var));
    }
    for dir in dirs {
        for file in &file_names {
            let candidate = dir.join(file);
            if is_executable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

fn candidate_files(name: &str) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut dirs = extra_bin_dirs();
    if let Some(path_var) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_var));
    }
    for dir in dirs {
        let candidate = dir.join(if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.to_string()
        });
        if is_executable(&candidate) && !found.contains(&candidate) {
            found.push(candidate);
        }
    }
    found
}

pub fn parse_node_version(text: &str) -> Option<(u32, String)> {
    let trimmed = text.trim().trim_start_matches('v');
    let major: u32 = trimmed.split('.').next()?.parse().ok()?;
    Some((major, trimmed.split_whitespace().next()?.to_string()))
}

#[derive(Clone, Debug, Default)]
pub struct NodeSearch {
    /// The first Node >= 22 found: the one agentd runs with.
    pub usable: Option<NodeInfo>,
    /// The first older Node found, so `doctor` can say what is there.
    pub too_old: Option<NodeInfo>,
}

pub async fn find_node() -> NodeSearch {
    let mut search = NodeSearch::default();
    for candidate in candidate_files("node") {
        let Some(version_text) = cmd_stdout(&candidate, &["--version"]).await else {
            continue;
        };
        let Some((major, version)) = parse_node_version(&version_text) else {
            continue;
        };
        let info = NodeInfo {
            version,
            path: candidate.display().to_string(),
        };
        if major >= 22 {
            search.usable = Some(info);
            return search;
        }
        if search.too_old.is_none() {
            search.too_old = Some(info);
        }
    }
    search
}

/// The first `X.Y.Z`-looking token in a `--version` line.
pub fn version_token(text: &str) -> Option<String> {
    for token in text.split(|c: char| c.is_whitespace() || c == '(' || c == ',') {
        let token = token.trim().trim_start_matches('v');
        let mut parts = token.split('.');
        let numeric = parts.clone().count() >= 2
            && parts.all(|part| {
                !part.is_empty() && part.chars().all(|c| c.is_ascii_digit() || c == '-')
            });
        if numeric {
            return Some(token.to_string());
        }
    }
    None
}

async fn program_version(name: &str, args: &[&str]) -> Option<String> {
    let path = find_program(name)?;
    let out = cmd_stdout(&path, args).await?;
    version_token(out.lines().next().unwrap_or(""))
}

async fn muse_version() -> Option<String> {
    let path = find_program("muse")?;
    let mut command = tokio::process::Command::new(path);
    command
        .arg("--version")
        // A launcher without its downloaded binary must never sign in during discovery.
        .env("MUSE_NO_AUTO_UPDATE", "1")
        .env("MUSE_LAUNCHER_INSTALL", "0")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    let output = tokio::time::timeout(CMD_TIMEOUT, command.output()).await;
    let version = match output {
        Ok(Ok(output)) if output.status.success() => {
            let text = String::from_utf8_lossy(&output.stdout);
            version_token(text.lines().next().unwrap_or(""))
        }
        _ => None,
    };
    Some(version.unwrap_or_else(|| "installed".into()))
}

/* ---------- Xcode and simulators (macOS only at runtime) ---------- */

#[derive(Clone, Debug, Default)]
pub struct XcodeReport {
    pub info: Option<XcodeInfo>,
    pub first_launch_done: bool,
    pub simulators: Vec<HostSimulator>,
}

pub async fn detect_xcode() -> XcodeReport {
    let mut report = XcodeReport::default();
    if !cfg!(target_os = "macos") {
        return report;
    }
    let Some(developer_dir) = cmd_stdout(Path::new("/usr/bin/xcode-select"), &["-p"]).await else {
        return report;
    };
    if developer_dir.is_empty() || !Path::new(&developer_dir).is_dir() {
        return report;
    }
    let xcodebuild = Path::new(&developer_dir)
        .join("usr")
        .join("bin")
        .join("xcodebuild");
    let xcodebuild = if xcodebuild.is_file() {
        xcodebuild
    } else {
        PathBuf::from("/usr/bin/xcodebuild")
    };
    let Some(version_out) = cmd_stdout(&xcodebuild, &["-version"]).await else {
        return report;
    };
    // "Xcode 27.0\nBuild version 27A5218g"
    let mut lines = version_out.lines();
    let version = lines.next().and_then(version_token).unwrap_or_default();
    let build = lines
        .next()
        .and_then(|line| line.rsplit(' ').next())
        .unwrap_or_default()
        .to_string();
    report.first_launch_done = cmd_output(&xcodebuild, &["-checkFirstLaunchStatus"])
        .await
        .map(|(ok, _)| ok)
        .unwrap_or(false);
    let license_accepted = match cmd_output(&xcodebuild, &["-license", "check"]).await {
        Some((true, _)) => true,
        Some((false, out)) if out.to_lowercase().contains("agree") => false,
        _ => report.first_launch_done,
    };
    report.info = Some(XcodeInfo {
        version,
        build,
        path: developer_dir,
        license_accepted,
    });
    report.simulators = detect_simulators().await;
    report
}

/// "com.apple.CoreSimulator.SimRuntime.iOS-27-0" reads better as "iOS 27.0".
pub fn runtime_label(identifier: &str) -> String {
    let tail = identifier
        .split_once("SimRuntime.")
        .map(|(_, tail)| tail)
        .unwrap_or(identifier);
    match tail.split_once('-') {
        Some((name, version)) if version.chars().all(|c| c.is_ascii_digit() || c == '-') => {
            format!("{name} {}", version.replace('-', "."))
        }
        _ => tail.to_string(),
    }
}

pub fn parse_simctl_devices(json_text: &str) -> Vec<HostSimulator> {
    let mut simulators = Vec::new();
    let Ok(value) = serde_json::from_str::<serde_json::Value>(json_text) else {
        return simulators;
    };
    // Newer simctl nests devices under runtime identifiers, with
    // "pairs" alongside; only "devices" holds simulators.
    let Some(devices) = value.get("devices").and_then(|d| d.as_object()) else {
        return simulators;
    };
    for (runtime, list) in devices {
        let Some(list) = list.as_array() else {
            continue;
        };
        for device in list {
            if device.get("isAvailable").and_then(|v| v.as_bool()) == Some(false) {
                continue;
            }
            let Some(udid) = device.get("udid").and_then(|v| v.as_str()) else {
                continue;
            };
            let name = device
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let state = match device.get("state").and_then(|v| v.as_str()) {
                Some("Booted") => SimulatorState::Booted,
                Some("Shutdown") => SimulatorState::Shutdown,
                _ => SimulatorState::Other,
            };
            simulators.push(HostSimulator {
                udid: udid.to_string(),
                name,
                runtime: runtime_label(runtime),
                state,
            });
        }
    }
    simulators.sort_by(|a, b| a.runtime.cmp(&b.runtime).then(a.name.cmp(&b.name)));
    simulators
}

async fn detect_simulators() -> Vec<HostSimulator> {
    match cmd_stdout(
        Path::new("/usr/bin/xcrun"),
        &["simctl", "list", "devices", "available", "-j"],
    )
    .await
    {
        Some(json) => parse_simctl_devices(&json),
        None => Vec::new(),
    }
}

/* ---------- Android ---------- */

pub fn android_sdk_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    for var in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Some(value) = std::env::var_os(var) {
            candidates.push(PathBuf::from(value));
        }
    }
    if let Some(home) = home_dir() {
        candidates.push(home.join("Library").join("Android").join("sdk"));
        candidates.push(home.join("Android").join("Sdk"));
        /* android: a plain tarball install, as on a Linux build box. */
        candidates.push(home.join(".local").join("opt").join("android-sdk"));
    }
    candidates.push(PathBuf::from("/opt/android-sdk"));
    candidates
}

/// The version out of `java -version` noise: `openjdk version "21.0.12.1" ...`.
pub fn parse_java_version(text: &str) -> Option<String> {
    for line in text.lines() {
        if let Some((_, rest)) = line.split_once("version \"") {
            if let Some((version, _)) = rest.split_once('"') {
                return Some(version.to_string());
            }
        }
    }
    None
}

/// Installed system image package paths under an SDK, sorted for stable reports.
pub fn list_system_images(sdk: &Path) -> Vec<String> {
    let mut images = Vec::new();
    let base = sdk.join("system-images");
    let read = |dir: &Path| -> Vec<String> {
        std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .filter_map(|e| e.ok())
                    .filter(|e| e.path().is_dir())
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default()
    };
    for api in read(&base) {
        for tag in read(&base.join(&api)) {
            for abi in read(&base.join(&api).join(&tag)) {
                images.push(format!("system-images;{api};{tag};{abi}"));
            }
        }
    }
    images.sort();
    images
}

async fn cmd_stderr(program: &Path, args: &[&str]) -> Option<String> {
    let mut command = tokio::process::Command::new(program);
    command
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    match tokio::time::timeout(CMD_TIMEOUT, command.output()).await {
        Ok(Ok(output)) => Some(format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        )),
        _ => None,
    }
}

async fn detect_java() -> Option<String> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(java_home) = std::env::var_os("JAVA_HOME") {
        candidates.push(PathBuf::from(java_home).join("bin").join("java"));
    }
    if let Some(home) = home_dir() {
        for name in ["jdk-21", "jdk-17"] {
            candidates.push(
                home.join(".local")
                    .join("opt")
                    .join(name)
                    .join("bin")
                    .join("java"),
            );
        }
    }
    if let Some(on_path) = find_program("java") {
        candidates.push(on_path);
    }
    for candidate in candidates {
        if is_executable(&candidate) {
            if let Some(out) = cmd_stderr(&candidate, &["-version"]).await {
                if let Some(version) = parse_java_version(&out) {
                    return Some(version);
                }
            }
        }
    }
    None
}

fn detect_kvm() -> Option<bool> {
    if !cfg!(target_os = "linux") {
        return None;
    }
    Some(
        std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open("/dev/kvm")
            .is_ok(),
    )
}

pub async fn detect_android() -> Option<AndroidInfo> {
    let sdk = android_sdk_candidates()
        .into_iter()
        .find(|candidate| candidate.is_dir())?;
    let emulator_name = if cfg!(windows) {
        "emulator.exe"
    } else {
        "emulator"
    };
    let emulator = sdk.join("emulator").join(emulator_name);
    let emulators = if emulator.is_file() {
        cmd_stdout(&emulator, &["-list-avds"])
            .await
            .map(|out| {
                out.lines()
                    .map(|line| line.trim().to_string())
                    .filter(|line| !line.is_empty() && !line.starts_with("INFO"))
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    Some(AndroidInfo {
        sdk_path: sdk.display().to_string(),
        emulators,
        java: detect_java().await,
        kvm: detect_kvm(),
        system_images: list_system_images(&sdk),
    })
}

/* ---------- The whole report, device identity ---------- */

pub async fn detect(paths: &Paths) -> HostCapabilities {
    let node = find_node().await.usable;
    let git = program_version("git", &["--version"]).await;
    let xcode = detect_xcode().await;
    let android = detect_android().await;
    let clis = CliVersions {
        claude: program_version("claude", &["--version"]).await,
        codex: program_version("codex", &["--version"]).await,
        grok: program_version("grok", &["--version"]).await,
        muse: muse_version().await,
    };
    let tools = crate::tools::installed_versions(paths);
    HostCapabilities {
        node,
        git,
        xcode: xcode.info,
        simulators: xcode.simulators,
        android,
        clis,
        isolation: Isolation::None,
        tools: if tools.is_empty() { None } else { Some(tools) },
    }
}

/// "macOS 27.0", "Ubuntu 26.04", "Windows 11" style OS descriptions.
pub async fn os_version() -> String {
    #[cfg(target_os = "macos")]
    {
        let name = cmd_stdout(Path::new("/usr/bin/sw_vers"), &["-productName"]).await;
        let version = cmd_stdout(Path::new("/usr/bin/sw_vers"), &["-productVersion"]).await;
        match (name, version) {
            (Some(name), Some(version)) => return format!("{name} {version}"),
            (Some(name), None) => return name,
            _ => return "macOS".to_string(),
        }
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(text) = std::fs::read_to_string("/etc/os-release") {
            for line in text.lines() {
                if let Some(pretty) = line.strip_prefix("PRETTY_NAME=") {
                    return pretty.trim_matches('"').to_string();
                }
            }
        }
        return "Linux".to_string();
    }
    #[cfg(target_os = "windows")]
    {
        if let Some(out) =
            cmd_stdout(Path::new(r"C:\Windows\System32\cmd.exe"), &["/c", "ver"]).await
        {
            let first = out.lines().next().unwrap_or("").trim();
            if !first.is_empty() {
                return first.to_string();
            }
        }
        return "Windows".to_string();
    }
    #[allow(unreachable_code)]
    "unknown".to_string()
}

/// A friendly default device name from the machine's own name.
pub fn default_device_name() -> String {
    #[cfg(target_os = "macos")]
    {
        if let Ok(out) = std::process::Command::new("/usr/sbin/scutil")
            .args(["--get", "ComputerName"])
            .output()
        {
            let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if out.status.success() && !name.is_empty() {
                return name;
            }
        }
    }
    let host = std::env::var("HOSTNAME")
        .or_else(|_| std::env::var("COMPUTERNAME"))
        .ok()
        .filter(|name| !name.trim().is_empty())
        .or_else(|| {
            std::fs::read_to_string("/etc/hostname")
                .ok()
                .map(|text| text.trim().to_string())
        })
        .filter(|name| !name.is_empty());
    match host {
        Some(name) => name.trim_end_matches(".local").to_string(),
        None => "This device".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_labels_read_like_people_write_them() {
        assert_eq!(
            runtime_label("com.apple.CoreSimulator.SimRuntime.iOS-27-0"),
            "iOS 27.0"
        );
        assert_eq!(
            runtime_label("com.apple.CoreSimulator.SimRuntime.watchOS-13-1"),
            "watchOS 13.1"
        );
        assert_eq!(runtime_label("iOS 27.0"), "iOS 27.0");
    }

    #[test]
    fn simctl_json_parses_and_skips_unavailable() {
        let json = r#"{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-27-0":[
          {"udid":"AAAA","name":"iPhone 18 Pro","state":"Booted","isAvailable":true},
          {"udid":"BBBB","name":"iPad","state":"Shutdown","isAvailable":true},
          {"udid":"CCCC","name":"Broken","state":"Shutdown","isAvailable":false}
        ]},"pairs":{}}"#;
        let sims = parse_simctl_devices(json);
        assert_eq!(sims.len(), 2);
        assert!(sims.iter().all(|s| s.runtime == "iOS 27.0"));
        let booted = sims.iter().find(|s| s.udid == "AAAA").expect("the iPhone");
        assert_eq!(booted.state, SimulatorState::Booted);
    }

    #[test]
    fn versions_extract_from_noisy_first_lines() {
        assert_eq!(version_token("git version 2.51.0"), Some("2.51.0".into()));
        assert_eq!(
            version_token("2.1.293 (Claude Code)"),
            Some("2.1.293".into())
        );
        assert_eq!(parse_node_version("v24.11.0"), Some((24, "24.11.0".into())));
        assert_eq!(parse_node_version("v20.19.5"), Some((20, "20.19.5".into())));
    }

    /* android */
    #[test]
    fn java_version_parses_from_stderr_noise() {
        let text = "openjdk version \"21.0.12.1\" 2026-08-18 LTS\nOpenJDK Runtime Environment Temurin-21.0.12.1+1 (build 21.0.12.1+1-LTS)\n";
        assert_eq!(parse_java_version(text), Some("21.0.12.1".into()));
        assert_eq!(parse_java_version("no java here"), None);
    }

    #[test]
    fn system_images_list_as_package_paths() {
        let dir = std::env::temp_dir().join(format!("veltic-sdk-{}", std::process::id()));
        let image = dir
            .join("system-images")
            .join("android-36")
            .join("google_apis")
            .join("x86_64");
        std::fs::create_dir_all(&image).expect("mkdir");
        assert_eq!(
            list_system_images(&dir),
            vec!["system-images;android-36;google_apis;x86_64".to_string()]
        );
        std::fs::remove_dir_all(&dir).expect("cleanup");
    }
}
