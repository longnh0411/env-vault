//! Vault crypto — port of the extension's `vaultCrypto.ts`.
//! The `vault.json` format is byte-compatible with the VS Code extension:
//! scrypt (N=65536, r=8, p=1) + AES-256-GCM, salt/IV hex, ciphertext base64.

use std::fmt;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

use crate::random_bytes;

const KEY_LEN: usize = 32;
const TAG_LEN: usize = 16;
const IV_LEN: usize = 12;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvVar {
    pub key: String,
    pub value: String,
    /// Secret vars render masked until revealed; plain vars show their value.
    #[serde(default)]
    pub secret: bool,
    /// Optional named group inside a project (e.g. "firebase").
    #[serde(default)]
    pub group: Option<String>,
}

/// A named var group inside a project ("Firebase config", …).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvGroup {
    pub name: String,
    /// Shown as a tooltip next to the group name in the UI.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EnvProject {
    pub id: String,
    pub name: String,
    pub vars: Vec<EnvVar>,
    /// Named groups defined for this project; vars reference them by name.
    #[serde(default)]
    pub groups: Vec<EnvGroup>,
    /// UI badge + protection marker for the built-in shared pool (`id == SHARED_ID`).
    #[serde(default)]
    pub shared: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultPayload {
    pub projects: Vec<EnvProject>,
}

pub const KDF_N: u32 = 65_536;
pub const KDF_R: u32 = 8;
pub const KDF_P: u32 = 1;

/// Fixed id of the built-in shared pool; every project sees its vars.
pub const SHARED_ID: &str = "shared";

pub fn shared_project() -> EnvProject {
    EnvProject {
        id: SHARED_ID.into(),
        name: "Shared".into(),
        vars: Vec::new(),
        groups: Vec::new(),
        shared: true,
    }
}

