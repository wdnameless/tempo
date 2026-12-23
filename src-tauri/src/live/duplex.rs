use std::collections::HashMap;

use base64::Engine as _;
use serde_json::{json, Map, Value};

use super::session::{FunctionCall, ServerEvent, SessionConfig};
use super::types::OutboundMsg;

pub(super) const WS_URL: &str = "wss://generativelanguage.googleapis.com/v1beta/interactions/live";

const DEFAULT_VOICE: &str = "Fola";
const DEFAULT_LANGUAGE: &str = "en-US";

pub(super) fn selected(model: &str) -> bool {
    model.trim().trim_start_matches("models/") == "gemini-live-duplex-1"
}

#[derive(Default)]
pub(super) struct Decoder {
    transcripts: HashMap<String, TranscriptState>,
    saw_output: bool,
}

struct TranscriptState {
    source: String,
    text: String,
}

pub(super) fn setup(cfg: &SessionConfig, tools: &[Value]) -> Value {
    let model = cfg.model.trim_start_matches("models/");
    let voice = if cfg.voice.trim().is_empty() {
        DEFAULT_VOICE
    } else {
        cfg.voice.trim()
    };
    let language = normalize_language(&cfg.language_hint);

    let mut frame = Map::new();
    frame.insert("event_type".into(), json!("interaction.create"));
    frame.insert("model".into(), json!(model));
    frame.insert("store".into(), json!(false));
    if !cfg.system_instruction.trim().is_empty() {
        frame.insert("system_instruction".into(), json!(cfg.system_instruction));
    }
    if !tools.is_empty() {
        frame.insert(
            "tools".into(),
            Value::Array(tools.iter().map(convert_tool).collect()),
        );
    }
    frame.insert(
        "generation_config".into(),
        json!({
            "thinking_level": "low",
            "speech_config": [{ "voice": voice, "language": language }],
            "audio_config": { "input_stream": "audio/pcm;rate=16000" }
        }),
    );
    Value::Object(frame)
}

pub(super) fn connect(interaction_id: &str) -> Value {
    json!({ "event_type": "interaction.connect", "id": interaction_id })
}

fn normalize_language(hint: &str) -> String {
    let trimmed = hint.trim();
    if trimmed.is_empty() {
        return DEFAULT_LANGUAGE.into();
    }
    if trimmed.eq_ignore_ascii_case("ru") {
        return "ru-RU".into();
    }
    if trimmed.eq_ignore_ascii_case("en") || trimmed.eq_ignore_ascii_case("auto") {
        return DEFAULT_LANGUAGE.into();
    }
    trimmed.to_string()
}

fn convert_tool(tool: &Value) -> Value {
    if tool.get("type").and_then(Value::as_str) == Some("google_search") {
        return json!({ "type": "google_search" });
    }
    if let Some(gs) = tool.get("google_search") {
        let mut out = Map::new();
        out.insert("type".into(), json!("google_search"));
        if let Some(types) = gs.get("search_types") {
            out.insert("search_types".into(), types.clone());
        }
        return Value::Object(out);
    }
    let mut out = Map::new();
    out.insert("type".into(), json!("function"));
    if let Some(name) = tool.get("name") {
        out.insert("name".into(), name.clone());
    }
    if let Some(desc) = tool.get("description") {
        out.insert("description".into(), desc.clone());
    }
    let params = tool
        .get("parameters")
        .or_else(|| tool.get("parametersJsonSchema"))
        .or_else(|| tool.get("parameters_json_schema"));
    if let Some(p) = params {
        out.insert("parameters".into(), lowercase_schema(p));
    }
    Value::Object(out)
}

fn lowercase_schema(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = Map::with_capacity(map.len());
            for (k, v) in map {
                let nv = match k.as_str() {
                    "type" => match v.as_str() {
                        Some(t) => json!(t.to_ascii_lowercase()),
                        None => v.clone(),
                    },
                    "properties" | "$defs" | "definitions" => match v {
                        Value::Object(props) => Value::Object(
                            props
                                .iter()
                                .map(|(pk, pv)| (pk.clone(), lowercase_schema(pv)))
                                .collect(),
                        ),
                        _ => v.clone(),
                    },
                    "items" => lowercase_schema(v),
                    "anyOf" | "oneOf" | "allOf" => match v {
                        Value::Array(items) => {
                            Value::Array(items.iter().map(lowercase_schema).collect())
                        }
                        _ => v.clone(),
                    },
                    "additionalProperties" if v.is_object() => lowercase_schema(v),
                    _ => v.clone(),
                };
                out.insert(k.clone(), nv);
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(lowercase_schema).collect()),
        other => other.clone(),
    }
}

