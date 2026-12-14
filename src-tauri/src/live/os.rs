//! Operating system actions, window management, and input synthesis with terminal guard.

use std::collections::HashMap;
use std::path::Path;
use serde::{Deserialize, Serialize};

use crate::live::vision::{grid_to_physical, MonitorRect, VisionMode};
use crate::live::{LiveError, LiveErrorCode};
use crate::stt::dictation::{build_direct_sequence, send_key_actions, KeyAction};
use tauri::{Emitter, Manager};

const VK_RETURN: u16 = 13;
const VK_VOLUME_MUTE: u16 = 0xAD;
const VK_VOLUME_DOWN: u16 = 0xAE;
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
    Click { x: i32, y: i32, button: Button },
    MoveMouse { x: i32, y: i32 },
    Scroll { dx: i32, dy: i32 },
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

        OsAction::Click { .. }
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
        "LCTRL" | "RCTRL" | "CONTROL" => "CTRL".to_string(),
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

/// Maps key name to Windows Virtual-Key code.
pub fn map_key_to_vk(key: &str) -> Result<u16, String> {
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
        "ALT" | "LALT" | "RALT" => Ok(18),
        "SHIFT" | "LSHIFT" | "RSHIFT" => Ok(16),
        "WIN" | "LWIN" | "RWIN" | "SUPER" | "META" => Ok(91),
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
        _ => {
            // `len()` is byte length, so a single non-ASCII character falls through
            // to the error rather than producing a bogus virtual-key code.
            if let Some(ch) = upper.chars().next().filter(|_| upper.len() == 1) {
                if ch.is_ascii_alphanumeric() {
                    return Ok(ch as u16);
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
/// messengers) in addition to `apps.json`.
fn discover_start_menu_apps() -> HashMap<String, String> {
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

fn is_inside_home(path_str: &str) -> bool {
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
        dirs.push(std::path::PathBuf::from(home).join(".local").join("bin"));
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

/// Resolves an arbitrary executable or URL when the user opted into Full PC
/// Control (`access_level == Full`).
fn resolve_full_access_launch(query: &str) -> Option<(String, bool)> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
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

/// Executes a safe or armed OsAction in Rust (strict allowlist mode).
pub fn execute(
    action: OsAction,
    app: &tauri::AppHandle,
    last_monitor: Option<&MonitorRect>,
) -> Result<serde_json::Value, LiveError> {
    execute_with_access(action, app, last_monitor, false)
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
            use std::os::windows::process::CommandExt;
            let child = if open_via_explorer {
                // Explorer opens .lnk shortcuts and http(s) URLs directly with zero shell parsing.
                std::process::Command::new("explorer.exe")
                    .arg(&target_path)
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
            } else {
                let mut cmd = std::process::Command::new(&target_path);
                if !args.is_empty() {
                    cmd.args(&args);
                }
                let lower = target_path.to_ascii_lowercase();
                // Visible interactive shells (powershell/cmd/wt) should open normally if explicitly launched as apps.
                if !(lower.ends_with("powershell.exe") || lower.ends_with("cmd.exe") || lower.ends_with("wt.exe")) {
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }
                cmd.spawn()
            }
            .map_err(|e| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("Failed to spawn {target_path}: {e}"),
            })?;

            Ok(serde_json::json!({
                "ok": true,
                "pid": child.id(),
                "launched": target_path
            }))
        }

        OsAction::FocusWindow { title } => {
            let target_hwnd = resolve_window_hwnd(app, &title);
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
                None => Ok(serde_json::json!({ "ok": false, "error": "window_not_found" })),
            }
        }

        OsAction::WindowAction { title, action } => {
            let hwnd = match resolve_window_hwnd(app, &title) {
                Some(h) => h,
                None => return Ok(serde_json::json!({ "ok": false, "error": "window_not_found" })),
            };
            Ok(apply_window_action(hwnd, action)) // verified state, see fn
        }

        OsAction::TypeText { text } => {
            let initial_fg =
                unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
            if initial_fg.is_null() {
                return Ok(serde_json::json!({ "ok": false, "error": "no_foreground_window" }));
            }

            // Immediately before SendInput, check that focus has not changed
            let current_fg =
                unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
            if current_fg != initial_fg {
                return Ok(serde_json::json!({ "ok": false, "error": "focus_changed" }));
            }

            let seq = build_direct_sequence(&text);
            send_key_actions(&seq).map_err(|e| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("SendInput failed: {e}"),
            })?;

            Ok(serde_json::json!({ "ok": true }))
        }

        OsAction::PressKeys { keys } => {
            if is_chord_denylisted(&keys) {
                return Ok(serde_json::json!({ "ok": false, "error": "chord_not_allowed" }));
            }

            let initial_fg =
                unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
            if initial_fg.is_null() {
                return Ok(serde_json::json!({ "ok": false, "error": "no_foreground_window" }));
            }

            let mut vk_codes = Vec::new();
            for k in &keys {
                match map_key_to_vk(k) {
                    Ok(vk) => vk_codes.push(vk),
                    Err(_) => {
                        return Ok(serde_json::json!({ "ok": false, "error": "unknown_key" }));
                    }
                }
            }

            let mut actions = Vec::new();
            for &vk in &vk_codes {
                actions.push(KeyAction::KeyDown(vk));
            }
            for &vk in vk_codes.iter().rev() {
                actions.push(KeyAction::KeyUp(vk));
            }

            // Immediately before SendInput, check focus
            let current_fg =
                unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() };
            if current_fg != initial_fg {
                return Ok(serde_json::json!({ "ok": false, "error": "focus_changed" }));
            }

            send_key_actions(&actions).map_err(|e| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("SendInput failed: {e}"),
            })?;

            Ok(serde_json::json!({ "ok": true }))
        }

        OsAction::Click { x, y, button } => {
            let rect = match last_monitor {
                Some(r) => r,
                None => {
                    return Ok(serde_json::json!({ "ok": false, "error": "vision_required" }));
                }
            };
            let (vx, vy, vw, vh) = get_virtual_desktop_bounds();
            let (norm_x, norm_y) = grid_to_physical(x, y, rect, (vx, vy, vw, vh));

            send_mouse_click(norm_x, norm_y, button)?;
            // Cursor feedback for the panel overlay: grid coords in, physical
            // out. Emitted after the click lands so the UI never shows a
            // target the machine did not actually hit.
            let _ = app.emit(
                "live://cursor",
                serde_json::json!({ "x": x, "y": y, "action": "click" }),
            );
            Ok(serde_json::json!({ "ok": true }))
        }

        OsAction::MoveMouse { x, y } => {
            let rect = match last_monitor {
                Some(r) => r,
                None => {
                    return Ok(serde_json::json!({ "ok": false, "error": "vision_required" }));
                }
            };

            let (vx, vy, vw, vh) = get_virtual_desktop_bounds();
            let (norm_x, norm_y) = grid_to_physical(x, y, rect, (vx, vy, vw, vh));

            send_mouse_move(norm_x, norm_y)?;
            let _ = app.emit(
                "live://cursor",
                serde_json::json!({ "x": x, "y": y, "action": "move" }),
            );
            Ok(serde_json::json!({ "ok": true }))
        }

        OsAction::Scroll { dx, dy } => {
            send_mouse_scroll(dx, dy)?;
            Ok(serde_json::json!({ "ok": true }))
        }

        OsAction::Volume { delta } => {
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
            send_key_actions(&actions).map_err(|e| LiveError {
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

        OsAction::Shell { command, shell, cwd } => {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            use std::os::windows::process::CommandExt;
            let use_cmd = shell
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case("cmd"));
            let mut proc_cmd = if use_cmd {
                let mut c = std::process::Command::new("cmd.exe");
                c.args(["/C", &command]);
                c
            } else {
                let utf8_cmd = format!(
                    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; {command}"
                );
                let mut c = std::process::Command::new("powershell.exe");
                c.args(["-NoProfile", "-NonInteractive", "-Command", &utf8_cmd]);
                c
            };
            if let Some(dir) = cwd.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
                proc_cmd.current_dir(dir);
            }
            proc_cmd.creation_flags(CREATE_NO_WINDOW);
            let output = proc_cmd.output().map_err(|e| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("Failed to run shell command: {e}"),
            })?;

            let stdout = crate::live::types::bound_text(
                &String::from_utf8_lossy(&output.stdout),
                8000,
            );
            let stderr = crate::live::types::bound_text(
                &String::from_utf8_lossy(&output.stderr),
                4000,
            );
            let code = output.status.code().unwrap_or(-1);

            Ok(serde_json::json!({
                "ok": output.status.success(),
                "shell": if use_cmd { "cmd" } else { "powershell" },
                "exitCode": code,
                "stdout": stdout,
                "stderr": stderr
            }))
        }

        // Frame capture/send lives in dispatch (needs the outbound channel
        // and the user vision grant); this arm has neither, so it must
        // refuse rather than claim a look that never happened.
        OsAction::LookAtScreen { .. } => {
            Ok(serde_json::json!({ "ok": false, "error": "vision_required" }))
        }
    }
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
                true
            }
            _ => {
                let cmd = match action {
                    WindowAction::Minimize => wam::SW_MINIMIZE,
                    WindowAction::Maximize => wam::SW_MAXIMIZE,
                    _ => unreachable!(),
                };
                wam::ShowWindow(hwnd, cmd);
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

/// Tempo alias → Tauri «main» HWND exclusively (works tray-hidden/minimized,
/// fail-closed if absent). Other titles → external enumeration.
fn resolve_window_hwnd(app: &tauri::AppHandle, title: &str) -> Option<Hwnd> {
    if is_tempo_alias(title) {
        let win = app.get_webview_window("main")?;
        return win.hwnd().ok().map(|h| h.0 as Hwnd);
    }
    find_window_by_title(title)
}

pub fn list_open_windows() -> Vec<String> {
    unsafe extern "system" fn enum_proc(
        hwnd: Hwnd,
        lparam: windows_sys::Win32::Foundation::LPARAM,
    ) -> windows_sys::Win32::Foundation::BOOL {
        unsafe {
            let visible = windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible(hwnd) != 0;
            let iconic = windows_sys::Win32::UI::WindowsAndMessaging::IsIconic(hwnd) != 0;
            if visible || iconic {
                let mut title_buf = [0u16; 512];
                let len = windows_sys::Win32::UI::WindowsAndMessaging::GetWindowTextW(
                    hwnd,
                    title_buf.as_mut_ptr(),
                    512,
                );
                if len > 0 {
                    let title = String::from_utf16_lossy(&title_buf[..len as usize]);
                    let list = &mut *(lparam as *mut Vec<String>);
                    if !title.trim().is_empty() {
                        list.push(title);
                    }
                }
            }
            1
        }
    }

    let mut list = Vec::new();
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::EnumWindows(
            Some(enum_proc),
            &mut list as *mut Vec<String> as isize,
        );
    }
    list
}

