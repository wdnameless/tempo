//! Multi-provider translation engines (QTranslate-style selectable providers).
//!
//! Supported engines:
//! - `auto`: Tempo smart default (AI BYOK if configured, else Google -> MyMemory).
//! - `google`: Google Translate web endpoint (`client=gtx`, keyless).
//! - `bing`: Microsoft Bing / Edge Translator (keyless JWT + Cognitive v3 API).
//! - `deepl`: DeepL API Free (`:fx`) / Pro (BYOK key in OS credential store).
//! - `yandex`: Yandex Cloud Translate v2 (BYOK) or Yandex web endpoint (keyless).
//! - `mymemory`: MyMemory Translation API (keyless).
//! - `libre`: LibreTranslate (custom / self-hosted URL, optional API key).
//! - `ai`: Tempo configured LLM / OpenAI-compatible AI model.

use serde::{Deserialize, Serialize};
use std::sync::LazyLock;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

use super::{
    aitext, detect_language, fetch_json, free_client, map_send_error, parse_gtx_response,
    translate_free, translate_free_mymemory, urlencoding_safe, Endpoint, TranslateError,
    TranslateRequest, TranslateResponse,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TranslateProvider {
    #[default]
    Auto,
    Google,
    Bing,
    DeepL,
    Yandex,
    MyMemory,
    Libre,
    Ai,
}

impl TranslateProvider {
    pub fn parse(raw: Option<&str>) -> Self {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            Some("google") => Self::Google,
            Some("bing") | Some("microsoft") => Self::Bing,
            Some("deepl") => Self::DeepL,
            Some("yandex") => Self::Yandex,
            Some("mymemory") => Self::MyMemory,
            Some("libre") | Some("libretranslate") => Self::Libre,
            Some("ai") | Some("llm") => Self::Ai,
            _ => Self::Auto,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Google => "google",
            Self::Bing => "bing",
            Self::DeepL => "deepl",
            Self::Yandex => "yandex",
            Self::MyMemory => "mymemory",
            Self::Libre => "libre",
            Self::Ai => "ai",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct ProviderOptions {
    pub provider: TranslateProvider,
    /// Optional provider-specific API key (DeepL / Yandex Cloud / LibreTranslate).
    pub api_key: Option<String>,
    /// Optional custom endpoint URL (primarily for LibreTranslate).
    pub custom_url: Option<String>,
}

struct CachedBingToken {
    token: String,
    fetched_at: Instant,
}

static BING_TOKEN_CACHE: LazyLock<Mutex<Option<CachedBingToken>>> =
    LazyLock::new(|| Mutex::new(None));

/// Dispatches translation to the selected provider.
pub async fn translate_with_provider(
    req: TranslateRequest,
    endpoint: &Endpoint,
    opts: &ProviderOptions,
) -> Result<TranslateResponse, TranslateError> {
    let trimmed = req.text.trim();
    if trimmed.is_empty() {
        return Err(TranslateError::Empty);
    }

    let target = req.target.trim();
    if target.is_empty() || target.eq_ignore_ascii_case("auto") {
        return Err(TranslateError::Model("target language cannot be auto".into()));
    }

    let source = req.source.trim();
    match opts.provider {
        TranslateProvider::Auto => super::translate_text(req, endpoint).await,
        TranslateProvider::Google => translate_google_only(trimmed, source, target).await,
        TranslateProvider::Bing => translate_bing(trimmed, source, target).await,
        TranslateProvider::DeepL => {
            let key = opts.api_key.as_deref().unwrap_or("").trim();
            translate_deepl(trimmed, source, target, key).await
        }
        TranslateProvider::Yandex => {
            let key = opts.api_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
            translate_yandex(trimmed, source, target, key).await
        }
        TranslateProvider::MyMemory => translate_free_mymemory(trimmed, source, target).await,
        TranslateProvider::Libre => {
            let base = opts
                .custom_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("https://libretranslate.com");
            let key = opts.api_key.as_deref().map(str::trim).filter(|s| !s.is_empty());
            translate_libre(trimmed, source, target, base, key).await
        }
        TranslateProvider::Ai => translate_ai_strict(trimmed, source, target, endpoint).await,
    }
}

async fn translate_google_only(
    text: &str,
    source: &str,
    target: &str,
) -> Result<TranslateResponse, TranslateError> {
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

    if !resp.status().is_success() {
        return Err(TranslateError::Offline(format!(
            "google translate HTTP {}",
            resp.status()
        )));
    }
    let body = fetch_json(resp, "google").await?;
    parse_gtx_response(&body, sl)
}

pub fn bing_lang_code(code: &str) -> String {
    match code.trim().to_ascii_lowercase().as_str() {
        "zh" | "zh-cn" => "zh-Hans".to_string(),
        "zh-tw" => "zh-Hant".to_string(),
        other => other.to_string(),
    }
}

async fn fetch_bing_token(client: &reqwest::Client, force_refresh: bool) -> Result<String, TranslateError> {
    let mut guard = BING_TOKEN_CACHE.lock().await;
    if !force_refresh {
        if let Some(cached) = guard.as_ref() {
            if cached.fetched_at.elapsed() < Duration::from_secs(420) {
                return Ok(cached.token.clone());
            }
        }
    }

    let auth_url = std::env::var("TEMPO_BING_AUTH_URL")
        .unwrap_or_else(|_| "https://edge.microsoft.com/translate/auth".to_string());
    let resp = client
        .get(&auth_url)
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/131.0.0.0",
        )
        .send()
        .await
        .map_err(|e| map_send_error(e, "bing auth unreachable"))?;

    if !resp.status().is_success() {
        return Err(TranslateError::Offline(format!(
            "bing auth HTTP {}",
            resp.status()
        )));
    }

    let token = resp
        .text()
        .await
        .map_err(|e| TranslateError::Model(format!("bing auth bad body: {e}")))?
        .trim()
        .to_string();

    if token.is_empty() {
        return Err(TranslateError::Model("bing auth returned empty token".into()));
    }

    *guard = Some(CachedBingToken {
        token: token.clone(),
        fetched_at: Instant::now(),
    });
    Ok(token)
}

async fn translate_bing(
    text: &str,
    source: &str,
    target: &str,
) -> Result<TranslateResponse, TranslateError> {
    let client = free_client()?;
    let is_auto = source.is_empty() || source.eq_ignore_ascii_case("auto");
    let to_code = bing_lang_code(target);
    let base = std::env::var("TEMPO_BING_BASE")
        .unwrap_or_else(|_| "https://api-edge.cognitive.microsofttranslator.com".to_string());

    let mut url = format!(
        "{}/translate?api-version=3.0&to={}",
        base.trim_end_matches('/'),
        urlencoding_safe(&to_code)
    );
    if !is_auto {
        let from_code = bing_lang_code(source);
        url.push_str(&format!("&from={}", urlencoding_safe(&from_code)));
    }

    let payload = serde_json::json!([{ "Text": text }]);

    for attempt in 0..2 {
        let token = fetch_bing_token(&client, attempt > 0).await?;
        let resp = client
            .post(&url)
            .bearer_auth(&token)
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .json(&payload)
            .send()
            .await
            .map_err(|e| map_send_error(e, "bing translate unreachable"))?;

        if (resp.status() == reqwest::StatusCode::UNAUTHORIZED
            || resp.status() == reqwest::StatusCode::FORBIDDEN)
            && attempt == 0
        {
            continue;
        }
        if !resp.status().is_success() {
            return Err(TranslateError::Offline(format!(
                "bing translate HTTP {}",
                resp.status()
            )));
        }
        let body = fetch_json(resp, "bing").await?;
        return parse_bing_response(&body, is_auto);
    }

    Err(TranslateError::Offline("bing translate token expired".into()))
}

pub fn parse_bing_response(
    body: &serde_json::Value,
    is_auto: bool,
) -> Result<TranslateResponse, TranslateError> {
    let first = body
        .get(0)
        .ok_or_else(|| TranslateError::Model("bing empty response array".into()))?;
    let translated_text = first
        .get("translations")
        .and_then(|v| v.get(0))
        .and_then(|v| v.get("text"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();

    if translated_text.trim().is_empty() {
        return Err(TranslateError::Model("bing returned empty translation".into()));
    }

    let detected_language = if is_auto {
        first
            .get("detectedLanguage")
            .and_then(|v| v.get("language"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_lowercase())
    } else {
        None
    };

    Ok(TranslateResponse {
        translated_text,
        detected_language,
    })
}

pub fn deepl_lang_code(code: &str, is_target: bool) -> String {
    let lower = code.trim().to_ascii_lowercase();
    match (lower.as_str(), is_target) {
        ("en", true) => "EN-US".to_string(),
        ("pt", true) => "PT-PT".to_string(),
        ("zh" | "zh-cn" | "zh-hans", _) => "ZH".to_string(),
        _ => lower.to_ascii_uppercase(),
    }
}

async fn translate_deepl(
    text: &str,
    source: &str,
    target: &str,
    api_key: &str,
) -> Result<TranslateResponse, TranslateError> {
    if api_key.is_empty() {
        return Err(TranslateError::Auth);
    }

    let base = std::env::var("TEMPO_DEEPL_BASE").unwrap_or_else(|_| {
        if api_key.ends_with(":fx") {
            "https://api-free.deepl.com".to_string()
        } else {
            "https://api.deepl.com".to_string()
        }
    });
    let url = format!("{}/v2/translate", base.trim_end_matches('/'));
    let is_auto = source.is_empty() || source.eq_ignore_ascii_case("auto");

    let mut payload = serde_json::Map::new();
    payload.insert("text".into(), serde_json::json!([text]));
    payload.insert("target_lang".into(), serde_json::json!(deepl_lang_code(target, true)));
    if !is_auto {
        payload.insert(
            "source_lang".into(),
            serde_json::json!(deepl_lang_code(source, false)),
        );
    }

    let client = free_client()?;
    let resp = client
        .post(&url)
        .header("Authorization", format!("DeepL-Auth-Key {api_key}"))
        .json(&serde_json::Value::Object(payload))
        .send()
        .await
        .map_err(|e| map_send_error(e, "deepl unreachable"))?;

    if resp.status() == reqwest::StatusCode::UNAUTHORIZED
        || resp.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err(TranslateError::Auth);
    }
    if !resp.status().is_success() {
        return Err(TranslateError::Model(format!("deepl HTTP {}", resp.status())));
    }
    let body = fetch_json(resp, "deepl").await?;
    parse_deepl_response(&body, is_auto)
}

pub fn parse_deepl_response(
    body: &serde_json::Value,
    is_auto: bool,
) -> Result<TranslateResponse, TranslateError> {
    let first = body
        .get("translations")
        .and_then(|v| v.get(0))
        .ok_or_else(|| TranslateError::Model("deepl empty translations".into()))?;
    let translated_text = first
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();

    if translated_text.trim().is_empty() {
        return Err(TranslateError::Model("deepl returned empty translation".into()));
    }

    let detected_language = if is_auto {
        first
            .get("detected_source_language")
            .and_then(|v| v.as_str())
            .map(|s| s.to_ascii_lowercase())
    } else {
        None
    };

    Ok(TranslateResponse {
        translated_text,
        detected_language,
    })
}

async fn translate_yandex(
    text: &str,
    source: &str,
    target: &str,
    api_key: Option<&str>,
) -> Result<TranslateResponse, TranslateError> {
    let client = free_client()?;
    let is_auto = source.is_empty() || source.eq_ignore_ascii_case("auto");

    if let Some(key) = api_key {
        let base = std::env::var("TEMPO_YANDEX_CLOUD_BASE")
            .unwrap_or_else(|_| "https://translate.api.cloud.yandex.net".to_string());
        let url = format!("{}/translate/v2/translate", base.trim_end_matches('/'));
        let mut payload = serde_json::Map::new();
        payload.insert("texts".into(), serde_json::json!([text]));
        payload.insert("targetLanguageCode".into(), serde_json::json!(target));
        if !is_auto {
            payload.insert("sourceLanguageCode".into(), serde_json::json!(source));
        }

        let resp = client
            .post(&url)
            .header("Authorization", format!("Api-Key {key}"))
            .json(&serde_json::Value::Object(payload))
            .send()
            .await
            .map_err(|e| map_send_error(e, "yandex cloud unreachable"))?;

        if resp.status() == reqwest::StatusCode::UNAUTHORIZED
            || resp.status() == reqwest::StatusCode::FORBIDDEN
        {
            return Err(TranslateError::Auth);
        }
        if !resp.status().is_success() {
            return Err(TranslateError::Model(format!(
                "yandex cloud HTTP {}",
                resp.status()
            )));
        }
        let body = fetch_json(resp, "yandex").await?;
        return parse_yandex_cloud_response(&body, is_auto);
    }

    // Keyless Yandex mobile-web endpoint
    let lang_param = if is_auto {
        target.to_string()
    } else {
        format!("{source}-{target}")
    };
    let base = std::env::var("TEMPO_YANDEX_FREE_BASE")
        .unwrap_or_else(|_| "https://translate.yandex.net".to_string());
    let url = format!(
        "{}/api/v1/tr.json/translate?srv=android&lang={}",
        base.trim_end_matches('/'),
        urlencoding_safe(&lang_param)
    );
    let resp = client
        .post(&url)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .header(
            reqwest::header::USER_AGENT,
            "ru.yandex.translate/3.20.2024",
        )
        .body(format!("text={}", urlencoding_safe(text)))
        .send()
        .await
        .map_err(|e| map_send_error(e, "yandex translate unreachable"))?;

    if !resp.status().is_success() {
        return Err(TranslateError::Offline(format!(
            "yandex translate HTTP {} (configure Yandex Cloud API key for unlimited access)",
            resp.status()
        )));
    }
    let body = fetch_json(resp, "yandex").await?;
    parse_yandex_free_response(&body, is_auto)
}

pub fn parse_yandex_cloud_response(
    body: &serde_json::Value,
    is_auto: bool,
) -> Result<TranslateResponse, TranslateError> {
    let first = body
        .get("translations")
        .and_then(|v| v.get(0))
        .ok_or_else(|| TranslateError::Model("yandex cloud empty translations".into()))?;
    let translated_text = first
        .get("text")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    if translated_text.trim().is_empty() {
        return Err(TranslateError::Model("yandex returned empty translation".into()));
    }
    let detected_language = if is_auto {
        first
            .get("detectedLanguageCode")
            .and_then(|v| v.as_str())
            .map(|s| s.to_ascii_lowercase())
    } else {
        None
    };
    Ok(TranslateResponse {
        translated_text,
        detected_language,
    })
}

pub fn parse_yandex_free_response(
    body: &serde_json::Value,
    is_auto: bool,
) -> Result<TranslateResponse, TranslateError> {
    let translated_text = body
        .get("text")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|s| s.as_str())
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    if translated_text.trim().is_empty() {
        return Err(TranslateError::Model("yandex returned empty translation".into()));
    }
    let detected_language = if is_auto {
        body.get("lang")
            .and_then(|v| v.as_str())
            .and_then(|pair| pair.split('-').next())
            .map(|s| s.to_ascii_lowercase())
    } else {
        None
    };
    Ok(TranslateResponse {
        translated_text,
        detected_language,
    })
}

async fn translate_libre(
    text: &str,
    source: &str,
    target: &str,
    base_url: &str,
    api_key: Option<&str>,
) -> Result<TranslateResponse, TranslateError> {
    let url = format!("{}/translate", base_url.trim_end_matches('/'));
    let is_auto = source.is_empty() || source.eq_ignore_ascii_case("auto");
    let mut payload = serde_json::Map::new();
    payload.insert("q".into(), serde_json::json!(text));
    payload.insert(
        "source".into(),
        serde_json::json!(if is_auto { "auto" } else { source }),
    );
    payload.insert("target".into(), serde_json::json!(target));
    payload.insert("format".into(), serde_json::json!("text"));
    if let Some(key) = api_key {
        payload.insert("api_key".into(), serde_json::json!(key));
    }

    let client = free_client()?;
    let resp = client
        .post(&url)
        .json(&serde_json::Value::Object(payload))
        .send()
        .await
        .map_err(|e| map_send_error(e, "libretranslate unreachable"))?;

    if resp.status() == reqwest::StatusCode::UNAUTHORIZED
        || resp.status() == reqwest::StatusCode::FORBIDDEN
    {
        return Err(TranslateError::Auth);
    }
    if !resp.status().is_success() {
        return Err(TranslateError::Model(format!(
            "libretranslate HTTP {}",
            resp.status()
        )));
    }
    let body = fetch_json(resp, "libretranslate").await?;
    parse_libre_response(&body, is_auto)
}

pub fn parse_libre_response(
    body: &serde_json::Value,
    is_auto: bool,
) -> Result<TranslateResponse, TranslateError> {
    let translated_text = body
        .get("translatedText")
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .to_string();
    if translated_text.trim().is_empty() {
        return Err(TranslateError::Model(
            "libretranslate returned empty translation".into(),
        ));
    }
    let detected_language = if is_auto {
        body.get("detectedLanguage")
            .and_then(|v| v.get("language"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_ascii_lowercase())
    } else {
        None
    };
    Ok(TranslateResponse {
        translated_text,
        detected_language,
    })
}

async fn translate_ai_strict(
    text: &str,
    source: &str,
    target: &str,
    endpoint: &Endpoint,
) -> Result<TranslateResponse, TranslateError> {
    if endpoint.api_key.trim().is_empty() {
        return Err(TranslateError::Auth);
    }
    let is_auto = source.is_empty() || source.eq_ignore_ascii_case("auto");
    let detected_language = if is_auto {
        detect_language(text).or_else(|| Some("auto".to_string()))
    } else {
        None
    };
    let source_desc = match &detected_language {
        Some(lang) if lang != "auto" => lang.clone(),
        Some(_) => "its original language".to_string(),
        None => source.to_string(),
    };
    let system_prompt = format!(
        "You are a professional translator. Translate the text from {source_desc} to {target}. Output ONLY the translated text without explanations, greetings, quotes, or notes."
    );
    let outcome = crate::ai::complete_plain(
        &endpoint.base_url,
        &endpoint.api_key,
        &endpoint.model,
        &system_prompt,
        text,
    )
    .await;

    let translated_text = aitext::map_ai_outcome(outcome)?;
    Ok(TranslateResponse {
        translated_text,
        detected_language,
    })
}

#[allow(dead_code)]
async fn _keep_translate_free_referenced(
    text: &str,
    source: &str,
    target: &str,
) -> Result<TranslateResponse, TranslateError> {
    translate_free(text, source, target).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn provider_parse_maps_known_and_defaults_to_auto() {
        assert_eq!(TranslateProvider::parse(None), TranslateProvider::Auto);
        assert_eq!(TranslateProvider::parse(Some("google")), TranslateProvider::Google);
        assert_eq!(TranslateProvider::parse(Some("BING")), TranslateProvider::Bing);
        assert_eq!(TranslateProvider::parse(Some("microsoft")), TranslateProvider::Bing);
        assert_eq!(TranslateProvider::parse(Some("deepl")), TranslateProvider::DeepL);
        assert_eq!(TranslateProvider::parse(Some("yandex")), TranslateProvider::Yandex);
        assert_eq!(TranslateProvider::parse(Some("mymemory")), TranslateProvider::MyMemory);
        assert_eq!(TranslateProvider::parse(Some("libretranslate")), TranslateProvider::Libre);
        assert_eq!(TranslateProvider::parse(Some("ai")), TranslateProvider::Ai);
        assert_eq!(TranslateProvider::parse(Some("unknown")), TranslateProvider::Auto);
    }

    #[test]
    fn parse_bing_extracts_text_and_detected_language() {
        let body = serde_json::json!([{
            "detectedLanguage": { "language": "en", "score": 1.0 },
            "translations": [{ "text": "Привет мир", "to": "ru" }]
        }]);
        let res = parse_bing_response(&body, true).unwrap();
        assert_eq!(res.translated_text, "Привет мир");
        assert_eq!(res.detected_language.as_deref(), Some("en"));
    }

    #[test]
    fn parse_deepl_extracts_text_and_lowercased_source() {
        let body = serde_json::json!({
            "translations": [{
                "detected_source_language": "EN",
                "text": "Hallo Welt"
            }]
        });
        let res = parse_deepl_response(&body, true).unwrap();
        assert_eq!(res.translated_text, "Hallo Welt");
        assert_eq!(res.detected_language.as_deref(), Some("en"));
    }

    #[test]
    fn parse_yandex_free_and_cloud() {
        let free = serde_json::json!({ "code": 200, "lang": "en-ru", "text": ["Привет"] });
        let r1 = parse_yandex_free_response(&free, true).unwrap();
        assert_eq!(r1.translated_text, "Привет");
        assert_eq!(r1.detected_language.as_deref(), Some("en"));

        let cloud = serde_json::json!({
            "translations": [{ "text": "Привет", "detectedLanguageCode": "en" }]
        });
        let r2 = parse_yandex_cloud_response(&cloud, true).unwrap();
        assert_eq!(r2.translated_text, "Привет");
        assert_eq!(r2.detected_language.as_deref(), Some("en"));
    }

    #[test]
    fn parse_libre_extracts_text_and_detected() {
        let body = serde_json::json!({
            "translatedText": "Bonjour",
            "detectedLanguage": { "confidence": 99, "language": "en" }
        });
        let res = parse_libre_response(&body, true).unwrap();
        assert_eq!(res.translated_text, "Bonjour");
        assert_eq!(res.detected_language.as_deref(), Some("en"));
    }

    #[test]
    fn lang_code_mappings_handle_zh_and_deepl_targets() {
        assert_eq!(bing_lang_code("zh"), "zh-Hans");
        assert_eq!(deepl_lang_code("en", true), "EN-US");
        assert_eq!(deepl_lang_code("en", false), "EN");
        assert_eq!(deepl_lang_code("ru", true), "RU");
    }

    #[tokio::test]
    async fn deepl_without_key_returns_auth_error() {
        let ep = Endpoint {
            base_url: String::new(),
            model: String::new(),
            api_key: String::new(),
        };
        let opts = ProviderOptions {
            provider: TranslateProvider::DeepL,
            api_key: None,
            custom_url: None,
        };
        let req = TranslateRequest {
            text: "Hello".into(),
            source: "en".into(),
            target: "ru".into(),
        };
        assert_eq!(
            translate_with_provider(req, &ep, &opts).await,
            Err(TranslateError::Auth)
        );
    }
}
