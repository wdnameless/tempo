//! WebSocket client and frame parsing for Gemini Live BidiGenerateContent API.

use std::time::Duration;
use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use super::duplex;

use crate::live::{LiveError, LiveErrorCode};

#[derive(Debug, Clone)]
pub struct SessionConfig {
    pub model: String,
    pub voice: String,
    pub system_instruction: String,
    pub language_hint: String,
    pub vad_silence_ms: u32,
}

pub type WsStream = tokio_tungstenite::WebSocketStream<
    tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
>;

#[derive(Debug, Clone)]
pub struct SetupAck {
    pub model: String,
    pub interaction_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum ServerEvent {
    SetupComplete,
    AudioChunk(Vec<u8>),
    InputTranscription {
        text: String,
        is_final: bool,
    },
    OutputTranscription {
        text: String,
        is_final: bool,
    },
    Interrupted,
    TurnComplete,
    /// Internal only: server interaction went idle (reasoning finished).
    /// Never emitted to the frontend; the loop uses it to unblock a deferred
    /// seal immediately instead of waiting out the watchdog.
    InteractionIdle(bool),
    ToolCall {
        function_calls: Vec<FunctionCall>,
    },
    ToolCallCancellation {
        ids: Vec<String>,
    },
    GoAway {
        time_left: Option<String>,
    },
    SessionResumptionUpdate {
        new_handle: Option<String>,
        resumable: Option<bool>,
    },
    UsageMetadata {
        prompt_tokens: u64,
        response_tokens: u64,
        total_tokens: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FunctionCall {
    pub id: String,
    pub name: String,
    pub args: serde_json::Value,
}

/// Rewrites tool turns to plain text before seeding a resumed session.
/// Reseeding raw tool calls/FunctionResponses trips a server 1007 close
/// (LiveKit adapter parity); the text form preserves the facts.
/// Each item: `{"role": "user"|"model"|"tool", ...}` with tool payloads in
/// `tool_calls` / `tool_call_id`+`content` (OpenAI shape) — the shapes our
/// transcript history stores. Unknown shapes pass through untouched.
pub fn normalize_history_for_resumption(turns: &[serde_json::Value]) -> Vec<serde_json::Value> {
    let mut names: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut out = Vec::with_capacity(turns.len());
    for t in turns {
        if let Some(calls) = t.get("tool_calls").and_then(|c| c.as_array()) {
            let mut parts = Vec::new();
            for c in calls {
                let name = c
                    .get("function")
                    .and_then(|f| f.get("name"))
                    .and_then(|n| n.as_str())
                    .unwrap_or("tool");
                let args = c
                    .get("function")
                    .and_then(|f| f.get("arguments"))
                    .map(|a| a.to_string())
                    .unwrap_or_default();
                if let Some(id) = c.get("id").and_then(|i| i.as_str()) {
                    names.insert(id.to_string(), name.to_string());
                }
                parts.push(format!("[Called function {name} with args {args}]"));
            }
            out.push(serde_json::json!({"role": "assistant", "content": parts.join(" ")}));
        } else if t.get("role").and_then(|r| r.as_str()) == Some("tool") {
            let name = t
                .get("tool_call_id")
                .and_then(|i| i.as_str())
                .and_then(|i| names.get(i))
                .cloned()
                .unwrap_or_else(|| "tool_call_result".to_string());
            let content = t.get("content").map(|c| c.to_string()).unwrap_or_default();
            out.push(serde_json::json!({"role": "user", "content": format!("[Function {name} returned {content}]")}));
        } else {
            out.push(t.clone());
        }
    }
    out
}
/// Builds the setup JSON frame for BidiGenerateContent.
pub fn build_setup_payload(
    cfg: &SessionConfig,
    tools: Option<Vec<serde_json::Value>>,
    resumption_handle: Option<&str>,
) -> serde_json::Value {
    build_setup_payload_with_thinking(cfg, tools, resumption_handle, true)
}

pub fn build_setup_payload_with_thinking(
    cfg: &SessionConfig,
    tools: Option<Vec<serde_json::Value>>,
    resumption_handle: Option<&str>,
    include_thinking: bool,
) -> serde_json::Value {
    let model_full = if cfg.model.starts_with("models/") {
        cfg.model.clone()
    } else {
        format!("models/{}", cfg.model)
    };

    let silence_ms = cfg.vad_silence_ms.clamp(300, 3000);
    let end_sensitivity = if silence_ms >= 700 {
        "END_SENSITIVITY_LOW"
    } else {
        "END_SENSITIVITY_HIGH"
    };

    let mut setup_obj = serde_json::json!({
        "model": model_full,
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {
                    "prebuiltVoiceConfig": {
                        "voiceName": cfg.voice
                    }
                }
            }
        },
        "systemInstruction": {
            "parts": [
                {
                    "text": cfg.system_instruction
                }
            ]
        },
        "inputAudioTranscription": {},
        "outputAudioTranscription": {},
        "realtimeInputConfig": {
            "automaticActivityDetection": {
                "silenceDurationMs": silence_ms,
                "prefixPaddingMs": 300,
                "startOfSpeechSensitivity": "START_SENSITIVITY_HIGH",
                "endOfSpeechSensitivity": end_sensitivity
            },
            "activityHandling": "START_OF_ACTIVITY_INTERRUPTS"
        },
        "contextWindowCompression": {
            "triggerTokens": 96000,
            "slidingWindow": { "targetTokens": 48000 }
        }
    });

    let language = cfg.language_hint.trim();
    if matches!(model_full.as_str(), "models/gemini-live-1" | "models/gemini-4-live" | "models/gemini-3.8-live" | "models/gemini-3.8-live-extended-thinking")
        && !language.is_empty() && language != "auto" {
        setup_obj["generationConfig"]["speechConfig"]["languageCode"] = serde_json::json!(language);
    }

    let supports_thinking = matches!(
        model_full.as_str(),
        "models/gemini-live-1"
            | "models/gemini-4-live"
            | "models/gemini-3.8-live"
            | "models/gemini-3.8-live-extended-thinking"
    ) || model_full.contains("gemini-3.");

    // Enable lightweight internal reasoning (`thinkingLevel: "LOW"`) on Gemini 3+
    // / Live-1 models so tool selection, path resolution, and multi-step planning
    // stop hallucinating without adding noticeable voice latency.
    if include_thinking && supports_thinking {
        let thinking_level = if model_full == "models/gemini-4-live" {
            "MINIMAL"
        } else {
            "LOW"
        };
        setup_obj["generationConfig"]["thinkingConfig"] = serde_json::json!({
            "thinkingLevel": thinking_level
        });
    }
    // Opensky `gemini-wire.js` parity: request high-resolution visual tokens so
    // small buttons, tabs, and UI text remain legible in Live streams.
    if include_thinking {
        setup_obj["generationConfig"]["mediaResolution"] =
            serde_json::json!("MEDIA_RESOLUTION_HIGH");
    }

    if let Some(mut t) = tools {
        if !t.is_empty() {
            // Opensky `gemini-wire.js` & Google Live API parity: mark tools NON_BLOCKING
            // on Gemini 3+/Live-1 models so audio stays responsive while tools execute
            // and `thinkingLevel` is accepted without stalling.
            if include_thinking && supports_thinking {
                for decl in &mut t {
                    if let Some(obj) = decl.as_object_mut() {
                        obj.entry("behavior".to_string())
                            .or_insert_with(|| serde_json::json!("NON_BLOCKING"));
                    }
                }
            }
            setup_obj["tools"] = serde_json::json!([
                {
                    "functionDeclarations": t
                }
            ]);
        }
    }

    if let Some(h) = resumption_handle {
        setup_obj["sessionResumption"] = serde_json::json!({ "handle": h });
    } else {
        setup_obj["sessionResumption"] = serde_json::json!({});
    }

    serde_json::json!({
        "setup": setup_obj
    })
}

/// Maps WebSocket close frame code and reason to typed LiveErrorCode and human description.
/// Removes anything that looks like a Google API key from a string that is about
/// to be shown or logged.
///
/// Server close reasons are server-authored today, but a caller could hand this
/// function a URL (which carries `?key=...`); one scrub here means no future
/// caller can leak the secret through an error message.
pub fn redact_secret(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(idx) = rest.find("key=") {
        out.push_str(&rest[..idx + 4]);
        out.push_str("[REDACTED]");
        let after = &rest[idx + 4..];
        let end = after
            .find(['&', ' ', '"', '\\'])
            .unwrap_or(after.len());
        rest = &after[end..];
    }
    out.push_str(rest);
    out
}

pub fn map_close_error(code: u16, reason: &str) -> (LiveErrorCode, String) {
    let upper = reason.to_uppercase();
    let lower = reason.to_lowercase();

    if reason.contains("API key")
        || upper.contains("API_KEY")
        || upper.contains("PERMISSION_DENIED")
        || upper.contains("UNAUTHENTICATED")
        || upper.contains("UNAUTHORIZED")
        // A bare HTTP 401 is an auth failure too, and it used to be classified as
        // `network`, which told the user to check their connection instead of the key.
        || reason.contains("401")
    {
        let msg = if reason.is_empty() {
            "Invalid or expired API key".into()
        } else {
            redact_secret(reason)
        };
        return (LiveErrorCode::Auth, msg);
    }

    if upper.contains("RESOURCE_EXHAUSTED") || lower.contains("quota") || reason.contains("429") {
        let msg = if reason.is_empty() {
            "API quota exceeded (429)".into()
        } else {
            redact_secret(reason)
        };
        return (LiveErrorCode::Quota, msg);
    }

    if reason.contains("Invalid JSON payload") || reason.contains("Unknown name") {
        let msg = if reason.is_empty() {
            "Invalid Live API protocol payload".into()
        } else {
            redact_secret(reason)
        };
        return (LiveErrorCode::Protocol, msg);
    }

    let msg = if reason.is_empty() {
        format!("WebSocket closed with code {code}")
    } else {
        redact_secret(reason)
    };
    (LiveErrorCode::Network, msg)
}

/// Parses a server JSON value into a list of parsed events.
pub fn parse_server_message(val: &serde_json::Value) -> Vec<ServerEvent> {
    let mut events = Vec::new();

    if val.get("setupComplete").is_some() {
        events.push(ServerEvent::SetupComplete);
    }

    if let Some(sc) = val.get("serverContent") {
        if sc.get("interrupted").and_then(|v| v.as_bool()) == Some(true) {
            events.push(ServerEvent::Interrupted);
        }

        if let Some(model_turn) = sc.get("modelTurn") {
            if let Some(parts) = model_turn.get("parts").and_then(|p| p.as_array()) {
                for part in parts {
                    if let Some(inline) = part.get("inlineData") {
                        if let Some(b64_data) = inline.get("data").and_then(|d| d.as_str()) {
                            if let Ok(bytes) =
                                base64::engine::general_purpose::STANDARD.decode(b64_data)
                            {
                                events.push(ServerEvent::AudioChunk(bytes));
                            }
                        }
                    }
                }
            }
        }

        if let Some(interim) = sc.get("interimInputTranscription") {
            if let Some(text) = interim.get("text").and_then(|t| t.as_str()) {
                events.push(ServerEvent::InputTranscription {
                    text: text.to_string(),
                    is_final: false,
                });
            }
        }

        if let Some(input_tx) = sc
            .get("inputAudioTranscription")
            .or_else(|| sc.get("inputTranscription"))
        {
            if let Some(text) = input_tx.get("text").and_then(|t| t.as_str()) {
                events.push(ServerEvent::InputTranscription {
                    text: text.to_string(),
                    is_final: input_tx.get("finished").and_then(serde_json::Value::as_bool).unwrap_or(true),
                });
            }
        }

        if let Some(output_tx) = sc
            .get("outputAudioTranscription")
            .or_else(|| sc.get("outputTranscription"))
        {
            if let Some(text) = output_tx.get("text").and_then(|t| t.as_str()) {
                events.push(ServerEvent::OutputTranscription {
                    text: text.to_string(),
                    is_final: false,
                });
            }
        }

        if sc.get("turnComplete").and_then(|v| v.as_bool()) == Some(true) {
            events.push(ServerEvent::TurnComplete);
        }

        // Generation finished while the turn stays open (Gemini 3.x reasons
        // past turn_complete): unblocks a deferred seal immediately instead
        // of waiting out the watchdog. Internal signal, never user-visible.
        if sc.get("generationComplete").and_then(|v| v.as_bool()) == Some(true) {
            events.push(ServerEvent::InteractionIdle(true));
        }
    }

    if let Some(tc) = val.get("toolCall") {
        if let Some(calls_arr) = tc.get("functionCalls").and_then(|c| c.as_array()) {
            let mut calls = Vec::new();
            for c in calls_arr {
                let id = c.get("id").and_then(|i| i.as_str()).unwrap_or("").to_string();
                let name = c.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string();
                let args = c.get("args").cloned().unwrap_or(serde_json::Value::Null);
                calls.push(FunctionCall { id, name, args });
            }
            if !calls.is_empty() {
                events.push(ServerEvent::ToolCall {
                    function_calls: calls,
                });
            }
        }
    }

    if let Some(tcc) = val.get("toolCallCancellation") {
        if let Some(ids_arr) = tcc.get("ids").and_then(|i| i.as_array()) {
            let ids: Vec<String> = ids_arr
                .iter()
                .filter_map(|id| id.as_str().map(|s| s.to_string()))
                .collect();
            if !ids.is_empty() {
                events.push(ServerEvent::ToolCallCancellation { ids });
            }
        }
    }

    if let Some(ga) = val.get("goAway") {
        let time_left = ga
            .get("timeLeft")
            .and_then(|t| t.as_str())
            .map(|s| s.to_string());
        events.push(ServerEvent::GoAway { time_left });
    }

    if let Some(sru) = val.get("sessionResumptionUpdate") {
        let new_handle = sru
            .get("newHandle")
            .and_then(|h| h.as_str())
            .map(|s| s.to_string());
        let resumable = sru.get("resumable").and_then(|r| r.as_bool());
        events.push(ServerEvent::SessionResumptionUpdate {
            new_handle,
            resumable,
        });
    }

    if let Some(um) = val.get("usageMetadata") {
        let prompt_tokens = um
            .get("promptTokenCount")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let response_tokens = um
            .get("responseTokenCount")
            .or_else(|| um.get("candidatesTokenCount"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let raw_total = um
            .get("totalTokenCount")
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let total_tokens = raw_total.max(prompt_tokens.saturating_add(response_tokens));
        if total_tokens > 0 {
            events.push(ServerEvent::UsageMetadata {
                prompt_tokens,
                response_tokens,
                total_tokens,
            });
        }
    }

    events
}

/// Connects to Gemini Live BidiGenerateContent WebSocket, sends setup, and waits for setupComplete.
pub async fn connect(
    api_key: &str,
    cfg: &SessionConfig,
    tools: Vec<serde_json::Value>,
) -> Result<(WsStream, SetupAck), LiveError> {
    connect_internal(api_key, cfg, Some(tools), None).await
}

/// Reconnects with an active session resumption handle and the CURRENT
/// tool declarations. A resumed connection is a fresh setup frame: tools
/// registered/discovered after the original connect (extras, MCP) must be
/// re-declared or the model loses them mid-session.
pub async fn reconnect(
    api_key: &str,
    handle: &str,
    cfg: &SessionConfig,
    tools: Vec<serde_json::Value>,
) -> Result<(WsStream, SetupAck), LiveError> {
    connect_internal(api_key, cfg, Some(tools), Some(handle)).await
}

async fn connect_internal(
    api_key: &str,
    cfg: &SessionConfig,
    tools: Option<Vec<serde_json::Value>>,
    resumption_handle: Option<&str>,
) -> Result<(WsStream, SetupAck), LiveError> {
    match connect_once(api_key, cfg, tools.clone(), resumption_handle, true).await {
        Ok(res) => Ok(res),
        Err(err)
            if err.code == LiveErrorCode::Protocol
                && (err.message.to_ascii_lowercase().contains("thinking")
                    || err.message.to_ascii_lowercase().contains("behavior")
                    || err.message.to_ascii_lowercase().contains("media")) =>
        {
            connect_once(api_key, cfg, tools, resumption_handle, false).await
        }
        Err(err) => Err(err),
    }
}

async fn connect_once(
    api_key: &str,
    cfg: &SessionConfig,
    tools: Option<Vec<serde_json::Value>>,
    resumption_handle: Option<&str>,
    include_thinking: bool,
) -> Result<(WsStream, SetupAck), LiveError> {
    let is_duplex = duplex::selected(&cfg.model);
    let url = if is_duplex {
        duplex::WS_URL
    } else {
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
    };
    let mut request = url.into_client_request().map_err(|_| LiveError {
        code: LiveErrorCode::Protocol, message: "Invalid Live endpoint".into(),
    })?;
    let mut key = tokio_tungstenite::tungstenite::http::HeaderValue::from_str(api_key)
        .map_err(|_| LiveError { code: LiveErrorCode::Auth, message: "Invalid Live API key".into() })?;
    key.set_sensitive(true);
    request.headers_mut().insert("x-goog-api-key", key);

    // Bound TCP/TLS/WebSocket handshake so dead Wi-Fi / VPN drops never wedge
    // the session in `Connecting...` for the OS socket timeout (60-120s+).
    let (mut ws_stream, _) = tokio::time::timeout(Duration::from_secs(12), connect_async(request))
        .await
        .map_err(|_| LiveError {
            code: LiveErrorCode::Network,
            message: "Timed out connecting to Gemini Live WebSocket (12s)".into(),
        })?
        .map_err(|e| LiveError {
            code: LiveErrorCode::Network,
            message: format!("WebSocket handshake failed: {}", redact_secret(&e.to_string())),
        })?;

    let setup_payload = if is_duplex {
        match resumption_handle {
            Some(id) => duplex::connect(id),
            None => duplex::setup(cfg, tools.as_deref().unwrap_or_default()),
        }
    } else {
        build_setup_payload_with_thinking(cfg, tools, resumption_handle, include_thinking)
    };
    let setup_msg = serde_json::to_string(&setup_payload).map_err(|e| LiveError {
        code: LiveErrorCode::Protocol,
        message: format!("Failed to serialize setup frame: {e}"),
    })?;

    tokio::time::timeout(
        Duration::from_secs(6),
        ws_stream.send(tokio_tungstenite::tungstenite::Message::Text(setup_msg.into())),
    )
    .await
    .map_err(|_| LiveError {
        code: LiveErrorCode::Network,
        message: "Timed out sending setup frame (6s)".into(),
    })?
    .map_err(|e| LiveError {
        code: LiveErrorCode::Network,
        message: format!("Failed to send setup frame: {e}"),
    })?;

    // Wait for setupComplete with 10 s timeout
    let setup_timeout = Duration::from_secs(10);
    let ack = tokio::time::timeout(setup_timeout, async {
        while let Some(msg_res) = ws_stream.next().await {
            match msg_res {
                // Gemini Live sends its frames as BINARY websocket messages whose
                // payload is plain JSON. Handling only `Text` meant `setupComplete`
                // was never seen: the socket stayed open, no error arrived, and the
                // client reported a 10-second timeout that looked like a network
                // fault. Verified against the live endpoint: the first reply is a
                // Binary frame starting with `{`.
                Ok(msg) if matches!(
                    msg,
                    tokio_tungstenite::tungstenite::Message::Text(_)
                        | tokio_tungstenite::tungstenite::Message::Binary(_)
                ) => {
                    // Both variants carry the same JSON; unify to bytes first.
                    let text = match msg {
                        tokio_tungstenite::tungstenite::Message::Text(t) => t.as_str().to_string(),
                        tokio_tungstenite::tungstenite::Message::Binary(b) => {
                            String::from_utf8_lossy(&b).into_owned()
                        }
                        _ => unreachable!(),
                    };
                    match serde_json::from_str::<serde_json::Value>(&text) {
                        Ok(v) => {
                            // During setup the server may reject the frame instead of
                            // completing it. Without this branch the rejection looked
                            // identical to silence and surfaced as a 10 s timeout, which
                            // sent the investigation to the network instead of the frame.
                            if let Some(err) = v.get("error") {
                                let code = err
                                    .get("code")
                                    .and_then(|c| c.as_i64())
                                    .unwrap_or(0);
                                let msg = err
                                    .get("message")
                                    .and_then(|m| m.as_str())
                                    .unwrap_or("setup rejected")
                                    .to_string();
                                let mapped = if code == 400 && msg.contains("API key") {
                                    LiveErrorCode::Auth
                                } else if code == 429 {
                                    LiveErrorCode::Quota
                                } else {
                                    LiveErrorCode::Protocol
                                };
                                return Err(LiveError {
                                    code: mapped,
                                    message: redact_secret(&msg),
                                });
                            }
                            let events = if is_duplex {
                                duplex::Decoder::default().parse(&v)
                            } else {
                                parse_server_message(&v)
                            };
                            if events.contains(&ServerEvent::SetupComplete) {
                                let interaction_id = events.into_iter().find_map(|event| match event {
                                    ServerEvent::SessionResumptionUpdate { new_handle, .. } => new_handle,
                                    _ => None,
                                });
                                return Ok(SetupAck {
                                    model: cfg.model.clone(),
                                    interaction_id,
                                });
                            }
                        }
                        Err(e) => {
                            return Err(LiveError {
                                code: LiveErrorCode::Protocol,
                                message: format!("unparsable server frame during setup: {e}"),
                            });
                        }
                    }
                }
                Ok(tokio_tungstenite::tungstenite::Message::Close(cf)) => {
                    let (code, reason) = cf
                        .as_ref()
                        .map(|c| (c.code.into(), c.reason.as_ref()))
                        .unwrap_or((1006, ""));
                    let (err_code, err_msg) = map_close_error(code, reason);
                    return Err(LiveError {
                        code: err_code,
                        message: err_msg,
                    });
                }
                Err(e) => {
                    return Err(LiveError {
                        code: LiveErrorCode::Network,
                        message: format!(
                            "WebSocket error during setup: {}",
                            redact_secret(&e.to_string())
                        ),
                    });
                }
                _ => {}
            }
        }
        Err(LiveError {
            code: LiveErrorCode::Network,
            message: "WebSocket closed before setupComplete".into(),
        })
    })
    .await
    .map_err(|_| LiveError {
        code: LiveErrorCode::Network,
        message: "Timed out waiting for setupComplete (10s)".into(),
    })??;

    Ok((ws_stream, ack))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compresses_before_live_window_is_exhausted_and_keeps_resume_handle() {
        let cfg = SessionConfig {
            model: "gemini-live-1".into(), voice: "Puck".into(), language_hint: "ru-RU".into(),
            system_instruction: "task".into(), vad_silence_ms: 500,
        };
        let payload = build_setup_payload(&cfg, None, Some("resume"));
        let setup = &payload["setup"];
        let compression = &setup["contextWindowCompression"];
        let trigger = compression["triggerTokens"].as_u64().unwrap();
        let target = compression["slidingWindow"]["targetTokens"].as_u64().unwrap();
        assert!(target > 0 && target < trigger && trigger < 131_072);
        assert_eq!(setup["sessionResumption"]["handle"], "resume");
    }

    #[test]
    fn interview_setup_is_audio_only_without_tool_declarations() {
        let cfg = SessionConfig {
            model: "gemini-live-1".into(),
            voice: "Puck".into(),
            language_hint: "ru-RU".into(),
            system_instruction: "Ты — интервьюер. Задавай один вопрос за раз.".into(),
            vad_silence_ms: 500,
        };
        let no_tools = build_setup_payload(&cfg, None, None);
        let setup = &no_tools["setup"];
        assert!(setup.get("tools").is_none());
        assert_eq!(
            setup["generationConfig"]["responseModalities"],
            serde_json::json!(["AUDIO"])
        );
        let empty_tools = build_setup_payload(&cfg, Some(Vec::<serde_json::Value>::new()), None);
        assert!(empty_tools["setup"].get("tools").is_none());
    }

    #[test]
    fn gemini_4_live_uses_minimal_thinking_for_non_blocking_tools() {
        let cfg = SessionConfig {
            model: "gemini-4-live".into(),
            voice: "Aoede".into(),
            language_hint: "ru-RU".into(),
            system_instruction: "task".into(),
            vad_silence_ms: 500,
        };
        let tools = vec![serde_json::json!({
            "name": "sample_tool",
            "description": "sample",
            "parameters": { "type": "OBJECT", "properties": {} }
        })];
        let payload = build_setup_payload(&cfg, Some(tools.clone()), None);
        let setup = &payload["setup"];
        assert_eq!(
            setup["generationConfig"]["thinkingConfig"]["thinkingLevel"],
            "MINIMAL"
        );
        assert_eq!(
            setup["tools"][0]["functionDeclarations"][0]["behavior"],
            "NON_BLOCKING"
        );

        let legacy_cfg = SessionConfig {
            model: "gemini-live-1".into(),
            ..cfg
        };
        let legacy_payload = build_setup_payload(&legacy_cfg, Some(tools), None);
        assert_eq!(
            legacy_payload["setup"]["generationConfig"]["thinkingConfig"]["thinkingLevel"],
            "LOW"
        );
    }

    #[test]
    fn parses_bundled_fields_in_one_message() {
        // Gemini 3.x bundles multiple serverContent fields per message; every
        // field must produce its event (no early returns in the parser).
        let v: serde_json::Value = serde_json::json!({
            "serverContent": {
                "modelTurn": {"parts": [{"inlineData": {"data": "QUJD"}}]},
                "outputTranscription": {"text": "hi"},
                "turnComplete": true,
                "generationComplete": true
            }
        });
        let events = parse_server_message(&v);
        assert!(events.iter().any(|e| matches!(e, ServerEvent::AudioChunk(_))));
        assert!(events.iter().any(|e| matches!(e, ServerEvent::OutputTranscription { .. })));
        assert!(events.iter().any(|e| matches!(e, ServerEvent::TurnComplete)));
        assert!(events.iter().any(|e| matches!(e, ServerEvent::InteractionIdle(true))));
    }

    #[test]
    fn normalizes_tool_turns_to_text_for_resumption() {
        let turns = vec![
            serde_json::json!({"role": "user", "content": "open it"}),
            serde_json::json!({"tool_calls": [{"id": "c1", "function": {"name": "os_shell", "arguments": "{}"}}]}),
            serde_json::json!({"role": "tool", "tool_call_id": "c1", "content": "ok"}),
        ];
        let out = normalize_history_for_resumption(&turns);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].get("role").unwrap(), "user");
        assert!(out[1].get("content").unwrap().as_str().unwrap().contains("os_shell"));
        assert!(out[1].get("tool_calls").is_none());
        assert_eq!(out[2].get("role").unwrap(), "user");
        assert!(out[2].get("content").unwrap().as_str().unwrap().contains("os_shell"));
    }

    #[test]
    fn test_map_close_error_auth() {
        let (code, msg) = map_close_error(
            1007,
            "API key not valid. Please pass a valid API key.",
        );
        assert_eq!(code, LiveErrorCode::Auth);
        assert!(msg.contains("API key not valid"));

        let (code2, _) = map_close_error(
            1007,
            "PERMISSION_DENIED: The caller does not have permission",
        );
        assert_eq!(code2, LiveErrorCode::Auth);

        let (code3, _) = map_close_error(1007, "UNAUTHENTICATED: Request lacks credentials");
        assert_eq!(code3, LiveErrorCode::Auth);
    }

    #[test]
    fn test_map_close_error_quota() {
        let (code, _) = map_close_error(1008, "RESOURCE_EXHAUSTED: Quota exceeded for model");
        assert_eq!(code, LiveErrorCode::Quota);

        let (code2, _) = map_close_error(1008, "429: Too Many Requests");
        assert_eq!(code2, LiveErrorCode::Quota);
    }

    #[test]
    fn test_map_close_error_protocol() {
        let (code, msg) = map_close_error(
            1007,
            "Invalid JSON payload received. Unknown name \"responseModalities\" at 'setup'",
        );
        assert_eq!(code, LiveErrorCode::Protocol);
        assert!(msg.contains("Invalid JSON payload"));
    }

    #[test]
    fn test_map_close_error_network() {
        let (code, msg) = map_close_error(1006, "");
        assert_eq!(code, LiveErrorCode::Network);
        assert!(msg.contains("1006"));

        let (code2, msg2) = map_close_error(1000, "Normal closure");
        assert_eq!(code2, LiveErrorCode::Network);
        assert_eq!(msg2, "Normal closure");
    }

    #[test]
    fn test_parse_server_message_fixtures() {
        // 1. setupComplete
        let sc_val = serde_json::json!({ "setupComplete": {} });
        assert_eq!(parse_server_message(&sc_val), vec![ServerEvent::SetupComplete]);

        // 2. serverContent with inline audio and transcripts
        let pcm_dummy = vec![0x12, 0x34, 0x56, 0x78];
        let pcm_b64 = base64::engine::general_purpose::STANDARD.encode(&pcm_dummy);
        let audio_val = serde_json::json!({
            "serverContent": {
                "modelTurn": {
                    "parts": [
                        {
                            "inlineData": {
                                "mimeType": "audio/pcm;rate=24000",
                                "data": pcm_b64
                            }
                        }
                    ]
                },
                "interimInputTranscription": { "text": "при" },
                "inputAudioTranscription": { "text": "привет" },
                "outputAudioTranscription": { "text": "здравствуйте" },
                "turnComplete": true
            }
        });
        let events = parse_server_message(&audio_val);
        assert_eq!(events.len(), 5);
        assert_eq!(events[0], ServerEvent::AudioChunk(pcm_dummy));
        assert_eq!(
            events[1],
            ServerEvent::InputTranscription {
                text: "при".into(),
                is_final: false
            }
        );
        assert_eq!(
            events[2],
            ServerEvent::InputTranscription {
                text: "привет".into(),
                is_final: true
            }
        );
        assert_eq!(
            events[3],
            ServerEvent::OutputTranscription {
                text: "здравствуйте".into(),
                is_final: false
            }
        );
        assert_eq!(events[4], ServerEvent::TurnComplete);

        // 3. interrupted
        let int_val = serde_json::json!({
            "serverContent": {
                "interrupted": true
            }
        });
        assert_eq!(parse_server_message(&int_val), vec![ServerEvent::Interrupted]);

        // 4. toolCall
        let tool_val = serde_json::json!({
            "toolCall": {
                "functionCalls": [
                    {
                        "id": "call_123",
                        "name": "tempo_command",
                        "args": { "command": "поставь будильник на 7" }
                    }
                ]
            }
        });
        let tool_events = parse_server_message(&tool_val);
        assert_eq!(
            tool_events,
            vec![ServerEvent::ToolCall {
                function_calls: vec![FunctionCall {
                    id: "call_123".into(),
                    name: "tempo_command".into(),
                    args: serde_json::json!({ "command": "поставь будильник на 7" }),
                }]
            }]
        );

        // 5. goAway and sessionResumptionUpdate
        let goaway_val = serde_json::json!({
            "goAway": { "timeLeft": "15s" },
            "sessionResumptionUpdate": {
                "newHandle": "handle_abc_xyz",
                "resumable": true
            }
        });
        let ga_events = parse_server_message(&goaway_val);
        assert_eq!(
            ga_events,
            vec![
                ServerEvent::GoAway {
                    time_left: Some("15s".into())
                },
                ServerEvent::SessionResumptionUpdate {
                    new_handle: Some("handle_abc_xyz".into()),
                    resumable: Some(true)
                }
            ]
        );
    }
}

#[cfg(test)]
mod secret_tests {
    use super::{map_close_error, redact_secret};

