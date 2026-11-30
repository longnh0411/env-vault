// Env Vault desktop UI — port of the extension's panel.ts + extension.ts
// message handling, adapted from the VS Code webview bridge to Tauri invoke().
const { invoke } = window.__TAURI__.core;
const { open, save } = window.__TAURI__.dialog;

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// master password is a 6-digit PIN
const PIN_RE = /^\d{6}$/;

let state = {
  locked: true,
  setup: false,
  error: undefined,
  projects: [],
  activeId: undefined,
  revealKeys: new Set(),
  selectedKeys: new Set(),
};
// unlock screen: false = OTP boxes (PIN), true = classic long-password field
let unlockWithPassword = false;

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Inline SVG icons (Feather-style strokes, colored via currentColor).
const ICON_PATHS = {
  lock: '<rect x="4" y="11" width="16" height="10" rx="2.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M2 12s3.5-7 10-7c2 0 3.7.6 5.2 1.5M22 12s-3.5 7-10 7c-2 0-3.7-.6-5.2-1.5"/><line x1="4" y1="4" x2="20" y2="20"/>',
  pencil: '<path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="3" x2="12" y2="15"/>',
  key: '<path d="M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.78 7.78 5.5 5.5 0 0 1 7.78-7.78zm0 0L19 5m-3.5 3.5L18 11"/>',
  chevronDown: '<polyline points="6 9 12 15 18 9"/>',
  chevronRight: '<polyline points="9 18 15 12 9 6"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
};

// execCommand fallback: navigator.clipboard is unreliable inside WebKitGTK
function copyText(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

function icon(name, size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
}

// ---------- OTP-style 6-digit input ----------

function otpHtml(name, firstInputId) {
  const boxes = Array.from({ length: 6 }, (_, i) =>
    `<input class="otp-box" type="text" inputmode="numeric" maxlength="1" autocomplete="one-time-code" autofocus ${i === 0 && firstInputId ? `id="${firstInputId}"` : ''} />`
  ).join('');
  return `<div class="otp-row" data-otp="${name}">${boxes}</div>`;
}

function otpValue(scope, name) {
  return Array.from(scope.querySelectorAll(`[data-otp="${name}"] .otp-box`)).map((b) => b.value).join('');
}

function setOtpValue(scope, name, value) {
  scope.querySelectorAll(`[data-otp="${name}"] .otp-box`).forEach((b, i) => {
    b.value = value[i] ?? '';
  });
}

// digits auto-advance, backspace retreats, paste fills from the focused box
function wireOtp(scope, onRowFull) {
  scope.querySelectorAll('.otp-row').forEach((row) => {
    const name = row.dataset.otp;
    const boxes = Array.from(row.querySelectorAll('.otp-box'));
    boxes.forEach((box, i) => {
      box.addEventListener('input', () => {
        box.value = box.value.replace(/\D/g, '').slice(-1);
        if (box.value && i < 5) { boxes[i + 1].focus(); boxes[i + 1].select(); }
        const v = otpValue(scope, name);
        if (v.length === 6 && onRowFull) { onRowFull(name, v); }
      });
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Backspace' && !box.value && i > 0) { boxes[i - 1].focus(); e.preventDefault(); }
        else if (e.key === 'ArrowLeft' && i > 0) { boxes[i - 1].focus(); }
        else if (e.key === 'ArrowRight' && i < 5) { boxes[i + 1].focus(); }
      });
      box.addEventListener('paste', (e) => {
        const digits = (e.clipboardData.getData('text') ?? '').replace(/\D/g, '').slice(0, 6 - i);
        if (!digits) { return; }
        e.preventDefault();
        digits.split('').forEach((d, j) => { boxes[i + j].value = d; });
        boxes[Math.min(i + digits.length, 5)].focus();
        const v = otpValue(scope, name);
        if (v.length === 6 && onRowFull) { onRowFull(name, v); }
      });
      box.addEventListener('focus', () => box.select());
    });
  });
}

// ---------- state transitions (port of VaultPanel setters) ----------

function setUnlocked(payload, activeId, error) {
  const requested = activeId ?? state.activeId;
  const next = payload.projects.find((p) => p.id === requested) ?? payload.projects[0];
  const available = new Set(next?.vars.map((v) => v.key) ?? []);
  state = {
    locked: false,
    setup: false,
    error,
    projects: payload.projects,
    activeId: next?.id,
    revealKeys: new Set([...state.revealKeys].filter((k) => available.has(k))),
    selectedKeys: new Set([...state.selectedKeys].filter((k) => available.has(k))),
  };
  render();
}

