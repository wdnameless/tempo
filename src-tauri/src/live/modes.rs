use super::manager::LiveManager;
use crate::storage::{repo, with_db};
use serde::{Deserialize, Serialize};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Listener, Manager, State};

const PREF: &str = "tempo_live_modes";
const WINDOW: &str = "live-captions";

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ReplyMode {
    #[default]
    Voice,
    Captions,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InputMode {
    #[default]
    MicAndText,
    Keyboard,
}

/// Skydive / Freefall execution stance:
/// - `Drive`: full guarded OS control (clicks, typing, shortcuts).
/// - `Guide`: show/highlight/explain only — mutating OS clicks/typing are redirected
///   to click-through screen annotations with zero OS input!
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ControlMode {
    #[default]
    Drive,
    Guide,
}

#[derive(Clone, Copy, Default, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct LiveModes {
    pub reply_mode: ReplyMode,
    pub input_mode: InputMode,
    pub control_mode: ControlMode,
    revision: u64,
}

impl LiveModes {
    pub fn load(app: &AppHandle) -> Self {
        with_db(app, |conn| {
            if let Some(raw) = repo::pref_get(conn, PREF)? {
                return serde_json::from_str(&raw).map_err(|e| e.to_string());
            }
            let silent = repo::pref_get(conn, "tempo_live_agent_volume")?
                .and_then(|s| s.trim_matches('"').parse::<f32>().ok())
                == Some(0.0);
            Ok(Self {
                reply_mode: if silent {
                    ReplyMode::Captions
                } else {
                    ReplyMode::Voice
                },
                ..Self::default()
            })
        })
        .unwrap_or(Self {
            reply_mode: ReplyMode::Captions,
            input_mode: InputMode::Keyboard,
            control_mode: ControlMode::Drive,
            revision: 0,
        })
    }

    fn patch(
        self,
        reply: Option<ReplyMode>,
        input: Option<InputMode>,
        control: Option<ControlMode>,
        running: bool,
    ) -> Result<Self, String> {
        if running && input.is_some_and(|i| i != self.input_mode) {
            return Err("Остановите Live перед сменой способа ввода".into());
        }
        Ok(Self {
            reply_mode: reply.unwrap_or(self.reply_mode),
            input_mode: input.unwrap_or(self.input_mode),
            control_mode: control.unwrap_or(self.control_mode),
            revision: self.revision + 1,
        })
    }
}

pub fn position_captions(app: &AppHandle, target: Option<u32>) -> Result<(), String> {
    let Some(win) = app.get_webview_window(WINDOW) else {
        return Ok(());
    };
    let origin = target.and_then(|id| {
        super::vision::list_monitors()
            .ok()?
            .into_iter()
            .find(|m| m.id == id)
    });
    let display = match origin {
        Some(m) => app.monitor_from_point(f64::from(m.x) + 1.0, f64::from(m.y) + 1.0),
        None => app.primary_monitor(),
    }
    .map_err(|e| e.to_string())?
    .ok_or("Нет доступного монитора")?;
    let area = display.work_area();
    let scale = display.scale_factor();
    let width = ((480.0 * scale) as u32).min(area.size.width.saturating_sub(24).max(1));
    let height = (88.0 * scale) as u32;
    let x = area.position.x + (area.size.width.saturating_sub(width) / 2) as i32;
    let y = area.position.y
        + area
            .size
            .height
            .saturating_sub(height + (28.0 * scale) as u32) as i32;
    win.set_position(tauri::PhysicalPosition::new(x, y))
        .map_err(|e| e.to_string())?;
    win.set_size(tauri::PhysicalSize::new(width, height))
        .map_err(|e| e.to_string())
}

