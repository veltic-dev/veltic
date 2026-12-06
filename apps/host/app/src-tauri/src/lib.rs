//! The Veltic Host tray app. It is a thin shell over hostd's control socket:
//! the daemon owns hosting, this app only shows it and offers the same
//! switches as the CLI. It can start hostd if it is not running, but
//! quitting the app never stops hosting, because the daemon is its own
//! process (a LaunchAgent, systemd user unit or startup entry), not a child
//! of this window.

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, WindowEvent};
use veltic_hostd::config::Config;
use veltic_hostd::paths::Paths;
use veltic_hostd::HostdOptions;

fn paths() -> Result<Paths, String> {
    Paths::resolve(&HostdOptions::from_env()).map_err(|e| e.0)
}

async fn call(method: &str, params: Value) -> Result<Value, String> {
    let paths = paths()?;
    match veltic_hostd::control::call(&paths, method, params.clone()).await {
        Ok(result) => Ok(result),
        Err(first_error) => {
            // The daemon may simply not be started yet (first run, or the
            // service was never installed). Start it and ask once more.
            start_hostd().await?;
            tokio::time::sleep(Duration::from_millis(800)).await;
            veltic_hostd::control::call(&paths, method, params)
                .await
                .map_err(|_| first_error.0)
        }
    }
}

async fn start_hostd() -> Result<(), String> {
    let paths = paths()?;
    paths.ensure().map_err(|e| e.0)?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let binary = veltic_hostd::service::hostd_binary_for(&exe)
        .and_then(|binary| veltic_hostd::service::persistent_hostd(binary, &paths))
        .map_err(|e| e.0)?;
    let mut command = std::process::Command::new(&binary);
    command
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("starting veltic-hostd ({}): {e}", binary.display()))
}

/// The first Xcode-openable thing inside a workspace folder, shallowly:
/// a workspace or project bundle, or a Package.swift.
fn xcode_target(workspace: &Path) -> Option<PathBuf> {
    fn scan(dir: &Path, depth: usize) -> Option<PathBuf> {
        let entries = std::fs::read_dir(dir).ok()?;
        let mut dirs = Vec::new();
        let mut package = None;
        for entry in entries.filter_map(|e| e.ok()) {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.ends_with(".xcworkspace") || name.ends_with(".xcodeproj") {
                return Some(path);
            }
            if name == "Package.swift" {
                package = Some(path);
            } else if path.is_dir()
                && !name.starts_with('.')
                && name != "DerivedData"
                && name != "node_modules"
            {
                dirs.push(path);
            }
        }
        if package.is_some() {
            return package;
        }
        if depth > 0 {
            for dir in dirs {
                if let Some(found) = scan(&dir, depth - 1) {
                    return Some(found);
                }
            }
        }
        None
    }
    scan(workspace, 2)
}

fn checked_workspace_path(path: &str) -> Result<PathBuf, String> {
    let paths = paths()?;
    let candidate = PathBuf::from(path);
    let root = paths.workspaces_dir;
    let resolved = candidate
        .canonicalize()
        .map_err(|e| format!("opening {}: {e}", candidate.display()))?;
    let allowed = std::fs::canonicalize(&root).unwrap_or(root);
    if resolved == allowed || resolved.starts_with(&allowed) {
        Ok(resolved)
    } else {
        Err("that folder is not a Veltic workspace on this device".to_string())
    }
}

