//! Operating system actions, window management, and input synthesis with terminal guard.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;
use std::time::Duration;
use serde::{Deserialize, Serialize};

pub use crate::live::annotate::AnnotateKind;
use crate::live::takeover::{
    current_cursor_pos, epoch_stale, TakeoverGuard, TakeoverReason,
};
use crate::live::vision::{
    copy_region_to_clipboard, physical_pixel_to_sendinput, MonitorRect, VisionMode,
};
use crate::live::{LiveError, LiveErrorCode};
use crate::stt::dictation::{
    self, build_paste_chord, send_key_actions, KeyAction, PasteMethod,
};
use tauri::{Emitter, Manager};

const VK_RETURN: u16 = 13;
const VK_VOLUME_MUTE: u16 = 0xAD;
const VK_VOLUME_DOWN: u16 = 0xAE;
/// Unique `dwExtraInfo` tag stamped on every synthetic `SendInput` mouse/keyboard
/// event ("TEMP" = 0x54454D50) so input hooks and `TakeoverGuard` distinguish
/// agent input from real user takeover (Freefall `OUR_TAG` parity).
pub(crate) const TEMPO_SYNTHETIC_INPUT_TAG: usize = 0x5445_4D50;
const VK_VOLUME_UP: u16 = 0xAF;

type Hwnd = windows_sys::Win32::Foundation::HWND;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowAction {
    Minimize,
    /// Back to the pre-minimize size/place (SW_RESTORE) — distinct from
    /// Maximize: a window that was normal-sized before minimizing comes
    /// back normal-sized, not fullscreen.
    Restore,
    Maximize,
    Close,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Button {
    Left,
    Right,
    Middle,
}

pub const MAX_GUI_BATCH_STEPS: usize = 8;

/// One atomic step inside an `os_gui_batch` sequence.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum GuiStep {
    Move {
        x: i32,
        y: i32,
    },
    Click {
        x: i32,
        y: i32,
        #[serde(default = "default_left_button")]
        button: Button,
        #[serde(default = "default_click_count")]
        count: u8,
    },
    /// Exact physical screen pixel click (used by UIA grounding so clicks never
    /// suffer `[0..1000]` grid quantization or monitor-mismatch drift).
    ClickPhysical {
        px: i32,
        py: i32,
        grid_x: i32,
        grid_y: i32,
        #[serde(default = "default_left_button")]
        button: Button,
        #[serde(default = "default_click_count")]
        count: u8,
    },
    DoubleClick {
        x: i32,
        y: i32,
    },
    RightClick {
        x: i32,
        y: i32,
    },
    Scroll {
        #[serde(default)]
        dx: i32,
        #[serde(default)]
        dy: i32,
        x: Option<i32>,
        y: Option<i32>,
    },
    Type {
        text: String,
    },
    Press {
        keys: Vec<String>,
    },
    Wait {
        ms: u64,
    },
    Label {
        x: i32,
        y: i32,
        text: String,
    },
    Box {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        #[serde(default)]
        text: String,
    },
    Line {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        #[serde(default)]
        text: String,
    },
    CopyRegion {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
    },
}

fn default_left_button() -> Button {
    Button::Left
}

fn default_click_count() -> u8 {
    1
}

/// Runtime options for `execute_with_options`, carrying user safety/UX toggles
/// and cancellation epoch for takeover detection.
#[derive(Clone, Default)]
pub struct ExecuteOptions {
    pub full_access: bool,
    pub takeover_guard: bool,
    pub smooth_mouse: bool,
    pub park_window_on_click: bool,
    pub monitor_id: Option<u32>,
    pub epoch: Option<Arc<AtomicU64>>,
    pub expected_epoch: u64,
    pub skip_dedup: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum OsAction {
    LaunchApp {
        name: String,
        args: Vec<String>,
    },
    FocusWindow { title: String },
    WindowAction { title: String, action: WindowAction },
    TypeText { text: String },
    PressKeys { keys: Vec<String> },
    Click { x: i32, y: i32, button: Button, count: u8 },
    /// Exact physical screen pixel click (bypasses `[0..1000]` grid quantization and
    /// monitor-mismatch drift when coordinates come from UIA or full-resolution OCR).
    ClickPhysical {
        px: i32,
        py: i32,
        grid_x: i32,
        grid_y: i32,
        button: Button,
        count: u8,
    },
    /// Dexter-style smooth drag from physical `(x1, y1)` to `(x2, y2)` with
    /// guaranteed button release on takeover or abort.
    DragPhysical {
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        button: Button,
    },
    /// Exact physical hover (zero-drift move + tooltip/menu settle).
    HoverPhysical {
        px: i32,
        py: i32,
        grid_x: i32,
        grid_y: i32,
    },
    /// Click at the current OS cursor position without moving it (used by zero-LLM fast commands).
    ClickAtCursor { button: Button, count: u8 },
    MoveMouse { x: i32, y: i32 },
    Scroll { dx: i32, dy: i32 },
    Wait { ms: u64 },
    CopyRegion { x: i32, y: i32, w: i32, h: i32 },
    Annotate { kind: AnnotateKind, x: i32, y: i32, w: i32, h: i32, text: String },
    GuiBatch { steps: Vec<GuiStep> },
    Volume { delta: i32 },
    LockScreen,
    RecycleFile { path: String },
    Shell {
        command: String,
        shell: Option<String>,
        cwd: Option<String>,
    },
    LookAtScreen { mode: VisionMode },
}

/// Validates an entire GUI batch upfront (fail-closed before any OS input runs).
pub fn validate_gui_batch(steps: &[GuiStep]) -> Result<(), String> {
    if steps.is_empty() || steps.len() > MAX_GUI_BATCH_STEPS {
        return Err(format!("batch_size_must_be_1_to_{MAX_GUI_BATCH_STEPS}"));
    }
    for (idx, step) in steps.iter().enumerate() {
        match step {
            GuiStep::Move { x, y }
            | GuiStep::DoubleClick { x, y }
            | GuiStep::RightClick { x, y } => {
                if !(0..=1000).contains(x) || !(0..=1000).contains(y) {
                    return Err(format!("step_{idx}_invalid_coords"));
                }
            }
            GuiStep::Click { x, y, count, .. } => {
                if !(0..=1000).contains(x) || !(0..=1000).contains(y) {
                    return Err(format!("step_{idx}_invalid_coords"));
                }
                if *count == 0 || *count > 3 {
                    return Err(format!("step_{idx}_invalid_click_count"));
                }
            }
            GuiStep::ClickPhysical { count, .. } => {
                if *count == 0 || *count > 3 {
                    return Err(format!("step_{idx}_invalid_click_count"));
                }
            }
            GuiStep::Scroll { dx, dy, x, y } => {
                if dx.abs() > 50 || dy.abs() > 50 {
                    return Err(format!("step_{idx}_scroll_out_of_range"));
                }
                if let (Some(px), Some(py)) = (x, y) {
                    if !(0..=1000).contains(px) || !(0..=1000).contains(py) {
                        return Err(format!("step_{idx}_invalid_coords"));
                    }
                }
            }
            GuiStep::Type { text } => {
                if text.is_empty() || text.len() > 5000 {
                    return Err(format!("step_{idx}_invalid_text_len"));
                }
            }
            GuiStep::Press { keys } => {
                if keys.is_empty() || keys.len() > 5 {
                    return Err(format!("step_{idx}_invalid_keys_len"));
                }
                if is_chord_denylisted(keys) {
                    return Err(format!("step_{idx}_chord_not_allowed"));
                }
                for k in keys {
                    if map_key_to_vk(k).is_err() {
                        return Err(format!("step_{idx}_unknown_key:{k}"));
                    }
                }
            }
            GuiStep::Wait { ms } => {
                if *ms == 0 || *ms > 5000 {
                    return Err(format!("step_{idx}_invalid_wait_ms"));
                }
            }
            GuiStep::Label { x, y, text } => {
                crate::live::annotate::validate_annotation(AnnotateKind::Label, *x, *y, 0, 0, text)
                    .map_err(|e| format!("step_{idx}_{e}"))?;
            }
            GuiStep::Box { x, y, w, h, text } => {
                crate::live::annotate::validate_annotation(AnnotateKind::Box, *x, *y, *w, *h, text)
                    .map_err(|e| format!("step_{idx}_{e}"))?;
            }
            GuiStep::Line { x, y, w, h, text } => {
                crate::live::annotate::validate_annotation(AnnotateKind::Line, *x, *y, *w, *h, text)
                    .map_err(|e| format!("step_{idx}_{e}"))?;
            }
            GuiStep::CopyRegion { x, y, w, h } => {
                if !(0..=1000).contains(x)
                    || !(0..=1000).contains(y)
                    || *w <= 0
                    || *h <= 0
                    || x + w > 1000
                    || y + h > 1000
                {
                    return Err(format!("step_{idx}_invalid_region"));
                }
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActionClass {
    Safe,
    Armed,
    Confirm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowKind {
    Console,
    WindowsTerminal,
    VsCodeTerminal,
    Mintty,
    PuTTY,
    RunDialog,
    BrowserShell,
    Other,
}

impl WindowKind {
    pub fn is_terminal(&self) -> bool {
        !matches!(self, Self::Other)
    }
}

/// Classifies an active window by its class, owning process, and title.
/// Used to guard terminals and shell hosts against unconfirmed command injection.
pub fn classify_window(class: &str, process: &str, title: &str) -> WindowKind {
    // 1. Match by window class
    if class == "ConsoleWindowClass" {
        return WindowKind::Console;
    }
    if class == "CASCADIA_HOSTING_WINDOW_CLASS" {
        return WindowKind::WindowsTerminal;
    }
    if class.eq_ignore_ascii_case("mintty") {
        return WindowKind::Mintty;
    }
    if class.eq_ignore_ascii_case("putty") {
        return WindowKind::PuTTY;
    }
    if class == "VirtualConsoleClass" {
        return WindowKind::Console;
    }

    // 2. Extract clean process filename in lowercase
    let proc_clean = process
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(process)
        .to_lowercase();

    // 3. Match by owner process
    match proc_clean.as_str() {
        "windowsterminal.exe" | "wt.exe" => return WindowKind::WindowsTerminal,
        "conhost.exe" | "alacritty.exe" | "wezterm-gui.exe" | "wezterm.exe" | "cmder.exe"
        | "conemu64.exe" | "conemu.exe" | "pwsh.exe" | "powershell.exe" | "cmd.exe"
        | "wsl.exe" | "kitty.exe" => return WindowKind::Console,
        "mintty.exe" => return WindowKind::Mintty,
        "putty.exe" => return WindowKind::PuTTY,
        "code.exe" | "cursor.exe" if title.to_uppercase().contains("TERMINAL") => {
            return WindowKind::VsCodeTerminal;
        }
        _ => {}
    }

    // 4. Run dialog: #32770 in explorer.exe with title "Run" or "Выполнить"
    if class == "#32770"
        && proc_clean == "explorer.exe"
        && (title.contains("Run") || title.contains("Выполнить"))
    {
        return WindowKind::RunDialog;
    }

    // 5. Browser shell: keywords in window/tab title
    let title_upper = title.to_uppercase();
    if title_upper.contains("JUPYTER")
        || title_upper.contains("CODESPACES")
        || title_upper.contains("CLOUD SHELL")
        || title_upper.contains("TERMINAL")
        || title_upper.contains("CONSOLE")
        || title_upper.contains("SSH")
    {
        return WindowKind::BrowserShell;
    }

    WindowKind::Other
}

pub struct ForegroundWindowInfo {
    pub hwnd: isize,
    pub class: String,
    pub process: String,
    pub title: String,
    pub kind: WindowKind,
}

pub fn get_foreground_window_info() -> Option<ForegroundWindowInfo> {
    unsafe {
        let hwnd = windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }

        let mut title_buf = [0u16; 512];
        let len = windows_sys::Win32::UI::WindowsAndMessaging::GetWindowTextW(
            hwnd,
            title_buf.as_mut_ptr(),
            512,
        );
        let title = String::from_utf16_lossy(&title_buf[..len as usize]);

        let mut class_buf = [0u16; 256];
        let len = windows_sys::Win32::UI::WindowsAndMessaging::GetClassNameW(
            hwnd,
            class_buf.as_mut_ptr(),
            256,
        );
        let class = String::from_utf16_lossy(&class_buf[..len as usize]);

        let mut pid: u32 = 0;
        windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(hwnd, &mut pid);

        let mut proc_name = String::new();
        if pid != 0 {
            let proc_handle = windows_sys::Win32::System::Threading::OpenProcess(
                windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION,
                0,
                pid,
            );
            if !proc_handle.is_null() {
                let mut path_buf = [0u16; 1024];
                let mut path_len = 1024u32;
                if windows_sys::Win32::System::Threading::QueryFullProcessImageNameW(
                    proc_handle,
                    0,
                    path_buf.as_mut_ptr(),
                    &mut path_len,
                ) != 0
                {
                    proc_name = String::from_utf16_lossy(&path_buf[..path_len as usize]);
                }
                windows_sys::Win32::Foundation::CloseHandle(proc_handle);
            }
        }

        let kind = classify_window(&class, &proc_name, &title);
        Some(ForegroundWindowInfo {
            hwnd: hwnd as isize,
            class,
            process: proc_name,
            title,
            kind,
        })
    }
}

/// Checks if an action belongs to Safe, Armed, or Confirm.
/// If active window is a terminal, typing a newline or pressing Enter escalates to Confirm.
pub fn classify_action(action: &OsAction, fg_info: Option<&ForegroundWindowInfo>) -> ActionClass {
    match action {
        OsAction::Shell { .. }
        | OsAction::RecycleFile { .. }
        | OsAction::WindowAction {
            action: WindowAction::Close,
            ..
        } => ActionClass::Confirm,

        OsAction::TypeText { text } => {
            if let Some(fg) = fg_info {
                if fg.kind.is_terminal() && (text.contains('\n') || text.contains('\r')) {
                    return ActionClass::Confirm;
                }
            }
            ActionClass::Armed
        }

        OsAction::PressKeys { keys } => {
            if let Some(fg) = fg_info {
                if fg.kind.is_terminal() && has_enter_or_newline_keys(keys) {
                    return ActionClass::Confirm;
                }
            }
            ActionClass::Armed
        }

        OsAction::Annotate { .. } => ActionClass::Safe,

        OsAction::CopyRegion { .. } | OsAction::Wait { .. } => ActionClass::Safe,

        OsAction::GuiBatch { steps } => {
            // If every step is a read-only annotation/copy/wait, batch is Safe.
            let all_safe = steps.iter().all(|s| {
                matches!(
                    s,
                    GuiStep::Label { .. }
                        | GuiStep::Box { .. }
                        | GuiStep::Line { .. }
                        | GuiStep::CopyRegion { .. }
                        | GuiStep::Wait { .. }
                )
            });
            if all_safe {
                return ActionClass::Safe;
            }
            // Escalate to Confirm if foreground is a terminal and any step submits Enter/newline.
            if let Some(fg) = fg_info {
                if fg.kind.is_terminal() {
                    for s in steps {
                        match s {
                            GuiStep::Type { text }
                                if text.contains('\n') || text.contains('\r') =>
                            {
                                return ActionClass::Confirm;
                            }
                            GuiStep::Press { keys } if has_enter_or_newline_keys(keys) => {
                                return ActionClass::Confirm;
                            }
                            _ => {}
                        }
                    }
                }
            }
            ActionClass::Armed
        }

        OsAction::Click { .. }
        | OsAction::ClickPhysical { .. }
        | OsAction::DragPhysical { .. }
        | OsAction::HoverPhysical { .. }
        | OsAction::ClickAtCursor { .. }
        | OsAction::MoveMouse { .. }
        | OsAction::Scroll { .. } => ActionClass::Armed,

        // PC mutations require the explicit session arm (`live_arm_os`):
        // the model may not launch, focus, resize, change volume or lock
        // the workstation before the user grants computer control in this
        // session. Read-only listings never reach this classifier.
        // `LookAtScreen` is intercepted in dispatch behind the vision
        // grant; classifying it Armed is defense in depth (its execute
        // arm cannot send frames and refuses).
        OsAction::LaunchApp { .. }
        | OsAction::FocusWindow { .. }
        | OsAction::WindowAction {
            action: WindowAction::Minimize | WindowAction::Restore | WindowAction::Maximize,
            ..
        }
        | OsAction::Volume { .. }
        | OsAction::LockScreen
        | OsAction::LookAtScreen { .. } => ActionClass::Armed,
    }
}

/// One spelling for the Control modifier, shared by the terminal guard
/// and the key executor so `LCTRL`/`RCTRL`/`CONTROL`/`CTRL` can never
/// disagree (R03).
pub(crate) fn normalize_key(key: &str) -> String {
    let upper = key.trim().to_uppercase();
    match upper.as_str() {
        "LCTRL" | "RCTRL" | "CONTROL" | "CTL" | "PRIMARY" => "CTRL".to_string(),
        "LALT" | "RALT" | "OPTION" | "OPT" => "ALT".to_string(),
        "LSHIFT" | "RSHIFT" => "SHIFT".to_string(),
        "LWIN" | "RWIN" | "CMD" | "COMMAND" | "SUPER" | "GUI" | "META" | "WINDOWS" => {
            "WIN".to_string()
        }
        "RETURN" | "CR" => "ENTER".to_string(),
        "ESC" => "ESCAPE".to_string(),
        "DEL" | "FORWARDDELETE" => "DELETE".to_string(),
        "BS" => "BACKSPACE".to_string(),
        "SPACEBAR" | "SPACE BAR" => "SPACE".to_string(),
        "ARROWUP" | "ARROW_UP" | "ARROW UP" => "UP".to_string(),
        "ARROWDOWN" | "ARROW_DOWN" | "ARROW DOWN" => "DOWN".to_string(),
        "ARROWLEFT" | "ARROW_LEFT" | "ARROW LEFT" => "LEFT".to_string(),
        "ARROWRIGHT" | "ARROW_RIGHT" | "ARROW RIGHT" => "RIGHT".to_string(),
        "PGUP" | "PAGE_UP" | "PAGE UP" | "PRIOR" => "PAGEUP".to_string(),
        "PGDN" | "PAGE_DOWN" | "PAGE DOWN" | "NEXT" => "PAGEDOWN".to_string(),
        _ => upper,
    }
}

fn has_enter_or_newline_keys(keys: &[String]) -> bool {
    let mut has_ctrl = false;
    let mut has_j_or_m = false;
    for k in keys {
        let n = normalize_key(k);
        if n == "ENTER" || n == "RETURN" || n == "CTRL+J" || n == "CTRL+M" {
            return true;
        }
        if n == "CTRL" {
            has_ctrl = true;
        }
        if n == "J" || n == "M" {
            has_j_or_m = true;
        }
    }
    has_ctrl && has_j_or_m
}

/// Checks whether keys chord matches a denylisted shell-spawning shortcut.
pub fn is_chord_denylisted(keys: &[String]) -> bool {
    if keys.is_empty() {
        return false;
    }
    // R03 follow-up: fold LCTRL/RCTRL/CONTROL through the shared normalizer
    // so a variant spelling cannot bypass the denylist while executing
    // identically (all map to VK 17). Covers all four cases below.
    let uppers: Vec<String> = keys.iter().map(|k| normalize_key(k)).collect();

    // 1. Single WIN key
    if uppers.len() == 1
        && matches!(
            uppers[0].as_str(),
            "WIN" | "LWIN" | "RWIN" | "SUPER" | "META"
        )
    {
        return true;
    }

    // 2. WIN+R
    let has_win = uppers.iter().any(|k| {
        matches!(k.as_str(), "WIN" | "LWIN" | "RWIN" | "SUPER" | "META") || k.contains("WIN+")
    });
    let has_r = uppers.iter().any(|k| k == "R" || k.ends_with("+R"));
    if (has_win && has_r) || uppers.iter().any(|k| k == "WIN+R") {
        return true;
    }

    // 3. CTRL+SHIFT+ESC
    let has_ctrl = uppers.iter().any(|k| k == "CTRL" || k.starts_with("CTRL+"));
    let has_shift = uppers.iter().any(|k| k == "SHIFT" || k.contains("+SHIFT"));
    let has_esc = uppers.iter().any(|k| k == "ESC" || k == "ESCAPE" || k.ends_with("+ESC"));
    if (has_ctrl && has_shift && has_esc) || uppers.iter().any(|k| k == "CTRL+SHIFT+ESC") {
        return true;
    }

    // 4. CTRL+ALT+DEL
    let has_alt = uppers.iter().any(|k| k == "ALT" || k.contains("+ALT"));
    let has_del = uppers.iter().any(|k| k == "DEL" || k == "DELETE" || k.ends_with("+DEL"));
    if (has_ctrl && has_alt && has_del) || uppers.iter().any(|k| k == "CTRL+ALT+DEL") {
        return true;
    }

    false
}

/// Resolves a single ASCII punctuation key on the foreground thread's active
/// Windows keyboard layout (`VkKeyScanExW`). Refuses keys whose shift state
/// requires Shift or AltGr (`shift & 0x07 != 0`) so chords never inject unintended
/// extra modifiers (Freefall `keys.rs` + `win/input.rs` parity).
#[cfg(windows)]
fn punctuation_vk_from_layout(ch: char) -> Result<u16, String> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyboardLayout, VkKeyScanExW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetWindowThreadProcessId,
    };
    let mut buf = [0u16; 2];
    let units = ch.encode_utf16(&mut buf);
    if units.len() != 1 {
        return Err("unknown_key".into());
    }
    unsafe {
        let fg = GetForegroundWindow();
        let tid = if fg.is_null() {
            0
        } else {
            GetWindowThreadProcessId(fg, std::ptr::null_mut())
        };
        let hkl = GetKeyboardLayout(tid);
        let res = VkKeyScanExW(units[0], hkl);
        if res == -1 {
            return Err("unknown_key".into());
        }
        let vk = (res & 0xFF) as u16;
        let shift = ((res >> 8) & 0xFF) as u8;
        if vk == 0 || (shift & 0x07) != 0 {
            return Err("key_requires_layout_shift".into());
        }
        Ok(vk)
    }
}

#[cfg(not(windows))]
fn punctuation_vk_from_layout(_ch: char) -> Result<u16, String> {
    Err("unknown_key".into())
}

/// Maps key name to Windows Virtual-Key code (supports side-specific modifiers
/// and dynamic foreground-layout punctuation via `VkKeyScanExW`).
pub fn map_key_to_vk(key: &str) -> Result<u16, String> {
    let raw_trimmed = key.trim();
    let upper = normalize_key(key);
    match upper.as_str() {
        "ENTER" | "RETURN" => Ok(VK_RETURN),
        "ESC" | "ESCAPE" => Ok(27),
        "TAB" => Ok(9),
        "SPACE" => Ok(32),
        "BACKSPACE" => Ok(8),
        "DELETE" | "DEL" => Ok(46),
        "INSERT" => Ok(45),
        "HOME" => Ok(36),
        "END" => Ok(35),
        "PAGEUP" | "PRIOR" => Ok(33),
        "PAGEDOWN" | "NEXT" => Ok(34),
        "UP" => Ok(38),
        "DOWN" => Ok(40),
        "LEFT" => Ok(37),
        "RIGHT" => Ok(39),
        "CTRL" => Ok(17),
        "LCTRL" | "LEFTCTRL" | "LEFTCONTROL" => Ok(0xA2),
        "RCTRL" | "RIGHTCTRL" | "RIGHTCONTROL" => Ok(0xA3),
        "ALT" => Ok(18),
        "LALT" | "LEFTALT" => Ok(0xA4),
        "RALT" | "RIGHTALT" => Ok(0xA5),
        "SHIFT" => Ok(16),
        "LSHIFT" | "LEFTSHIFT" => Ok(0xA0),
        "RSHIFT" | "RIGHTSHIFT" => Ok(0xA1),
        "WIN" | "LWIN" | "SUPER" | "META" => Ok(91),
        "RWIN" => Ok(92),
        "VOLUME_UP" => Ok(VK_VOLUME_UP),
        "VOLUME_DOWN" => Ok(VK_VOLUME_DOWN),
        "VOLUME_MUTE" => Ok(VK_VOLUME_MUTE),
        "F1" => Ok(112),
        "F2" => Ok(113),
        "F3" => Ok(114),
        "F4" => Ok(115),
        "F5" => Ok(116),
        "F6" => Ok(117),
        "F7" => Ok(118),
        "F8" => Ok(119),
        "F9" => Ok(120),
        "F10" => Ok(121),
        "F11" => Ok(122),
        "F12" => Ok(123),
        "PLUS" | "EQUAL" | "=" | "+" => Ok(0xBB),
        "MINUS" | "-" => Ok(0xBD),
        "COMMA" | "," => Ok(0xBC),
        "PERIOD" | "DOT" | "." => Ok(0xBE),
        "SLASH" | "/" => punctuation_vk_from_layout('/').or(Ok(0xBF)),
        "BACKSLASH" | "\\" => punctuation_vk_from_layout('\\').or(Ok(0xDC)),
        "SEMICOLON" | ";" => punctuation_vk_from_layout(';').or(Ok(0xBA)),
        "QUOTE" | "APOSTROPHE" | "'" => punctuation_vk_from_layout('\'').or(Ok(0xDE)),
        "BACKTICK" | "GRAVE" | "`" => punctuation_vk_from_layout('`').or(Ok(0xC0)),
        "LBRACKET" | "LEFTBRACKET" | "[" => punctuation_vk_from_layout('[').or(Ok(0xDB)),
        "RBRACKET" | "RIGHTBRACKET" | "]" => punctuation_vk_from_layout(']').or(Ok(0xDD)),
        _ => {
            if let Some(ch) = upper.chars().next().filter(|_| upper.len() == 1) {
                if ch.is_ascii_alphanumeric() {
                    return Ok(ch as u16);
                }
            }
            if let Some(ch) = raw_trimmed.chars().next().filter(|_| raw_trimmed.len() == 1) {
                if ch.is_ascii_punctuation() {
                    return punctuation_vk_from_layout(ch);
                }
            }
            Err("unknown_key".into())
        }
    }
}

pub fn parse_apps_allowlist(json_str: &str) -> Result<HashMap<String, String>, String> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Entry {
        Detailed { path: String },
        Simple(String),
    }

    let raw: HashMap<String, Entry> =
        serde_json::from_str(json_str).map_err(|e| format!("Invalid apps.json: {e}"))?;

    let mut map = HashMap::new();
    for (k, v) in raw {
        let path = match v {
            Entry::Detailed { path } => path,
            Entry::Simple(p) => p,
        };
        map.insert(k.to_lowercase(), path);
    }
    Ok(map)
}

/// Walks a Windows Start Menu directory (up to `depth` levels) and collects
/// `.lnk` application shortcuts as `lowercase_stem -> full_path`.
fn collect_lnk_shortcuts(dir: &Path, depth: u8, out: &mut HashMap<String, String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if depth > 0 {
                collect_lnk_shortcuts(&path, depth - 1, out);
            }
            continue;
        }
        let is_lnk = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("lnk"));
        if !is_lnk {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let key = stem.trim().to_lowercase();
        if key.is_empty() || key.contains("uninstall") || key.contains("удалить") {
            continue;
        }
        out.entry(key)
            .or_insert_with(|| path.to_string_lossy().to_string());
    }
}