function setLocked(error) {
  state = { locked: true, setup: false, error, projects: [], activeId: undefined, revealKeys: new Set(), selectedKeys: new Set() };
  render();
}

function setSetup(error) {
  state = { locked: true, setup: true, error, projects: [], activeId: undefined, revealKeys: new Set(), selectedKeys: new Set() };
  render();
}

// ---------- rendering ----------

function lockHtml(error) {
  const body = unlockWithPassword
    ? `<div class="pw-row">
        <input id="password" type="password" placeholder="Mật khẩu chính" autocomplete="off" autofocus />
        <button class="pw-toggle" type="button" data-cmd="togglePw" data-key="password">Hiện</button>
      </div>`
    : otpHtml('pin');
  const switchLink = `<button class="link" data-cmd="toggleUnlockMode" type="button">${unlockWithPassword ? 'Dùng PIN 6 chữ số' : 'Dùng mật khẩu dài'}</button>`;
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

function setupHtml(error) {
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
  </div></div>`;
}

function sharedPool() {
  return state.projects.find((p) => p.id === 'shared');
}

function displayName(p) {
  return p?.shared ? 'Biến dùng chung' : p?.name;
}

function projItemHtml(p, active) {
  const actions = p.shared
    ? ''
    : `<span class="proj-actions">
        <button class="icon-btn" data-cmd="renameProject" data-key="${escapeHtml(p.id)}" title="Đổi tên dự án">${icon('pencil', 13)}</button>
        <button class="icon-btn danger-hover" data-cmd="removeProject" data-key="${escapeHtml(p.id)}" title="Xóa dự án">${icon('trash', 13)}</button>
      </span>`;
  return `<div class="proj-item ${active ? 'active' : ''}" data-cmd="selectProject" data-key="${escapeHtml(p.id)}">
    <span class="proj-name">${escapeHtml(displayName(p))}</span>
    <span class="proj-sub">${p.vars.length}</span>
    ${actions}
  </div>`;
}

function varRowHtml(v, checked, flags) {
  const masked = v.secret && !state.revealKeys.has(v.key);
  // ghost elements keep the row grid aligned: same size, invisible, non-clickable
  const pill = flags.override
    ? '<span class="pill" title="Giá trị cục bộ ghi đè giá trị dùng chung">ghi đè</span>'
    : '<span class="pill pill-ghost">ghi đè</span>';
  const del = flags.local
    ? `<button class="icon-btn danger-hover" data-cmd="removeVar" data-key="${escapeHtml(v.key)}" title="Xóa">${icon('trash', 13)}</button>`
    : '<span class="icon-btn ghost">' + icon('trash', 13) + '</span>';
  const eye = v.secret
    ? `<button class="icon-btn" data-cmd="reveal" data-key="${escapeHtml(v.key)}" title="${masked ? 'Hiện' : 'Ẩn'} giá trị">${icon(masked ? 'eye' : 'eyeOff', 14)}</button>`
    : '<span class="icon-btn ghost">' + icon('eye', 14) + '</span>';
  const editTitle = !flags.local ? 'Ghi đè bằng giá trị cục bộ' : 'Sửa';
  return `<div class="var-row">
    <input type="checkbox" data-key="${escapeHtml(v.key)}" ${checked ? 'checked' : ''} title="Chọn để xuất" />
    <input class="vkey-input" readonly value="${escapeHtml(v.key)}" title="Tên biến" />
    ${pill}
    <input class="vval-input${masked ? ' masked' : ''}" readonly value="${escapeHtml(masked ? '••••••••' : v.value)}" title="${masked ? 'Giá trị đang ẩn' : 'Giá trị'}" />
    <button class="icon-btn" data-cmd="copyVar" data-key="${escapeHtml(v.key)}" title="Copy giá trị">${icon('copy', 13)}</button>
    ${eye}
    <button class="icon-btn" data-cmd="editVar" data-key="${escapeHtml(v.key)}" title="${editTitle}">${icon('pencil', 13)}</button>
    ${del}
  </div>`;
}

function varsCardsHtml(active, isPoolView, localKeys, sharedKeys) {
  const sharedOnly = isPoolView ? [] : (sharedPool()?.vars ?? []).filter((v) => !localKeys.has(v.key));
  const localVars = active?.vars ?? [];
  if (!localVars.length && !sharedOnly.length) {
    return '<div class="empty"><span class="icon-btn">' + icon('key', 20) + '</span><br>Chưa có biến nào. Thêm mới hoặc nhập file .env.</div>';
  }

  // two separate panels: "Toàn cục" (shared) and "Phiên làm việc" (project's own)
  let html = '';
  if (sharedOnly.length) {
    html += '<div class="vars"><div class="vars-title">Toàn cục</div>';
    html += sharedOnly.map((v) => varRowHtml(v, state.selectedKeys.has(v.key), { local: false, override: false })).join('');
    html += '</div>';
  }
  if (localVars.length) {
    html += '<div class="vars"><div class="vars-title muted">Phiên làm việc</div>';
    html += localVars.map((v) => varRowHtml(v, state.selectedKeys.has(v.key), {
      local: true,
      override: !isPoolView && sharedKeys.has(v.key),
    })).join('');
    html += '</div>';
  }
  return html;
}

function unlockedHtml() {
  const active = state.projects.find((p) => p.id === state.activeId) ?? state.projects[0];
  const sharedKeys = new Set((sharedPool()?.vars ?? []).map((v) => v.key));
  const localKeys = new Set((active?.vars ?? []).map((v) => v.key));
  const isPoolView = active?.id === 'shared';

  const shared = sharedPool();
  const others = state.projects.filter((p) => !p.shared);
  const sidebar = `<aside class="sidebar">
    <div class="side-label">Dùng chung</div>
    <div class="proj-list">${shared ? projItemHtml(shared, !!active && shared.id === active.id) : ''}</div>
    <div class="side-label with-add"><span>Dự án</span><button class="icon-btn" data-cmd="addProject" title="Dự án mới">${icon('plus', 14)}</button></div>
    <div class="proj-list grow">${others.map((p) => projItemHtml(p, !!active && p.id === active.id)).join('')}</div>
  </aside>`;

  const body = active
    ? varsCardsHtml(active, isPoolView, localKeys, sharedKeys)
    : '<div class="empty">Tạo một dự án để bắt đầu.</div>';

  return `<div class="layout">
    ${sidebar}
    <section class="panel">
      <div class="toolbar">
        <h2>${escapeHtml(displayName(active) ?? 'Env Vault')}</h2>
        <div class="actions">
          <button class="btn secondary" data-cmd="addVar" ${active ? '' : 'disabled'}>${icon('plus', 13)} Thêm biến</button>
          <button class="btn secondary" data-cmd="import" ${active ? '' : 'disabled'}>${icon('download', 13)} Nhập .env</button>
          <button class="icon-btn" data-cmd="changePw" title="Đổi mật khẩu">${icon('key', 15)}</button>
          <button class="icon-btn" data-cmd="lock" title="Khóa kho (Ctrl+L)">${icon('lock', 15)}</button>
        </div>
      </div>
      <div class="vars-scroll">${body}</div>
      <div class="toolbar" style="margin-top:12px">
        <span class="count" id="count">Đã chọn ${state.selectedKeys.size}</span>
        <button class="btn" data-cmd="export" ${state.selectedKeys.size ? '' : 'disabled'}>Xuất mục đã chọn</button>
      </div>
    </section>
  </div>`;
}

function render() {
  document.getElementById('app').innerHTML =
    state.setup ? setupHtml(state.error) : state.locked ? lockHtml(state.error) : unlockedHtml();
  const focusTarget = document.querySelector('[autofocus]');
  if (focusTarget) {
    focusTarget.focus();
  }
  wireOtp(document, (name, value) => {
    // unlock: auto-submit when the 6th digit lands; setup: jump to confirm row
    if (state.locked && !state.setup && name === 'pin') {
      handleMessage({ cmd: 'unlock', password: value });
      setOtpValue(document, 'pin', '');
    } else if (state.setup && name === 'pin') {
      document.querySelector('[data-otp="pin2"] .otp-box')?.focus();
    }
  });
  const meter = document.getElementById('meter');
  const pinRow = document.querySelector('[data-otp="pin"]');
  if (meter && pinRow) {
    // PIN mode: the meter is a 6-digit progress bar, not a strength meter
    const fill = meter.querySelector('.pw-meter-fill');
    const meterLabel = document.getElementById('meter-label');
    pinRow.addEventListener('input', () => {
      const n = otpValue(document, 'pin').length;
      fill.style.width = Math.min(n / 6, 1) * 100 + '%';
      meterLabel.textContent = n < 6 ? `Còn ${6 - n} chữ số nữa` : 'Sẵn sàng';
    });
  }
}

// ---------- modal dialogs ----------

function overlay(innerHtml) {
  const root = document.createElement('div');
  root.className = 'overlay';
  root.innerHTML = `<div class="dialog">${innerHtml}</div>`;
  document.body.appendChild(root);
  return root;
}

function closeModal(root) {
  root.remove();
}

function askText({ title, label, value = '', password = false, placeholder = '', validate, okText = 'OK' }) {
  return new Promise((resolve) => {
    const root = overlay(`
      <h3>${escapeHtml(title)}</h3>
      ${label ? `<label>${escapeHtml(label)}</label>` : ''}
      <div class="pw-row"><input id="dlg-input" type="${password ? 'password' : 'text'}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" /></div>
      <div class="error" id="dlg-error"></div>
      <div class="dlg-actions">
        <button class="btn secondary" id="dlg-cancel" type="button">Hủy</button>
        <button class="btn" id="dlg-ok" type="button">${escapeHtml(okText)}</button>
      </div>`);
    const input = root.querySelector('#dlg-input');
    input.value = value;
    const errorEl = root.querySelector('#dlg-error');
    const submit = () => {
      const problem = validate ? validate(input.value) : undefined;
      if (problem) { errorEl.textContent = problem; return; }
      closeModal(root);
      resolve(input.value);
    };
    root.querySelector('#dlg-ok').addEventListener('click', submit);
    root.querySelector('#dlg-cancel').addEventListener('click', () => { closeModal(root); resolve(null); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    input.focus();
    input.select();
  });
}

function askForm({ title, fields, okText = 'Lưu' }) {
  return new Promise((resolve) => {
    const root = overlay(`
      <h3>${escapeHtml(title)}</h3>
      <form id="dlg-form">${fields.map((f) => f.checkbox
        ? `<label class="check"><input type="checkbox" id="f-${f.id}" ${f.value ? 'checked' : ''}/> <span>${escapeHtml(f.label)}</span></label>`
        : f.otp
          ? `<div class="dlg-field"><label>${escapeHtml(f.label)}</label>${otpHtml(f.id, 'f-' + f.id)}</div>`
          : `<div class="dlg-field">
              <label for="f-${f.id}">${escapeHtml(f.label)}</label>
              ${f.password
                ? `<div class="pw-row"><input id="f-${f.id}" type="password" autocomplete="off" /><button class="pw-toggle" type="button" data-toggle="f-${f.id}">Hiện</button></div>`
                : `<input id="f-${f.id}" type="text" autocomplete="off" />`}
            </div>`).join('')}
      </form>
      <div class="error" id="dlg-error"></div>
      <div class="dlg-actions">
        <button class="btn secondary" id="dlg-cancel" type="button">Hủy</button>
        <button class="btn" id="dlg-ok" type="button">${escapeHtml(okText)}</button>
      </div>`);
    for (const f of fields) {
      if (!f.checkbox && !f.otp) {
        root.querySelector('#f-' + f.id).value = f.value ?? '';
      }
    }
    wireOtp(root);
    root.querySelectorAll('.pw-toggle').forEach((t) => {
      t.addEventListener('click', () => {
        const input = document.getElementById(t.dataset.toggle);
        if (!input) { return; }
        const showing = input.type === 'text';
        input.type = showing ? 'password' : 'text';
        t.textContent = showing ? 'Hiện' : 'Ẩn';
      });
    });
    const errorEl = root.querySelector('#dlg-error');
    const submit = () => {
      const values = {};
      for (const f of fields) {
        const input = root.querySelector('#f-' + f.id);
        const v = f.checkbox ? input.checked : f.otp ? otpValue(root, f.id) : input.value;
        const problem = f.checkbox ? undefined : (f.validate ? f.validate(v) : undefined);
        if (problem) { errorEl.textContent = problem; return; }
        values[f.id] = v;
      }
      closeModal(root);
      resolve(values);
    };
    root.querySelector('#dlg-ok').addEventListener('click', submit);
    root.querySelector('#dlg-cancel').addEventListener('click', () => { closeModal(root); resolve(null); });
    root.querySelector('#dlg-form').addEventListener('submit', (e) => { e.preventDefault(); submit(); });
    root.querySelector('#f-' + fields[0].id)?.focus();
  });
}

function askConfirm({ title, message, okText = 'OK', danger = false }) {
  return new Promise((resolve) => {
    const root = overlay(`
      <h3>${escapeHtml(title)}</h3>
      <p class="dlg-msg">${escapeHtml(message)}</p>
      <div class="dlg-actions">
        <button class="btn secondary" id="dlg-cancel" type="button">Hủy</button>
        <button class="btn ${danger ? 'danger' : ''}" id="dlg-ok" type="button">${escapeHtml(okText)}</button>
      </div>`);
    root.querySelector('#dlg-ok').addEventListener('click', () => { closeModal(root); resolve(true); });
    root.querySelector('#dlg-cancel').addEventListener('click', () => { closeModal(root); resolve(false); });
    root.querySelector('#dlg-ok').focus();
  });
}

function askChoice({ title, message, choices }) {
  return new Promise((resolve) => {
    const root = overlay(`
      <h3>${escapeHtml(title)}</h3>
      <p class="dlg-msg">${escapeHtml(message)}</p>
      <div class="dlg-actions">
        ${choices.map((c) => `<button class="btn ${c.danger ? 'danger' : ''}" id="dlg-${c.id}" type="button">${escapeHtml(c.label)}</button>`).join('')}
        <button class="btn secondary" id="dlg-cancel" type="button">Hủy</button>
      </div>`);
    for (const c of choices) {
      root.querySelector(`#dlg-${c.id}`).addEventListener('click', () => { closeModal(root); resolve(c.id); });
    }
    root.querySelector('#dlg-cancel').addEventListener('click', () => { closeModal(root); resolve(null); });
  });
}