#[tauri::command]
async fn status() -> Result<Value, String> {
    match call("status", json!({})).await {
        Ok(mut value) => {
            // Note which workspaces Xcode could open, for the button.
            if let Some(workspaces) = value.get_mut("workspaces").and_then(|w| w.as_array_mut()) {
                for workspace in workspaces.iter_mut() {
                    if let Some(path) = workspace
                        .get("path")
                        .and_then(|p| p.as_str())
                        .map(PathBuf::from)
                    {
                        let target = xcode_target(&path).map(|p| p.display().to_string());
                        workspace["xcodeTarget"] = json!(target);
                    }
                }
            }
            value["daemonDown"] = json!(false);
            Ok(value)
        }
        Err(error) => {
            let paths = paths()?;
            let config = Config::load(&paths);
            Ok(json!({
                "daemonDown": true,
                "daemonError": error,
                "version": veltic_hostd::VERSION,
                "paired": config.paired(),
                "hostId": config.host_id,
                "name": config.name,
                "serverUrl": config.server_url,
                "ownerName": config.owner_name,
                "accountName": config.account_name,
                "connection": "unpaired",
                "paused": config.paused,
                "dataDir": paths.data_dir.display().to_string(),
                "workspacesDir": paths.workspaces_dir.display().to_string(),
                "workspaces": [],
                "capabilities": null,
                "readings": null,
                "streams": 0,
            }))
        }
    }
}

#[tauri::command]
async fn pair(server: String, code: String, name: Option<String>) -> Result<Value, String> {
    call(
        "pair",
        json!({ "server": server, "code": code, "name": name }),
    )
    .await
}

#[tauri::command]
async fn unpair() -> Result<Value, String> {
    call("unpair", json!({})).await
}

#[tauri::command]
async fn pause() -> Result<Value, String> {
    call("pause", json!({})).await
}

#[tauri::command]
async fn resume() -> Result<Value, String> {
    call("resume", json!({})).await
}

#[tauri::command]
async fn logs(workspace_id: Option<String>) -> Result<Value, String> {
    let params = match workspace_id {
        Some(id) => json!({ "workspaceId": id, "lines": 400 }),
        None => json!({ "lines": 400 }),
    };
    call("logs", params).await
}

#[tauri::command]
async fn doctor() -> Result<Value, String> {
    call("doctor", json!({})).await
}

#[tauri::command]
async fn install_tools() -> Result<Value, String> {
    call("tools.install", json!({})).await
}

#[tauri::command]
fn start_at_login() -> bool {
    veltic_hostd::service::is_installed()
}

#[tauri::command]
fn set_start_at_login(enabled: bool) -> Result<String, String> {
    let paths = paths()?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    if enabled {
        // The service entry must point at hostd, and inside the app bundle
        // hostd sits right beside this executable.
        veltic_hostd::service::install(&exe, &paths).map_err(|e| e.0)
    } else {
        veltic_hostd::service::uninstall(&paths).map_err(|e| e.0)
    }
}

#[tauri::command]
fn open_folder(path: String) -> Result<(), String> {
    let folder = checked_workspace_path(&path)?;
    open_path(&folder)
}

#[tauri::command]
fn open_data_folder() -> Result<(), String> {
    let paths = paths()?;
    open_path(&paths.data_dir)
}

fn open_path(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut command = std::process::Command::new("/usr/bin/open");
    #[cfg(target_os = "windows")]
    let mut command = std::process::Command::new("explorer");
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("xdg-open");
    command
        .arg(path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("opening {}: {e}", path.display()))
}

#[tauri::command]
fn open_in_xcode(path: String) -> Result<(), String> {
    let folder = checked_workspace_path(&path)?;
    let target = xcode_target(&folder).ok_or_else(|| {
        "no .xcodeproj, .xcworkspace or Package.swift in this workspace".to_string()
    })?;
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg("-a")
            .arg("Xcode")
            .arg(&target)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("opening Xcode: {e}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = target;
        Err("Xcode is only available on a Mac".to_string())
    }
}

#[tauri::command]
fn open_terminal(path: String) -> Result<(), String> {
    let folder = checked_workspace_path(&path)?;
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("/usr/bin/open")
            .arg("-a")
            .arg("Terminal")
            .arg(&folder)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("opening Terminal: {e}"))
    }
    #[cfg(target_os = "linux")]
    {
        let candidates: Vec<String> = std::env::var("TERMINAL")
            .ok()
            .into_iter()
            .chain(
                [
                    "x-terminal-emulator",
                    "gnome-terminal",
                    "konsole",
                    "xfce4-terminal",
                    "xterm",
                ]
                .map(String::from),
            )
            .collect();
        for candidate in candidates {
            let mut command = std::process::Command::new(&candidate);
            command.current_dir(&folder);
            if candidate.contains("gnome-terminal") || candidate.contains("xfce4") {
                command.arg(format!("--working-directory={}", folder.display()));
            }
            if command
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .is_ok()
            {
                return Ok(());
            }
        }
        Err("no terminal emulator found".to_string())
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "Veltic workspace", "/D"])
            .arg(&folder)
            .arg("cmd.exe")
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("opening a terminal: {e}"))
    }
}

