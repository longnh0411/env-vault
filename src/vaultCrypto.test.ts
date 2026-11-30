import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createVault,
  decryptWithKey,
  deriveKey,
  emptyVault,
  newKdf,
  resealVault,
  sealWithKey,
  unlockVault,
  VaultPayload,
  WrongPasswordError,
} from './vaultCrypto';

const PAYLOAD: VaultPayload = {
  projects: [
    { id: 'p1', name: 'app', vars: [{ key: 'API_KEY', value: 'secret-value' }] },
  ],
};

test('roundtrip: correct password returns the same payload', () => {
  const file = createVault('correct horse battery', PAYLOAD);
  assert.deepEqual(unlockVault(file, 'correct horse battery'), PAYLOAD);
});

test('wrong password throws WrongPasswordError', () => {
  const file = createVault('correct horse battery', PAYLOAD);
  assert.throws(() => unlockVault(file, 'wrong password'), WrongPasswordError);
});

test('vault file never contains plaintext', () => {
  const file = createVault('pw', PAYLOAD);
  const serialized = JSON.stringify(file);
  assert.ok(!serialized.includes('secret-value'));
  assert.ok(!serialized.includes('API_KEY'));
});

test('each seal uses a fresh IV and salt', () => {
  const a = createVault('pw', PAYLOAD);
  const b = createVault('pw', PAYLOAD);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.data, b.data);
  assert.notEqual(a.kdf.salt, b.kdf.salt);
});

test('reseal keeps salt and stays unlockable with the new payload', () => {
  const file = createVault('pw', emptyVault());
  const next: VaultPayload = { projects: [{ id: 'x', name: 'n', vars: [] }] };
  const resealed = resealVault(file, 'pw', next);
  assert.equal(resealed.kdf.salt, file.kdf.salt);
  assert.notEqual(resealed.iv, file.iv);
  assert.deepEqual(unlockVault(resealed, 'pw'), next);
});

test('repeated updates reuse one derived key (store path)', () => {
  const kdf = newKdf();
  const key = deriveKey('pw', Buffer.from(kdf.salt, 'hex'), kdf);
  const first = sealWithKey(key, { projects: [] }, kdf);
  assert.deepEqual(decryptWithKey(key, first), { projects: [] });

  const second = sealWithKey(key, PAYLOAD, kdf);
  assert.notEqual(second.iv, first.iv);
  assert.deepEqual(decryptWithKey(key, second), PAYLOAD);
  key.fill(0);
});

test('tampered ciphertext is rejected', () => {
  const file = createVault('pw', PAYLOAD);
  const bytes = Buffer.from(file.data, 'base64');
  bytes[0] ^= 0xff;
  assert.throws(() => unlockVault({ ...file, data: bytes.toString('base64') }, 'pw'), WrongPasswordError);
});