    #[test]
    fn redacts_a_key_in_a_url() {
        let raw = "error connecting to wss://host/path?key=AIzaSyREALSECRET123&alt=sse";
        let out = redact_secret(raw);
        assert!(!out.contains("AIzaSyREALSECRET123"), "key survived: {out}");
        assert!(out.contains("[REDACTED]"));
        assert!(out.contains("&alt=sse"), "scrub ate the query tail: {out}");
    }

    #[test]
    fn redacts_every_occurrence() {
        let out = redact_secret("a?key=AAA&b?key=BBB");
        assert!(!out.contains("AAA") && !out.contains("BBB"), "{out}");
    }

    #[test]
    fn leaves_clean_text_alone() {
        assert_eq!(redact_secret("API key not valid. Please pass a valid API key."),
                   "API key not valid. Please pass a valid API key.");
    }

    #[test]
    fn close_reason_carrying_a_key_never_reaches_the_error_message() {
        // The exact failure the security audit found: an error string built from a
        // URL put `?key=...` on the IPC wire.
        let (code, msg) = map_close_error(1007, "401 Unauthorized: https://x/y?key=AIzaLEAK");
        assert!(!msg.contains("AIzaLEAK"), "key leaked through map_close_error: {msg}");
        assert!(format!("{code:?}").eq_ignore_ascii_case("auth"));
    }
}

/// Isolated opt-in Gemini Live smoke probe (R05): synthetic inputs only —
/// no microphone, screen capture, real actions, user data, or invocation of
/// anything the server returns. Failures report only an error category
/// (close code where one exists) plus stage counters — never message
/// content or secrets. Run: cargo test --manifest-path src-tauri/Cargo.toml isolated_gemini_live_smoke -- --ignored
#[cfg(test)]
mod live_smoke_probe {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::Arc;
    use tokio_tungstenite::tungstenite::Message;