/* ---------- tray and window ---------- */

fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn tray_menu(
    app: &AppHandle,
    headline: &str,
    paused: Option<bool>,
) -> tauri::Result<Menu<tauri::Wry>> {
    let status = MenuItem::with_id(app, "status", headline, false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open Veltic Host", true, None::<&str>)?;
    let toggle_label = match paused {
        Some(true) => "Resume hosting",
        Some(false) => "Pause hosting",
        None => "Pause hosting",
    };
    let toggle = MenuItem::with_id(
        app,
        "toggle-pause",
        toggle_label,
        paused.is_some(),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", "Quit Veltic Host app", true, None::<&str>)?;
    let note = MenuItem::with_id(
        app,
        "note",
        "Quitting this app does not stop hosting",
        false,
        None::<&str>,
    )?;
    Menu::with_items(
        app,
        &[
            &status,
            &PredefinedMenuItem::separator(app)?,
            &open,
            &toggle,
            &PredefinedMenuItem::separator(app)?,
            &note,
            &quit,
        ],
    )
}

fn spawn_tray_refresh(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let (headline, paused) = match call("status", json!({})).await {
                Ok(value) => {
                    let info: Result<veltic_hostd::control::StatusInfo, _> =
                        serde_json::from_value(value);
                    match info {
                        Ok(info) => {
                            let running = info
                                .workspaces
                                .iter()
                                .filter(|w| {
                                    w.state == veltic_host_protocol::WorkspaceState::Running
                                })
                                .count();
                            let headline = if !info.paired {
                                "Not paired yet".to_string()
                            } else if info.paused {
                                "Hosting paused".to_string()
                            } else if info.connection == "online" {
                                format!(
                                    "Hosting · {running} workspace{}",
                                    if running == 1 { "" } else { "s" }
                                )
                            } else if info.connection == "removed" {
                                "Removed by the server".to_string()
                            } else {
                                "Offline, reconnecting".to_string()
                            };
                            (headline, Some(info.paused))
                        }
                        Err(_) => ("Veltic Host".to_string(), None),
                    }
                }
                Err(_) => ("Daemon not running".to_string(), None),
            };
            if let Some(tray) = app.tray_by_id("main") {
                if let Ok(menu) = tray_menu(&app, &headline, paused) {
                    let _ = tray.set_menu(Some(menu));
                }
            }
            tokio::time::sleep(Duration::from_secs(5)).await;
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let menu = tray_menu(app.handle(), "Veltic Host", None)?;
            let mut builder = TrayIconBuilder::with_id("main")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("Veltic Host")
                .on_menu_event(|app, event| match event.id().as_ref() {
                    "open" => show_window(app),
                    "toggle-pause" => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let paused = call("status", json!({}))
                                .await
                                .ok()
                                .and_then(|v| v.get("paused").and_then(|p| p.as_bool()))
                                .unwrap_or(false);
                            let _ = call(if paused { "resume" } else { "pause" }, json!({})).await;
                            let _ = app;
                        });
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_window(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon().cloned() {
                builder = builder.icon(icon);
            }
            builder.build(app)?;

            spawn_tray_refresh(app.handle().clone());
            // First launch shows the window so pairing is discoverable.
            show_window(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Closing the window keeps the tray app, and hosting runs
                // in the daemon either way.
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            status,
            pair,
            unpair,
            pause,
            resume,
            logs,
            doctor,
            install_tools,
            start_at_login,
            set_start_at_login,
            open_folder,
            open_data_folder,
            open_in_xcode,
            open_terminal,
        ])
        .run(tauri::generate_context!())
        .expect("running the Veltic Host app");
}
