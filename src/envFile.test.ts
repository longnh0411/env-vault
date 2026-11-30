import assert from 'node:assert/strict';
import test from 'node:test';
import { formatEnv, mergeEnv, parseEnvFile } from './envFile';

test('parse: skips comments, blanks and malformed lines', () => {
  const vars = parseEnvFile([
    '# comment',
    '',
    'API_KEY=abc',
    'not a var line',
    '1BAD=nope',
    'DB_URL=postgres://localhost:5432/app',
  ].join('\n'));
  assert.deepEqual(vars, [
    { key: 'API_KEY', value: 'abc' },
    { key: 'DB_URL', value: 'postgres://localhost:5432/app' },
  ]);
});

test('parse: handles export prefix and quotes', () => {
  const vars = parseEnvFile('export FOO="hello world"\nBAR=\'single # hash\'\nEMPTY=');
  assert.deepEqual(vars, [
    { key: 'FOO', value: 'hello world' },
    { key: 'BAR', value: 'single # hash' },
    { key: 'EMPTY', value: '' },
  ]);
});

test('parse: last duplicate key wins', () => {
  const vars = parseEnvFile('A=1\nA=2');
  assert.deepEqual(vars, [{ key: 'A', value: '2' }]);
});

test('format: quotes only when needed', () => {
  assert.equal(formatEnv([{ key: 'A', value: 'plain' }]), 'A=plain\n');
  assert.equal(formatEnv([{ key: 'B', value: 'has space' }]), 'B="has space"\n');
  assert.equal(formatEnv([{ key: 'C', value: 'a#b' }]), 'C="a#b"\n');
  assert.equal(formatEnv([{ key: 'D', value: 'say "hi"' }]), 'D="say \\"hi\\""\n');
  assert.equal(formatEnv([]), '');
});

test('format/parse roundtrip', () => {
  const vars = [
    { key: 'PLAIN', value: 'value' },
    { key: 'SPACED', value: 'two words' },
    { key: 'QUOTED', value: 'he said "no"' },
  ];
  assert.deepEqual(parseEnvFile(formatEnv(vars)), vars);
});

test('merge: preserves comments, order and untouched keys', () => {
  const existing = [
    '# app config',
    'API_KEY=old',
    '',
    '# db',
    'DB_URL=keep-me',
  ].join('\n');
  const merged = mergeEnv(existing, [
    { key: 'API_KEY', value: 'new' },
    { key: 'NEW_KEY', value: 'added' },
  ]);
  assert.equal(merged, [
    '# app config',
    'API_KEY=new',
    '',
    '# db',
    'DB_URL=keep-me',
    'NEW_KEY=added',
    '',
  ].join('\n'));
});

test('merge: keeps export prefix on rewritten lines', () => {
  assert.equal(mergeEnv('export A=1\n', [{ key: 'A', value: '2' }]), 'export A=2\n');
});

test('merge: into empty file', () => {
  assert.equal(mergeEnv('', [{ key: 'A', value: '1' }]), 'A=1\n');
});
