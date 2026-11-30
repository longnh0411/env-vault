import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { formatEnv, mergeEnv, parseEnvFile } from './envFile';
import { VaultPanel } from './panel';
import { WrongPasswordError } from './vaultCrypto';
import { VaultState, VaultStore } from './vaultStore';

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MIN_PASSWORD = 8;

export function activate(context: vscode.ExtensionContext): void {
  const store = new VaultStore(context.globalStorageUri);
  const panel = new VaultPanel((msg) => void handleMessage(msg));

  function syncPanel(): void {
    if (!store.isUnlocked()) {
      panel.setLocked(true);
      return;
    }
    panel.setPayload(store.getPayload(), panel.getState().activeId);
  }

  async function setupVault(password: string, confirm: string): Promise<void> {
    if (password.length < MIN_PASSWORD) {
      panel.setSetup(`Password must be at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      panel.setSetup('Passwords do not match.');
      return;
    }
    try {
      await store.setup(password);
    } catch (err) {
      panel.setLocked(true, (err as Error).message);
      return;
    }
    panel.setPayload(store.getPayload());
    void vscode.window.showInformationMessage('Env Vault created. Remember the master password — it cannot be recovered.');
  }

  async function loadVault(): Promise<void> {
    let state: VaultState;
    try {
      state = store.load();
    } catch (err) {
      void vscode.window.showErrorMessage(`Env Vault file is unreadable: ${(err as Error).message}`);
      panel.setLocked(true, 'Vault file is unreadable. Use Reset Vault to start over (stored data will be lost).');
      return;
    }
    if (state.kind === 'setup') {
      panel.setSetup();
      return;
    }
    if (state.kind === 'unlocked') {
      panel.setPayload(state.payload, panel.getState().activeId);
      return;
    }
    panel.setLocked(true);
  }

  async function openPanel(): Promise<void> {
    panel.show();
    await loadVault();
  }

  // Closing the tab re-locks: the key never outlives the visible panel.
  panel.didClose = () => {
    store.lock();
    syncPanel();
  };

  async function activeProjectId(): Promise<string | undefined> {
    const payload = store.getPayload();
    const current = panel.getState().activeId;
    return payload.projects.some((p) => p.id === current) ? current : payload.projects[0]?.id;
  }

  async function pickProject(allowCreate: boolean): Promise<string | undefined> {
    const payload = store.getPayload();
    const items: (vscode.QuickPickItem & { id?: string; create?: boolean })[] = payload.projects.map((p) => ({
      label: p.name,
      description: `${p.vars.length} vars`,
      id: p.id,
    }));
    if (allowCreate) {
      items.push({ label: '$(add) New project…', create: true });
    }
    const picked = await vscode.window.showQuickPick(items, { placeHolder: 'Select a project', ignoreFocusOut: true });
    if (!picked) {
      return undefined;
    }
    if (picked.create) {
      const name = await vscode.window.showInputBox({ prompt: 'Project name', ignoreFocusOut: true });
      if (!name || !name.trim()) {
        return undefined;
      }
      return store.addProject(name).id;
    }
    return picked.id;
  }

  async function importEnv(): Promise<void> {
    if (!store.isUnlocked()) {
      void vscode.window.showWarningMessage('Unlock Env Vault first.');
      return;
    }
    const files = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: 'Import',
      defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
      filters: { 'Env files': ['env'], 'All files': ['*'] },
    });
    if (!files?.length) {
      return;
    }
    const file = files[0];
    let text: string;
    try {
      text = fs.readFileSync(file.fsPath, 'utf8');
    } catch (err) {
      void vscode.window.showErrorMessage(`Cannot read file: ${(err as Error).message}`);
      return;
    }
    const vars = parseEnvFile(text);
    if (!vars.length) {
      void vscode.window.showWarningMessage('No valid KEY=VALUE entries found.');
      return;
    }
    const projectId = await pickProject(true);
    if (!projectId) {
      return;
    }
    const project = store.getProject(projectId)!;
    const answer = await vscode.window.showWarningMessage(
      `Import ${vars.length} variable(s) into "${project.name}"? Existing keys will be overwritten.`,
      { modal: true },
      'Import',
    );
    if (answer !== 'Import') {
      return;
    }
    const count = store.importVars(projectId, vars);
    panel.setPayload(store.getPayload(), projectId);
    panel.show();
    void vscode.window.showInformationMessage(`Imported ${count} variable(s).`);
  }

  async function addVar(): Promise<void> {
    const projectId = await activeProjectId();
    if (!projectId) {
      void vscode.window.showWarningMessage('Create a project first.');
      return;
    }
    const key = await vscode.window.showInputBox({
      prompt: 'Variable name',
      ignoreFocusOut: true,
      validateInput: (v) => (KEY_RE.test(v) ? undefined : 'Use letters, digits and underscore; must not start with a digit.'),
    });
    if (!key) {
      return;
    }
    const value = await vscode.window.showInputBox({
      prompt: `Value for ${key}`,
      password: true,
      ignoreFocusOut: true,
    });
    if (value === undefined) {
      return;
    }
    store.addVar(projectId, key, value);
    panel.setPayload(store.getPayload(), projectId);
  }

  async function editVar(key: string): Promise<void> {
    const projectId = await activeProjectId();
    const project = projectId ? store.getProject(projectId) : undefined;
    const existing = project?.vars.find((v) => v.key === key);
    if (!projectId || !existing) {
      return;
    }
    const value = await vscode.window.showInputBox({
      prompt: `New value for ${key}`,
      value: existing.value,
      password: true,
      ignoreFocusOut: true,
    });
    if (value === undefined) {
      return;
    }
    store.addVar(projectId, key, value);
    panel.setPayload(store.getPayload(), projectId);
  }

  async function removeVar(key: string): Promise<void> {
    const projectId = await activeProjectId();
    if (!projectId) {
      return;
    }
    const answer = await vscode.window.showWarningMessage(`Delete variable ${key}?`, { modal: true }, 'Delete');
    if (answer !== 'Delete') {
      return;
    }
    store.removeVar(projectId, key);
    panel.setPayload(store.getPayload(), projectId);
  }

  async function exportVars(keys: string[]): Promise<void> {
    const projectId = await activeProjectId();
    const project = projectId ? store.getProject(projectId) : undefined;
    if (!project) {
      return;
    }
    const selected = project.vars.filter((v) => keys.includes(v.key));
    if (!selected.length) {
      void vscode.window.showWarningMessage('Select at least one variable.');
      return;
    }
    const defaultDir = vscode.workspace.workspaceFolders?.[0]?.uri ?? vscode.Uri.file(os.homedir());
    const target = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(defaultDir, '.env'),
      saveLabel: 'Export',
      filters: { 'Env file': ['env'], 'All files': ['*'] },
    });
    if (!target) {
      return;
    }

    let content = formatEnv(selected);
    if (fs.existsSync(target.fsPath)) {
      const choice = await vscode.window.showWarningMessage(
        `${path.basename(target.fsPath)} already exists.`,
        { modal: true },
        'Overwrite',
        'Merge',
      );
      if (choice === 'Merge') {
        content = mergeEnv(fs.readFileSync(target.fsPath, 'utf8'), selected);
      } else if (choice !== 'Overwrite') {
        return;
      }
    }

    try {
      fs.writeFileSync(target.fsPath, content, 'utf8');
    } catch (err) {
      void vscode.window.showErrorMessage(`Cannot write file: ${(err as Error).message}`);
      return;
    }
    void vscode.window.showInformationMessage(`Exported ${selected.length} variable(s) to ${target.fsPath}.`);
  }

  async function unlock(password: string): Promise<void> {
    try {
      await store.unlock(password);
      panel.setPayload(store.getPayload());
    } catch (err) {
      const message = err instanceof WrongPasswordError ? 'Wrong password.' : `Unlock failed: ${(err as Error).message}`;
      panel.setLocked(true, message);
    }
  }

  async function forgotPassword(): Promise<void> {
    const first = await vscode.window.showWarningMessage(
      'The master password cannot be recovered. Resetting the vault deletes every stored variable permanently.',
      { modal: true },
      'Continue',
    );
    if (first !== 'Continue') {
      return;
    }
    const typed = await vscode.window.showInputBox({
      prompt: 'Type RESET to delete the entire vault',
      ignoreFocusOut: true,
      validateInput: (v) => (v === 'RESET' ? undefined : 'Type RESET (uppercase) to confirm.'),
    });
    if (typed !== 'RESET') {
      return;
    }
    store.reset();
    panel.setSetup();
    void vscode.window.showInformationMessage('Env Vault was reset. Set a new master password to start over.');
  }

  async function handleMessage(msg: any): Promise<void> {
    const PUBLIC = new Set(['setup', 'unlock', 'forgot', 'lock']);
    if (!PUBLIC.has(msg?.cmd) && !store.isUnlocked()) {
      return;
    }
    switch (msg?.cmd) {
      case 'setup':
        if (typeof msg.password === 'string' && typeof msg.confirm === 'string') {
          await setupVault(msg.password, msg.confirm);
        }
        return;
      case 'unlock':
        if (typeof msg.password === 'string') {
          await unlock(msg.password);
        }
        return;
      case 'forgot':
        await forgotPassword();
        return;
      case 'lock':
        store.lock();
        syncPanel();
        return;
      case 'selectProject':
        panel.setState({ activeId: msg.id, selectedKeys: new Set(), revealKeys: new Set() });
        return;
      case 'selectionChanged':
        if (Array.isArray(msg.keys)) {
          panel.setSelectedKeys(msg.keys.filter((k: unknown) => typeof k === 'string'));
        }
        return;
      case 'addProject': {
        const name = await vscode.window.showInputBox({ prompt: 'Project name', ignoreFocusOut: true });
        if (!name?.trim()) {
          return;
        }
        const project = store.addProject(name);
        panel.setPayload(store.getPayload(), project.id);
        return;
      }
      case 'renameProject': {
        const projectId = await activeProjectId();
        const project = projectId ? store.getProject(projectId) : undefined;
        if (!project) {
          return;
        }
        const name = await vscode.window.showInputBox({ prompt: 'Project name', value: project.name, ignoreFocusOut: true });
        if (!name?.trim()) {
          return;
        }
        store.renameProject(project.id, name);
        panel.setPayload(store.getPayload(), project.id);
        return;
      }
      case 'removeProject': {
        const projectId = await activeProjectId();
        const project = projectId ? store.getProject(projectId) : undefined;
        if (!project) {
          return;
        }
        const answer = await vscode.window.showWarningMessage(
          `Delete project "${project.name}" and its ${project.vars.length} variable(s)?`,
          { modal: true },
          'Delete',
        );
        if (answer !== 'Delete') {
          return;
        }
        store.removeProject(project.id);
        panel.setPayload(store.getPayload());
        return;
      }
      case 'addVar':
        await addVar();
        return;
      case 'editVar':
        await editVar(msg.key);
        return;
      case 'removeVar':
        await removeVar(msg.key);
        return;
      case 'reveal': {
        const revealKeys = new Set(panel.getState().revealKeys);
        if (revealKeys.has(msg.key)) {
          revealKeys.delete(msg.key);
        } else {
          revealKeys.add(msg.key);
        }
        panel.setState({ revealKeys });
        return;
      }
      case 'import':
        await importEnv();
        return;
      case 'export':
        if (Array.isArray(msg.keys)) {
          await exportVars(msg.keys.filter((k: unknown) => typeof k === 'string'));
        }
        return;
    }
  }

  context.subscriptions.push(
    panel,
    vscode.window.registerWebviewViewProvider('envVault.view', {
      // VS Code cannot open an editor tab straight from an activity-bar icon,
      // so the view acts as a launcher and opens the tab itself.
      resolveWebviewView: (view) => {
        view.webview.options = { enableScripts: true };
        view.webview.html = `<!DOCTYPE html><html><body style="margin:0"></body></html>`;
        view.webview.onDidReceiveMessage((msg) => {
          if (msg?.cmd === 'openTab') {
            void openPanel();
          }
        });
        // The icon always focuses this view first (VS Code behavior); opening the
        // tab and collapsing the sidebar makes the icon act as a tab launcher.
        view.onDidChangeVisibility(() => {
          if (view.visible) {
            void openPanel();
            void vscode.commands.executeCommand('workbench.action.closeSidebar');
          }
        });
      },
    }),
    vscode.commands.registerCommand('envVault.openPanel', () => openPanel()),
    vscode.commands.registerCommand('envVault.importEnv', () => importEnv()),
    vscode.commands.registerCommand('envVault.lock', () => {
      store.lock();
      syncPanel();
    }),
    vscode.commands.registerCommand('envVault.resetVault', () => forgotPassword()),
  );

  // Locking is session-scoped: nothing is persisted in memory beyond this host process.
  context.subscriptions.push({ dispose: () => store.lock() });
}
