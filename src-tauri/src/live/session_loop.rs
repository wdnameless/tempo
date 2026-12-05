//! Session runner and websocket event loop for Gemini Live voice control.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use futures_util::{SinkExt, StreamExt};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, Mutex};

use crate::live::audio::AudioOutboundQueue;
use crate::live::dispatch;
use crate::live::hermes;
use crate::live::mcp;
use crate::live::session::{self, ServerEvent, SessionConfig};
use crate::live::types::{
    InterruptionMode, LiveError, LiveSession, LiveSettings, LiveState, LiveStatus, OutboundMsg,
    PendingOsAction, PendingTool, WorkerHandle,
};
use crate::live::vision::{capture_frame_throttled, MonitorRect, VisionMode};

/// Pure seal decision for the TurnComplete watchdog: seal unless this
/// generation already sealed (stale timer) or the buffer holds nothing.
/// Split out so the generation-guard logic is unit-testable without a socket.
pub(crate) fn should_seal_turn(seal_generation: u64, sealed_generation: u64, model_turn_text: &str) -> bool {
    seal_generation != sealed_generation && !model_turn_text.trim().is_empty()
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn spawn_session_loop(
    app: AppHandle,
    api_key: String,
    session_cfg: SessionConfig,
    ws_stream: session::WsStream,
    audio_queue: Arc<AudioOutboundQueue>,
    mut out_rx: mpsc::Receiver<OutboundMsg>,
    inner: Arc<Mutex<Option<LiveSession>>>,
    state: Arc<RwLock<LiveState>>,
    os_armed: Arc<AtomicBool>,
    awaiting_arm: Arc<AtomicBool>,
    vision_mode: Arc<RwLock<VisionMode>>,
    last_error: Arc<RwLock<Option<LiveError>>>,
    last_monitor: Arc<RwLock<Option<MonitorRect>>>,
    pending_os: Arc<Mutex<HashMap<String, PendingOsAction>>>,
    pending_tools: Arc<Mutex<HashMap<String, PendingTool>>>,
    open_hermes_runs: Arc<Mutex<HashMap<String, hermes::OpenRun>>>,
    outbound_tx: mpsc::Sender<OutboundMsg>,
    settings: Arc<RwLock<LiveSettings>>,
    capture: Arc<crate::stt::capture::AudioCaptureState>,
    mcp: Arc<std::sync::Mutex<mcp::McpSupervisor>>,
    workers: Arc<Mutex<HashMap<String, WorkerHandle>>>,
    vision_target: Arc<RwLock<Option<u32>>>,
    extra_tools: Arc<RwLock<HashMap<String, serde_json::Value>>>,
) -> tauri::async_runtime::JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let (mut ws_sink, mut ws_src) = ws_stream.split();

        // 1. Audio pump: read from mic AudioOutboundQueue and forward to websocket
        let audio_pump_tx = outbound_tx.clone();
        let audio_pump = tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    biased;
                    chunk = audio_queue.pop() => {
                        if audio_pump_tx.send(OutboundMsg::Audio(chunk)).await.is_err() {
                            break;
                        }
                    }
                    // `pop()` parks forever on an empty queue: without this
                    // watchdog the pump would outlive `stop()` (which drops
                    // `out_rx` by aborting the reader) by one leaked task per
                    // session. 200 ms bounds the drift.
                    _ = tokio::time::sleep(Duration::from_millis(200)) => {
                        if audio_pump_tx.is_closed() {
                            break;
                        }
                    }
                }
            }
        });

        // 2. Continuous vision pump (if enabled)
        let vision_pump_tx = outbound_tx.clone();
        let vision_mode_clone = Arc::clone(&vision_mode);
        let last_mon_clone = Arc::clone(&last_monitor);
        let vision_target_clone = Arc::clone(&vision_target);
        let vision_pump = tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(1000));
            loop {
                interval.tick().await;
                // `stop()` drops `out_rx` by aborting the reader: without
                // this the mode-gated pump would idle-spin forever.
                if vision_pump_tx.is_closed() {
                    break;
                }
                let mode = *vision_mode_clone.read().unwrap();
                if mode == VisionMode::Continuous {
                    let target = *vision_target_clone.read().unwrap();
                    if let Ok(frame) = capture_frame_throttled(target) {
                        *last_mon_clone.write().unwrap() = Some(frame.monitor);
                        let b64 = base64::engine::general_purpose::STANDARD.encode(&frame.jpeg);
                        if vision_pump_tx.send(OutboundMsg::Video(b64)).await.is_err() {
                            break;
                        }
                    }
                }
            }
        });
        // 3. Hermes open runs completion poller (+ SSE progress narration).
        // Each open run gets at most one progress stream; the stream only
        // narrates, the status poll below stays the completion authority, so a
        // dead stream degrades to today's behavior instead of losing the run.
        let hermes_poller_tx = outbound_tx.clone();
        let app_hermes = app.clone();
        let open_runs_hermes = Arc::clone(&open_hermes_runs);
        let state_hermes = Arc::clone(&state);
        let mut streaming_runs: std::collections::HashSet<String> = std::collections::HashSet::new();
        let hermes_pump = tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(1500));
            loop {
                interval.tick().await;
                // Same as the vision pump: exit within one tick of `stop()`
                // instead of polling a dead channel every 1.5 s per session.
                if hermes_poller_tx.is_closed() {
                    break;
                }
                let runs: Vec<hermes::OpenRun> = {
                    let guard = open_runs_hermes.lock().await;
                    guard.values().cloned().collect()
                };
                // Drop finished runs from the stream set so a re-dispatched
                // run id can attach a fresh stream.
                streaming_runs.retain(|id| runs.iter().any(|r| &r.run_id == id));
                if runs.is_empty() {
                    continue;
                }
                // Start one SSE progress stream per open run. Streams only
                // narrate; completion stays with the status poll below.
                let fresh: Vec<String> = runs
                    .iter()
                    .filter(|r| !streaming_runs.contains(&r.run_id))
                    .map(|r| r.run_id.clone())
                    .collect();
                for run_id in fresh {
                    match hermes::subscribe_progress(
                        &hermes::resolve_key().unwrap_or_default(),
                        hermes::DEFAULT_BASE_URL,
                        &run_id,
                    )
                    .await
                    {
                        Ok(mut rx) => {
                            streaming_runs.insert(run_id.clone());
                            let tx = hermes_poller_tx.clone();
                            let app_n = app_hermes.clone();
                            let state_n = Arc::clone(&state_hermes);
                            tauri::async_runtime::spawn(async move {
                                let mut last_spoken: Option<std::time::Instant> = None;
                                while let Some(p) = rx.recv().await {
                                    // Throttle: ≥8s between spoken updates, never
                                    // while the user speaks (barge-in wins).
                                    let now = std::time::Instant::now();
                                    if let Some(last) = last_spoken {
                                        if now.duration_since(last) < Duration::from_secs(8) {
                                            continue;
                                        }
                                    }
                                    if *state_n.read().unwrap() == LiveState::Listening {
                                        // Listening means the mic is hot for the
                                        // user; skip narration, keep the stream.
                                        continue;
                                    }
                                    last_spoken = Some(now);
                                    let say = match p.kind {
                                        hermes::HermesProgressKind::ToolStarted => {
                                            format!("Hermes: начинаю — {}", p.text)
                                        }
                                        hermes::HermesProgressKind::ToolCompleted => {
                                            format!("Hermes: готово — {}", p.text)
                                        }
                                        hermes::HermesProgressKind::Reasoning => {
                                            format!("Hermes: {}", p.text)
                                        }
                                    };
                                    speak_model_line(&app_n, &tx, say, "progress").await;
                                }
                            });
                        }
                        Err(_) => {
                            // No SSE endpoint: the status poll below covers it.
                        }
                    }
                }
                let key = match hermes::resolve_key() {
                    Ok(k) => k,
                    Err(e) => {
                        eprintln!("Hermes poller cannot resolve key: {e}");
                        continue;
                    }
                };
                for run in runs {
                    match hermes::status(&key, hermes::DEFAULT_BASE_URL, &run.run_id).await {
                        Ok(st) if st.is_terminal() => {
                            open_runs_hermes.lock().await.remove(&run.run_id);
                            let text = if st.status == "completed" {
                                st.output.clone().unwrap_or_else(|| "Задача выполнена.".into())
                            } else {
                                st.error.clone().unwrap_or_else(|| format!("Задача завершена со статусом {}", st.status))
                            };
                            let announcement = format!("Hermes: {text}");
                            speak_model_line(&app_hermes, &hermes_poller_tx, announcement, "final").await;
                            eprintln!("Hermes run {} completed (status: {}): {}", run.run_id, st.status, text);
                        }
                        Ok(_) => {}
                        Err(e) => {
                            eprintln!("Hermes poller status check error for {}: {e}", run.run_id);
                        }
                    }
                }
            }
        });

        /// Speaks one model line through both channels: the transcript panel
        /// and Gemini TTS. `tag` distinguishes progress lines from finals.
        async fn speak_model_line(
            app: &AppHandle,
            tx: &tokio::sync::mpsc::Sender<OutboundMsg>,
            text: String,
            tag: &str,
        ) {
            let now_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64;
            let _ = app.emit(
                "live://transcript",
                serde_json::json!({
                    "id": format!("{}:{tag}", uuid::Uuid::new_v4()),
                    "role": "model",
                    "text": text.clone(),
                    "final": true,
                    "at": now_ms
                }),
            );
            // Progress/final lines ride ContextInject (a *completed* turn), not
            // Text: an uncompleted user turn would sit open in Gemini's buffer
            // and swallow the next real user utterance into the same turn.
            let _ = tx.send(OutboundMsg::ContextInject(text)).await;
        }

        // 3. Outbound sender task
        // Outbound frames are written inline by the reader loop below: it owns both
        // halves of the socket, so a reconnect can swap them together. A separate
        // writer task would keep its own copy of `ws_sink` alive across a
        // reconnect and write into a dead socket.

        // 4. Inbound reader loop
        let mut last_resumption_handle: Option<String> = None;
        // Model transcript chunks arrive as deltas with is_final hardcoded
        // false; the buffer joins them and TurnComplete seals the turn with a
        // stable `<turn-uuid>:final` id (interims: `<turn-uuid>:<seq>`).
        let mut model_turn_id = uuid::Uuid::new_v4().to_string();
        let mut model_turn_text = String::new();
        let mut model_turn_seq: u64 = 0;
        // TurnComplete only *schedules* the seal after endpointing_ms of
        // silence: Gemini 3.x keeps reasoning past turn_complete. Any new
        // model content bumps the generation and the stale timer no-ops.
        let mut seal_generation: u64 = 0;
        let mut sealed_generation: u64 = 0;
        let mut seal_at: Option<std::time::Instant> = None;

        // Sleeps until the scheduled seal instant. A plain async fn (not a
        // stored future) so every select! round re-arms from `seal_at`.
        async fn seal_due(at: &Option<std::time::Instant>) {
            if let Some(instant) = at {
                let now = std::time::Instant::now();
                if *instant > now {
                    tokio::time::sleep(*instant - now).await;
                }
            } else {
                std::future::pending::<()>().await;
            }
        }

        fn local_barge_in(settings: &Arc<RwLock<LiveSettings>>) -> bool {
            settings.read().unwrap().interruption_mode == InterruptionMode::Local
        }

        /// Waits for mic onset (level above threshold) while the agent speaks.
        /// Polls at 20 Hz; the select! guard keeps it parked in server mode.
        async fn mic_onset(
            capture: &Arc<crate::stt::capture::AudioCaptureState>,
            state: &Arc<RwLock<LiveState>>,
        ) {
            loop {
                tokio::time::sleep(Duration::from_millis(50)).await;
                if *state.read().unwrap() == LiveState::Speaking && capture.level() > 0.25 {
                    return;
                }
            }
        }

        /// Emits the final buffered model turn unless this generation already
        /// sealed (stale timer) or another turn started (bumped generation).
        #[allow(clippy::too_many_arguments)]
        fn seal_model_turn(
            app: &AppHandle,
            model_turn_id: &mut String,
            model_turn_text: &mut String,
            model_turn_seq: &mut u64,
            seal_generation: u64,
            sealed_generation: &mut u64,
        ) {
            if !should_seal_turn(seal_generation, *sealed_generation, model_turn_text) {
                return;
            }
            *sealed_generation = seal_generation;
            let now_ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64;
            let _ = app.emit(
                "live://transcript",
                serde_json::json!({
                    "id": format!("{model_turn_id}:final"),
                    "role": "model",
                    "text": model_turn_text.clone(),
                    "final": true,
                    "at": now_ms
                }),
            );
            *model_turn_id = uuid::Uuid::new_v4().to_string();
            model_turn_text.clear();
            *model_turn_seq = 0;
        }

        'read: loop {
            let msg_res = tokio::select! {
                biased;
                outbound = out_rx.recv() => {
                    match outbound {
                        Some(msg) => {
                            if let Some(payload) = OutboundMsg::to_json(&msg) {
                                let text = payload.to_string();
                                if ws_sink
                                    .send(tokio_tungstenite::tungstenite::Message::Text(text.into()))
                                    .await
                                    .is_err()
                                {
                                    break 'read;
                                }
                            }
                            continue 'read;
                        }
                        None => break 'read,
                    }
                }
                inbound = ws_src.next() => match inbound {
                    Some(r) => r,
                    None => break 'read,
                },
                () = seal_due(&seal_at), if seal_at.is_some() => {
                    seal_at = None;
                    seal_model_turn(
                        &app,
                        &mut model_turn_id,
                        &mut model_turn_text,
                        &mut model_turn_seq,
                        seal_generation,
                        &mut sealed_generation,
                    );
                    continue 'read;
                }
                () = mic_onset(&capture, &state), if local_barge_in(&settings) => {
                    // Local mode: mic onset while speaking interrupts without
                    // waiting for the server signal. Same handling as the
                    // server Interrupted event below.
                    if let Some(sess) = inner.lock().await.as_ref() {
                        sess.playback.flush();
                    }
                    *state.write().unwrap() = LiveState::Listening;
                    continue 'read;
                }
            };

            match msg_res {
                // Binary carries the same JSON as Text on this endpoint (verified
                // against the live API); ignoring it would drop every server event.
                Ok(msg) if matches!(
                    msg,
                    tokio_tungstenite::tungstenite::Message::Text(_)
                        | tokio_tungstenite::tungstenite::Message::Binary(_)
                ) => {
                    let text = match msg {
                        tokio_tungstenite::tungstenite::Message::Text(t) => t.as_str().to_string(),
                        tokio_tungstenite::tungstenite::Message::Binary(b) => {
                            String::from_utf8_lossy(&b).into_owned()
                        }
                        _ => unreachable!(),
                    };
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&text) {
                        let events = session::parse_server_message(&v);
                        for event in events {
                            match event {
                                ServerEvent::AudioChunk(pcm24k) => {
                                    if let Some(sess) = inner.lock().await.as_ref() {
                                        sess.playback.push(&pcm24k);
                                    }
                                    let mut s = state.write().unwrap();
                                    if *s != LiveState::Speaking {
                                        *s = LiveState::Speaking;
                                        drop(s);
                                        let _ = app.emit(
                                            "live://state",
                                            LiveStatus {
                                                state: LiveState::Speaking,
                                                model: session_cfg.model.clone(),
                                                vision: *vision_mode.read().unwrap(),
                                                os_armed: os_armed.load(Ordering::SeqCst),
                                                awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                                since_ms: None,
                                                error: None,
                                            },
                                        );
                                    }
                                }
                                ServerEvent::Interrupted => {
                                    if let Some(sess) = inner.lock().await.as_ref() {
                                        sess.playback.flush();
                                    }
                                    // Barge-in abandons local in-flight work: pending
                                    // confirms get declined, webview calls dropped,
                                    // Abandon workers aborted. Hermes runs survive
                                    // (CancelScope::Survive) — the Hermes poller keeps
                                    // narrating them to completion.
                                    dispatch::sweep_abandoned(&pending_os, &pending_tools, &workers).await;
                                    let mut s = state.write().unwrap();
                                    *s = LiveState::Listening;
                                    drop(s);
                                    let _ = app.emit(
                                        "live://state",
                                        LiveStatus {
                                            state: LiveState::Listening,
                                            model: session_cfg.model.clone(),
                                            vision: *vision_mode.read().unwrap(),
                                            os_armed: os_armed.load(Ordering::SeqCst),
                                            awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                            since_ms: None,
                                            error: None,
                                        },
                                    );
                                }
                                ServerEvent::TurnComplete => {
                                    let mut s = state.write().unwrap();
                                    *s = LiveState::Listening;
                                    drop(s);
                                    // Schedule, don't seal: Gemini 3.x keeps reasoning
                                    // past turn_complete, and sealing now would split
                                    // the answer. The watchdog seals after
                                    // endpointing_ms of silence; new model content
                                    // bumps the generation and voids this timer.
                                    seal_generation += 1;
                                    let delay = settings.read().unwrap().endpointing_ms;
                                    seal_at = Some(std::time::Instant::now() + Duration::from_millis(delay));
                                    let _ = app.emit(
                                        "live://state",
                                        LiveStatus {
                                            state: LiveState::Listening,
                                            model: session_cfg.model.clone(),
                                            vision: *vision_mode.read().unwrap(),
                                            os_armed: os_armed.load(Ordering::SeqCst),
                                            awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                            since_ms: None,
                                            error: None,
                                        },
                                    );
                                }
                                ServerEvent::InteractionIdle(true) => {
                                    // Reasoning finished while a seal is pending:
                                    // seal now instead of waiting out the watchdog.
                                    if seal_at.is_some() {
                                        seal_at = None;
                                        seal_model_turn(
                                            &app,
                                            &mut model_turn_id,
                                            &mut model_turn_text,
                                            &mut model_turn_seq,
                                            seal_generation,
                                            &mut sealed_generation,
                                        );
                                    }
                                }
                                ServerEvent::InteractionIdle(false) => {}
                                ServerEvent::InputTranscription { text, is_final } => {
                                    let now_ms = SystemTime::now()
                                        .duration_since(UNIX_EPOCH)
                                        .unwrap()
                                        .as_millis() as u64;
                                    let _ = app.emit(
                                        "live://transcript",
                                        serde_json::json!({
                                            "id": uuid::Uuid::new_v4().to_string(),
                                            "role": "user",
                                            "text": text,
                                            "final": is_final,
                                            "at": now_ms
                                        }),
                                    );
                                }
                                ServerEvent::OutputTranscription { text, is_final } => {
                                    let now_ms = SystemTime::now()
                                        .duration_since(UNIX_EPOCH)
                                        .unwrap()
                                        .as_millis() as u64;
                                    // Chunks with a fresh uuid per message overwrite
                                    // each other in the panel; stable turn-prefixed
                                    // ids let the frontend append deltas instead.
                                    // The server also sends cumulative text on some
                                    // turns (each chunk repeats the prefix), so only
                                    // the unseen suffix extends the buffer.
                                    let id = if is_final {
                                        // A server-final chunk seals immediately and
                                        // voids any pending watchdog: bump past it.
                                        seal_generation += 1;
                                        sealed_generation = seal_generation;
                                        seal_at = None;
                                        model_turn_text.clear();
                                        model_turn_text.push_str(&text);
                                        let id = format!("{model_turn_id}:final");
                                        model_turn_id = uuid::Uuid::new_v4().to_string();
                                        model_turn_seq = 0;
                                        id
                                    } else {
                                        // New model content after TurnComplete voids
                                        // the pending seal: the turn continues.
                                        seal_generation += 1;
                                        seal_at = None;
                                        if let Some(suffix) = text.strip_prefix(&model_turn_text) {
                                            model_turn_text.push_str(suffix);
                                        } else if !text.is_empty() {
                                            model_turn_text.push_str(&text);
                                        }
                                        let id = format!("{model_turn_id}:{model_turn_seq}");
                                        model_turn_seq += 1;
                                        id
                                    };
                                    let _ = app.emit(
                                        "live://transcript",
                                        serde_json::json!({
                                            "id": id,
                                            "role": "model",
                                            "text": model_turn_text.clone(),
                                            "final": is_final,
                                            "at": now_ms
                                        }),
                                    );
                                }
                                ServerEvent::SessionResumptionUpdate {
                                    new_handle: Some(h),
                                    ..
                                } => {
                                    last_resumption_handle = Some(h.clone());
                                    if let Some(sess) = inner.lock().await.as_mut() {
                                        sess.resumption_handle = Some(h);
                                    }
                                }
                                ServerEvent::SessionResumptionUpdate { new_handle: None, .. } => {}
                                ServerEvent::GoAway { time_left } => {
                                    eprintln!("Gemini Live GoAway received (timeLeft: {time_left:?})");
                                    // Server will close soon; resumption handle will reconnect
                                }
                                ServerEvent::ToolCall { function_calls } => {
                                    dispatch::handle_incoming_tool_calls(
                                        &app,
                                        function_calls,
                                        &outbound_tx,
                                        &pending_tools,
                                        &pending_os,
                                        &open_hermes_runs,
                                        &os_armed,
                                        &awaiting_arm,
                                        &vision_mode,
                                        &last_monitor,
                                        &session_cfg,
                                        &settings,
                                        &mcp,
                                        &workers,
                                        &extra_tools,
                                    )
                                    .await;
                                }
                                ServerEvent::ToolCallCancellation { ids } => {
                                    dispatch::sweep_cancelled(&pending_os, &pending_tools, &workers, &ids).await;
                                }
                                _ => {}
                            }
                        }
                    }
                }
                Ok(tokio_tungstenite::tungstenite::Message::Close(cf)) => {
                    let (code, reason) = cf
                        .as_ref()
                        .map(|c| (c.code.into(), c.reason.as_ref()))
                        .unwrap_or((1006, ""));
                    let (err_code, err_msg) = session::map_close_error(code, reason);
                    eprintln!("Live WebSocket closed ({code}): {reason}");

                    // Reconnect: the new socket must REPLACE the old halves. The
                    // previous version discarded the returned stream and looped
                    // back onto the closed `ws_src`, so the session hung instead of
                    // resuming, and `os_armed` survived into a new connection.
                    if let Some(ref handle) = last_resumption_handle {
                        *state.write().unwrap() = LiveState::Reconnecting;
                        let _ = app.emit(
                            "live://state",
                            LiveStatus {
                                state: LiveState::Reconnecting,
                                model: session_cfg.model.clone(),
                                vision: *vision_mode.read().unwrap(),
                                os_armed: os_armed.load(Ordering::SeqCst),
                                awaiting_arm: awaiting_arm.load(Ordering::SeqCst),
                                since_ms: None,
                                error: None,
                            },
                        );
                        let backoffs = [
                            Duration::from_millis(500),
                            Duration::from_millis(1000),
                            Duration::from_millis(2000),
                        ];
                        let mut resumed = None;
                        for delay in backoffs {
                            tokio::time::sleep(delay).await;
                            if let Ok((stream, _)) =
                                session::reconnect(&api_key, handle, &session_cfg).await
                            {
                                resumed = Some(stream);
                                break;
                            }
                        }
                        if let Some(stream) = resumed {
                            let (new_sink, new_src) = stream.split();
                            ws_sink = new_sink;
                            ws_src = new_src;
                            // A new connection is a new grant: computer control
                            // must be re-authorised by the human, never inherited.
                            os_armed.store(false, Ordering::SeqCst);
                            *state.write().unwrap() = LiveState::Listening;
                            continue 'read;
                        }
                    }

                    *last_error.write().unwrap() = Some(LiveError {
                        code: err_code,
                        message: err_msg,
                    });
                    *state.write().unwrap() = LiveState::Error;
                    break;
                }
                Err(_) => {
                    // The tungstenite error can carry the handshake URI, and the
                    // URI contains `?key=`. Log a class, never the original.
                    eprintln!("Live WebSocket error (details withheld: URI contains the key)");
                    break;
                }
                _ => {}
            }
        }

        audio_pump.abort();
        vision_pump.abort();
        hermes_pump.abort();
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_seal_decision_stale_and_empty() {
        // Same generation already sealed → stale timer no-ops.
        assert!(!should_seal_turn(3, 3, "hello"));
        // New generation with content → seal.
        assert!(should_seal_turn(4, 3, "hello"));
        // New generation but empty buffer → nothing to emit.
        assert!(!should_seal_turn(4, 3, "   "));
    }
}
