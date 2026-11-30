# Env Vault

Local, encrypted store for environment variables. Pick the variables you need and export them to a project's `.env` file.

## Features

- **Encrypted at rest.** The whole vault is one AES-256-GCM blob. The key is derived from your master password with scrypt (N=65536, r=8, p=1).
- **Master password set once.** First run asks for it; after that the vault stays locked until you enter it. Closing VS Code locks it again.
- **No recovery.** If you forget the password the data is gone. `Reset Vault` deletes everything, after two confirmations.
- **Projects.** Group variables per project; switch with the dropdown in the panel.
- **Export.** Select variables, press Export, choose where to save. Default file name is `.env`. If the target exists you can **Overwrite** or **Merge** (merge keeps comments, order and untargeted keys).
- **Import.** Load an existing `.env` file into a project.

## Commands

| Command | Description |
|:--|:--|
| `Env Vault: Open Panel` | Open the vault panel (setup / unlock / manage). |
| `Env Vault: Import .env File` | Import variables from a `.env` file into a project. |
| `Env Vault: Lock Vault` | Lock immediately. |
| `Env Vault: Reset Vault (delete all data)` | Delete the vault. Irreversible. |

## Where data lives

`<globalStorage>/vault.json` (Linux: `~/.config/Code/User/globalStorage/env-vault/vault.json`), written with mode `0600`.

File shape:

```jsonc
{
  "version": 1,
  "kdf": { "salt": "<hex>", "N": 65536, "r": 8, "p": 1 },
  "iv": "<hex 12B>",
  "tag": "<hex 16B>",
  "data": "<base64 AES-256-GCM ciphertext>"
}
```

The plaintext (projects, variable names and values) exists only in the extension host's memory while unlocked. Nothing is written to `settings.json` or Secret Storage.

## Threat model

Protects against: someone reading the vault file, a synced/backed-up copy of it, or a stolen disk image without the password.

Does **not** protect against: malware running as your user while VS Code is unlocked, VS Code extensions that can read the extension host's memory, or a keylogger capturing the master password. There is no auto-lock timer — lock manually (`Env Vault: Lock Vault`) before leaving the machine.

## Development

```bash
npm install
npm run compile
npm test          # node --test on the pure modules
npm run package   # vsce package -> env-vault-0.1.0.vsix
```

Press <kbd>F5</kbd> to launch the Extension Development Host.
