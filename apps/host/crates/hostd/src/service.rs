//! Start-at-login, per platform: a LaunchAgent on macOS, a systemd user unit
//! on Linux, and a startup entry on Windows. All three run hostd as the
//! user, never root. Inside the app bundle hostd lives at Contents/MacOS
//! next to the app itself, so the service entry points wherever the binary
//! it was installed from lives.
//!
//! The PATH written here matters: launchd and systemd start near-empty, and
//! hostd then still does its own searching for Node and friends, so this is
//! a floor, not the whole story.

use crate::paths::{home_dir, Paths};
use crate::{err, Result};
use std::path::{Path, PathBuf};

pub const LAUNCH_AGENT_LABEL: &str = "dev.veltic.hostd";
pub const SYSTEMD_UNIT: &str = "veltic-hostd.service";

/// Which binary the service should run: the daemon beside the caller when
/// there is one (the app bundle, a cargo target dir), else one on PATH.
/// CLI callers pass `current_exe` of `veltic-host`, whose sibling is
/// `veltic-hostd`.
pub fn hostd_binary_for(exe: &Path) -> Result<PathBuf> {
    let name = if cfg!(windows) {
        "veltic-hostd.exe"
    } else {
        "veltic-hostd"
    };
    if let Some(dir) = exe.parent() {
        let sibling = dir.join(name);
        if sibling.is_file() {
            return Ok(sibling);
        }
    }
    if exe
        .file_name()
        .map(|n| n.to_string_lossy().starts_with("veltic-hostd"))
        .unwrap_or(false)
    {
        return Ok(exe.to_path_buf());
    }
    crate::capabilities::find_program(if cfg!(windows) {
        "veltic-hostd.exe"
    } else {
        "veltic-hostd"
    })
    .ok_or_else(|| {
        crate::Error("could not find the veltic-hostd binary beside this program or on PATH".into())
    })
}

/// The daemon binary to start or to point a service at. A Linux AppImage
/// runs from a temporary mount (`APPDIR`) that disappears when the app
/// quits, while hostd outlives the app and the service must still find it
/// at the next login. So a hostd inside that mount is copied to
/// `<data>/bin` first, replaced atomically so a running copy is unaffected.
pub fn persistent_hostd(binary: PathBuf, paths: &Paths) -> Result<PathBuf> {
    let appdir = std::env::var_os("APPDIR").map(PathBuf::from);
    persistent_hostd_from(binary, paths, appdir.as_deref())
}

fn persistent_hostd_from(binary: PathBuf, paths: &Paths, appdir: Option<&Path>) -> Result<PathBuf> {
    let Some(appdir) = appdir.filter(|dir| !dir.as_os_str().is_empty()) else {
        return Ok(binary);
    };
    if !binary.starts_with(appdir) {
        return Ok(binary);
    }
    let name = binary
        .file_name()
        .ok_or_else(|| crate::Error("the veltic-hostd path has no file name".into()))?;
    let dir = paths.data_dir.join("bin");
    std::fs::create_dir_all(&dir)?;
    let dest = dir.join(name);
    let staging = dir.join(format!("{}.new", name.to_string_lossy()));
    std::fs::copy(&binary, &staging)?;
    std::fs::rename(&staging, &dest)?;
    Ok(dest)
}

fn service_path_env() -> String {
    #[cfg(target_os = "macos")]
    {
        let mut parts = vec![
            "/opt/homebrew/bin".to_string(),
            "/usr/local/bin".to_string(),
            "/usr/bin".to_string(),
            "/bin".to_string(),
            "/usr/sbin".to_string(),
            "/sbin".to_string(),
        ];
        if let Some(home) = home_dir() {
            parts.insert(0, home.join(".volta/bin").display().to_string());
        }
        parts.join(":")
    }
    #[cfg(target_os = "linux")]
    {
        let mut parts = vec![
            "/usr/local/bin".to_string(),
            "/usr/bin".to_string(),
            "/bin".to_string(),
        ];
        if let Some(home) = home_dir() {
            parts.insert(0, home.join(".local/bin").display().to_string());
            parts.insert(0, home.join(".volta/bin").display().to_string());
        }
        parts.join(":")
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        String::new()
    }
}