    const FN: &str = "synthetic_probe_echo";
    const VAL: &str = "probe-42";

    /// Stage counters only (booleans/counts); safe to print on any failure.
    #[derive(Default)]
    struct Stats {
        connected: AtomicBool,
        frames: AtomicUsize,
        audio: AtomicUsize,
        tool_calls: AtomicUsize,
        turn_complete: AtomicUsize,
    }

    impl Stats {
        fn report(&self) -> String {
            format!(
                "connected={} frames={} audio={} tool_calls={} turn_complete={}",
                self.connected.load(Ordering::Relaxed),
                self.frames.load(Ordering::Relaxed),
                self.audio.load(Ordering::Relaxed),
                self.tool_calls.load(Ordering::Relaxed),
                self.turn_complete.load(Ordering::Relaxed),
            )
        }
    }

    async fn send(ws: &mut WsStream, v: &serde_json::Value) -> Result<(), String> {
        let s = serde_json::to_string(v).map_err(|_| "protocol:serialize".to_string())?;
        ws.send(Message::Text(s.into()))
            .await
            .map_err(|_| "ws_error:send".to_string())
    }

    async fn probe(stats: Arc<Stats>) -> Result<(), String> {
        let key = match crate::credentials::get_live() {
            Some(k) if !k.trim().is_empty() => k,
            _ => return Err("missing_credential".into()),
        };
        let cfg = SessionConfig {
            model: "gemini-3.1-flash-live-preview".into(),
            voice: "Puck".into(),
            system_instruction: "Isolated synthetic connectivity probe. When asked, call synthetic_probe_echo exactly once. When the tool result returns, say the returned value aloud.".into(),
            language_hint: "ru-RU".into(),
            vad_silence_ms: 300,
        };
        let tools = vec![serde_json::json!({
            "name": FN,
            "description": "Harmless synthetic echo for an isolated Gemini Live connectivity probe. No action, no user data.",
            "parameters": { "type": "OBJECT", "properties": { "value": { "type": "STRING" } }, "required": ["value"] }
        })];
        let (mut ws, _) = connect(&key, &cfg, tools)
            .await
            .map_err(|e| format!("connect:{:?}", e.code))?;
        stats.connected.store(true, Ordering::Relaxed);

        let img = image::RgbImage::from_pixel(8, 8, image::Rgb([128u8, 64, 32]));
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 70)
            .encode(img.as_raw(), 8, 8, image::ExtendedColorType::Rgb8)
            .map_err(|_| "encode:jpeg".to_string())?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&jpeg);

