//! `veltic-host`: the command line for Veltic Host. Everything except `run`,
//! `doctor` and `service` talks to the daemon over its control socket, so
//! there is exactly one place that owns the connection and the workspaces.

use clap::{Parser, Subcommand};
use serde_json::{json, Value};
use std::path::PathBuf;
use veltic_hostd::config::Config;
use veltic_hostd::control::{self, StatusInfo};
use veltic_hostd::paths::Paths;
use veltic_hostd::{HostdOptions, VERSION};

#[derive(Parser)]
#[command(name = "veltic-host", version = VERSION, about = "Run your Veltic workspaces on this device")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Pair this device with a Veltic server using a code from the web app.
    Pair {
        /// The HTTPS app origin, or a local device listener's host:port.
        #[arg(long)]
        server: String,
        #[arg(long)]
        code: String,
        #[arg(long)]
        name: Option<String>,
    },
    /// Remove this device's pairing (workspace folders stay).
    Unpair,
    /// Show the daemon, connection and workspace state.
    Status {
        #[arg(long)]
        json: bool,
    },
    /// Pause hosting: stop every workspace here until resumed.
    Pause,
    /// Resume hosting after a pause.
    Resume,
    /// Print the tail of the daemon log, or one workspace's agentd log.
    Logs {
        #[arg(long)]
        workspace: Option<String>,
        #[arg(long, default_value_t = 200)]
        lines: u64,
    },
    /// Check Node, git, Xcode, simulators, tools, keychain and the server.
    Doctor {
        #[arg(long)]
        json: bool,
    },
    /// Start-at-login for the daemon (LaunchAgent, systemd user unit, startup entry).
    Service {
        #[command(subcommand)]
        action: ServiceAction,
    },
    /// The pinned simulator helper tools (AXe, serve-sim) on a Mac.
    Tools {
        #[command(subcommand)]
        action: ToolsAction,
    },
    /// Run the daemon in the foreground (development, or a service wrapper).
    Run,
}

#[derive(Subcommand)]
enum ServiceAction {
    Install,
    Uninstall,
}

#[derive(Subcommand)]
enum ToolsAction {
    Install,
    Status,
}

#[tokio::main]
async fn main() {
    let cli = Cli::parse();
    if let Err(error) = run(cli).await {
        eprintln!("veltic-host: {error}");
        std::process::exit(1);
    }
}

fn paths() -> veltic_hostd::Result<Paths> {
    Paths::resolve(&HostdOptions::from_env())
}

async fn run(cli: Cli) -> veltic_hostd::Result<()> {
    match cli.command {
        Command::Run => veltic_hostd::run_daemon(HostdOptions::from_env()).await,
        Command::Pair { server, code, name } => pair(server, code, name).await,
        Command::Unpair => {
            let paths = paths()?;
            match control::call(&paths, "unpair", json!({})).await {
                Ok(_) => println!("Unpaired. Workspace folders were kept."),
                Err(_) => {
                    let mut config = Config::load(&paths);
                    veltic_hostd::enroll::unpair(&paths, &mut config)?;
                    println!(
                        "Unpaired (the daemon was not running, removed the stored token directly)."
                    );
                }
            }
            Ok(())
        }
        Command::Status { json: as_json } => status(as_json).await,
        Command::Pause => {
            let paths = paths()?;
            control::call(&paths, "pause", json!({})).await?;
            println!("Hosting paused. Workspaces on this device are stopped until you resume.");
            Ok(())
        }
        Command::Resume => {
            let paths = paths()?;
            control::call(&paths, "resume", json!({})).await?;
            println!("Hosting resumed.");
            Ok(())
        }
        Command::Logs { workspace, lines } => {
            let paths = paths()?;
            let params = match &workspace {
                Some(workspace) => json!({ "workspaceId": workspace, "lines": lines }),
                None => json!({ "lines": lines }),
            };
            match control::call(&paths, "logs", params).await {
                Ok(result) => {
                    println!(
                        "{}",
                        result.get("text").and_then(|v| v.as_str()).unwrap_or("")
                    );
                    Ok(())
                }
                Err(_) => {
                    // Logs are plain files, so read them even with no daemon.
                    let path = match &workspace {
                        Some(workspace) => paths.workspace_log(workspace),
                        None => paths.logs_dir.join("hostd.log"),
                    };
                    println!(
                        "{}",
                        veltic_hostd::workspaces::log_tail(&path, lines as usize)
                    );
                    Ok(())
                }
            }
        }
        Command::Doctor { json: as_json } => doctor(as_json).await,
        Command::Service { action } => {
            let paths = paths()?;
            paths.ensure()?;
            let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("veltic-host"));
            let message = match action {
                ServiceAction::Install => veltic_hostd::service::install(&exe, &paths)?,
                ServiceAction::Uninstall => veltic_hostd::service::uninstall(&paths)?,
            };
            println!("{message}");
            Ok(())
        }
        Command::Tools { action } => {
            let paths = paths()?;
            paths.ensure()?;
            match action {
                ToolsAction::Install => {
                    match control::call(&paths, "tools.install", json!({})).await {
                        Ok(result) => print_tool_lines(&result),
                        Err(_) => {
                            for line in veltic_hostd::tools::install_all(&paths).await? {
                                println!("{line}");
                            }
                        }
                    }
                }
                ToolsAction::Status => {
                    for line in veltic_hostd::tools::status_lines(&paths) {
                        println!("{line}");
                    }
                }
            }
            Ok(())
        }
    }
}

