//! The daemon binary. All logic lives in the library so the CLI's `run`
//! command and tests can reach it directly.

#[tokio::main]
async fn main() {
    if let Err(error) = veltic_hostd::run_daemon(veltic_hostd::HostdOptions::from_env()).await {
        eprintln!("veltic-hostd: {error}");
        std::process::exit(1);
    }
}