fn find_window_by_title(title_query: &str) -> Option<Hwnd> {
    if title_query.trim().is_empty() {
        return None;
    }
    let query = title_query.trim().to_lowercase();
    struct Search {
        query: String,
        found_hwnd: Option<Hwnd>,
        own_pid: u32,
    }

    unsafe extern "system" fn enum_proc(
        hwnd: Hwnd,
        lparam: windows_sys::Win32::Foundation::LPARAM,
    ) -> windows_sys::Win32::Foundation::BOOL {
        use windows_sys::Win32::UI::WindowsAndMessaging as wam;
        unsafe {
            let search = &mut *(lparam as *mut Search);
            // Own-process windows (main + STT/overlays) never resolve here;
            // the main window goes exclusively through Tauri (see above).
            let mut pid: u32 = 0;
            wam::GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == search.own_pid {
                return 1;
            }
            if wam::IsWindowVisible(hwnd) == 0 && wam::IsIconic(hwnd) == 0 {
                return 1;
            }
            let mut title_buf = [0u16; 512];
            let len = wam::GetWindowTextW(hwnd, title_buf.as_mut_ptr(), 512);
            if len > 0
                && String::from_utf16_lossy(&title_buf[..len as usize])
                    .to_lowercase()
                    .contains(&search.query)
            {
                search.found_hwnd = Some(hwnd);
                return 0;
            }
            1
        }
    }

    let mut search = Search {
        own_pid: std::process::id(),
        query,
        found_hwnd: None,
    };
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::EnumWindows(
            Some(enum_proc),
            &mut search as *mut Search as isize,
        );
    }
    search.found_hwnd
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
        dwExtraInfo: 0,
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