pub fn show_captions(manager: &LiveManager) -> Result<(), String> {
    let app = &manager.app;
    // Never duplicate subtitles when the floating Live HUD is already visible.
    if let Some(hud_win) = app.get_webview_window(super::hud::HUD_WINDOW_LABEL) {
        if crate::is_overlay_visible_native(&hud_win) {
            hide_captions(app);
            return Ok(());
        }
    }
    let win = match app.get_webview_window(WINDOW) {
        Some(win) => win,
        None => tauri::WebviewWindowBuilder::new(
            app,
            WINDOW,
            tauri::WebviewUrl::App("src/overlay/hud.html".into()),
        )
        .title("")
        .decorations(false)
        .transparent(true)
        .background_color(tauri::window::Color(0, 0, 0, 0))
        .shadow(false)
        .focused(false)
        .focusable(false)
        .visible(false)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .closable(false)
        .always_on_top(true)
        .content_protected(true)
        .build()
        .map_err(|e| e.to_string())?,
    };
    crate::configure_overlay_window_win32(&win);
    win.set_ignore_cursor_events(true)
        .map_err(|e| e.to_string())?;
    let target = *manager.vision_target.read().unwrap();
    position_captions(app, target)?;
    crate::show_overlay_no_activate(&win)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Caption {
    seq: u64,
    text: String,
    finished: bool,
    #[serde(skip)]
    received: Instant,
}

#[derive(Default)]
pub struct CaptionBuffer {
    seq: u64,
    latest: Option<Caption>,
    rendered: u64,
}

impl CaptionBuffer {
    fn accept(&mut self, payload: &str) -> Option<&Caption> {
        #[derive(Deserialize)]
        struct Transcript {
            role: String,
            text: String,
            #[serde(rename = "final", default)]
            finished: bool,
        }
        let turn: Transcript = serde_json::from_str(payload).ok()?;
        if turn.role != "model" || turn.text.trim().is_empty() {
            return None;
        }
        self.seq += 1;
        self.latest = Some(Caption {
            seq: self.seq,
            text: turn.text,
            finished: turn.finished,
            received: Instant::now(),
        });
        self.latest.as_ref()
    }
}

pub fn listen_for_captions(app: &AppHandle) {
    let owner = app.clone();
    app.listen("live://transcript", move |event| {
        let manager = owner.state::<LiveManager>();
        if manager.interview_active() || manager.modes.read().unwrap().reply_mode != ReplyMode::Captions {
            return;
        }
        let mut buffer = manager.captions.lock().unwrap();
        if let Some(line) = buffer.accept(event.payload()).cloned() {
            drop(buffer);
            let _ = owner.emit_to(WINDOW, "live://caption", line);
        }
    });
    let owner = app.clone();
    app.listen("live://captions-clear", move |_| {
        owner.state::<LiveManager>().captions.lock().unwrap().latest = None;
    });
}

#[tauri::command]
pub fn live_caption_snapshot(manager: State<'_, LiveManager>) -> Option<Caption> {
    manager
        .captions
        .lock()
        .unwrap()
        .latest
        .as_ref()
        .filter(|c| c.received.elapsed() < Duration::from_secs(20))
        .cloned()
}

#[tauri::command]
pub fn live_caption_rendered(manager: State<'_, LiveManager>, seq: u64) {
    let mut buffer = manager.captions.lock().unwrap();
    if let Some(line) = &buffer.latest {
        if line.seq == seq && seq > buffer.rendered {
            manager
                .telemetry
                .caption_latency
                .record(line.received.elapsed());
            buffer.rendered = seq;
            drop(buffer);
            manager.telemetry.emit(&manager.app, manager.is_active());
        }
    }
}

pub fn hide_captions(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(WINDOW) {
        crate::hide_overlay_no_activate(&win);
    }
}

pub fn clear_captions(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(WINDOW) {
        let _ = app.emit("live://captions-clear", ());
        crate::hide_overlay_no_activate(&win);
    }
}

#[tauri::command]
pub fn live_modes_get(manager: State<'_, LiveManager>) -> LiveModes {
    *manager.modes.read().unwrap()
}

#[tauri::command]
pub async fn live_modes_set(
    manager: State<'_, LiveManager>,
    reply_mode: Option<ReplyMode>,
    input_mode: Option<InputMode>,
    control_mode: Option<ControlMode>,
) -> Result<LiveModes, String> {
    let _serial = manager.mode_update.lock().await;
    if manager.interview_active() {
        return Err("interview_mode_locked".into());
    }
    let next = {
        let mut current = manager.modes.write().unwrap();
        let running = manager.starting.load(Ordering::SeqCst) || manager.is_active();
        let next = current.patch(reply_mode, input_mode, control_mode, running)?;
        if next.reply_mode == ReplyMode::Captions {
            *current = next;
        }
        next
    };
    let voice = next.reply_mode == ReplyMode::Voice;
    {
        let inner = manager.inner.lock().await;
        if let Some(session) = inner.as_ref() {
            session.playback.set_output_enabled(voice)?;
        }
        *manager.modes.write().unwrap() = next;
    }
    let _ = manager.app.emit("live://modes", next);
    let display = if voice {
        clear_captions(&manager.app);
        Ok(())
    } else {
        show_captions(&manager)
    };
    let raw = serde_json::to_string(&next).map_err(|e| e.to_string())?;
    with_db(&manager.app, |conn| repo::pref_set(conn, PREF, &raw))
        .map_err(|_| "Режим изменён, но не сохранён".to_string())?;
    display?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captions_replace_cumulative_text_and_ignore_user_speech() {
        let mut buffer = CaptionBuffer::default();
        assert!(buffer
            .accept(r#"{"role":"user","text":"private"}"#)
            .is_none());
        let seq = buffer
            .accept(r#"{"role":"model","text":"Добрый"}"#)
            .unwrap()
            .seq;
        let line = buffer
            .accept(r#"{"role":"model","text":"Добрый день","final":true}"#)
            .unwrap();
        assert_eq!(line.text, "Добрый день");
        assert!(line.finished && line.seq > seq);
    }

    #[test]
    fn switching_output_never_changes_input_or_restarts_capture() {
        let initial = LiveModes::default()
            .patch(None, Some(InputMode::Keyboard), None, false)
            .unwrap();
        let quiet = initial
            .patch(Some(ReplyMode::Captions), None, Some(ControlMode::Guide), true)
            .unwrap();
        assert_eq!(quiet.input_mode, InputMode::Keyboard);
        assert_eq!(quiet.control_mode, ControlMode::Guide);
        assert!(quiet
            .patch(None, Some(InputMode::MicAndText), None, true)
            .is_err());
        let stored = serde_json::to_value(quiet).unwrap();
        assert_eq!(stored["inputMode"], "keyboard");
        assert_eq!(stored["replyMode"], "captions");
        assert_eq!(stored["controlMode"], "guide");
        assert_eq!(
            quiet
                .patch(Some(ReplyMode::Voice), None, Some(ControlMode::Drive), true)
                .unwrap()
                .input_mode,
            InputMode::Keyboard
        );
    }
}
