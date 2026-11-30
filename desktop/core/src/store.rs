//! Vault storage — port of the extension's `vaultStore.ts`.
//! Same on-disk format, atomic write, 0600 perms on Unix.

use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

use serde::Serialize;
use zeroize::Zeroize;

use crate::vault::{self, EnvProject, EnvVar, VaultError, VaultFile, VaultPayload, SHARED_ID};

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum VaultState {
    Setup,
    Locked,
    Unlocked { payload: VaultPayload },
}

#[derive(Debug)]
pub enum StoreError {
    Vault(VaultError),
    Io(std::io::Error),
    AlreadyExists,
    Locked,
    Protected,
    Corrupt(String),
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StoreError::Vault(e) => write!(f, "{e}"),
            StoreError::Io(e) => write!(f, "{e}"),
            StoreError::AlreadyExists => write!(f, "Đã tồn tại kho; hãy mở khóa thay vì tạo mới."),
            StoreError::Locked => write!(f, "Kho đã bị khóa."),
            StoreError::Protected => write!(f, "Khu Dùng chung không thể đổi tên hoặc xóa."),
            StoreError::Corrupt(what) => write!(f, "File kho không đọc được: {what}"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<VaultError> for StoreError {
    fn from(e: VaultError) -> Self {
        StoreError::Vault(e)
    }
}

pub struct VaultStore {
    dir: PathBuf,
    file: Option<VaultFile>,
    key: Option<[u8; 32]>,
    payload: Option<VaultPayload>,
    failed_attempts: u32,
}

impl VaultStore {
    pub fn new(dir: PathBuf) -> Self {
        VaultStore {
            dir,
            file: None,
            key: None,
            payload: None,
            failed_attempts: 0,
        }
    }

    pub fn file_path(&self) -> PathBuf {
        self.dir.join("vault.json")
    }

    pub fn load(&mut self) -> Result<VaultState, StoreError> {
        if let Some(payload) = self.payload.clone() {
            return Ok(VaultState::Unlocked { payload });
        }
        if !self.file_path().exists() {
            return Ok(VaultState::Setup);
        }
        // A present but unreadable vault must never be treated as "no vault":
        // setup would overwrite it and destroy the user's data.
        let raw = fs::read_to_string(self.file_path()).map_err(StoreError::Io)?;
        let file: VaultFile =
            serde_json::from_str(&raw).map_err(|e| StoreError::Corrupt(e.to_string()))?;
        self.file = Some(file);
        Ok(VaultState::Locked)
    }

    pub fn setup(&mut self, password: &str) -> Result<VaultPayload, StoreError> {
        if self.file_path().exists() {
            return Err(StoreError::AlreadyExists);
        }
        let kdf = vault::new_kdf();
        let key = vault::derive_key(password, &kdf)?;
        let mut payload = vault::empty_vault();
        payload.projects.insert(0, vault::shared_project());
        let file = vault::seal_with_key(&key, &payload, &kdf)?;
        self.file = Some(file);
        self.key = Some(key);
        self.payload = Some(payload.clone());
        self.write_file(self.file.as_ref().expect("just set"))?;
        Ok(payload)
    }

    pub fn unlock(&mut self, password: &str) -> Result<VaultPayload, StoreError> {
        let file = match &self.file {
            Some(f) => f.clone(),
            None => {
                let raw = fs::read_to_string(self.file_path()).map_err(StoreError::Io)?;
                serde_json::from_str(&raw).map_err(|e| StoreError::Corrupt(e.to_string()))?
            }
        };
        let mut key = vault::derive_key(password, &file.kdf)?;
        match vault::decrypt_with_key(&key, &file) {
            Ok(mut payload) => {
                // vaults created before the shared pool existed get it lazily
                if !payload.projects.iter().any(|p| p.id == SHARED_ID) {
                    payload.projects.insert(0, vault::shared_project());
                }
                self.file = Some(file);
                self.key = Some(key);
                self.payload = Some(payload.clone());
                self.failed_attempts = 0;
                Ok(payload)
            }
            Err(e) => {
                key.zeroize();
                if matches!(e, VaultError::WrongPassword) {
                    self.failed_attempts += 1;
                }
                Err(StoreError::Vault(e))
            }
        }
    }

    pub fn lock(&mut self) {
        if let Some(mut key) = self.key.take() {
            key.zeroize();
        }
        self.payload = None;
    }

    /// Re-encrypts the vault under a new password (fresh salt), keeping the payload.
    /// Requires the vault to be unlocked; the old password is verified first.
    pub fn change_password(&mut self, old_password: &str, new_password: &str) -> Result<VaultPayload, StoreError> {
        let kdf_old = self.file.as_ref().ok_or(StoreError::Locked)?.kdf.clone();
        let mut old_key = vault::derive_key(old_password, &kdf_old)?;
        let verified = self.key.as_ref().is_some_and(|k| k == &old_key);
        old_key.zeroize();
        if !verified {
            return Err(StoreError::Vault(VaultError::WrongPassword));
        }
        let payload = self.payload.as_ref().ok_or(StoreError::Locked)?.clone();
        let kdf = vault::new_kdf();
        let new_key = vault::derive_key(new_password, &kdf)?;
        let new_file = vault::seal_with_key(&new_key, &payload, &kdf)?;
        // write first: on failure the old password stays valid on disk and in memory
        self.write_file(&new_file)?;
        if let Some(mut k) = self.key.take() {
            k.zeroize();
        }
        self.key = Some(new_key);
        self.file = Some(new_file);
        Ok(payload)
    }

    pub fn reset(&mut self) {
        self.lock();
        self.file = None;
        let _ = fs::remove_file(self.file_path());
    }

    pub fn is_unlocked(&self) -> bool {
        self.payload.is_some()
    }

    pub fn failed_attempts(&self) -> u32 {
        self.failed_attempts
    }

    pub fn payload(&self) -> Result<&VaultPayload, StoreError> {
        self.payload.as_ref().ok_or(StoreError::Locked)
    }

    /// Mutates the payload and rewrites the encrypted file.
    fn update(&mut self, mutate: impl FnOnce(&mut VaultPayload)) -> Result<(), StoreError> {
        mutate(self.payload.as_mut().ok_or(StoreError::Locked)?);
        self.persist()
    }

    pub fn persist(&mut self) -> Result<(), StoreError> {
        let (Some(file), Some(key)) = (&self.file, &self.key) else {
            return Ok(());
        };
        let new_file = vault::seal_with_key(key, self.payload.as_ref().expect("key implies payload"), &file.kdf)?;
        self.write_file(&new_file)?;
        self.file = Some(new_file);
        Ok(())
    }

    fn write_file(&self, file: &VaultFile) -> Result<(), StoreError> {
        fs::create_dir_all(&self.dir).map_err(StoreError::Io)?;
        let path = self.file_path();
        let tmp = path.with_extension("json.tmp");
        let json = serde_json::to_string_pretty(file).map_err(|_| StoreError::Corrupt("serialize".into()))?;
        // shortcut: on Windows the file inherits default ACLs, 0600 is Unix-only, add ACL tightening if that matters
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let mut f = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .mode(0o600)
                .open(&tmp)
                .map_err(StoreError::Io)?;
            f.write_all(json.as_bytes()).map_err(StoreError::Io)?;
        }
        #[cfg(not(unix))]
        fs::write(&tmp, json).map_err(StoreError::Io)?;
        fs::rename(&tmp, &path).map_err(StoreError::Io)?;
        Ok(())
    }

    pub fn add_project(&mut self, name: &str) -> Result<EnvProject, StoreError> {
        let project = EnvProject {
            id: vault::new_id(),
            name: name.trim().to_string(),
            vars: Vec::new(),
            shared: false,
        };
        self.update(|p| p.projects.push(project.clone()))?;
        Ok(project)
    }

    pub fn rename_project(&mut self, id: &str, name: &str) -> Result<(), StoreError> {
        if id == SHARED_ID {
            return Err(StoreError::Protected);
        }
        self.update(|p| {
            if let Some(project) = p.projects.iter_mut().find(|x| x.id == id) {
                project.name = name.trim().to_string();
            }
        })
    }

    pub fn remove_project(&mut self, id: &str) -> Result<(), StoreError> {
        if id == SHARED_ID {
            return Err(StoreError::Protected);
        }
        self.update(|p| p.projects.retain(|x| x.id != id))
    }

    pub fn get_project(&self, id: &str) -> Result<Option<EnvProject>, StoreError> {
        Ok(self.payload()?.projects.iter().find(|x| x.id == id).cloned())
    }

    /// Upserts a var with full attributes; `group: None` removes it from any group.
    pub fn add_var(
        &mut self,
        project_id: &str,
        key: &str,
        value: &str,
        secret: bool,
        group: Option<String>,
    ) -> Result<(), StoreError> {
        self.update(|p| {
            let Some(project) = p.projects.iter_mut().find(|x| x.id == project_id) else {
                return;
            };
            if let Some(existing) = project.vars.iter_mut().find(|v| v.key == key) {
                existing.value = value.to_string();
                existing.secret = secret;
                existing.group = group;
            } else {
                project.vars.push(EnvVar {
                    key: key.to_string(),
                    value: value.to_string(),
                    secret,
                    group,
                });
            }
        })
    }

    /// Renames a group inside one project (all member vars follow).
    pub fn rename_group(&mut self, project_id: &str, old: &str, new: &str) -> Result<(), StoreError> {
        self.update(|p| {
            let Some(project) = p.projects.iter_mut().find(|x| x.id == project_id) else {
                return;
            };
            for v in &mut project.vars {
                if v.group.as_deref() == Some(old) {
                    v.group = Some(new.trim().to_string());
                }
            }
        })
    }

    /// Dissolves a group: member vars stay, their group is cleared.
    pub fn remove_group(&mut self, project_id: &str, name: &str) -> Result<(), StoreError> {
        self.update(|p| {
            let Some(project) = p.projects.iter_mut().find(|x| x.id == project_id) else {
                return;
            };
            for v in &mut project.vars {
                if v.group.as_deref() == Some(name) {
                    v.group = None;
                }
            }
        })
    }

    /// Drag-and-drop reorder: moves `key` to the position of `target_key`
    /// and adopts the target's group.
    pub fn move_var(&mut self, project_id: &str, key: &str, target_key: &str) -> Result<(), StoreError> {
        if key == target_key {
            return Ok(());
        }
        self.update(|p| {
            let Some(project) = p.projects.iter_mut().find(|x| x.id == project_id) else {
                return;
            };
            let Some(from) = project.vars.iter().position(|v| v.key == key) else {
                return;
            };
            let item = project.vars.remove(from);
            let Some(to) = project.vars.iter().position(|v| v.key == target_key) else {
                project.vars.insert(from, item); // target gone: put it back
                return;
            };
            // drop lands ON the target: target keeps its neighbors, dragged item takes its slot
            project.vars.insert(to + 1, item);
            let group = project
                .vars
                .iter()
                .find(|v| v.key == target_key)
                .and_then(|v| v.group.clone());
            if let Some(v) = project.vars.iter_mut().find(|v| v.key == key) {
                v.group = group;
            }
        })
    }

    pub fn remove_var(&mut self, project_id: &str, key: &str) -> Result<(), StoreError> {
        self.update(|p| {
            if let Some(project) = p.projects.iter_mut().find(|x| x.id == project_id) {
                project.vars.retain(|v| v.key != key);
            }
        })
    }

    /// Imports vars, overwriting existing keys with the same name.
    pub fn import_vars(&mut self, project_id: &str, vars: &[EnvVar]) -> Result<usize, StoreError> {
        let mut count = 0usize;
        self.update(|p| {
            let Some(project) = p.projects.iter_mut().find(|x| x.id == project_id) else {
                return;
            };
            for v in vars {
                if let Some(existing) = project.vars.iter_mut().find(|x| x.key == v.key) {
                    existing.value = v.value.clone();
                } else {
                    project.vars.push(v.clone());
                }
                count += 1;
            }
        })?;
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "envvault-test-{tag}-{}",
            vault::new_id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn setup_unlock_lock_reset_lifecycle() {
        let dir = tmp_dir("lifecycle");
        let mut store = VaultStore::new(dir.clone());

        assert!(matches!(store.load().unwrap(), VaultState::Setup));
        store.setup("master-password").unwrap();
        assert!(store.is_unlocked());
        assert!(matches!(store.load().unwrap(), VaultState::Unlocked { .. }));

        store.lock();
        assert!(!store.is_unlocked());
        assert!(matches!(store.load().unwrap(), VaultState::Locked));

        store.unlock("master-password").unwrap();
        assert!(matches!(store.load().unwrap(), VaultState::Unlocked { .. }));

        store.reset();
        assert!(matches!(store.load().unwrap(), VaultState::Setup));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn setup_refuses_to_overwrite_existing_vault() {
        let dir = tmp_dir("overwrite");
        let mut store = VaultStore::new(dir.clone());
        store.setup("first-password").unwrap();
        store.lock();
        assert!(matches!(store.setup("second-password"), Err(StoreError::AlreadyExists)));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn vault_survives_store_recreation() {
        let dir = tmp_dir("recreate");
        let mut store = VaultStore::new(dir.clone());
        store.setup("master-password").unwrap();
        store.add_project("demo").unwrap();
        drop(store);

        let mut fresh = VaultStore::new(dir.clone());
        assert!(matches!(fresh.load().unwrap(), VaultState::Locked));
        fresh.unlock("master-password").unwrap();
        // shared pool + demo
        assert_eq!(fresh.payload().unwrap().projects.len(), 2);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn wrong_password_fails_and_counts_attempts() {
        let dir = tmp_dir("attempts");
        let mut store = VaultStore::new(dir.clone());
        store.setup("master-password").unwrap();
        store.lock();
        assert!(matches!(store.unlock("nope"), Err(StoreError::Vault(VaultError::WrongPassword))));
        assert_eq!(store.failed_attempts(), 1);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn project_and_var_crud_persists_encrypted() {
        let dir = tmp_dir("crud");
        let mut store = VaultStore::new(dir.clone());
        store.setup("master-password").unwrap();

        let project = store.add_project("  demo  ").unwrap();
        assert_eq!(project.name, "demo");

        store.add_var(&project.id, "A", "1", false, None).unwrap();
        store.add_var(&project.id, "A", "2", true, None).unwrap(); // overwrite
        store.add_var(&project.id, "B", "x", false, None).unwrap();
        let stored = store.get_project(&project.id).unwrap().unwrap();
        assert_eq!(stored.vars.len(), 2);
        assert_eq!(stored.vars[0].value, "2");
        assert!(stored.vars[0].secret);

        store.rename_project(&project.id, "renamed").unwrap();
        store.remove_var(&project.id, "A").unwrap();
        assert_eq!(store.get_project(&project.id).unwrap().unwrap().vars.len(), 1);

        // on disk it must be encrypted
        let raw = fs::read_to_string(store.file_path()).unwrap();
        assert!(!raw.contains("renamed"));

        store.lock();
        store.unlock("master-password").unwrap();
        assert_eq!(store.get_project(&project.id).unwrap().unwrap().name, "renamed");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn import_vars_overwrites_same_keys_and_counts() {
        let dir = tmp_dir("import");
        let mut store = VaultStore::new(dir.clone());
        store.setup("master-password").unwrap();
        let project = store.add_project("demo").unwrap();
        store.add_var(&project.id, "A", "old", true, None).unwrap();

        let count = store
            .import_vars(
                &project.id,
                &[
                    EnvVar { key: "A".into(), value: "new".into(), secret: true, group: None },
                    EnvVar { key: "B".into(), value: "added".into(), secret: true, group: None },
                ],
            )
            .unwrap();
        assert_eq!(count, 2);
        let vars = &store.get_project(&project.id).unwrap().unwrap().vars;
        assert_eq!(vars.len(), 2);
        assert_eq!(vars[0].value, "new");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn write_file_uses_atomic_rename() {
        let dir = tmp_dir("atomic");
        let mut store = VaultStore::new(dir.clone());
        store.setup("master-password").unwrap();
        let project = store.add_project("demo").unwrap();
        store.add_var(&project.id, "K", "V", false, None).unwrap();
        // no leftover tmp file after persist
        assert!(!dir.join("vault.json.tmp").exists());
        assert!(dir.join("vault.json").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn setup_creates_shared_pool_and_protects_it() {
        let dir = tmp_dir("shared");
        let mut store = VaultStore::new(dir.clone());
        store.setup("master-password").unwrap();
        assert_eq!(store.payload().unwrap().projects[0].id, crate::vault::SHARED_ID);

        assert!(matches!(store.rename_project(crate::vault::SHARED_ID, "x"), Err(StoreError::Protected)));
        assert!(matches!(store.remove_project(crate::vault::SHARED_ID), Err(StoreError::Protected)));
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn unlock_of_legacy_vault_without_shared_pool_adds_it() {
        use crate::vault::{create_vault, VaultFile};
        let dir = tmp_dir("legacy");
        // build an old-format vault (no shared project) directly, bypassing setup
        let legacy_payload = crate::vault::VaultPayload {
            projects: vec![EnvProject {
                id: "p1".into(),
                name: "old".into(),
                vars: vec![],
                shared: false,
            }],
        };
        let file: VaultFile = create_vault("master-password", &legacy_payload).unwrap();
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("vault.json"), serde_json::to_string(&file).unwrap()).unwrap();

        let mut store = VaultStore::new(dir.clone());
        store.unlock("master-password").unwrap();
        assert_eq!(store.payload().unwrap().projects[0].id, crate::vault::SHARED_ID);
        assert_eq!(store.payload().unwrap().projects.len(), 2);

        // persist and re-read: shared pool survives
        let project_id = store.add_project("x").unwrap().id;
        drop(store);
        let mut again = VaultStore::new(dir.clone());
        again.unlock("master-password").unwrap();
        assert_eq!(again.payload().unwrap().projects[0].id, crate::vault::SHARED_ID);
        assert!(again.get_project(&project_id).unwrap().is_some());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn shared_vars_are_visible_and_overridable_via_store() {
        let dir = tmp_dir("override");
        let mut store = VaultStore::new(dir.clone());
        store.setup("master-password").unwrap();
        store.add_var(crate::vault::SHARED_ID, "PORT", "3000", false, None).unwrap();
        let project = store.add_project("client").unwrap();

        // shared var visible in the project without being local
        let effective = crate::vault::effective_vars(
            store.get_project(&project.id).unwrap().as_ref().unwrap(),
            store.payload().unwrap(),
        );
        assert_eq!(effective.len(), 1);
        assert_eq!(effective[0].value, "3000");

        // local override wins
        store.add_var(&project.id, "PORT", "8080", false, None).unwrap();
        let effective = crate::vault::effective_vars(
            store.get_project(&project.id).unwrap().as_ref().unwrap(),
            store.payload().unwrap(),
        );
        assert_eq!(effective[0].value, "8080");

        // removing the override falls back to the shared value
        store.remove_var(&project.id, "PORT").unwrap();
        let effective = crate::vault::effective_vars(
            store.get_project(&project.id).unwrap().as_ref().unwrap(),
            store.payload().unwrap(),
        );
        assert_eq!(effective[0].value, "3000");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn groups_can_be_assigned_renamed_and_dissolved() {
        let dir = tmp_dir("groups");
        let mut store = VaultStore::new(dir.clone());
        store.setup("master-password").unwrap();
        let project = store.add_project("client").unwrap();

        store.add_var(&project.id, "APP_ID", "1", false, Some("firebase".into())).unwrap();
        store.add_var(&project.id, "PUBLIC_KEY", "k", true, Some("firebase".into())).unwrap();
        store.add_var(&project.id, "FREE", "v", false, None).unwrap();

        let stored = store.get_project(&project.id).unwrap().unwrap();
        assert_eq!(stored.vars.iter().filter(|v| v.group.as_deref() == Some("firebase")).count(), 2);

        store.rename_group(&project.id, "firebase", "fb").unwrap();
        let stored = store.get_project(&project.id).unwrap().unwrap();
        assert!(stored.vars.iter().all(|v| v.group.as_deref() != Some("firebase")));
        assert_eq!(stored.vars.iter().filter(|v| v.group.as_deref() == Some("fb")).count(), 2);

        // dissolve keeps the vars, clears the group
        store.remove_group(&project.id, "fb").unwrap();
        let stored = store.get_project(&project.id).unwrap().unwrap();
        assert_eq!(stored.vars.len(), 3);
        assert!(stored.vars.iter().all(|v| v.group.is_none()));

        // upsert with group=None clears an existing group on that var
        store.add_var(&project.id, "APP_ID", "1", false, Some("g".into())).unwrap();
        store.add_var(&project.id, "APP_ID", "1", false, None).unwrap();
        let stored = store.get_project(&project.id).unwrap().unwrap();
        assert!(stored.vars.iter().find(|v| v.key == "APP_ID").unwrap().group.is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn old_var_json_without_secret_and_group_parses() {
        let json = r#"{"key":"A","value":"1"}"#;
        let v: crate::vault::EnvVar = serde_json::from_str(json).unwrap();
        assert!(!v.secret);
        assert!(v.group.is_none());
    }

    #[test]
    fn move_var_reorders_and_adopts_target_group() {
        let dir = tmp_dir("reorder");
        let mut store = VaultStore::new(dir.clone());
        store.setup("master-password").unwrap();
        let project = store.add_project("demo").unwrap();
        store.add_var(&project.id, "A", "1", false, None).unwrap();
        store.add_var(&project.id, "B", "2", false, Some("fb".into())).unwrap();
        store.add_var(&project.id, "C", "3", false, None).unwrap();

        store.move_var(&project.id, "A", "B").unwrap();
        let stored = store.get_project(&project.id).unwrap().unwrap();
        let keys: Vec<&str> = stored.vars.iter().map(|v| v.key.as_str()).collect();
        assert_eq!(keys, vec!["B", "A", "C"]);
        // A dropped onto B takes B's slot and joins B's group
        let a = stored.vars.iter().find(|v| v.key == "A").unwrap();
        assert_eq!(a.group.as_deref(), Some("fb"));

        // dropping a var onto itself is a no-op
        store.move_var(&project.id, "B", "B").unwrap();
        assert_eq!(store.get_project(&project.id).unwrap().unwrap().vars.len(), 3);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn change_password_verifies_old_reencrypts_and_persists() {
        let dir = tmp_dir("changepw");
        let mut store = VaultStore::new(dir.clone());
        store.setup("old-password").unwrap();
        let project = store.add_project("demo").unwrap();
        store.add_var(&project.id, "A", "1", true, Some("g".into())).unwrap();

        // wrong old password is rejected and changes nothing
        assert!(matches!(
            store.change_password("wrong", "new-password"),
            Err(StoreError::Vault(VaultError::WrongPassword))
        ));
        store.unlock("old-password").unwrap(); // still unlocked with old creds in memory
        assert_eq!(store.get_project(&project.id).unwrap().unwrap().vars[0].value, "1");

        // correct old password: re-encrypted under new password with a fresh salt
        let salt_before = store.file.as_ref().unwrap().kdf.salt.clone();
        store.change_password("old-password", "new-password").unwrap();
        assert_ne!(store.file.as_ref().unwrap().kdf.salt, salt_before); // fresh salt on change
        drop(store);

        let mut fresh = VaultStore::new(dir.clone());
        fresh.load().unwrap();
        assert!(matches!(fresh.unlock("old-password"), Err(StoreError::Vault(VaultError::WrongPassword))));
        fresh.unlock("new-password").unwrap();
        let stored = fresh.get_project(&project.id).unwrap().unwrap();
        assert_eq!(stored.vars[0].key, "A");
        assert!(stored.vars[0].secret);
        assert_eq!(stored.vars[0].group.as_deref(), Some("g"));
        fs::remove_dir_all(dir).unwrap();
    }
}