fn xml_escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

pub fn launch_agent_plist(binary: &Path, paths: &Paths) -> String {
    let logs = paths.logs_dir.join("hostd-service.log");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>{LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>{binary}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>{path}</string>
  </dict>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>dev.veltic.host</string>
  </array>
  <key>StandardOutPath</key>
  <string>{logs}</string>
  <key>StandardErrorPath</key>
  <string>{logs}</string>
</dict>
</plist>
"#,
        binary = xml_escape(&binary.display().to_string()),
        path = xml_escape(&service_path_env()),
        logs = xml_escape(&logs.display().to_string()),
    )
}

pub fn systemd_unit(binary: &Path) -> String {
    format!(
        r#"[Unit]
Description=Veltic Host daemon
After=network.target

[Service]
ExecStart={binary}
Restart=always
RestartSec=5
Environment=PATH={path}

[Install]
WantedBy=default.target
"#,
        binary = binary.display(),
        path = service_path_env(),
    )
}

fn run_status(program: &str, args: &[&str]) -> Result<bool> {
    match std::process::Command::new(program)
        .args(args)
        .stdin(std::process::Stdio::null())
        .status()
    {
        Ok(status) => Ok(status.success()),
        Err(e) => err(format!("running {program}: {e}")),
    }
}

#[cfg(target_os = "macos")]
fn uid() -> Option<u32> {
    // Safe: getuid has no preconditions.
    Some(unsafe { libc::getuid() })
}

pub fn install(exe: &Path, _paths: &Paths) -> Result<String> {
    let binary = persistent_hostd(hostd_binary_for(exe)?, _paths)?;
    #[cfg(target_os = "macos")]
    {
        let home = home_dir().ok_or_else(|| crate::Error("no home directory".into()))?;
        let dir = home.join("Library").join("LaunchAgents");
        std::fs::create_dir_all(&dir)?;
        std::fs::create_dir_all(&_paths.logs_dir)?;
        let plist = dir.join(format!("{LAUNCH_AGENT_LABEL}.plist"));
        std::fs::write(&plist, launch_agent_plist(&binary, _paths))?;
        let uid = uid().ok_or_else(|| crate::Error("could not read the user id".into()))?;
        let domain = format!("gui/{uid}");
        let _ = run_status(
            "/bin/launchctl",
            &["bootout", &format!("{domain}/{LAUNCH_AGENT_LABEL}")],
        );
        let bootstrapped = run_status(
            "/bin/launchctl",
            &["bootstrap", &domain, &plist.display().to_string()],
        )?;
        if !bootstrapped {
            // Older macOS: load is deprecated but still works.
            let _ = run_status(
                "/bin/launchctl",
                &["load", "-w", &plist.display().to_string()],
            );
        }
        return Ok(format!(
            "LaunchAgent installed at {} and started now",
            plist.display()
        ));
    }
    #[cfg(target_os = "linux")]
    {
        let home = home_dir().ok_or_else(|| crate::Error("no home directory".into()))?;
        let dir = home.join(".config").join("systemd").join("user");
        std::fs::create_dir_all(&dir)?;
        let unit = dir.join(SYSTEMD_UNIT);
        std::fs::write(&unit, systemd_unit(&binary))?;
        let _ = run_status("systemctl", &["--user", "daemon-reload"]);
        let enabled = run_status("systemctl", &["--user", "enable", "--now", SYSTEMD_UNIT])?;
        if enabled {
            return Ok(format!(
                "systemd user unit installed at {} and started now",
                unit.display()
            ));
        }
        return Ok(format!(
            "systemd user unit written to {}, but systemctl --user could not enable it (no user session?). Start it later with: systemctl --user enable --now {SYSTEMD_UNIT}",
            unit.display()
        ));
    }
    #[cfg(target_os = "windows")]
    {
        // A per-user logon entry, quoted because the data path can hold spaces.
        let added = run_status(
            "reg.exe",
            &[
                "add",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "VelticHost",
                "/t",
                "REG_SZ",
                "/d",
                &format!("\"{}\"", binary.display()),
                "/f",
            ],
        )?;
        if added {
            return Ok(
                "startup entry added (HKCU Run). hostd starts at your next sign-in.".to_string(),
            );
        }
        return err("reg.exe could not add the startup entry");
    }
    #[allow(unreachable_code)]
    err("service install is not supported on this platform")
}

