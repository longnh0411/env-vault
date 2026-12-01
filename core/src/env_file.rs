//! .env parsing/formatting — port of the extension's `envFile.ts`.

use crate::vault::EnvVar;

fn is_key_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_key_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

/// Splits `KEY=VALUE` when the part before `=` is a valid key, else `None`.
fn split_kv(body: &str) -> Option<(&str, &str)> {
    let bytes = body.as_bytes();
    let first = *bytes.first()?;
    if !is_key_start(first) {
        return None;
    }
    let mut i = 1;
    while i < bytes.len() && is_key_char(bytes[i]) {
        i += 1;
    }
    if i >= bytes.len() || bytes[i] != b'=' {
        return None;
    }
    Some((&body[..i], &body[i + 1..]))
}

/// Single pass so `\\n` (escaped backslash + n) does not become a newline.
fn unescape_double(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some(next) => out.push(next),
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn strip_quotes(raw: &str) -> String {
    let v = raw.trim();
    let b = v.as_bytes();
    if v.len() >= 2 && ((b[0] == b'"' && b[v.len() - 1] == b'"') || (b[0] == b'\'' && b[v.len() - 1] == b'\'')) {
        let inner = &v[1..v.len() - 1];
        return if b[0] == b'"' {
            unescape_double(inner)
        } else {
            inner.to_string()
        };
    }
    v.to_string()
}

/// Parses KEY=VALUE lines; ignores blanks, comments and malformed lines.
pub fn parse_env_file(text: &str) -> Vec<EnvVar> {
    let mut vars: Vec<EnvVar> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let body = trimmed.strip_prefix("export ").map(str::trim).unwrap_or(trimmed);
        let Some((key, raw_value)) = split_kv(body) else {
            continue;
        };
        let value = strip_quotes(raw_value);
        if let Some(existing) = vars.iter_mut().find(|v| v.key == key) {
            existing.value = value;
        } else {
            vars.push(EnvVar {
                key: key.to_string(),
                value,
                secret: false,
                group: None,
            });
        }
    }
    vars
}

fn needs_quotes(value: &str) -> bool {
    value.is_empty() || value.chars().any(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '#'))
}