/// Discovers installed Start Menu `.lnk` shortcuts on Windows so `os_list_apps`
/// and `os_launch_app` cover the user's real applications (browsers, IDEs,
/// messengers) in addition to `apps.json`. Cached for 60s so repeated launches
/// don't re-walk the filesystem on every call.
fn discover_start_menu_apps() -> HashMap<String, String> {
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;
    static CACHE: OnceLock<Mutex<(Instant, HashMap<String, String>)>> = OnceLock::new();
    const TTL: Duration = Duration::from_secs(60);

    let cell = CACHE.get_or_init(|| Mutex::new((Instant::now() - TTL - Duration::from_secs(1), HashMap::new())));
    if let Ok(guard) = cell.lock() {
        if guard.0.elapsed() < TTL && !guard.1.is_empty() {
            return guard.1.clone();
        }
    }
    let mut map = HashMap::new();
    for env_var in ["APPDATA", "ProgramData"] {
        if let Some(base) = std::env::var_os(env_var) {
            let programs = std::path::PathBuf::from(base)
                .join("Microsoft")
                .join("Windows")
                .join("Start Menu")
                .join("Programs");
            collect_lnk_shortcuts(&programs, 3, &mut map);
        }
    }
    if let Ok(mut guard) = cell.lock() {
        *guard = (Instant::now(), map.clone());
    }
    map
}

/// Resolves an app query against the allowlist: exact lowercase match first,
/// then prefix/substring match (preferring the shortest matching name).
pub(crate) fn resolve_app_target(
    allowlist: &HashMap<String, String>,
    query: &str,
) -> Option<String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return None;
    }
    if let Some(exact) = allowlist.get(&q) {
        return Some(exact.clone());
    }
    let mut matches: Vec<(&String, &String)> = allowlist
        .iter()
        .filter(|(k, _)| k.contains(&q) || q.contains(k.as_str()))
        .collect();
    matches.sort_by_key(|(k, _)| k.len());
    matches.first().map(|(_, v)| (*v).clone())
}

pub fn load_allowlist(app: &tauri::AppHandle) -> HashMap<String, String> {
    let mut map = discover_start_menu_apps();
    let root = match crate::app_data_root(app) {
        Ok(r) => r,
        Err(_) => return map,
    };
    let apps_path = root.join("apps.json");
    if !apps_path.exists() {
        let default_content = include_str!("apps.default.json");
        let _ = std::fs::write(&apps_path, default_content);
    }
    if let Ok(content) = std::fs::read_to_string(&apps_path) {
        if let Ok(explicit) = parse_apps_allowlist(&content) {
            // Explicit entries from apps.json take priority over Start Menu shortcuts.
            for (k, v) in explicit {
                map.insert(k, v);
            }
        }
    }
    map
}

pub(super) fn is_inside_home(path_str: &str) -> bool {
    let p = Path::new(path_str);
    if !p.is_absolute() {
        return false;
    }
    let home = std::env::var_os("USERPROFILE").map(std::path::PathBuf::from);
    if let Some(home_dir) = home {
        if let (Ok(can_p), Ok(can_home)) = (p.canonicalize(), home_dir.canonicalize()) {
            can_p.starts_with(can_home)
        } else {
            p.starts_with(home_dir)
        }
    } else {
        false
    }
}

/// Discovers installed `cli-anything-*` agent-native app harnesses
/// (https://github.com/HKUDS/CLI-Anything) and core system/agent CLIs on PATH
/// and standard user tool directories.
pub fn discover_cli_tools() -> serde_json::Value {
    const CORE_CLIS: &[&str] = &[
        "hermes",
        "paseo",
        "powershell",
        "pwsh",
        "cmd",
        "wt",
        "gh",
        "git",
        "python",
        "node",
        "bun",
        "npm",
        "pnpm",
        "cargo",
        "uv",
        "rg",
        "fd",
        "jq",
        "winget",
        "sqlite3",
        "code",
        "ffmpeg",
        "docker",
        "curl",
    ];
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path_var));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(std::path::PathBuf::from(local).join("hermes").join("bin"));
    }
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let home_pb = std::path::PathBuf::from(home);
        dirs.push(home_pb.join(".local").join("bin"));
        dirs.push(home_pb.join(".cli-anything").join("bin"));
    }

    let mut cli_anything = std::collections::BTreeMap::<String, String>::new();
    let mut system_clis = std::collections::BTreeMap::<String, String>::new();

    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            if !matches!(ext.as_str(), "exe" | "cmd" | "bat" | "ps1" | "") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            let lower = stem.to_ascii_lowercase();
            if lower.starts_with("cli-anything") {
                cli_anything
                    .entry(lower)
                    .or_insert_with(|| path.to_string_lossy().to_string());
            } else if CORE_CLIS.contains(&lower.as_str()) {
                // Prefer .exe over .cmd/.ps1 when both exist.
                let replace = system_clis
                    .get(&lower)
                    .is_none_or(|prev| !prev.to_ascii_lowercase().ends_with(".exe") && ext == "exe");
                if replace {
                    system_clis.insert(lower, path.to_string_lossy().to_string());
                }
            }
        }
    }

    serde_json::json!({
        "ok": true,
        "cliAnything": cli_anything.into_iter().map(|(name, path)| serde_json::json!({ "name": name, "path": path })).collect::<Vec<_>>(),
        "systemClis": system_clis.into_iter().map(|(name, path)| serde_json::json!({ "name": name, "path": path })).collect::<Vec<_>>(),
    })
}

/// Builds a compact startup capability manifest of installed `cli-anything-*` wrappers
/// and core system CLIs so the Live operator picks deterministic CLI execution over
/// fragile GUI clicking from turn 1.
pub fn format_cli_capability_manifest() -> Option<String> {
    let val = discover_cli_tools();
    let cli_anything: Vec<String> = val
        .get("cliAnything")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("name").and_then(|n| n.as_str()).map(String::from))
                .collect()
        })
        .unwrap_or_default();
    let system_clis: Vec<String> = val
        .get("systemClis")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("name").and_then(|n| n.as_str()).map(String::from))
                .collect()
        })
        .unwrap_or_default();
    if cli_anything.is_empty() && system_clis.is_empty() {
        return None;
    }
    let mut out = String::from("\n\nДоступные быстрые CLI на этом ПК (приоритет выше кликов по GUI):");
    if !cli_anything.is_empty() {
        out.push_str(&format!("\n- CLI-Anything (--json): {}", cli_anything.join(", ")));
    }
    if !system_clis.is_empty() {
        out.push_str(&format!("\n- Системные CLI (os_shell): {}", system_clis.join(", ")));
    }
    out.push_str(
        "\nЕсли задача решается через любой из этих CLI (git/gh/ffmpeg/winget/python/powershell/cli-anything-*), выполняй её через os_shell с флагом --json вместо кликов мышкой.",
    );
    Some(out)
}

/// Searches installed `cli-anything-*` wrappers, matching system CLIs, and provides
/// CLI-Anything (`HKUDS/CLI-Anything` / `clianything.cc`) discovery guidance for an app.
pub fn cli_anything_discover(app_query: Option<&str>) -> serde_json::Value {
    let tools = discover_cli_tools();
    let q = app_query.unwrap_or("").trim().to_ascii_lowercase();
    let matches_query = |name: &str| -> bool {
        q.is_empty() || name.to_ascii_lowercase().contains(&q)
    };
    let installed_wrappers: Vec<serde_json::Value> = tools
        .get("cliAnything")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|item| item.get("name").and_then(|n| n.as_str()).is_some_and(matches_query))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    let matching_system: Vec<serde_json::Value> = tools
        .get("systemClis")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter(|item| item.get("name").and_then(|n| n.as_str()).is_some_and(matches_query))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    let has_generator = tools
        .get("cliAnything")
        .and_then(|v| v.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|item| item.get("name").and_then(|n| n.as_str()) == Some("cli-anything"))
        });

    let recommended_path = if !installed_wrappers.is_empty() {
        "cli_anything_installed"
    } else if !matching_system.is_empty() {
        "system_cli"
    } else {
        "install_or_gui_fallback"
    };

    serde_json::json!({
        "ok": true,
        "query": app_query.unwrap_or(""),
        "recommendedPath": recommended_path,
        "installedCliAnything": installed_wrappers,
        "matchingSystemClis": matching_system,
        "hasCliAnythingGenerator": has_generator,
        "hubUrl": "https://clianything.cc/",
        "repoUrl": "https://github.com/HKUDS/CLI-Anything",
        "hint": if !installed_wrappers.is_empty() {
            "Запускай найденную обёртку через os_shell с флагом --json (сначала --help для списка подкоманд)."
        } else if !matching_system.is_empty() {
            "Используй найденный системный CLI через os_shell вместо кликов по GUI."
        } else {
            "Готовой cli-anything-* обёртки для этого приложения не найдено. Проверь реестр clianything.cc, сгенерируй обёртку через coding-агента (HKUDS/CLI-Anything) или используй PowerShell / os_ui_tree."
        }
    })
}

/// Returns the owning PID of a Win32 HWND (used for PID+start_time process binding).
#[cfg(windows)]
pub fn window_pid(hwnd: isize) -> Option<u32> {
    if hwnd == 0 {
        return None;
    }
    let mut pid = 0u32;
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(
            hwnd as *mut core::ffi::c_void,
            &mut pid,
        );
    }
    (pid != 0).then_some(pid)
}

#[cfg(not(windows))]
pub fn window_pid(_hwnd: isize) -> Option<u32> {
    None
}

/// Allow-listed safe URI schemes that Windows Explorer can open directly
/// (matching built-in `desktop_act::resolve_open_alias` targets).
pub(crate) fn is_safe_app_uri(query: &str) -> bool {
    let lower = query.trim().to_ascii_lowercase();
    if lower.is_empty() || lower.chars().any(char::is_whitespace) {
        return false;
    }
    const ALLOWED_PREFIXES: &[&str] = &[
        "https://",
        "http://",
        "ms-settings:",
        "obsidian://",
        "spotify:",
        "tg://",
        "mailto:",
        "ms-windows-store:",
        "vscode://",
        "discord://",
        "slack://",
    ];
    ALLOWED_PREFIXES.iter().any(|p| lower.starts_with(p))
        && super::open_links::validate_open_target(query).is_ok()
}

/// Resolves an arbitrary executable or URL when the user opted into Full PC
/// Control (`access_level == Full`).
fn resolve_full_access_launch(query: &str) -> Option<(String, bool)> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return None;
    }
    if is_safe_app_uri(trimmed) {
        return Some((trimmed.to_string(), true));
    }
    let p = Path::new(trimmed);
    if p.is_file() {
        let is_lnk = p
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("lnk"));
        return Some((trimmed.to_string(), is_lnk));
    }
    // Common short aliases + PATH lookup
    let lower = trimmed.to_ascii_lowercase();
    let candidate = match lower.as_str() {
        "powershell" | "ps" => "powershell.exe",
        "cmd" | "командная строка" => "cmd.exe",
        "terminal" | "терминал" | "wt" => "wt.exe",
        "vscode" | "vs code" | "code" => "code.cmd",
        "chrome" | "google chrome" => "chrome.exe",
        "edge" | "msedge" => "msedge.exe",
        _ => trimmed,
    };
    if let Some(path_var) = std::env::var_os("PATH") {
        let has_ext = Path::new(candidate).extension().is_some();
        let exts: &[&str] = if has_ext { &[""] } else { &[".exe", ".cmd", ".bat"] };
        for dir in std::env::split_paths(&path_var) {
            for ext in exts {
                let full = dir.join(format!("{candidate}{ext}"));
                if full.is_file() {
                    return Some((full.to_string_lossy().to_string(), false));
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ExplorerRequest {
    Folder(String),
    Select(String),
}

impl ExplorerRequest {
    fn kind(&self) -> &'static str {
        match self {
            ExplorerRequest::Folder(_) => "folder",
            ExplorerRequest::Select(_) => "select",
        }
    }

    fn path(&self) -> &str {
        match self {
            ExplorerRequest::Folder(path) | ExplorerRequest::Select(path) => path,
        }
    }

    fn parent(&self) -> Option<String> {
        match self {
            ExplorerRequest::Folder(_) => None,
            ExplorerRequest::Select(path) => Path::new(path)
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .map(|p| p.to_string_lossy().to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ShellWindowState {
    pub hwnd: isize,
    pub full_name: String,
    pub folder: String,
    pub selected: Vec<String>,
}

const EXPLORER_SHELL_VERIFY_TIMEOUT: Duration = Duration::from_millis(3500);

fn is_explorer_program(program: &str) -> bool {
    let name = Path::new(program.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    name.eq_ignore_ascii_case("explorer.exe") || name.eq_ignore_ascii_case("explorer")
}

fn parse_select_arg(arg: &str) -> Option<String> {
    let trimmed = arg.trim();
    if !trimmed
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("/select,"))
    {
        return None;
    }
    let rest = trimmed[8..].trim();
    let unquoted = rest
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(rest);
    if unquoted.is_empty() {
        None
    } else {
        Some(unquoted.to_string())
    }
}

pub(crate) fn parse_explorer_request(
    program: &str,
    args: &[String],
) -> Option<ExplorerRequest> {
    if !is_explorer_program(program) {
        return None;
    }
    if let Some(path) = args.iter().find_map(|arg| parse_select_arg(arg)) {
        return Some(ExplorerRequest::Select(path));
    }
    let folder = args
        .iter()
        .map(|arg| arg.trim())
        .find(|arg| !arg.is_empty() && !arg.starts_with('/'))?
        .trim_matches('"')
        .to_string();
    if folder.is_empty() {
        None
    } else {
        Some(ExplorerRequest::Folder(folder))
    }
}

pub(crate) fn explorer_select_argument(path: &str) -> Result<String, String> {
    if path.trim().is_empty() {
        return Err("empty_explorer_select_path".into());
    }
    if path.contains('"') || path.chars().any(|c| c.is_control()) {
        return Err("unsafe_explorer_select_path".into());
    }
    Ok(format!("/select,\"{path}\""))
}

fn build_explorer_command(
    program: &str,
    args: &[String],
) -> Result<std::process::Command, String> {
    if program.contains('\0') || program.chars().any(|c| c.is_control()) {
        return Err("invalid_explorer_program".into());
    }
    let mut cmd = std::process::Command::new(program);
    for arg in args {
        if arg.contains('\0') {
            return Err("invalid_explorer_argument".into());
        }
        if let Some(path) = parse_select_arg(arg) {
            let raw = explorer_select_argument(&path)?;
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.raw_arg(raw);
            }
            #[cfg(not(windows))]
            {
                let _ = raw;
                cmd.arg(arg);
            }
        } else {
            cmd.arg(arg);
        }
    }
    Ok(cmd)
}

pub(crate) fn shell_path_key(raw: &str) -> Option<String> {
    let cleaned = raw.trim().trim_matches('"').trim();
    if cleaned.is_empty() {
        return None;
    }
    let mut s = cleaned.replace('/', "\\");
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        s = format!(r"\\{rest}");
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        s = rest.to_string();
    }
    let s = s.trim_end_matches('\\');
    if s.is_empty() {
        return None;
    }
    Some(s.to_lowercase())
}

fn is_explorer_shell_window(window: &ShellWindowState) -> bool {
    Path::new(&window.full_name)
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case("explorer.exe"))
}

pub(crate) fn verify_explorer_shell_state(
    request: &ExplorerRequest,
    windows: &[ShellWindowState],
) -> Option<ShellWindowState> {
    match request {
        ExplorerRequest::Folder(path) => {
            let want = shell_path_key(path)?;
            windows
                .iter()
                .find(|window| {
                    is_explorer_shell_window(window)
                        && shell_path_key(&window.folder).as_deref() == Some(want.as_str())
                })
                .cloned()
        }
        ExplorerRequest::Select(path) => {
            let want_file = shell_path_key(path)?;
            let want_parent = shell_path_key(&request.parent()?)?;
            windows
                .iter()
                .find(|window| {
                    is_explorer_shell_window(window)
                        && shell_path_key(&window.folder).as_deref() == Some(want_parent.as_str())
                        && window.selected.iter().any(|selected| {
                            shell_path_key(selected).as_deref() == Some(want_file.as_str())
                        })
                })
                .cloned()
        }
    }
}

fn wait_for_explorer_state<F>(
    request: &ExplorerRequest,
    timeout: Duration,
    poll: Duration,
    mut query: F,
) -> Result<Option<ShellWindowState>, String>
where
    F: FnMut(&ExplorerRequest, Duration) -> Result<Vec<ShellWindowState>, String>,
{
    let deadline = std::time::Instant::now() + timeout;
    loop {
        let now = std::time::Instant::now();
        if now >= deadline {
            return Ok(None);
        }
        let remaining = deadline.saturating_duration_since(now);
        let windows = query(request, remaining)?;
        if let Some(matched) = verify_explorer_shell_state(request, &windows) {
            return Ok(Some(matched));
        }
        let now = std::time::Instant::now();
        if now >= deadline || deadline.saturating_duration_since(now) <= poll {
            return Ok(None);
        }
        std::thread::sleep(poll);
    }
}

#[cfg(windows)]
fn query_explorer_shell_windows(
    request: &ExplorerRequest,
    timeout: Duration,
) -> Result<Vec<ShellWindowState>, String> {
    use windows::core::Interface;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::System::Variant::VARIANT;
    use windows::Win32::UI::Shell::{
        Folder2, IShellFolderViewDual, IShellWindows, IWebBrowser2, ShellWindows,
    };

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }

    fn snapshot(select: bool) -> windows::core::Result<Vec<ShellWindowState>> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
            let _apartment = Apartment;
            let shell: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL)?;
            let mut windows = Vec::new();
            for index in 0..shell.Count()? {
                let item = (|| -> windows::core::Result<ShellWindowState> {
                    let browser: IWebBrowser2 = shell.Item(&VARIANT::from(index))?.cast()?;
                    let view: IShellFolderViewDual = browser.Document()?.cast()?;
                    let folder: Folder2 = view.Folder()?.cast()?;
                    let mut selected = Vec::new();
                    if select {
                        let items = view.SelectedItems()?;
                        for i in 0..items.Count()? {
                            selected.push(items.Item(&VARIANT::from(i))?.Path()?.to_string());
                        }
                    }
                    Ok(ShellWindowState {
                        hwnd: browser.HWND()?.0,
                        full_name: browser.FullName()?.to_string(),
                        folder: folder.Self_()?.Path()?.to_string(),
                        selected,
                    })
                })();
                if let Ok(window) = item {
                    windows.push(window);
                }
            }
            Ok(windows)
        }
    }

    let select = matches!(request, ExplorerRequest::Select(_));
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::Builder::new().name("live-shell-state".into()).spawn(move || {
        let _ = tx.send(snapshot(select).map_err(|e| format!("shell_state_unavailable: {e}")));
    }).map_err(|e| e.to_string())?;
    rx.recv_timeout(timeout).map_err(|_| "shell_state_query_timeout".to_string())?
}