pub(super) fn outbound(msg: &OutboundMsg) -> Result<Vec<Value>, String> {
    match msg {
        OutboundMsg::Audio(data) => Ok(vec![json!({
            "event_type": "input.audio.append",
            "data": data
        })]),
        OutboundMsg::Video(data, _) | OutboundMsg::OneShotVideo(data, _) => Ok(vec![json!({
            "event_type": "input.video.append",
            "mime_type": "image/jpeg",
            "data": data
        })]),
        OutboundMsg::ToolResponse {
            id,
            name,
            result,
            image_b64,
            ..
        } => {
            let is_error = result.get("ok").and_then(Value::as_bool) == Some(false)
                || result.get("error").is_some_and(|e| !e.is_null());
            let mut frames = Vec::with_capacity(2);
            // Send the fresh post-action screenshot BEFORE `function_result` so
            // Gemini Live already has the updated screen in its visual buffer the
            // instant it starts generating its reply to the tool result.
            if let Some((data, _)) = image_b64.as_ref().filter(|(s, _)| !s.is_empty()) {
                frames.push(json!({
                    "event_type": "input.video.append",
                    "mime_type": "image/jpeg",
                    "data": data
                }));
            }
            frames.push(json!({
                "event_type": "function_result",
                "call_id": id,
                "name": name,
                "is_error": is_error,
                "result": result
            }));
            Ok(frames)
        }
        OutboundMsg::ToolsUpdate(tools) => Ok(vec![json!({
            "event_type": "interaction.update",
            "tools": tools.iter().map(convert_tool).collect::<Vec<_>>()
        })]),
        OutboundMsg::Text(_) => {
            Err("gemini-live-duplex-1 does not accept mid-session text turns".into())
        }
        OutboundMsg::TextWithImage { .. } => {
            Err("gemini-live-duplex-1 does not accept mid-session text turns".into())
        }
        OutboundMsg::ContextInject(_) => {
            Err("gemini-live-duplex-1 does not accept mid-session text turns".into())
        }
        OutboundMsg::HotSwapVoice { .. } => Ok(Vec::new()),
    }
}

