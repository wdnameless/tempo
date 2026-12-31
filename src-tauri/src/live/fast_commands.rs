//! Zero-LLM deterministic fast-path command parser (Russian & English).
//!
//! Inspired by Opensky's `local()` parser: handles obvious, unambiguous desktop
//! commands (scroll, click, open app, press shortcut, type text, label,
//! screenshot) in < 15 ms for $0 without sending a request to any model.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::os::{AnnotateKind, Button, OsAction};

/// Tracks the last local scroll direction (`-1` down, `+1` up) for 15 seconds
/// so follow-ups like "a little more" / "ещё чуть-чуть" scroll locally with
/// zero screenshots and zero LLM calls (Opensky `LocalCommands` parity).
static LAST_SCROLL_DIR: OnceLock<Mutex<Option<(i32, Instant)>>> = OnceLock::new();
const SCROLL_FOLLOWUP_TTL: Duration = Duration::from_secs(15);

fn record_scroll_dir(dir: i32) {
    let cell = LAST_SCROLL_DIR.get_or_init(|| Mutex::new(None));
    if let Ok(mut g) = cell.lock() {
        *g = Some((dir.signum(), Instant::now()));
    }
}

fn recent_scroll_dir() -> Option<i32> {
    let cell = LAST_SCROLL_DIR.get_or_init(|| Mutex::new(None));
    let g = cell.lock().ok()?;
    let (dir, at) = (*g)?;
    (at.elapsed() <= SCROLL_FOLLOWUP_TTL && dir != 0).then_some(dir)
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Shortcut {
    Rate(f32),
    Volume(f32),
    Minimize,
    Desktop(OsAction),
}

impl Shortcut {
    pub(super) fn handles(&self, tool: &str) -> bool {
        match self {
            Self::Rate(_) | Self::Volume(_) => matches!(tool, "tempo_set_speech_rate" | "tempo_config_update" | "os_volume"),
            Self::Minimize | Self::Desktop(_) => tool.starts_with("os_") || matches!(tool, "desktop_act" | "smart_agent_run" | "fs_list_dir" | "fs_search_files"),
        }
    }
}

fn folder_path(text: &str) -> Option<String> {
    let path = if let Some(tail) = text.strip_prefix("открой на диске ") {
        let (drive, folder) = tail.split_once(" папку ")?;
        if drive.len() != 1 || !drive.as_bytes()[0].is_ascii_alphabetic() { return None; }
        format!("{drive}:\\{folder}")
    } else {
        let tail = text.strip_prefix("открой папку ").or_else(|| text.strip_prefix("open folder "))?;
        if let Some((folder, drive)) = tail.rsplit_once(" на диске ") {
            let drive = drive.trim_end_matches(':');
            if drive.len() != 1 || !drive.as_bytes()[0].is_ascii_alphabetic() { return None; }
            format!("{drive}:\\{folder}")
        } else {
            tail.trim_matches('"').replace('/', "\\")
        }
    };
    let bytes = path.as_bytes();
    if bytes.len() < 4 || !bytes[0].is_ascii_alphabetic() || &bytes[1..3] != b":\\" { return None; }
    let rest = &path[3..];
    if rest.contains([':', '*', '?', '"', '|', '<', '>', ',', ';']) || rest.contains(" и ") || rest.contains(" and ")
        || rest.chars().any(char::is_control)
        || rest.split('\\').any(|s| s.is_empty() || s.trim() != s || s.ends_with('.')) { return None; }
    Some(path)
}

pub(super) fn shortcut(raw: &str, current_rate: f32) -> Option<Shortcut> {
    let text = raw.trim().trim_end_matches(['.', '!']).trim();
    if text.is_empty() || text.len() > 400 || text.ends_with('?') { return None; }
    let lower = text.to_lowercase();
    let rate = match lower.as_str() {
        "говори быстрее" | "ускорь речь" | "speak faster" => Some(current_rate + 0.1),
        "говори медленнее" | "замедли речь" | "speak slower" => Some(current_rate - 0.1),
        "обычная скорость речи" | "normal speech rate" => Some(1.0),
        _ => None,
    };
    if let Some(value) = rate {
        return Some(Shortcut::Rate(super::types::clamp_speech_rate(value)));
    }
    for prefix in ["сделай громкость ", "громкость ", "volume ", "set volume to "] {
        if let Some(value) = lower.strip_prefix(prefix) {
            let n = value.strip_suffix('%').or_else(|| value.strip_suffix(" процентов"))?.trim().parse::<u8>().ok()?;
            return (n <= 100).then_some(Shortcut::Volume(f32::from(n) / 100.0));
        }
    }
    if matches!(lower.as_str(), "сверни окно" | "minimize window") { return Some(Shortcut::Minimize); }
    if let Some(path) = folder_path(&lower) {
        return Some(Shortcut::Desktop(OsAction::LaunchApp { name: "explorer.exe".into(), args: vec![path] }));
    }
    for prefix in ["открой ", "запусти ", "переключись на ", "open ", "switch to "] {
        if let Some(target) = lower.strip_prefix(prefix) {
            let app = match target {
                "chrome" | "хром" | "google chrome" => "chrome",
                "обсидиан" | "obsidian" => "obsidian",
                "блокнот" | "notepad" => "notepad",
                "калькулятор" | "calculator" => "calc",
                "проводник" | "explorer" => "explorer",
                "powershell" | "power shell" | "windows powershell" | "пауршелл" | "пауэршелл" | "пауэр шелл" | "пауэршел" => "powershell",
                "cmd" | "командную строку" | "command prompt" => "cmd",
                "терминал" | "windows terminal" | "terminal" => "wt",
                "vs code" | "vscode" => "code",
                _ => return None,
            };
            return Some(Shortcut::Desktop(if prefix == "переключись на " || prefix == "switch to " {
                OsAction::FocusWindow { title: app.into() }
            } else {
                OsAction::LaunchApp { name: app.into(), args: vec![] }
            }));
        }
    }
    None
}

pub(super) fn note_body(raw: &str) -> Option<&str> {
    let text = raw.trim();
    let text = strip_prefix_ci(text, "пожалуйста, ").or_else(|| strip_prefix_ci(text, "пожалуйста ")).unwrap_or(text);
    let body = if let Some(tail) = ["создай заметку", "добавь заметку", "создать заметку", "create a note", "create note"]
        .iter().find_map(|prefix| strip_prefix_ci(text, prefix)) {
        tail
    } else {
        let tail = ["запиши в ", "записать в ", "добавь в ", "сохрани в ", "save to ", "add to ", "write in ", "write to ", "save in ", "add in "]
            .iter().find_map(|prefix| strip_prefix_ci(text, prefix))?;
        ["заметки", "ноутсы", "ноутс", "notes"].iter()
            .find_map(|name| strip_prefix_ci(tail.trim_start(), name))?
    };
    if !body.is_empty() && !body.starts_with(|c: char| c.is_whitespace() || ":,.!—–".contains(c)) {
        return None;
    }
    let body = body.trim_start();
    Some(body.strip_prefix([':', ',', '.', '!', '—', '–']).unwrap_or(body).trim_start())
}

pub(super) fn is_resume_command(raw: &str) -> bool {
    matches!(raw.trim().trim_end_matches(['.', '!', '?']).trim_end().to_lowercase().as_str(),
        "продолжай" | "продолжить" | "возобнови" | "сними с паузы" | "resume" | "continue")
}

pub(super) fn is_stop_command(raw: &str) -> bool {
    let text = raw.trim().trim_end_matches(['.', '!', '?', '…']).trim_end().to_lowercase();
    matches!(text.as_str(), "стоп" | "остановись" | "хватит" | "отмена" | "не туда" | "stop" | "stop now" | "cancel")
}

pub(super) fn is_correction(raw: &str) -> bool {
    let text = raw.trim().to_lowercase();
    ["не туда,", "нет,", "нет, лучше", "вместо этого", "actually,", "instead,", "no,"]
        .iter()
        .any(|prefix| text.strip_prefix(prefix).is_some_and(|rest| {
            rest.starts_with(char::is_whitespace) && !rest.trim().is_empty()
        }))
}

pub(super) fn action_target_is_fresh(
    action: &OsAction,
    current_foreground_title: Option<&str>,
) -> bool {
    match action {
        OsAction::WindowAction {
            title,
            action: super::os::WindowAction::Minimize,
        } => current_foreground_title.is_some_and(|current| {
            let title = title.trim();
            !title.is_empty() && current.trim().eq_ignore_ascii_case(title)
        }),
        _ => true,
    }
}

/// Returns true if `process_name` is a known desktop web browser (used to gate
/// browser-only fast chords so `Ctrl+T` / `Alt+Left` / `Ctrl+R` never misfire in IDEs).
pub fn is_browser_process(process_name: &str) -> bool {
    let stem = process_name
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(process_name)
        .trim()
        .to_ascii_lowercase();
    let stem = stem.strip_suffix(".exe").unwrap_or(&stem);
    matches!(
        stem,
        "chrome"
            | "msedge"
            | "firefox"
            | "brave"
            | "opera"
            | "vivaldi"
            | "arc"
            | "browser"
            | "yandex"
            | "zen"
            | "thorium"
            | "chromium"
    )
}

/// Attempts to parse a short user text command into a direct `OsAction`,
/// optionally gating browser-only chords on `active_process` (Freefall `instant.py` parity).
pub fn parse_fast_command(raw: &str) -> Option<OsAction> {
    parse_fast_command_for_process(raw, None)
}

pub fn parse_fast_command_for_process(raw: &str, active_process: Option<&str>) -> Option<OsAction> {
    let text = raw.trim().trim_end_matches(['.', '!']).trim();
    if text.is_empty() || text.len() > 400 || text.ends_with('?') {
        return None;
    }
    let lower = text.to_lowercase();

    if let Some(Shortcut::Desktop(action)) = shortcut(raw, 1.0) {
        return Some(action);
    }
    if lower.starts_with("открой папку ") || lower.starts_with("open folder ") {
        return None;
    }

    // 0. Direct zero-LLM search URLs (EN + RU: "search youtube for ...", "найди на ютубе ...")
    for (prefix, engine) in [
        ("search youtube for ", "youtube"),
        ("search google for ", "google"),
        ("search github for ", "github"),
        ("search wikipedia for ", "wikipedia"),
        ("найди на ютубе ", "youtube"),
        ("поищи на ютубе ", "youtube"),
        ("найди в гугле ", "google"),
        ("поищи в гугле ", "google"),
        ("найди на гитхабе ", "github"),
        ("найди в википедии ", "wikipedia"),
        ("найди в яндексе ", "yandex"),
    ] {
        if let Some(q) = lower.strip_prefix(prefix) {
            // Preserve original casing from `text`
            let orig_q = text.chars().skip(prefix.chars().count()).collect::<String>();
            if let Some(url) = super::open_links::build_search_url(engine, &orig_q) {
                return Some(OsAction::LaunchApp {
                    name: url,
                    args: Vec::new(),
                });
            }
            let _ = q;
        }
    }

    // 0b. Page-proportional scroll (Freefall `instant.py` parity)
    for (phrase, dir, notches) in [
        ("scroll down half a page", -1, 4),
        ("scroll up half a page", 1, 4),
        ("полстраницы вниз", -1, 4),
        ("полстраницы вверх", 1, 4),
        ("scroll down a page", -1, 8),
        ("scroll up a page", 1, 8),
        ("scroll down 2 pages", -1, 16),
        ("scroll up 2 pages", 1, 16),
        ("2 страницы вниз", -1, 16),
        ("2 страницы вверх", 1, 16),
    ] {
        if lower == phrase {
            record_scroll_dir(dir);
            return Some(OsAction::Scroll {
                dx: 0,
                dy: dir * notches,
            });
        }
    }

    // 1. Scroll up / down (EN + RU) + small increments + 15s stateful follow-up
    if matches!(
        lower.as_str(),
        "a little more"
            | "a bit more"
            | "scroll a bit more"
            | "ещё чуть-чуть"
            | "еще чуть-чуть"
            | "ещё немного"
            | "еще немного"
            | "прокрути ещё"
            | "прокрути еще"
    ) {
        if let Some(dir) = recent_scroll_dir() {
            record_scroll_dir(dir);
            return Some(OsAction::Scroll { dx: 0, dy: dir * 2 });
        }
        return None;
    }
    if matches!(
        lower.as_str(),
        "scroll down a bit" | "scroll down a little" | "прокрути чуть вниз" | "чуть ниже"
    ) {
        record_scroll_dir(-1);
        return Some(OsAction::Scroll { dx: 0, dy: -2 });
    }
    if matches!(
        lower.as_str(),
        "scroll up a bit" | "scroll up a little" | "прокрути чуть вверх" | "чуть выше"
    ) {
        record_scroll_dir(1);
        return Some(OsAction::Scroll { dx: 0, dy: 2 });
    }
    for (prefix, dir) in [
        ("scroll down", -1),
        ("scroll up", 1),
        ("прокрути вниз", -1),
        ("прокрутить вниз", -1),
        ("листай вниз", -1),
        ("вниз", -1),
        ("прокрути вверх", 1),
        ("прокрутить вверх", 1),
        ("листай вверх", 1),
        ("вверх", 1),
    ] {
        if lower == prefix {
            record_scroll_dir(dir);
            return Some(OsAction::Scroll {
                dx: 0,
                dy: dir * 5,
            });
        }
        if let Some(rest) = lower.strip_prefix(prefix).and_then(|s| s.strip_prefix(' ')) {
            if let Ok(amount) = rest.trim().parse::<i32>() {
                // Convert either notch counts (1..=30) or pixel-like numbers (e.g. 600 -> 5 notches)
                let notches = if amount.abs() > 30 {
                    (amount.abs() / 120).clamp(1, 25)
                } else {
                    amount.abs().clamp(1, 25)
                };
                record_scroll_dir(dir);
                return Some(OsAction::Scroll {
                    dx: 0,
                    dy: dir * notches,
                });
            }
        }
    }

    // 1b. Zero-LLM browser, navigation & text shortcuts (browser-only chords gated on active process)
    let browser_chord: Option<&[&str]> = match lower.as_str() {
        "new tab" | "open a new tab" | "новая вкладка" | "открой новую вкладку" => Some(&["CTRL", "T"]),
        "close tab" | "закрой вкладку" => Some(&["CTRL", "W"]),
        "reopen closed tab" | "верни вкладку" | "открой закрытую вкладку" => Some(&["CTRL", "SHIFT", "T"]),
        "next tab" | "go to the next tab" | "следующая вкладка" => Some(&["CTRL", "TAB"]),
        "previous tab" | "предыдущая вкладка" => Some(&["CTRL", "SHIFT", "TAB"]),
        "go back" | "назад" => Some(&["ALT", "LEFT"]),
        "go forward" | "вперёд" | "вперед" => Some(&["ALT", "RIGHT"]),
        "address bar" | "адресная строка" => Some(&["CTRL", "L"]),
        "find on page" | "поиск на странице" => Some(&["CTRL", "F"]),
        "reload" | "reload page" | "обнови страницу" => Some(&["CTRL", "R"]),
        _ => None,
    };
    if let Some(keys) = browser_chord {
        // When active_process is known and NOT a browser, let the planner decide instead of misfiring in IDEs
        if active_process.is_none_or(is_browser_process) {
            return Some(OsAction::PressKeys {
                keys: keys.iter().map(|s| (*s).to_string()).collect(),
            });
        }
        return None;
    }

    let nav_chord: Option<&[&str]> = match lower.as_str() {
        "zoom in" | "приблизь" | "увеличь масштаб" => Some(&["CTRL", "PLUS"]),
        "zoom out" | "отдали" | "уменьши масштаб" => Some(&["CTRL", "MINUS"]),
        "reset zoom" | "сбрось масштаб" => Some(&["CTRL", "0"]),
        "select all" | "выдели всё" | "выдели все" => Some(&["CTRL", "A"]),
        "copy selection" | "скопируй" => Some(&["CTRL", "C"]),
        "page up" | "страница вверх" => Some(&["PAGEUP"]),
        "page down" | "страница вниз" => Some(&["PAGEDOWN"]),
        "switch apps" | "переключи окно" => Some(&["ALT", "TAB"]),
        _ => None,
    };
    if let Some(keys) = nav_chord {
        return Some(OsAction::PressKeys {
            keys: keys.iter().map(|s| (*s).to_string()).collect(),
        });
    }

    // 2. Screenshot -> copy full screen to clipboard
    if matches!(
        lower.as_str(),
        "screenshot" | "скриншот" | "снимок экрана" | "сделай скриншот"
    ) {
        return Some(OsAction::CopyRegion {
            x: 0,
            y: 0,
            w: 1000,
            h: 1000,
        });
    }

    // 3. Volume quick commands
    if matches!(lower.as_str(), "тише" | "volume down" | "убавь громкость") {
        return Some(OsAction::Volume { delta: -10 });
    }
    if matches!(lower.as_str(), "громче" | "volume up" | "прибавь громкость") {
        return Some(OsAction::Volume { delta: 10 });
    }

    // 4. Open app (single token / known short app name, no extra prose)
    // Built-in TEMPO screens (notes, alarms, timer, settings, etc.) must NEVER
    // be hijacked into an external `LaunchApp` (e.g. "open notes" -> notepad).
    for prefix in ["open ", "открой ", "запусти "] {
        if let Some(rest) = strip_prefix_ci(text, prefix) {
            let app = rest.trim();
            if is_builtin_tempo_screen_target(app) {
                return None;
            }
            // Avoid intercepting multi-clause sentences like "open chrome and search for cats"
            let word_count = app.split_whitespace().count();
            if !app.is_empty() && word_count <= 2 && !app.contains(',') {
                if let Some(site_url) = super::open_links::lookup_curated_site(app) {
                    return Some(OsAction::LaunchApp {
                        name: site_url.to_string(),
                        args: Vec::new(),
                    });
                }
                let normalized = normalize_ru_app_alias(app);
                return Some(OsAction::LaunchApp {
                    name: normalized,
                    args: Vec::new(),
                });
            }
        }
    }

    // 5. Press shortcut: "press ctrl+c", "press primary+s", "нажми ctrl+v"
    for prefix in ["press ", "нажми "] {
        if let Some(rest) = strip_prefix_ci(text, prefix) {
            let chord = rest.trim();
            if !chord.is_empty() && !chord.contains(' ') {
                let keys: Vec<String> = chord
                    .split('+')
                    .map(|k| {
                        let k = k.trim();
                        if k.eq_ignore_ascii_case("primary") {
                            "CTRL".to_string()
                        } else {
                            k.to_uppercase()
                        }
                    })
                    .filter(|k| !k.is_empty())
                    .collect();
                if !keys.is_empty() && keys.len() <= 5 {
                    return Some(OsAction::PressKeys { keys });
                }
            }
        }
    }

    for prefix in ["type ", "напечатай ", "вставь текст: ", "введи текст: ", "paste text: "] {
        if let Some(rest) = strip_prefix_ci(raw.trim(), prefix) {
            if !rest.is_empty() {
                return Some(OsAction::TypeText {
                    text: rest.to_string(),
                });
            }
        }
    }

    // 7. Overlay label: "label Hello" / "метка Привет"
    for prefix in ["label ", "метка "] {
        if let Some(rest) = strip_prefix_ci(text, prefix) {
            let label = rest.trim();
            if !label.is_empty() {
                return Some(OsAction::Annotate {
                    kind: AnnotateKind::Label,
                    x: 500,
                    y: 400,
                    w: 0,
                    h: 0,
                    text: label.to_string(),
                });
            }
        }
    }

    // 8. Click at current cursor position ("click", "double click", "right click", "клик")
    if matches!(lower.as_str(), "click" | "клик" | "кликни") {
        return Some(OsAction::ClickAtCursor {
            button: Button::Left,
            count: 1,
        });
    }
    if matches!(lower.as_str(), "double click" | "двойной клик") {
        return Some(OsAction::ClickAtCursor {
            button: Button::Left,
            count: 2,
        });
    }
    if matches!(lower.as_str(), "right click" | "правый клик") {
        return Some(OsAction::ClickAtCursor {
            button: Button::Right,
            count: 1,
        });
    }

    None
}

fn strip_prefix_ci<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let prefix_chars = prefix.chars().count();
    let head: String = text.chars().take(prefix_chars).collect();
    if head.to_lowercase() == prefix {
        let byte_len = head.len();
        Some(&text[byte_len..])
    } else {
        None
    }
}