#[cfg(not(windows))]
fn query_explorer_shell_windows(
    _request: &ExplorerRequest,
    _timeout: Duration,
) -> Result<Vec<ShellWindowState>, String> {
    Err("explorer_shell_verification_requires_windows".into())
}

fn verify_explorer_launch(
    request: ExplorerRequest,
    launched: &str,
    pid: u32,
    timeout: Duration,
) -> serde_json::Value {
    let started = std::time::Instant::now();
    let outcome = wait_for_explorer_state(
        &request,
        timeout,
        Duration::from_millis(45),
        query_explorer_shell_windows,
    );
    let elapsed_ms = started.elapsed().as_millis() as u64;
    let fg_after = get_foreground_window_info();
    let mut payload = serde_json::json!({
        "ok": false,
        "verified": false,
        "windowAppeared": false,
        "requestKind": request.kind(),
        "requestedPath": request.path(),
        "pid": pid,
        "launched": launched,
        "verification": "explorer_shell_state",
        "verificationMs": elapsed_ms,
        "foregroundTitle": fg_after.as_ref().map(|f| f.title.clone()),
        "foregroundProcess": fg_after.as_ref().map(|f| f.process.clone()),
    });
    if let Some(folder) = request.parent() {
        payload["requestedFolder"] = serde_json::json!(folder);
    }
    match outcome {
        Ok(Some(matched)) => {
            let matched_window = enumerate_app_windows(true)
                .into_iter()
                .find(|window| window.hwnd == matched.hwnd);
            let title = matched_window
                .as_ref()
                .map(|window| window.title.clone())
                .filter(|title| !title.is_empty())
                .or_else(|| {
                    Path::new(&matched.folder)
                        .file_name()
                        .and_then(|s| s.to_str())
                        .map(str::to_string)
                })
                .unwrap_or_else(|| matched.folder.clone());
            let process = matched_window
                .as_ref()
                .map(|window| window.process.clone())
                .filter(|process| !process.is_empty())
                .unwrap_or_else(|| "explorer".into());
            payload["ok"] = serde_json::json!(true);
            payload["verified"] = serde_json::json!(true);
            payload["windowAppeared"] = serde_json::json!(true);
            payload["matchedWindow"] = serde_json::json!(title);
            payload["matchedProcess"] = serde_json::json!(process);
            payload["matchedHwnd"] = serde_json::json!(matched.hwnd);
            payload["matchedFolder"] = serde_json::json!(matched.folder);
            if matches!(request, ExplorerRequest::Select(_)) {
                payload["selectedPaths"] = serde_json::json!(matched.selected);
            }
        }
        Ok(None) => {
            payload["error"] = serde_json::json!("explorer_shell_state_not_verified");
            payload["timeoutMs"] = serde_json::json!(timeout.as_millis() as u64);
            payload["verificationWarning"] = serde_json::json!(
                "Explorer folder/selection was not observed in Windows shell state before timeout."
            );
        }
        Err(e) => {
            payload["error"] = serde_json::json!("explorer_verification_failed");
            payload["detail"] = serde_json::json!(e);
        }
    }
    payload
}

/// Executes a safe or armed OsAction in Rust (strict allowlist mode).
pub fn execute(
    action: OsAction,
    app: &tauri::AppHandle,
    last_monitor: Option<&MonitorRect>,
) -> Result<serde_json::Value, LiveError> {
    execute_with_options(action, app, last_monitor, &ExecuteOptions::default())
}

/// Executes an OsAction in Rust. When `full_access` is true (user explicitly
/// enabled Full PC Control), `LaunchApp` may also open arbitrary installed
/// binaries on PATH, explicit executable paths, or `http(s)` URLs.
pub fn execute_with_access(
    action: OsAction,
    app: &tauri::AppHandle,
    last_monitor: Option<&MonitorRect>,
    full_access: bool,
) -> Result<serde_json::Value, LiveError> {
    execute_with_options(
        action,
        app,
        last_monitor,
        &ExecuteOptions {
            full_access,
            ..ExecuteOptions::default()
        },
    )
}

/// RAII self-occlusion guard (inspired by Opensky's `Visibility.park`):
/// if Tempo's overlay windows (`live-hud`, `live-annotate`) or unfocused `main`
/// window cover the target physical screen point, hides them briefly so the
/// click/scroll lands in the underlying app, then restores with `SW_SHOWNOACTIVATE`.
struct WindowParkGuard {
    parked_hwnds: Vec<Hwnd>,
}

fn user_took_control_value(reason: TakeoverReason) -> serde_json::Value {
    serde_json::json!({
        "ok": false,
        "error": "user_took_control",
        "reason": reason.as_str()
    })
}

fn emit_abort(
    app: &tauri::AppHandle,
    value: serde_json::Value,
    completed_steps: Option<usize>,
) -> serde_json::Value {
    let mut value = value;
    if let Some(completed) = completed_steps {
        value["completedSteps"] = serde_json::json!(completed);
    }
    super::flight_log::warn("takeover", "aborted", value.clone());
    let _ = app.emit("live://takeover", &value);
    value
}

impl WindowParkGuard {
    fn maybe_park(
        app: &tauri::AppHandle,
        enabled: bool,
        phys_x: i32,
        phys_y: i32,
        guard: Option<&TakeoverGuard>,
    ) -> Result<Self, TakeoverReason> {
        if !enabled {
            return Ok(Self {
                parked_hwnds: Vec::new(),
            });
        }
        if let Some(guard) = guard {
            guard.check(false)?;
        }
        // Skydive Auto-Dodge: smoothly glide `live-hud` away if the click lands under it.
        super::hud::dodge_hud_for_point(app, phys_x, phys_y);
        let mut parked_hwnds = Vec::new();
        for label in ["live-hud", "live-annotate", "main"] {
            let Some(win) = app.get_webview_window(label) else {
                continue;
            };
            if !win.is_visible().unwrap_or(false) {
                continue;
            }
            if label == "main" && win.is_focused().unwrap_or(false) {
                continue;
            }
            let Ok(hwnd_wrap) = win.hwnd() else {
                continue;
            };
            let hwnd = hwnd_wrap.0 as Hwnd;
            unsafe {
                let mut r = windows_sys::Win32::Foundation::RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect(hwnd, &mut r) == 0 {
                    continue;
                }
                if phys_x < r.left || phys_y < r.top || phys_x >= r.right || phys_y >= r.bottom {
                    continue;
                }
                windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(
                    hwnd,
                    windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE,
                );
            }
            parked_hwnds.push(hwnd);
        }
        if !parked_hwnds.is_empty() {
            if let Some(guard) = guard {
                if let Err(reason) = guard.wait(Duration::from_millis(35), false) {
                    for hwnd in parked_hwnds.drain(..) {
                        unsafe {
                            windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(
                                hwnd,
                                windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNOACTIVATE,
                            );
                        }
                    }
                    return Err(reason);
                }
            } else {
                std::thread::sleep(std::time::Duration::from_millis(35));
            }
        }
        Ok(Self { parked_hwnds })
    }
}

impl Drop for WindowParkGuard {
    fn drop(&mut self) {
        for hwnd in self.parked_hwnds.drain(..) {
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(
                    hwnd,
                    windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNOACTIVATE,
                );
            }
        }
    }
}

pub(super) fn grid_to_physical_pixel(x01k: i32, y01k: i32, rect: &MonitorRect) -> (i32, i32) {
    let fx = (x01k.clamp(0, 1000) as f64) / 1000.0;
    let fy = (y01k.clamp(0, 1000) as f64) / 1000.0;
    let px = (rect.x as f64 + fx * rect.w as f64).round() as i32;
    let py = (rect.y as f64 + fy * rect.h as f64).round() as i32;
    (px, py)
}

fn key_release_actions(actions: &[KeyAction]) -> Vec<KeyAction> {
    actions
        .iter()
        .rev()
        .filter_map(|action| match *action {
            KeyAction::KeyDown(vk) => Some(KeyAction::KeyUp(vk)),
            KeyAction::UnicodeDown(code) => Some(KeyAction::UnicodeUp(code)),
            _ => None,
        })
        .collect()
}

fn send_key_actions_cleanup(actions: &[KeyAction]) -> Result<(), String> {
    match send_key_actions(actions) {
        Ok(()) => Ok(()),
        Err(e) => {
            let releases = key_release_actions(actions);
            if !releases.is_empty() {
                let _ = send_key_actions(&releases);
            }
            Err(e)
        }
    }
}

pub(super) fn move_mouse_physical(
    target_px: i32,
    target_py: i32,
    opts: &ExecuteOptions,
    guard: &mut TakeoverGuard,
) -> Result<(), serde_json::Value> {
    let vd = get_virtual_desktop_bounds();
    if opts.smooth_mouse {
        let (start_x, start_y) = current_cursor_pos();
        const FRAMES: i32 = 14;
        for i in 1..=FRAMES {
            if let Err(reason) = guard.check(true) {
                return Err(user_took_control_value(reason));
            }
            let cur_x = start_x + ((target_px - start_x) * i) / FRAMES;
            let cur_y = start_y + ((target_py - start_y) * i) / FRAMES;
            let (nx, ny) = physical_pixel_to_sendinput(cur_x, cur_y, vd);
            let _ = send_mouse_move(nx, ny);
            guard.record_agent_cursor();
            if let Err(reason) = guard.wait(Duration::from_millis(10), true) {
                return Err(user_took_control_value(reason));
            }
        }
    } else {
        let (nx, ny) = physical_pixel_to_sendinput(target_px, target_py, vd);
        send_mouse_move(nx, ny).map_err(|e| {
            serde_json::json!({ "ok": false, "error": e.message })
        })?;
        guard.record_agent_cursor();
    }
    // Zero-drift verification: if Windows mixed-DPI virtual-desktop scaling
    // shifted `SendInput` even by > 1 px, pin the cursor directly via SetCursorPos.
    let (actual_x, actual_y) = current_cursor_pos();
    if (actual_x - target_px).abs() > 1 || (actual_y - target_py).abs() > 1 {
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::SetCursorPos(target_px, target_py);
        }
    }
    if let Err(reason) = guard.check(true) {
        return Err(user_took_control_value(reason));
    }
    if super::takeover::user_holds_any_modifier() {
        return Err(serde_json::json!({ "ok": false, "error": "user_holding_modifier" }));
    }
    guard.record_agent_cursor();
    Ok(())
}

/// Reads the Windows Token Integrity Level RID (e.g. `0x2000` Medium, `0x3000` High/Admin)
/// for a process handle. Returns `None` when inaccessible.
#[cfg(windows)]
fn handle_integrity_rid(proc_handle: windows_sys::Win32::Foundation::HANDLE) -> Option<u32> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::Security::{
        GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenIntegrityLevel,
        TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
    };
    use windows_sys::Win32::System::Threading::OpenProcessToken;

    unsafe {
        let mut token: windows_sys::Win32::Foundation::HANDLE = std::ptr::null_mut();
        if OpenProcessToken(proc_handle, TOKEN_QUERY, &mut token) == 0 || token.is_null() {
            return None;
        }
        let mut needed: u32 = 0;
        let _ = GetTokenInformation(token, TokenIntegrityLevel, std::ptr::null_mut(), 0, &mut needed);
        if needed == 0 || needed > 4096 {
            CloseHandle(token);
            return None;
        }
        let mut buf = vec![0u8; needed as usize];
        let ok = GetTokenInformation(
            token,
            TokenIntegrityLevel,
            buf.as_mut_ptr().cast(),
            needed,
            &mut needed,
        );
        CloseHandle(token);
        if ok == 0 {
            return None;
        }
        let tml = &*(buf.as_ptr() as *const TOKEN_MANDATORY_LABEL);
        if tml.Label.Sid.is_null() {
            return None;
        }
        let count_ptr = GetSidSubAuthorityCount(tml.Label.Sid);
        if count_ptr.is_null() || *count_ptr == 0 {
            return None;
        }
        let rid_ptr = GetSidSubAuthority(tml.Label.Sid, u32::from(*count_ptr - 1));
        if rid_ptr.is_null() {
            return None;
        }
        Some(*rid_ptr)
    }
}

/// Returns `true` when `pid` runs at a strictly higher Windows Integrity Level
/// than Tempo (e.g. Elevated/Administrator `0x3000` vs Medium `0x2000`), in which
/// case Windows UIPI will silently drop `SendInput` mouse/keyboard events.
#[cfg(windows)]
fn is_pid_uipi_elevated(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    if pid == 0 || pid == std::process::id() {
        return false;
    }
    unsafe {
        let Some(self_rid) = handle_integrity_rid(GetCurrentProcess()) else {
            return false;
        };
        let target = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if target.is_null() {
            return false;
        }
        let target_rid = handle_integrity_rid(target);
        CloseHandle(target);
        target_rid.is_some_and(|rid| rid > self_rid)
    }
}

/// Inspects the real Win32 window under physical screen point `(px, py)`:
/// 1. Detects Windows UIPI privilege mismatch (target runs as Administrator while
///    Tempo is non-elevated) and returns a clear error instead of a silent drop.
/// 2. If the target window is not foreground (and is not Tempo/desktop shell),
///    activates it briefly before clicking so `WM_MOUSEACTIVATE` / `MA_ACTIVATEANDEAT`
///    in Electron/Chromium/Win32 does not swallow the user's button click.
#[cfg(windows)]
pub(super) fn prepare_click_target_window(px: i32, py: i32) -> Result<bool, String> {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetAncestor, GetClassNameW, GetForegroundWindow,
        GetWindowThreadProcessId, SetForegroundWindow, WindowFromPoint, GA_ROOT,
    };

    unsafe {
        let hit = WindowFromPoint(POINT { x: px, y: py });
        if hit.is_null() {
            return Ok(false);
        }
        let root = {
            let r = GetAncestor(hit, GA_ROOT);
            if r.is_null() { hit } else { r }
        };
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(root, &mut pid);
        if pid == 0 || pid == std::process::id() {
            return Ok(false);
        }
        if is_pid_uipi_elevated(pid) {
            super::flight_log::error(
                "os",
                "uipi_elevated_blocked",
                serde_json::json!({ "px": px, "py": py, "pid": pid }),
            );
            return Err(
                "target_window_elevated_uipi: target application runs as Administrator; Windows UIPI blocks synthetic clicks from non-elevated Tempo".into(),
            );
        }
        let fg = GetForegroundWindow();
        if fg != root {
            let mut cls = [0u16; 96];
            let len = GetClassNameW(root, cls.as_mut_ptr(), cls.len() as i32);
            let class_name = String::from_utf16_lossy(&cls[..len.max(0) as usize]);
            if !matches!(
                class_name.as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            ) {
                super::flight_log::info(
                    "os",
                    "focus_before_click",
                    serde_json::json!({ "px": px, "py": py, "pid": pid, "class": class_name }),
                );
                // Use AttachThreadInput so Windows allows foreground transfer from
                // a non-foreground helper process (prevents Chromium/Electron from
                // swallowing the first click with MA_ACTIVATEANDEAT).
                let current_tid =
                    windows_sys::Win32::System::Threading::GetCurrentThreadId();
                let fg_tid = GetWindowThreadProcessId(fg, std::ptr::null_mut());
                let target_tid = GetWindowThreadProcessId(root, std::ptr::null_mut());
                if fg_tid != 0 && fg_tid != current_tid {
                    windows_sys::Win32::System::Threading::AttachThreadInput(
                        current_tid,
                        fg_tid,
                        1,
                    );
                }
                if target_tid != 0 && target_tid != current_tid && target_tid != fg_tid {
                    windows_sys::Win32::System::Threading::AttachThreadInput(
                        current_tid,
                        target_tid,
                        1,
                    );
                }
                let _ = BringWindowToTop(root);
                let _ = SetForegroundWindow(root);
                if target_tid != 0 && target_tid != current_tid && target_tid != fg_tid {
                    windows_sys::Win32::System::Threading::AttachThreadInput(
                        current_tid,
                        target_tid,
                        0,
                    );
                }
                if fg_tid != 0 && fg_tid != current_tid {
                    windows_sys::Win32::System::Threading::AttachThreadInput(
                        current_tid,
                        fg_tid,
                        0,
                    );
                }
                for _ in 0..4 {
                    if GetForegroundWindow() == root {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(15));
                }
                return Ok(true);
            }
        }
    }
    Ok(false)
}

#[cfg(not(windows))]
pub(super) fn prepare_click_target_window(_px: i32, _py: i32) -> Result<bool, String> {
    Ok(false)
}

fn move_mouse_grid(
    x: i32,
    y: i32,
    rect: &MonitorRect,
    opts: &ExecuteOptions,
    guard: &mut TakeoverGuard,
) -> Result<(), serde_json::Value> {
    let (target_px, target_py) = grid_to_physical_pixel(x, y, rect);
    move_mouse_physical(target_px, target_py, opts, guard)
}

/// Freefall `ADOPT_NEVER` guard: returns `true` for OS security, UAC, lock-screen,
/// or credential prompt windows where automated typing / key injection must be refused.
pub(crate) fn is_sensitive_typing_window(process: &str, title: &str) -> bool {
    let proc_norm = process
        .trim()
        .to_lowercase()
        .trim_end_matches(".exe")
        .to_string();
    if matches!(
        proc_norm.as_str(),
        "consent"
            | "credentialuibroker"
            | "lockapp"
            | "logonui"
            | "smartscreen"
            | "secinit"
            | "taskmgr"
            | "winlogon"
            | "werfaultsecure"
            | "1password"
            | "bitwarden"
            | "keepass"
            | "keepassxc"
            | "dashlane"
            | "lastpass"
            | "nordpass"
            | "protonpass"
            | "enpass"
    ) {
        return true;
    }

    let title_norm = title.trim().to_lowercase();
    if title_norm.is_empty() {
        return false;
    }
    const SENSITIVE_TITLES: &[&str] = &[
        "user account control",
        "контроль учетных записей",
        "контроль учётных записей",
        "windows security",
        "безопасность windows",
        "экран блокировки",
        "1password",
        "bitwarden",
        "keepass",
        "proton pass",
        "credential manager",
        "диспетчер учетных данных",
    ];
    SENSITIVE_TITLES.iter().any(|needle| title_norm.contains(needle))
}

#[cfg(windows)]
fn foreground_window_identity(hwnd: Hwnd) -> (String, String) {
    use windows_sys::Win32::UI::WindowsAndMessaging as wam;
    unsafe {
        let mut pid: u32 = 0;
        wam::GetWindowThreadProcessId(hwnd, &mut pid);
        let process = process_stem_for_pid(pid);
        let mut title_buf = [0u16; 512];
        let tlen = wam::GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
        let title = if tlen > 0 {
            String::from_utf16_lossy(&title_buf[..tlen as usize])
                .trim()
                .to_string()
        } else {
            String::new()
        };
        (process, title)
    }
}

fn check_foreground_sensitive(hwnd: Hwnd) -> Result<(), serde_json::Value> {
    #[cfg(windows)]
    {
        let (process, title) = foreground_window_identity(hwnd);
        if is_sensitive_typing_window(&process, &title) {
            return Err(serde_json::json!({
                "ok": false,
                "error": "sensitive_window_refused",
                "process": process,
                "title": title,
                "message": "Refused automated input into a protected OS security/credential window."
            }));
        }
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
    }
    Ok(())
}

/// RAII 1×1 physical cursor lock (`ClipCursor`) matching Opensky `Pointer.borrow()`
/// so hand jitter never shifts a click or wheel event onto an adjacent control.
/// Always releases `ClipCursor(null)` on drop, even on early return or panic.
#[cfg(windows)]
struct PointerPinGuard {
    pinned: bool,
}

#[cfg(windows)]
impl PointerPinGuard {
    fn pin(px: i32, py: i32) -> Self {
        use windows_sys::Win32::Foundation::RECT;
        use windows_sys::Win32::UI::WindowsAndMessaging::ClipCursor;
        let rect = RECT {
            left: px,
            top: py,
            right: px.saturating_add(1),
            bottom: py.saturating_add(1),
        };
        let pinned = unsafe { ClipCursor(&rect) != 0 };
        Self { pinned }
    }
}

#[cfg(windows)]
impl Drop for PointerPinGuard {
    fn drop(&mut self) {
        if self.pinned {
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::ClipCursor(std::ptr::null());
            }
        }
    }
}

#[cfg(not(windows))]
struct PointerPinGuard;

#[cfg(not(windows))]
impl PointerPinGuard {
    fn pin(_px: i32, _py: i32) -> Self {
        Self
    }
}

/// Checks whether `hwnd` belongs to an elevated (Administrator) process that
/// would silently drop synthetic `SendInput` events via Windows UIPI.
fn check_foreground_uipi(hwnd: Hwnd) -> Result<(), serde_json::Value> {
    #[cfg(windows)]
    {
        let mut pid: u32 = 0;
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(hwnd, &mut pid);
        }
        if is_pid_uipi_elevated(pid) {
            super::flight_log::error(
                "os",
                "uipi_elevated_blocked",
                serde_json::json!({ "pid": pid, "context": "keyboard_or_scroll" }),
            );
            return Err(serde_json::json!({
                "ok": false,
                "error": "target_window_elevated_uipi",
                "message": "Target window runs as Administrator; Windows UIPI blocks synthetic input from non-elevated Tempo."
            }));
        }
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
    }
    Ok(())
}

