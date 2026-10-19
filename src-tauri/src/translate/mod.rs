//! Translation module: core translation logic, language detection, and selection capture.

pub mod selection;
pub use selection::{capture_selection, SelectionError};
pub mod reference;
pub use reference::{commons_images, define, glossary_lookup, Definition, RefError, RefImage};
pub mod ocr;
pub use ocr::{ocr_region, OcrError};
pub mod docs;
pub use docs::{translate_document, DocError, JobHandle};
pub mod aitext;
pub use aitext::{rewrite, summarize, RewriteStyle, SummarizeLength, TranslateAiResponse};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranslateRequest {
    pub text: String,
    pub source: String,
    pub target: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranslateResponse {
    pub translated_text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detected_language: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Endpoint {
    pub base_url: String,
    pub model: String,
    pub api_key: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TranslateError {
    Empty,
    Offline(String),
    Auth,
    Timeout,
    Model(String),
}

impl std::fmt::Display for TranslateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TranslateError::Empty => write!(f, "empty: text is empty"),
            TranslateError::Offline(msg) => write!(f, "offline: {msg}"),
            TranslateError::Auth => write!(f, "auth: invalid or missing API key"),
            TranslateError::Timeout => write!(f, "timeout: request timed out"),
            TranslateError::Model(msg) => write!(f, "model: {msg}"),
        }
    }
}

impl std::error::Error for TranslateError {}

const EN_WORDS: &[&str] = &[
    "the", "and", "is", "in", "it", "you", "that", "he", "was", "for",
    "on", "are", "as", "with", "his", "they", "at", "be", "this", "have",
    "from", "one", "had", "by", "word", "but", "not", "what", "all",
    "were", "we", "when", "your", "can", "said", "there", "use", "an",
    "each", "which", "she", "do", "how", "their", "if", "will", "up",
    "other", "about", "out", "many", "then", "them", "these", "so",
    "some", "her", "would", "make", "like", "him", "into", "time", "has",
    "look", "two", "more", "write", "go", "see", "number", "no", "way",
    "could", "people", "my", "than", "first", "water", "been", "call",
    "who", "oil", "its", "now", "find", "hello", "world",
];

const DE_WORDS: &[&str] = &[
    "der", "die", "das", "und", "ist", "in", "den", "von", "zu", "mit",
    "sich", "des", "auf", "für", "nicht", "ein", "eine", "einen", "einer",
    "eines", "einem", "dem", "als", "auch", "es", "an", "werden", "aus",
    "er", "hat", "dass", "sie", "nach", "wird", "bei", "guten", "morgen",
    "tag", "abend",
];

const FR_WORDS: &[&str] = &[
    "le", "la", "les", "de", "et", "un", "une", "dans", "que", "qui",
    "est", "pour", "pas", "ce", "sur", "avec", "sont", "plus", "par",
    "mais", "nous", "vous", "ils", "bonjour", "monde",
];

const ES_WORDS: &[&str] = &[
    "el", "la", "los", "las", "de", "que", "y", "en", "un", "una",
    "por", "con", "para", "es", "del", "al", "como", "más", "pero",
    "sus", "hola", "amigo",
];

const IT_WORDS: &[&str] = &[
    "il", "lo", "la", "i", "gli", "le", "di", "che", "e", "un",
    "uno", "una", "in", "per", "del", "della", "con", "non", "ciao",
];

const PT_WORDS: &[&str] = &[
    "o", "a", "os", "as", "de", "do", "da", "dos", "das", "que",
    "em", "um", "uma", "para", "com", "não", "por", "mais", "olá",
];