/// Returns true when the target names a built-in TEMPO screen rather than an
/// external OS application, so "открой заметки" / "open notes" routes to TEMPO
/// navigation instead of `LaunchApp`.
pub(super) fn is_builtin_tempo_screen_target(app: &str) -> bool {
    matches!(
        app.trim().to_lowercase().as_str(),
        "заметки"
            | "заметку"
            | "ноутсы"
            | "ноутс"
            | "notes"
            | "будильник"
            | "будильники"
            | "alarms"
            | "таймер"
            | "помодоро"
            | "timer"
            | "pomodoro"
            | "рисунки"
            | "доску"
            | "drawings"
            | "записи"
            | "recordings"
            | "переводчик"
            | "translator"
            | "интервью"
            | "interview"
            | "статистика"
            | "статистику"
            | "stats"
            | "настройки"
            | "settings"
            | "чат"
            | "chat"
            | "живой режим"
            | "live"
    )
}

fn normalize_ru_app_alias(app: &str) -> String {
    match app.to_lowercase().as_str() {
        "калькулятор" | "calculator" => "calc".into(),
        "блокнот" | "notepad" | "textedit" => "notepad".into(),
        "проводник" | "файлы" | "files" => "explorer".into(),
        "хром" | "браузер" => "chrome".into(),
        "терминал" => "wt".into(),
        _ => app.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn note_dictation_preserves_the_body_and_excludes_other_commands() {
        for text in ["Запиши в ноутсы: План\n1. Тест!", "Сохрани в Notes План\n1. Тест!", "добавь в заметки — План\n1. Тест!"] {
            assert_eq!(note_body(text), Some("План\n1. Тест!"));
        }
        assert_eq!(note_body("Запиши в заметки."), Some(""));
        assert_eq!(note_body("Создай заметку: - пункт"), Some("- пункт"));
        assert_eq!(note_body("Запиши в Notes: -10 градусов"), Some("-10 градусов"));
        for text in ["открой заметки", "не запиши в заметки текст", "запиши в NotesApp текст", "покажи как записать в ноутсы"] {
            assert_eq!(note_body(text), None);
        }
        // Built-in TEMPO screens must NEVER launch external apps like Notepad.
        for nav in ["открой заметки", "open notes", "открой ноутсы", "открой будильники", "open settings", "открой таймер"] {
            assert_eq!(parse_fast_command(nav), None, "{nav} must route to TEMPO navigation");
        }
        assert_eq!(
            parse_fast_command("открой блокнот"),
            Some(OsAction::LaunchApp { name: "notepad".into(), args: Vec::new() })
        );
    }

    #[test]
    fn spoken_shortcuts_only_accept_single_explicit_actions() {
        for question in ["Открой Chrome?", "open calculator?!", "нажми Enter?"] {
            assert_eq!(parse_fast_command(question), None, "{question}");
        }
        for text in ["Открой папку session logs на диске D.", "Открой на диске D папку session logs!", r"Open folder D:\session logs"] {
            assert_eq!(shortcut(text, 1.0), Some(Shortcut::Desktop(OsAction::LaunchApp {
                name: "explorer.exe".into(), args: vec![r"d:\session logs".into()]
            })));
        }
        for text in ["открой папку .. на диске D", "открой папку a и напиши b на диске D", "open folder \\\\server\\share", "не открой Chrome", "открой Chrome?", "громкость 103%", "сверни окно и запусти игру"] {
            assert_eq!(shortcut(text, 1.0), None, "{text}");
        }
        for text in ["Открой PowerShell", "запусти Power Shell!", "Open Windows PowerShell"] {
            assert_eq!(shortcut(text, 1.0), Some(Shortcut::Desktop(OsAction::LaunchApp {
                name: "powershell".into(), args: vec![]
            })));
        }
        assert_eq!(shortcut("открой PowerShell и запусти сервер", 1.0), None);
        assert_eq!(shortcut("говори быстрее", 1.5), Some(Shortcut::Rate(1.5)));
        assert_eq!(shortcut("Сделай громкость 50%", 1.0), Some(Shortcut::Volume(0.5)));
        assert_eq!(shortcut("переключись на Обсидиан", 1.0), Some(Shortcut::Desktop(OsAction::FocusWindow { title:"obsidian".into() })));
    }

    #[test]
    fn minimize_action_must_still_match_current_foreground() {
        let minimize = OsAction::WindowAction {
            title: "Notes — Editor".into(),
            action: crate::live::os::WindowAction::Minimize,
        };
        assert!(action_target_is_fresh(&minimize, Some("Notes — Editor")));
        assert!(action_target_is_fresh(&minimize, Some("notes — editor")));
        assert!(!action_target_is_fresh(&minimize, Some("Terminal")));
        assert!(!action_target_is_fresh(&minimize, None));
        assert!(action_target_is_fresh(
            &OsAction::LaunchApp {
                name: "notepad".into(),
                args: vec![],
            },
            None,
        ));
    }

    #[test]
    fn stop_and_correction_require_direct_intent() {
        assert!(is_resume_command("Продолжай!"));
        assert!(is_resume_command("Resume"));
        assert!(!is_resume_command("не продолжай"));
        for text in [" Стоп! ", "Не туда.", "STOP NOW", "отмена", "Cancel!"] {
            assert!(is_stop_command(text));
            assert!(!is_correction(text));
        }
        for text in ["Нет, лучше открой почту", "не туда, правее", "Instead, open mail"] {
            assert!(is_correction(text));
            assert!(!is_stop_command(text));
        }
        for text in ["напиши стоп", "«стоп»", "вместо этогофайла", "no,", "stop recording"] {
            assert!(!is_stop_command(text));
            assert!(!is_correction(text));
        }
    }

    #[test]
    fn parses_en_and_ru_scroll_commands() {
        assert_eq!(
            parse_fast_command("scroll down"),
            Some(OsAction::Scroll { dx: 0, dy: -5 })
        );
        assert_eq!(
            parse_fast_command("scroll up 600"),
            Some(OsAction::Scroll { dx: 0, dy: 5 })
        );
        assert_eq!(
            parse_fast_command("Прокрути вниз 3"),
            Some(OsAction::Scroll { dx: 0, dy: -3 })
        );
        assert_eq!(
            parse_fast_command("листай вверх!"),
            Some(OsAction::Scroll { dx: 0, dy: 5 })
        );
    }

    #[test]
    fn literal_insertion_preserves_punctuation_and_excludes_indirect_requests() {
        for cmd in ["Напечатай Тест!", "Вставь текст: Тест!", "Paste text: Тест!"] {
            assert_eq!(parse_fast_command(cmd), Some(OsAction::TypeText { text: "Тест!".into() }));
        }
        assert_eq!(parse_fast_command("вставь текст в заметки"), None);
    }

    #[test]
    fn parses_shortcuts_with_primary_alias() {
        assert_eq!(
            parse_fast_command("press primary+c"),
            Some(OsAction::PressKeys {
                keys: vec!["CTRL".into(), "C".into()]
            })
        );
        assert_eq!(
            parse_fast_command("нажми ctrl+shift+s"),
            Some(OsAction::PressKeys {
                keys: vec!["CTRL".into(), "SHIFT".into(), "S".into()]
            })
        );
    }

    #[test]
    fn parses_apps_labels_screenshot_and_clicks() {
        assert_eq!(
            parse_fast_command("открой калькулятор"),
            Some(OsAction::LaunchApp {
                name: "calc".into(),
                args: vec![]
            })
        );
        assert_eq!(
            parse_fast_command("скриншот"),
            Some(OsAction::CopyRegion {
                x: 0,
                y: 0,
                w: 1000,
                h: 1000
            })
        );
        assert_eq!(
            parse_fast_command("label Hello"),
            Some(OsAction::Annotate {
                kind: AnnotateKind::Label,
                x: 500,
                y: 400,
                w: 0,
                h: 0,
                text: "Hello".into()
            })
        );
        assert_eq!(
            parse_fast_command("double click"),
            Some(OsAction::ClickAtCursor {
                button: Button::Left,
                count: 2
            })
        );
    }

    #[test]
    fn ignores_natural_language_requests() {
        assert_eq!(parse_fast_command("открой chrome и найди погоду в москве"), None);
        assert_eq!(parse_fast_command("покажи где кнопка сохранить"), None);
        assert_eq!(parse_fast_command("как дела"), None);
    }

    #[test]
    fn opensky_navigation_shortcuts_and_stateful_scroll_followup() {
        assert_eq!(
            parse_fast_command("новая вкладка"),
            Some(OsAction::PressKeys { keys: vec!["CTRL".into(), "T".into()] })
        );
        assert_eq!(
            parse_fast_command("zoom in"),
            Some(OsAction::PressKeys { keys: vec!["CTRL".into(), "PLUS".into()] })
        );
        assert_eq!(
            parse_fast_command("scroll down"),
            Some(OsAction::Scroll { dx: 0, dy: -5 })
        );
        assert_eq!(
            parse_fast_command("ещё чуть-чуть"),
            Some(OsAction::Scroll { dx: 0, dy: -2 })
        );
        assert_eq!(
            parse_fast_command("scroll up a bit"),
            Some(OsAction::Scroll { dx: 0, dy: 2 })
        );
        assert_eq!(
            parse_fast_command("a little more"),
            Some(OsAction::Scroll { dx: 0, dy: 2 })
        );
    }
}