/// True when the active window is a browser/Electron/chat surface where a raw
/// Enter (`\n`) submits a form or sends a message, so newlines inside typed text
/// must be translated to `Shift+Enter` (Opensky `native.js:240-245` parity).
#[cfg(windows)]
fn is_browser_newline_target(hwnd: Hwnd) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetGUIThreadInfo, GetWindowThreadProcessId, GUITHREADINFO,
    };
    unsafe {
        let mut pid: u32 = 0;
        let tid = GetWindowThreadProcessId(hwnd, &mut pid);
        let mut info: GUITHREADINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
        let focus_hwnd = if tid != 0 && GetGUIThreadInfo(tid, &mut info) != 0 && !info.hwndFocus.is_null() {
            info.hwndFocus
        } else {
            hwnd
        };
        let mut cls = [0u16; 96];
        let len = GetClassNameW(focus_hwnd, cls.as_mut_ptr(), cls.len() as i32);
        let class_name = String::from_utf16_lossy(&cls[..len.max(0) as usize]);
        if class_name.starts_with("Chrome_") || class_name.starts_with("Mozilla") {
            return true;
        }
        let proc = process_stem_for_pid(pid).to_ascii_lowercase();
        matches!(
            proc.as_str(),
            "chrome" | "msedge" | "firefox" | "brave" | "opera" | "vivaldi" | "arc"
                | "slack" | "discord" | "telegram" | "teams" | "ms-teams" | "whatsapp"
        )
    }
}

#[cfg(not(windows))]
fn is_browser_newline_target(_hwnd: Hwnd) -> bool {
    false
}

/// True when the active window is Windows Notepad (Win11 Notepad drops/repeats
/// `VK_PACKET` unless paced at >=15ms per code point — Opensky `native.js` parity).
#[cfg(windows)]
fn is_notepad_hwnd(hwnd: Hwnd) -> bool {
    let mut pid: u32 = 0;
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(hwnd, &mut pid);
    }
    process_stem_for_pid(pid).eq_ignore_ascii_case("notepad")
}

#[cfg(not(windows))]
fn is_notepad_hwnd(_hwnd: Hwnd) -> bool {
    false
}

/// Returns `false` if the user's clipboard currently holds non-text rich data
/// (images, bitmaps, or copied files) that a text-only backup/restore would destroy.
#[cfg(windows)]
fn is_clipboard_safe_to_borrow() -> bool {
    use windows_sys::Win32::System::DataExchange::IsClipboardFormatAvailable;
    const CF_BITMAP: u32 = 2;
    const CF_DIB: u32 = 8;
    const CF_HDROP: u32 = 15;
    const CF_DIBV5: u32 = 17;
    unsafe {
        IsClipboardFormatAvailable(CF_BITMAP) == 0
            && IsClipboardFormatAvailable(CF_DIB) == 0
            && IsClipboardFormatAvailable(CF_DIBV5) == 0
            && IsClipboardFormatAvailable(CF_HDROP) == 0
    }
}

#[cfg(not(windows))]
fn is_clipboard_safe_to_borrow() -> bool {
    true
}

/// Use clipboard paste ONLY for very long single-line text blocks (>160 chars)
/// so normal typing (including Russian/Unicode and multiline text) uses safe
/// per-codepoint `KEYEVENTF_UNICODE` without ever touching the user's clipboard.
pub(crate) fn should_use_clipboard_paste(text: &str) -> bool {
    text.chars().count() > 160 && !text.contains(['\n', '\r'])
}

pub(crate) fn paste_method_for_window(kind: WindowKind) -> PasteMethod {
    match kind {
        WindowKind::Mintty | WindowKind::PuTTY | WindowKind::Console => PasteMethod::ShiftInsert,
        WindowKind::Other
        | WindowKind::WindowsTerminal
        | WindowKind::VsCodeTerminal
        | WindowKind::BrowserShell
        | WindowKind::RunDialog => PasteMethod::CtrlV,
    }
}

fn try_clipboard_paste(
    text: &str,
    initial_fg: Hwnd,
    guard: &mut TakeoverGuard,
    check_target: &impl Fn() -> bool,
) -> Result<bool, serde_json::Value> {
    if !is_clipboard_safe_to_borrow() {
        return Ok(false);
    }
    let fg_kind = get_foreground_window_info().map(|fg| fg.kind).unwrap_or(WindowKind::Other);
    if fg_kind == WindowKind::Console {
        // Default cmd.exe/conhost ignores Shift+Insert; fall back to KEYEVENTF_UNICODE.
        return Ok(false);
    }
    if let Err(reason) = guard.check(true) {
        return Err(user_took_control_value(reason));
    }
    if super::takeover::user_holds_any_modifier() {
        return Err(serde_json::json!({ "ok": false, "error": "user_holding_modifier" }));
    }
    let current_fg =
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    if current_fg != initial_fg || !check_target() {
        return Err(serde_json::json!({ "ok": false, "error": "focus_changed" }));
    }

    let method = paste_method_for_window(fg_kind);
    let saved_clipboard = dictation::get_clipboard_text();
    if dictation::set_clipboard_text(text).is_err() {
        return Ok(false);
    }
    let seq_after_set = dictation::clipboard_sequence_number();
    let restore_now = |saved: Option<String>| {
        if let Some(prev) = saved {
            if dictation::should_restore_clipboard(
                seq_after_set,
                dictation::clipboard_sequence_number(),
            ) {
                let _ = dictation::set_clipboard_text(&prev);
            }
        }
    };

    if let Err(reason) = guard.wait(Duration::from_millis(25), false) {
        restore_now(saved_clipboard);
        return Err(user_took_control_value(reason));
    }
    let current_fg =
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    if current_fg != initial_fg || !check_target() {
        restore_now(saved_clipboard);
        return Err(serde_json::json!({ "ok": false, "error": "focus_changed" }));
    }
    if let Err(reason) = guard.check(true) {
        restore_now(saved_clipboard);
        return Err(user_took_control_value(reason));
    }

    let paste_seq = build_paste_chord(method);
    if let Err(e) = send_key_actions_cleanup(&paste_seq) {
        restore_now(saved_clipboard);
        return Err(serde_json::json!({
            "ok": false,
            "error": format!("SendInput failed: {e}")
        }));
    }

    // Give Electron/Chromium time to consume WM_PASTE before post-action UIA/pixel checks.
    let _ = guard.wait(Duration::from_millis(80), false);

    if let Some(prev) = saved_clipboard {
        let restore_delay = dictation::clipboard_restore_delay_ms(350);
        let _ = std::thread::Builder::new()
            .name("tempo-clipboard-restore".into())
            .spawn(move || {
                std::thread::sleep(Duration::from_millis(restore_delay));
                if dictation::should_restore_clipboard(
                    seq_after_set,
                    dictation::clipboard_sequence_number(),
                ) {
                    let _ = dictation::set_clipboard_text(&prev);
                }
            });
    }
    Ok(true)
}

pub(super) fn type_text_chunked(
    text: &str,
    guard: &mut TakeoverGuard,
    check_target: impl Fn() -> bool,
) -> Result<(), serde_json::Value> {
    let initial_fg =
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    if initial_fg.is_null() {
        return Err(serde_json::json!({ "ok": false, "error": "no_foreground_window" }));
    }
    check_foreground_sensitive(initial_fg)?;
    check_foreground_uipi(initial_fg)?;

    if should_use_clipboard_paste(text) && try_clipboard_paste(text, initial_fg, guard, &check_target)? {
        return Ok(());
    }

    // Freefall `modifier_guard`: refuse to inject text while the human physically holds Ctrl/Shift/Alt/Win
    if super::takeover::user_holds_any_modifier() {
        return Err(serde_json::json!({ "ok": false, "error": "user_holding_modifier" }));
    }

    // Opensky + Freefall Windows `typeWindowsText` parity: normalize CRLF -> LF,
    // send one Unicode code point at a time (keeping surrogate pairs intact),
    // translate `\t` -> VK_TAB and `\n` -> Shift+Enter in browsers/chats, pace
    // Win11 Notepad / RichEdit at 15ms (prevents char loss/duplication), and
    // verify foreground + takeover + held modifiers before every character.
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let browser_newlines = is_browser_newline_target(initial_fg);
    let pace_ms: u64 = if is_notepad_hwnd(initial_fg) { 15 } else { 4 };
    let chars: Vec<char> = normalized.chars().collect();
    let total = chars.len();
    for (idx, ch) in chars.into_iter().enumerate() {
        if let Err(reason) = guard.check(idx == 0) {
            return Err(user_took_control_value(reason));
        }
        if idx > 0 && super::takeover::user_holds_any_modifier() {
            return Err(serde_json::json!({ "ok": false, "error": "user_holding_modifier" }));
        }
        let current_fg =
            unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
        if current_fg != initial_fg || !check_target() {
            return Err(serde_json::json!({ "ok": false, "error": "focus_changed" }));
        }
        let seq = if ch == '\n' {
            if browser_newlines {
                vec![
                    KeyAction::KeyDown(dictation::VK_SHIFT),
                    KeyAction::KeyDown(VK_RETURN),
                    KeyAction::KeyUp(VK_RETURN),
                    KeyAction::KeyUp(dictation::VK_SHIFT),
                ]
            } else {
                vec![KeyAction::KeyDown(VK_RETURN), KeyAction::KeyUp(VK_RETURN)]
            }
        } else if ch == '\t' {
            vec![KeyAction::KeyDown(9), KeyAction::KeyUp(9)]
        } else {
            let mut buf = [0u16; 2];
            let units = ch.encode_utf16(&mut buf);
            let mut v = Vec::with_capacity(units.len() * 2);
            for &cu in units.iter() {
                v.push(KeyAction::UnicodeDown(cu));
                v.push(KeyAction::UnicodeUp(cu));
            }
            v
        };
        send_key_actions_cleanup(&seq).map_err(|e| {
            serde_json::json!({ "ok": false, "error": format!("SendInput failed: {e}") })
        })?;
        if idx + 1 < total {
            if let Err(reason) = guard.wait(Duration::from_millis(pace_ms), false) {
                return Err(user_took_control_value(reason));
            }
        }
    }
    Ok(())
}

pub(super) fn press_keys_native(
    keys: &[String],
    guard: &TakeoverGuard,
) -> Result<(), serde_json::Value> {
    if is_chord_denylisted(keys) {
        return Err(serde_json::json!({ "ok": false, "error": "chord_not_allowed" }));
    }
    if let Err(reason) = guard.check(true) {
        return Err(user_took_control_value(reason));
    }
    if super::takeover::user_holds_any_modifier() {
        return Err(serde_json::json!({ "ok": false, "error": "user_holding_modifier" }));
    }
    let initial_fg =
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    if initial_fg.is_null() {
        return Err(serde_json::json!({ "ok": false, "error": "no_foreground_window" }));
    }
    check_foreground_sensitive(initial_fg)?;
    check_foreground_uipi(initial_fg)?;

    let mut vk_codes = Vec::with_capacity(keys.len());
    for k in keys {
        match map_key_to_vk(k) {
            Ok(vk) => vk_codes.push(vk),
            Err(_) => {
                return Err(serde_json::json!({ "ok": false, "error": "unknown_key" }));
            }
        }
    }

    let current_fg =
        unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
    if current_fg != initial_fg {
        return Err(serde_json::json!({ "ok": false, "error": "focus_changed" }));
    }
    if let Err(reason) = guard.check(true) {
        return Err(user_took_control_value(reason));
    }
    if super::takeover::user_holds_any_modifier() {
        return Err(serde_json::json!({ "ok": false, "error": "user_holding_modifier" }));
    }

    let downs: Vec<KeyAction> = vk_codes.iter().copied().map(KeyAction::KeyDown).collect();
    let ups: Vec<KeyAction> = vk_codes
        .iter()
        .rev()
        .copied()
        .map(KeyAction::KeyUp)
        .collect();

    if let Err(e) = send_key_actions(&downs) {
        let _ = send_key_actions(&ups);
        return Err(serde_json::json!({
            "ok": false,
            "error": format!("SendInput failed: {e}")
        }));
    }
    if let Err(reason) = guard.check(false) {
        let _ = send_key_actions(&ups);
        return Err(user_took_control_value(reason));
    }
    if let Err(e) = send_key_actions(&ups) {
        let _ = send_key_actions(&ups);
        return Err(serde_json::json!({
            "ok": false,
            "error": format!("SendInput failed: {e}")
        }));
    }
    Ok(())
}

/// Full-featured OS action executor honoring takeover guard, smooth mouse,
/// window parking, batching, annotations, and region copy.
pub fn execute_with_options(
    action: OsAction,
    app: &tauri::AppHandle,
    last_monitor: Option<&MonitorRect>,
    opts: &ExecuteOptions,
) -> Result<serde_json::Value, LiveError> {
    let manager = app.state::<super::LiveManager>();
    let epoch = if opts.epoch.is_some() {
        opts.expected_epoch
    } else {
        manager.gui_epoch.load(std::sync::atomic::Ordering::SeqCst)
    };
    let _lease = match manager.acquire_desktop(epoch) {
        Ok(guard) => guard,
        Err(error) => return Ok(serde_json::json!({"ok":false,"error":error,"verification":"failed","verificationReason":error})),
    };
    let mut dedup_sig: Option<String> = None;
    if !opts.skip_dedup && !is_dedup_exempt_action(&action) {
        use super::takeover::DedupVerdict;
        use std::hash::{DefaultHasher, Hash, Hasher};
        let mut hash = DefaultHasher::new();
        format!("{action:?}").hash(&mut hash);
        let sig = hash.finish().to_string();
        let verdict = manager.action_dedup.lock().unwrap()
            .check_and_record(&sig, std::time::Instant::now());
        let error = match verdict {
            DedupVerdict::Allow => None,
            DedupVerdict::SkipDuplicate => Some("duplicate_action"),
            DedupVerdict::PauseLoop => Some("repeated_action_paused"),
        };
        if let Some(error) = error {
            return Ok(serde_json::json!({"ok":false,"skipped":true,"error":error,"verification":"failed","verificationReason":error}));
        }
        dedup_sig = Some(sig);
    }
    let expectation = super::verify::Expectation::before(&action, app, last_monitor);
    let mut result = execute_inner(action, app, last_monitor, opts)?;
    if matches!(result["reason"].as_str(), Some("user_moved_mouse" | "user_pressed_key" | "escape_pressed")) {
        // Cancel only the in-flight GUI batch; keep voice listening active instead of pausing the session.
        manager.gui_epoch.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
    expectation.check(&mut result);
    if result.get("ok").and_then(|v| v.as_bool()) != Some(true) {
        if let Some(ref sig) = dedup_sig {
            manager.action_dedup.lock().unwrap().forget(sig);
        }
    }
    Ok(result)
}

/// Actions that are naturally repeated in short succession (e.g. pressing Enter,
/// BackSpace, or arrow keys twice, typing successive lines, or scrolling) must
/// not be blocked by `ActionDeduplicator`.
pub(super) fn is_dedup_exempt_action(action: &OsAction) -> bool {
    match action {
        OsAction::Wait { .. }
        | OsAction::LookAtScreen { .. }
        | OsAction::Annotate { .. }
        | OsAction::CopyRegion { .. }
        | OsAction::Scroll { .. }
        | OsAction::TypeText { .. } => true,
        OsAction::PressKeys { keys } => {
            keys.len() == 1
                && matches!(
                    keys[0].to_ascii_uppercase().as_str(),
                    "RETURN"
                        | "ENTER"
                        | "TAB"
                        | "BACKSPACE"
                        | "BACK"
                        | "DELETE"
                        | "DEL"
                        | "SPACE"
                        | "UP"
                        | "DOWN"
                        | "LEFT"
                        | "RIGHT"
                        | "PAGEUP"
                        | "PAGEDOWN"
                        | "HOME"
                        | "END"
                        | "ESCAPE"
                        | "ESC"
                )
        }
        _ => false,
    }
}

fn interactive_terminal(stem: &str) -> bool {
    matches!(stem, "powershell" | "cmd" | "pwsh")
}

fn launch_process(path: &str, args: &[String], stem: &str) -> std::io::Result<std::process::Child> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::{CREATE_NEW_CONSOLE, CREATE_NO_WINDOW};
    let mut cmd = std::process::Command::new(path);
    cmd.args(args);
    // Freefall launch hygiene: never leak model/provider API keys into spawned desktop apps
    for secret_var in [
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "OPENROUTER_API_KEY",
        "DEEPSEEK_API_KEY",
        "GROQ_API_KEY",
        "XAI_API_KEY",
    ] {
        cmd.env_remove(secret_var);
    }
    if interactive_terminal(stem) {
        cmd.creation_flags(CREATE_NEW_CONSOLE);
        if args.is_empty() && matches!(stem, "powershell" | "pwsh") {
            cmd.args(["-NoExit", "-Command", "$Host.UI.RawUI.WindowTitle = 'PowerShell - ' + $PID"]);
        }
    } else if stem != "wt" {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.spawn()
}

fn launched_window(w: &WindowCandidate, pid: u32, stem: &str, fresh: bool) -> bool {
    if !w.is_taskbar || !w.visible || w.cloaked {
        return false;
    }
    let mut owner = 0;
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(w.hwnd as Hwnd, &mut owner);
    }
    if owner == pid {
        return true;
    }
    let process = w.process.to_ascii_lowercase();
    let title = w.title.to_ascii_lowercase();
    let host = matches!(process.as_str(), "windowsterminal" | "conhost" | "openconsole");
    if matches!(stem, "powershell" | "pwsh") && host {
        if fresh || w.title.ends_with(&format!("PowerShell - {pid}")) {
            return true;
        }
        return process == "windowsterminal" && (title.contains("powershell") || title.contains("pwsh"));
    }
    if stem == "wt" && host {
        return process == "windowsterminal";
    }
    if stem == "cmd" && host {
        return fresh || title.contains("cmd") || title.contains("command prompt");
    }
    fresh && (w.process.eq_ignore_ascii_case(stem) || host)
}

