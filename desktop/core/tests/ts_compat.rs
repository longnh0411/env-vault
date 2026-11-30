//! Cross-implementation compatibility: the fixture `ts_vault.json` was created
//! by the original TypeScript implementation (node:crypto). This test proves
//! the Rust port decrypts it, and leaves a Rust-sealed vault at
//! `<temp>/rust_vault.json` for the Node side to verify (see gen-fixture.mjs).

use envvault_core::vault::{reseal_vault, unlock_vault, VaultFile};

const PASSWORD: &str = "correct horse battery staple";

#[test]
fn decrypts_vault_created_by_typescript() {
    let raw = include_str!("fixtures/ts_vault.json");
    let file: VaultFile = serde_json::from_str(raw).expect("fixture parses as VaultFile");
    let payload = unlock_vault(&file, PASSWORD).expect("TS vault decrypts with the same password");

    assert_eq!(payload.projects.len(), 1);
    let project = &payload.projects[0];
    assert_eq!(project.name, "Demo");
    assert_eq!(project.vars.len(), 3);
    assert_eq!(project.vars[0].key, "API_KEY");
    assert_eq!(project.vars[0].value, "s3cr3t-value");
    assert_eq!(project.vars[1].value, "");
    assert_eq!(project.vars[2].value, "line1\nline2 \"quoted\" \\backslash");

    // Reverse direction: reseal with Rust, Node decrypts and diffs the payload.
    let resealed = reseal_vault(&file, PASSWORD, &payload).expect("reseal works");
    let out = std::env::temp_dir().join("rust_vault.json");
    std::fs::write(
        &out,
        serde_json::to_string_pretty(&resealed).expect("serialize reseal"),
    )
    .expect("write rust vault for node verification");
    println!("rust vault written to {}", out.display());
}
