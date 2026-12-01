# Env Vault

Desktop app quản lý biến môi trường mã hóa (Rust + Tauri 2) cho Linux và Windows.

- **Mã hóa**: scrypt (N=65536, r=8, p=1) + AES-256-GCM, vault lưu tại thư mục app-data chuẩn từng OS
- **Toàn cục / Phiên làm việc**: biến dùng chung hiện trong mọi project, có thể ghi đè giá trị cục bộ
- **PIN 6 chữ số**, login kiểu OTP; đổi mật khẩu ngay trong app
- **Import/export `.env`**, copy giá trị, biến bí mật ẩn mặc định

Vault lưu tại `~/.local/share/com.longnh94.envvault/vault.json` (Linux) /
`%APPDATA%\com.longnh94.envvault` (Windows).

## Build & chi tiết

Xem [desktop/README.md](desktop/README.md).

```bash
cd desktop
npx --yes @tauri-apps/cli dev    # chạy dev
npx --yes @tauri-apps/cli build  # đóng gói .deb / AppImage / .msi / .exe
```