/// Detects ISO 639-1 language code from input text.
pub fn detect_language(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }

    let mut cyrillic_count = 0usize;
    let mut latin_count = 0usize;
    let mut cjk_count = 0usize;
    let mut arabic_count = 0usize;
    let mut hebrew_count = 0usize;
    let mut greek_count = 0usize;
    let mut devanagari_count = 0usize;
    let mut hangul_count = 0usize;
    let mut kana_count = 0usize;

    for ch in trimmed.chars() {
        match ch {
            '\u{0400}'..='\u{04FF}' | '\u{0500}'..='\u{052F}' => cyrillic_count += 1,
            'a'..='z' | 'A'..='Z' | '\u{00C0}'..='\u{024F}' => latin_count += 1,
            '\u{4E00}'..='\u{9FFF}' => cjk_count += 1,
            '\u{3040}'..='\u{309F}' | '\u{30A0}'..='\u{30FF}' => kana_count += 1,
            '\u{AC00}'..='\u{D7AF}' | '\u{1100}'..='\u{11FF}' => hangul_count += 1,
            '\u{0600}'..='\u{06FF}' => arabic_count += 1,
            '\u{0590}'..='\u{05FF}' => hebrew_count += 1,
            '\u{0370}'..='\u{03FF}' => greek_count += 1,
            '\u{0900}'..='\u{097F}' => devanagari_count += 1,
            _ => {}
        }
    }

    if kana_count > 0 {
        return Some("ja".into());
    }
    if hangul_count > 0 {
        return Some("ko".into());
    }
    if cjk_count > 0 {
        return Some("zh".into());
    }
    if arabic_count > 0 {
        return Some("ar".into());
    }
    if hebrew_count > 0 {
        return Some("he".into());
    }
    if greek_count > 0 {
        return Some("el".into());
    }
    if devanagari_count > 0 {
        return Some("hi".into());
    }

    if cyrillic_count > latin_count && cyrillic_count > 0 {
        let lower = trimmed.to_lowercase();
        if lower.contains('і') || lower.contains('ї') || lower.contains('є') || lower.contains('ґ') {
            return Some("uk".into());
        }
        if lower.contains('ў') {
            return Some("be".into());
        }
        return Some("ru".into());
    }

    if latin_count > 0 {
        let lower = trimmed.to_lowercase();
        let words: Vec<&str> = lower
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| !w.is_empty())
            .collect();

        let mut de_score = 0;
        let mut fr_score = 0;
        let mut es_score = 0;
        let mut it_score = 0;
        let mut pt_score = 0;
        let mut en_score = 0;

        for w in &words {
            if EN_WORDS.contains(w) {
                en_score += 1;
            }
            if DE_WORDS.contains(w) {
                de_score += 1;
            }
            if FR_WORDS.contains(w) {
                fr_score += 1;
            }
            if ES_WORDS.contains(w) {
                es_score += 1;
            }
            if IT_WORDS.contains(w) {
                it_score += 1;
            }
            if PT_WORDS.contains(w) {
                pt_score += 1;
            }
        }

        let max_score = en_score.max(de_score).max(fr_score).max(es_score).max(it_score).max(pt_score);
        if max_score > 0 {
            if de_score == max_score {
                return Some("de".into());
            }
            if fr_score == max_score {
                return Some("fr".into());
            }
            if es_score == max_score {
                return Some("es".into());
            }
            if it_score == max_score {
                return Some("it".into());
            }
            if pt_score == max_score {
                return Some("pt".into());
            }
            return Some("en".into());
        }

        if lower.contains('ä') || lower.contains('ö') || lower.contains('ü') || lower.contains('ß') {
            return Some("de".into());
        }
        if lower.contains('é') || lower.contains('è') || lower.contains('ê') || lower.contains('ç') {
            return Some("fr".into());
        }
        if lower.contains('ñ') || lower.contains('¿') || lower.contains('¡') {
            return Some("es".into());
        }
        if lower.contains('ã') || lower.contains('õ') {
            return Some("pt".into());
        }

        return Some("en".into());
    }

    None
}
/// Keyless translation via the Google Translate web endpoint (`client=gtx`).
/// Same response shape as the AI path; `detected_language` comes from the
/// service when source is `auto`. No key, no account, no cost.
async fn translate_free(text: &str, source: &str, target: &str) -> Result<TranslateResponse, TranslateError> {
    let sl = if source.is_empty() { "auto" } else { source };
    let gtx_base = std::env::var("TEMPO_GTX_BASE")
        .unwrap_or_else(|_| "https://translate.googleapis.com".to_string());
    let url = format!(
        "{}/translate_a/single?client=gtx&sl={}&tl={}&dt=t",
        gtx_base.trim_end_matches('/'),
        urlencoding_safe(sl),
        urlencoding_safe(target)
    );
    let client = free_client()?;
    let resp = client
        .post(&url)
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body(format!("q={}", urlencoding_safe(text)))
        .send()
        .await
        .map_err(|e| map_send_error(e, "google translate unreachable"))?;
    // gtx fails in many ways (429, 403, HTML sorry-page with 200): any
    // non-JSON success falls through to MyMemory. Only a parsed gtx body wins.
    if resp.status().is_success() {
        if let Some(body) = fetch_json_try(resp).await {
            if let Ok(parsed) = parse_gtx_response(&body, sl) {
                return Ok(parsed);
            }
        }
        return translate_free_mymemory(text, sl, target).await;
    }
    translate_free_mymemory(text, sl, target).await
}