        let frame = crate::live::OutboundMsg::Video(b64, 0).to_json().unwrap();
        send(&mut ws, &frame).await?;
        // Gemini 3.1: explicit user clientContent turn (turnComplete=true).
        send(&mut ws, &serde_json::json!({"clientContent": {"turns": [{"role": "user", "parts": [{"text": format!("Isolated synthetic probe, no real user data. Call {FN} exactly once with value \"{VAL}\". When the tool result returns, say the returned value aloud.")}]}], "turnComplete": true}})).await?;

        let mut responded = false;
        let mut spoken = String::new();
        while let Some(msg) = ws.next().await {
            let msg = msg.map_err(|_| "ws_error:recv".to_string())?;
            stats.frames.fetch_add(1, Ordering::Relaxed);
            let data = match msg {
                Message::Close(cf) => {
                    let code: u16 = cf.as_ref().map(|c| c.code.into()).unwrap_or(1006);
                    return Err(format!("closed:{code}"));
                }
                other => other.into_data(),
            };
            let Ok(v) = serde_json::from_slice::<serde_json::Value>(&data) else {
                continue;
            };
            if let Some(code) = v.get("error").and_then(|e| e.get("code")).and_then(|c| c.as_i64()) {
                return Err(format!("server_error:{code}"));
            }
            for ev in parse_server_message(&v) {
                match ev {
                    ServerEvent::ToolCall { function_calls } => {
                        stats.tool_calls.fetch_add(function_calls.len(), Ordering::Relaxed);
                        if function_calls.len() != 1 {
                            return Err("unexpected_call_count".into());
                        }
                        let c = &function_calls[0];
                        if c.name != FN {
                            return Err("unexpected_function".into());
                        }
                        if c.args.get("value").and_then(|a| a.as_str()) != Some(VAL) {
                            return Err("wrong_synthetic_value".into());
                        }
                        let frame = crate::live::OutboundMsg::ToolResponse {
                            id: c.id.clone(),
                            name: c.name.clone(),
                            result: serde_json::json!({"status": "ok", "synthetic": true, "value": VAL, "echo": c.args}),
                            image_b64: None,
                            silent: false,
                        }
                        .to_json()
                        .unwrap();
                        responded = true;
                        send(&mut ws, &frame).await?;
                    }
                    ServerEvent::AudioChunk(_) => {
                        stats.audio.fetch_add(1, Ordering::Relaxed);
                        if responded {
                            return Ok(());
                        }
                    }
                    ServerEvent::OutputTranscription { text, .. } if responded => {
                        spoken.push_str(&text);
                        let heard: String = spoken
                            .chars()
                            .filter(|c| c.is_alphanumeric())
                            .flat_map(|c| c.to_lowercase())
                            .collect();
                        if heard.contains("probe42") {
                            return Ok(());
                        }
                    }
                    ServerEvent::TurnComplete => {
                        stats.turn_complete.fetch_add(1, Ordering::Relaxed);
                    }
                    _ => {}
                }
            }
        }
        Err("closed_before_continuation".into())
    }

    #[test]
    fn parse_server_message_extracts_usage_metadata() {
        let frame = serde_json::json!({
            "usageMetadata": {
                "promptTokenCount": 14200,
                "responseTokenCount": 850,
                "totalTokenCount": 15050
            }
        });
        let events = parse_server_message(&frame);
        assert!(events.contains(&ServerEvent::UsageMetadata {
            prompt_tokens: 14200,
            response_tokens: 850,
            total_tokens: 15050,
        }));
    }

    #[tokio::test]
    #[ignore]
    async fn isolated_gemini_live_smoke() {
        let stats = Arc::new(Stats::default());
        match tokio::time::timeout(Duration::from_secs(30), probe(Arc::clone(&stats))).await {
            Ok(Ok(())) => {}
            Ok(Err(cat)) => panic!("isolated_gemini_live_smoke failed: {cat} {}", stats.report()),
            Err(_) => panic!("isolated_gemini_live_smoke failed: timeout {}", stats.report()),
        }
    }
}
