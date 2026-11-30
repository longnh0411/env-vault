# Env Vault — Desktop app (Tauri + Rust)

Standalone desktop port of the Env Vault VS Code extension. Same features (encrypted
vault, projects, variables, .env import/export), same encrypted `vault.json` format —
vault files are interchangeable between the extension and this app.

- **Backend**: Rust (`core/` — crypto, storage, .env logic; `src-tauri/` — Tauri commands)
- **Frontend**: plain HTML/CSS/JS in `ui/` (no bundler, no npm build)
- **Targets**: Linux and Windows (native binaries via Tauri 2)

## Prerequisites

### Linux (Debian/Ubuntu)

```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

### Windows

1. [Rustup](https://rustup.rs) (stable, `x86_64-pc-windows-msvc`)
2. Visual Studio Build Tools with the **Desktop development with C++** workload
3. WebView2 runtime (preinstalled on Windows 10/11)

## Run & build

```bash
cd desktop

# dev (hot window, console)
npx --yes @tauri-apps/cli dev

# release bundles
npx --yes @tauri-apps/cli build
```

Build outputs:

| OS | Artifacts |
|---|---|
| Linux | `.deb` / `.rpm` / `.AppImage` in `src-tauri/target/release/bundle/` |
| Windows | `.msi` / NSIS `.exe` in `src-tauri\target\release\bundle\` |

Cross-compilation between Linux and Windows is not supported by Tauri; build on
each OS (a GitHub Actions matrix is the usual way to automate both).

## Vault file location

Stored under the OS app-data dir for identifier `com.longnh94.envvault`:

- **Linux**: `~/.local/share/com.longnh94.envvault/vault.json`
- **Windows**: `%APPDATA%\com.longnh94.envvault\vault.json`

The format (scrypt N=65536/r=8/p=1 + AES-256-GCM) is identical to the VS Code
extension's, so you can copy a `vault.json` between the app and the extension.

## Layout

```
desktop/
├── core/          # envvault-core: vault crypto, store, .env parser (pure Rust, fully tested)
├── src-tauri/     # Tauri 2 app: commands + window config
├── ui/            # frontend (static HTML/CSS/JS, talks to Rust via window.__TAURI__)
└── dev/           # fixture/compat scripts
```

## Tests

```bash
cd desktop/core
cargo test                # 24 unit tests + TS-compat test
node ../dev/gen-fixture.mjs   # rebuilds the TS fixture; verifies Rust vault decrypts in Node
```

The TS-compat test (`core/tests/ts_compat.rs`) proves cross-implementation
interoperability in both directions against the original TypeScript code.