fn send_mouse_click(norm_x: i32, norm_y: i32, button: Button) -> Result<(), LiveError> {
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

    let mut inputs: [INPUT; 3] = unsafe { std::mem::zeroed() };

    // 1. Move
    inputs[0].r#type = INPUT_MOUSE;
    inputs[0].Anonymous.mi = MOUSEINPUT {
        dx: norm_x,
        dy: norm_y,
        mouseData: 0,
        dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        time: 0,
        dwExtraInfo: 0,
    };

    // 2. Down
    inputs[1].r#type = INPUT_MOUSE;
    inputs[1].Anonymous.mi = MOUSEINPUT {
        dx: norm_x,
        dy: norm_y,
        mouseData: 0,
        dwFlags: down_flag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        time: 0,
        dwExtraInfo: 0,
    };

    // 3. Up
    inputs[2].r#type = INPUT_MOUSE;
    inputs[2].Anonymous.mi = MOUSEINPUT {
        dx: norm_x,
        dy: norm_y,
        mouseData: 0,
        dwFlags: up_flag | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
        time: 0,
        dwExtraInfo: 0,
    };

    let sent = unsafe { SendInput(3, inputs.as_mut_ptr(), std::mem::size_of::<INPUT>() as i32) };
    if sent == 3 {
        Ok(())
    } else {
        Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "SendInput mouse click failed".into(),
        })
    }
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
            dwExtraInfo: 0,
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
            dwExtraInfo: 0,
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
            OsAction::Click { x: 1, y: 1, button: Button::Left },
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
}