function askProject(projects, allowCreate) {
  return new Promise((resolve) => {
    const items = projects
      .map((p) => `<button class="dlg-item" data-id="${escapeHtml(p.id)}" type="button"><span>${escapeHtml(displayName(p))}</span><span class="dlg-sub">${p.vars.length} biến</span></button>`)
      .join('');
    const root = overlay(`
      <h3>Chọn dự án</h3>
      <div class="dlg-list">${items || '<div class="empty">Chưa có dự án nào.</div>'}</div>
      ${allowCreate ? '<button class="btn secondary" id="dlg-create" type="button" style="width:100%;margin-top:10px">＋ Dự án mới…</button>' : ''}
      <div class="dlg-actions"><button class="btn secondary" id="dlg-cancel" type="button">Hủy</button></div>`);
    root.querySelectorAll('.dlg-item').forEach((b) => {
      b.addEventListener('click', () => { closeModal(root); resolve({ id: b.dataset.id }); });
    });
    const createBtn = root.querySelector('#dlg-create');
    if (createBtn) {
      createBtn.addEventListener('click', () => { closeModal(root); resolve({ create: true }); });
    }
    root.querySelector('#dlg-cancel').addEventListener('click', () => { closeModal(root); resolve(null); });
  });
}

function toast(msg, isError) {
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' error' : '');
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.classList.add('show'), 10);
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, 3500);
}

