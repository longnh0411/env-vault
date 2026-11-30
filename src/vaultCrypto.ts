import * as crypto from 'node:crypto';

export interface EnvVar {
  key: string;
  value: string;
}

export interface EnvProject {
  id: string;
  name: string;
  vars: EnvVar[];
}

export interface VaultPayload {
  projects: EnvProject[];
}

export interface VaultFile {
  version: 1;
  kdf: { salt: string; N: number; r: number; p: number };
  iv: string;
  tag: string;
  data: string;
}

export class WrongPasswordError extends Error {
  constructor() {
    super('Wrong password.');
    this.name = 'WrongPasswordError';
  }
}

export const KDF = { N: 65536, r: 8, p: 1 } as const;
const KEY_LEN = 32;
const MAXMEM = 128 * 1024 * 1024;

export function deriveKey(password: string, salt: Buffer, kdf: { N: number; r: number; p: number }): Buffer {
  return crypto.scryptSync(password, salt, KEY_LEN, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: MAXMEM,
  });
}

/** Encrypts with an already-derived key. Caller owns (and must wipe) the key. */
export function sealWithKey(key: Buffer, payload: VaultPayload, kdf: VaultFile['kdf']): VaultFile {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  plaintext.fill(0);
  return {
    version: 1,
    kdf,
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    data: data.toString('base64'),
  };
}

/** Decrypts with an already-derived key. Caller owns (and must wipe) the key. */
export function decryptWithKey(key: Buffer, file: VaultFile): VaultPayload {
  if (file.version !== 1) {
    throw new Error(`Unsupported vault version: ${file.version}`);
  }
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(file.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(file.tag, 'hex'));
  let plaintext: Buffer;
  try {
    plaintext = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]);
  } catch {
    throw new WrongPasswordError();
  }
  try {
    return JSON.parse(plaintext.toString('utf8')) as VaultPayload;
  } finally {
    plaintext.fill(0);
  }
}

export function newKdf(): VaultFile['kdf'] {
  return { ...KDF, salt: crypto.randomBytes(16).toString('hex') };
}

export function createVault(password: string, payload: VaultPayload): VaultFile {
  const kdf = newKdf();
  const key = deriveKey(password, Buffer.from(kdf.salt, 'hex'), kdf);
  try {
    return sealWithKey(key, payload, kdf);
  } finally {
    key.fill(0);
  }
}

/** Rewrites the vault with the same salt/KDF params, new IV. */
export function resealVault(file: VaultFile, password: string, payload: VaultPayload): VaultFile {
  const key = deriveKey(password, Buffer.from(file.kdf.salt, 'hex'), file.kdf);
  try {
    return sealWithKey(key, payload, file.kdf);
  } finally {
    key.fill(0);
  }
}

export function unlockVault(file: VaultFile, password: string): VaultPayload {
  const key = deriveKey(password, Buffer.from(file.kdf.salt, 'hex'), file.kdf);
  try {
    return decryptWithKey(key, file);
  } finally {
    key.fill(0);
  }
}

export function emptyVault(): VaultPayload {
  return { projects: [] };
}

export function newId(): string {
  return crypto.randomBytes(8).toString('hex');
}