/// Vars a project effectively has: local ones first (overrides win),
/// then shared-pool vars not locally present, in stable order.
pub fn effective_vars(project: &EnvProject, payload: &VaultPayload) -> Vec<EnvVar> {
    let mut out = project.vars.clone();
    if let Some(shared) = payload.projects.iter().find(|p| p.id == SHARED_ID) {
        for v in &shared.vars {
            if !out.iter().any(|x| x.key == v.key) {
                out.push(v.clone());
            }
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Kdf {
    pub salt: String,
    #[serde(rename = "N")]
    pub n: u32,
    pub r: u32,
    pub p: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VaultFile {
    pub version: u8,
    pub kdf: Kdf,
    pub iv: String,
    pub tag: String,
    pub data: String,
    /// true = the key blends in a device key (portable backups are false).
    /// Omitted when false so backup files stay byte-compatible with old readers.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub bound: bool,
}

/// Combines the scrypt output with the optional device key (XOR of two
/// uniform 32-byte values). None = plain PIN key, used for portable backups
/// and legacy vaults.
pub fn final_key(pin_key: &[u8; 32], device_key: Option<&[u8; 32]>) -> [u8; 32] {
    let mut out = *pin_key;
    if let Some(dk) = device_key {
        for (b, d) in out.iter_mut().zip(dk.iter()) {
            *b ^= d;
        }
    }
    out
}

#[derive(Debug)]
pub enum VaultError {
    WrongPassword,
    UnsupportedVersion(u8),
    BadEncoding(&'static str),
    Crypto(&'static str),
    Json(&'static str),
}

impl fmt::Display for VaultError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            VaultError::WrongPassword => write!(f, "Sai mật khẩu."),
            VaultError::UnsupportedVersion(v) => write!(f, "Phiên bản kho không được hỗ trợ: {v}"),
            VaultError::BadEncoding(what) => write!(f, "File kho có dữ liệu không hợp lệ: {what}"),
            VaultError::Crypto(what) => write!(f, "Lỗi mã hóa: {what}"),
            VaultError::Json(what) => write!(f, "File kho bị hỏng: {what}"),
        }
    }
}

impl std::error::Error for VaultError {}

pub fn new_kdf() -> Kdf {
    Kdf {
        salt: hex::encode(random_bytes(16)),
        n: KDF_N,
        r: KDF_R,
        p: KDF_P,
    }
}

pub fn new_id() -> String {
    hex::encode(random_bytes(8))
}

pub fn empty_vault() -> VaultPayload {
    VaultPayload { projects: Vec::new() }
}

pub fn derive_key(password: &str, kdf: &Kdf) -> Result<[u8; KEY_LEN], VaultError> {
    let salt = hex::decode(&kdf.salt).map_err(|_| VaultError::BadEncoding("kdf salt"))?;
    if kdf.n < 2 || !kdf.n.is_power_of_two() {
        return Err(VaultError::Crypto("unsupported scrypt N (must be a power of two)"));
    }
    // crate takes log2(N), the vault file stores N itself
    let params = scrypt::Params::new(kdf.n.trailing_zeros() as u8, kdf.r, kdf.p, KEY_LEN)
        .map_err(|_| VaultError::Crypto("invalid scrypt params"))?;
    let mut out = [0u8; KEY_LEN];
    scrypt::scrypt(password.as_bytes(), &salt, &params, &mut out)
        .map_err(|_| VaultError::Crypto("scrypt derivation failed"))?;
    Ok(out)
}

/// Encrypts with an already-derived key. Caller owns (and must wipe) the key.
pub fn seal_with_key(key: &[u8; KEY_LEN], payload: &VaultPayload, kdf: &Kdf) -> Result<VaultFile, VaultError> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| VaultError::Crypto("bad key length"))?;
    let iv = random_bytes(IV_LEN);
    let mut plaintext = serde_json::to_vec(payload).map_err(|_| VaultError::Json("payload serialization"))?;
    let ct_tag = cipher
        .encrypt(Nonce::from_slice(&iv), plaintext.as_slice())
        .map_err(|_| VaultError::Crypto("encryption failed"))?;
    plaintext.zeroize();
    let (ct, tag) = ct_tag.split_at(ct_tag.len() - TAG_LEN);
    Ok(VaultFile {
        version: 1,
        kdf: kdf.clone(),
        iv: hex::encode(iv),
        tag: hex::encode(tag),
        data: BASE64.encode(ct),
        bound: false,
    })
}

/// Decrypts with an already-derived key. Caller owns (and must wipe) the key.
pub fn decrypt_with_key(key: &[u8; KEY_LEN], file: &VaultFile) -> Result<VaultPayload, VaultError> {
    if file.version != 1 {
        return Err(VaultError::UnsupportedVersion(file.version));
    }
    let iv = hex::decode(&file.iv).map_err(|_| VaultError::BadEncoding("iv"))?;
    if iv.len() != IV_LEN {
        return Err(VaultError::BadEncoding("iv length"));
    }
    let tag = hex::decode(&file.tag).map_err(|_| VaultError::BadEncoding("tag"))?;
    if tag.len() != TAG_LEN {
        return Err(VaultError::BadEncoding("tag length"));
    }
    let mut ct = BASE64.decode(&file.data).map_err(|_| VaultError::BadEncoding("data"))?;
    ct.extend_from_slice(&tag);
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| VaultError::Crypto("bad key length"))?;
    let mut plaintext = cipher
        .decrypt(Nonce::from_slice(&iv), ct.as_slice())
        .map_err(|_| VaultError::WrongPassword)?;
    ct.zeroize();
    let payload = serde_json::from_slice(&plaintext).map_err(|_| VaultError::Json("decrypted payload"))?;
    plaintext.zeroize();
    Ok(payload)
}

pub fn create_vault(password: &str, payload: &VaultPayload) -> Result<VaultFile, VaultError> {
    let kdf = new_kdf();
    let mut key = derive_key(password, &kdf)?;
    let result = seal_with_key(&key, payload, &kdf);
    key.zeroize();
    result
}

/// Rewrites the vault with the same salt/KDF params, new IV.
pub fn reseal_vault(file: &VaultFile, password: &str, payload: &VaultPayload) -> Result<VaultFile, VaultError> {
    let mut key = derive_key(password, &file.kdf)?;
    let result = seal_with_key(&key, payload, &file.kdf);
    key.zeroize();
    result
}

pub fn unlock_vault(file: &VaultFile, password: &str) -> Result<VaultPayload, VaultError> {
    let mut key = derive_key(password, &file.kdf)?;
    let result = decrypt_with_key(&key, file);
    key.zeroize();
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload() -> VaultPayload {
        VaultPayload {
            projects: vec![EnvProject {
                id: "p1".into(),
                name: "app".into(),
                vars: vec![EnvVar {
                    key: "API_KEY".into(),
                    value: "secret-value".into(),
                    secret: false,
                    group: None,
                }],
                groups: Vec::new(),
                shared: false,
            }],
        }
    }

    #[test]
    fn roundtrip_correct_password() {
        let file = create_vault("correct horse battery", &payload()).unwrap();
        assert_eq!(unlock_vault(&file, "correct horse battery").unwrap(), payload());
    }

    #[test]
    fn wrong_password_is_rejected() {
        let file = create_vault("correct horse battery", &payload()).unwrap();
        assert!(matches!(
            unlock_vault(&file, "wrong password"),
            Err(VaultError::WrongPassword)
        ));
    }

    #[test]
    fn vault_file_never_contains_plaintext() {
        let file = create_vault("pw", &payload()).unwrap();
        let serialized = serde_json::to_string(&file).unwrap();
        assert!(!serialized.contains("secret-value"));
        assert!(!serialized.contains("API_KEY"));
    }

    #[test]
    fn each_seal_uses_fresh_iv_and_salt() {
        let a = create_vault("pw", &payload()).unwrap();
        let b = create_vault("pw", &payload()).unwrap();
        assert_ne!(a.iv, b.iv);
        assert_ne!(a.data, b.data);
        assert_ne!(a.kdf.salt, b.kdf.salt);
    }

    #[test]
    fn reseal_keeps_salt_and_unlocks() {
        let file = create_vault("pw", &empty_vault()).unwrap();
        let next = VaultPayload {
            projects: vec![EnvProject { id: "x".into(), name: "n".into(), vars: vec![], groups: Vec::new(), shared: false }],
        };
        let resealed = reseal_vault(&file, "pw", &next).unwrap();
        assert_eq!(resealed.kdf.salt, file.kdf.salt);
        assert_ne!(resealed.iv, file.iv);
        assert_eq!(unlock_vault(&resealed, "pw").unwrap(), next);
    }

    #[test]
    fn repeated_updates_reuse_one_key() {
        let kdf = new_kdf();
        let mut key = derive_key("pw", &kdf).unwrap();
        let first = seal_with_key(&key, &empty_vault(), &kdf).unwrap();
        assert_eq!(decrypt_with_key(&key, &first).unwrap(), empty_vault());
        let second = seal_with_key(&key, &payload(), &kdf).unwrap();
        assert_ne!(second.iv, first.iv);
        assert_eq!(decrypt_with_key(&key, &second).unwrap(), payload());
        key.zeroize();
    }

    #[test]
    fn tampered_ciphertext_is_rejected() {
        let file = create_vault("pw", &payload()).unwrap();
        let mut bytes = BASE64.decode(&file.data).unwrap();
        bytes[0] ^= 0xff;
        let tampered = VaultFile { data: BASE64.encode(bytes), ..file };
        assert!(matches!(
            unlock_vault(&tampered, "pw"),
            Err(VaultError::WrongPassword)
        ));
    }

    #[test]
    fn unsupported_version_is_rejected() {
        let mut file = create_vault("pw", &payload()).unwrap();
        file.version = 2;
        assert!(matches!(
            unlock_vault(&file, "pw"),
            Err(VaultError::UnsupportedVersion(2))
        ));
    }

    #[test]
    fn effective_vars_merge_shared_and_local() {
        let shared = EnvProject {
            vars: vec![
                EnvVar { key: "PORT".into(), value: "3000".into(), secret: false, group: None },
                EnvVar { key: "LOG".into(), value: "info".into(), secret: false, group: None },
            ],
            groups: Vec::new(),
            ..shared_project()
        };
        let project = EnvProject {
            id: "p1".into(),
            name: "client".into(),
            vars: vec![
                EnvVar { key: "PORT".into(), value: "8080".into(), secret: false, group: None },
                EnvVar { key: "A".into(), value: "1".into(), secret: false, group: None },
            ],
            groups: Vec::new(),
            shared: false,
        };
        let payload = VaultPayload { projects: vec![shared, project.clone()] };
        let effective = effective_vars(&project, &payload);
        // local (override) wins, order stable; shared-only appended after
        assert_eq!(
            effective,
            vec![
                EnvVar { key: "PORT".into(), value: "8080".into(), secret: false, group: None },
                EnvVar { key: "A".into(), value: "1".into(), secret: false, group: None },
                EnvVar { key: "LOG".into(), value: "info".into(), secret: false, group: None },
            ]
        );
    }

    #[test]
    fn old_vault_json_without_shared_flag_parses() {
        let json = r#"{"id":"p1","name":"n","vars":[{"key":"A","value":"1"}]}"#;
        let project: EnvProject = serde_json::from_str(json).unwrap();
        assert!(!project.shared);
    }
}