/// Reads a body as JSON, returning None instead of a Model error.
/// Used where the caller has a fallback provider to try next.
async fn fetch_json_try(resp: reqwest::Response) -> Option<serde_json::Value> {
    resp.json().await.ok()
}

/// Shared reqwest client for the free (keyless) providers.
fn free_client() -> Result<reqwest::Client, TranslateError> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| TranslateError::Offline(format!("http client: {e}")))
}

/// Maps a send failure to Timeout/Offline with the provider name attached.
fn map_send_error(e: reqwest::Error, who: &str) -> TranslateError {
    if e.is_timeout() {
        TranslateError::Timeout
    } else {
        TranslateError::Offline(format!("{who}: {e}"))
    }
}

/// Reads a success-body as JSON; non-2xx callers handle status first.
async fn fetch_json(resp: reqwest::Response, who: &str) -> Result<serde_json::Value, TranslateError> {
    resp.json()
        .await
        .map_err(|e| TranslateError::Model(format!("{who} bad response: {e}")))
}

/// Parses a `translate_a/single` JSON body into our response shape.
/// Segments live in `[0][i][0]`; detected source (auto mode) in `[2]`.
fn parse_gtx_response(body: &serde_json::Value, sl: &str) -> Result<TranslateResponse, TranslateError> {
    let translated_text = body
        .get(0)
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|seg| seg.get(0).and_then(|s| s.as_str()))
                .collect::<String>()
        })
        .unwrap_or_default();
    if translated_text.trim().is_empty() {
        return Err(TranslateError::Model("empty translation".into()));
    }
    let detected_language = if sl.eq_ignore_ascii_case("auto") {
        body.get(2).and_then(|v| v.as_str()).map(|s| s.to_string())
    } else {
        None
    };
    Ok(TranslateResponse { translated_text, detected_language })
}
/// Second free tier: MyMemory (`api.mymemory.translated.net/get`), keyless
/// with a daily quota. Used only when Google gtx rate-limits (429/5xx).
async fn translate_free_mymemory(text: &str, source: &str, target: &str) -> Result<TranslateResponse, TranslateError> {
    let base = std::env::var("TEMPO_MYMEMORY_BASE")
        .unwrap_or_else(|_| "https://api.mymemory.translated.net".to_string());
    // MyMemory rejects `auto` in langpair ("'AUTO' IS AN INVALID SOURCE
    // LANGUAGE"). Resolve via script heuristic; gibberish falls back to
    // English, and untranslatable input surfaces as a Model error, not Offline.
    let sl = if source.is_empty() || source.eq_ignore_ascii_case("auto") {
        detect_language(text).unwrap_or_else(|| "en".to_string())
    } else {
        source.to_string()
    };
    // Same language in and out: nothing to translate. MyMemory answers 403
    // ("SELECT TWO DISTINCT LANGUAGES"); answer locally instead of failing.
    if sl.eq_ignore_ascii_case(target) {
        return Ok(TranslateResponse {
            translated_text: text.to_string(),
            detected_language: Some(sl),
        });
    }
    let url = format!(
        "{}/get?q={}&langpair={}|{}",
        base.trim_end_matches('/'),
        urlencoding_safe(text),
        urlencoding_safe(&sl),
        urlencoding_safe(target)
    );
    let client = free_client()?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| map_send_error(e, "free translate unreachable (google 429, mymemory"))?;
    if !resp.status().is_success() {
        return Err(TranslateError::Offline(format!(
            "free translate rate-limited (google down, mymemory HTTP {})",
            resp.status()
        )));
    }
    parse_mymemory_response(&fetch_json(resp, "mymemory").await?)
}