pub fn uninstall(_paths: &Paths) -> Result<String> {
    #[cfg(target_os = "macos")]
    {
        let home = home_dir().ok_or_else(|| crate::Error("no home directory".into()))?;
        let plist = home
            .join("Library")
            .join("LaunchAgents")
            .join(format!("{LAUNCH_AGENT_LABEL}.plist"));
        if let Some(uid) = uid() {
            let _ = run_status(
                "/bin/launchctl",
                &["bootout", &format!("gui/{uid}/{LAUNCH_AGENT_LABEL}")],
            );
        }
        let _ = std::fs::remove_file(&plist);
        return Ok("LaunchAgent removed".to_string());
    }
    #[cfg(target_os = "linux")]
    {
        let _ = run_status("systemctl", &["--user", "disable", "--now", SYSTEMD_UNIT]);
        if let Some(home) = home_dir() {
            let _ = std::fs::remove_file(home.join(".config/systemd/user").join(SYSTEMD_UNIT));
        }
        let _ = run_status("systemctl", &["--user", "daemon-reload"]);
        return Ok("systemd user unit removed".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        let _ = run_status(
            "reg.exe",
            &[
                "delete",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "VelticHost",
                "/f",
            ],
        );
        return Ok("startup entry removed".to_string());
    }
    #[allow(unreachable_code)]
    err("service uninstall is not supported on this platform")
}

/// Whether start-at-login is in place, for the app's settings toggle.
pub fn is_installed() -> bool {
    #[cfg(target_os = "macos")]
    {
        return home_dir()
            .map(|h| {
                h.join("Library/LaunchAgents")
                    .join(format!("{LAUNCH_AGENT_LABEL}.plist"))
                    .is_file()
            })
            .unwrap_or(false);
    }
    #[cfg(target_os = "linux")]
    {
        return home_dir()
            .map(|h| h.join(".config/systemd/user").join(SYSTEMD_UNIT).is_file())
            .unwrap_or(false);
    }
    #[cfg(target_os = "windows")]
    {
        return std::process::Command::new("reg.exe")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "VelticHost",
            ])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
    }
    #[allow(unreachable_code)]
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::HostdOptions;

    fn scratch(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("veltic-service-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn paths_in(dir: &Path) -> Paths {
        Paths::resolve(&HostdOptions {
            data_dir: Some(dir.join("data")),
            workspaces_dir: None,
        })
        .unwrap()
    }

    #[test]
    fn hostd_outside_an_appimage_stays_where_it_is() {
        let dir = scratch("outside");
        let binary = dir.join("veltic-hostd");
        std::fs::write(&binary, b"hostd").unwrap();
        let paths = paths_in(&dir);
        assert_eq!(
            persistent_hostd_from(binary.clone(), &paths, None).unwrap(),
            binary
        );
        assert_eq!(
            persistent_hostd_from(binary.clone(), &paths, Some(&dir.join("mount"))).unwrap(),
            binary
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hostd_inside_an_appimage_mount_is_copied_to_the_data_dir() {
        let dir = scratch("appimage");
        let mount = dir.join("mount");
        std::fs::create_dir_all(mount.join("usr/bin")).unwrap();
        let binary = mount.join("usr/bin/veltic-hostd");
        std::fs::write(&binary, b"hostd v1").unwrap();
        let paths = paths_in(&dir);

        let first = persistent_hostd_from(binary.clone(), &paths, Some(&mount)).unwrap();
        assert_eq!(first, paths.data_dir.join("bin").join("veltic-hostd"));
        assert_eq!(std::fs::read(&first).unwrap(), b"hostd v1");

        std::fs::write(&binary, b"hostd v2").unwrap();
        let second = persistent_hostd_from(binary, &paths, Some(&mount)).unwrap();
        assert_eq!(second, first);
        assert_eq!(std::fs::read(&second).unwrap(), b"hostd v2");
        assert!(!paths.data_dir.join("bin/veltic-hostd.new").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