fn execute_inner(
    action: OsAction,
    app: &tauri::AppHandle,
    last_monitor: Option<&MonitorRect>,
    opts: &ExecuteOptions,
) -> Result<serde_json::Value, LiveError> {
    let full_access = opts.full_access;
    if epoch_stale(&opts.epoch, opts.expected_epoch) {
        let mut err = user_took_control_value(TakeoverReason::Cancelled);
        if matches!(action, OsAction::GuiBatch { .. }) {
            err["completedSteps"] = serde_json::json!(0);
        }
        let _ = app.emit("live://takeover", &err);
        return Ok(err);
    }
    match action {
        OsAction::LaunchApp { name, args } => {
            let allowlist = load_allowlist(app);
            let mut allowed_keys: Vec<String> = allowlist.keys().cloned().collect();
            allowed_keys.sort();

            let (target_path, open_via_explorer) = if let Some(p) = resolve_app_target(&allowlist, &name) {
                let is_shortcut = Path::new(&p)
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("lnk"));
                (p, is_shortcut)
            } else if is_safe_app_uri(&name) {
                (name.trim().to_string(), true)
            } else if full_access {
                match resolve_full_access_launch(&name) {
                    Some(pair) => pair,
                    None => {
                        return Ok(serde_json::json!({
                            "ok": false,
                            "error": "app_not_found",
                            "requested": name,
                            "hint": "Use os_list_apps, os_list_clis, or os_shell with powershell."
                        }));
                    }
                }
            } else {
                return Ok(serde_json::json!({
                    "ok": false,
                    "error": "app_not_allowed",
                    "allowed": allowed_keys
                }));
            };

            const CREATE_NO_WINDOW: u32 = 0x08000000;
            use std::collections::HashSet;
            use std::os::windows::process::CommandExt;

            let is_explorer_target = is_explorer_program(&target_path);
            let explorer_request = if is_explorer_target {
                parse_explorer_request(&target_path, &args)
            } else {
                None
            };
            let mut explorer_command = if !open_via_explorer && is_explorer_target {
                match build_explorer_command(&target_path, &args) {
                    Ok(mut cmd) => {
                        cmd.creation_flags(CREATE_NO_WINDOW);
                        Some(cmd)
                    }
                    Err(e) => {
                        return Ok(serde_json::json!({
                            "ok": false,
                            "verified": false,
                            "error": "invalid_explorer_path",
                            "detail": e,
                            "launched": target_path
                        }));
                    }
                }
            } else {
                None
            };

            let before_hwnds: HashSet<isize> = enumerate_app_windows(true)
                .into_iter()
                .map(|w| w.hwnd)
                .collect();
            let before_fg_hwnd = get_foreground_window_info().map(|f| f.hwnd);
            let target_stem = Path::new(&target_path)
                .file_stem()
                .and_then(|s| s.to_str())
                .map(|s| s.to_lowercase())
                .unwrap_or_default();

            let mut child = if open_via_explorer {
                // Explorer opens .lnk shortcuts and http(s) URLs directly with zero shell parsing.
                std::process::Command::new("explorer.exe")
                    .arg(&target_path)
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
            } else if let Some(cmd) = explorer_command.as_mut() {
                cmd.spawn()
            } else {
                launch_process(&target_path, &args, &target_stem)
            }
            .map_err(|e| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("Failed to spawn {target_path}: {e}"),
            })?;

            let pid = child.id();
            if let Some(request) = explorer_request {
                let mut outcome = verify_explorer_launch(
                    request,
                    &target_path,
                    pid,
                    EXPLORER_SHELL_VERIFY_TIMEOUT,
                );
                if let Ok(Some(status)) = child.try_wait() {
                    outcome["exitCode"] = serde_json::json!(status.code().unwrap_or(-1));
                }
                return Ok(outcome);
            }
            let mut matched_window: Option<String> = None;
            let terminal = interactive_terminal(&target_stem);
            for _ in 0..if terminal { 40 } else { 10 } {
                if epoch_stale(&opts.epoch, opts.expected_epoch) {
                    return Ok(user_took_control_value(TakeoverReason::Cancelled));
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
                if !open_via_explorer && !is_explorer_target {
                    if let Ok(Some(status)) = child.try_wait() {
                        if !status.success() {
                            return Ok(serde_json::json!({
                                "ok": false,
                                "verified": false,
                                "error": "process_exited_early",
                                "exitCode": status.code().unwrap_or(-1),
                                "pid": pid,
                                "launched": target_path
                            }));
                        }
                    }
                }
                let after_windows = enumerate_app_windows(true);
                if let Some(new_win) = after_windows
                    .iter()
                    .find(|w| {
                        launched_window(w, pid, &target_stem, !before_hwnds.contains(&w.hwnd))
                    })
                {
                    if terminal {
                        focus_window_native(new_win.hwnd as Hwnd);
                    }
                    matched_window = Some(if new_win.title.is_empty() {
                        new_win.process.clone()
                    } else {
                        new_win.title.clone()
                    });
                    break;
                }
                if let Some(fg) = get_foreground_window_info() {
                    let fg_changed = before_fg_hwnd != Some(fg.hwnd);
                    let stem_matches = !target_stem.is_empty()
                        && fg.process.to_lowercase().contains(&target_stem);
                    if !terminal && fg_changed && stem_matches {
                        matched_window = Some(fg.title);
                        break;
                    }
                }
            }

            let window_appeared = matched_window.is_some();
            if terminal && !window_appeared {
                return Ok(serde_json::json!({
                    "ok": false, "verified": false, "error": "terminal_window_not_verified",
                    "pid": pid, "launched": target_path,
                    "hint": "Проверь открытые окна. Не запускай второй экземпляр автоматически."
                }));
            }
            let fg_after = get_foreground_window_info();
            let mut res = serde_json::json!({
                "ok": true,
                "verified": window_appeared,
                "windowAppeared": window_appeared,
                "verification": "window",
                "pid": pid,
                "launched": target_path,
                "matchedWindow": matched_window,
                "foregroundTitle": fg_after.as_ref().map(|f| f.title.clone()),
                "foregroundProcess": fg_after.as_ref().map(|f| f.process.clone()),
            });
            if !window_appeared {
                res["verificationWarning"] = serde_json::json!(
                    "Process spawned, but no new visible window was detected within 1s. Verify with os_get_context or os_ui_tree before telling the user it opened."
                );
            }
            Ok(res)
        }

        OsAction::FocusWindow { title } => {
            let target_hwnd = resolve_window_hwnd_for_action(app, &title, None);
            match target_hwnd {
                Some(hwnd) => {
                    focus_window_native(hwnd);
                    // The OS can refuse SetForegroundWindow (focus-stealing
                    // rules): verify the target actually became foreground
                    // instead of reporting success unconditionally.
                    let fg = unsafe {
                        windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow()
                    };
                    if fg == hwnd {
                        Ok(serde_json::json!({ "ok": true }))
                    } else {
                        Ok(serde_json::json!({ "ok": false, "error": "focus_refused" }))
                    }
                }
                None => {
                    let available: Vec<String> = list_open_windows().into_iter().take(20).collect();
                    Ok(serde_json::json!({
                        "ok": false,
                        "error": "window_not_found",
                        "requested": title,
                        "available": available
                    }))
                }
            }
        }

        OsAction::WindowAction { title, action } => {
            let prefer_minimized = match action {
                WindowAction::Restore => Some(true),
                WindowAction::Minimize => Some(false),
                _ => None,
            };
            let hwnd = match resolve_window_hwnd_for_action(app, &title, prefer_minimized) {
                Some(h) => h,
                None => {
                    let available: Vec<String> = list_open_windows().into_iter().take(20).collect();
                    return Ok(serde_json::json!({
                        "ok": false,
                        "error": "window_not_found",
                        "requested": title,
                        "available": available
                    }));
                }
            };
            Ok(apply_window_action(hwnd, action)) // verified state, see fn
        }

        OsAction::TypeText { text } => {
            let mut guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            match type_text_chunked(&text, &mut guard, || true) {
                Ok(()) => Ok(serde_json::json!({ "ok": true })),
                Err(err_val) => {
                    if err_val.get("error").and_then(|v| v.as_str()) == Some("user_took_control") {
                        let _ = app.emit("live://takeover", &err_val);
                    }
                    Ok(err_val)
                }
            }
        }

        OsAction::PressKeys { keys } => {
            let guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            match press_keys_native(&keys, &guard) {
                Ok(()) => Ok(serde_json::json!({ "ok": true })),
                Err(err_val) => {
                    if err_val.get("error").and_then(|v| v.as_str()) == Some("user_took_control") {
                        let _ = app.emit("live://takeover", &err_val);
                    }
                    Ok(err_val)
                }
            }
        }

        OsAction::Click {
            x,
            y,
            button,
            count,
        } => {
            let rect = match last_monitor {
                Some(r) => r,
                None => {
                    return Ok(serde_json::json!({ "ok": false, "error": "vision_required" }));
                }
            };
            let mut guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            if let Err(reason) = guard.check(true) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            let (px, py) = grid_to_physical_pixel(x, y, rect);
            let _park = match WindowParkGuard::maybe_park(
                app,
                opts.park_window_on_click,
                px,
                py,
                Some(&guard),
            ) {
                Ok(park) => park,
                Err(reason) => {
                    return Ok(emit_abort(
                        app,
                        user_took_control_value(reason),
                        None,
                    ))
                }
            };
            if let Err(err) = prepare_click_target_window(px, py) {
                return Ok(serde_json::json!({ "ok": false, "error": err }));
            }
            super::annotate::emit_cursor_presence(app, Some(rect), x, y, "target", Some("Tempo"));
            if let Err(err_val) = move_mouse_grid(x, y, rect, opts, &mut guard) {
                return Ok(emit_abort(app, err_val, None));
            }
            if let Err(reason) = guard.wait(Duration::from_millis(25), true) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            let clicks = count.clamp(1, 3);
            match send_click_at_cursor_guarded(button, clicks, &guard, true)? {
                ClickOutcome::Sent => {}
                ClickOutcome::Aborted(reason) => {
                    return Ok(emit_abort(
                        app,
                        user_took_control_value(reason),
                        None,
                    ))
                }
            }
            super::annotate::emit_cursor_presence(
                app,
                Some(rect),
                x,
                y,
                if clicks >= 2 { "double_click" } else { "click" },
                None,
            );
            Ok(serde_json::json!({ "ok": true, "count": clicks, "phys": [px, py] }))
        }

        OsAction::DragPhysical {
            x1,
            y1,
            x2,
            y2,
            button,
        } => {
            let mut guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            if let Err(reason) = guard.check(true) {
                return Ok(emit_abort(app, user_took_control_value(reason), None));
            }
            let _park = match WindowParkGuard::maybe_park(
                app,
                opts.park_window_on_click,
                x1,
                y1,
                Some(&guard),
            ) {
                Ok(park) => park,
                Err(reason) => return Ok(emit_abort(app, user_took_control_value(reason), None)),
            };
            if let Err(err) = prepare_click_target_window(x1, y1) {
                return Ok(serde_json::json!({ "ok": false, "error": err }));
            }
            if let Err(err_val) = move_mouse_physical(x1, y1, opts, &mut guard) {
                return Ok(emit_abort(app, err_val, None));
            }
            std::thread::sleep(Duration::from_millis(25));

            use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
                SendInput, INPUT, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_MIDDLEDOWN,
                MOUSEEVENTF_RIGHTDOWN, MOUSEINPUT,
            };
            let down_flag = match button {
                Button::Left => MOUSEEVENTF_LEFTDOWN,
                Button::Right => MOUSEEVENTF_RIGHTDOWN,
                Button::Middle => MOUSEEVENTF_MIDDLEDOWN,
            };
            let mut down_in: INPUT = unsafe { std::mem::zeroed() };
            down_in.r#type = INPUT_MOUSE;
            down_in.Anonymous.mi = MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: 0,
                dwFlags: down_flag,
                time: 0,
                dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
            };
            let sent = unsafe { SendInput(1, &down_in, std::mem::size_of::<INPUT>() as i32) };
            if sent != 1 {
                release_mouse_button(button);
                return Ok(serde_json::json!({ "ok": false, "error": "drag_mouse_down_failed" }));
            }

            // Hold briefly so drag sources arm, then interpolate smoothly to (x2, y2).
            std::thread::sleep(Duration::from_millis(55));
            let vd = get_virtual_desktop_bounds();
            const DRAG_STEPS: i32 = 12;
            for step in 1..=DRAG_STEPS {
                if let Err(reason) = guard.check(true) {
                    release_mouse_button(button);
                    return Ok(emit_abort(app, user_took_control_value(reason), None));
                }
                let cx = x1 + ((x2 - x1) * step) / DRAG_STEPS;
                let cy = y1 + ((y2 - y1) * step) / DRAG_STEPS;
                let (nx, ny) = physical_pixel_to_sendinput(cx, cy, vd);
                let _ = send_mouse_move(nx, ny);
                guard.record_agent_cursor();
                std::thread::sleep(Duration::from_millis(16));
            }
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::SetCursorPos(x2, y2);
            }
            std::thread::sleep(Duration::from_millis(40));
            release_mouse_button(button);
            guard.record_agent_cursor();
            Ok(serde_json::json!({ "ok": true, "from": [x1, y1], "to": [x2, y2] }))
        }

        OsAction::HoverPhysical {
            px,
            py,
            grid_x,
            grid_y,
        } => {
            let mut guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            if let Err(reason) = guard.check(true) {
                return Ok(emit_abort(app, user_took_control_value(reason), None));
            }
            if let Err(err_val) = move_mouse_physical(px, py, opts, &mut guard) {
                return Ok(emit_abort(app, err_val, None));
            }
            std::thread::sleep(Duration::from_millis(180));
            super::annotate::emit_cursor_presence(app, last_monitor, grid_x, grid_y, "hover", None);
            Ok(serde_json::json!({ "ok": true, "phys": [px, py] }))
        }

        OsAction::ClickPhysical {
            px,
            py,
            grid_x,
            grid_y,
            button,
            count,
        } => {
            let mut guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            if let Err(reason) = guard.check(true) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            let _park = match WindowParkGuard::maybe_park(
                app,
                opts.park_window_on_click,
                px,
                py,
                Some(&guard),
            ) {
                Ok(park) => park,
                Err(reason) => {
                    return Ok(emit_abort(
                        app,
                        user_took_control_value(reason),
                        None,
                    ))
                }
            };
            if let Err(err) = prepare_click_target_window(px, py) {
                return Ok(serde_json::json!({ "ok": false, "error": err }));
            }
            super::annotate::emit_cursor_presence(app, last_monitor, grid_x, grid_y, "target", Some("Tempo"));
            if let Err(err_val) = move_mouse_physical(px, py, opts, &mut guard) {
                return Ok(emit_abort(app, err_val, None));
            }
            // Pin cursor to 1x1 physical pixel during click dispatch (Opensky `ClipCursor` parity)
            let _pin = PointerPinGuard::pin(px, py);
            if let Err(reason) = guard.wait(std::time::Duration::from_millis(15), true) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            let clicks = count.clamp(1, 3);
            match send_click_at_cursor_guarded(button, clicks, &guard, true)? {
                ClickOutcome::Sent => {}
                ClickOutcome::Aborted(reason) => {
                    return Ok(emit_abort(
                        app,
                        user_took_control_value(reason),
                        None,
                    ))
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
            drop(_pin);
            super::annotate::emit_cursor_presence(
                app,
                last_monitor,
                grid_x,
                grid_y,
                if clicks >= 2 { "double_click" } else { "click" },
                None,
            );
            Ok(serde_json::json!({ "ok": true, "count": clicks, "phys": [px, py] }))
        }

        OsAction::ClickAtCursor { button, count } => {
            let guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            if let Err(reason) = guard.check(true) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            let (cx, cy) = current_cursor_pos();
            let _park = match WindowParkGuard::maybe_park(
                app,
                opts.park_window_on_click,
                cx,
                cy,
                Some(&guard),
            ) {
                Ok(park) => park,
                Err(reason) => {
                    return Ok(emit_abort(
                        app,
                        user_took_control_value(reason),
                        None,
                    ))
                }
            };
            let clicks = count.clamp(1, 3);
            match send_mouse_click_at_cursor_guarded(button, clicks, &guard, true)? {
                ClickOutcome::Sent => {}
                ClickOutcome::Aborted(reason) => {
                    return Ok(emit_abort(
                        app,
                        user_took_control_value(reason),
                        None,
                    ))
                }
            }
            Ok(serde_json::json!({ "ok": true, "count": clicks }))
        }

        OsAction::MoveMouse { x, y } => {
            let rect = match last_monitor {
                Some(r) => r,
                None => {
                    return Ok(serde_json::json!({ "ok": false, "error": "vision_required" }));
                }
            };
            let mut guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            if let Err(err_val) = move_mouse_grid(x, y, rect, opts, &mut guard) {
                return Ok(emit_abort(app, err_val, None));
            }
            let _ = app.emit(
                "live://cursor",
                serde_json::json!({ "x": x, "y": y, "action": "move" }),
            );
            Ok(serde_json::json!({ "ok": true }))
        }

        OsAction::Scroll { dx, dy } => {
            let guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            if let Err(reason) = guard.check(true) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            let (cx, cy) = current_cursor_pos();
            #[cfg(windows)]
            {
                let hit = unsafe {
                    windows_sys::Win32::UI::WindowsAndMessaging::WindowFromPoint(
                        windows_sys::Win32::Foundation::POINT { x: cx, y: cy },
                    )
                };
                if !hit.is_null() {
                    if let Err(uipi_err) = check_foreground_uipi(hit) {
                        return Ok(uipi_err);
                    }
                }
            }
            let _park = match WindowParkGuard::maybe_park(
                app,
                opts.park_window_on_click,
                cx,
                cy,
                Some(&guard),
            ) {
                Ok(park) => park,
                Err(reason) => {
                    return Ok(emit_abort(
                        app,
                        user_took_control_value(reason),
                        None,
                    ))
                }
            };
            if let Err(reason) = guard.check(false) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            // Pin cursor and settle 100ms before wheel (Opensky `wheelRest` parity
            // to prevent Chromium double-scroll glitches).
            let _pin = PointerPinGuard::pin(cx, cy);
            if let Err(reason) = guard.wait(Duration::from_millis(100), false) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            send_mouse_scroll(dx, dy)?;
            drop(_pin);
            Ok(serde_json::json!({ "ok": true }))
        }

        OsAction::Wait { ms } => {
            let clamped = ms.clamp(50, 5000);
            let guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            if let Err(reason) = guard.wait(Duration::from_millis(clamped), true) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            Ok(serde_json::json!({ "ok": true, "waitedMs": clamped }))
        }

        OsAction::CopyRegion { x, y, w, h } => {
            match copy_region_to_clipboard(opts.monitor_id, x, y, w, h) {
                Ok((pw, ph)) => Ok(serde_json::json!({
                    "ok": true,
                    "copied": true,
                    "width": pw,
                    "height": ph
                })),
                Err(e) => Ok(serde_json::json!({ "ok": false, "error": e })),
            }
        }

        OsAction::Annotate {
            kind,
            x,
            y,
            w,
            h,
            text,
        } => {
            let payload = crate::live::annotate::AnnotatePayload {
                kind,
                x,
                y,
                w,
                h,
                text,
                ttl_ms: 7000,
                tag_id: None,
                color: None,
                step_num: None,
            };
            match crate::live::annotate::show_annotation(app, last_monitor, payload) {
                Ok(()) => Ok(serde_json::json!({ "ok": true })),
                Err(e) => Ok(serde_json::json!({ "ok": false, "error": e })),
            }
        }

        OsAction::GuiBatch { steps } => {
            if let Err(e) = validate_gui_batch(&steps) {
                return Ok(serde_json::json!({ "ok": false, "error": e }));
            }
            let needs_monitor = steps.iter().any(|s| {
                matches!(
                    s,
                    GuiStep::Move { .. }
                        | GuiStep::Click { .. }
                        | GuiStep::DoubleClick { .. }
                        | GuiStep::RightClick { .. }
                        | GuiStep::Scroll {
                            x: Some(_),
                            y: Some(_),
                            ..
                        }
                )
            });
            if needs_monitor && last_monitor.is_none() {
                return Ok(serde_json::json!({ "ok": false, "error": "vision_required" }));
            }

            let mut guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            let mut completed: usize = 0;

            for step in steps {
                let is_passive = matches!(
                    step,
                    GuiStep::Label { .. }
                        | GuiStep::Box { .. }
                        | GuiStep::Line { .. }
                        | GuiStep::CopyRegion { .. }
                        | GuiStep::Wait { .. }
                );
                if let Err(reason) = guard.check(completed == 0) {
                    let ev = serde_json::json!({
                        "ok": false,
                        "error": "user_took_control",
                        "reason": reason.as_str(),
                        "completedSteps": completed
                    });
                    let _ = app.emit("live://takeover", &ev);
                    return Ok(ev);
                }

                match step {
                    GuiStep::Move { x, y } => {
                        let rect = last_monitor.unwrap();
                        if let Err(mut err_val) = move_mouse_grid(x, y, rect, opts, &mut guard) {
                            err_val["completedSteps"] = serde_json::json!(completed);
                            let _ = app.emit("live://takeover", &err_val);
                            return Ok(err_val);
                        }
                        let _ = app.emit(
                            "live://cursor",
                            serde_json::json!({ "x": x, "y": y, "action": "move" }),
                        );
                    }
                    GuiStep::Click {
                        x,
                        y,
                        button,
                        count,
                    } => {
                        let rect = last_monitor.unwrap();
                        let (px, py) = grid_to_physical_pixel(x, y, rect);
                        let _park = match WindowParkGuard::maybe_park(
                            app,
                            opts.park_window_on_click,
                            px,
                            py,
                            Some(&guard),
                        ) {
                            Ok(park) => park,
                            Err(reason) => {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ))
                            }
                        };
                        if let Err(err_val) = move_mouse_grid(x, y, rect, opts, &mut guard) {
                            return Ok(emit_abort(app, err_val, Some(completed)));
                        }
                        if let Err(reason) = guard.wait(
                            Duration::from_millis(15),
                            completed == 0,
                        ) {
                            return Ok(emit_abort(
                                app,
                                user_took_control_value(reason),
                                Some(completed),
                            ));
                        }
                        let clicks = count.clamp(1, 3);
                        match send_click_at_cursor_guarded(button, clicks, &guard, completed == 0)? {
                            ClickOutcome::Sent => {}
                            ClickOutcome::Aborted(reason) => {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ))
                            }
                        }
                        guard.record_agent_cursor();
                        super::annotate::emit_cursor_presence(
                            app,
                            Some(rect),
                            x,
                            y,
                            if count >= 2 { "double_click" } else { "click" },
                            None,
                        );
                    }
                    GuiStep::ClickPhysical {
                        px,
                        py,
                        grid_x,
                        grid_y,
                        button,
                        count,
                    } => {
                        let _park = match WindowParkGuard::maybe_park(
                            app,
                            opts.park_window_on_click,
                            px,
                            py,
                            Some(&guard),
                        ) {
                            Ok(park) => park,
                            Err(reason) => {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ))
                            }
                        };
                        if let Err(err) = prepare_click_target_window(px, py) {
                            return Ok(serde_json::json!({
                                "ok": false,
                                "error": err,
                                "completedSteps": completed,
                            }));
                        }
                        if let Err(mut err_val) = move_mouse_physical(px, py, opts, &mut guard) {
                            err_val["completedSteps"] = serde_json::json!(completed);
                            let _ = app.emit("live://takeover", &err_val);
                            return Ok(err_val);
                        }
                        if let Err(reason) = guard.wait(std::time::Duration::from_millis(25), completed == 0) {
                            return Ok(emit_abort(
                                app,
                                user_took_control_value(reason),
                                Some(completed),
                            ));
                        }
                        // Click directly at the verified cursor position (already pinned to
                        // exact physical `(px, py)` by `move_mouse_physical`) so Windows never
                        // re-quantizes or shifts the click by 1-2 px on mixed-DPI desktops.
                        let clicks = count.clamp(1, 3);
                        match send_click_at_cursor_guarded(button, clicks, &guard, completed == 0)? {
                            ClickOutcome::Sent => {}
                            ClickOutcome::Aborted(reason) => {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ))
                            }
                        }
                        guard.record_agent_cursor();
                        let _ = app.emit(
                            "live://cursor",
                            serde_json::json!({
                                "x": grid_x,
                                "y": grid_y,
                                "action": if count >= 2 { "double_click" } else { "click" }
                            }),
                        );
                    }
                    GuiStep::DoubleClick { x, y } => {
                        let rect = last_monitor.unwrap();
                        let (px, py) = grid_to_physical_pixel(x, y, rect);
                        let _park = match WindowParkGuard::maybe_park(
                            app,
                            opts.park_window_on_click,
                            px,
                            py,
                            Some(&guard),
                        ) {
                            Ok(park) => park,
                            Err(reason) => {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ))
                            }
                        };
                        if let Err(err_val) = move_mouse_grid(x, y, rect, opts, &mut guard) {
                            return Ok(emit_abort(app, err_val, Some(completed)));
                        }
                        if let Err(reason) = guard.wait(
                            Duration::from_millis(15),
                            completed == 0,
                        ) {
                            return Ok(emit_abort(
                                app,
                                user_took_control_value(reason),
                                Some(completed),
                            ));
                        }
                        match send_click_at_cursor_guarded(Button::Left, 2, &guard, completed == 0)? {
                            ClickOutcome::Sent => {}
                            ClickOutcome::Aborted(reason) => {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ))
                            }
                        }
                        guard.record_agent_cursor();
                        super::annotate::emit_cursor_presence(app, Some(rect), x, y, "double_click", None);
                    }
                    GuiStep::RightClick { x, y } => {
                        let rect = last_monitor.unwrap();
                        let (px, py) = grid_to_physical_pixel(x, y, rect);
                        let _park = match WindowParkGuard::maybe_park(
                            app,
                            opts.park_window_on_click,
                            px,
                            py,
                            Some(&guard),
                        ) {
                            Ok(park) => park,
                            Err(reason) => {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ))
                            }
                        };
                        if let Err(err_val) = move_mouse_grid(x, y, rect, opts, &mut guard) {
                            return Ok(emit_abort(app, err_val, Some(completed)));
                        }
                        if let Err(reason) = guard.wait(
                            Duration::from_millis(15),
                            completed == 0,
                        ) {
                            return Ok(emit_abort(
                                app,
                                user_took_control_value(reason),
                                Some(completed),
                            ));
                        }
                        match send_click_at_cursor_guarded(Button::Right, 1, &guard, completed == 0)? {
                            ClickOutcome::Sent => {}
                            ClickOutcome::Aborted(reason) => {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ))
                            }
                        }
                        guard.record_agent_cursor();
                        super::annotate::emit_cursor_presence(app, Some(rect), x, y, "right_click", None);
                    }
                    GuiStep::Scroll { dx, dy, x, y } => {
                        if let (Some(gx), Some(gy), Some(rect)) = (x, y, last_monitor) {
                            let (px, py) = grid_to_physical_pixel(gx, gy, rect);
                            let _park = match WindowParkGuard::maybe_park(
                                app,
                                opts.park_window_on_click,
                                px,
                                py,
                                Some(&guard),
                            ) {
                                Ok(park) => park,
                                Err(reason) => {
                                    return Ok(emit_abort(
                                        app,
                                        user_took_control_value(reason),
                                        Some(completed),
                                    ))
                                }
                            };
                            if let Err(err_val) =
                                move_mouse_grid(gx, gy, rect, opts, &mut guard)
                            {
                                return Ok(emit_abort(app, err_val, Some(completed)));
                            }
                            if let Err(reason) = guard.check(completed == 0) {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ));
                            }
                            send_mouse_scroll(dx, dy)?;
                        } else {
                            let (cx, cy) = current_cursor_pos();
                            let _park = match WindowParkGuard::maybe_park(
                                app,
                                opts.park_window_on_click,
                                cx,
                                cy,
                                Some(&guard),
                            ) {
                                Ok(park) => park,
                                Err(reason) => {
                                    return Ok(emit_abort(
                                        app,
                                        user_took_control_value(reason),
                                        Some(completed),
                                    ))
                                }
                            };
                            if let Err(reason) = guard.check(completed == 0) {
                                return Ok(emit_abort(
                                    app,
                                    user_took_control_value(reason),
                                    Some(completed),
                                ));
                            }
                            send_mouse_scroll(dx, dy)?;
                        }
                    }
                    GuiStep::Type { text } => {
                        if let Err(mut err_val) = type_text_chunked(&text, &mut guard, || true) {
                            err_val["completedSteps"] = serde_json::json!(completed);
                            if err_val.get("error").and_then(|v| v.as_str())
                                == Some("user_took_control")
                            {
                                let _ = app.emit("live://takeover", &err_val);
                            }
                            return Ok(err_val);
                        }
                    }
                    GuiStep::Press { keys } => {
                        if let Err(mut err_val) = press_keys_native(&keys, &guard) {
                            err_val["completedSteps"] = serde_json::json!(completed);
                            if err_val.get("error").and_then(|v| v.as_str())
                                == Some("user_took_control")
                            {
                                let _ = app.emit("live://takeover", &err_val);
                            }
                            return Ok(err_val);
                        }
                    }
                    GuiStep::Wait { ms } => {
                        if let Err(reason) = guard.wait(
                            Duration::from_millis(ms.clamp(50, 5000)),
                            completed == 0,
                        ) {
                            return Ok(emit_abort(
                                app,
                                user_took_control_value(reason),
                                Some(completed),
                            ));
                        }
                    }
                    GuiStep::Label { x, y, text } => {
                        let _ = crate::live::annotate::show_annotation(
                            app,
                            last_monitor,
                            crate::live::annotate::AnnotatePayload {
                                kind: AnnotateKind::Label,
                                x,
                                y,
                                w: 0,
                                h: 0,
                                text,
                                ttl_ms: 7000,
                                tag_id: None,
                                color: None,
                                step_num: None,
                            },
                        );
                    }
                    GuiStep::Box { x, y, w, h, text } => {
                        let _ = crate::live::annotate::show_annotation(
                            app,
                            last_monitor,
                            crate::live::annotate::AnnotatePayload {
                                kind: AnnotateKind::Box,
                                x,
                                y,
                                w,
                                h,
                                text,
                                ttl_ms: 7000,
                                tag_id: None,
                                color: None,
                                step_num: None,
                            },
                        );
                    }
                    GuiStep::Line { x, y, w, h, text } => {
                        let _ = crate::live::annotate::show_annotation(
                            app,
                            last_monitor,
                            crate::live::annotate::AnnotatePayload {
                                kind: AnnotateKind::Line,
                                x,
                                y,
                                w,
                                h,
                                text,
                                ttl_ms: 7000,
                                tag_id: None,
                                color: None,
                                step_num: None,
                            },
                        );
                    }
                    GuiStep::CopyRegion { x, y, w, h } => {
                        if let Err(e) = copy_region_to_clipboard(opts.monitor_id, x, y, w, h) {
                            return Ok(serde_json::json!({
                                "ok": false,
                                "error": e,
                                "completedSteps": completed
                            }));
                        }
                    }
                }

                completed += 1;
                if !is_passive {
                    let pause = if opts.smooth_mouse { 140 } else { 55 };
                    if let Err(reason) =
                        guard.wait(Duration::from_millis(pause), false)
                    {
                        return Ok(emit_abort(
                            app,
                            user_took_control_value(reason),
                            Some(completed),
                        ));
                    }
                }
            }

            Ok(serde_json::json!({
                "ok": true,
                "completedSteps": completed
            }))
        }

        OsAction::Volume { delta } => {
            let guard =
                TakeoverGuard::new(opts.takeover_guard, opts.epoch.clone(), opts.expected_epoch);
            if let Err(reason) = guard.check(true) {
                return Ok(emit_abort(
                    app,
                    user_took_control_value(reason),
                    None,
                ));
            }
            let vk = if delta > 0 {
                VK_VOLUME_UP
            } else {
                VK_VOLUME_DOWN
            };
            let steps = (delta.abs() / 2).max(1) as usize;
            let mut actions = Vec::with_capacity(steps * 2);
            for _ in 0..steps {
                actions.push(KeyAction::KeyDown(vk));
                actions.push(KeyAction::KeyUp(vk));
            }
            send_key_actions_cleanup(&actions).map_err(|e| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("Volume SendInput failed: {e}"),
            })?;
            Ok(serde_json::json!({ "ok": true }))
        }

        OsAction::LockScreen => {
            let res = unsafe { windows_sys::Win32::System::Shutdown::LockWorkStation() };
            if res != 0 {
                Ok(serde_json::json!({ "ok": true }))
            } else {
                Ok(serde_json::json!({ "ok": false, "error": "LockWorkStation failed" }))
            }
        }

        OsAction::RecycleFile { path } => {
            if !is_inside_home(&path) {
                return Ok(serde_json::json!({ "ok": false, "error": "path_not_allowed" }));
            }

            let mut wide: Vec<u16> = path.encode_utf16().collect();
            wide.push(0);
            wide.push(0);

            let mut op: windows_sys::Win32::UI::Shell::SHFILEOPSTRUCTW =
                unsafe { std::mem::zeroed() };
            op.wFunc = windows_sys::Win32::UI::Shell::FO_DELETE;
            op.pFrom = wide.as_ptr();
            op.fFlags = (windows_sys::Win32::UI::Shell::FOF_ALLOWUNDO
                | windows_sys::Win32::UI::Shell::FOF_NOCONFIRMATION
                | windows_sys::Win32::UI::Shell::FOF_SILENT
                | windows_sys::Win32::UI::Shell::FOF_NOERRORUI) as u16;

            let res = unsafe { windows_sys::Win32::UI::Shell::SHFileOperationW(&mut op) };
            if res == 0 && op.fAnyOperationsAborted == 0 {
                Ok(serde_json::json!({ "ok": true }))
            } else {
                Ok(serde_json::json!({
                    "ok": false,
                    "error": format!("Recycle failed with code {res}")
                }))
            }
        }

        OsAction::Shell { .. } => Ok(serde_json::json!({
            "ok": false, "verified": false, "error": "shell_requires_process_runner"
        })),

        // Frame capture/send lives in dispatch (needs the outbound channel
        // and the user vision grant); this arm has neither, so it must
        // refuse rather than claim a look that never happened.
        OsAction::LookAtScreen { .. } => {
            Ok(serde_json::json!({ "ok": false, "error": "vision_required" }))
        }
    }
}

