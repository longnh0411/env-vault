#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::Serialize;
use tauri::{Manager, State};

use envvault_core::env_file::{format_env, merge_env, parse_env_file};
use envvault_core::store::{StoreError, VaultState, VaultStore};
use envvault_core::vault::{effective_vars, EnvProject, EnvVar, VaultPayload};

type CmdResult<T> = Result<T, String>;

fn fail(e: StoreError) -> String {
    e.to_string()
}

struct AppState {
    store: Mutex<VaultStore>,
}

fn lock_store<'a>(state: &'a State<'a, AppState>) -> MutexGuard<'a, VaultStore> {
    state.store.lock().expect("vault mutex poisoned")
}

/// Per-machine 256-bit key kept in the OS keychain (libsecret / Windows
/// Credential Manager). Generated on first use. The vault file alone is
/// therefore useless without this machine's keychain entry.
///
/// `create = true` generates and stores a new key when the keychain has none
/// (first setup / backup restore). `create = false` (unlock) never invents a
/// key: a missing entry means this machine's key is gone, and generating a
/// fresh one would only turn that into a misleading "wrong password".
fn device_key(create: bool) -> Result<Option<[u8; 32]>, String> {
    let entry = keyring::Entry::new("com.longnh94.envvault", "device-key")
        .map_err(|e| format!("Không truy cập được keychain: {e}"))?;
    let hex_str = match entry.get_password() {
        Ok(pw) => pw,
        Err(keyring::Error::NoEntry) if create => {
            let generated = hex::encode(envvault_core::random_bytes(32));
            entry
                .set_password(&generated)
                .map_err(|e| format!("Không ghi được key vào keychain: {e}"))?;
            generated
        }
        Err(keyring::Error::NoEntry) => return Ok(None),
        Err(e) => return Err(format!("Không đọc được key từ keychain: {e}")),
    };
    // On Linux an entry may only live in the in-memory keyutils cache (e.g. it
    // was created by an older build that used `linux-native` alone). Write it
    // back so the persistent secret-service copy exists before the next reboot.
    #[cfg(target_os = "linux")]
    let _ = entry.set_password(&hex_str);

    let bytes = hex::decode(hex_str.trim()).map_err(|_| "Key trong keychain bị hỏng.".to_string())?;
    let key: [u8; 32] = bytes
        .try_into()
        .map_err(|_| "Key trong keychain sai độ dài.".to_string())?;
    Ok(Some(key))
}

fn payload_of(store: &VaultStore) -> CmdResult<VaultPayload> {
    Ok(store.payload().map_err(fail)?.clone())
}

#[tauri::command]
fn vault_state(state: State<'_, AppState>) -> CmdResult<VaultState> {
    lock_store(&state).load().map_err(fail)
}

#[tauri::command]
fn setup(state: State<'_, AppState>, password: String) -> CmdResult<VaultPayload> {
    let dk = device_key(true)?;
    let mut store = lock_store(&state);
    store.set_device_key(dk);
    store.setup(&password).map_err(fail)
}

#[tauri::command]
async fn unlock(state: State<'_, AppState>, password: String) -> CmdResult<VaultPayload> {
    let dk = match device_key(false) {
        Ok(dk) => dk,
        Err(e) => return Err(e),
    };
    let result = {
        let mut store = lock_store(&state);
        store.set_device_key(dk);
        store.unlock(&password)
    };
    if result.is_err() {
        // same brute-force slowdown as the extension (max 2s)
        let attempts = lock_store(&state).failed_attempts();
        let delay = attempts.saturating_mul(500).min(2000);
        std::thread::sleep(Duration::from_millis(delay as u64));
    }
    result.map_err(fail)
}

#[tauri::command]
fn export_backup(state: State<'_, AppState>, path: String, password: String) -> CmdResult<String> {
    let store = lock_store(&state);
    store.export_backup(&password, Path::new(&path)).map_err(fail)?;
    Ok(path)
}

#[tauri::command]
async fn import_backup(state: State<'_, AppState>, path: String, password: String) -> CmdResult<VaultPayload> {
    let dk = match device_key(true) {
        Ok(dk) => dk,
        Err(e) => return Err(e),
    };
    let mut store = lock_store(&state);
    store.set_device_key(dk);
    store.import_backup(Path::new(&path), &password).map_err(fail)
}

#[tauri::command]
fn lock(state: State<'_, AppState>) {
    lock_store(&state).lock();
}

#[tauri::command]
fn reset(state: State<'_, AppState>) {
    lock_store(&state).reset();
}

#[tauri::command]
fn change_password(state: State<'_, AppState>, old: String, new: String) -> CmdResult<VaultPayload> {
    let pin_ok = new.len() == 6 && new.bytes().all(|b| b.is_ascii_digit());
    if !pin_ok {
        return Err("Mật khẩu mới phải gồm đúng 6 chữ số.".into());
    }
    let mut store = lock_store(&state);
    store.change_password(&old, &new).map_err(fail)
}

