//! Deep secret & typed-text redaction engine.
//!
//! Ported from Freefall `src/freefall/redact.py` + `clients/core/src/typed.rs`.
//! Scrubs multi-occurrence auth headers, vendor API key prefixes, JWTs, signed URL
//! query parameters, URL `user:pass@` credentials, Luhn-valid payment cards,
//! high-entropy unknown tokens (preserving support IDs like `req_`, `gen-`, `cf-ray`),
//! previously typed password-field secrets, and raw `type "..."` payloads in logs.

use std::collections::VecDeque;
use std::sync::{LazyLock, Mutex};

const MAX_REMEMBERED_SECRETS: usize = 32;
static REMEMBERED_SECRETS: LazyLock<Mutex<VecDeque<String>>> =
    LazyLock::new(|| Mutex::new(VecDeque::new()));

/// Records a secret typed into a password/credential field so all subsequent
/// logs, confirmation summaries, and LLM transcripts scrub it automatically.
pub fn remember_typed_secret(secret: &str) {
    let trimmed = secret.trim();
    if trimmed.len() < 4 {
        return;
    }
    if let Ok(mut guard) = REMEMBERED_SECRETS.lock() {
        if !guard.iter().any(|s| s == trimmed) {
            if guard.len() >= MAX_REMEMBERED_SECRETS {
                guard.pop_front();
            }
            guard.push_back(trimmed.to_string());
        }
    }
}

/// Returns true if `text` contains a previously remembered password/credential secret.
pub fn contains_remembered_secret(text: &str) -> bool {
    if text.len() < 4 {
        return false;
    }
    REMEMBERED_SECRETS
        .lock()
        .ok()
        .is_some_and(|g| g.iter().any(|s| text.contains(s.as_str())))
}

/// Replaces every `type "..."` / `type '...'` payload in a `desktop_act` line or
/// command summary with `type [typed N chars]` (fail-closed even with unescaped inner quotes).
pub fn without_typed_text(line: &str) -> String {
    let trimmed = line.trim_start();
    let indent_len = line.len() - trimmed.len();
    let lower = trimmed.to_ascii_lowercase();
    if let Some(rest_after_verb) = lower
        .strip_prefix("type ")
        .or_else(|| lower.strip_prefix("type\t"))
    {
        let payload_len = trimmed.len() - rest_after_verb.len();
        let raw_payload = trimmed[payload_len..].trim();
        let char_count = if raw_payload.len() >= 2
            && ((raw_payload.starts_with('"') && raw_payload.ends_with('"'))
                || (raw_payload.starts_with('\'') && raw_payload.ends_with('\'')))
        {
            raw_payload[1..raw_payload.len() - 1].chars().count()
        } else {
            raw_payload.chars().count()
        };
        return format!("{}type [typed {} chars]", &line[..indent_len], char_count);
    }
    line.to_string()
}

/// Sanitizes a slice of `desktop_act` lines so raw typed text never reaches logs.
pub fn redact_act_lines(lines: &[String]) -> Vec<String> {
    lines.iter().map(|l| scrub_secrets(&without_typed_text(l))).collect()
}

/// Auth header prefixes whose following token must be redacted globally.
const AUTH_SCHEMES: &[&str] = &[
    "bearer ",
    "token ",
    "apikey ",
    "basic ",
    "oauth ",
    "aws4-hmac-sha256 ",
];

/// Known vendor secret prefixes with minimum suffix length.
const VENDOR_PREFIXES: &[(&str, usize)] = &[
    ("AIza", 12),
    ("sk-", 12),
    ("sk_live_", 10),
    ("sk_test_", 10),
    ("pk_live_", 10),
    ("rk_live_", 10),
    ("ghp_", 12),
    ("gho_", 12),
    ("ghu_", 12),
    ("ghs_", 12),
    ("github_pat_", 12),
    ("glpat-", 12),
    ("xoxb-", 10),
    ("xoxp-", 10),
    ("xoxa-", 10),
    ("xoxr-", 10),
    ("AKIA", 12),
    ("ASIA", 12),
    ("npm_", 12),
    ("pypi-", 12),
    ("dckr_pat_", 10),
    ("GOCSPX-", 10),
    ("vck_", 10),
    ("hf_", 12),
    ("eyJ", 24), // JWT header
];

/// Signed URL / credential query keys whose values must be redacted.
const SECRET_QUERY_KEYS: &[&str] = &[
    "key=",
    "api_key=",
    "apikey=",
    "token=",
    "access_token=",
    "sig=",
    "signature=",
    "x-amz-signature=",
    "x-amz-credential=",
    "x-amz-security-token=",
    "x-goog-signature=",
    "accountkey=",
    "sharedaccesssignature=",
];

/// Support/trace ID prefixes preserved by entropy scrubbing.
const SAFE_ID_PREFIXES: &[&str] = &["req_", "gen-", "cf-ray", "trace_", "span_", "job_"];

fn is_token_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'+' | b'/' | b'=')
}

