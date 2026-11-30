import * as vscode from 'vscode';
import { EnvProject, EnvVar, VaultPayload } from './vaultCrypto';
export interface PanelState {
  locked: boolean;
  setup: boolean;
  error?: string;
  projects: EnvProject[];
  activeId?: string;
  revealKeys: Set<string>;
  selectedKeys: Set<string>;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function nonce(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

const CSS = `
  body { font-family: var(--vscode-font-family); font-size: 13px; padding: 16px; margin: 0; color: var(--vscode-foreground); max-width: 640px; }
  h2 { font-size: 14px; font-weight: 600; margin: 0; }
  .toolbar { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 14px; }
  .actions { display: flex; gap: 4px; }
  .icon-btn { background: none; border: none; cursor: pointer; font-size: 14px; padding: 4px 7px; border-radius: 4px; color: var(--vscode-foreground); opacity: .75; line-height: 1; }
  .icon-btn:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground); }
  .icon-btn:disabled { opacity: .3; cursor: default; }
  .btn { padding: 5px 12px; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 4px; cursor: pointer; font-size: 12px; font-family: inherit; }
  .btn:hover { background: var(--vscode-button-hoverBackground); }
  .btn:disabled { opacity: .4; cursor: default; }
  .btn.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  .btn.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .project-row { display: flex; align-items: center; gap: 8px; margin-bottom: 16px; }
  select, input { font-family: var(--vscode-font-family); font-size: 12px; padding: 5px 8px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, var(--vscode-dropdown-border)); border-radius: 4px; outline: none; }
  select { flex: 1; }
  input:focus { border-color: var(--vscode-focusBorder); }
  .vars { display: flex; flex-direction: column; gap: 2px; border-top: 1px solid var(--vscode-panel-border); padding-top: 10px; }
  .var { display: flex; align-items: center; gap: 8px; padding: 5px 4px; border-radius: 4px; }
  .var:hover { background: var(--vscode-list-hoverBackground); }
  .var input[type=checkbox] { margin: 0; }
  .vkey { font-family: var(--vscode-editor-font-family); font-size: 12px; font-weight: 600; min-width: 140px; }
  .vval { flex: 1; font-family: var(--vscode-editor-font-family); font-size: 12px; color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .empty { padding: 24px 0; text-align: center; color: var(--vscode-descriptionForeground); }
  .state { padding: 20px 0; text-align: center; color: var(--vscode-descriptionForeground); }
  .error { color: var(--vscode-errorForeground); margin: 8px 0; }
  .auth-wrap { min-height: calc(100vh - 32px); display: flex; align-items: center; justify-content: center; }
  .auth-card { width: 360px; background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background)); border: 1px solid var(--vscode-panel-border); border-radius: 8px; padding: 24px; box-sizing: border-box; }
  .auth-badge { width: 48px; height: 48px; margin: 0 auto 12px; border-radius: 50%; background: var(--vscode-button-background); color: var(--vscode-button-foreground); display: flex; align-items: center; justify-content: center; font-size: 22px; }
  .auth-title { font-size: 15px; font-weight: 600; text-align: center; margin: 0 0 4px; }
  .auth-sub { font-size: 12px; color: var(--vscode-descriptionForeground); text-align: center; margin: 0 0 16px; }
  .auth-card form { display: flex; flex-direction: column; gap: 10px; }
  .auth-card label { font-size: 11px; font-weight: 600; color: var(--vscode-descriptionForeground); }
  .auth-card input { width: 100%; box-sizing: border-box; padding: 7px 10px; font-size: 12px; }
  .pw-row { position: relative; }
  .pw-row input { padding-right: 60px; }
  .pw-toggle { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); background: none; border: none; cursor: pointer; font-size: 11px; color: var(--vscode-textLink-foreground); padding: 2px 4px; }
  .pw-meter { height: 4px; border-radius: 2px; background: var(--vscode-input-background); overflow: hidden; }
  .pw-meter-fill { height: 100%; width: 0; border-radius: 2px; transition: width .2s, background .2s; }
  .pw-meter.weak .pw-meter-fill { background: var(--vscode-errorForeground); }
  .pw-meter.fair .pw-meter-fill { background: var(--vscode-editorWarning-foreground, #e2b93d); }
  .pw-meter.strong .pw-meter-fill { background: var(--vscode-testingIconPassed, #73c991); }
  .pw-note { display: flex; justify-content: space-between; font-size: 11px; color: var(--vscode-descriptionForeground); }
  .auth-card .btn { width: 100%; padding: 7px 0; margin-top: 4px; }
  .hint { font-size: 11px; color: var(--vscode-descriptionForeground); }
  .link { color: var(--vscode-textLink-foreground); cursor: pointer; font-size: 11px; text-decoration: underline; background: none; border: none; font-family: inherit; padding: 0; align-self: center; }
  .count { font-size: 11px; color: var(--vscode-descriptionForeground); }
`;

function lockHtml(error: string | undefined, script: string): string {
  return `<div class="auth-wrap"><div class="auth-card">
    <div class="auth-badge">🔒</div>
    <h2 class="auth-title">Env Vault is locked</h2>
    <p class="auth-sub">Enter your master password to continue.</p>
    <form id="unlock-form">
      <div class="pw-row">
        <input id="password" type="password" placeholder="Master password" autocomplete="off" autofocus />
        <button class="pw-toggle" type="button" data-toggle="password">Show</button>
      </div>
      <button class="btn" type="submit">Unlock</button>
    </form>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
    <button class="link" data-cmd="forgot" type="button" style="margin-top:12px">Forgot password?</button>
  </div></div>${script}`;
}

function setupHtml(error: string | undefined, script: string): string {
  return `<div class="auth-wrap"><div class="auth-card">
    <div class="auth-badge">🔐</div>
    <h2 class="auth-title">Create your vault</h2>
    <p class="auth-sub">Set a master password. It encrypts everything on disk and cannot be recovered.</p>
    <form id="setup-form">
      <div>
        <label for="password">Master password</label>
        <div class="pw-row">
          <input id="password" type="password" placeholder="At least 8 characters" autocomplete="new-password" autofocus data-meter />
          <button class="pw-toggle" type="button" data-toggle="password">Show</button>
        </div>
        <div class="pw-meter" id="meter"><div class="pw-meter-fill"></div></div>
        <div class="pw-note"><span id="meter-label"></span><span>min 8 characters</span></div>
      </div>
      <div>
        <label for="password2">Confirm password</label>
        <input id="password2" type="password" placeholder="Repeat master password" autocomplete="new-password" />
      </div>
      <button class="btn" type="submit">Create vault</button>
    </form>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
    <div class="hint" style="text-align:center;margin-top:12px">Lost password = vault must be reset and all data is lost.</div>
  </div></div>${script}`;
}

function varRowHtml(v: EnvVar, reveal: boolean, checked: boolean): string {
  const shown = reveal ? escapeHtml(v.value) : '••••••••';
  return `<div class="var">
    <input type="checkbox" data-key="${escapeHtml(v.key)}" ${checked ? 'checked' : ''} />
    <span class="vkey">${escapeHtml(v.key)}</span>
    <span class="vval">${shown}</span>
    <button class="icon-btn" data-cmd="reveal" data-key="${escapeHtml(v.key)}" title="${reveal ? 'Hide' : 'Show'} value">${reveal ? '◉' : '👁'}</button>
    <button class="icon-btn" data-cmd="editVar" data-key="${escapeHtml(v.key)}" title="Edit">✎</button>
    <button class="icon-btn" data-cmd="removeVar" data-key="${escapeHtml(v.key)}" title="Delete">🗑</button>
  </div>`;
}

function unlockedHtml(state: PanelState, script: string): string {
  const active = state.projects.find((p) => p.id === state.activeId) ?? state.projects[0];
  const options = state.projects
    .map((p) => `<option value="${escapeHtml(p.id)}" ${active && p.id === active.id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)
    .join('');
  const projectRow = `<div class="project-row">
    <select id="project-select" ${state.projects.length ? '' : 'disabled'}>${options || '<option>No project</option>'}</select>
    <button class="icon-btn" data-cmd="addProject" title="New project">＋</button>
    <button class="icon-btn" data-cmd="renameProject" title="Rename project" ${active ? '' : 'disabled'}>✎</button>
    <button class="icon-btn" data-cmd="removeProject" title="Delete project" ${active ? '' : 'disabled'}>🗑</button>
  </div>`;

  const vars = active?.vars ?? [];
  const body = active
    ? (vars.length
      ? `<div class="vars">${vars.map((v) => varRowHtml(v, state.revealKeys.has(v.key), state.selectedKeys.has(v.key))).join('')}</div>`
      : '<div class="empty">No variables yet. Add one or import a .env file.</div>')
    : '<div class="empty">Create a project to get started.</div>';

  return `<div class="toolbar">
    <h2>Env Vault</h2>
    <div class="actions">
      <button class="btn secondary" data-cmd="addVar" ${active ? '' : 'disabled'}>＋ Add var</button>
      <button class="btn secondary" data-cmd="import" ${active ? '' : 'disabled'}>Import .env</button>
      <button class="icon-btn" data-cmd="lock" title="Lock vault">🔒</button>
    </div>
  </div>
  ${projectRow}
  ${body}
  <div class="toolbar" style="margin-top:16px">
    <span class="count" id="count">${state.selectedKeys.size} selected</span>
    <button class="btn" data-cmd="export" ${state.selectedKeys.size ? '' : 'disabled'}>Export selected</button>
  </div>${script}`;
}

export class VaultPanel {
  private panel: vscode.WebviewPanel | undefined;
  private state: PanelState = {
    locked: true,
    setup: false,
    projects: [],
    revealKeys: new Set(),
    selectedKeys: new Set(),
  };

  constructor(private readonly onMessage: (msg: any) => void) {}

  setState(next: Partial<PanelState>): void {
    this.state = { ...this.state, ...next };
    this.render();
  }

  getState(): PanelState {
    return this.state;
  }

  /** Selection is already reflected in the DOM; re-rendering would reset scroll. */
  setSelectedKeys(keys: string[]): void {
    this.state = { ...this.state, selectedKeys: new Set(keys) };
  }

  setLocked(locked: boolean, error?: string): void {
    this.state = {
      locked,
      setup: false,
      error,
      projects: [],
      revealKeys: new Set(),
      selectedKeys: new Set(),
    };
    this.render();
  }

  setSetup(error?: string): void {
    this.state = {
      locked: true,
      setup: true,
      error,
      projects: [],
      revealKeys: new Set(),
      selectedKeys: new Set(),
    };
    this.render();
  }

  setPayload(payload: VaultPayload, activeId?: string, error?: string): void {
    const requested = activeId ?? this.state.activeId;
    const next = payload.projects.find((p) => p.id === requested) ?? payload.projects[0];
    const available = new Set(next?.vars.map((v) => v.key) ?? []);
    this.state = {
      locked: false,
      setup: false,
      error,
      projects: payload.projects,
      activeId: next?.id,
      revealKeys: new Set([...this.state.revealKeys].filter((k) => available.has(k))),
      selectedKeys: new Set([...this.state.selectedKeys].filter((k) => available.has(k))),
    };
    this.render();
  }

  show(): void {
    if (this.panel) {
      this.panel.reveal();
      this.render();
      return;
    }
    this.panel = vscode.window.createWebviewPanel(
      'envVault',
      'Env Vault',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    this.panel.webview.onDidReceiveMessage((msg) => this.onMessage(msg));
    this.panel.onDidDispose(() => {
      this.panel = undefined;
      this.didClose?.();
    });
    this.render();
  }

  /** Called by the host when the user closes the tab. */
  didClose: (() => void) | undefined = undefined;

  render(): void {
    const target = this.panel?.webview;
    if (!target) {
      return;
    }
    const n = nonce();
    const script = `<script nonce="${n}">
      const vscode = acquireVsCodeApi();
      const checkedKeys = () => Array.from(document.querySelectorAll('.var input[type=checkbox]'))
        .filter((b) => b.checked).map((b) => b.dataset.key);
      document.body.addEventListener('click', (e) => {
        const el = e.target.closest('[data-cmd]');
        if (!el) { return; }
        if (el.tagName === 'BUTTON' && el.type !== 'button' && el.closest('form')) { return; }
        const msg = { cmd: el.dataset.cmd, key: el.dataset.key };
        if (el.dataset.cmd === 'export') { msg.keys = checkedKeys(); }
        vscode.postMessage(msg);
      });
      document.querySelectorAll('.pw-toggle').forEach((t) => {
        t.addEventListener('click', () => {
          const input = document.querySelector('input#' + t.dataset.toggle);
          if (!input) { return; }
          const showing = input.type === 'text';
          input.type = showing ? 'password' : 'text';
          t.textContent = showing ? 'Show' : 'Hide';
        });
      });
      const meter = document.getElementById('meter');
      const meterLabel = document.getElementById('meter-label');
      const pwInput = document.querySelector('input[data-meter]');
      if (meter && pwInput) {
        const score = (v) => {
          if (v.length < 8) { return 'weak'; }
          let bits = 0;
          if (/[a-z]/.test(v)) { bits++; }
          if (/[A-Z]/.test(v)) { bits++; }
          if (/[0-9]/.test(v)) { bits++; }
          if (/[^A-Za-z0-9]/.test(v)) { bits++; }
          if (v.length >= 12 && bits >= 3) { return 'strong'; }
          if (bits >= 3 || v.length >= 12) { return 'fair'; }
          return 'fair';
        };
        const fill = meter.querySelector('.pw-meter-fill');
        const labels = { weak: 'Too short', fair: 'Fair', strong: 'Strong' };
        pwInput.addEventListener('input', () => {
          const cls = score(pwInput.value);
          meter.className = 'pw-meter ' + cls;
          fill.style.width = (cls === 'weak' ? 30 : cls === 'fair' ? 65 : 100) + '%';
          meterLabel.textContent = pwInput.value ? labels[cls] : '';
        });
      }
      const unlockForm = document.getElementById('unlock-form');
      if (unlockForm) {
        unlockForm.addEventListener('submit', (e) => {
          e.preventDefault();
          vscode.postMessage({ cmd: 'unlock', password: document.getElementById('password').value });
          document.getElementById('password').value = '';
        });
      }
      const setupForm = document.getElementById('setup-form');
      if (setupForm) {
        setupForm.addEventListener('submit', (e) => {
          e.preventDefault();
          vscode.postMessage({
            cmd: 'setup',
            password: document.getElementById('password').value,
            confirm: document.getElementById('password2').value,
          });
          document.getElementById('password').value = '';
          document.getElementById('password2').value = '';
        });
      }
      const sel = document.getElementById('project-select');
      if (sel) {
        sel.addEventListener('change', () => vscode.postMessage({ cmd: 'selectProject', id: sel.value }));
      }
      const count = document.getElementById('count');
      if (count) {
        const boxes = Array.from(document.querySelectorAll('.var input[type=checkbox]'));
        const tick = () => {
          const keys = checkedKeys();
          count.textContent = keys.length + ' selected';
          const btn = document.querySelector('[data-cmd=export]');
          if (btn) { btn.disabled = keys.length === 0; }
          vscode.postMessage({ cmd: 'selectionChanged', keys });
        };
        boxes.forEach((b) => b.addEventListener('change', tick));
      }
    </script>`;
    const html = this.state.setup
      ? setupHtml(this.state.error, script)
      : this.state.locked
        ? lockHtml(this.state.error, script)
        : unlockedHtml(this.state, script);
    target.html = `<!DOCTYPE html><html><head><meta charset="UTF-8">
      <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${n}';">
      <style>${CSS}</style></head><body>${html}</body></html>`;
  }

  dispose(): void {
    this.didClose = undefined; // host teardown, not a user tab close
    this.panel?.dispose();
    this.panel = undefined;
  }
}
