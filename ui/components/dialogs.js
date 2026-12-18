// Modal dialogs + toast. Each askX() returns a Promise of the user's input
// (null = canceled), so callers read like sequential code.

import { escapeHtml } from '../utils.js';
import { displayName } from '../state.js';
import { otpHtml, otpValue, wireOtp } from './otp.js';

export function overlay(innerHtml) {
  const root = document.createElement('div');
  root.className = 'overlay';
  root.innerHTML = `<div class="dialog">${innerHtml}</div>`;
  document.body.appendChild(root);
  return root;
}

export function closeModal(root) {
  root.remove();
}

export function askText({ title, label, value = '', password = false, placeholder = '', validate, okText = 'OK' }) {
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

export function askForm({ title, fields, okText = 'Lưu' }) {
  return new Promise((resolve) => {
    const root = overlay(`
      <h3>${escapeHtml(title)}</h3>
      <form id="dlg-form">${fields.map((f) => f.checkbox
        ? `<label class="check"><input type="checkbox" id="f-${f.id}" ${f.value ? 'checked' : ''}/> <span>${escapeHtml(f.label)}</span></label>`
        : f.otp
          ? `<div class="dlg-field"><label>${escapeHtml(f.label)}</label>${otpHtml(f.id, 'f-' + f.id)}</div>`
          : f.list
            ? `<div class="dlg-field">
                <label for="f-${f.id}">${escapeHtml(f.label)}</label>
                <input id="f-${f.id}" type="text" list="dl-${f.id}" autocomplete="off" placeholder="${escapeHtml(f.placeholder ?? '')}" />
                <datalist id="dl-${f.id}">${f.list.map((n) => `<option value="${escapeHtml(n)}"></option>`).join('')}</datalist>
              </div>`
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

export function askConfirm({ title, message, okText = 'OK', danger = false }) {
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

export function askChoice({ title, message, choices }) {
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

export function askProject(projects, allowCreate) {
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

export function toast(msg, isError) {
  const el = document.createElement('div');
  el.className = 'toast' + (isError ? ' error' : '');
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.classList.add('show'), 10);
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, 3500);
}
