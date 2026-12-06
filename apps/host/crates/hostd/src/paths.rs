//! Where hostd keeps things, per platform. The macOS data dir contains a
//! space ("Veltic Host"), so nothing here is ever passed through a shell:
//! every consumer uses `PathBuf` and argv arrays.

use crate::{err, HostdOptions, Result};
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct Paths {
    pub data_dir: PathBuf,
    pub workspaces_dir: PathBuf,
    pub logs_dir: PathBuf,
    pub run_dir: PathBuf,
    pub agentd_dir: PathBuf,
    pub tools_dir: PathBuf,
}

pub fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var_os("USERPROFILE").map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var_os("HOME").map(PathBuf::from)
    }
}

fn default_data_dir() -> Result<PathBuf> {
    let home = home_dir().ok_or_else(|| crate::Error("no home directory found".into()))?;
    #[cfg(target_os = "macos")]
    {
        Ok(home
            .join("Library")
            .join("Application Support")
            .join("Veltic Host"))
    }
    #[cfg(target_os = "linux")]
    {
        Ok(home.join(".local").join("share").join("veltic-host"))
    }
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData").join("Local"));
        Ok(base.join("Veltic").join("Host"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    {
        Ok(home.join(".local").join("share").join("veltic-host"))
    }
}

fn default_workspaces_dir() -> Result<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        // Outside the TCC-protected Desktop, Documents and Downloads folders,
        // beside Xcode's own developer directory.
        let home = home_dir().ok_or_else(|| crate::Error("no home directory found".into()))?;
        Ok(home
            .join("Library")
            .join("Developer")
            .join("Veltic")
            .join("workspaces"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(default_data_dir()?.join("workspaces"))
    }
}

impl Paths {
    pub fn resolve(options: &HostdOptions) -> Result<Paths> {
        let data_dir = match &options.data_dir {
            Some(dir) => dir.clone(),
            None => default_data_dir()?,
        };
        let workspaces_dir = match &options.workspaces_dir {
            Some(dir) => dir.clone(),
            None => {
                if options.data_dir.is_some() {
                    data_dir.join("workspaces")
                } else {
                    default_workspaces_dir()?
                }
            }
        };
        Ok(Paths {
            logs_dir: data_dir.join("logs"),
            run_dir: data_dir.join("run"),
            agentd_dir: data_dir.join("agentd"),
            tools_dir: data_dir.join("tools"),
            data_dir,
            workspaces_dir,
        })
    }

    pub fn ensure(&self) -> Result<()> {
        for dir in [
            &self.data_dir,
            &self.workspaces_dir,
            &self.logs_dir,
            &self.run_dir,
            &self.agentd_dir,
            &self.tools_dir,
        ] {
            std::fs::create_dir_all(dir)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ =
                std::fs::set_permissions(&self.data_dir, std::fs::Permissions::from_mode(0o700));
        }
        exclude_from_time_machine(&self.workspaces_dir);
        Ok(())
    }

    pub fn config_file(&self) -> PathBuf {
        self.data_dir.join("config.json")
    }

    pub fn token_file(&self) -> PathBuf {
        self.data_dir.join("token")
    }

    pub fn workspaces_file(&self) -> PathBuf {
        self.data_dir.join("workspaces.json")
    }

    pub fn control_socket(&self) -> PathBuf {
        self.run_dir.join("control.sock")
    }

    pub fn workspace_dir(&self, workspace_id: &str) -> PathBuf {
        self.workspaces_dir.join(workspace_id)
    }

    pub fn workspace_log(&self, workspace_id: &str) -> PathBuf {
        self.logs_dir.join(format!("{workspace_id}.log"))
    }

    /// agentd's local socket. Kept under `run/` with a short name (the first
    /// 12 hex characters of the id) because macOS caps socket paths at 104
    /// bytes and the workspace folder itself is too deep.
    pub fn agentd_socket(&self, workspace_id: &str) -> PathBuf {
        let short: String = workspace_id
            .chars()
            .filter(|c| c.is_ascii_hexdigit())
            .take(12)
            .collect();
        self.run_dir.join(format!("{short}.sock"))
    }

    pub fn tools_bin(&self) -> PathBuf {
        self.tools_dir.join("bin")
    }
}

/// Workspace ids come from the control plane as UUIDs. Anything else must
/// never become a path.
pub fn valid_workspace_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !id.starts_with('-')
}

pub fn checked_workspace_dir(paths: &Paths, workspace_id: &str) -> Result<PathBuf> {
    if !valid_workspace_id(workspace_id) {
        return err(format!("invalid workspace id {workspace_id:?}"));
    }
    Ok(paths.workspace_dir(workspace_id))
}

#[cfg(target_os = "macos")]
fn exclude_from_time_machine(dir: &std::path::Path) {
    // Best effort: workspaces rebuild from Veltic, and DerivedData is large.
    let _ = std::process::Command::new("/usr/bin/tmutil")
        .arg("addexclusion")
        .arg(dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

#[cfg(not(target_os = "macos"))]
fn exclude_from_time_machine(_dir: &std::path::Path) {}
