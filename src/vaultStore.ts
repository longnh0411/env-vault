import * as vscode from 'vscode';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  decryptWithKey,
  deriveKey,
  emptyVault,
  EnvProject,
  EnvVar,
  newId,
  newKdf,
  sealWithKey,
  VaultFile,
  VaultPayload,
  WrongPasswordError,
} from './vaultCrypto';

export type VaultState =
  | { kind: 'setup' }
  | { kind: 'locked' }
  | { kind: 'unlocked'; payload: VaultPayload };

export class VaultStore {
  private file: VaultFile | undefined;
  private key: Buffer | undefined;
  private payload: VaultPayload | undefined;
  private failedAttempts = 0;

  constructor(private readonly dir: vscode.Uri) {}

  private get filePath(): string {
    return path.join(this.dir.fsPath, 'vault.json');
  }

  load(): VaultState {
    if (this.payload) {
      return { kind: 'unlocked', payload: this.payload };
    }
    if (!fs.existsSync(this.filePath)) {
      return { kind: 'setup' };
    }
    // A present but unreadable vault must never be treated as "no vault":
    // setup would overwrite it and destroy the user's data.
    const raw = fs.readFileSync(this.filePath, 'utf8');
    this.file = JSON.parse(raw) as VaultFile;
    return { kind: 'locked' };
  }

  async setup(password: string): Promise<void> {
    if (fs.existsSync(this.filePath)) {
      throw new Error('A vault already exists; unlock it instead.');
    }
    const kdf = newKdf();
    const key = deriveKey(password, Buffer.from(kdf.salt, 'hex'), kdf);
    const payload = emptyVault();
    this.file = sealWithKey(key, payload, kdf);
    this.key = key;
    this.payload = payload;
    this.writeFile(this.file);
  }

  async unlock(password: string): Promise<void> {
    const file = this.file ?? (JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as VaultFile);
    const key = deriveKey(password, Buffer.from(file.kdf.salt, 'hex'), file.kdf);
    try {
      const payload = decryptWithKey(key, file);
      this.file = file;
      this.key = key;
      this.payload = payload;
      this.failedAttempts = 0;
    } catch (err) {
      key.fill(0);
      if (err instanceof WrongPasswordError) {
        this.failedAttempts += 1;
        // shortcut: brute-force slowdown only (max 2s), add real rate limiting if vaults are ever shared
        await new Promise((r) => setTimeout(r, Math.min(this.failedAttempts * 500, 2000)));
      }
      throw err;
    }
  }

  lock(): void {
    this.key?.fill(0);
    this.key = undefined;
    this.payload = undefined;
  }

  reset(): void {
    this.lock();
    this.file = undefined;
    try {
      fs.unlinkSync(this.filePath);
    } catch {
      // already gone
    }
  }

  isUnlocked(): boolean {
    return !!this.payload;
  }

  getPayload(): VaultPayload {
    if (!this.payload) {
      throw new Error('Vault is locked.');
    }
    return this.payload;
  }

  /** Mutates the payload and rewrites the encrypted file. */
  private update(mutate: (p: VaultPayload) => void): void {
    const payload = this.getPayload();
    mutate(payload);
    this.persist();
  }

  persist(): void {
    if (!this.file || !this.key) {
      return;
    }
    this.file = sealWithKey(this.key, this.getPayload(), this.file.kdf);
    this.writeFile(this.file);
  }

  private writeFile(file: VaultFile): void {
    fs.mkdirSync(this.dir.fsPath, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(file, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  addProject(name: string): EnvProject {
    const project: EnvProject = { id: newId(), name: name.trim(), vars: [] };
    this.update((p) => p.projects.push(project));
    return project;
  }

  renameProject(id: string, name: string): void {
    this.update((p) => {
      const project = p.projects.find((x) => x.id === id);
      if (project) {
        project.name = name.trim();
      }
    });
  }

  removeProject(id: string): void {
    this.update((p) => {
      p.projects = p.projects.filter((x) => x.id !== id);
    });
  }

  getProject(id: string): EnvProject | undefined {
    return this.getPayload().projects.find((x) => x.id === id);
  }

  addVar(projectId: string, key: string, value: string): void {
    this.update((p) => {
      const project = p.projects.find((x) => x.id === projectId);
      if (!project) {
        return;
      }
      const existing = project.vars.find((v) => v.key === key);
      if (existing) {
        existing.value = value;
      } else {
        project.vars.push({ key, value });
      }
    });
  }

  removeVar(projectId: string, key: string): void {
    this.update((p) => {
      const project = p.projects.find((x) => x.id === projectId);
      if (project) {
        project.vars = project.vars.filter((v) => v.key !== key);
      }
    });
  }

  /** Imports vars, overwriting existing keys with the same name. */
  importVars(projectId: string, vars: EnvVar[]): number {
    let count = 0;
    this.update((p) => {
      const project = p.projects.find((x) => x.id === projectId);
      if (!project) {
        return;
      }
      for (const v of vars) {
        const existing = project.vars.find((x) => x.key === v.key);
        if (existing) {
          existing.value = v.value;
        } else {
          project.vars.push({ key: v.key, value: v.value });
        }
        count += 1;
      }
    });
    return count;
  }
}