/// Wraps a PowerShell 5.1 command so non-terminating cmdlet errors (e.g.
/// `Rename-Item`, `New-Item`, `Move-Item`) AND non-zero native CLI exit codes
/// (`$LASTEXITCODE`) always fail with a non-zero exit code instead of silently
/// returning exit code 0 (`ok: true`).
pub(crate) fn wrap_powershell_strict(command: &str) -> String {
    format!(
        "$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n$OutputEncoding = [System.Text.Encoding]::UTF8\n$PSDefaultParameterValues['Get-Content:Encoding'] = 'utf8'\n$PSDefaultParameterValues['Out-File:Encoding'] = 'utf8'\n$PSDefaultParameterValues['Set-Content:Encoding'] = 'utf8'\n$global:LASTEXITCODE = 0\ntry {{\n{command}\nif ($null -ne $LASTEXITCODE -and $LASTEXITCODE -ne 0) {{ exit $LASTEXITCODE }}\n}} catch {{\n[Console]::Error.WriteLine($_.Exception.Message)\nexit 1\n}}"
    )
}

/// Exact alias for Tempo's main window («Tempo»/«темпо»/«темпа»).
pub(crate) fn is_tempo_alias(query: &str) -> bool {
    matches!(
        query.trim().to_lowercase().as_str(),
        "tempo" | "темпо" | "темпа"
    )
}

fn apply_window_action(hwnd: Hwnd, action: WindowAction) -> serde_json::Value {
    use windows_sys::Win32::UI::WindowsAndMessaging as wam;
    const WM_SYSCOMMAND: u32 = 0x0112;
    const SC_MINIMIZE: usize = 0xF020;
    let name = match action {
        WindowAction::Minimize => "minimize",
        WindowAction::Restore => "restore",
        WindowAction::Maximize => "maximize",
        WindowAction::Close => "close",
    };
    let posted = unsafe {
        match action {
            WindowAction::Close => wam::PostMessageW(hwnd, wam::WM_CLOSE, 0, 0) != 0,
            WindowAction::Restore => {
                wam::ShowWindow(hwnd, wam::SW_RESTORE);
                if wam::IsWindowVisible(hwnd) == 0 {
                    wam::ShowWindow(hwnd, wam::SW_SHOW);
                }
                focus_window_native(hwnd);
                true
            }
            WindowAction::Minimize => {
                wam::ShowWindow(hwnd, wam::SW_MINIMIZE);
                if wam::IsIconic(hwnd) == 0 {
                    let _ = wam::PostMessageW(hwnd, WM_SYSCOMMAND, SC_MINIMIZE, 0);
                    std::thread::sleep(std::time::Duration::from_millis(30));
                }
                true
            }
            WindowAction::Maximize => {
                wam::ShowWindow(hwnd, wam::SW_MAXIMIZE);
                true
            }
        }
    };
    let (minimized, maximized, visible) = unsafe {
        (
            wam::IsIconic(hwnd) != 0,
            wam::IsZoomed(hwnd) != 0,
            wam::IsWindowVisible(hwnd) != 0,
        )
    };
    // Verified state only; Close claims just WM_CLOSE acceptance.
    let ok = posted
        && match action {
            WindowAction::Minimize => minimized,
            WindowAction::Restore => !minimized && visible,
            WindowAction::Maximize => maximized,
            WindowAction::Close => true,
        };
    let mut result = serde_json::json!({
        "ok": ok, "action": name, "hwnd": hwnd as isize,
        "minimized": minimized, "maximized": maximized, "visible": visible,
    });
    if !ok {
        result["error"] = serde_json::json!(format!("{name}_not_verified"));
    }
    result
}

/// Metadata for a top-level Windows application window (OS-neutral for pure unit tests).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WindowCandidate {
    pub hwnd: isize,
    pub title: String,
    pub process: String,
    pub visible: bool,
    pub minimized: bool,
    pub cloaked: bool,
    pub is_taskbar: bool,
}

/// Tempo alias → Tauri «main» HWND exclusively (works tray-hidden/minimized,
/// fail-closed if absent). Other titles → external enumeration.
pub(super) fn resolve_window_hwnd(app: &tauri::AppHandle, title: &str) -> Option<Hwnd> {
    if is_tempo_alias(title) {
        let win = app.get_webview_window("main")?;
        return win.hwnd().ok().map(|h| h.0 as Hwnd);
    }
    find_window_by_title(title)
}

/// Expands Russian / colloquial app names into process stems & title aliases so
/// voice commands like "сверни хром", "разверни телегу", or "открой вскод"
/// match real Windows taskbar windows reliably.
pub(crate) fn expand_window_aliases(query: &str) -> Vec<String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Vec::new();
    }
    let mut aliases = vec![q.clone()];
    let pairs: &[(&[&str], &[&str])] = &[
        (&["хром", "гугл хром", "chrome", "google chrome", "браузер"], &["chrome", "google chrome"]),
        (&["телеграм", "телега", "телеграмм", "тг", "telegram"], &["telegram"]),
        (&["обсидиан", "obsidian"], &["obsidian"]),
        (&["вскод", "вс код", "vs code", "vscode", "visual studio code"], &["code", "visual studio code"]),
        (&["курсор", "cursor"], &["cursor"]),
        (&["блокнот", "notepad"], &["notepad"]),
        (&["проводник", "файлы", "explorer", "file explorer"], &["explorer"]),
        (&["терминал", "консоль", "powershell", "terminal", "wt"], &["windowsterminal", "wt", "powershell", "pwsh", "cmd"]),
        (&["дискорд", "discord"], &["discord"]),
        (&["спотифай", "spotify"], &["spotify"]),
        (&["эдж", "edge", "microsoft edge"], &["msedge", "edge"]),
        (&["файрфокс", "лиса", "firefox"], &["firefox"]),
        (&["яндекс", "яндекс браузер", "yandex"], &["browser", "yandex"]),
        (&["калькулятор", "calculator"], &["calculator", "calculatorapp"]),
        (&["настройки", "параметры", "settings"], &["systemsettings", "settings"]),
        (&["стим", "steam"], &["steam"]),
        (&["слак", "slack"], &["slack"]),
        (&["ноушн", "notion"], &["notion"]),
        (&["вотсап", "ватсап", "whatsapp"], &["whatsapp"]),
    ];
    for (triggers, targets) in pairs {
        if triggers.iter().any(|t| q == *t || q.contains(t)) {
            for target in *targets {
                let s = (*target).to_string();
                if !aliases.contains(&s) {
                    aliases.push(s);
                }
            }
        }
    }
    aliases
}

/// Pure ranked matcher for top-level windows across title, process exe stem,
/// RU↔EN aliases, and taskbar grouping (`prefer_minimized` lets Restore pick
/// minimized windows and Minimize pick open windows when an app has multiple windows).
pub(crate) fn select_best_window(
    candidates: &[WindowCandidate],
    query: &str,
    prefer_minimized: Option<bool>,
) -> Option<isize> {
    let aliases = expand_window_aliases(query);
    if aliases.is_empty() {
        return None;
    }
    let raw_tokens: Vec<String> = query
        .split(|c: char| !c.is_alphanumeric())
        .map(|s| s.to_lowercase())
        .filter(|s| s.chars().count() >= 2)
        .collect();

    let mut best: Option<(i32, isize)> = None;
    for cand in candidates {
        if cand.cloaked {
            continue;
        }
        let title_l = cand.title.to_lowercase();
        let proc_l = cand.process.to_lowercase();
        if title_l.is_empty() && proc_l.is_empty() {
            continue;
        }

        let mut text_score = 0i32;
        for alias in &aliases {
            if title_l == *alias {
                text_score = text_score.max(100);
            } else if !proc_l.is_empty() && proc_l == *alias {
                text_score = text_score.max(92);
            } else if title_l.contains(alias.as_str()) {
                text_score = text_score.max(78);
            } else if !proc_l.is_empty() && proc_l.contains(alias.as_str()) {
                text_score = text_score.max(68);
            }
        }

        if text_score == 0 && !raw_tokens.is_empty() {
            let haystack = format!("{title_l} {proc_l}");
            if raw_tokens.iter().all(|tok| haystack.contains(tok.as_str())) {
                text_score = 52;
            }
        }

        if text_score == 0 {
            continue;
        }

        let mut score = text_score;
        if cand.is_taskbar {
            score += 25;
        }
        if let Some(want_min) = prefer_minimized {
            if cand.minimized == want_min {
                score += 14;
            }
        } else if cand.visible && !cand.minimized {
            score += 6;
        }

        if best.is_none_or(|(b_score, _)| score > b_score) {
            best = Some((score, cand.hwnd));
        }
    }

    best.map(|(_, hwnd)| hwnd)
}

#[cfg(windows)]
fn process_stem_for_pid(pid: u32) -> String {
    if pid == 0 {
        return String::new();
    }
    unsafe {
        let handle = windows_sys::Win32::System::Threading::OpenProcess(
            windows_sys::Win32::System::Threading::PROCESS_QUERY_LIMITED_INFORMATION,
            0,
            pid,
        );
        if handle.is_null() {
            return String::new();
        }
        let mut buf = [0u16; 1024];
        let mut size = buf.len() as u32;
        let ok = windows_sys::Win32::System::Threading::QueryFullProcessImageNameW(
            handle,
            0,
            buf.as_mut_ptr(),
            &mut size,
        );
        windows_sys::Win32::Foundation::CloseHandle(handle);
        if ok == 0 || size == 0 {
            return String::new();
        }
        let full = String::from_utf16_lossy(&buf[..size as usize]);
        Path::new(&full)
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_lowercase()
    }
}

#[cfg(windows)]
fn is_window_cloaked(hwnd: Hwnd) -> bool {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: Hwnd,
            dw_attribute: u32,
            pv_attribute: *mut core::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
    }
    const DWMWA_CLOAKED: u32 = 14;
    let mut cloaked: u32 = 0;
    let hr = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast(),
            core::mem::size_of::<u32>() as u32,
        )
    };
    hr == 0 && cloaked != 0
}

/// For UWP / Store apps hosted inside `ApplicationFrameHost.exe` (`ApplicationFrameWindow`),
/// resolves the real hosted child `Windows.UI.Core.CoreWindow` process ID (Freefall `winlist.rs` parity).
#[cfg(windows)]
fn resolve_uwp_child_pid(frame_hwnd: Hwnd, frame_pid: u32) -> u32 {
    struct ChildSearch {
        frame_pid: u32,
        found_pid: Option<u32>,
    }
    unsafe extern "system" fn child_proc(
        hwnd: Hwnd,
        lparam: windows_sys::Win32::Foundation::LPARAM,
    ) -> windows_sys::Win32::Foundation::BOOL {
        use windows_sys::Win32::UI::WindowsAndMessaging as wam;
        unsafe {
            let state = &mut *(lparam as *mut ChildSearch);
            let mut pid: u32 = 0;
            wam::GetWindowThreadProcessId(hwnd, &mut pid);
            if pid != 0 && pid != state.frame_pid {
                let mut cls = [0u16; 128];
                let clen = wam::GetClassNameW(hwnd, cls.as_mut_ptr(), cls.len() as i32);
                let cname = if clen > 0 {
                    String::from_utf16_lossy(&cls[..clen as usize])
                } else {
                    String::new()
                };
                if cname == "Windows.UI.Core.CoreWindow" || state.found_pid.is_none() {
                    state.found_pid = Some(pid);
                    if cname == "Windows.UI.Core.CoreWindow" {
                        return 0;
                    }
                }
            }
            1
        }
    }
    let mut search = ChildSearch {
        frame_pid,
        found_pid: None,
    };
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::EnumChildWindows(
            frame_hwnd,
            Some(child_proc),
            &mut search as *mut ChildSearch as isize,
        );
    }
    search.found_pid.unwrap_or(frame_pid)
}

#[cfg(windows)]
fn enumerate_app_windows(exclude_own_pid: bool) -> Vec<WindowCandidate> {
    struct EnumState {
        own_pid: u32,
        exclude_own: bool,
        out: Vec<WindowCandidate>,
    }
    unsafe extern "system" fn enum_proc(
        hwnd: Hwnd,
        lparam: windows_sys::Win32::Foundation::LPARAM,
    ) -> windows_sys::Win32::Foundation::BOOL {
        use windows_sys::Win32::UI::WindowsAndMessaging as wam;
        unsafe {
            let st = &mut *(lparam as *mut EnumState);
            let mut pid: u32 = 0;
            wam::GetWindowThreadProcessId(hwnd, &mut pid);
            if st.exclude_own && pid == st.own_pid {
                return 1;
            }
            let visible = wam::IsWindowVisible(hwnd) != 0;
            let minimized = wam::IsIconic(hwnd) != 0;
            if !visible && !minimized {
                return 1;
            }

            let mut cls_buf = [0u16; 128];
            let cls_len = wam::GetClassNameW(hwnd, cls_buf.as_mut_ptr(), cls_buf.len() as i32);
            let class_name = if cls_len > 0 {
                String::from_utf16_lossy(&cls_buf[..cls_len as usize])
            } else {
                String::new()
            };
            if matches!(
                class_name.as_str(),
                "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "#32769"
            ) {
                return 1;
            }

            let cloaked = is_window_cloaked(hwnd);
            if cloaked {
                return 1;
            }

            let mut title_buf = [0u16; 512];
            let tlen = wam::GetWindowTextW(hwnd, title_buf.as_mut_ptr(), title_buf.len() as i32);
            let title = if tlen > 0 {
                String::from_utf16_lossy(&title_buf[..tlen as usize])
                    .trim()
                    .to_string()
            } else {
                String::new()
            };

            let effective_pid = if class_name == "ApplicationFrameWindow" {
                resolve_uwp_child_pid(hwnd, pid)
            } else {
                pid
            };
            let process = process_stem_for_pid(effective_pid);
            if title.is_empty() && process.is_empty() {
                return 1;
            }

            let ex_style = wam::GetWindowLongPtrW(hwnd, wam::GWL_EXSTYLE) as u32;
            let is_tool = (ex_style & wam::WS_EX_TOOLWINDOW) != 0;
            let is_app = (ex_style & wam::WS_EX_APPWINDOW) != 0;
            let owner = wam::GetWindow(hwnd, wam::GW_OWNER);
            let is_taskbar = is_app || (!is_tool && owner.is_null() && !title.is_empty());

            st.out.push(WindowCandidate {
                hwnd: hwnd as isize,
                title,
                process,
                visible,
                minimized,
                cloaked,
                is_taskbar,
            });
            1
        }
    }

    let mut state = EnumState {
        own_pid: std::process::id(),
        exclude_own: exclude_own_pid,
        out: Vec::new(),
    };
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::EnumWindows(
            Some(enum_proc),
            &mut state as *mut EnumState as isize,
        );
    }
    state.out
}

fn find_window_by_title(title_query: &str) -> Option<Hwnd> {
    if title_query.trim().is_empty() {
        return None;
    }
    let candidates = enumerate_app_windows(true);
    select_best_window(&candidates, title_query, None).map(|h| h as Hwnd)
}