fn redact_auth_schemes(input: &str) -> String {
    let mut s = input.to_string();
    for &scheme in AUTH_SCHEMES {
        let mut cursor = 0usize;
        loop {
            let lower = s[cursor..].to_ascii_lowercase();
            let Some(rel) = lower.find(scheme) else {
                break;
            };
            let start = cursor + rel + scheme.len();
            let rest = &s[start..];
            if rest.starts_with("[REDACTED]") {
                cursor = start + 10;
                continue;
            }
            let end_rel = rest
                .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ',' | '}' | ')' | ';'))
                .unwrap_or(rest.len());
            if end_rel == 0 {
                cursor = start;
                continue;
            }
            let mut next = String::with_capacity(s.len());
            next.push_str(&s[..start]);
            next.push_str("[REDACTED]");
            next.push_str(&rest[end_rel..]);
            cursor = start + "[REDACTED]".len();
            s = next;
        }
    }
    s
}

fn redact_query_params(input: &str) -> String {
    let mut s = input.to_string();
    for &param in SECRET_QUERY_KEYS {
        let mut cursor = 0usize;
        loop {
            let lower = s[cursor..].to_ascii_lowercase();
            let Some(rel) = lower.find(param) else {
                break;
            };
            let match_pos = cursor + rel;
            // Require query/delimiter boundary before the param key
            if match_pos > 0 {
                let prev = s.as_bytes()[match_pos - 1];
                if !matches!(prev, b'?' | b'&' | b';' | b' ' | b'\'' | b'"') {
                    cursor = match_pos + param.len();
                    continue;
                }
            }
            let val_start = match_pos + param.len();
            let rest = &s[val_start..];
            if rest.starts_with("[REDACTED]") {
                cursor = val_start + 10;
                continue;
            }
            let val_end = rest
                .find(|c: char| {
                    c.is_whitespace() || matches!(c, '&' | '#' | '"' | '\'' | ')' | '}' | ',' | ';')
                })
                .unwrap_or(rest.len());
            if val_end == 0 {
                cursor = val_start;
                continue;
            }
            let mut next = String::with_capacity(s.len());
            next.push_str(&s[..val_start]);
            next.push_str("[REDACTED]");
            next.push_str(&rest[val_end..]);
            cursor = val_start + "[REDACTED]".len();
            s = next;
        }
    }
    s
}

fn redact_url_userinfo(input: &str) -> String {
    let mut s = input.to_string();
    let mut cursor = 0usize;
    while let Some(rel) = s[cursor..].find("://") {
        let auth_start = cursor + rel + 3;
        let rest = &s[auth_start..];
        let end_auth = rest
            .find(|c: char| c.is_whitespace() || matches!(c, '/' | '?' | '#' | '"' | '\'' | ')'))
            .unwrap_or(rest.len());
        let auth = &rest[..end_auth];
        if let Some(at_idx) = auth.rfind('@') {
            if auth[..at_idx].contains(':') && !auth[..at_idx].contains("[REDACTED]") {
                let mut next = String::with_capacity(s.len());
                next.push_str(&s[..auth_start]);
                next.push_str("[REDACTED]@");
                next.push_str(&rest[at_idx + 1..]);
                cursor = auth_start + "[REDACTED]@".len();
                s = next;
                continue;
            }
        }
        cursor = auth_start + end_auth;
    }
    s
}

fn redact_vendor_prefixes(input: &str) -> String {
    let mut s = input.to_string();
    for &(prefix, min_len) in VENDOR_PREFIXES {
        let mut cursor = 0usize;
        while let Some(rel) = s[cursor..].find(prefix) {
            let idx = cursor + rel;
            let after = &s[idx + prefix.len()..];
            if after.starts_with("[REDACTED]") {
                cursor = idx + prefix.len() + 10;
                continue;
            }
            let token_len = after.bytes().take_while(|&b| is_token_byte(b)).count();
            if token_len < min_len {
                cursor = idx + prefix.len();
                continue;
            }
            let mut next = String::with_capacity(s.len());
            next.push_str(&s[..idx]);
            next.push_str(prefix);
            next.push_str("[REDACTED]");
            next.push_str(&after[token_len..]);
            cursor = idx + prefix.len() + "[REDACTED]".len();
            s = next;
        }
    }
    s
}

/// Luhn check for 13..=19 digit payment card numbers.
fn is_luhn_valid(digits: &str) -> bool {
    if !(13..=19).contains(&digits.len()) || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let mut sum = 0u32;
    let mut double = false;
    for b in digits.bytes().rev() {
        let mut d = (b - b'0') as u32;
        if double {
            d *= 2;
            if d > 9 {
                d -= 9;
            }
        }
        sum += d;
        double = !double;
    }
    sum.is_multiple_of(10)
}