fn print_tool_lines(result: &Value) {
    if let Some(lines) = result.get("lines").and_then(|v| v.as_array()) {
        for line in lines {
            println!("{}", line.as_str().unwrap_or_default());
        }
    }
}

async fn pair(server: String, code: String, name: Option<String>) -> veltic_hostd::Result<()> {
    let paths = paths()?;
    paths.ensure()?;
    let params = json!({ "server": server, "code": code, "name": name });
    match control::call(&paths, "pair", params).await {
        Ok(result) => {
            let owner = result
                .get("ownerName")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let account = result
                .get("accountName")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let host_id = result.get("hostId").and_then(|v| v.as_str()).unwrap_or("");
            println!("Paired with {server} as host {host_id} for {owner} ({account}).");
            Ok(())
        }
        Err(daemon_error) => {
            // Enrollment is plain HTTPS, so pairing works before the daemon
            // (or its service) is running. Anything that is not
            // "daemon is not running" comes from enroll itself.
            if !daemon_error.0.contains("not running") {
                return Err(daemon_error);
            }
            let mut config = Config::load(&paths);
            let paired =
                veltic_hostd::enroll::pair(&paths, &mut config, &server, &code, name).await?;
            println!(
                "Paired with {server} as host {} for {} ({}). Token stored: {}.",
                paired.host_id,
                paired.owner_name,
                paired.account_name,
                match paired.token_storage {
                    veltic_hostd::config::TokenStorage::Keychain => "OS keychain",
                    veltic_hostd::config::TokenStorage::File =>
                        "0600 token file (no keychain available)",
                    veltic_hostd::config::TokenStorage::None => "nowhere",
                }
            );
            println!("Start hosting with: veltic-host service install   (or veltic-host run in the foreground)");
            Ok(())
        }
    }
}

async fn status(as_json: bool) -> veltic_hostd::Result<()> {
    let paths = paths()?;
    match control::call(&paths, "status", json!({})).await {
        Ok(result) => {
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&result).unwrap_or_default()
                );
                return Ok(());
            }
            let status: StatusInfo =
                serde_json::from_value(result).map_err(|e| veltic_hostd::Error(e.to_string()))?;
            print_status(&status, true);
            Ok(())
        }
        Err(_) => {
            let config = Config::load(&paths);
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "daemon": "not running",
                        "paired": config.paired(),
                        "hostId": config.host_id,
                        "serverUrl": config.server_url,
                        "paused": config.paused,
                    }))
                    .unwrap_or_default()
                );
                return Ok(());
            }
            println!("Veltic Host {VERSION}: the daemon is not running.");
            match (&config.server_url, &config.host_id) {
                (Some(server), Some(host_id)) => {
                    println!(
                        "Paired with {server} as host {host_id}{}.",
                        if config.paused {
                            " (hosting paused)"
                        } else {
                            ""
                        }
                    );
                }
                _ => println!("Not paired yet: veltic-host pair --server <url> --code XXXX-XXXX"),
            }
            println!("Start it with: veltic-host run   (or install the service: veltic-host service install)");
            Ok(())
        }
    }
}

