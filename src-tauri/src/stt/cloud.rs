//! OpenAI-compatible /audio/transcriptions client.
//! Uses copilot's stored base URL, API key, and model.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct OpenAiTranscriptionResponse {
    pub text: String,
    pub language: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CloudTranscriptionParams {
    pub base_url: Option<String>,
    pub api_key: Option<String>,
    pub model: Option<String>,
    pub language: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CloudTranscriptionResult {
    pub text: String,
    pub language: String,
}

pub async fn transcribe_audio_cloud(
    pcm: &[f32],
    sample_rate: u32,
    params: CloudTranscriptionParams,
) -> Result<(String, String), String> {
    transcribe_cloud_with_lang(
        pcm,
        sample_rate,
        params.base_url,
        params.api_key,
        params.model,
        params.language,
    )
    .await
}

pub async fn transcribe_cloud(
    pcm: &[f32],
    sample_rate: u32,
    base_url: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
) -> Result<(String, String), String> {
    transcribe_cloud_with_lang(pcm, sample_rate, base_url, api_key, model, None).await
}

pub async fn transcribe_cloud_with_lang(
    pcm: &[f32],
    _sample_rate: u32,
    base_url: Option<String>,
    api_key: Option<String>,
    model: Option<String>,
    language: Option<String>,
) -> Result<(String, String), String> {
    let base_url = base_url
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "https://api.openai.com/v1".to_string());
    let api_key = api_key
        .filter(|k| !k.trim().is_empty())
        .or_else(crate::credentials::get_stt_cloud)
        .or_else(crate::credentials::get)
        .unwrap_or_default();
    let model = model
        .filter(|m| !m.trim().is_empty())
        .unwrap_or_else(|| "whisper-1".to_string());
    if api_key.trim().is_empty() {
        return Err("cloud_refused: missing API key".to_string());
    }

    let wav_bytes = pcm_to_wav_bytes(pcm, 16000)?;

    let base = base_url.trim().trim_end_matches('/');
    let endpoint = if base.ends_with("/audio/transcriptions") {
        base.to_string()
    } else if base.ends_with("/v1") {
        format!("{base}/audio/transcriptions")
    } else {
        format!("{base}/v1/audio/transcriptions")
    };

    let model_name = model.trim();

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(90))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("network_error: failed to create http client: {e}"))?;

    let part = reqwest::multipart::Part::bytes(wav_bytes)
        .file_name("audio.wav")
        .mime_str("audio/wav")
        .map_err(|e| format!("network_error: mime error: {e}"))?;

    let mut form = reqwest::multipart::Form::new()
        .part("file", part)
        .text("model", model_name.to_string())
        .text("response_format", "json");

    if let Some(lang) = language
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty() && !l.eq_ignore_ascii_case("auto"))
    {
        // OpenAI/Groq expect ISO-639-1 2-letter code (e.g. "ru" not "ru-RU")
        let short = lang.split(['-', '_']).next().unwrap_or(&lang).to_lowercase();
        form = form.text("language", short);
    }

    let response = client
        .post(&endpoint)
        .bearer_auth(api_key.trim())
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("network_error: cloud request failed: {e}"))?;

    let status = response.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("cloud_refused: invalid or unauthorized API key".to_string());
    }

    if !status.is_success() {
        let err_body = response.text().await.unwrap_or_default();
        return Err(format!(
            "cloud_refused: cloud API error (status {}): {err_body}",
            status.as_u16()
        ));
    }

    let parsed: OpenAiTranscriptionResponse = response
        .json()
        .await
        .map_err(|e| format!("network_error: failed to parse transcription response: {e}"))?;

    let text = parsed.text.trim().to_string();
    let lang = parsed.language.unwrap_or_else(|| "auto".to_string());

    Ok((text, lang))
}

/// Tests connectivity and auth against a configured Cloud (BYOK) STT endpoint.
pub async fn test_cloud_connection(base_url: &str, api_key: Option<&str>) -> Result<String, String> {
    let base = base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return Err("cloud_refused: Base URL is empty".into());
    }
    let key = api_key
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .map(str::to_string)
        .or_else(crate::credentials::get_stt_cloud)
        .or_else(crate::credentials::get)
        .unwrap_or_default();
    let is_local = reqwest::Url::parse(base)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
        .is_some_and(|h| matches!(h.as_str(), "localhost" | "127.0.0.1" | "::1"));
    if key.is_empty() && !is_local {
        return Err("cloud_refused: missing API key".into());
    }

    let models_url = if let Some(prefix) = base.strip_suffix("/audio/transcriptions") {
        format!("{prefix}/models")
    } else if base.ends_with("/v1") {
        format!("{base}/models")
    } else {
        format!("{base}/v1/models")
    };

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("network_error: {e}"))?;

    let mut req = client.get(&models_url);
    if !key.is_empty() {
        req = req.bearer_auth(&key);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("network_error: {e}"))?;

    let status = resp.status();
    if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN {
        return Err("cloud_refused: invalid API key (401/403)".into());
    }
    if status.is_success() {
        Ok(format!("OK ({})", status.as_u16()))
    } else if status == reqwest::StatusCode::NOT_FOUND
        || status == reqwest::StatusCode::METHOD_NOT_ALLOWED
    {
        // Some custom transcription proxies only expose /audio/transcriptions (no /models)
        Ok(format!("Endpoint reachable ({})", status.as_u16()))
    } else {
        Err(format!("cloud_refused: HTTP {}", status.as_u16()))
    }
}

/// Helper to serialize 16 kHz mono f32 PCM to standard RIFF/WAV 16-bit PCM bytes.
pub fn pcm_to_wav_bytes(pcm: &[f32], sample_rate: u32) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(44 + pcm.len() * 2);
    let channels: u16 = 1;
    let bits_per_sample: u16 = 16;
    let block_align: u16 = channels * (bits_per_sample / 8);
    let byte_rate: u32 = sample_rate * block_align as u32;
    let data_len: u32 = (pcm.len() * 2) as u32;
    let total_len: u32 = 36 + data_len;

    // RIFF Header
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&total_len.to_le_bytes());
    out.extend_from_slice(b"WAVE");

    // "fmt " Subchunk
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes()); // Subchunk1Size = 16 for PCM
    out.extend_from_slice(&1u16.to_le_bytes());  // AudioFormat = 1 (PCM)
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&bits_per_sample.to_le_bytes());

    // "data" Subchunk
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());

    // PCM i16 samples
    for &sample in pcm {
        let clamped = sample.clamp(-1.0, 1.0);
        let val = (clamped * 32767.0).round() as i16;
        out.extend_from_slice(&val.to_le_bytes());
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_header_format_is_valid() {
        let samples = vec![0.0f32; 1600]; // 0.1s
        let wav = pcm_to_wav_bytes(&samples, 16000).unwrap();

        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[12..16], b"fmt ");
        assert_eq!(&wav[36..40], b"data");

        let data_size = u32::from_le_bytes(wav[40..44].try_into().unwrap());
        assert_eq!(data_size, 3200);
        assert_eq!(wav.len(), 44 + 3200);
    }
}
