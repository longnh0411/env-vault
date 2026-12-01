// Auth screens: lock (PIN boxes or long password) and first-run setup.

import { escapeHtml } from '../utils.js';
import { icon } from './icons.js';
import { otpHtml } from './otp.js';
import { state } from '../state.js';

export function lockHtml(error) {
  const body = state.unlockWithPassword
    ? `<div class="pw-row">
        <input id="password" type="password" placeholder="Mật khẩu chính" autocomplete="off" autofocus />
        <button class="pw-toggle" type="button" data-cmd="togglePw" data-key="password">Hiện</button>
      </div>`
    : otpHtml('pin');
  const switchLink = `<button class="link" data-cmd="toggleUnlockMode" type="button">${state.unlockWithPassword ? 'Dùng PIN 6 chữ số' : 'Dùng mật khẩu dài'}</button>`;
  return `<div class="auth-wrap"><div class="auth-card">
    <div class="auth-badge">${icon('lock', 24)}</div>
    <h2 class="auth-title">Env Vault đã khóa</h2>
    <p class="auth-sub">Nhập mật khẩu chính để tiếp tục.</p>
    <form id="unlock-form">
      ${body}
      <button class="btn" type="submit">Mở khóa</button>
    </form>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
    <div style="display:flex;justify-content:center;gap:4px;margin-top:12px">
      ${switchLink}
      <span style="color:var(--muted)">·</span>
      <button class="link" data-cmd="forgot" type="button" style="margin-top:0">Quên mật khẩu?</button>
    </div>
  </div></div>`;
}

export function setupHtml(error) {
  return `<div class="auth-wrap"><div class="auth-card">
    <div class="auth-badge">${icon('key', 24)}</div>
    <h2 class="auth-title">Tạo kho của bạn</h2>
    <p class="auth-sub">Đặt mã PIN 6 chữ số. Nó mã hóa toàn bộ dữ liệu trên đĩa và không thể khôi phục.</p>
    <form id="setup-form">
      <div>
        <label>Mã PIN</label>
        ${otpHtml('pin')}
        <div class="pw-meter" id="meter" style="margin-top:10px"><div class="pw-meter-fill"></div></div>
        <div class="pw-note"><span id="meter-label"></span><span>6 chữ số</span></div>
      </div>
      <div style="margin-top:14px">
        <label>Xác nhận mã PIN</label>
        ${otpHtml('pin2')}
      </div>
      <button class="btn" type="submit" style="margin-top:16px">Tạo kho</button>
    </form>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
    <div class="hint" style="text-align:center;margin-top:12px">Mất mật khẩu = phải đặt lại kho và toàn bộ dữ liệu bị mất.</div>
    <button class="link" data-cmd="restoreBackup" type="button" style="display:block;margin:10px auto 0">Có file backup? Khôi phục tại đây</button>
  </div></div>`;
}