fn redact_luhn_cards(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            let mut digits = String::new();
            let mut j = i;
            while j < bytes.len() && (bytes[j].is_ascii_digit() || matches!(bytes[j], b'-' | b' ')) {
                if bytes[j].is_ascii_digit() {
                    digits.push(bytes[j] as char);
                }
                j += 1;
                if digits.len() > 19 {
                    break;
                }
            }
            // Trim trailing separators
            while j > start && !bytes[j - 1].is_ascii_digit() {
                j -= 1;
            }
            if digits.len() >= 13 && digits.len() <= 19 && is_luhn_valid(&digits) {
                out.push_str("[CARD_REDACTED]");
                i = j;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn shannon_entropy_bits(token: &str) -> f64 {
    let mut counts = [0u32; 128];
    let mut n = 0usize;
    for b in token.bytes() {
        if (b as usize) < 128 {
            counts[b as usize] += 1;
            n += 1;
        }
    }
    if n == 0 {
        return 0.0;
    }
    let nf = n as f64;
    let mut ent = 0.0;
    for c in counts {
        if c > 0 {
            let p = c as f64 / nf;
            ent -= p * p.log2();
        }
    }
    ent
}

/// Scrubs unknown long high-entropy ASCII tokens (`>= 32` chars, mixed classes,
/// entropy `>= 3.8` bits/char) while preserving safe trace/request IDs and paths.
fn redact_high_entropy_tokens(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    let bytes = input.as_bytes();
    while i < bytes.len() {
        if is_token_byte(bytes[i]) && bytes[i] != b'=' {
            let start = i;
            while i < bytes.len() && is_token_byte(bytes[i]) && bytes[i] != b'=' {
                i += 1;
            }
            let tok = &input[start..i];
            let lower = tok.to_ascii_lowercase();
            let safe_prefix = SAFE_ID_PREFIXES.iter().any(|p| lower.starts_with(p));
            let looks_like_path = tok.contains('/') || tok.contains('.');
            let has_upper = tok.bytes().any(|b| b.is_ascii_uppercase());
            let has_lower = tok.bytes().any(|b| b.is_ascii_lowercase());
            let has_digit = tok.bytes().any(|b| b.is_ascii_digit());
            let class_count = (has_upper as u8) + (has_lower as u8) + (has_digit as u8);
            if tok.len() >= 32
                && !safe_prefix
                && !looks_like_path
                && class_count >= 2
                && shannon_entropy_bits(tok) >= 3.8
            {
                out.push_str("[SECRET_REDACTED]");
            } else {
                out.push_str(tok);
            }
        } else {
            let ch = input[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

fn redact_remembered(input: &str) -> String {
    let Ok(guard) = REMEMBERED_SECRETS.lock() else {
        return input.to_string();
    };
    if guard.is_empty() {
        return input.to_string();
    }
    let mut s = input.to_string();
    for secret in guard.iter() {
        if s.contains(secret.as_str()) {
            s = s.replace(secret.as_str(), "[REDACTED]");
        }
    }
    s
}

/// Full secret-redaction pipeline for logs, errors, and LLM diagnostics.
pub fn scrub_secrets(raw: &str) -> String {
    let s = redact_remembered(raw);
    let s = redact_url_userinfo(&s);
    let s = redact_query_params(&s);
    let s = redact_auth_schemes(&s);
    let s = redact_vendor_prefixes(&s);
    let s = redact_luhn_cards(&s);
    redact_high_entropy_tokens(&s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_multiple_bearers_and_vendor_keys() {
        let raw = "Authorization: Bearer tok_123456 and second Bearer abcdef999 plus AKIAIOSFODNN7EXAMPLE and glpat-abcdefghijklmnop";
        let clean = scrub_secrets(raw);
        assert!(!clean.contains("tok_123456"));
        assert!(!clean.contains("abcdef999"));
        assert!(!clean.contains("IOSFODNN7EXAMPLE"));
        assert!(!clean.contains("abcdefghijklmnop"));
        assert!(clean.contains("Bearer [REDACTED]"));
        assert!(clean.contains("AKIA[REDACTED]"));
    }

    #[test]
    fn scrubs_url_creds_and_signed_query_params() {
        let raw = "https://alice:s3cr3tpass@example.com/file?X-Amz-Signature=deadbeef12345678&ok=1";
        let clean = scrub_secrets(raw);
        assert!(!clean.contains("s3cr3tpass"));
        assert!(!clean.contains("deadbeef12345678"));
        assert!(clean.contains("[REDACTED]@example.com"));
        assert!(clean.contains("ok=1"));
    }

    #[test]
    fn scrubs_jwt_and_luhn_card_but_preserves_request_ids() {
        let jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc";
        let raw = format!("id=req_0123456789abcdef0123456789abcdef card=4111-1111-1111-1111 jwt={jwt}");
        let clean = scrub_secrets(&raw);
        assert!(clean.contains("req_0123456789abcdef0123456789abcdef"));
        assert!(clean.contains("[CARD_REDACTED]"));
        assert!(!clean.contains("4111-1111-1111-1111"));
        assert!(!clean.contains("eyJzdWIi"));
    }

    #[test]
    fn without_typed_text_scrubs_payload_fail_closed() {
        assert_eq!(
            without_typed_text("type \"my secret \"quoted\" pass\""),
            "type [typed 23 chars]"
        );
        assert_eq!(without_typed_text("click @\"Save\""), "click @\"Save\"");
    }
}