// Disables a form's submit button and shows progress text while scrypt runs.
function setBusy(formId, busyText) {
  const form = document.getElementById(formId);
  const btn = form?.querySelector('button[type=submit]');
  const orig = btn ? btn.textContent : '';
  if (btn) {
    btn.disabled = true;
    btn.textContent = busyText;
  }
  return () => {
    if (btn) {
      btn.disabled = false;
      btn.textContent = orig;
    }
  };
}

// ---------- command handling ----------

function checkedKeys() {
  return Array.from(document.querySelectorAll('.var-row input[type=checkbox]'))
    .filter((b) => b.checked)
    .map((b) => b.dataset.key);
}

function activeProjectId() {
  return state.projects.some((p) => p.id === state.activeId) ? state.activeId : state.projects[0]?.id;
}

const NAME_VALIDATE = (v) => (v.trim() ? undefined : 'Vui lòng nhập tên.');
const KEY_VALIDATE = (v) => (KEY_RE.test(v) ? undefined : 'Chỉ dùng chữ, số và dấu gạch dưới, không bắt đầu bằng số.');

async function importEnv() {
  const path = await open({
    multiple: false,
    directory: false,
    filters: [
      { name: 'Env files', extensions: ['env'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (!path) { return; }
  let vars;
  try {
    vars = await invoke('read_env_file', { path });
  } catch (e) {
    toast(String(e), true);
    return;
  }
  if (!vars.length) {
    toast('Không tìm thấy dòng KEY=VALUE hợp lệ.', true);
    return;
  }
  const pick = await askProject(state.projects, true);
  if (!pick) { return; }
  let projectId;
  if (pick.create) {
    const name = await askText({ title: 'Dự án mới', label: 'Tên dự án', validate: NAME_VALIDATE });
    if (name === null) { return; }
    const res = await invoke('add_project', { name });
    projectId = res.project.id;
    setUnlocked(res.payload, projectId);
  } else {
    projectId = pick.id;
  }
  const project = state.projects.find((p) => p.id === projectId);
  const ok = await askConfirm({
    title: 'Nhập biến',
    message: `Nhập ${vars.length} biến vào "${displayName(project)}"? Khóa trùng sẽ bị ghi đè.`,
    okText: 'Nhập',
    danger: true,
  });
  if (!ok) { return; }
  const res = await invoke('import_vars', { projectId, vars });
  setUnlocked(res.payload, projectId);
  toast(`Đã nhập ${res.imported} biến (mặc định ẩn giá trị).`);
}

async function exportEnv(keys) {
  const projectId = activeProjectId();
  if (!projectId) { return; }
  const path = await save({
    defaultPath: '.env',
    filters: [
      { name: 'Env file', extensions: ['env'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (!path) { return; }
  let merge = false;
  if (await invoke('file_exists', { path })) {
    const base = path.split(/[\\/]/).pop();
    const choice = await askChoice({
      title: base,
      message: `${base} đã tồn tại.`,
      choices: [
        { id: 'overwrite', label: 'Ghi đè', danger: true },
        { id: 'merge', label: 'Ghép' },
      ],
    });
    if (!choice) { return; }
    merge = choice === 'merge';
  }
  const written = await invoke('export_env', { path, projectId, keys, merge });
  toast(`Đã xuất ${keys.length} biến tới ${written}.`);
}

async function handleMessage(msg) {
  const PUBLIC = new Set(['setup', 'unlock', 'forgot', 'lock', 'togglePw', 'toggleUnlockMode']);
  if (!PUBLIC.has(msg?.cmd) && state.locked) {
    return;
  }
  switch (msg?.cmd) {
    case 'togglePw': {
      const input = document.getElementById(msg.key);
      const btn = document.querySelector(`[data-cmd=togglePw][data-key=${JSON.stringify(msg.key)}]`);
      if (!input || !btn) { return; }
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.textContent = showing ? 'Hiện' : 'Ẩn';
      return;
    }
    case 'setup': {
      const { password, confirm } = msg;
      if (typeof password !== 'string' || typeof confirm !== 'string') { return; }
      if (!PIN_RE.test(password)) { setSetup('Mật khẩu phải gồm đúng 6 chữ số.'); return; }
      if (password !== confirm) { setSetup('Mật khẩu nhập lại không khớp.'); return; }
      const restore = setBusy('setup-form', 'Đang tạo kho…');
      try {
        setUnlocked(await invoke('setup', { password }));
        toast('Đã tạo kho. Hãy nhớ mật khẩu chính — không thể khôi phục.');
      } catch (e) {
        setLocked(String(e));
      } finally {
        restore();
      }
      return;
    }
    case 'unlock': {
      if (typeof msg.password !== 'string') { return; }
      const restore = setBusy('unlock-form', 'Đang mở khóa…');
      try {
        setUnlocked(await invoke('unlock', { password: msg.password }));
        unlockWithPassword = false; // next lock screen defaults back to OTP
      } catch (e) {
        setLocked(String(e));
      } finally {
        restore();
      }
      return;
    }
    case 'forgot': {
      const ok = await askConfirm({
        title: 'Đặt lại kho',
        message: 'Mật khẩu chính không thể khôi phục. Đặt lại kho sẽ xóa vĩnh viễn toàn bộ biến đã lưu.',
        okText: 'Tiếp tục',
        danger: true,
      });
      if (!ok) { return; }
      const typed = await askText({
        title: 'Xác nhận đặt lại',
        label: 'Gõ RESET để xóa toàn bộ kho',
        validate: (v) => (v === 'RESET' ? undefined : 'Gõ RESET (chữ hoa) để xác nhận.'),
      });
      if (typed !== 'RESET') { return; }
      invoke('reset');
      setSetup();
      toast('Đã đặt lại kho. Đặt mật khẩu chính mới để bắt đầu lại.');
      return;
    }
    case 'lock': {
      invoke('lock');
      setLocked();
      return;
    }
    case 'changePw': {
      const form = await askForm({
        title: 'Đổi mật khẩu',
        fields: [
          { id: 'old', label: 'Mật khẩu hiện tại (mật khẩu dài thì gõ vào ô này)', password: true },
          { id: 'new', label: 'Mã PIN mới — 6 chữ số', otp: true },
          { id: 'confirm', label: 'Nhập lại mã PIN', otp: true },
        ],
        okText: 'Đổi mật khẩu',
      });
      if (form === null) { return; }
      if (!PIN_RE.test(form.new)) { toast('Mã PIN phải gồm đúng 6 chữ số.', true); return; }
      if (form.new !== form.confirm) { toast('Mã PIN nhập lại không khớp.', true); return; }
      try {
        setUnlocked(await invoke('change_password', { old: form.old, new: form.new }));
        toast('Đã đổi mật khẩu. Mật khẩu mới có hiệu lực ngay.');
      } catch (e) {
        toast(String(e), true);
      }
      return;
    }
    case 'toggleUnlockMode':
      unlockWithPassword = !unlockWithPassword;
      render();
      return;
    case 'selectProject':
      state = { ...state, activeId: msg.key, selectedKeys: new Set(), revealKeys: new Set() };
      render();
      return;
    case 'selectionChanged':
      if (Array.isArray(msg.keys)) {
        state.selectedKeys = new Set(msg.keys.filter((k) => typeof k === 'string'));
      }
      return;
    case 'addProject': {
      const name = await askText({ title: 'Dự án mới', label: 'Tên dự án', placeholder: 'Tên dự án', validate: NAME_VALIDATE });
      if (name === null) { return; }
      const res = await invoke('add_project', { name });
      setUnlocked(res.payload, res.project.id);
      return;
    }
    case 'renameProject': {
      const project = state.projects.find((p) => p.id === msg.key);
      if (!project || project.shared) { return; }
      const name = await askText({ title: 'Đổi tên dự án', label: 'Tên dự án', value: project.name, validate: NAME_VALIDATE });
      if (name === null) { return; }
      setUnlocked(await invoke('rename_project', { id: project.id, name }), project.id);
      return;
    }
    case 'removeProject': {
      const project = state.projects.find((p) => p.id === msg.key);
      if (!project || project.shared) { return; }
      const ok = await askConfirm({
        title: 'Xóa dự án',
        message: `Xóa dự án "${project.name}" và ${project.vars.length} biến của nó?`,
        okText: 'Xóa',
        danger: true,
      });
      if (!ok) { return; }
      setUnlocked(await invoke('remove_project', { id: project.id }));
      return;
    }
    case 'addVar': {
      const projectId = activeProjectId();
      if (!projectId) { toast('Hãy tạo một dự án trước.', true); return; }
      const form = await askForm({
        title: 'Thêm biến',
        fields: [
          { id: 'key', label: 'Tên biến', validate: KEY_VALIDATE },
          { id: 'value', label: 'Giá trị', password: true },
          { id: 'secret', label: 'Bí mật (hiện dạng ••••)', checkbox: true, value: true },
        ],
        okText: 'Thêm',
      });
      if (form === null) { return; }
      setUnlocked(await invoke('add_var', { projectId, key: form.key, value: form.value, secret: form.secret }), projectId);
      return;
    }
    case 'editVar': {
      const projectId = activeProjectId();
      const project = projectId ? state.projects.find((p) => p.id === projectId) : undefined;
      if (!project) { return; }
      const local = project.vars.find((v) => v.key === msg.key);
      const shared = sharedPool()?.vars.find((v) => v.key === msg.key);
      const existing = local ?? shared;
      if (!existing) { return; }
      const form = await askForm({
        title: local && !shared ? `Sửa ${existing.key}` : `Ghi đè ${existing.key}`,
        fields: [
          { id: 'value', label: `Giá trị cho ${existing.key}`, value: existing.value, password: true },
          { id: 'secret', label: 'Bí mật (hiện dạng ••••)', checkbox: true, value: existing.secret },
        ],
        okText: 'Lưu',
      });
      if (form === null) { return; }
      // saving a shared-sourced key creates the local override
      setUnlocked(await invoke('add_var', { projectId: project.id, key: existing.key, value: form.value, secret: form.secret }), project.id);
      return;
    }
    case 'removeVar': {
      const projectId = activeProjectId();
      if (!projectId) { return; }
      const ok = await askConfirm({
        title: 'Xóa biến',
        message: `Xóa biến ${msg.key}?`,
        okText: 'Xóa',
        danger: true,
      });
      if (!ok) { return; }
      setUnlocked(await invoke('remove_var', { projectId, key: msg.key }), projectId);
      return;
    }
    case 'copyVar': {
      const projectId = activeProjectId();
      const project = projectId ? state.projects.find((p) => p.id === projectId) : undefined;
      const local = project?.vars.find((v) => v.key === msg.key);
      const shared = sharedPool()?.vars.find((v) => v.key === msg.key);
      const v = local ?? shared;
      if (!v) { return; }
      copyText(v.value); // copies the real value even while masked
      toast(`Đã copy ${v.key}.`);
      return;
    }
    case 'reveal': {
      const revealKeys = new Set(state.revealKeys);
      if (revealKeys.has(msg.key)) {
        revealKeys.delete(msg.key);
      } else {
        revealKeys.add(msg.key);
      }
      state = { ...state, revealKeys };
      render();
      return;
    }
    case 'import':
      await importEnv();
      return;
    case 'export':
      if (Array.isArray(msg.keys)) {
        await exportEnv(msg.keys.filter((k) => typeof k === 'string'));
      }
      return;
  }
}

// ---------- delegated events (survive re-render via #app) ----------

function bindEvents() {
  const app = document.getElementById('app');
  app.addEventListener('click', (e) => {
    const el = e.target.closest('[data-cmd]');
    if (!el) { return; }
    if (el.tagName === 'BUTTON' && el.type !== 'button' && el.closest('form')) { return; }
    const msg = { cmd: el.dataset.cmd, key: el.dataset.key };
    if (el.dataset.cmd === 'export') { msg.keys = checkedKeys(); }
    handleMessage(msg);
  });
  app.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.id === 'unlock-form') {
      const password = unlockWithPassword
        ? document.getElementById('password')?.value
        : otpValue(document, 'pin');
      if (!password) { return; }
      handleMessage({ cmd: 'unlock', password });
      if (!unlockWithPassword) { setOtpValue(document, 'pin', ''); }
      else { const el = document.getElementById('password'); if (el) { el.value = ''; } }
    } else if (e.target.id === 'setup-form') {
      handleMessage({
        cmd: 'setup',
        password: otpValue(document, 'pin'),
        confirm: otpValue(document, 'pin2'),
      });
      setOtpValue(document, 'pin', '');
      setOtpValue(document, 'pin2', '');
    }
  });
  app.addEventListener('change', (e) => {
    if (e.target.matches('.var-row input[type=checkbox]')) {
      const keys = checkedKeys();
      const count = document.getElementById('count');
      if (count) { count.textContent = `Đã chọn ${keys.length}`; }
      const btn = document.querySelector('[data-cmd=export]');
      if (btn) { btn.disabled = keys.length === 0; }
      handleMessage({ cmd: 'selectionChanged', keys });
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && (e.key === 'l' || e.key === 'L')) {
      e.preventDefault();
      if (!state.locked) {
        handleMessage({ cmd: 'lock' });
      }
    }
  });
}

async function init() {
  bindEvents();
  try {
    const s = await invoke('vault_state');
    if (s.kind === 'setup') {
      setSetup();
    } else if (s.kind === 'unlocked') {
      setUnlocked(s.payload);
    } else {
      setLocked();
    }
  } catch (e) {
    setLocked('File kho bị lỗi. Dùng "Quên mật khẩu?" để đặt lại (dữ liệu sẽ mất).');
  }
}

init();