/// Parses MyMemory `/get` JSON: `responseData.translatedText`.
/// `quotaFinished` and `INVALID EMAIL` responses become honest Model errors.
fn parse_mymemory_response(body: &serde_json::Value) -> Result<TranslateResponse, TranslateError> {
    if body.get("quotaFinished").and_then(|v| v.as_bool()).unwrap_or(false) {
        return Err(TranslateError::Model("free quota finished, try later".into()));
    }
    let translated_text = body
        .get("responseData")
        .and_then(|v| v.get("translatedText"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .trim()
        .to_string();
    if translated_text.is_empty()
        || translated_text.contains("INVALID EMAIL")
        || translated_text.contains("QUERY LENGTH LIMIT")
        || translated_text.contains("INVALID SOURCE LANGUAGE")
        || translated_text.contains("INVALID TARGET LANGUAGE")
        || translated_text.contains("SELECT TWO DISTINCT LANGUAGES")
    {
        return Err(TranslateError::Model("empty translation".into()));
    }
    Ok(TranslateResponse { translated_text, detected_language: None })
}


/// Minimal percent-encoding for query/form values (no new deps).
fn urlencoding_safe(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Translates text. Free by default: when no API key is configured, uses the
/// keyless Google Translate web endpoint; otherwise uses the AI gateway (BYOK).
///
/// Input invariants enforced before any network activity:
/// - Rejects empty/whitespace text with `TranslateError::Empty`.
/// - Rejects target language `auto` with `TranslateError::Model`.
///
/// When source is `auto`, runs heuristic language detection and populates `detected_language`.
pub async fn translate_text(
    req: TranslateRequest,
    endpoint: &Endpoint,
) -> Result<TranslateResponse, TranslateError> {
    let trimmed = req.text.trim();
    if trimmed.is_empty() {
        return Err(TranslateError::Empty);
    }

    let target = req.target.trim();
    if target.is_empty() || target.eq_ignore_ascii_case("auto") {
        return Err(TranslateError::Model("target language cannot be auto".into()));
    }

    if endpoint.api_key.trim().is_empty() {
        return translate_free(trimmed, req.source.trim(), target).await;
    }
    let is_auto_source = req.source.trim().is_empty() || req.source.trim().eq_ignore_ascii_case("auto");
    let detected_language = if is_auto_source {
        detect_language(trimmed).or_else(|| Some("auto".to_string()))
    } else {
        None
    };

    let source_desc = if let Some(lang) = &detected_language {
        if lang == "auto" {
            "its original language".to_string()
        } else {
            lang.clone()
        }
    } else {
        req.source.trim().to_string()
    };

    let system_prompt = format!(
        "You are a professional translator. Translate the text from {source_desc} to {target}. Output ONLY the translated text without explanations, greetings, quotes, or notes."
    );

    let outcome = crate::ai::complete_plain(
        &endpoint.base_url,
        &endpoint.api_key,
        &endpoint.model,
        &system_prompt,
        trimmed,
    )
    .await;

    // A broken key / dead base URL must not kill translation: the free tier
    // works without any key. Only Auth errors (user must fix the key) and
    // good translations return from the AI path.
    match aitext::map_ai_outcome(outcome) {
        Ok(translated_text) => Ok(TranslateResponse {
            translated_text,
            detected_language,
        }),
        Err(TranslateError::Auth) => Err(TranslateError::Auth),
        Err(_) => {
            translate_free(trimmed, req.source.trim(), target).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn dummy_endpoint(key: &str) -> Endpoint {
        Endpoint {
            base_url: "http://127.0.0.1:1".into(),
            model: "gpt-4o-mini".into(),
            api_key: key.into(),
        }
    }


    #[tokio::test]
    async fn test_empty_text_rejected_before_network() {
        let endpoint = dummy_endpoint("sk-test");
        let req = TranslateRequest {
            text: "   ".into(),
            source: "auto".into(),
            target: "ru".into(),
        };

        let result = translate_text(req, &endpoint).await;
        assert_eq!(result, Err(TranslateError::Empty));
    }

    #[tokio::test]
    async fn test_target_auto_rejected_before_network() {
        let endpoint = dummy_endpoint("sk-test");
        let req = TranslateRequest {
            text: "Hello world".into(),
            source: "auto".into(),
            target: "auto".into(),
        };

        let result = translate_text(req, &endpoint).await;
        assert!(matches!(result, Err(TranslateError::Model(_))));
    }

    #[tokio::test]
    async fn test_dead_ai_endpoint_falls_back_to_free_tier() {
        // 127.0.0.1:1 refuses connections: AI fails Offline, free tier must be
        // attempted (its own failure proves the fallback ran — Offline from
        // MyMemory, not the raw AI connection error).
        let endpoint = dummy_endpoint("sk-test");
        let req = TranslateRequest {
            text: "Hello world".into(),
            source: "en".into(),
            target: "ru".into(),
        };
        let result = translate_text(req, &endpoint).await;
        // Either tier may win depending on network; what must NOT happen is a
        // raw AI connect error surfacing as the final answer.
        if let Err(TranslateError::Offline(msg)) = &result {
            assert!(
                !msg.contains("127.0.0.1"),
                "AI connect error leaked instead of falling back: {msg}"
            );
        }
    }

    #[test]
    fn test_detect_language_cyrillic() {
        assert_eq!(detect_language("Привет, мир!"), Some("ru".into()));
        assert_eq!(detect_language("Доброго вечора, ми з України"), Some("uk".into()));
    }

    #[test]
    fn test_detect_language_latin_languages() {
        assert_eq!(detect_language("Hello world, this is an English sentence."), Some("en".into()));
        assert_eq!(detect_language("Guten Morgen, wie geht es dir?"), Some("de".into()));
        assert_eq!(detect_language("Bonjour le monde, c'est magnifique."), Some("fr".into()));
        assert_eq!(detect_language("Hola amigo, como estas?"), Some("es".into()));
    }

    #[test]
    fn test_detect_language_cjk() {
        assert_eq!(detect_language("こんにちは世界"), Some("ja".into()));
        assert_eq!(detect_language("你好世界"), Some("zh".into()));
        assert_eq!(detect_language("안녕하세요 세계"), Some("ko".into()));
    }

    #[test]
    fn test_detect_language_empty() {
        assert_eq!(detect_language(""), None);
        assert_eq!(detect_language("   "), None);
    }

    #[test]
    fn test_translate_error_display_formatting() {
        assert_eq!(TranslateError::Empty.to_string(), "empty: text is empty");
        assert_eq!(TranslateError::Auth.to_string(), "auth: invalid or missing API key");
        assert_eq!(TranslateError::Timeout.to_string(), "timeout: request timed out");
        assert_eq!(
            TranslateError::Offline("host unreachable".into()).to_string(),
            "offline: host unreachable"
        );
        assert_eq!(
            TranslateError::Model("invalid request".into()).to_string(),
            "model: invalid request"
        );
    }

    #[test]
    fn test_gtx_parser_joins_segments_and_detects() {
        let body: serde_json::Value = serde_json::from_str(
            r#"[[["Something","Что то",null,null,10],[", friend","x",null,null,5]],null,"ru",null,null,null,1]"#,
        )
        .unwrap();
        let res = parse_gtx_response(&body, "auto").unwrap();
        assert_eq!(res.translated_text, "Something, friend");
        assert_eq!(res.detected_language, Some("ru".to_string()));
    }

    #[test]
    fn test_gtx_parser_empty_is_model_error() {
        let body: serde_json::Value = serde_json::from_str(r#"[[[null,null]]]"#).unwrap();
        assert!(matches!(parse_gtx_response(&body, "auto"), Err(TranslateError::Model(_))));
    }

    #[test]
    fn test_gtx_parser_explicit_source_has_no_detected() {
        let body: serde_json::Value = serde_json::from_str(r#"[[["Hi","Привет",null,null,10]],null,"ru",null,null,null,1]"#).unwrap();
        let res = parse_gtx_response(&body, "ru").unwrap();
        assert_eq!(res.detected_language, None);
    }

    #[test]
    fn test_urlencoding_safe_escapes() {
        assert_eq!(urlencoding_safe("hello world"), "hello%20world");
        assert_eq!(urlencoding_safe("Что"), "%D0%A7%D1%82%D0%BE");
        assert_eq!(urlencoding_safe("abc-_.~"), "abc-_.~");
    }

    #[test]
    fn test_mymemory_parser_ok() {
        let body: serde_json::Value = serde_json::from_str(
            r#"{"responseData":{"translatedText":"Something"},"quotaFinished":false}"#,
        )
        .unwrap();
        let res = parse_mymemory_response(&body).unwrap();
        assert_eq!(res.translated_text, "Something");
    }

    #[test]
    fn test_mymemory_parser_quota_is_model_error() {
        let body: serde_json::Value = serde_json::from_str(
            r#"{"responseData":{"translatedText":""},"quotaFinished":true}"#,
        )
        .unwrap();
        assert!(matches!(parse_mymemory_response(&body), Err(TranslateError::Model(_))));
    }

    #[test]
    fn test_mymemory_parser_invalid_email_is_model_error() {
        let body: serde_json::Value = serde_json::from_str(
            r#"{"responseData":{"translatedText":"INVALID EMAIL"},"quotaFinished":false}"#,
        )
        .unwrap();
        assert!(matches!(parse_mymemory_response(&body), Err(TranslateError::Model(_))));
    }

    #[test]
    fn test_mymemory_parser_invalid_source_is_model_error() {
        let body: serde_json::Value = serde_json::from_str(
            r#"{"responseData":{"translatedText":"'AUTO' IS AN INVALID SOURCE LANGUAGE"},"quotaFinished":null}"#,
        )
        .unwrap();
        assert!(matches!(parse_mymemory_response(&body), Err(TranslateError::Model(_))));
    }

    #[test]
    fn test_detect_language_routes_cyrillic_and_latin() {
        assert_eq!(detect_language("привет мир").as_deref(), Some("ru"));
        assert_eq!(detect_language("hello world").as_deref(), Some("en"));
        assert_eq!(detect_language("aasd").as_deref(), Some("en"));
    }
}
