// One-shot fixture generator: creates a vault with the SAME algorithm as the
// TypeScript implementation (node:crypto), proving the Rust port can read it.
// Also verifies the Rust-sealed vault (written by cargo test) in the other direction.
// Usage: node gen-fixture.mjs [--verify-only]
import { scryptSync, randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const PASSWORD = 'correct horse battery staple';
const KDF = { N: 65536, r: 8, p: 1 };
const PAYLOAD = {
  projects: [
    {
      id: 'deadbeefdeadbeef',
      name: 'Demo',
      vars: [
        { key: 'API_KEY', value: 's3cr3t-value' },
        { key: 'EMPTY_VAR', value: '' },
        { key: 'MULTI', value: 'line1\nline2 "quoted" \\backslash' },
      ],
    },
  ],
};

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'core', 'tests', 'fixtures');

if (!process.argv.includes('--verify-only')) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(PASSWORD, salt, 32, { N: KDF.N, r: KDF.r, p: KDF.p, maxmem: 128 * 1024 * 1024 });
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(Buffer.from(JSON.stringify(PAYLOAD), 'utf8')), cipher.final()]);
  const file = {
    version: 1,
    kdf: { salt: salt.toString('hex'), ...KDF },
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    data: data.toString('base64'),
  };
  mkdirSync(fixturesDir, { recursive: true });
  writeFileSync(join(fixturesDir, 'ts_vault.json'), JSON.stringify(file, null, 2) + '\n');
  console.log('fixture written (password: ' + PASSWORD + ')');
}

// Verify the Rust-sealed vault produced by core/tests/ts_compat.rs
const rustPath = join(process.env.TMPDIR || '/tmp', 'rust_vault.json');
if (!existsSync(rustPath)) {
  console.error('no rust_vault.json found at ' + rustPath + ' — run cargo test -p envvault-core first');
  process.exit(1);
}
const file = JSON.parse(readFileSync(rustPath, 'utf8'));
const key = scryptSync(PASSWORD, Buffer.from(file.kdf.salt, 'hex'), 32, {
  N: file.kdf.N, r: file.kdf.r, p: file.kdf.p, maxmem: 128 * 1024 * 1024,
});
const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(file.iv, 'hex'));
decipher.setAuthTag(Buffer.from(file.tag, 'hex'));
const plaintext = Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]);
const payload = JSON.parse(plaintext.toString('utf8'));
const expected = PAYLOAD.projects[0].vars.map((v) => `${v.key}=${v.value}`).join('|');
const actual = payload.projects[0].vars.map((v) => `${v.key}=${v.value}`).join('|');
if (expected !== actual) {
  console.error('MISMATCH:\nexpected: ' + expected + '\nactual:   ' + actual);
  process.exit(1);
}
console.log('RUST -> NODE OK: payload matches exactly');
