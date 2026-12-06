//! Pinned helper tools for simulator work on a Mac (see
//! `docs/research/2026-10-13-veltic-host-xcode.md`): AXe for agent input and
//! the UI tree, serve-sim for the live view. Versions and SHA-256 checksums
//! are pinned in this file, downloads are verified against them, and nothing
//! is ever fetched from an unpinned "latest". The tools are macOS-only;
//! elsewhere every function here is a graceful no-op.
//!
//! Checksums recorded on 2026-10-13 from the release artifacts themselves:
//! AXe from its GitHub release tarball, serve-sim from the npm registry
//! tarball (whose SHA-1 matches the registry's published `shasum`).

use crate::{err, paths::Paths, Result};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ToolKind {
    /// A tarball whose root holds the `axe` binary and its Frameworks.
    Axe,
    /// An npm tarball (`package/` prefix) run with Node.
    ServeSim,
}

pub struct PinnedTool {
    pub name: &'static str,
    pub version: &'static str,
    pub url: &'static str,
    pub sha256: &'static str,
    pub licence: &'static str,
    pub kind: ToolKind,
    /// serve-sim ships for Apple Silicon only.
    pub arm64_only: bool,
}

pub const PINNED_TOOLS: &[PinnedTool] = &[
    PinnedTool {
        name: "axe",
        version: "1.8.0",
        url: "https://github.com/cameroncooke/AXe/releases/download/v1.8.0/AXe-macOS-v1.8.0-universal.tar.gz",
        sha256: "7b76340b72e90d0f211bc7c4636f15009076eff07acef2f2b632b175debd8834",
        licence: "MIT",
        kind: ToolKind::Axe,
        arm64_only: false,
    },
    PinnedTool {
        name: "serve-sim",
        version: "0.6.3",
        url: "https://registry.npmjs.org/@expo/serve-sim/-/serve-sim-0.6.3.tgz",
        sha256: "434e856f51d0a90cb8d03b689ea2d03330e2b117391e6a65abd7d5008a163453",
        licence: "Apache-2.0",
        kind: ToolKind::ServeSim,
        arm64_only: true,
    },
];

fn tool_dir(paths: &Paths, tool: &PinnedTool) -> PathBuf {
    paths
        .tools_dir
        .join(format!("{}-{}", tool.name, tool.version))
}

fn bin_path(paths: &Paths, tool: &PinnedTool) -> PathBuf {
    paths.tools_bin().join(tool.name)
}

pub fn is_installed(paths: &Paths, tool: &PinnedTool) -> bool {
    // serve-sim is a Node program: without node_modules its entry point fails
    // on the first import, so an extraction alone does not count as installed.
    let deps = match tool.kind {
        ToolKind::ServeSim => tool_dir(paths, tool).join("node_modules").is_dir(),
        ToolKind::Axe => true,
    };
    tool_dir(paths, tool).is_dir() && bin_path(paths, tool).exists() && deps
}

/// Installed pinned tools by name, for the capabilities report.
pub fn installed_versions(paths: &Paths) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    if cfg!(target_os = "macos") {
        for tool in PINNED_TOOLS {
            if is_installed(paths, tool) {
                found.insert(tool.name.to_string(), tool.version.to_string());
            }
        }
    }
    found
}

/// One line per tool saying where it stands, for `doctor`.
pub fn status_lines(paths: &Paths) -> Vec<String> {
    if !cfg!(target_os = "macos") {
        return vec![
            "pinned tools are macOS-only (AXe and serve-sim drive the iOS Simulator)".to_string(),
        ];
    }
    PINNED_TOOLS
        .iter()
        .map(|tool| {
            if is_installed(paths, tool) {
                format!(
                    "{} {} installed at {}",
                    tool.name,
                    tool.version,
                    bin_path(paths, tool).display()
                )
            } else if tool.arm64_only && !cfg!(target_arch = "aarch64") {
                format!(
                    "{} {} is Apple Silicon only, skipped on this Mac",
                    tool.name, tool.version
                )
            } else {
                format!(
                    "{} {} not installed, run: veltic-host tools install",
                    tool.name, tool.version
                )
            }
        })
        .collect()
}

