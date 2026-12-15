//! Zero-LLM deterministic fast-path command parser (Russian & English).
//!
//! Inspired by Opensky's `local()` parser: handles obvious, unambiguous desktop
//! commands (scroll, click, open app, press shortcut, type text, label,
//! screenshot) in < 15 ms for $0 without sending a request to any model.

use super::os::{AnnotateKind, Button, OsAction};

/// Attempts to parse a short user text command into a direct `OsAction`.
/// Returns `None` for any natural-language or ambiguous prompt so it flows
/// normally to the LLM.
pub fn parse_fast_command(raw: &str) -> Option<OsAction> {
    let text = raw.trim().trim_end_matches(['.', '!', '?']).trim();
    if text.is_empty() || text.len() > 400 {
        return None;
    }
    let lower = text.to_lowercase();

    // 1. Scroll up / down (EN + RU)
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
                return Some(OsAction::Scroll {
                    dx: 0,
                    dy: dir * notches,
                });
            }
        }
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
    for prefix in ["open ", "открой ", "запусти "] {
        if let Some(rest) = strip_prefix_ci(text, prefix) {
            let app = rest.trim();
            // Avoid intercepting multi-clause sentences like "open chrome and search for cats"
            let word_count = app.split_whitespace().count();
            if !app.is_empty() && word_count <= 2 && !app.contains(',') {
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

    // 6. Direct type: "type Hello world" / "напечатай Привет"
    for prefix in ["type ", "напечатай "] {
        if let Some(rest) = strip_prefix_ci(text, prefix) {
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

fn normalize_ru_app_alias(app: &str) -> String {
    match app.to_lowercase().as_str() {
        "калькулятор" | "calculator" => "calc".into(),
        "блокнот" | "notes" | "textedit" => "notepad".into(),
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
}
