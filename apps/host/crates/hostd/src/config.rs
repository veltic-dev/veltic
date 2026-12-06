//! The daemon's own state: a small JSON config (server, host id, paused) and
//! the device token. The token lives in the OS keychain through
//! `keyring-core` (Apple Keychain, Secret Service, Credential Manager). When
//! no keychain is available, for example a headless Linux session without a
//! D-Bus Secret Service, it falls back to a 0600 file in the data dir, and
//! `token_storage` says which one is in use so `doctor` can be honest.

use crate::{err, paths::Paths, Error, Result};
use serde::{Deserialize, Serialize};
use std::sync::Once;

pub const KEYRING_SERVICE: &str = "dev.veltic.host";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub server_url: Option<String>,
    pub host_id: Option<String>,
    pub name: Option<String>,
    pub owner_name: Option<String>,
    pub account_name: Option<String>,
    pub paused: bool,
}

impl Config {
    pub fn load(paths: &Paths) -> Config {
        match std::fs::read_to_string(paths.config_file()) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
                crate::log::line(&format!("config file unreadable, starting fresh: {e}"));
                Config::default()
            }),
            Err(_) => Config::default(),
        }
    }

    pub fn save(&self, paths: &Paths) -> Result<()> {
        let text = serde_json::to_string_pretty(self)?;
        let tmp = paths.config_file().with_extension("json.tmp");
        std::fs::write(&tmp, text)?;
        std::fs::rename(&tmp, paths.config_file())?;
        Ok(())
    }

    pub fn paired(&self) -> bool {
        self.host_id.is_some() && self.server_url.is_some()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TokenStorage {
    Keychain,
    File,
    None,
}

static KEYRING_ONCE: Once = Once::new();
static KEYRING_OK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Registers the platform credential store once. Returns false when the
/// store cannot even be constructed, in which case the file fallback is used.
fn keyring_ready() -> bool {
    KEYRING_ONCE.call_once(|| {
        let registered = register_platform_store();
        KEYRING_OK.store(registered, std::sync::atomic::Ordering::Relaxed);
    });
    KEYRING_OK.load(std::sync::atomic::Ordering::Relaxed)
}

#[cfg(target_os = "macos")]
fn register_platform_store() -> bool {
    match apple_native_keyring_store::keychain::Store::new() {
        Ok(store) => {
            keyring_core::set_default_store(store);
            true
        }
        Err(e) => {
            crate::log::line(&format!(
                "Apple Keychain unavailable, using the token file: {e}"
            ));
            false
        }
    }
}

#[cfg(target_os = "linux")]
fn register_platform_store() -> bool {
    match dbus_secret_service_keyring_store::Store::new() {
        Ok(store) => {
            keyring_core::set_default_store(store);
            true
        }
        Err(e) => {
            crate::log::line(&format!(
                "Secret Service unavailable, using the token file: {e}"
            ));
            false
        }
    }
}

#[cfg(target_os = "windows")]
fn register_platform_store() -> bool {
    match windows_native_keyring_store::Store::new() {
        Ok(store) => {
            keyring_core::set_default_store(store);
            true
        }
        Err(e) => {
            crate::log::line(&format!(
                "Credential Manager unavailable, using the token file: {e}"
            ));
            false
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
fn register_platform_store() -> bool {
    false
}

fn keyring_entry(host_id: &str) -> Result<keyring_core::Entry> {
    if !keyring_ready() {
        return err("no keychain store available");
    }
    keyring_core::Entry::new(KEYRING_SERVICE, host_id).map_err(|e| Error(e.to_string()))
}

fn write_token_file(paths: &Paths, token: &str) -> Result<()> {
    std::fs::write(paths.token_file(), token)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(paths.token_file(), std::fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

/// Stores the token in the keychain, falling back to the 0600 file. Returns
/// where it landed.
pub fn store_token(paths: &Paths, host_id: &str, token: &str) -> Result<TokenStorage> {
    match keyring_entry(host_id)
        .and_then(|entry| entry.set_password(token).map_err(|e| Error(e.to_string())))
    {
        Ok(()) => {
            let _ = std::fs::remove_file(paths.token_file());
            Ok(TokenStorage::Keychain)
        }
        Err(e) => {
            crate::log::line(&format!(
                "could not store the token in the keychain, using a 0600 file: {e}"
            ));
            write_token_file(paths, token)?;
            Ok(TokenStorage::File)
        }
    }
}

pub fn load_token(paths: &Paths, host_id: &str) -> Option<String> {
    if keyring_ready() {
        if let Ok(entry) = keyring_core::Entry::new(KEYRING_SERVICE, host_id) {
            if let Ok(token) = entry.get_password() {
                if !token.is_empty() {
                    return Some(token);
                }
            }
        }
    }
    match std::fs::read_to_string(paths.token_file()) {
        Ok(text) => {
            let token = text.trim().to_string();
            if token.is_empty() {
                None
            } else {
                Some(token)
            }
        }
        Err(_) => None,
    }
}

pub fn delete_token(paths: &Paths, host_id: &str) {
    if keyring_ready() {
        if let Ok(entry) = keyring_core::Entry::new(KEYRING_SERVICE, host_id) {
            let _ = entry.delete_credential();
        }
    }
    let _ = std::fs::remove_file(paths.token_file());
}

pub fn token_storage(paths: &Paths, host_id: &str) -> TokenStorage {
    if keyring_ready() {
        if let Ok(entry) = keyring_core::Entry::new(KEYRING_SERVICE, host_id) {
            if entry.get_password().map(|t| !t.is_empty()).unwrap_or(false) {
                return TokenStorage::Keychain;
            }
        }
    }
    if paths.token_file().exists() {
        TokenStorage::File
    } else {
        TokenStorage::None
    }
}