/// Tempo alias → Tauri «main» HWND exclusively (works tray-hidden/minimized,
/// fail-closed if absent). Other titles → ranked taskbar & process-aware enumeration.
fn resolve_window_hwnd_for_action(
    app: &tauri::AppHandle,
    title: &str,
    prefer_minimized: Option<bool>,
) -> Option<Hwnd> {
    if is_tempo_alias(title) {
        let win = app.get_webview_window("main")?;
        return win.hwnd().ok().map(|h| h.0 as Hwnd);
    }
    if prefer_minimized.is_none() {
        return find_window_by_title(title);
    }
    let candidates = enumerate_app_windows(true);
    select_best_window(&candidates, title, prefer_minimized).map(|h| h as Hwnd)
}

pub fn list_open_windows() -> Vec<String> {
    let mut out = Vec::new();
    for cand in enumerate_app_windows(false) {
        if !cand.is_taskbar || cand.title.is_empty() {
            continue;
        }
        let suffix = if cand.minimized { " (minimized)" } else { "" };
        if cand.process.is_empty() {
            out.push(format!("{}{}", cand.title, suffix));
        } else {
            out.push(format!("{} [{}]{}", cand.title, cand.process, suffix));
        }
    }
    out
}

fn focus_window_native(target_hwnd: Hwnd) {
    unsafe {
        let foreground_hwnd =
            windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow();
        let current_thread_id =
            windows_sys::Win32::System::Threading::GetCurrentThreadId();
        let target_thread_id =
            windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(
                target_hwnd,
                std::ptr::null_mut(),
            );
        let foreground_thread_id =
            windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(
                foreground_hwnd,
                std::ptr::null_mut(),
            );

        if foreground_thread_id != current_thread_id {
            windows_sys::Win32::System::Threading::AttachThreadInput(
                current_thread_id,
                foreground_thread_id,
                1,
            );
        }
        if target_thread_id != current_thread_id {
            windows_sys::Win32::System::Threading::AttachThreadInput(
                current_thread_id,
                target_thread_id,
                1,
            );
        }

        windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(
            target_hwnd,
            windows_sys::Win32::UI::WindowsAndMessaging::SW_RESTORE,
        );
        windows_sys::Win32::UI::WindowsAndMessaging::SetForegroundWindow(target_hwnd);

        if foreground_thread_id != current_thread_id {
            windows_sys::Win32::System::Threading::AttachThreadInput(
                current_thread_id,
                foreground_thread_id,
                0,
            );
        }
        if target_thread_id != current_thread_id {
            windows_sys::Win32::System::Threading::AttachThreadInput(
                current_thread_id,
                target_thread_id,
                0,
            );
        }
    }
}

fn get_virtual_desktop_bounds() -> (i32, i32, u32, u32) {
    unsafe {
        let vx = windows_sys::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
            windows_sys::Win32::UI::WindowsAndMessaging::SM_XVIRTUALSCREEN,
        );
        let vy = windows_sys::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
            windows_sys::Win32::UI::WindowsAndMessaging::SM_YVIRTUALSCREEN,
        );
        let vw = windows_sys::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
            windows_sys::Win32::UI::WindowsAndMessaging::SM_CXVIRTUALSCREEN,
        );
        let vh = windows_sys::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
            windows_sys::Win32::UI::WindowsAndMessaging::SM_CYVIRTUALSCREEN,
        );
        (vx, vy, vw.max(0) as u32, vh.max(0) as u32)
    }
}

fn send_mouse_move(norm_x: i32, norm_y: i32) -> Result<(), LiveError> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_MOVE,
        MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT,
    };

    let mut input: INPUT = unsafe { std::mem::zeroed() };
    input.r#type = INPUT_MOUSE;
    input.Anonymous.mi = MOUSEINPUT {
        dx: norm_x,
        dy: norm_y,
        mouseData: 0,
        dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        time: 0,
        dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
    };

    let sent = unsafe { SendInput(1, &input, std::mem::size_of::<INPUT>() as i32) };
    if sent == 1 {
        Ok(())
    } else {
        Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "SendInput mouse move failed".into(),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClickOutcome {
    Sent,
    Aborted(TakeoverReason),
}

fn release_mouse_button(button: Button) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_MOUSE, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEUP,
        MOUSEEVENTF_RIGHTUP, MOUSEINPUT,
    };
    let up_flag = match button {
        Button::Left => MOUSEEVENTF_LEFTUP,
        Button::Right => MOUSEEVENTF_RIGHTUP,
        Button::Middle => MOUSEEVENTF_MIDDLEUP,
    };
    let mut up: INPUT = unsafe { std::mem::zeroed() };
    up.r#type = INPUT_MOUSE;
    up.Anonymous.mi = MOUSEINPUT {
        dx: 0,
        dy: 0,
        mouseData: 0,
        dwFlags: up_flag,
        time: 0,
        dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
    };
    unsafe {
        SendInput(1, &up, std::mem::size_of::<INPUT>() as i32);
    }
}

#[cfg(test)]
fn send_mouse_click_once(
    norm_x: i32,
    norm_y: i32,
    button: Button,
    move_first: bool,
) -> Result<(), LiveError> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN,
        MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE,
        MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEINPUT,
    };

    let (down_flag, up_flag) = match button {
        Button::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        Button::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        Button::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
    };

    let mut inputs: Vec<INPUT> = Vec::with_capacity(3);
    if move_first {
        let mut move_in: INPUT = unsafe { std::mem::zeroed() };
        move_in.r#type = INPUT_MOUSE;
        move_in.Anonymous.mi = MOUSEINPUT {
            dx: norm_x,
            dy: norm_y,
            mouseData: 0,
            dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
            time: 0,
            dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
        };
        inputs.push(move_in);
    }

    let mut down_in: INPUT = unsafe { std::mem::zeroed() };
    down_in.r#type = INPUT_MOUSE;
    down_in.Anonymous.mi = MOUSEINPUT {
        dx: norm_x,
        dy: norm_y,
        mouseData: 0,
        dwFlags: down_flag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        time: 0,
        dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
    };
    inputs.push(down_in);

    let mut up_in: INPUT = unsafe { std::mem::zeroed() };
    up_in.r#type = INPUT_MOUSE;
    up_in.Anonymous.mi = MOUSEINPUT {
        dx: norm_x,
        dy: norm_y,
        mouseData: 0,
        dwFlags: up_flag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        time: 0,
        dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
    };
    inputs.push(up_in);

    let expected = inputs.len() as u32;
    let sent = unsafe {
        SendInput(
            expected,
            inputs.as_mut_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        )
    };
    if sent == expected {
        Ok(())
    } else {
        release_mouse_button(button);
        Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "SendInput mouse click failed".into(),
        })
    }
}

#[cfg(test)]
fn send_mouse_click_count_guarded(
    norm_x: i32,
    norm_y: i32,
    button: Button,
    count: u8,
    guard: &TakeoverGuard,
    check_keys: bool,
) -> Result<ClickOutcome, LiveError> {
    let clicks = count.clamp(1, 3);
    for i in 0..clicks {
        if let Err(reason) = guard.check(check_keys) {
            return Ok(ClickOutcome::Aborted(reason));
        }
        send_mouse_click_once(norm_x, norm_y, button, i == 0)?;
        if i + 1 < clicks {
            if let Err(reason) = guard.wait(Duration::from_millis(10), check_keys) {
                return Ok(ClickOutcome::Aborted(reason));
            }
        }
    }
    Ok(ClickOutcome::Sent)
}

/// Emergency release of all common keyboard modifiers and mouse buttons (used by
/// `Esc ×2` / `EscapeHookGuard` so aborting mid-drag or mid-chord never leaves stuck keys).
#[cfg(windows)]
pub fn release_all_inputs() {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_KEYUP,
        MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTUP, MOUSEINPUT, VK_CONTROL,
        VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_MENU, VK_RCONTROL, VK_RMENU, VK_RSHIFT,
        VK_RWIN, VK_SHIFT,
    };

    let modifier_vks: [u16; 11] = [
        VK_SHIFT, VK_LSHIFT, VK_RSHIFT, VK_CONTROL, VK_LCONTROL, VK_RCONTROL, VK_MENU, VK_LMENU,
        VK_RMENU, VK_LWIN, VK_RWIN,
    ];
    let mut inputs: Vec<INPUT> = Vec::with_capacity(modifier_vks.len() + 3);
    for vk in modifier_vks {
        let mut inp: INPUT = unsafe { std::mem::zeroed() };
        inp.r#type = INPUT_KEYBOARD;
        inp.Anonymous.ki = KEYBDINPUT {
            wVk: vk,
            wScan: 0,
            dwFlags: KEYEVENTF_KEYUP,
            time: 0,
            dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
        };
        inputs.push(inp);
    }
    for flag in [MOUSEEVENTF_LEFTUP, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_MIDDLEUP] {
        let mut inp: INPUT = unsafe { std::mem::zeroed() };
        inp.r#type = INPUT_MOUSE;
        inp.Anonymous.mi = MOUSEINPUT {
            dx: 0,
            dy: 0,
            mouseData: 0,
            dwFlags: flag,
            time: 0,
            dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
        };
        inputs.push(inp);
    }
    unsafe {
        SendInput(
            inputs.len() as u32,
            inputs.as_mut_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        );
    }
}

#[cfg(not(windows))]
pub fn release_all_inputs() {}
pub(super) fn send_mouse_click_here(button: Button, count: u8) -> Result<(), LiveError> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
        MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
        MOUSEINPUT,
    };

    let (down_flag, up_flag) = match button {
        Button::Left => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
        Button::Right => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        Button::Middle => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
    };
    let clicks = count.clamp(1, 3) as usize;
    for i in 0..clicks {
        let mut down_in: INPUT = unsafe { std::mem::zeroed() };
        down_in.r#type = INPUT_MOUSE;
        down_in.Anonymous.mi = MOUSEINPUT {
            dx: 0,
            dy: 0,
            mouseData: 0,
            dwFlags: down_flag,
            time: 0,
            dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
        };
        let sent_down = unsafe { SendInput(1, &down_in, std::mem::size_of::<INPUT>() as i32) };
        if sent_down != 1 {
            release_mouse_button(button);
            return Err(LiveError {
                code: LiveErrorCode::Unknown,
                message: "SendInput mouse down at cursor failed".into(),
            });
        }

        // Human-like 38 ms press dwell: sending DOWN+UP in a single 0 ms SendInput
        // batch is frequently dropped or coalesced by Electron, Chromium, React,
        // and unfocused Win32 controls.
        std::thread::sleep(Duration::from_millis(38));

        let mut up_in: INPUT = unsafe { std::mem::zeroed() };
        up_in.r#type = INPUT_MOUSE;
        up_in.Anonymous.mi = MOUSEINPUT {
            dx: 0,
            dy: 0,
            mouseData: 0,
            dwFlags: up_flag,
            time: 0,
            dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
        };
        let sent_up = unsafe { SendInput(1, &up_in, std::mem::size_of::<INPUT>() as i32) };
        if sent_up != 1 {
            release_mouse_button(button);
            return Err(LiveError {
                code: LiveErrorCode::Unknown,
                message: "SendInput mouse up at cursor failed".into(),
            });
        }

        if i + 1 < clicks {
            std::thread::sleep(Duration::from_millis(55));
        }
    }
    Ok(())
}

fn send_click_at_cursor_guarded(
    button: Button,
    count: u8,
    guard: &TakeoverGuard,
    check_keys: bool,
) -> Result<ClickOutcome, LiveError> {
    let clicks = count.clamp(1, 3);
    for i in 0..clicks {
        if let Err(reason) = guard.check(check_keys) {
            return Ok(ClickOutcome::Aborted(reason));
        }
        send_mouse_click_here(button, 1)?;
        if i + 1 < clicks {
            if let Err(reason) = guard.wait(Duration::from_millis(10), check_keys) {
                return Ok(ClickOutcome::Aborted(reason));
            }
        }
    }
    Ok(ClickOutcome::Sent)
}

fn send_mouse_click_at_cursor_guarded(
    button: Button,
    count: u8,
    guard: &TakeoverGuard,
    check_keys: bool,
) -> Result<ClickOutcome, LiveError> {
    send_click_at_cursor_guarded(button, count, guard, check_keys)
}

