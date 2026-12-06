//! One log file, appended to, plus stderr. Deliberately small: hostd's log is
//! for the device owner (the tray and `veltic-host logs` show its tail), not
//! a telemetry pipeline. Never log tokens.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

static FILE: Mutex<Option<File>> = Mutex::new(None);

pub fn init(path: PathBuf) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(file) = OpenOptions::new().create(true).append(true).open(&path) {
        *FILE.lock().unwrap_or_else(|p| p.into_inner()) = Some(file);
    }
}

pub fn line(message: &str) {
    let text = format!("[{}] hostd: {message}", crate::timefmt::now_rfc3339());
    eprintln!("{text}");
    if let Some(file) = FILE.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
        let _ = writeln!(file, "{text}");
        let _ = file.flush();
    }
}
