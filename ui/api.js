// Every Tauri backend call in one place. Command names + arg casing must
// match the #[tauri::command] fns in src-tauri/src/main.rs (camelCase JS
// args auto-convert to snake_case Rust parameters).

const { invoke } = window.__TAURI__.core;

export const api = {
  vaultState: () => invoke('vault_state'),
  setup: (password) => invoke('setup', { password }),
  unlock: (password) => invoke('unlock', { password }),
  lock: () => invoke('lock'),
  reset: () => invoke('reset'),
  changePassword: (old, newPin) => invoke('change_password', { old, new: newPin }),
  addProject: (name) => invoke('add_project', { name }),
  renameProject: (id, name) => invoke('rename_project', { id, name }),
  removeProject: (id) => invoke('remove_project', { id }),
  addVar: (projectId, key, value, secret) => invoke('add_var', { projectId, key, value, secret }),
  removeVar: (projectId, key) => invoke('remove_var', { projectId, key }),
  importVars: (projectId, vars) => invoke('import_vars', { projectId, vars }),
  readEnvFile: (path) => invoke('read_env_file', { path }),
  fileExists: (path) => invoke('file_exists', { path }),
  exportEnv: (path, projectId, keys, merge) => invoke('export_env', { path, projectId, keys, merge }),
  exportBackup: (path, password) => invoke('export_backup', { path, password }),
  importBackup: (path, password) => invoke('import_backup', { path, password }),
};