fn send_mouse_scroll(dx: i32, dy: i32) -> Result<(), LiveError> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_MOUSE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_WHEEL, MOUSEINPUT,
    };

    let mut inputs = Vec::new();
    if dy != 0 {
        let mut input: INPUT = unsafe { std::mem::zeroed() };
        input.r#type = INPUT_MOUSE;
        input.Anonymous.mi = MOUSEINPUT {
            dx: 0,
            dy: 0,
            mouseData: (dy * 120) as u32,
            dwFlags: MOUSEEVENTF_WHEEL,
            time: 0,
            dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
        };
        inputs.push(input);
    }
    if dx != 0 {
        let mut input: INPUT = unsafe { std::mem::zeroed() };
        input.r#type = INPUT_MOUSE;
        input.Anonymous.mi = MOUSEINPUT {
            dx: 0,
            dy: 0,
            mouseData: (dx * 120) as u32,
            dwFlags: MOUSEEVENTF_HWHEEL,
            time: 0,
            dwExtraInfo: TEMPO_SYNTHETIC_INPUT_TAG,
        };
        inputs.push(input);
    }

    if inputs.is_empty() {
        return Ok(());
    }

    let count = inputs.len() as u32;
    let sent = unsafe {
        SendInput(
            count,
            inputs.as_mut_ptr(),
            std::mem::size_of::<INPUT>() as i32,
        )
    };
    if sent == count {
        Ok(())
    } else {
        Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "SendInput scroll failed".into(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_classify_window_classes() {
        assert_eq!(
            classify_window("ConsoleWindowClass", "app.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("CASCADIA_HOSTING_WINDOW_CLASS", "app.exe", "Title"),
            WindowKind::WindowsTerminal
        );
        assert_eq!(
            classify_window("mintty", "app.exe", "Title"),
            WindowKind::Mintty
        );
        assert_eq!(
            classify_window("PuTTY", "app.exe", "Title"),
            WindowKind::PuTTY
        );
        assert_eq!(
            classify_window("VirtualConsoleClass", "app.exe", "Title"),
            WindowKind::Console
        );
    }

    #[test]
    fn test_classify_window_processes() {
        assert_eq!(
            classify_window("SomeClass", "WindowsTerminal.exe", "Title"),
            WindowKind::WindowsTerminal
        );
        assert_eq!(
            classify_window("SomeClass", "wt.exe", "Title"),
            WindowKind::WindowsTerminal
        );
        assert_eq!(
            classify_window("SomeClass", "conhost.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("SomeClass", "alacritty.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("SomeClass", "wezterm-gui.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("SomeClass", "cmder.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("SomeClass", "ConEmu64.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("SomeClass", "pwsh.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("SomeClass", "powershell.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("SomeClass", "cmd.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("SomeClass", "mintty.exe", "Title"),
            WindowKind::Mintty
        );
        assert_eq!(
            classify_window("SomeClass", "putty.exe", "Title"),
            WindowKind::PuTTY
        );
        assert_eq!(
            classify_window("SomeClass", "wsl.exe", "Title"),
            WindowKind::Console
        );
        assert_eq!(
            classify_window("SomeClass", "Code.exe", "Project - TERMINAL"),
            WindowKind::VsCodeTerminal
        );
        assert_eq!(
            classify_window("SomeClass", "Cursor.exe", "File - Terminal"),
            WindowKind::VsCodeTerminal
        );
        assert_eq!(
            classify_window("SomeClass", "Code.exe", "Regular File - Editor"),
            WindowKind::Other
        );
    }

    #[test]
    fn test_classify_window_run_dialog() {
        assert_eq!(
            classify_window("#32770", "explorer.exe", "Run"),
            WindowKind::RunDialog
        );
        assert_eq!(
            classify_window("#32770", "explorer.exe", "Выполнить"),
            WindowKind::RunDialog
        );
        assert_eq!(
            classify_window("#32770", "other.exe", "Run"),
            WindowKind::Other
        );
    }

    #[test]
    fn test_classify_window_browser_shells() {
        assert_eq!(
            classify_window("Chrome_WidgetWin_1", "chrome.exe", "Jupyter Notebook - Chrome"),
            WindowKind::BrowserShell
        );
        assert_eq!(
            classify_window("Chrome_WidgetWin_1", "msedge.exe", "GitHub Codespaces - Edge"),
            WindowKind::BrowserShell
        );
        assert_eq!(
            classify_window("Chrome_WidgetWin_1", "chrome.exe", "Google Cloud Shell"),
            WindowKind::BrowserShell
        );
        assert_eq!(
            classify_window("Chrome_WidgetWin_1", "chrome.exe", "Web Terminal - Session"),
            WindowKind::BrowserShell
        );
        assert_eq!(
            classify_window("Chrome_WidgetWin_1", "chrome.exe", "Router Admin Console"),
            WindowKind::BrowserShell
        );
        assert_eq!(
            classify_window("Chrome_WidgetWin_1", "chrome.exe", "SSH Session Web Client"),
            WindowKind::BrowserShell
        );
        assert_eq!(
            classify_window("Chrome_WidgetWin_1", "chrome.exe", "Normal Web Page"),
            WindowKind::Other
        );
    }

    #[test]
    fn test_chord_denylist() {
        assert!(is_chord_denylisted(&["WIN".into()]));
        assert!(is_chord_denylisted(&["LWIN".into()]));
        assert!(is_chord_denylisted(&["WIN".into(), "R".into()]));
        assert!(is_chord_denylisted(&["WIN+R".into()]));
        assert!(is_chord_denylisted(&[
            "CTRL".into(),
            "SHIFT".into(),
            "ESC".into()
        ]));
        assert!(is_chord_denylisted(&["CTRL+SHIFT+ESC".into()]));
        assert!(is_chord_denylisted(&[
            "CTRL".into(),
            "ALT".into(),
            "DEL".into()
        ]));
        assert!(is_chord_denylisted(&["CTRL+ALT+DEL".into()]));

        // Allowed chords
        assert!(!is_chord_denylisted(&["CTRL".into(), "C".into()]));
        assert!(!is_chord_denylisted(&["CTRL".into(), "V".into()]));
        assert!(!is_chord_denylisted(&["ALT".into(), "TAB".into()]));
    }

    #[test]
    fn test_chord_denylist_ctrl_variants() {
        // Oracle finding: LCTRL/RCTRL execute identically to CTRL (VK 17)
        // but bypassed the denylist. Separate-element chords are the only
        // shape that reaches SendInput (compounds die as unknown_key).
        for ctrl in ["LCTRL", "RCTRL", "CONTROL", "lctrl"] {
            assert!(
                is_chord_denylisted(&[ctrl.into(), "SHIFT".into(), "ESC".into()]),
                "{ctrl}+SHIFT+ESC must be denylisted"
            );
            assert!(
                is_chord_denylisted(&[ctrl.into(), "ALT".into(), "DEL".into()]),
                "{ctrl}+ALT+DEL must be denylisted"
            );
        }
        // Variant spelling must not allowlist ordinary chords either.
        assert!(!is_chord_denylisted(&["LCTRL".into(), "C".into()]));
    }

    #[test]
    fn test_parse_apps_allowlist() {
        let json = r#"{
            "notepad": { "path": "notepad.exe", "description": "Notes" },
            "calc": "calc.exe"
        }"#;
        let map = parse_apps_allowlist(json).unwrap();
        assert_eq!(map.get("notepad"), Some(&"notepad.exe".to_string()));
        assert_eq!(map.get("calc"), Some(&"calc.exe".to_string()));

        let mut extended = map.clone();
        extended.insert("google chrome".into(), r"C:\Start\Google Chrome.lnk".into());
        assert_eq!(
            resolve_app_target(&extended, "Chrome"),
            Some(r"C:\Start\Google Chrome.lnk".into())
        );
        assert_eq!(
            resolve_app_target(&extended, "notepad"),
            Some("notepad.exe".into())
        );
        assert_eq!(resolve_app_target(&extended, "nonexistent-xyz"), None);
    }

    fn terminal_fg() -> ForegroundWindowInfo {
        ForegroundWindowInfo {
            hwnd: 0,
            class: "ConsoleWindowClass".into(),
            process: "cmd.exe".into(),
            title: String::new(),
            kind: WindowKind::Console,
        }
    }

    #[test]
    fn test_ctrl_variants_normalize_identically() {
        for k in ["CTRL", "CONTROL", "LCTRL", "RCTRL", "ctrl", " lctrl "] {
            assert_eq!(normalize_key(k), "CTRL", "{k}");
        }
        assert_eq!(normalize_key("Enter"), "ENTER");
    }

    #[test]
    fn test_ctrl_letter_in_terminal_requires_confirm() {
        for ctrl in ["CTRL", "CONTROL", "LCTRL", "RCTRL"] {
            let action = OsAction::PressKeys {
                keys: vec![ctrl.to_string(), "J".to_string()],
            };
            assert_eq!(
                classify_action(&action, Some(&terminal_fg())),
                ActionClass::Confirm,
                "{ctrl}+J in a terminal must confirm"
            );
        }
    }

    #[test]
    fn test_mutations_require_session_arm() {
        // Every PC mutation is Armed (no execution before the user's
        // explicit `live_arm_os`); dangerous ones stay Confirm.
        for action in [
            OsAction::LaunchApp { name: "x".into(), args: Vec::new() },
            OsAction::FocusWindow { title: "x".into() },
            OsAction::WindowAction { title: "x".into(), action: WindowAction::Minimize },
            OsAction::WindowAction { title: "x".into(), action: WindowAction::Restore },
            OsAction::WindowAction { title: "x".into(), action: WindowAction::Maximize },
            OsAction::Volume { delta: 10 },
            OsAction::LockScreen,
            OsAction::LookAtScreen { mode: VisionMode::Continuous },
            OsAction::Click { x: 1, y: 1, button: Button::Left, count: 1 },
            OsAction::Scroll { dx: 0, dy: 1 },
        ] {
            assert_eq!(
                classify_action(&action, None),
                ActionClass::Armed,
                "{action:?} must require the session arm"
            );
        }
        assert_eq!(
            classify_action(
                &OsAction::WindowAction { title: "x".into(), action: WindowAction::Close },
                None
            ),
            ActionClass::Confirm
        );
        // Empty queries never resolve to a window.
        assert!(find_window_by_title("").is_none());
        assert!(find_window_by_title("   ").is_none());
    }

    #[test]
    fn test_tempo_alias_is_exact() {
        for q in ["Tempo", "tempo", " ТЕМПО ", "темпа", "ТемПа"] {
            assert!(is_tempo_alias(q), "{q}");
        }
        for q in ["tempo stt", "temp", "My Tempo App", ""] {
            assert!(!is_tempo_alias(q), "{q}");
        }
    }

    // R02 regression on an owned STATIC test HWND only; no user window,
    // SW_SHOWNOACTIVATE (no focus theft), destroyed before asserts.
    #[test]
    fn test_restore_minimized_owned_test_window() {
        use windows_sys::Win32::UI::WindowsAndMessaging as wam;
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let title: Vec<u16> = "TempoRestoreRegression\0".encode_utf16().collect();
        let got = unsafe {
            let hwnd = wam::CreateWindowExW(
                wam::WS_EX_NOACTIVATE | wam::WS_EX_TOOLWINDOW,
                class.as_ptr(),
                title.as_ptr(),
                wam::WS_OVERLAPPEDWINDOW,
                wam::CW_USEDEFAULT,
                wam::CW_USEDEFAULT,
                wam::CW_USEDEFAULT,
                wam::CW_USEDEFAULT,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            assert!(!hwnd.is_null(), "STATIC regression HWND failed");
            wam::ShowWindow(hwnd, wam::SW_SHOWNOACTIVATE);
            let b = |a: WindowAction| apply_window_action(hwnd, a);
            let s = |v: &serde_json::Value, k: &str| v[k].as_bool().unwrap_or(false);
            let min = b(WindowAction::Minimize);
            let rest = b(WindowAction::Restore);
            let max = b(WindowAction::Maximize);
            let rest2 = b(WindowAction::Restore);
            wam::ShowWindow(hwnd, wam::SW_HIDE);
            let rest_hidden = b(WindowAction::Restore);
            let alive = wam::IsWindow(hwnd) != 0;
            wam::DestroyWindow(hwnd);
            let ok = |v: &serde_json::Value| s(v, "ok");
            (
                ok(&min) && s(&min, "minimized"),
                ok(&rest) && !s(&rest, "minimized") && !s(&rest, "maximized"),
                ok(&max) && s(&max, "maximized"),
                ok(&rest2) && !s(&rest2, "minimized") && !s(&rest2, "maximized"),
                ok(&rest_hidden) && s(&rest_hidden, "visible") && !s(&rest_hidden, "minimized"),
                alive && wam::IsWindow(hwnd) == 0,
            )
        };
        assert!(got.0, "minimize not verified");
        assert!(got.1, "restore must un-minimize WITHOUT maximizing");
        assert!(got.2, "maximize not verified");
        assert!(got.3, "restore after maximize must un-zoom");
        assert!(got.4, "hidden -> restore must show again");
        assert!(got.5, "cleanup failed");
    }

    #[test]
    fn test_map_key_ctrl_variants() {
        for k in ["CTRL", "CONTROL", "LCTRL", "RCTRL"] {
            assert_eq!(map_key_to_vk(k), Ok(17), "{k}");
        }
    }

    #[test]
    fn test_validate_gui_batch_enforces_bounds_and_denylist() {
        let ok = vec![
            GuiStep::Click {
                x: 500,
                y: 300,
                button: Button::Left,
                count: 1,
            },
            GuiStep::Type {
                text: "hello".into(),
            },
            GuiStep::Press {
                keys: vec!["ENTER".into()],
            },
            GuiStep::Wait { ms: 200 },
        ];
        assert!(validate_gui_batch(&ok).is_ok());
        assert!(validate_gui_batch(&[]).is_err());

        // > 8 steps rejected
        let too_many = vec![GuiStep::Wait { ms: 100 }; 9];
        assert!(validate_gui_batch(&too_many).is_err());

        // Out-of-bounds coords rejected
        let bad_coords = vec![GuiStep::DoubleClick { x: 1001, y: 100 }];
        assert!(validate_gui_batch(&bad_coords).is_err());

        // Denylisted chord inside batch rejected upfront
        let bad_chord = vec![GuiStep::Press {
            keys: vec!["WIN".into(), "R".into()],
        }];
        assert!(validate_gui_batch(&bad_chord).is_err());
    }

    #[test]
    fn test_classify_gui_batch_safe_armed_and_terminal_confirm() {
        let passive = OsAction::GuiBatch {
            steps: vec![
                GuiStep::Label {
                    x: 100,
                    y: 200,
                    text: "Here".into(),
                },
                GuiStep::Wait { ms: 100 },
            ],
        };
        assert_eq!(classify_action(&passive, None), ActionClass::Safe);

        let clicking = OsAction::GuiBatch {
            steps: vec![GuiStep::DoubleClick { x: 500, y: 500 }],
        };
        assert_eq!(classify_action(&clicking, None), ActionClass::Armed);

        let term_enter = OsAction::GuiBatch {
            steps: vec![
                GuiStep::Type {
                    text: "echo hi".into(),
                },
                GuiStep::Press {
                    keys: vec!["ENTER".into()],
                },
            ],
        };
        let fg = terminal_fg();
        assert_eq!(classify_action(&term_enter, Some(&fg)), ActionClass::Confirm);
        assert_eq!(classify_action(&term_enter, None), ActionClass::Armed);
    }

    #[test]
    fn dedup_exempts_repeatable_keys_typing_and_scroll_but_guards_clicks_and_chords() {
        assert!(is_dedup_exempt_action(&OsAction::PressKeys {
            keys: vec!["ENTER".into()],
        }));
        assert!(is_dedup_exempt_action(&OsAction::PressKeys {
            keys: vec!["BackSpace".into()],
        }));
        assert!(is_dedup_exempt_action(&OsAction::TypeText {
            text: "line".into(),
        }));
        assert!(is_dedup_exempt_action(&OsAction::Scroll { dx: 0, dy: -3 }));
        // Destructive or stateful chords and pointer clicks stay deduplicated.
        assert!(!is_dedup_exempt_action(&OsAction::PressKeys {
            keys: vec!["CTRL".into(), "W".into()],
        }));
        assert!(!is_dedup_exempt_action(&OsAction::Click {
            x: 500,
            y: 500,
            button: Button::Left,
            count: 1,
        }));
    }

    #[test]
    fn test_user_took_control_abort_json_shape() {
        assert_eq!(
            user_took_control_value(TakeoverReason::Cancelled),
            serde_json::json!({
                "ok": false,
                "error": "user_took_control",
                "reason": "cancelled"
            })
        );
        assert_eq!(
            user_took_control_value(TakeoverReason::KeyPressed),
            serde_json::json!({
                "ok": false,
                "error": "user_took_control",
                "reason": "user_pressed_key"
            })
        );
    }

    #[test]
    fn test_key_release_actions_undo_every_held_key() {
        let seq = vec![
            KeyAction::KeyDown(17),
            KeyAction::KeyDown(86),
            KeyAction::UnicodeDown(65),
            KeyAction::KeyUp(86),
        ];
        assert_eq!(
            key_release_actions(&seq),
            vec![
                KeyAction::UnicodeUp(65),
                KeyAction::KeyUp(86),
                KeyAction::KeyUp(17),
            ]
        );
    }

    #[test]
    fn test_stale_epoch_aborts_repeated_clicks_before_any_input() {
        let epoch = Arc::new(AtomicU64::new(3));
        let guard =
            TakeoverGuard::new(false, Some(Arc::clone(&epoch)), 3);
        epoch.store(4, std::sync::atomic::Ordering::SeqCst);
        match send_mouse_click_count_guarded(10, 20, Button::Left, 3, &guard, true) {
            Ok(ClickOutcome::Aborted(reason)) => {
                assert_eq!(reason, TakeoverReason::Cancelled)
            }
            Ok(ClickOutcome::Sent) => panic!("stale epoch must not click"),
            Err(e) => panic!("stale epoch must abort without IO: {}", e.message),
        }
        match send_mouse_click_at_cursor_guarded(Button::Left, 3, &guard, true) {
            Ok(ClickOutcome::Aborted(reason)) => {
                assert_eq!(reason, TakeoverReason::Cancelled)
            }
            Ok(ClickOutcome::Sent) => panic!("stale epoch must not click"),
            Err(e) => panic!("stale epoch must abort without IO: {}", e.message),
        }
        match send_click_at_cursor_guarded(Button::Left, 3, &guard, true) {
            Ok(ClickOutcome::Aborted(reason)) => {
                assert_eq!(reason, TakeoverReason::Cancelled)
            }
            Ok(ClickOutcome::Sent) => panic!("stale epoch must not click"),
            Err(e) => panic!("stale epoch must abort without IO: {}", e.message),
        }
    }

    #[test]
    fn test_annotate_and_copy_region_are_safe() {
        assert_eq!(
            classify_action(
                &OsAction::Annotate {
                    kind: AnnotateKind::Label,
                    x: 500,
                    y: 400,
                    w: 0,
                    h: 0,
                    text: "Mute".into()
                },
                None
            ),
            ActionClass::Safe
        );
        assert_eq!(
            classify_action(
                &OsAction::CopyRegion {
                    x: 0,
                    y: 0,
                    w: 1000,
                    h: 1000
                },
                None
            ),
            ActionClass::Safe
        );
    }

    #[test]
    fn test_select_best_window_matches_process_ru_aliases_and_grouped_state() {
        let windows = vec![
            WindowCandidate {
                hwnd: 10,
                title: "Chrome Helper".into(),
                process: "chrome".into(),
                visible: true,
                minimized: false,
                cloaked: true, // cloaked virtual-desktop window must be skipped
                is_taskbar: true,
            },
            WindowCandidate {
                hwnd: 20,
                title: "YouTube — Google AI Studio".into(),
                process: "chrome".into(),
                visible: true,
                minimized: true,
                cloaked: false,
                is_taskbar: true,
            },
            WindowCandidate {
                hwnd: 21,
                title: "GitHub — Freefall".into(),
                process: "chrome".into(),
                visible: true,
                minimized: false,
                cloaked: false,
                is_taskbar: true,
            },
            WindowCandidate {
                hwnd: 30,
                title: "Telegram (3)".into(),
                process: "telegram".into(),
                visible: true,
                minimized: true,
                cloaked: false,
                is_taskbar: true,
            },
            WindowCandidate {
                hwnd: 40,
                title: "os.rs — TEMPO".into(),
                process: "code".into(),
                visible: true,
                minimized: false,
                cloaked: false,
                is_taskbar: true,
            },
        ];

        // Russian alias "хром" matches process "chrome" even when "Chrome" is not in the title!
        // Minimize prefers the open grouped window (21); Restore prefers the minimized grouped window (20).
        assert_eq!(select_best_window(&windows, "хром", Some(false)), Some(21));
        assert_eq!(select_best_window(&windows, "хром", Some(true)), Some(20));

        // Russian colloquial "телега" matches minimized Telegram.
        assert_eq!(select_best_window(&windows, "телега", Some(true)), Some(30));

        // Russian "вскод" matches VS Code via process stem "code".
        assert_eq!(select_best_window(&windows, "вскод", None), Some(40));

        // Unknown app returns None cleanly.
        assert_eq!(select_best_window(&windows, "blender", None), None);
    }

    #[test]
    fn test_is_sensitive_typing_window_blocks_uac_and_credential_prompts() {
        assert!(is_sensitive_typing_window("consent", "User Account Control"));
        assert!(is_sensitive_typing_window("consent.exe", ""));
        assert!(is_sensitive_typing_window("CredentialUIBroker", "Windows Security"));
        assert!(is_sensitive_typing_window("LockApp", ""));
        assert!(is_sensitive_typing_window("smartscreen", "Windows Defender SmartScreen"));
        assert!(is_sensitive_typing_window("unknown", "Контроль учётных записей"));
        assert!(is_sensitive_typing_window("unknown", "Безопасность Windows"));

        // Normal user windows remain allowed.
        assert!(!is_sensitive_typing_window("chrome", "GitHub — Freefall"));
        assert!(!is_sensitive_typing_window("code", "os.rs — TEMPO"));
        assert!(!is_sensitive_typing_window("notepad", "Untitled - Notepad"));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn visible_powershell_window_belongs_to_launched_process() {
        let (path, _) = resolve_full_access_launch("powershell").unwrap();
        let mut child = launch_process(&path, &[], "powershell").unwrap();
        let found = (0..40).any(|_| {
            std::thread::sleep(std::time::Duration::from_millis(100));
            enumerate_app_windows(true).iter().any(|w| launched_window(w, child.id(), "powershell", false))
        });
        let _ = child.kill();
        let _ = child.wait();
        assert!(found, "PowerShell did not create an identifiable visible console");
    }

    fn window_candidate(process: &str, title: &str) -> WindowCandidate {
        WindowCandidate {
            hwnd: 1,
            title: title.into(),
            process: process.into(),
            visible: true,
            minimized: false,
            cloaked: false,
            is_taskbar: true,
        }
    }

    #[test]
    fn terminal_window_verification_handles_args_and_reused_terminal_windows() {
        let conhost = window_candidate("conhost", "Windows PowerShell");
        assert!(launched_window(&conhost, 4242, "powershell", true));
        assert!(!launched_window(&conhost, 4242, "powershell", false));

        let reused_terminal = window_candidate("windowsterminal", "Windows PowerShell");
        assert!(launched_window(&reused_terminal, 4242, "powershell", false));
        assert!(launched_window(&reused_terminal, 4242, "wt", false));

        let unrelated = window_candidate("explorer", "Downloads");
        assert!(!launched_window(&unrelated, 4242, "powershell", true));
        assert!(!launched_window(&unrelated, 4242, "wt", true));
    }

    #[test]
    fn test_wrap_powershell_strict_fails_on_cmdlet_and_native_errors() {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let run_ps = |cmd: &str| {
            let wrapped = wrap_powershell_strict(cmd);
            std::process::Command::new("powershell.exe")
                .args(["-NoProfile", "-NonInteractive", "-Command", &wrapped])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .expect("powershell.exe should run")
        };

        // Non-terminating PowerShell cmdlet failure must exit non-zero (not 0!).
        let bad_cmdlet = run_ps("Get-Item 'Z:\\definitely-nonexistent-tempo-verify-path-99999'");
        assert!(
            !bad_cmdlet.status.success(),
            "failing PowerShell cmdlet must not exit 0"
        );

        // Native CLI failure must propagate its exact exit code.
        let bad_native = run_ps("cmd /c exit 7");
        assert_eq!(bad_native.status.code(), Some(7));

        // Clean command still succeeds with exit code 0.
        let good = run_ps("Write-Output 'tempo-verified-ok'");
        assert!(good.status.success());
        assert!(String::from_utf8_lossy(&good.stdout).contains("tempo-verified-ok"));
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "opens an isolated temporary directory on the interactive Windows desktop"]
    fn explorer_real_window_and_selected_file() {
        let temp = tempfile::Builder::new().prefix("Tempo проверка ").tempdir().unwrap();
        let file = temp.path().join("test selection.txt");
        std::fs::write(&file, b"test").unwrap();
        for path in [temp.path(), temp.path(), file.as_path()] {
            let (program, args) = crate::live::desktop_act::resolve_open_alias(&path.to_string_lossy());
            let request = parse_explorer_request(&program, &args).unwrap();
            let start = std::time::Instant::now();
            let mut child = build_explorer_command(&program, &args).unwrap().spawn().unwrap();
            let outcome = verify_explorer_launch(request, &program, child.id(), EXPLORER_SHELL_VERIFY_TIMEOUT);
            std::thread::spawn(move || child.wait());
            eprintln!("{} {} ms", outcome["requestKind"], start.elapsed().as_millis());
            assert_eq!(outcome["verified"], true, "{outcome}");
        }
    }

    #[test]
    fn explorer_requests_keep_spaces_unicode_and_select_quoting_safe() {
        let program = "explorer.exe";
        let folder = r"C:\Users\Иван Петров\Мои документы";
        assert_eq!(
            parse_explorer_request(program, &[folder.to_string()]),
            Some(ExplorerRequest::Folder(folder.into()))
        );
        let file = r"C:\Users\Иван Петров\Мои документы\отчёт 2026.txt";
        let args = vec![format!("/select,{file}")];
        assert_eq!(
            parse_explorer_request(program, &args),
            Some(ExplorerRequest::Select(file.into()))
        );
        let quoted_args = vec![format!("/select,\"{file}\"")];
        assert_eq!(
            parse_explorer_request(program, &quoted_args),
            Some(ExplorerRequest::Select(file.into()))
        );
        assert_eq!(
            explorer_select_argument(file).unwrap(),
            format!("/select,\"{file}\"")
        );
        assert!(explorer_select_argument("bad\"path").is_err());
        assert!(explorer_select_argument("bad\npath").is_err());
        assert!(explorer_select_argument("   ").is_err());
        assert!(parse_explorer_request("notepad.exe", &[folder.to_string()]).is_none());
        let injection = r"C:\tmp & calc.exe | echo pwned";
        assert_eq!(
            parse_explorer_request(program, &[format!("/select,{injection}")]),
            Some(ExplorerRequest::Select(injection.into()))
        );
        assert!(build_explorer_command(program, &[format!("/select,{injection}")]).is_ok());
        assert!(build_explorer_command(program, &["/select,C:\\bad\"name".to_string()]).is_err());
    }

    #[test]
    fn explorer_shell_state_matches_requested_folder_and_selected_file() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Папка с пробелами");
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("Файл отчёт.txt");
        std::fs::write(&file, "x").unwrap();
        let folder_str = folder.to_string_lossy().to_string();
        let file_str = file.to_string_lossy().to_string();
        let unrelated = ShellWindowState {
            hwnd: 1,
            full_name: r"C:\Windows\explorer.exe".into(),
            folder: root.path().to_string_lossy().to_string(),
            selected: vec![],
        };
        let reused_window = ShellWindowState {
            hwnd: 2,
            full_name: r"C:\Windows\explorer.exe".into(),
            folder: folder_str.clone(),
            selected: vec![file_str.clone()],
        };
        let windows = vec![unrelated.clone(), reused_window.clone()];
        assert_eq!(
            verify_explorer_shell_state(&ExplorerRequest::Folder(folder_str.clone()), &windows),
            Some(reused_window.clone())
        );
        assert_eq!(
            verify_explorer_shell_state(&ExplorerRequest::Select(file_str.clone()), &windows),
            Some(reused_window.clone())
        );
        let wrong_select = ExplorerRequest::Select(
            folder.join("Другой файл.txt").to_string_lossy().to_string(),
        );
        assert_eq!(
            verify_explorer_shell_state(&wrong_select, &windows),
            None
        );
        let wrong_folder = ExplorerRequest::Folder(
            root.path().join("Другая папка").to_string_lossy().to_string(),
        );
        assert_eq!(
            verify_explorer_shell_state(&wrong_folder, &windows),
            None
        );
        let other_process = ShellWindowState {
            full_name: r"C:\Program Files\Other\other.exe".into(),
            ..reused_window.clone()
        };
        assert_eq!(
            verify_explorer_shell_state(
                &ExplorerRequest::Folder(folder_str),
                &[other_process]
            ),
            None
        );
    }

    #[test]
    fn explorer_wait_polls_until_match_and_times_out() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().to_string_lossy().to_string();
        let request = ExplorerRequest::Folder(folder.clone());
        let matched = ShellWindowState {
            hwnd: 7,
            full_name: r"C:\Windows\explorer.exe".into(),
            folder: folder.clone(),
            selected: vec![],
        };
        let mut calls = 0;
        let hit = wait_for_explorer_state(
            &request,
            Duration::from_millis(300),
            Duration::from_millis(5),
            |_, _| {
                calls += 1;
                if calls >= 2 {
                    Ok(vec![matched.clone()])
                } else {
                    Ok(vec![])
                }
            },
        )
        .unwrap();
        assert_eq!(hit, Some(matched));
        let started = std::time::Instant::now();
        let miss = wait_for_explorer_state(
            &request,
            Duration::from_millis(60),
            Duration::from_millis(10),
            |_, _| Ok(vec![]),
        )
        .unwrap();
        assert_eq!(miss, None);
        assert!(started.elapsed() >= Duration::from_millis(40));
        let err = wait_for_explorer_state(
            &request,
            Duration::from_millis(100),
            Duration::from_millis(5),
            |_, _| Err("query_failed".to_string()),
        );
        assert_eq!(err, Err("query_failed".to_string()));
    }

    #[test]
    fn mixed_dpi_and_negative_monitor_grid_mapping_stays_within_physical_bounds() {
        // Left secondary display at negative X with 150% DPI (physical 2560x1440)
        let left_hidpi = MonitorRect {
            x: -2560,
            y: 0,
            w: 2560,
            h: 1440,
            scale: 1.5,
        };
        let (cx, cy) = grid_to_physical_pixel(500, 500, &left_hidpi);
        assert_eq!((cx, cy), (-1280, 720));

        // Clamping out-of-range coordinates stays strictly inside target monitor
        let (lx, ly) = grid_to_physical_pixel(-50, 1200, &left_hidpi);
        assert_eq!(lx, -2560);
        assert!((1439..=1440).contains(&ly));

        // Primary 4K display at 200% DPI
        let primary_4k = MonitorRect {
            x: 0,
            y: 0,
            w: 3840,
            h: 2160,
            scale: 2.0,
        };
        let (px, py) = grid_to_physical_pixel(250, 750, &primary_4k);
        assert_eq!((px, py), (960, 1620));
    }

    #[test]
    fn clipboard_paste_heuristic_preserves_clipboard_for_normal_and_cyrillic_text() {
        assert!(!should_use_clipboard_paste(""));
        assert!(!should_use_clipboard_paste("hello"));
        assert!(!should_use_clipboard_paste("git status"));
        // Normal Cyrillic & multiline text now use per-codepoint KEYEVENTF_UNICODE
        // (with Shift+Enter in browsers) so user clipboard images/files are never destroyed.
        assert!(!should_use_clipboard_paste("Привет, как дела?"));
        assert!(!should_use_clipboard_paste("line1\nline2"));
        assert!(!should_use_clipboard_paste("this sentence is longer than 16 chars"));
        let long_single_line = "a".repeat(200);
        assert!(should_use_clipboard_paste(&long_single_line));
        assert!(!should_use_clipboard_paste(&format!("{long_single_line}\nsecond")));
        assert_eq!(paste_method_for_window(WindowKind::Other), PasteMethod::CtrlV);
        assert_eq!(paste_method_for_window(WindowKind::WindowsTerminal), PasteMethod::CtrlV);
        assert_eq!(paste_method_for_window(WindowKind::Console), PasteMethod::ShiftInsert);
        assert_eq!(paste_method_for_window(WindowKind::Mintty), PasteMethod::ShiftInsert);
    }
}
