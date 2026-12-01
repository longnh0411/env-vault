# Env Vault

Desktop app quản lý biến môi trường mã hóa (Rust + Tauri 2) cho Linux và Windows.

- **Mã hóa**: scrypt (N=65536, r=8, p=1) + AES-256-GCM
- **Toàn cục / Phiên làm việc**: biến dùng chung hiện trong mọi project, có thể ghi đè giá trị cục bộ
- **PIN 6 chữ số**, login kiểu OTP; đổi mật khẩu ngay trong app
- **Import/export `.env`**, copy giá trị, biến bí mật ẩn mặc định
- **Ctrl+L** khóa kho nhanh

## Prerequisites

### Linux (Debian/Ubuntu)

```bash
sudo apt update
sudo apt install -y libwebkit2gtk-4.1-dev build-essential curl wget file \
  libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev
```

### Windows

1. [Rustup](https://rustup.rs) (stable, `x86_64-pc-windows-msvc`)
2. Visual Studio Build Tools với workload **Desktop development with C++**
3. WebView2 runtime (có sẵn trên Windows 10/11)

## Run & build

```bash
# chạy dev
npx --yes @tauri-apps/cli dev

# đóng gói .deb / AppImage / .msi / .exe
npx --yes @tauri-apps/cli build
# chỉ build .deb (nhanh hơn):
npx --yes @tauri-apps/cli build --bundles deb
```

Build outputs: `target/release/bundle/` — Linux: `.deb` / `.rpm` / `.AppImage`, Windows: `.msi` / NSIS `.exe`.

Cross-compile Linux ↔ Windows không được hỗ trợ — build trên từng OS.

## Vault file location

- **Linux**: `~/.local/share/com.longnh94.envvault/vault.json`
- **Windows**: `%APPDATA%\com.longnh94.envvault\vault.json`

## Layout

```
├── core/          # envvault-core: vault crypto, store, .env parser (pure Rust, 34 tests)
├── src-tauri/     # Tauri 2 app: commands + window config
├── ui/            # frontend tĩnh (HTML/CSS/JS, không cần bundler)
└── dev/           # fixture/compat scripts
```

## Tests

```bash
cd core
cargo test                      # 33 unit tests + TS-compat test
node ../dev/gen-fixture.mjs     # tạo lại fixture; kiểm chứng vault Rust giải mã được bằng Node
```
