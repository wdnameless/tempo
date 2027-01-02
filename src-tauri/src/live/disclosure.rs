//! Data-egress disclosure & recipient-set analysis.
//!
//! Ported from Freefall `clients/core/src/disclosure.rs` + `consent.rs`.
//! Computes the exact list of external/local services receiving voice, screen,
//! executor, or memory data from `LiveSettings`, distinguishing loopback local
//! runtimes (Ollama, LM Studio, vLLM) from remote/cloud hosts and Ollama `:cloud`
//! routed models.

use serde::{Deserialize, Serialize};

use super::types::{ExecutorMode, ExecutorProvider, LiveSettings, VoiceTransport};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EgressRecipient {
    pub vendor: String,
    pub host: Option<String>,
    pub jobs: Vec<String>,
    pub local: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EgressDisclosure {
    pub recipients: Vec<EgressRecipient>,
    pub hide_password_managers: bool,
    pub summary: String,
}

/// Returns true when a base URL targets loopback (`localhost`, `127.*`, `[::1]`).
pub fn is_loopback_url(raw: &str) -> bool {
    let s = raw.trim().to_ascii_lowercase();
    let Some(idx) = s.find("://") else {
        return false;
    };
    let rest = &s[idx + 3..];
    let host_port = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host = if host_port.starts_with('[') {
        host_port.split(']').next().unwrap_or("").trim_start_matches('[')
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    host == "localhost" || host == "::1" || host.starts_with("127.")
}

fn extract_host(raw: &str) -> Option<String> {
    let s = raw.trim();
    let idx = s.find("://")?;
    let rest = &s[idx + 3..];
    let host_port = rest.split(['/', '?', '#']).next()?;
    if host_port.is_empty() {
        None
    } else {
        Some(host_port.to_string())
    }
}

fn is_ollama_cloud_model(model: &str) -> bool {
    let m = model.trim().to_ascii_lowercase();
    m.ends_with(":cloud") || m.ends_with("-cloud") || m.contains(":cloud-")
}

fn vendor_from_base_url(base_url: &str, model: &str) -> (String, Option<String>, bool) {
    let host = extract_host(base_url);
    let low = base_url.trim().to_ascii_lowercase();
    if low.contains("openrouter.ai") {
        return ("OpenRouter".into(), host, false);
    }
    if low.contains("api.openai.com") {
        return ("OpenAI".into(), host, false);
    }
    if low.contains("api.anthropic.com") {
        return ("Anthropic".into(), host, false);
    }
    if low.contains("generativelanguage.googleapis.com") {
        return ("Google Gemini".into(), host, false);
    }
    if low.contains("api.deepseek.com") {
        return ("DeepSeek".into(), host, false);
    }
    if low.contains("api.groq.com") {
        return ("Groq".into(), host, false);
    }
    if low.contains("api.x.ai") {
        return ("xAI".into(), host, false);
    }
    if is_loopback_url(base_url) {
        if is_ollama_cloud_model(model) {
            return ("Ollama Cloud".into(), host, false);
        }
        return ("Local Server (loopback)".into(), host, true);
    }
    let label = host
        .clone()
        .unwrap_or_else(|| "Custom OpenAI-compatible server".into());
    (label, host, false)
}

fn push_recipient(
    out: &mut Vec<EgressRecipient>,
    vendor: String,
    host: Option<String>,
    job: &str,
    local: bool,
) {
    if let Some(existing) = out
        .iter_mut()
        .find(|r| r.vendor == vendor && r.host == host && r.local == local)
    {
        if !existing.jobs.iter().any(|j| j == job) {
            existing.jobs.push(job.to_string());
        }
    } else {
        out.push(EgressRecipient {
            vendor,
            host,
            jobs: vec![job.to_string()],
            local,
        });
    }
}

/// Computes the exact active data-egress recipients from `LiveSettings`.
pub fn disclosure_for(settings: &LiveSettings) -> EgressDisclosure {
    let mut recipients = Vec::new();

    match settings.voice_transport {
        VoiceTransport::GeminiLive => {
            push_recipient(
                &mut recipients,
                "Google Gemini Live".into(),
                Some("generativelanguage.googleapis.com".into()),
                "voice & screen",
                false,
            );
        }
        VoiceTransport::LocalStt => {
            push_recipient(
                &mut recipients,
                "Local Whisper STT".into(),
                None,
                "voice",
                true,
            );
        }
    }

    if settings.executor_mode == ExecutorMode::External
        || settings.voice_transport == VoiceTransport::LocalStt
    {
        match settings.executor_provider {
            ExecutorProvider::Gemini => {
                push_recipient(
                    &mut recipients,
                    "Google Gemini".into(),
                    Some("generativelanguage.googleapis.com".into()),
                    "planner & screen",
                    false,
                );
            }
            ExecutorProvider::OpenaiCompatible => {
                let (vendor, host, local) =
                    vendor_from_base_url(&settings.executor_base_url, &settings.executor_model);
                push_recipient(&mut recipients, vendor, host, "planner & screen", local);
            }
        }
    }

    if !settings.escalation_model.trim().is_empty() {
        let base = if settings.escalation_base_url.trim().is_empty() {
            &settings.executor_base_url
        } else {
            &settings.escalation_base_url
        };
        let (vendor, host, local) = match settings.escalation_provider {
            ExecutorProvider::Gemini => (
                "Google Gemini".into(),
                Some("generativelanguage.googleapis.com".into()),
                false,
            ),
            ExecutorProvider::OpenaiCompatible => {
                vendor_from_base_url(base, &settings.escalation_model)
            }
        };
        push_recipient(&mut recipients, vendor, host, "escalation", local);
    }

    if settings.hindsight_enabled && settings.memory_provider == "hindsight" {
        let url = &settings.hindsight_base_url;
        let local = is_loopback_url(url);
        let vendor = if local {
            "Hindsight (local)".into()
        } else {
            "Hindsight (remote)".into()
        };
        push_recipient(&mut recipients, vendor, extract_host(url), "memory", local);
    }

    let remote_parts: Vec<String> = recipients
        .iter()
        .filter(|r| !r.local)
        .map(|r| format!("{} ({})", r.vendor, r.jobs.join(", ")))
        .collect();
    let summary = if remote_parts.is_empty() {
        "All active voice, screen, and memory pipelines run locally.".into()
    } else {
        format!(
            "External services receiving data: {}.",
            remote_parts.join("; ")
        )
    };

    EgressDisclosure {
        recipients,
        hide_password_managers: settings.hide_password_managers,
        summary,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_loopback_ollama_from_ollama_cloud_and_openrouter() {
        assert!(is_loopback_url("http://127.0.0.1:11434/v1"));
        assert!(is_loopback_url("http://localhost:8080/v1"));
        assert!(!is_loopback_url("https://openrouter.ai/api/v1"));

        let mut s = LiveSettings {
            voice_transport: VoiceTransport::LocalStt,
            executor_mode: ExecutorMode::External,
            executor_provider: ExecutorProvider::OpenaiCompatible,
            executor_base_url: "http://127.0.0.1:11434/v1".into(),
            executor_model: "qwen3-vl:8b".into(),
            ..Default::default()
        };
        let d = disclosure_for(&s);
        assert!(d.recipients.iter().all(|r| r.local));

        s.executor_model = "deepseek-v3:cloud".into();
        let d_cloud = disclosure_for(&s);
        assert!(d_cloud.recipients.iter().any(|r| !r.local && r.vendor == "Ollama Cloud"));
    }
}