#[derive(Serialize)]
struct NewProject {
    project: EnvProject,
    payload: VaultPayload,
}

#[tauri::command]
fn add_project(state: State<'_, AppState>, name: String) -> CmdResult<NewProject> {
    let mut store = lock_store(&state);
    let project = store.add_project(&name).map_err(fail)?;
    Ok(NewProject {
        project,
        payload: payload_of(&store)?,
    })
}

#[tauri::command]
fn rename_project(state: State<'_, AppState>, id: String, name: String) -> CmdResult<VaultPayload> {
    let mut store = lock_store(&state);
    store.rename_project(&id, &name).map_err(fail)?;
    payload_of(&store)
}

#[tauri::command]
fn remove_project(state: State<'_, AppState>, id: String) -> CmdResult<VaultPayload> {
    let mut store = lock_store(&state);
    store.remove_project(&id).map_err(fail)?;
    payload_of(&store)
}

#[tauri::command]
fn add_group(state: State<'_, AppState>, project_id: String, name: String, note: Option<String>) -> CmdResult<VaultPayload> {
    let mut store = lock_store(&state);
    store.add_group(&project_id, &name, note).map_err(fail)?;
    payload_of(&store)
}

#[tauri::command]
fn update_group(state: State<'_, AppState>, project_id: String, old_name: String, new_name: String, note: Option<String>) -> CmdResult<VaultPayload> {
    let mut store = lock_store(&state);
    store.update_group(&project_id, &old_name, &new_name, note).map_err(fail)?;
    payload_of(&store)
}

#[tauri::command]
fn add_var(
    state: State<'_, AppState>,
    project_id: String,
    key: String,
    value: String,
    secret: bool,
    group: Option<String>,
) -> CmdResult<VaultPayload> {
    let mut store = lock_store(&state);
    store
        .add_var(&project_id, &key, &value, secret, group)
        .map_err(fail)?;
    payload_of(&store)
}

#[tauri::command]
fn remove_var(
    state: State<'_, AppState>,
    project_id: String,
    key: String,
) -> CmdResult<VaultPayload> {
    let mut store = lock_store(&state);
    store.remove_var(&project_id, &key).map_err(fail)?;
    payload_of(&store)
}

#[derive(Serialize)]
struct ImportResult {
    imported: usize,
    payload: VaultPayload,
}

#[tauri::command]
fn import_vars(
    state: State<'_, AppState>,
    project_id: String,
    vars: Vec<EnvVar>,
) -> CmdResult<ImportResult> {
    let mut store = lock_store(&state);
    let imported = store.import_vars(&project_id, &vars).map_err(fail)?;
    Ok(ImportResult {
        imported,
        payload: payload_of(&store)?,
    })
}

#[tauri::command]
fn read_env_file(path: String) -> CmdResult<Vec<EnvVar>> {
    let text = std::fs::read_to_string(&path).map_err(|e| format!("Không đọc được file: {e}"))?;
    // imported values are masked by default; untick "bí mật" per var if needed
    Ok(parse_env_file(&text)
        .into_iter()
        .map(|v| EnvVar { secret: true, ..v })
        .collect())
}

#[tauri::command]
fn file_exists(path: String) -> bool {
    Path::new(&path).exists()
}

#[tauri::command]
fn export_env(
    state: State<'_, AppState>,
    path: String,
    project_id: String,
    keys: Vec<String>,
    merge: bool,
) -> CmdResult<String> {
    let store = lock_store(&state);
    let payload = store.payload().map_err(fail)?;
    let Some(project) = payload.projects.iter().find(|p| p.id == project_id) else {
        return Err("Không tìm thấy dự án.".into());
    };
    let selected: Vec<EnvVar> = effective_vars(project, payload)
        .iter()
        .filter(|v| keys.contains(&v.key))
        .cloned()
        .collect();
    if selected.is_empty() {
        return Err("Hãy chọn ít nhất một biến.".into());
    }
    let content = if merge {
        let existing =
            std::fs::read_to_string(&path).map_err(|e| format!("Không đọc được file: {e}"))?;
        merge_env(&existing, &selected)
    } else {
        format_env(&selected)
    };
    std::fs::write(&path, content).map_err(|e| format!("Không ghi được file: {e}"))?;
    Ok(path)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            app.manage(AppState {
                store: Mutex::new(VaultStore::new(dir)),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            vault_state, setup, unlock, lock, reset, change_password,
            export_backup, import_backup,
            add_project, rename_project, remove_project,
            add_group, update_group,
            add_var, remove_var, import_vars,
            read_env_file, file_exists, export_env,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Env Vault");
}
