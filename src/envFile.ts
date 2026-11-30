import type { EnvVar } from './vaultCrypto';

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*/;

/** Single pass so `\\n` (escaped backslash + n) does not become a newline. */
function unescapeDouble(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length) {
      const next = s[++i];
      out += next === 'n' ? '\n' : next;
    } else {
      out += c;
    }
  }
  return out;
}

function stripQuotes(raw: string): string {
  const v = raw.trim();
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) {
    const inner = v.slice(1, -1);
    return v[0] === '"' ? unescapeDouble(inner) : inner;
  }
  return v;
}

/** Parses KEY=VALUE lines; ignores blanks, comments and malformed lines. */
export function parseEnvFile(text: string): EnvVar[] {
  const vars: EnvVar[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const body = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = body.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const match = KEY_RE.exec(body);
    if (!match || match[0].length !== eq) {
      continue;
    }
    const key = body.slice(0, eq).trim();
    const value = stripQuotes(body.slice(eq + 1));
    if (seen.has(key)) {
      const existing = vars.find((v) => v.key === key)!;
      existing.value = value;
    } else {
      seen.add(key);
      vars.push({ key, value });
    }
  }
  return vars;
}

function needsQuotes(value: string): boolean {
  return /[\s"'#]/.test(value) || value === '';
}

export function formatValue(value: string): string {
  if (!needsQuotes(value)) {
    return value;
  }
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

export function formatEnv(vars: EnvVar[]): string {
  if (!vars.length) {
    return '';
  }
  return vars.map((v) => `${v.key}=${formatValue(v.value)}`).join('\n') + '\n';
}

/**
 * Updates `existing` in place: matching keys are rewritten on their line,
 * new keys are appended. Comments, blank lines and ordering survive.
 */
export function mergeEnv(existing: string, vars: EnvVar[]): string {
  const remaining = new Map(vars.map((v) => [v.key, v.value]));
  const lines = existing.length ? existing.split(/\r?\n/) : [];

  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      return line;
    }
    const body = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const match = KEY_RE.exec(body);
    if (!match || body[match[0].length] !== '=') {
      return line;
    }
    const key = match[0];
    if (!remaining.has(key)) {
      return line;
    }
    const value = remaining.get(key)!;
    remaining.delete(key);
    const prefix = trimmed.startsWith('export ') ? 'export ' : '';
    const indent = line.slice(0, line.length - line.trimStart().length);
    return `${indent}${prefix}${key}=${formatValue(value)}`;
  });

  while (out.length && out[out.length - 1].trim() === '') {
    out.pop();
  }
  for (const [key, value] of remaining) {
    out.push(`${key}=${formatValue(value)}`);
  }

  return out.join('\n') + (out.length ? '\n' : '');
}