/// Downloads, verifies and installs every pinned tool for this Mac. Returns
/// a line per tool. Already-installed tools are left alone.
pub async fn install_all(paths: &Paths) -> Result<Vec<String>> {
    if !cfg!(target_os = "macos") {
        return Ok(vec![
            "pinned tools are macOS-only, nothing to install here".to_string()
        ]);
    }
    let mut lines = Vec::new();
    for tool in PINNED_TOOLS {
        if tool.arm64_only && !cfg!(target_arch = "aarch64") {
            lines.push(format!(
                "{} {} skipped: Apple Silicon only",
                tool.name, tool.version
            ));
            continue;
        }
        if is_installed(paths, tool) {
            lines.push(format!("{} {} already installed", tool.name, tool.version));
            continue;
        }
        install_one(paths, tool).await?;
        lines.push(format!("{} {} installed", tool.name, tool.version));
    }
    Ok(lines)
}

async fn install_one(paths: &Paths, tool: &PinnedTool) -> Result<()> {
    crate::log::line(&format!(
        "downloading {} {} from {}",
        tool.name, tool.version, tool.url
    ));
    crate::ensure_tls_provider();
    let bytes = reqwest::Client::new()
        .get(tool.url)
        .send()
        .await?
        .error_for_status()?
        .bytes()
        .await?;
    let digest = format!("{:x}", Sha256::digest(&bytes));
    if digest != tool.sha256 {
        return err(format!(
            "{} {} failed its checksum: expected {}, got {digest}. Nothing was installed.",
            tool.name, tool.version, tool.sha256
        ));
    }
    let staging = paths
        .tools_dir
        .join(format!(".staging-{}-{}", tool.name, tool.version));
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging)?;
    let archive = staging.join("download.tar.gz");
    std::fs::write(&archive, &bytes)?;
    let extracted = staging.join("extracted");
    std::fs::create_dir_all(&extracted)?;
    // The system tar on macOS and Linux handles both artifacts, symlinks in
    // frameworks included. Paths go as argv, never through a shell.
    let status = tokio::process::Command::new("tar")
        .arg("-xzf")
        .arg(&archive)
        .arg("-C")
        .arg(&extracted)
        .stdin(std::process::Stdio::null())
        .status()
        .await?;
    if !status.success() {
        return err(format!("extracting {} {} failed", tool.name, tool.version));
    }
    let source = match tool.kind {
        ToolKind::Axe => extracted.clone(),
        ToolKind::ServeSim => extracted.join("package"),
    };
    let target = tool_dir(paths, tool);
    let _ = std::fs::remove_dir_all(&target);
    std::fs::rename(&source, &target)?;
    let _ = std::fs::remove_dir_all(&staging);

    if tool.kind == ToolKind::ServeSim {
        // The npm tarball ships no node_modules; its runtime imports (ws and
        // friends) must be installed before the wrapper can start it.
        let status = tokio::process::Command::new("npm")
            .args(["install", "--omit=dev", "--no-audit", "--no-fund"])
            .current_dir(&target)
            .stdin(std::process::Stdio::null())
            .status()
            .await?;
        if !status.success() {
            return err(format!(
                "installing {} {} dependencies failed",
                tool.name, tool.version
            ));
        }
    }

    std::fs::create_dir_all(paths.tools_bin())?;
    let link = bin_path(paths, tool);
    let _ = std::fs::remove_file(&link);
    match tool.kind {
        ToolKind::Axe => link_bin(&target.join("axe"), &link)?,
        ToolKind::ServeSim => {
            // serve-sim is a Node program. The wrapper quotes its path
            // because the data dir can contain spaces.
            let entry = target.join("dist").join("serve-sim.js");
            let script = format!("#!/bin/sh\nexec node \"{}\" \"$@\"\n", entry.display());
            std::fs::write(&link, script)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&link, std::fs::Permissions::from_mode(0o755))?;
            }
        }
    }
    Ok(())
}

fn link_bin(target: &Path, link: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link)?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        let _ = (target, link);
        err("pinned tools need a Unix symlink")
    }
}