pub fn format_value(value: &str) -> String {
    if !needs_quotes(value) {
        return value.to_string();
    }
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for c in value.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn format_env(vars: &[EnvVar]) -> String {
    if vars.is_empty() {
        return String::new();
    }
    let mut out = String::new();
    for v in vars {
        out.push_str(&v.key);
        out.push('=');
        out.push_str(&format_value(&v.value));
        out.push('\n');
    }
    out
}

/// Updates nothing on disk: returns merged text where matching keys are
/// rewritten on their line, new keys are appended. Comments, blank lines
/// and ordering survive.
pub fn merge_env(existing: &str, vars: &[EnvVar]) -> String {
    let mut remaining: Vec<(String, String)> = vars
        .iter()
        .map(|v| (v.key.clone(), v.value.clone()))
        .collect();
    let lines: Vec<&str> = if existing.is_empty() {
        Vec::new()
    } else {
        existing.lines().collect()
    };

    let mut out: Vec<String> = lines
        .iter()
        .map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                return (*line).to_string();
            }
            let body = trimmed.strip_prefix("export ").map(str::trim).unwrap_or(trimmed);
            let Some((key, _)) = split_kv(body) else {
                return (*line).to_string();
            };
            let Some(pos) = remaining.iter().position(|(k, _)| k == key) else {
                return (*line).to_string();
            };
            let (_, value) = remaining.remove(pos);
            let prefix = if trimmed.starts_with("export ") { "export " } else { "" };
            let indent_len = line.len() - line.trim_start().len();
            format!("{}{}{}={}", &line[..indent_len], prefix, key, format_value(&value))
        })
        .collect();

    while out.last().is_some_and(|l| l.trim().is_empty()) {
        out.pop();
    }
    for (key, value) in &remaining {
        out.push(format!("{key}={}", format_value(value)));
    }

    if out.is_empty() {
        String::new()
    } else {
        out.join("\n") + "\n"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_skips_comments_blanks_and_malformed_lines() {
        let vars = parse_env_file(
            &[
                "# comment",
                "",
                "API_KEY=abc",
                "not a var line",
                "1BAD=nope",
                "DB_URL=postgres://localhost:5432/app",
            ]
            .join("\n"),
        );
        assert_eq!(
            vars,
            vec![
                EnvVar { key: "API_KEY".into(), value: "abc".into(), ..Default::default() },
                EnvVar { key: "DB_URL".into(), value: "postgres://localhost:5432/app".into(), ..Default::default() },
            ]
        );
    }

    #[test]
    fn parse_handles_export_prefix_and_quotes() {
        let vars = parse_env_file("export FOO=\"hello world\"\nBAR='single # hash'\nEMPTY=");
        assert_eq!(
            vars,
            vec![
                EnvVar { key: "FOO".into(), value: "hello world".into(), ..Default::default() },
                EnvVar { key: "BAR".into(), value: "single # hash".into(), ..Default::default() },
                EnvVar { key: "EMPTY".into(), value: "".into(), ..Default::default() },
            ]
        );
    }

    #[test]
    fn parse_last_duplicate_key_wins() {
        assert_eq!(parse_env_file("A=1\nA=2"), vec![EnvVar { key: "A".into(), value: "2".into(), ..Default::default() }]);
    }

    #[test]
    fn format_quotes_only_when_needed() {
        let v = |k: &str, value: &str| EnvVar { key: k.into(), value: value.into(), ..Default::default() };
        assert_eq!(format_env(&[v("A", "plain")]), "A=plain\n");
        assert_eq!(format_env(&[v("B", "has space")]), "B=\"has space\"\n");
        assert_eq!(format_env(&[v("C", "a#b")]), "C=\"a#b\"\n");
        assert_eq!(format_env(&[v("D", "say \"hi\"")]), "D=\"say \\\"hi\\\"\"\n");
        assert_eq!(format_env(&[]), "");
    }

    #[test]
    fn format_parse_roundtrip() {
        let vars = vec![
            EnvVar { key: "PLAIN".into(), value: "value".into(), ..Default::default() },
            EnvVar { key: "SPACED".into(), value: "two words".into(), ..Default::default() },
            EnvVar { key: "QUOTED".into(), value: "he said \"no\"".into(), ..Default::default() },
            EnvVar { key: "ESCAPED".into(), value: "line1\nline2".into(), ..Default::default() },
        ];
        assert_eq!(parse_env_file(&format_env(&vars)), vars);
    }

    #[test]
    fn merge_preserves_comments_order_and_untouched_keys() {
        let existing = [
            "# app config",
            "API_KEY=old",
            "",
            "# db",
            "DB_URL=keep-me",
        ]
        .join("\n");
        let merged = merge_env(
            &existing,
            &[
                EnvVar { key: "API_KEY".into(), value: "new".into(), ..Default::default() },
                EnvVar { key: "NEW_KEY".into(), value: "added".into(), ..Default::default() },
            ],
        );
        assert_eq!(
            merged,
            "# app config\nAPI_KEY=new\n\n# db\nDB_URL=keep-me\nNEW_KEY=added\n"
        );
    }

    #[test]
    fn merge_keeps_export_prefix_on_rewritten_lines() {
        assert_eq!(
            merge_env("export A=1\n", &[EnvVar { key: "A".into(), value: "2".into(), ..Default::default() }]),
            "export A=2\n"
        );
    }

    #[test]
    fn merge_into_empty_file() {
        assert_eq!(
            merge_env("", &[EnvVar { key: "A".into(), value: "1".into(), ..Default::default() }]),
            "A=1\n"
        );
    }

    #[test]
    fn unescaping_matches_the_ts_parser() {
        // unquoted values are kept raw (no unescaping), like the TS parser
        let vars = parse_env_file("A=a\\\\nb");
        assert_eq!(vars[0].value, "a\\\\nb");
        // double-quoted: single pass, so \\n stays literal backslash-n, \n becomes newline
        let vars = parse_env_file("B=\"a\\\\nb\"\nC=\"x\\ny\"");
        assert_eq!(vars[0].value, "a\\nb");
        assert_eq!(vars[1].value, "x\ny");
    }
}
