// Env Vault desktop UI — app shell (the "App.jsx"): owns render(), event
// binding and command routing. Screens/components live in ./components/.
// Port of the extension's panel.ts + extension.ts message handling, adapted
// from the VS Code webview bridge to Tauri invoke().

import { api } from './api.js';
import {
  state, onRender, patchState,
  setUnlocked, setLocked, setSetup,
  sharedPool, displayName, activeProjectId,
} from './state.js';
import { copyText } from './utils.js';
import { otpValue, setOtpValue, wireOtp } from './components/otp.js';
import { askText, askForm, askConfirm, askChoice, askProject, toast } from './components/dialogs.js';
import { lockHtml, setupHtml } from './components/auth.js';
import { unlockedHtml } from './components/unlocked.js';

const { open, save } = window.__TAURI__.dialog;

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// master password is a 6-digit PIN
const PIN_RE = /^\d{6}$/;

const NAME_VALIDATE = (v) => (v.trim() ? undefined : 'Vui lòng nhập tên.');
const KEY_VALIDATE = (v) => (KEY_RE.test(v) ? undefined : 'Chỉ dùng chữ, số và dấu gạch dưới, không bắt đầu bằng số.');

// distinct group names of a project: defined groups first, then var groups
function groupNamesOf(projectId) {
  const project = state.projects.find((p) => p.id === projectId);
  return [...new Set([
    ...(project?.groups ?? []).map((g) => g.name),
    ...(project?.vars ?? []).map((v) => v.group).filter(Boolean),
  ])];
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

// ---------- rendering ----------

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

// ---------- flows (import/export/backup) ----------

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
    vars = await api.readEnvFile(path);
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
    const res = await api.addProject(name);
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
  const res = await api.importVars(projectId, vars);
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
  if (await api.fileExists(path)) {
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
  const written = await api.exportEnv(path, projectId, keys, merge);
  toast(`Đã xuất ${keys.length} biến tới ${written}.`);
}

async function backupVault() {
  const pin = await askText({ title: 'Sao lưu kho', label: 'Nhập mật khẩu hiện tại để xác nhận', password: true });
  if (pin === null) { return; }
  const path = await save({
    defaultPath: 'env-vault-backup.envvault',
    filters: [{ name: 'Env Vault backup', extensions: ['envvault'] }],
  });
  if (!path) { return; }
  try {
    const written = await api.exportBackup(path, pin);
    toast(`Đã lưu backup tại ${written}. File này mang sang máy khác để khôi phục.`);
  } catch (e) {
    toast(String(e), true);
  }
}

async function restoreBackup() {
  const path = await open({
    multiple: false,
    directory: false,
    filters: [
      { name: 'Env Vault backup', extensions: ['envvault'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (!path) { return; }
  const pin = await askText({ title: 'Khôi phục backup', label: 'Mật khẩu của file backup', password: true });
  if (pin === null) { return; }
  try {
    setUnlocked(await api.importBackup(path, pin));
    toast('Đã khôi phục kho từ backup. Vault này đã gắn với máy hiện tại.');
  } catch (e) {
    toast(String(e), true);
  }
}

// ---------- command handling ----------

function checkedKeys() {
  return Array.from(document.querySelectorAll('.var-row input[type=checkbox]'))
    .filter((b) => b.checked)
    .map((b) => b.dataset.key);
}

async function handleMessage(msg) {
  const PUBLIC = new Set(['setup', 'unlock', 'forgot', 'lock', 'togglePw', 'toggleUnlockMode', 'restoreBackup']);
  if (!PUBLIC.has(msg?.cmd) && state.locked) {
    return;
  }
  switch (msg?.cmd) {
    case 'backup':
      await backupVault();
      return;
    case 'restoreBackup':
      await restoreBackup();
      return;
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
        setUnlocked(await api.setup(password));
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
        setUnlocked(await api.unlock(msg.password));
        state.unlockWithPassword = false; // next lock screen defaults back to OTP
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
      api.reset();
      setSetup();
      toast('Đã đặt lại kho. Đặt mật khẩu chính mới để bắt đầu lại.');
      return;
    }
    case 'lock': {
      api.lock();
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
        setUnlocked(await api.changePassword(form.old, form.new));
        toast('Đã đổi mật khẩu. Mật khẩu mới có hiệu lực ngay.');
      } catch (e) {
        toast(String(e), true);
      }
      return;
    }
    case 'toggleUnlockMode':
      patchState({ unlockWithPassword: !state.unlockWithPassword });
      return;
    case 'selectProject':
      patchState({ activeId: msg.key, selectedKeys: new Set(), revealKeys: new Set() });
      return;
    case 'selectionChanged':
      if (Array.isArray(msg.keys)) {
        state.selectedKeys = new Set(msg.keys.filter((k) => typeof k === 'string'));
      }
      return;
    case 'addProject': {
      const name = await askText({ title: 'Dự án mới', label: 'Tên dự án', placeholder: 'Tên dự án', validate: NAME_VALIDATE });
      if (name === null) { return; }
      const res = await api.addProject(name);
      setUnlocked(res.payload, res.project.id);
      return;
    }
    case 'renameProject': {
      const project = state.projects.find((p) => p.id === msg.key);
      if (!project || project.shared) { return; }
      const name = await askText({ title: 'Đổi tên dự án', label: 'Tên dự án', value: project.name, validate: NAME_VALIDATE });
      if (name === null) { return; }
      setUnlocked(await api.renameProject(project.id, name), project.id);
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
      setUnlocked(await api.removeProject(project.id));
      return;
    }
    case 'addGroup': {
      const projectId = activeProjectId();
      if (!projectId) { toast('Hãy tạo một dự án trước.', true); return; }
      const form = await askForm({
        title: 'Nhóm mới',
        fields: [
          { id: 'name', label: 'Tên nhóm', validate: NAME_VALIDATE },
          { id: 'note', label: 'Ghi chú (hover vào nhóm sẽ hiện)', placeholder: 'vd: Config Firebase cho app' },
        ],
        okText: 'Tạo nhóm',
      });
      if (form === null) { return; }
      try {
        setUnlocked(await api.addGroup(projectId, form.name, form.note?.trim() || null), projectId);
      } catch (e) {
        toast(String(e), true);
      }
      return;
    }
    case 'editGroup': {
      const projectId = msg.project ?? activeProjectId();
      const project = projectId ? state.projects.find((p) => p.id === projectId) : undefined;
      if (!project) { return; }
      const def = (project.groups ?? []).find((g) => g.name === msg.key);
      const form = await askForm({
        title: 'Sửa nhóm',
        fields: [
          { id: 'name', label: 'Tên nhóm', value: msg.key, validate: NAME_VALIDATE },
          { id: 'note', label: 'Ghi chú (hover vào nhóm sẽ hiện)', value: def?.note ?? '' },
        ],
        okText: 'Lưu',
      });
      if (form === null) { return; }
      try {
        setUnlocked(await api.updateGroup(projectId, msg.key, form.name.trim(), form.note?.trim() || null), projectId);
      } catch (e) {
        toast(String(e), true);
      }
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
          { id: 'group', label: 'Nhóm — chọn hoặc gõ tên mới', list: groupNamesOf(projectId), placeholder: 'vd: Firebase config' },
        ],
        okText: 'Thêm',
      });
      if (form === null) { return; }
      setUnlocked(await api.addVar(projectId, form.key, form.value, form.secret, form.group?.trim() || null), projectId);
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
          { id: 'group', label: 'Nhóm — chọn hoặc gõ tên mới', list: groupNamesOf(project.id), value: existing.group ?? '', placeholder: 'vd: Firebase config' },
        ],
        okText: 'Lưu',
      });
      if (form === null) { return; }
      // saving a shared-sourced key creates the local override
      setUnlocked(await api.addVar(project.id, existing.key, form.value, form.secret, form.group?.trim() || null), project.id);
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
      setUnlocked(await api.removeVar(projectId, msg.key), projectId);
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
    case 'reveal':
      patchState({ revealKeys: toggleKey(state.revealKeys, msg.key) });
      return;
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

function toggleKey(set, key) {
  const next = new Set(set);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  return next;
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
      const password = state.unlockWithPassword
        ? document.getElementById('password')?.value
        : otpValue(document, 'pin');
      if (!password) { return; }
      handleMessage({ cmd: 'unlock', password });
      if (!state.unlockWithPassword) { setOtpValue(document, 'pin', ''); }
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
    const s = await api.vaultState();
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

onRender(render);
init();
