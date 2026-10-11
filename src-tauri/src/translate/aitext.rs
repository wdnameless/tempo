//! AI text processing: text summarization and rewriting.

use serde::{Deserialize, Serialize};
use super::{Endpoint, TranslateError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SummarizeLength {
    Short,
    Medium,
    Detailed,
}

impl SummarizeLength {
    pub fn from_str_lenient(s: &str) -> Result<Self, TranslateError> {
        match s.trim().to_ascii_lowercase().as_str() {
            "short" => Ok(Self::Short),
            "medium" => Ok(Self::Medium),
            "detailed" => Ok(Self::Detailed),
            other => Err(TranslateError::Model(format!(
                "invalid length: '{other}', expected short, medium, or detailed"
            ))),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Short => "short",
            Self::Medium => "medium",
            Self::Detailed => "detailed",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RewriteStyle {
    Formal,
    Casual,
    Concise,
    Detailed,
    Simplified,
}

impl RewriteStyle {
    pub fn from_str_lenient(s: &str) -> Result<Self, TranslateError> {
        match s.trim().to_ascii_lowercase().as_str() {
            "formal" => Ok(Self::Formal),
            "casual" => Ok(Self::Casual),
            "concise" => Ok(Self::Concise),
            "detailed" => Ok(Self::Detailed),
            "simplified" => Ok(Self::Simplified),
            other => Err(TranslateError::Model(format!(
                "invalid style: '{other}', expected formal, casual, concise, detailed, or simplified"
            ))),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Formal => "formal",
            Self::Casual => "casual",
            Self::Concise => "concise",
            Self::Detailed => "detailed",
            Self::Simplified => "simplified",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TranslateAiResponse {
    pub text: String,
}

pub fn build_summarize_prompt(length: &str) -> Result<String, TranslateError> {
    let len = SummarizeLength::from_str_lenient(length)?;
    Ok(format!(
        "You are a professional text summarizer. Provide a {} summary of the following text. Output ONLY the summarized text without explanations, greetings, quotes, or notes.",
        len.as_str()
    ))
}

pub fn build_rewrite_prompt(style: &str) -> Result<String, TranslateError> {
    let st = RewriteStyle::from_str_lenient(style)?;
    Ok(format!(
        "You are a professional text editor. Rewrite the following text in a {} style. Output ONLY the rewritten text without explanations, greetings, quotes, or notes.",
        st.as_str()
    ))
}

pub(crate) fn map_ai_outcome(outcome: crate::ai::ChatOutcome) -> Result<String, TranslateError> {
    if let Some(err) = outcome.error {
        if err.starts_with("auth:") || err.contains("401") || err.contains("403") {
            return Err(TranslateError::Auth);
        }
        if err.starts_with("timeout:") || err.contains("timed out") {
            return Err(TranslateError::Timeout);
        }
        if err.starts_with("offline:") {
            let details = err.strip_prefix("offline:").unwrap_or(&err).trim().to_string();
            return Err(TranslateError::Offline(details));
        }
        let details = err.strip_prefix("model:").unwrap_or(&err).trim().to_string();
        return Err(TranslateError::Model(details));
    }

    let result = outcome.content.trim().to_string();
    if result.is_empty() {
        return Err(TranslateError::Model("model returned empty response".into()));
    }

    Ok(result)
}

async fn execute_ai_text(
    text: &str,
    prompt: &str,
    endpoint: &Endpoint,
) -> Result<String, TranslateError> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err(TranslateError::Empty);
    }

    let outcome = crate::ai::complete_plain(
        &endpoint.base_url,
        &endpoint.api_key,
        &endpoint.model,
        prompt,
        trimmed,
    )
    .await;

    map_ai_outcome(outcome)
}

/// Summarizes text according to the requested length (`short`, `medium`, or `detailed`).
/// Rejects empty text and invalid length before any network request.
pub async fn summarize(
    text: &str,
    length: &str,
    endpoint: &Endpoint,
) -> Result<String, TranslateError> {
    let prompt = build_summarize_prompt(length)?;
    execute_ai_text(text, &prompt, endpoint).await
}

/// Rewrites text in the requested style (`formal`, `casual`, `concise`, `detailed`, or `simplified`).
/// Rejects empty text and invalid style before any network request.
pub async fn rewrite(
    text: &str,
    style: &str,
    endpoint: &Endpoint,
) -> Result<String, TranslateError> {
    let prompt = build_rewrite_prompt(style)?;
    execute_ai_text(text, &prompt, endpoint).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_summarize_empty_text_rejected_before_network() {
        let endpoint = Endpoint {
            base_url: "http://invalid-url-that-would-fail".into(),
            model: "test-model".into(),
            api_key: "dummy".into(),
        };

        let err = summarize("   ", "short", &endpoint).await.unwrap_err();
        assert_eq!(err, TranslateError::Empty);
    }

    #[tokio::test]
    async fn test_rewrite_empty_text_rejected_before_network() {
        let endpoint = Endpoint {
            base_url: "http://invalid-url-that-would-fail".into(),
            model: "test-model".into(),
            api_key: "dummy".into(),
        };

        let err = rewrite("", "formal", &endpoint).await.unwrap_err();
        assert_eq!(err, TranslateError::Empty);
    }

    #[tokio::test]
    async fn test_summarize_invalid_length_rejected_before_network() {
        let endpoint = Endpoint {
            base_url: "http://invalid-url-that-would-fail".into(),
            model: "test-model".into(),
            api_key: "dummy".into(),
        };

        let err = summarize("Sample text", "ultra-long", &endpoint).await.unwrap_err();
        match err {
            TranslateError::Model(msg) => {
                assert!(msg.contains("invalid length"), "Expected invalid length error, got {msg}");
            }
            other => panic!("Expected TranslateError::Model, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn test_rewrite_invalid_style_rejected_before_network() {
        let endpoint = Endpoint {
            base_url: "http://invalid-url-that-would-fail".into(),
            model: "test-model".into(),
            api_key: "dummy".into(),
        };

        let err = rewrite("Sample text", "poetic", &endpoint).await.unwrap_err();
        match err {
            TranslateError::Model(msg) => {
                assert!(msg.contains("invalid style"), "Expected invalid style error, got {msg}");
            }
            other => panic!("Expected TranslateError::Model, got {other:?}"),
        }
    }

    #[test]
    fn test_rewrite_prompts_contain_style() {
        let styles = ["formal", "casual", "concise", "detailed", "simplified"];
        for style in styles {
            let prompt = build_rewrite_prompt(style).expect("Valid style must build prompt");
            assert!(
                prompt.contains(style),
                "Prompt for style '{style}' must contain '{style}', got: {prompt}"
            );
            assert!(prompt.contains("ONLY the rewritten text"));
        }
    }

    #[test]
    fn test_summarize_prompts_contain_length() {
        let lengths = ["short", "medium", "detailed"];
        for length in lengths {
            let prompt = build_summarize_prompt(length).expect("Valid length must build prompt");
            assert!(
                prompt.contains(length),
                "Prompt for length '{length}' must contain '{length}', got: {prompt}"
            );
            assert!(prompt.contains("ONLY the summarized text"));
        }
    }
}