impl Decoder {
    pub(super) fn parse(&mut self, value: &Value) -> Vec<ServerEvent> {
        let mut events = Vec::new();
        if let Some(arr) = value.get("events").and_then(Value::as_array) {
            for item in arr {
                events.extend(self.parse(item));
            }
            return events;
        }

        let etype = value
            .get("event_type")
            .and_then(Value::as_str)
            .unwrap_or("");
        match etype {
            "interaction.created" | "interaction.connected" => {
                *self = Self::default();
                events.push(ServerEvent::SetupComplete);
                let id = value
                    .get("interaction_id")
                    .and_then(Value::as_str)
                    .or_else(|| {
                        value
                            .get("interaction")
                            .and_then(|i| i.get("id"))
                            .and_then(Value::as_str)
                    });
                if let Some(id) = id {
                    events.push(ServerEvent::SessionResumptionUpdate {
                        new_handle: Some(id.to_string()),
                        resumable: Some(true),
                    });
                }
            }
            "interaction.status_update" => match value.get("status").and_then(Value::as_str) {
                Some("idle") => {
                    if std::mem::take(&mut self.saw_output) {
                        events.push(ServerEvent::TurnComplete);
                        events.push(ServerEvent::InteractionIdle(true));
                    }
                }
                Some("in_progress") | Some("requires_action") | Some("queued") => {
                    events.push(ServerEvent::InteractionIdle(false));
                }
                Some("completed")
                | Some("failed")
                | Some("cancelled")
                | Some("incomplete")
                | Some("budget_exceeded") => {
                    if std::mem::take(&mut self.saw_output) {
                        events.push(ServerEvent::TurnComplete);
                    }
                    events.push(ServerEvent::InteractionIdle(true));
                }
                _ => {}
            },
            "interaction.completed" | "interaction.cancelled" => {
                if std::mem::take(&mut self.saw_output) {
                    events.push(ServerEvent::TurnComplete);
                }
                events.push(ServerEvent::InteractionIdle(true));
                push_usage(value, &mut events);
            }
            "interaction.requires_reconnection" => {
                events.push(ServerEvent::GoAway { time_left: None });
            }
            "output.audio.start" => self.saw_output = true,
            "output.audio.append" => {
                if let Some(data) = value.get("data").and_then(Value::as_str) {
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(data) {
                        if !bytes.is_empty() {
                            self.saw_output = true;
                            events.push(ServerEvent::AudioChunk(bytes));
                        }
                    }
                }
            }
            "output.audio.stop" => {}
            "output.interrupted" => events.push(ServerEvent::Interrupted),
            "output.transcript.start" => {
                let id = value
                    .get("transcript_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let source = value
                    .get("source")
                    .and_then(Value::as_str)
                    .unwrap_or("model")
                    .to_string();
                if source == "model" {
                    self.saw_output = true;
                }
                self.transcripts.insert(
                    id,
                    TranscriptState {
                        source,
                        text: String::new(),
                    },
                );
            }
            "output.transcript.delta" => {
                let id = value
                    .get("transcript_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let explicit = value.get("source").and_then(Value::as_str);
                let source = explicit
                    .map(str::to_owned)
                    .or_else(|| self.transcripts.get(&id).map(|t| t.source.clone()))
                    .unwrap_or_else(|| "model".into());
                if value
                    .get("transcription_type")
                    .and_then(Value::as_str)
                    .is_some_and(|t| t.eq_ignore_ascii_case("interim"))
                {
                    return events;
                }
                let text = value
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if text.is_empty() {
                    return events;
                }
                let st = self
                    .transcripts
                    .entry(id)
                    .or_insert_with(|| TranscriptState {
                        source: source.clone(),
                        text: String::new(),
                    });
                st.text.push_str(&text);
                if source == "user" {
                    events.push(ServerEvent::InputTranscription {
                        text,
                        is_final: false,
                    });
                } else {
                    self.saw_output = true;
                    events.push(ServerEvent::OutputTranscription {
                        text,
                        is_final: false,
                    });
                }
            }
            "output.transcript.stop" => {
                let id = value
                    .get("transcript_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let explicit = value.get("source").and_then(Value::as_str);
                let state = self.transcripts.remove(&id);
                let source = explicit
                    .map(str::to_string)
                    .or_else(|| state.as_ref().map(|s| s.source.clone()))
                    .unwrap_or_else(|| "model".into());
                let text = state.map(|s| s.text).unwrap_or_default();
                if source == "user" {
                    events.push(ServerEvent::InputTranscription {
                        text,
                        is_final: true,
                    });
                } else if !text.is_empty() {
                    events.push(ServerEvent::OutputTranscription {
                        text,
                        is_final: true,
                    });
                }
            }
            "function_call" => {
                let id = value
                    .get("call_id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let name = value
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let args = value.get("arguments").cloned().unwrap_or(Value::Null);
                if !name.is_empty() && !id.is_empty() {
                    events.push(ServerEvent::ToolCall {
                        function_calls: vec![FunctionCall { id, name, args }],
                    });
                }
            }
            "error" => {}
            _ => {}
        }
        events
    }
}

fn push_usage(value: &Value, events: &mut Vec<ServerEvent>) {
    let Some(usage) = value
        .get("usage")
        .or_else(|| value.get("interaction").and_then(|i| i.get("usage")))
    else {
        return;
    };
    let prompt_tokens = usage
        .get("total_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let response_tokens = usage
        .get("total_output_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let total = usage
        .get("total_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .max(prompt_tokens.saturating_add(response_tokens));
    if total > 0 {
        events.push(ServerEvent::UsageMetadata {
            prompt_tokens,
            response_tokens,
            total_tokens: total,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> SessionConfig {
        SessionConfig {
            model: "models/gemini-live-duplex-1".into(),
            voice: "Fola".into(),
            system_instruction: "Be a peer.".into(),
            language_hint: "en-US".into(),
            vad_silence_ms: 500,
        }
    }

    #[test]
    fn setup_creates_duplex_interaction_with_preset_voice_and_tools() {
        let tools = vec![json!({
            "name": "get_weather",
            "description": "Weather",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "city": { "type": "STRING" },
                    "days": { "type": "INTEGER" },
                    "tags": { "type": "ARRAY", "items": { "type": "STRING" } }
                },
                "required": ["city"]
            }
        })];
        let frame = setup(&cfg(), &tools);
        assert_eq!(frame["event_type"], "interaction.create");
        assert_eq!(frame["model"], "gemini-live-duplex-1");
        assert_eq!(frame["store"], false);
        assert_eq!(frame["system_instruction"], "Be a peer.");
        assert_eq!(frame["generation_config"]["thinking_level"], "low");
        assert_eq!(
            frame["generation_config"]["speech_config"][0]["voice"],
            "Fola"
        );
        assert_eq!(
            frame["generation_config"]["speech_config"][0]["language"],
            "en-US"
        );
        assert_eq!(
            frame["generation_config"]["audio_config"]["input_stream"],
            "audio/pcm;rate=16000"
        );
        assert!(frame["generation_config"]["audio_config"]
            .get("vad_mode")
            .is_none());
        let tool = &frame["tools"][0];
        assert_eq!(tool["type"], "function");
        assert_eq!(tool["name"], "get_weather");
        assert_eq!(tool["parameters"]["type"], "object");
        assert_eq!(tool["parameters"]["properties"]["city"]["type"], "string");
        assert_eq!(tool["parameters"]["properties"]["days"]["type"], "integer");
        assert_eq!(
            tool["parameters"]["properties"]["tags"]["items"]["type"],
            "string"
        );
    }

    #[test]
    fn setup_defaults_voice_language_and_short_language_hint() {
        let mut c = cfg();
        c.voice.clear();
        c.language_hint = "ru".into();
        c.model = "gemini-live-duplex-1".into();
        let frame = setup(&c, &[]);
        assert_eq!(frame["model"], "gemini-live-duplex-1");
        assert_eq!(
            frame["generation_config"]["speech_config"][0]["voice"],
            "Fola"
        );
        assert_eq!(
            frame["generation_config"]["speech_config"][0]["language"],
            "ru-RU"
        );
        assert!(frame.get("tools").is_none());
    }

    #[test]
    fn ready_audio_and_transcript_lifecycle() {
        let mut decoder = Decoder::default();
        let created = decoder.parse(&json!({
            "event_type": "interaction.created",
            "interaction_id": "int-1"
        }));
        assert!(created.contains(&ServerEvent::SetupComplete));
        assert!(created.contains(&ServerEvent::SessionResumptionUpdate {
            new_handle: Some("int-1".into()),
            resumable: Some(true),
        }));

        let b64 = base64::engine::general_purpose::STANDARD.encode([1u8, 2, 3]);
        let audio = decoder.parse(&json!({
            "event_type": "output.audio.append",
            "data": b64
        }));
        assert_eq!(audio, vec![ServerEvent::AudioChunk(vec![1, 2, 3])]);

        decoder.parse(&json!({
            "event_type": "output.transcript.start",
            "transcript_id": "tr_u",
            "source": "user"
        }));
        assert!(decoder
            .parse(&json!({
                "event_type": "output.transcript.delta",
                "transcript_id": "tr_u",
                "transcription_type": "interim",
                "text": "hel"
            }))
            .is_empty());
        assert_eq!(
            decoder.parse(&json!({
                "event_type": "output.transcript.delta",
                "transcript_id": "tr_u",
                "transcription_type": "final",
                "text": "hello "
            })),
            vec![ServerEvent::InputTranscription {
                text: "hello ".into(),
                is_final: false
            }]
        );
        assert_eq!(
            decoder.parse(&json!({
                "event_type": "output.transcript.delta",
                "transcript_id": "tr_u",
                "transcription_type": "final",
                "text": "world"
            })),
            vec![ServerEvent::InputTranscription {
                text: "world".into(),
                is_final: false
            }]
        );
        assert_eq!(
            decoder.parse(&json!({
                "event_type": "output.transcript.stop",
                "transcript_id": "tr_u"
            })),
            vec![ServerEvent::InputTranscription {
                text: "hello world".into(),
                is_final: true
            }]
        );

        decoder.parse(&json!({
            "event_type": "output.transcript.start",
            "transcript_id": "tr_m",
            "source": "model"
        }));
        assert_eq!(
            decoder.parse(&json!({
                "event_type": "output.transcript.delta",
                "transcript_id": "tr_m",
                "transcription_type": "final",
                "text": "hi there"
            })),
            vec![ServerEvent::OutputTranscription {
                text: "hi there".into(),
                is_final: false
            }]
        );
        assert_eq!(
            decoder.parse(&json!({
                "event_type": "output.transcript.stop",
                "transcript_id": "tr_m"
            })),
            vec![ServerEvent::OutputTranscription {
                text: "hi there".into(),
                is_final: true
            }]
        );
    }

    #[test]
    fn status_idle_only_turns_complete_after_model_output() {
        let mut decoder = Decoder::default();
        decoder.parse(&json!({ "event_type": "interaction.connected" }));
        assert!(decoder
            .parse(&json!({
                "event_type": "interaction.status_update",
                "status": "idle"
            }))
            .is_empty());

        let b64 = base64::engine::general_purpose::STANDARD.encode([9u8, 8]);
        decoder.parse(&json!({ "event_type": "output.audio.append", "data": b64 }));
        let idle = decoder.parse(&json!({
            "event_type": "interaction.status_update",
            "status": "idle"
        }));
        assert_eq!(
            idle,
            vec![
                ServerEvent::TurnComplete,
                ServerEvent::InteractionIdle(true)
            ]
        );
    }

    #[test]
    fn terminal_usage_requires_reconnection_and_error_events() {
        let mut decoder = Decoder::default();
        decoder.parse(
            &json!({ "event_type": "interaction.created", "interaction": { "id": "int-2" } }),
        );
        let done = decoder.parse(&json!({
            "event_type": "interaction.completed",
            "usage": {
                "total_input_tokens": 10,
                "total_output_tokens": 4,
                "total_tokens": 14
            }
        }));
        assert!(done.contains(&ServerEvent::InteractionIdle(true)));
        assert!(done.contains(&ServerEvent::UsageMetadata {
            prompt_tokens: 10,
            response_tokens: 4,
            total_tokens: 14
        }));

        assert_eq!(
            decoder.parse(&json!({ "event_type": "interaction.requires_reconnection" })),
            vec![ServerEvent::GoAway { time_left: None }]
        );
        assert!(decoder
            .parse(&json!({
                "event_type": "error",
                "error": { "code": 400, "message": "bad" }
            }))
            .is_empty());
    }

    #[test]
    fn parses_function_call_and_ignores_step_events() {
        let mut decoder = Decoder::default();
        let events = decoder.parse(&json!({
            "event_type": "function_call",
            "call_id": "call-1",
            "name": "os_volume",
            "arguments": { "level": 30 }
        }));
        assert_eq!(
            events,
            vec![ServerEvent::ToolCall {
                function_calls: vec![FunctionCall {
                    id: "call-1".into(),
                    name: "os_volume".into(),
                    args: json!({ "level": 30 })
                }]
            }]
        );
        assert!(decoder
            .parse(&json!({ "event_type": "step.start" }))
            .is_empty());
        assert!(decoder
            .parse(&json!({ "event_type": "step.delta", "delta": {} }))
            .is_empty());
    }

    #[test]
    fn outbound_maps_media_tool_result_and_rejects_mid_session_text() {
        assert_eq!(
            outbound(&OutboundMsg::Audio("AAEC".into())).unwrap(),
            vec![json!({ "event_type": "input.audio.append", "data": "AAEC" })]
        );
        assert_eq!(
            outbound(&OutboundMsg::Video("QUJD".into(), 1)).unwrap(),
            vec![json!({
                "event_type": "input.video.append",
                "mime_type": "image/jpeg",
                "data": "QUJD"
            })]
        );
        let frames = outbound(&OutboundMsg::ToolResponse {
            id: "call-1".into(),
            name: "os_click".into(),
            result: json!({ "ok": true }),
            image_b64: Some(("QUJD".into(), 1)),
            silent: true,
        })
        .unwrap();
        assert_eq!(frames.len(), 2);
        assert_eq!(frames[0]["event_type"], "input.video.append");
        assert_eq!(frames[0]["data"], "QUJD");
        assert_eq!(frames[1]["event_type"], "function_result");
        assert_eq!(frames[1]["call_id"], "call-1");
        assert_eq!(frames[1]["name"], "os_click");
        assert_eq!(frames[1]["is_error"], false);
        assert_eq!(frames[1]["result"]["ok"], true);

        let err = outbound(&OutboundMsg::ToolResponse {
            id: "call-2".into(),
            name: "os_shell".into(),
            result: json!({ "ok": false, "error": "denied" }),
            image_b64: None,
            silent: false,
        })
        .unwrap();
        assert_eq!(err.len(), 1);
        assert_eq!(err[0]["is_error"], true);

        let upd = outbound(&OutboundMsg::ToolsUpdate(vec![json!({
            "name": "ping",
            "description": "Ping",
            "parameters": { "type": "OBJECT", "properties": {} }
        })]))
        .unwrap();
        assert_eq!(upd[0]["event_type"], "interaction.update");
        assert_eq!(upd[0]["tools"][0]["type"], "function");
        assert_eq!(upd[0]["tools"][0]["parameters"]["type"], "object");

        assert!(outbound(&OutboundMsg::Text("hi".into())).is_err());
        assert!(outbound(&OutboundMsg::ContextInject("ctx".into())).is_err());
        assert!(outbound(&OutboundMsg::TextWithImage {
            text: "hi".into(),
            image_b64: "QUJD".into(),
            epoch: 1
        })
        .is_err());
    }

    #[test]
    fn connect_and_lifecycle_helpers_use_interaction_events() {
        assert_eq!(
            connect("int-9"),
            json!({ "event_type": "interaction.connect", "id": "int-9" })
        );
    }
}
