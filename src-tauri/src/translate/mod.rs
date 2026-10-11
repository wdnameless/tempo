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

/// Translates text using an OpenAI-compatible plain-text chat completion.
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

    let translated_text = aitext::map_ai_outcome(outcome)?;

    Ok(TranslateResponse {
        translated_text,
        detected_language,
    })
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

    #[tokio::test]
    async fn test_empty_api_key_fails_with_auth_error() {
        let endpoint = dummy_endpoint("   ");
        let req = TranslateRequest {
            text: "Valid text".into(),
            source: "en".into(),
            target: "ru".into(),
        };

        let result = translate_text(req, &endpoint).await;
        assert_eq!(result, Err(TranslateError::Auth));
    }
}