fn print_status(status: &StatusInfo, daemon_running: bool) {
    let name = status.name.as_deref().unwrap_or("This device");
    println!("Veltic Host {} on {name}", status.version);
    if !daemon_running {
        println!("Daemon: not running");
    }
    match (&status.server_url, &status.owner_name) {
        (Some(server), Some(owner)) => {
            println!(
                "Server: {server} (for {owner}{})",
                status
                    .account_name
                    .as_ref()
                    .map(|a| format!(", {a}"))
                    .unwrap_or_default()
            );
        }
        (Some(server), None) => println!("Server: {server}"),
        _ => println!("Server: not paired yet"),
    }
    let connection = match status.connection.as_str() {
        "online" => "connected",
        "connecting" => "connecting",
        "offline" => "offline, will reconnect",
        "removed" => "removed by the server (workspaces stopped, folders kept; pair again to host)",
        "replaced" => {
            "another veltic-hostd instance is connected as this host, this one is standing down"
        }
        "tooOld" => "this hostd is too old for the server, update Veltic Host",
        "unpaired" => "not paired",
        other => other,
    };
    println!(
        "Connection: {connection}{}",
        if status.paused {
            ", hosting paused"
        } else {
            ""
        }
    );
    if let Some(readings) = &status.readings {
        println!(
            "Device: CPU {:.0}% (Veltic {:.0}%), memory {} of {} MB (Veltic {} MB), disk {:.1} of {:.1} GB free (Veltic {:.1} GB)",
            readings.cpu.used_percent,
            readings.cpu.veltic_percent,
            readings.memory.used_mb,
            readings.memory.total_mb,
            readings.memory.veltic_mb,
            readings.disk.free_gb,
            readings.disk.total_gb,
            readings.disk.veltic_gb,
        );
    }
    if status.workspaces.is_empty() {
        println!("Workspaces: none on this device");
    } else {
        println!("Workspaces:");
        for workspace in &status.workspaces {
            let state = match workspace.state {
                veltic_host_protocol::WorkspaceState::Starting => "starting",
                veltic_host_protocol::WorkspaceState::Running => "running",
                veltic_host_protocol::WorkspaceState::Stopped => "stopped",
                veltic_host_protocol::WorkspaceState::Failed => "failed",
            };
            let error = workspace
                .error
                .as_ref()
                .map(|e| format!(" ({e})"))
                .unwrap_or_default();
            println!(
                "  {} {state} at {}{error}",
                workspace.workspace_id, workspace.path
            );
        }
    }
}

async fn doctor(as_json: bool) -> veltic_hostd::Result<()> {
    let paths = paths()?;
    // Prefer the daemon's view (it checks the same config it runs with), but
    // doctor must work when the daemon is the thing that is broken.
    let checks: Vec<veltic_hostd::doctor::Check> =
        match control::call(&paths, "doctor", json!({})).await {
            Ok(result) => serde_json::from_value(result).unwrap_or_default(),
            Err(_) => {
                let config = Config::load(&paths);
                veltic_hostd::doctor::run(&paths, &config).await
            }
        };
    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&checks).unwrap_or_default()
        );
        return Ok(());
    }
    let mut problems = 0;
    for check in &checks {
        let mark = match check.status {
            veltic_hostd::doctor::CheckStatus::Ok => "ok  ",
            veltic_hostd::doctor::CheckStatus::Info => "    ",
            veltic_hostd::doctor::CheckStatus::Warn => {
                problems += 1;
                "warn"
            }
            veltic_hostd::doctor::CheckStatus::Fail => {
                problems += 1;
                "FAIL"
            }
        };
        println!("[{mark}] {}: {}", check.name, check.detail);
    }
    if problems > 0 {
        println!("\n{problems} thing(s) need attention before agents can run their best here.");
    } else {
        println!("\nEverything Veltic Host needs is in place.");
    }
    Ok(())
}
