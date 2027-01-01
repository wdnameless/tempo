//! Unified Skydive/Freefall-style `desktop_act(lines)` command executor with
//! semantic `@"target"` UI resolution (UIA -> WinRT OCR -> Vision Grounding),
//! smart app/folder aliases (Opensky parity), and local click-patch verification.

use std::time::Duration;

use base64::Engine as _;
use serde_json::{json, Value};

use super::os::{self, Button, ExecuteOptions, OsAction};
use super::vision::{self, MonitorRect, VisionMode};
use super::{executor, grounding, uia, LiveManager};

pub const MAX_ACT_LINES: usize = 24;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActTarget {
    Semantic(String),
    Grid(i32, i32),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ActCmd {
    Click {
        target: ActTarget,
        button: Button,
        count: u8,
    },
    Move {
        target: ActTarget,
    },
    Hover {
        target: ActTarget,
    },
    Drag {
        from: ActTarget,
        to: ActTarget,
        button: Button,
    },
    Scroll {
        target: Option<ActTarget>,
        dx: i32,
        dy: i32,
    },
    /// Dexter-style bounded scroll loop until a semantic text/control becomes visible.
    ScrollUntil {
        target: String,
        dy: i32,
    },
    Type {
        text: String,
    },
    Press {
        keys: Vec<String>,
    },
    Open {
        target: String,
    },
    Wait {
        ms: u64,
    },
    /// Freefall v0.6.0 semantic wait: polls UIA controls (skipping password fields)
    /// until `text` appears (up to `ms`, max 5000ms); halts trailing lines on timeout.
    WaitFor {
        text: String,
        ms: u64,
    },
    /// Freefall v0.6.0 semantic wait: polls UIA controls (skipping password fields)
    /// until `text` disappears (up to `ms`, max 5000ms); halts trailing lines on timeout.
    WaitGone {
        text: String,
        ms: u64,
    },
    /// High-resolution native close-up crop (`x y w h` in 0..1000, 10<=w,h<=500).
    /// Opensky `zoom.js` parity: read-only, runs alone, returns JPEG q=92 crop.
    Zoom {
        x: i32,
        y: i32,
        w: i32,
        h: i32,
    },
}

fn unescape_quoted(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next() {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some('"') => out.push('"'),
                Some('\\') => out.push('\\'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            }
        } else {
            out.push(c);
        }
    }
    out
}

fn extract_quoted(rest: &str) -> Option<(String, &str)> {
    let trimmed = rest.trim_start();
    let open = trimmed.chars().next()?;
    let close = match open {
        '"' => '"',
        '\'' => '\'',
        '«' => '»',
        '“' => '”',
        '‘' => '’',
        _ => return None,
    };
    let open_len = open.len_utf8();
    let after_open = &trimmed[open_len..];
    let mut escaped = false;
    for (byte_idx, ch) in after_open.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' && open == '"' {
            escaped = true;
            continue;
        }
        if ch == close {
            let inner = &after_open[..byte_idx];
            let tail = after_open[byte_idx + ch.len_utf8()..].trim();
            return Some((unescape_quoted(inner), tail));
        }
    }
    None
}

fn extract_open_target(rest: &str) -> String {
    let trimmed = rest.trim();
    let Some(open) = trimmed.chars().next() else {
        return String::new();
    };
    let close = match open {
        '"' => '"',
        '\'' => '\'',
        '«' => '»',
        '“' => '”',
        '‘' => '’',
        _ => return trimmed.to_string(),
    };
    let after_open = &trimmed[open.len_utf8()..];
    match after_open.find(close) {
        Some(idx) => after_open[..idx].to_string(),
        None => trimmed.to_string(),
    }
}

/// Extracts 1..=12 action lines from tool arguments, tolerating Gemini Live's
/// tendency to stringify JSON arrays (`lines: "[\"click 575 817\"]"`), send
/// newline-separated strings, or use alias keys (`actions`, `commands`, `line`).
pub fn extract_act_lines(args: &Value) -> Vec<String> {
    let raw_field = args
        .get("lines")
        .or_else(|| args.get("actions"))
        .or_else(|| args.get("commands"))
        .or_else(|| args.get("steps"))
        .or_else(|| args.get("command"))
        .or_else(|| args.get("line"));

    match raw_field {
        Some(Value::Array(arr)) => arr
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .collect(),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Vec::new();
            }
            if trimmed.starts_with('[') {
                if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(trimmed) {
                    let parsed: Vec<String> = arr
                        .iter()
                        .filter_map(|v| v.as_str().map(|item| item.trim().to_string()))
                        .filter(|item| !item.is_empty())
                        .collect();
                    if !parsed.is_empty() {
                        return parsed;
                    }
                }
            }
            trimmed
                .lines()
                .map(|l| l.trim().to_string())
                .filter(|l| !l.is_empty())
                .collect()
        }
        _ => Vec::new(),
    }
}

/// Parses a `[0..=1000]` grid coordinate pair such as `480,450`, `(480, 450)`,
/// `[480, 450]`, `480 450`, `x=500 y=830`, `x=500, y=830`, or `x:500 y:830`
/// so coordinate clicks execute in 0 ms instead of falling through into OCR/UIA.
fn parse_grid_pair(raw: &str) -> Option<(i32, i32)> {
    let trimmed = raw
        .trim()
        .trim_start_matches(['(', '['])
        .trim_end_matches([')', ']'])
        .trim();

    let strip_axis = |tok: &str, axis: char| -> Option<i32> {
        let t = tok.trim().trim_end_matches([',', ';']);
        let lower = t.to_ascii_lowercase();
        let num_str = if let Some(rest) = lower.strip_prefix(&format!("{axis}=")) {
            rest
        } else if let Some(rest) = lower.strip_prefix(&format!("{axis}:")) {
            rest
        } else {
            t
        };
        num_str.trim().parse::<i32>().ok()
    };

    let (a, b) = if let Some((x_s, y_s)) = trimmed.split_once(',') {
        (x_s.trim(), y_s.trim())
    } else {
        let mut parts = trimmed.split_whitespace();
        let x_s = parts.next()?;
        let y_s = parts.next()?;
        if parts.next().is_some() {
            return None;
        }
        (x_s, y_s)
    };
    let x = strip_axis(a, 'x')?;
    let y = strip_axis(b, 'y')?;
    if (0..=1000).contains(&x) && (0..=1000).contains(&y) {
        Some((x, y))
    } else {
        None
    }
}

fn parse_target(rest: &str) -> Result<(ActTarget, &str), String> {
    let t = rest.trim_start();
    if let Some(after_at) = t.strip_prefix('@') {
        if let Some((label, tail)) = extract_quoted(after_at) {
            let trimmed = label.trim();
            if trimmed.is_empty() {
                return Err("empty_semantic_target".into());
            }
            if let Some((x, y)) = parse_grid_pair(trimmed) {
                return Ok((ActTarget::Grid(x, y), tail));
            }
            return Ok((ActTarget::Semantic(trimmed.to_string()), tail));
        }
        let mut parts = after_at.splitn(2, char::is_whitespace);
        let token = parts.next().unwrap_or("").trim();
        let tail = parts.next().unwrap_or("").trim();
        if token.is_empty() {
            return Err("empty_semantic_target".into());
        }
        if let Some((x, y)) = parse_grid_pair(token) {
            return Ok((ActTarget::Grid(x, y), tail));
        }
        // Handle `@480 450 [tail]` or `@x=480 y=450 [tail]` as grid coordinates too.
        let mut tail_parts = tail.splitn(2, char::is_whitespace);
        let second = tail_parts.next().unwrap_or("").trim();
        let rest_tail = tail_parts.next().unwrap_or("").trim();
        if !second.is_empty() {
            if let Some((x, y)) = parse_grid_pair(&format!("{token} {second}")) {
                return Ok((ActTarget::Grid(x, y), rest_tail));
            }
        }
        return Ok((ActTarget::Semantic(token.to_string()), tail));
    }
    if let Some((label, tail)) = extract_quoted(t) {
        let trimmed = label.trim();
        if trimmed.is_empty() {
            return Err("empty_semantic_target".into());
        }
        if let Some((x, y)) = parse_grid_pair(trimmed) {
            return Ok((ActTarget::Grid(x, y), tail));
        }
        return Ok((ActTarget::Semantic(trimmed.to_string()), tail));
    }
    if let Some((x, y)) = parse_grid_pair(t) {
        return Ok((ActTarget::Grid(x, y), ""));
    }
    let mut parts = t.splitn(2, char::is_whitespace);
    let first = parts.next().unwrap_or("").trim();
    let after_first = parts.next().unwrap_or("").trim();
    if let Some((x, y)) = parse_grid_pair(first) {
        return Ok((ActTarget::Grid(x, y), after_first));
    }
    let mut after_parts = after_first.splitn(2, char::is_whitespace);
    let second = after_parts.next().unwrap_or("").trim();
    let rest_tail = after_parts.next().unwrap_or("").trim();
    if !second.is_empty() {
        if let Some((x, y)) = parse_grid_pair(&format!("{first} {second}")) {
            return Ok((ActTarget::Grid(x, y), rest_tail));
        }
    }
    if !t.is_empty() {
        return Ok((ActTarget::Semantic(t.to_string()), ""));
    }
    Err("missing_target".into())
}

/// Normalizes a shortcut chord like `primary+l` or `ctrl + shift + t` into key tokens.
pub fn parse_chord(raw: &str) -> Result<Vec<String>, String> {
    let cleaned = raw.trim().trim_matches('"').trim_matches('\'');
    if cleaned.is_empty() {
        return Err("empty_key_chord".into());
    }
    let keys: Vec<String> = cleaned
        .split('+')
        .map(os::normalize_key)
        .filter(|k| !k.is_empty())
        .collect();
    if keys.is_empty() {
        return Err("empty_key_chord".into());
    }
    if os::is_chord_denylisted(&keys) {
        return Err("shortcut_blocked_by_safety".into());
    }
    Ok(keys)
}

/// Resolves human-friendly app and folder aliases (Opensky parity) into
/// launchable targets `(program_or_uri, args)`.
pub fn resolve_open_alias(raw: &str) -> (String, Vec<String>) {
    let trimmed = raw.trim().trim_matches('"').trim_matches('\'');
    let lower = trimmed.to_ascii_lowercase();
    let user_folder = |sub: &str| -> (String, Vec<String>) {
        if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
            let p = std::path::PathBuf::from(home).join(sub);
            return ("explorer.exe".into(), vec![p.to_string_lossy().to_string()]);
        }
        ("explorer.exe".into(), Vec::new())
    };
    match lower.as_str() {
        "downloads" | "загрузки" => user_folder("Downloads"),
        "documents" | "документы" => user_folder("Documents"),
        "desktop" | "рабочий стол" => user_folder("Desktop"),
        "pictures" | "изображения" => user_folder("Pictures"),
        "videos" | "видео" => user_folder("Videos"),
        "files" | "explorer" | "проводник" | "finder" => ("explorer.exe".into(), Vec::new()),
        "settings" | "настройки" | "system settings" => ("ms-settings:".into(), Vec::new()),
        "calculator" | "калькулятор" | "calc" => ("calc.exe".into(), Vec::new()),
        "notepad" | "блокнот" => ("notepad.exe".into(), Vec::new()),
        "terminal" | "wt" | "терминал" => ("wt.exe".into(), Vec::new()),
        "browser" | "браузер" => ("https://www.google.com".into(), Vec::new()),
        "chrome" | "google chrome" | "хром" => ("chrome".into(), Vec::new()),
        "edge" | "microsoft edge" => ("msedge".into(), Vec::new()),
        "vscode" | "vs code" | "visual studio code" | "code" => ("code".into(), Vec::new()),
        "obsidian" | "обсидиан" => ("obsidian://open".into(), Vec::new()),
        "spotify" => ("spotify:".into(), Vec::new()),
        "telegram" | "телеграм" => ("tg://".into(), Vec::new()),
        _ => {
            if let Some(site_url) = super::open_links::lookup_curated_site(trimmed) {
                return (site_url.to_string(), Vec::new());
            }
            let path = std::path::Path::new(trimmed);
            if path.is_dir() {
                return (
                    "explorer.exe".into(),
                    vec![path.to_string_lossy().to_string()],
                );
            }
            if path.is_file() {
                return ("explorer.exe".into(), vec![format!("/select,{}", path.to_string_lossy())]);
            }
            (trimmed.to_string(), Vec::new())
        }
    }
}

/// Parses a single Freefall-style action line.
pub fn parse_act_line(raw: &str) -> Result<ActCmd, String> {
    let line = raw.trim();
    if line.is_empty() {
        return Err("empty_line".into());
    }
    let (verb_raw, rest) = if let Some(open_paren) = line.find('(') {
        let prefix = line[..open_paren].trim();
        if !prefix.is_empty()
            && !prefix.chars().any(char::is_whitespace)
            && line.ends_with(')')
        {
            (prefix, line[open_paren + 1..line.len() - 1].trim())
        } else {
            let mut parts = line.splitn(2, char::is_whitespace);
            (
                parts.next().unwrap_or(""),
                parts.next().unwrap_or("").trim(),
            )
        }
    } else {
        let mut parts = line.splitn(2, char::is_whitespace);
        (
            parts.next().unwrap_or(""),
            parts.next().unwrap_or("").trim(),
        )
    };
    let verb = verb_raw.to_ascii_lowercase();

    match verb.as_str() {
        "click" | "click_at" | "left_click" | "tap" | "click_point" | "lclick" | "mouse_click"
        | "click_coordinate" | "click_coords" | "click_xy" => {
            let (target, tail) = parse_target(rest)?;
            let mut button = Button::Left;
            let mut count = 1u8;
            for tok in tail.split_whitespace() {
                match tok.to_ascii_lowercase().as_str() {
                    "right" => button = Button::Right,
                    "middle" => button = Button::Middle,
                    "left" => button = Button::Left,
                    "x2" | "double" => count = 2,
                    "x3" | "triple" => count = 3,
                    _ => {}
                }
            }
            Ok(ActCmd::Click {
                target,
                button,
                count,
            })
        }
        "double" | "double_click" | "double_click_at" | "doubleclick" | "dblclick" => {
            let (target, _) = parse_target(rest)?;
            Ok(ActCmd::Click {
                target,
                button: Button::Left,
                count: 2,
            })
        }
        "right" | "right_click" | "right_click_at" | "rightclick" | "rclick" => {
            let (target, _) = parse_target(rest)?;
            Ok(ActCmd::Click {
                target,
                button: Button::Right,
                count: 1,
            })
        }
        "move" | "move_to" | "move_mouse" | "mouse_move" => {
            let (target, _) = parse_target(rest)?;
            Ok(ActCmd::Move { target })
        }
        "hover" | "hover_at" | "hover_over" => {
            let (target, _) = parse_target(rest)?;
            Ok(ActCmd::Hover { target })
        }
        "scroll_down" => {
            let mag = rest.trim().parse::<i32>().unwrap_or(5).abs().clamp(1, 20);
            Ok(ActCmd::Scroll { target: None, dx: 0, dy: -mag })
        }
        "scroll_up" => {
            let mag = rest.trim().parse::<i32>().unwrap_or(5).abs().clamp(1, 20);
            Ok(ActCmd::Scroll { target: None, dx: 0, dy: mag })
        }
        "drag" => {
            let (from, tail) = parse_target(rest)?;
            let tail = tail
                .trim_start()
                .strip_prefix("to ")
                .or_else(|| tail.trim_start().strip_prefix("->"))
                .unwrap_or(tail)
                .trim();
            let (to, rest_tail) = parse_target(tail)?;
            let button = if rest_tail.to_ascii_lowercase().contains("right") {
                Button::Right
            } else {
                Button::Left
            };
            Ok(ActCmd::Drag { from, to, button })
        }
        "scroll" => {
            let lower_rest = rest.to_ascii_lowercase();
            if let Some(after_until) = lower_rest.strip_prefix("until ") {
                let offset = rest.len() - after_until.len();
                let until_raw = rest[offset..].trim();
                let (target_val, tail) = parse_target(until_raw)?;
                let label = match target_val {
                    ActTarget::Semantic(s) => s,
                    ActTarget::Grid(_, _) => return Err("scroll_until_requires_semantic_label".into()),
                };
                let tail_low = tail.to_ascii_lowercase();
                let dy = if tail_low.contains("up") || tail_low.contains("вверх") {
                    5
                } else {
                    -5
                };
                return Ok(ActCmd::ScrollUntil { target: label, dy });
            }
            let tokens: Vec<&str> = rest.split_whitespace().collect();
            if tokens.len() == 2 {
                if let (Ok(dx), Ok(dy)) = (tokens[0].parse::<i32>(), tokens[1].parse::<i32>()) {
                    return Ok(ActCmd::Scroll {
                        target: None,
                        dx: dx.clamp(-20, 20),
                        dy: dy.clamp(-20, 20),
                    });
                }
            }
            if tokens.len() == 1 {
                if let Ok(dy) = tokens[0].parse::<i32>() {
                    return Ok(ActCmd::Scroll {
                        target: None,
                        dx: 0,
                        dy: dy.clamp(-20, 20),
                    });
                }
                match tokens[0].to_ascii_lowercase().as_str() {
                    "down" | "вниз" => {
                        return Ok(ActCmd::Scroll {
                            target: None,
                            dx: 0,
                            dy: -5,
                        });
                    }
                    "up" | "вверх" => {
                        return Ok(ActCmd::Scroll {
                            target: None,
                            dx: 0,
                            dy: 5,
                        });
                    }
                    _ => {}
                }
            }
            if tokens.len() == 2 {
                let dir = tokens[0].to_ascii_lowercase();
                if let Ok(mag) = tokens[1].parse::<i32>() {
                    let abs = mag.abs().clamp(1, 20);
                    if matches!(dir.as_str(), "down" | "вниз") {
                        return Ok(ActCmd::Scroll {
                            target: None,
                            dx: 0,
                            dy: -abs,
                        });
                    }
                    if matches!(dir.as_str(), "up" | "вверх") {
                        return Ok(ActCmd::Scroll {
                            target: None,
                            dx: 0,
                            dy: abs,
                        });
                    }
                }
            }
            let (target, tail) = parse_target(rest)?;
            let tail_low = tail.to_ascii_lowercase();
            let dir_up = tail_low.contains("up") || tail_low.contains("вверх");
            let dir_down = tail_low.contains("down") || tail_low.contains("вниз");
            let nums: Vec<i32> = tail
                .split_whitespace()
                .filter_map(|s| s.parse::<i32>().ok())
                .collect();
            let (dx, dy) = match nums.as_slice() {
                [dx, dy, ..] => ((*dx).clamp(-20, 20), (*dy).clamp(-20, 20)),
                [n] => {
                    let v = (*n).clamp(-20, 20);
                    if (dir_down && v > 0) || (dir_up && v < 0) {
                        (0, -v)
                    } else {
                        (0, v)
                    }
                }
                [] => {
                    if dir_up && !dir_down {
                        (0, 5)
                    } else {
                        (0, -5)
                    }
                }
            };
            Ok(ActCmd::Scroll {
                target: Some(target),
                dx,
                dy,
            })
        }
        "type" | "typewrite" | "write" | "type_text" | "input" | "enter_text" | "paste" => {
            let text = if let Some((q, _)) = extract_quoted(rest) {
                q
            } else {
                rest.to_string()
            };
            if text.is_empty() {
                return Err("empty_type_text".into());
            }
            Ok(ActCmd::Type { text })
        }
        "press_enter" | "submit" => Ok(ActCmd::Press {
            keys: vec!["ENTER".into()],
        }),
        "press" | "key" | "hotkey" | "shortcut" | "press_key" | "key_press" | "send_keys" => Ok(ActCmd::Press {
            keys: parse_chord(rest)?,
        }),
        "open" | "launch" | "open_url" | "open_app" | "start" | "goto" | "go_to" | "navigate" => {
            let target = extract_open_target(rest);
            if target.trim().is_empty() {
                return Err("empty_open_target".into());
            }
            Ok(ActCmd::Open {
                target: target.trim().to_string(),
            })
        }
        "wait" | "sleep" | "delay" | "pause" => {
            let ms = rest
                .trim()
                .parse::<u64>()
                .map_err(|_| "invalid_wait_ms".to_string())?
                .clamp(50, 5000);
            Ok(ActCmd::Wait { ms })
        }
        "wait_for" | "waitfor" => {
            let (text, tail) = if let Some((q, t)) = extract_quoted(rest) {
                (q, t.trim())
            } else {
                let mut parts = rest.rsplitn(2, char::is_whitespace);
                let last = parts.next().unwrap_or("").trim();
                if let Ok(ms_val) = last.parse::<u64>() {
                    let head = parts.next().unwrap_or("").trim();
                    if head.is_empty() {
                        return Err("empty_wait_for_text".into());
                    }
                    return Ok(ActCmd::WaitFor {
                        text: head.to_string(),
                        ms: ms_val.clamp(100, 5000),
                    });
                }
                (rest.trim().to_string(), "")
            };
            if text.trim().is_empty() {
                return Err("empty_wait_for_text".into());
            }
            let ms = tail
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(2500)
                .clamp(100, 5000);
            Ok(ActCmd::WaitFor { text: text.trim().to_string(), ms })
        }
        "wait_gone" | "waitgone" => {
            let (text, tail) = if let Some((q, t)) = extract_quoted(rest) {
                (q, t.trim())
            } else {
                let mut parts = rest.rsplitn(2, char::is_whitespace);
                let last = parts.next().unwrap_or("").trim();
                if let Ok(ms_val) = last.parse::<u64>() {
                    let head = parts.next().unwrap_or("").trim();
                    if head.is_empty() {
                        return Err("empty_wait_gone_text".into());
                    }
                    return Ok(ActCmd::WaitGone {
                        text: head.to_string(),
                        ms: ms_val.clamp(100, 5000),
                    });
                }
                (rest.trim().to_string(), "")
            };
            if text.trim().is_empty() {
                return Err("empty_wait_gone_text".into());
            }
            let ms = tail
                .split_whitespace()
                .next()
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(2500)
                .clamp(100, 5000);
            Ok(ActCmd::WaitGone { text: text.trim().to_string(), ms })
        }
        "zoom" | "closeup" => {
            let nums: Vec<i32> = rest
                .split(|c: char| c.is_whitespace() || c == ',' || c == ';')
                .filter(|s| !s.is_empty())
                .filter_map(|s| s.parse::<i32>().ok())
                .collect();
            if nums.len() != 4 {
                return Err("invalid_zoom_args: expected `zoom x y w h` (0..1000)".into());
            }
            let (x, y, w, h) = (nums[0], nums[1], nums[2], nums[3]);
            if !(0..=1000).contains(&x)
                || !(0..=1000).contains(&y)
                || !(10..=500).contains(&w)
                || !(10..=500).contains(&h)
                || x + w > 1000
                || y + h > 1000
            {
                return Err("zoom_region_out_of_bounds: require 10<=w,h<=500 and x+w,y+h<=1000".into());
            }
            Ok(ActCmd::Zoom { x, y, w, h })
        }
        other => Err(format!("unknown_act_verb: {other}")),
    }
}

/// Validates and parses 1..=12 action lines upfront (fail-closed before OS input).
pub fn parse_act_lines(lines: &[String]) -> Result<Vec<ActCmd>, String> {
    if lines.is_empty() || lines.len() > MAX_ACT_LINES {
        return Err(format!("lines_must_be_1_to_{MAX_ACT_LINES}"));
    }
    let mut out = Vec::with_capacity(lines.len());
    for (idx, line) in lines.iter().enumerate() {
        let cmd = parse_act_line(line).map_err(|e| format!("line_{idx}: {e}"))?;
        out.push(cmd);
    }
    Ok(out)
}

/// Resolved exact physical + grid click coordinates and provenance.
#[derive(Debug, Clone, Copy)]
struct ResolvedTarget {
    phys_x: i32,
    phys_y: i32,
    grid_x: i32,
    grid_y: i32,
    monitor: MonitorRect,
    via: &'static str,
    already_activated: bool,
}

/// Resolves a semantic `@"target"` to exact physical pixels `(phys_x, phys_y)`
/// via the cheapest-first cascade:
/// 1. Multi-window Windows UI Automation (`GetClickablePoint`, ~20–80ms, $0)
/// 2. Full-resolution native WinRT OCR on the already-captured raw RGBA frame (~60–110ms, $0)
/// 3. Vision Executor grounding fallback (only for icon-only targets without text).
async fn resolve_semantic_target(
    mgr: &LiveManager,
    target: &str,
    raw_cache: &mut Option<vision::RawCapture>,
    target_mon: Option<u32>,
    preferred_window: Option<(isize, (i32, i32, i32, i32))>,
    try_invoke_uia: bool,
    epoch: u64,
) -> Result<ResolvedTarget, String> {
    let preferred_hwnd = preferred_window.map(|(hwnd, _)| hwnd);
    let preferred_rect = preferred_window.map(|(_, rect)| rect);
    let mon_override = *mgr.last_monitor.read().unwrap();
    let t_uia = std::time::Instant::now();

    // 1. Multi-window UIA ($0, exact physical GetClickablePoint)
    if let Some((node, mon, hwnd)) = uia::click_target_via_uia_smart_guarded(
        mon_override,
        target.to_string(),
        try_invoke_uia,
        Some((std::sync::Arc::clone(&mgr.gui_epoch), epoch)),
    )
    .await
    {
        let uia_ms = t_uia.elapsed().as_millis() as u64;
        *mgr.last_monitor.write().unwrap() = Some(mon);
        mgr.telemetry.inc_uia_hit();
        let via = if node.activated_via_uia { "uia_native" } else { "uia" };
        super::flight_log::timed(
            "desktop_act",
            "resolve_hit",
            "info",
            uia_ms,
            json!({
                "target": target,
                "via": via,
                "uiaMs": uia_ms,
                "hwnd": hwnd,
                "controlName": node.name,
                "controlType": node.control_type,
                "phys": [node.phys_x, node.phys_y],
                "grid": [node.x, node.y],
                "monitor": [mon.x, mon.y, mon.w, mon.h],
            }),
        );
        return Ok(ResolvedTarget {
            phys_x: node.phys_x,
            phys_y: node.phys_y,
            grid_x: node.x,
            grid_y: node.y,
            monitor: mon,
            via,
            already_activated: node.activated_via_uia,
        });
    }
    let uia_ms = t_uia.elapsed().as_millis() as u64;

    // Reuse already-captured raw RGBA frame (or capture once if absent) — ZERO redundant xcap calls
    if raw_cache.is_none() {
        let cap = tokio::task::spawn_blocking(move || {
            vision::capture_raw_monitor(target_mon, preferred_hwnd)
        })
        .await
        .map_err(|_| "vision_capture_panicked".to_string())?
        .map_err(|e| format!("capture_failed: {}", e.message))?;
        *mgr.last_monitor.write().unwrap() = Some(cap.monitor);
        *raw_cache = Some(cap);
    }

    let raw = raw_cache.as_ref().unwrap();
    let mon = raw.monitor;
    let settings = mgr.settings.read().unwrap().clone();

    // 2. Full-resolution native WinRT OCR ($0, sharp text + homoglyph/fuzzy + physical coords)
    let mut ocr_ms = 0u64;
    if settings.ocr_grounding {
        let t_ocr = std::time::Instant::now();
        if let Some(hit) = grounding::locate_label_on_raw_rgba(
            raw.rgba.clone(),
            mon,
            target.to_string(),
            preferred_rect,
        )
        .await
        {
            ocr_ms = t_ocr.elapsed().as_millis() as u64;
            mgr.telemetry.inc_ocr_hit();
            super::flight_log::timed(
                "desktop_act",
                "resolve_hit",
                "info",
                uia_ms + ocr_ms,
                json!({
                    "target": target,
                    "via": "ocr",
                    "uiaMs": uia_ms,
                    "ocrMs": ocr_ms,
                    "phys": [hit.phys_x, hit.phys_y],
                    "grid": [hit.grid_x, hit.grid_y],
                    "monitor": [mon.x, mon.y, mon.w, mon.h],
                }),
            );
            return Ok(ResolvedTarget {
                phys_x: hit.phys_x,
                phys_y: hit.phys_y,
                grid_x: hit.grid_x,
                grid_y: hit.grid_y,
                monitor: mon,
                via: "ocr",
                already_activated: false,
            });
        }
        ocr_ms = t_ocr.elapsed().as_millis() as u64;
    }

    // 3. Vision Executor grounding fallback (icon-only / custom canvas UI)
    let t_vis = std::time::Instant::now();
    let raw_for_jpeg = raw.clone();
    let frame = tokio::task::spawn_blocking(move || vision::raw_to_jpeg_frame(&raw_for_jpeg))
        .await
        .map_err(|_| "jpeg_encode_panicked".to_string())?
        .map_err(|e| format!("jpeg_encode_failed: {}", e.message))?;

    match executor::locate_element_with_executor(&settings, target, &frame.jpeg).await {
        Ok(Some(pt)) => {
            let vis_ms = t_vis.elapsed().as_millis() as u64;
            mgr.telemetry.inc_executor_call();
            let (px, py) = os::grid_to_physical_pixel(pt.x, pt.y, &mon);
            super::flight_log::timed(
                "desktop_act",
                "resolve_hit",
                "info",
                uia_ms + ocr_ms + vis_ms,
                json!({
                    "target": target,
                    "via": "vision_grounder",
                    "uiaMs": uia_ms,
                    "ocrMs": ocr_ms,
                    "visionMs": vis_ms,
                    "phys": [px, py],
                    "grid": [pt.x, pt.y],
                    "monitor": [mon.x, mon.y, mon.w, mon.h],
                }),
            );
            return Ok(ResolvedTarget {
                phys_x: px,
                phys_y: py,
                grid_x: pt.x,
                grid_y: pt.y,
                monitor: mon,
                via: "vision_grounder",
                already_activated: false,
            });
        }
        Ok(None) => {
            let vis_ms = t_vis.elapsed().as_millis() as u64;
            super::flight_log::timed(
                "desktop_act",
                "resolve_miss",
                "warn",
                uia_ms + ocr_ms + vis_ms,
                json!({
                    "target": target,
                    "uiaMs": uia_ms,
                    "ocrMs": ocr_ms,
                    "visionMs": vis_ms,
                    "visionResult": "not_found",
                    "monitor": [mon.x, mon.y, mon.w, mon.h],
                }),
            );
        }
        Err(err) => {
            let vis_ms = t_vis.elapsed().as_millis() as u64;
            super::flight_log::timed(
                "desktop_act",
                "resolve_miss",
                "warn",
                uia_ms + ocr_ms + vis_ms,
                json!({
                    "target": target,
                    "uiaMs": uia_ms,
                    "ocrMs": ocr_ms,
                    "visionMs": vis_ms,
                    "visionError": err,
                    "monitor": [mon.x, mon.y, mon.w, mon.h],
                }),
            );
        }
    }

    Err(format!("target_not_found: \"{target}\""))
}

/// Executes a validated `desktop_act(lines)` sequence using single-capture raw
/// frames, exact physical click delivery, real pixel-patch verification, 1-shot
/// smart auto-retry, and honest failure reporting (never returns `ok: true` when
/// a click produced zero observable effect).
async fn focused_control() -> Option<uia::FocusedControlInfo> {
    tokio::task::spawn_blocking(uia::inspect_focused_control)
        .await
        .ok()
        .flatten()
}

async fn wait_for_editable_focus(
    timeout: Duration,
) -> Result<(), Option<uia::FocusedControlInfo>> {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        let Some(info) = focused_control().await else {
            return Ok(());
        };
        if info.is_editable || info.is_password {
            return Ok(());
        }
        if std::time::Instant::now() >= deadline {
            return Err(Some(info));
        }
        tokio::time::sleep(Duration::from_millis(60)).await;
    }
}

async fn attach_ui_insight(
    mgr: &LiveManager,
    payload: &mut Value,
    error: &str,
    idx: usize,
    cmds: &[ActCmd],
) {
    let hint = match error {
        "focus_not_editable" => "Фокус не в редактируемом поле: диалог или поле ещё не открылось. Не повторяй весь пакет — дождись открытия окна, нажми поле ввода и повтори только type.",
        "typed_text_not_in_field" | "typed_text_unverified" => "Введённый текст не подтвердился в поле. Проверь activeWindow/visibleControls, кликни поле ввода и повтори только type; не дублируй пакет.",
        "duplicate_action" | "duplicate_action_skipped" => "Это действие уже выполнялось недавно и пропущено как дубль. Проверь activeWindow/visibleControls: возможно, действие уже сработало; не повторяй пакет.",
        "target_not_found" => "Цель не найдена на свежем снимке. Проверь activeWindow/visibleControls и укажи точное имя элемента; не угадывай.",
        "click_had_no_visible_effect" => "Клик не дал видимого эффекта. Проверь activeWindow/visibleControls и выбери другой элемент или добавь wait.",
        _ => "Шаг не подтверждён. Проверь activeWindow/visibleControls и выполни один корректный шаг вместо повторения всего пакета.",
    };
    payload["hint"] = json!(hint);
    payload["completedSteps"] = json!(idx);
    payload["totalSteps"] = json!(cmds.len());
    let mon = *mgr.last_monitor.read().unwrap();
    if let Some((win_title, table)) = uia::inspect_target_uia_summary(mon, 48).await {
        payload["activeWindow"] = json!(win_title);
        payload["visibleControls"] = json!(table);
    }
}

/// Evaluates honest post-action verification for a `desktop_act` sequence.
///
/// Crucially, when a sequence contains `type`, a local 72px `patch_changed`
/// around a preceding click (often just cursor arrival or button hover) MUST
/// NEVER count as proof that text landed in an input field.
fn compute_act_verification(
    open_verified: bool,
    has_click: bool,
    has_type: bool,
    type_verifications: &[String],
    foreground_changed: bool,
    screen_changed: bool,
    patch_changed: bool,
) -> (bool, Option<&'static str>) {
    if !open_verified {
        return (false, Some("window_not_verified"));
    }
    if has_type {
        let uia_confirmed = !type_verifications.is_empty()
            && type_verifications.iter().all(|v| v == "verified");
        if !uia_confirmed && !screen_changed {
            return (false, Some("typed_text_unverified"));
        }
    }
    if has_click && !(foreground_changed || screen_changed || patch_changed) {
        return (false, Some("click_had_no_visible_effect"));
    }
    (true, None)
}

/// Opensky `upToNextLook` parity: executes a batch up to the next coordinate
/// click/drag planned against a stale screenshot, or isolates a `Zoom` step.
/// Chains like `[click, press ctrl+a, type, press enter]` AND form-submission
/// chains like `[click 500 810, type "prompt", click 730 810]` (click input →
/// type → click visible Send/Submit button) run in one atomic fast batch, while
/// navigation chains like `[click 77 131, click 575 780]` split before the
/// second click so the model sees a fresh screenshot first.
pub fn split_up_to_next_look(cmds: &[ActCmd]) -> (&[ActCmd], &[ActCmd]) {
    if cmds.is_empty() {
        return (cmds, &[]);
    }
    if matches!(cmds[0], ActCmd::Zoom { .. }) {
        return (&cmds[..1], &cmds[1..]);
    }
    let mut saw_mutation = false;
    let mut saw_layout_change = false;
    let mut saw_type = false;
    let mut used_post_type_submit_click = false;
    for (idx, cmd) in cmds.iter().enumerate() {
        if matches!(cmd, ActCmd::Zoom { .. }) {
            return (&cmds[..idx], &cmds[idx..]);
        }
        let is_grid_click = matches!(
            cmd,
            ActCmd::Click {
                target: ActTarget::Grid(_, _),
                ..
            }
        );
        let is_grid_drag = matches!(
            cmd,
            ActCmd::Drag {
                from: ActTarget::Grid(_, _),
                ..
            } | ActCmd::Drag {
                to: ActTarget::Grid(_, _),
                ..
            }
        );
        if saw_mutation && is_grid_drag {
            return (&cmds[..idx], &cmds[idx..]);
        }
        if saw_mutation && is_grid_click {
            if saw_type && !saw_layout_change && !used_post_type_submit_click {
                used_post_type_submit_click = true;
                saw_layout_change = true;
                continue;
            }
            return (&cmds[..idx], &cmds[idx..]);
        }
        match cmd {
            ActCmd::Type { .. } => {
                saw_mutation = true;
                saw_type = true;
            }
            ActCmd::Open { .. }
            | ActCmd::Drag { .. }
            | ActCmd::Scroll { .. }
            | ActCmd::ScrollUntil { .. } => {
                saw_mutation = true;
                saw_layout_change = true;
            }
            ActCmd::Click { .. } | ActCmd::Press { .. } => {
                saw_mutation = true;
            }
            _ => {}
        }
    }
    (cmds, &[])
}

pub async fn execute_desktop_act(
    mgr: &LiveManager,
    lines: &[String],
    epoch: u64,
) -> Result<(Value, Option<String>), String> {
    let act_started = std::time::Instant::now();
    let parsed_cmds = parse_act_lines(lines)?;
    let (cmds, remaining_cmds) = split_up_to_next_look(&parsed_cmds);
    let truncated_before_next_click = !remaining_cmds.is_empty();
    let settings = mgr.settings.read().unwrap().clone();
    let vision_on = *mgr.vision_mode.read().unwrap() == VisionMode::Continuous;
    let target_mon = *mgr.vision_target.read().unwrap();

    // Read-only native close-up zoom (Opensky `zoom.js` parity)
    if let Some(&ActCmd::Zoom { x, y, w, h }) = cmds.first() {
        mgr.check_desktop(epoch).map_err(|e| e.to_string())?;
        let hwnd = uia::resolve_target_desktop_hwnd().map(|(h, _)| h);
        let raw = tokio::task::spawn_blocking(move || {
            vision::capture_raw_monitor_fresh(target_mon, hwnd)
        })
        .await
        .map_err(|_| "zoom_capture_panicked".to_string())?
        .map_err(|e| e.message)?;
        *mgr.last_monitor.write().unwrap() = Some(raw.monitor);
        let frame = tokio::task::spawn_blocking(move || vision::crop_raw_zoom_jpeg(&raw, x, y, w, h))
            .await
            .map_err(|_| "zoom_encode_panicked".to_string())?
            .map_err(|e| e.message)?;
        let crop_b64 = base64::engine::general_purpose::STANDARD.encode(&frame.jpeg);
        return Ok((
            json!({
                "ok": true,
                "verified": true,
                "readOnly": true,
                "zoom": { "x": x, "y": y, "w": w, "h": h, "width": frame.width, "height": frame.height },
                "hint": format!(
                    "High-resolution close-up of [{x},{y},{w},{h}] attached. Coordinates inside this crop are 0..1000; map back to full screen via full_x = {x} + crop_x * {w} / 1000, full_y = {y} + crop_y * {h} / 1000."
                ),
            }),
            Some(crop_b64),
        ));
    }

    let has_click = cmds
        .iter()
        .any(|c| matches!(c, ActCmd::Click { .. } | ActCmd::Drag { .. }));
    let has_type = cmds.iter().any(|c| matches!(c, ActCmd::Type { .. }));
    let needs_screen = cmds.iter().any(|c| {
        matches!(
            c,
            ActCmd::Click { .. }
                | ActCmd::Move { .. }
                | ActCmd::Hover { .. }
                | ActCmd::Drag { .. }
                | ActCmd::ScrollUntil { .. }
                | ActCmd::Scroll { target: Some(_), .. }
                | ActCmd::Type { .. }
        )
    });

    let _esc_guard = super::escape_hook::EscapeHookGuard::arm(
        &mgr.app,
        settings.global_escape_stop,
        std::sync::Arc::clone(&mgr.gui_epoch),
    );
    let active_scope = mgr.scope.lock().unwrap().clone();
    let target_window = uia::resolve_target_desktop_hwnd();
    let mut preferred_hwnd = target_window.map(|(h, _)| h);
    let mut preferred_rect = target_window.map(|(_, r)| r);

    // Capture ONE raw full-res RGBA baseline before actions (shared with OCR & diff)
    let mut raw_cache: Option<vision::RawCapture> = if vision_on || needs_screen {
        let hwnd_init = preferred_hwnd;
        tokio::task::spawn_blocking(move || vision::capture_raw_monitor(target_mon, hwnd_init))
            .await
            .ok()
            .and_then(Result::ok)
    } else {
        None
    };
    let before_raw = raw_cache.clone();
    let before_layout = tokio::task::spawn_blocking(super::layout_guard::capture_layout_now)
        .await
        .ok();
    let before_fg = os::get_foreground_window_info();
    if let Some(ref br) = before_raw {
        *mgr.last_monitor.write().unwrap() = Some(br.monitor);
    }

    let mut step_results = Vec::with_capacity(cmds.len());
    let mut open_verifications: Vec<Value> = Vec::new();
    let mut type_verifications: Vec<String> = Vec::new();
    let mut typed_text_accum = String::new();
    let mut last_click: Option<(ResolvedTarget, Option<String>, Button, u8)> = None;
    let mut last_scroll: Option<(i32, i32, i32)> = None;
    let mut any_uia_activated = false;

    for (idx, cmd) in cmds.iter().enumerate() {
        mgr.check_desktop(epoch).map_err(|e| e.to_string())?;
        if matches!(cmd, ActCmd::Type { .. }) {
            // Brief wait for UIA editable focus, but do NOT hard-fail on custom
            // Electron/Canvas/TUI fields that omit ValuePattern/TextEditPattern.
            if let Err(last_focus) = wait_for_editable_focus(Duration::from_millis(200)).await {
                super::flight_log::warn(
                    "desktop_act",
                    "type_focus_unconfirmed_continuing",
                    json!({
                        "step": idx,
                        "focusedControl": last_focus.map(|i| json!({
                            "name": i.name,
                            "controlType": i.control_type,
                            "isEditable": i.is_editable,
                        })),
                    }),
                );
            }
        }
        let opts = ExecuteOptions {
            full_access: settings.access_level == super::types::AccessLevel::Full,
            takeover_guard: settings.takeover_guard,
            smooth_mouse: settings.smooth_mouse,
            park_window_on_click: settings.park_window_on_click,
            monitor_id: target_mon,
            epoch: Some(std::sync::Arc::clone(&mgr.gui_epoch)),
            expected_epoch: epoch,
            skip_dedup: false,
        };

        let (action_opt, via, resolved_pt, phys_pt) = match cmd {
            ActCmd::Click {
                target,
                button,
                count,
            } => {
                // Pre-check scope & safety BEFORE native UIA Invoke can fire
                let pre_label = match target {
                    ActTarget::Semantic(l) => Some(l.as_str()),
                    ActTarget::Grid(_, _) => None,
                };
                let dummy_click = OsAction::Click {
                    x: 0,
                    y: 0,
                    button: *button,
                    count: *count,
                };
                if let Some(viol) = super::scope::violation(&dummy_click, &active_scope, pre_label) {
                    return Ok((
                        json!({
                            "ok": false,
                            "verified": false,
                            "error": format!("scope_{}", viol.code),
                            "hint": viol.hint,
                            "completedSteps": idx,
                            "totalSteps": cmds.len(),
                            "stepResults": step_results,
                        }),
                        None,
                    ));
                }
                let fg_pre = os::get_foreground_window_info();
                let mut risk_pre = super::safety::RiskContext::from_foreground(fg_pre.as_ref());
                risk_pre.label = pre_label.map(str::to_string);
                let pre_verdict = super::safety::assess_os_action(
                    &dummy_click,
                    settings.risk_policy,
                    &risk_pre,
                );
                if pre_verdict.decision == super::safety::Decision::Block {
                    return Ok((
                        json!({
                            "ok": false,
                            "verified": false,
                            "error": "blocked_by_safety",
                            "category": pre_verdict.category,
                            "reason": pre_verdict.reason,
                            "completedSteps": idx,
                            "totalSteps": cmds.len(),
                            "stepResults": step_results,
                        }),
                        None,
                    ));
                }
                if pre_verdict.decision == super::safety::Decision::Confirm
                    && settings.access_level != super::types::AccessLevel::Full
                    && !settings.auto_approve
                {
                    return Ok((
                        json!({
                            "ok": false,
                            "verified": false,
                            "error": "confirmation_required",
                            "category": pre_verdict.category,
                            "reason": pre_verdict.reason,
                            "completedSteps": idx,
                            "totalSteps": cmds.len(),
                            "stepResults": step_results,
                        }),
                        None,
                    ));
                }

                let (resolved, semantic_label) = match target {
                    ActTarget::Semantic(label) => {
                        // Opensky `InvokePattern` parity: for plain left single-clicks on
                        // buttons/tabs/checkboxes, allow two-phase native UIA activation
                        // directly without moving the user's mouse.
                        let allow_native_invoke = *button == Button::Left && *count == 1;
                        match resolve_semantic_target(
                            mgr,
                            label,
                            &mut raw_cache,
                            target_mon,
                            preferred_hwnd.zip(preferred_rect),
                            allow_native_invoke,
                            epoch,
                        )
                        .await
                        {
                            Ok(r) => (r, Some(label.clone())),
                            Err(err) => {
                                // Instant UIA self-correction feedback: show the model the
                                // actual visible buttons/inputs in the target window so it
                                // never has to ask the user or blindly guess again.
                                let mon_override = *mgr.last_monitor.read().unwrap();
                                let visible = uia::inspect_target_uia_summary(mon_override, 48).await;
                                let mut payload = json!({
                                    "ok": false,
                                    "verified": false,
                                    "error": err,
                                    "completedSteps": idx,
                                    "totalSteps": cmds.len(),
                                    "stepResults": step_results,
                                });
                                payload["hint"] = json!("Цель не найдена на свежем снимке. Проверь activeWindow/visibleControls и укажи точное имя элемента; не повторяй пакет.");
                                if let Some((win_title, table)) = visible {
                                    payload["activeWindow"] = json!(win_title);
                                    payload["visibleControls"] = json!(table);
                                }
                                return Ok((payload, None));
                            }
                        }
                    }
                    ActTarget::Grid(x, y) => {
                        let mon = raw_cache
                            .as_ref()
                            .map(|r| r.monitor)
                            .or_else(|| *mgr.last_monitor.read().unwrap())
                            .ok_or_else(|| "vision_required".to_string())?;
                        let (px, py) = os::grid_to_physical_pixel(*x, *y, &mon);
                        // Freefall zero-stall pre-click layout freshness guard (`stale_target`):
                        // verify no popup/toast/dialog appeared under (px, py) since baseline capture.
                        if let Some(ref then_layout) = before_layout {
                            if let Ok(now_layout) =
                                tokio::task::spawn_blocking(super::layout_guard::capture_layout_now)
                                    .await
                            {
                                if super::layout_guard::same_under_points(
                                    then_layout,
                                    &now_layout,
                                    &[(px, py)],
                                )
                                .is_err()
                                {
                                    return Ok((
                                        json!({
                                            "ok": false,
                                            "verified": false,
                                            "error": super::layout_guard::STALE_TARGET,
                                            "hint": "Window or popup under the click point changed since the last screenshot. Re-inspect the screen before clicking.",
                                            "completedSteps": idx,
                                            "totalSteps": cmds.len(),
                                            "stepResults": step_results,
                                        }),
                                        None,
                                    ));
                                }
                            }
                        }
                        (
                            ResolvedTarget {
                                phys_x: px,
                                phys_y: py,
                                grid_x: *x,
                                grid_y: *y,
                                monitor: mon,
                                via: "grid",
                                already_activated: false,
                            },
                            None,
                        )
                    }
                };
                mgr.check_desktop(epoch).map_err(|e| e.to_string())?;
                if resolved.already_activated {
                    any_uia_activated = true;
                    super::annotate::emit_cursor_presence(&mgr.app, Some(&resolved.monitor),
                        resolved.grid_x, resolved.grid_y, "click", Some("UI Automation"));
                }
                last_click = Some((resolved, semantic_label, *button, *count));
                let act = if resolved.already_activated {
                    None
                } else {
                    Some(OsAction::ClickPhysical {
                        px: resolved.phys_x,
                        py: resolved.phys_y,
                        grid_x: resolved.grid_x,
                        grid_y: resolved.grid_y,
                        button: *button,
                        count: *count,
                    })
                };
                (
                    act,
                    resolved.via,
                    Some((resolved.grid_x, resolved.grid_y)),
                    Some((resolved.phys_x, resolved.phys_y)),
                )
            }
            ActCmd::Move { target } => {
                let (x, y, via) = match target {
                    ActTarget::Semantic(label) => {
                        let r = resolve_semantic_target(
                            mgr,
                            label,
                            &mut raw_cache,
                            target_mon,
                            preferred_hwnd.zip(preferred_rect),
                            false,
                            epoch,
                        )
                        .await?;
                        (r.grid_x, r.grid_y, r.via)
                    }
                    ActTarget::Grid(x, y) => (*x, *y, "grid"),
                };
                (Some(OsAction::MoveMouse { x, y }), via, Some((x, y)), None)
            }
            ActCmd::Hover { target } => {
                let resolved = match target {
                    ActTarget::Semantic(label) => {
                        resolve_semantic_target(
                            mgr,
                            label,
                            &mut raw_cache,
                            target_mon,
                            preferred_hwnd.zip(preferred_rect),
                            false,
                            epoch,
                        )
                        .await?
                    }
                    ActTarget::Grid(x, y) => {
                        let mon = raw_cache
                            .as_ref()
                            .map(|r| r.monitor)
                            .or_else(|| *mgr.last_monitor.read().unwrap())
                            .ok_or_else(|| "vision_required".to_string())?;
                        let (px, py) = os::grid_to_physical_pixel(*x, *y, &mon);
                        ResolvedTarget {
                            phys_x: px,
                            phys_y: py,
                            grid_x: *x,
                            grid_y: *y,
                            monitor: mon,
                            via: "grid",
                            already_activated: false,
                        }
                    }
                };
                (
                    Some(OsAction::HoverPhysical {
                        px: resolved.phys_x,
                        py: resolved.phys_y,
                        grid_x: resolved.grid_x,
                        grid_y: resolved.grid_y,
                    }),
                    resolved.via,
                    Some((resolved.grid_x, resolved.grid_y)),
                    Some((resolved.phys_x, resolved.phys_y)),
                )
            }
            ActCmd::Drag { from, to, button } => {
                let resolve_any = |t: &ActTarget, mon: Option<MonitorRect>| -> Option<(i32, i32)> {
                    if let ActTarget::Grid(x, y) = t {
                        mon.map(|m| os::grid_to_physical_pixel(*x, *y, &m))
                    } else {
                        None
                    }
                };
                let (x1, y1, via1) = match from {
                    ActTarget::Semantic(label) => {
                        let r = resolve_semantic_target(
                            mgr,
                            label,
                            &mut raw_cache,
                            target_mon,
                            preferred_hwnd.zip(preferred_rect),
                            false,
                            epoch,
                        )
                        .await?;
                        (r.phys_x, r.phys_y, r.via)
                    }
                    ActTarget::Grid(_, _) => {
                        let mon = raw_cache
                            .as_ref()
                            .map(|r| r.monitor)
                            .or_else(|| *mgr.last_monitor.read().unwrap());
                        let (px, py) =
                            resolve_any(from, mon).ok_or_else(|| "vision_required".to_string())?;
                        (px, py, "grid")
                    }
                };
                let (x2, y2) = match to {
                    ActTarget::Semantic(label) => {
                        let r = resolve_semantic_target(
                            mgr,
                            label,
                            &mut raw_cache,
                            target_mon,
                            preferred_hwnd.zip(preferred_rect),
                            false,
                            epoch,
                        )
                        .await?;
                        (r.phys_x, r.phys_y)
                    }
                    ActTarget::Grid(_, _) => {
                        let mon = raw_cache
                            .as_ref()
                            .map(|r| r.monitor)
                            .or_else(|| *mgr.last_monitor.read().unwrap());
                        resolve_any(to, mon).ok_or_else(|| "vision_required".to_string())?
                    }
                };
                (
                    Some(OsAction::DragPhysical {
                        x1,
                        y1,
                        x2,
                        y2,
                        button: *button,
                    }),
                    via1,
                    None,
                    Some((x2, y2)),
                )
            }
            ActCmd::ScrollUntil { target, dy } => {
                // Bounded scroll loop (max 6 notches) until the target text appears via UIA or OCR.
                let mut found: Option<ResolvedTarget> = None;
                for attempt in 0..6 {
                    mgr.check_desktop(epoch).map_err(|e| e.to_string())?;
                    if let Ok(r) = resolve_semantic_target(
                        mgr,
                        target,
                        &mut raw_cache,
                        target_mon,
                        preferred_hwnd.zip(preferred_rect),
                        false,
                        epoch,
                    )
                    .await
                    {
                        found = Some(r);
                        break;
                    }
                    if attempt == 5 {
                        break;
                    }
                    let mon = *mgr.last_monitor.read().unwrap();
                    let app_bg = mgr.app.clone();
                    let scroll_opts = opts.clone();
                    let scroll_dy = *dy;
                    let _ = tokio::task::spawn_blocking(move || {
                        os::execute_with_options(
                            OsAction::Scroll {
                                dx: 0,
                                dy: scroll_dy,
                            },
                            &app_bg,
                            mon.as_ref(),
                            &scroll_opts,
                        )
                    })
                    .await;
                    tokio::time::sleep(Duration::from_millis(180)).await;
                    raw_cache = tokio::task::spawn_blocking(move || {
                        vision::capture_raw_monitor_fresh(target_mon, preferred_hwnd)
                    })
                    .await
                    .ok()
                    .and_then(Result::ok);
                }
                match found {
                    Some(r) => (
                        None,
                        r.via,
                        Some((r.grid_x, r.grid_y)),
                        Some((r.phys_x, r.phys_y)),
                    ),
                    None => {
                        return Ok((
                            json!({
                                "ok": false,
                                "verified": false,
                                "error": format!("scroll_until_not_found: \"{target}\""),
                                "completedSteps": idx,
                                "totalSteps": cmds.len(),
                                "stepResults": step_results,
                            }),
                            None,
                        ));
                    }
                }
            }
            ActCmd::Scroll { target, dx, dy } => {
                let mut scroll_phys = super::takeover::current_cursor_pos();
                if let Some(t) = target {
                    let (x, y, px, py) = match t {
                        ActTarget::Semantic(label) => {
                            let r = resolve_semantic_target(
                                mgr,
                                label,
                                &mut raw_cache,
                                target_mon,
                                preferred_hwnd.zip(preferred_rect),
                                false,
                                epoch,
                            )
                            .await?;
                            (r.grid_x, r.grid_y, r.phys_x, r.phys_y)
                        }
                        ActTarget::Grid(x, y) => {
                            let mon = raw_cache
                                .as_ref()
                                .map(|r| r.monitor)
                                .or_else(|| *mgr.last_monitor.read().unwrap());
                            let (px, py) = mon
                                .map(|m| os::grid_to_physical_pixel(*x, *y, &m))
                                .unwrap_or(scroll_phys);
                            (*x, *y, px, py)
                        }
                    };
                    scroll_phys = (px, py);
                    let mon = *mgr.last_monitor.read().unwrap();
                    let app_bg = mgr.app.clone();
                    let move_opts = opts.clone();
                    let _ = tokio::task::spawn_blocking(move || {
                        os::execute_with_options(
                            OsAction::MoveMouse { x, y },
                            &app_bg,
                            mon.as_ref(),
                            &move_opts,
                        )
                    })
                    .await;
                }
                last_scroll = Some((scroll_phys.0, scroll_phys.1, *dy));
                (Some(OsAction::Scroll { dx: *dx, dy: *dy }), "direct", None, None)
            }
            ActCmd::Type { text } => {
                typed_text_accum.push_str(text);
                (
                    Some(OsAction::TypeText { text: text.clone() }),
                    "direct",
                    None,
                    None,
                )
            }
            ActCmd::Press { keys } => (
                Some(OsAction::PressKeys { keys: keys.clone() }),
                "direct",
                None,
                None,
            ),
            ActCmd::Open { target } => {
                if let Err(reason) = super::open_links::validate_open_target(target) {
                    return Ok((
                        json!({
                            "ok": false,
                            "verified": false,
                            "error": reason,
                            "completedSteps": idx,
                            "totalSteps": cmds.len(),
                            "stepResults": step_results,
                        }),
                        None,
                    ));
                }
                let (prog, args) = resolve_open_alias(target);
                (Some(OsAction::LaunchApp { name: prog, args }), "alias", None, None)
            }
            ActCmd::Wait { ms } => (Some(OsAction::Wait { ms: *ms }), "direct", None, None),
            ActCmd::WaitFor { text, ms } | ActCmd::WaitGone { text, ms } => {
                let want_present = matches!(cmd, ActCmd::WaitFor { .. });
                let needle = text.trim().to_lowercase();
                let deadline = std::time::Instant::now() + Duration::from_millis(*ms);
                let mon_hint = *mgr.last_monitor.read().unwrap();
                let mut satisfied = false;
                loop {
                    mgr.check_desktop(epoch).map_err(|e| e.to_string())?;
                    let snap_opt = tokio::task::spawn_blocking(move || {
                        uia::inspect_foreground_uia(mon_hint, Some(400)).ok()
                    })
                    .await
                    .ok()
                    .flatten();
                    let found = snap_opt.as_ref().is_some_and(|s| {
                        s.window_title.to_lowercase().contains(&needle)
                            || s.controls.iter().any(|c| {
                                !c.is_password
                                    && (c.name.to_lowercase().contains(&needle)
                                        || c.labeled_by.to_lowercase().contains(&needle)
                                        || c.help_text.to_lowercase().contains(&needle)
                                        || c.value
                                            .as_deref()
                                            .is_some_and(|v| v.to_lowercase().contains(&needle)))
                            })
                    });
                    if found == want_present {
                        satisfied = true;
                        break;
                    }
                    if std::time::Instant::now() >= deadline {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                if !satisfied {
                    let visible = uia::inspect_target_uia_summary(mon_hint, 48).await;
                    let mut payload = json!({
                        "ok": false,
                        "verified": false,
                        "error": "wait_timeout",
                        "waitedFor": text,
                        "wantPresent": want_present,
                        "completedSteps": idx,
                        "totalSteps": cmds.len(),
                        "stepResults": step_results,
                    });
                    if let Some((win_title, table)) = visible {
                        payload["activeWindow"] = json!(win_title);
                        payload["visibleControls"] = json!(table);
                    }
                    return Ok((payload, None));
                }
                (None, if want_present { "wait_for" } else { "wait_gone" }, None, None)
            }
            ActCmd::Zoom { .. } => (None, "zoom", None, None),
        };

        let mut step_verified: Option<bool> = None;
        let mut step_verification: Value = Value::Null;
        let mut step_requested_path: Value = Value::Null;
        let mut step_matched_window: Value = Value::Null;
        let mut step_request_kind: Value = Value::Null;
        let (step_ok, err_msg) = if let Some(action) = action_opt {
            let semantic_ctx_label = match cmd {
                ActCmd::Click { target: ActTarget::Semantic(l), .. }
                | ActCmd::Move { target: ActTarget::Semantic(l) }
                | ActCmd::Hover { target: ActTarget::Semantic(l) } => Some(l.as_str()),
                _ => None,
            };
            if let Some(viol) = super::scope::violation(&action, &active_scope, semantic_ctx_label) {
                return Ok((
                    json!({
                        "ok": false,
                        "verified": false,
                        "error": format!("scope_{}", viol.code),
                        "hint": viol.hint,
                        "completedSteps": idx,
                        "totalSteps": cmds.len(),
                        "stepResults": step_results,
                    }),
                    None,
                ));
            }
            let fg_now = os::get_foreground_window_info();
            let mut risk_ctx = super::safety::RiskContext::from_foreground(fg_now.as_ref());
            risk_ctx.label = semantic_ctx_label.map(str::to_string);
            if matches!(action, OsAction::TypeText { .. } | OsAction::PressKeys { .. }) {
                if let Ok(Some(focused)) =
                    tokio::task::spawn_blocking(uia::inspect_focused_control).await
                {
                    risk_ctx.focused_is_password = focused.is_password;
                    risk_ctx.focused_is_editable = Some(focused.is_editable);
                }
            }
            let verdict = super::safety::assess_os_action(&action, settings.risk_policy, &risk_ctx);
            if verdict.decision == super::safety::Decision::Block {
                return Ok((
                    json!({
                        "ok": false,
                        "verified": false,
                        "error": "blocked_by_safety",
                        "category": verdict.category,
                        "reason": verdict.reason,
                        "completedSteps": idx,
                        "totalSteps": cmds.len(),
                        "stepResults": step_results,
                    }),
                    None,
                ));
            }
            // Freefall `always_ask` floor: `verdict.force_confirm` cannot be bypassed by auto_approve / Full
            if verdict.decision == super::safety::Decision::Confirm
                && (verdict.force_confirm
                    || (settings.access_level != super::types::AccessLevel::Full
                        && !settings.auto_approve))
            {
                return Ok((
                    json!({
                        "ok": false,
                        "verified": false,
                        "error": "confirmation_required",
                        "category": verdict.category,
                        "reason": verdict.reason,
                        "forceConfirm": verdict.force_confirm,
                        "completedSteps": idx,
                        "totalSteps": cmds.len(),
                        "stepResults": step_results,
                    }),
                    None,
                ));
            }

            // Freefall Windows true Background Mode (when `background_first` is enabled):
            // try zero-focus-steal message posting + UIA readback / EM_REPLACESEL before foreground SendInput.
            let mut bg_done: Option<(bool, Option<String>, Option<bool>, Value)> = None;
            if settings.background_first {
                if let Some(bg_hwnd) = preferred_hwnd {
                    let bg_pid = os::window_pid(bg_hwnd);
                    if let Some(binding) = bg_pid.and_then(super::privacy::bind_process) {
                        let bg_outcome = match &action {
                            OsAction::ClickPhysical { px, py, button, count, .. } => {
                                let (px, py, button, count) = (*px, *py, *button, *count);
                                tokio::task::spawn_blocking(move || {
                                    super::background::click_background(px, py, button, count, binding)
                                })
                                .await
                                .ok()
                            }
                            OsAction::TypeText { text } => {
                                let t = text.clone();
                                tokio::task::spawn_blocking(move || {
                                    super::background::type_background(bg_hwnd, &t, binding)
                                })
                                .await
                                .ok()
                            }
                            OsAction::Scroll { dx, dy } => {
                                let (dx, dy) = (*dx, *dy);
                                let (sx, sy) = last_scroll
                                    .map(|(x, y, _)| (x, y))
                                    .unwrap_or_else(super::takeover::current_cursor_pos);
                                tokio::task::spawn_blocking(move || {
                                    super::background::scroll_background(sx, sy, dx, dy, binding)
                                })
                                .await
                                .ok()
                            }
                            _ => None,
                        };
                        match bg_outcome {
                            Some(super::background::BackgroundOutcome::Delivered { via: bg_via, verified }) => {
                                bg_done = Some((true, None, Some(verified), json!(bg_via)));
                            }
                            Some(super::background::BackgroundOutcome::Refused { reason }) => {
                                bg_done = Some((false, Some(reason.to_string()), Some(false), json!("failed")));
                            }
                            _ => {}
                        }
                    }
                }
            }

            if let Some((ok, err, v, ver_val)) = bg_done {
                step_verified = v;
                step_verification = ver_val;
                (ok, err)
            } else {
                let mon = *mgr.last_monitor.read().unwrap();
                let app_bg = mgr.app.clone();
                let res = tokio::task::spawn_blocking(move || {
                    os::execute_with_options(action, &app_bg, mon.as_ref(), &opts)
                })
                .await
                .map_err(|_| "desktop_act_panicked".to_string())?
                .map_err(|e| format!("step_{idx}: {}", e.message))?;

                let ok = res.get("ok").and_then(Value::as_bool).unwrap_or(true);
                let err = res.get("error").and_then(Value::as_str).map(str::to_string);
                step_verified = res.get("verified").and_then(Value::as_bool);
                step_verification = res.get("verification").cloned().unwrap_or(Value::Null);
                step_requested_path = res.get("requestedPath").cloned().unwrap_or(Value::Null);
                step_matched_window = res.get("matchedWindow").cloned().unwrap_or(Value::Null);
                step_request_kind = res.get("requestKind").cloned().unwrap_or(Value::Null);
                (ok, err)
            }
        } else {
            (true, None)
        };

        let mut step_entry = json!({
            "step": idx,
            "ok": step_ok,
            "via": via,
            "point": resolved_pt.map(|(x, y)| json!([x, y])),
            "physPoint": phys_pt.map(|(x, y)| json!([x, y])),
        });
        if let Some(verified) = step_verified {
            step_entry["verified"] = json!(verified);
        }
        if !step_verification.is_null() {
            step_entry["verification"] = step_verification.clone();
        }
        if !step_requested_path.is_null() {
            step_entry["requestedPath"] = step_requested_path.clone();
        }
        if !step_matched_window.is_null() {
            step_entry["matchedWindow"] = step_matched_window.clone();
        }
        if !step_request_kind.is_null() {
            step_entry["requestKind"] = step_request_kind.clone();
        }
        step_results.push(step_entry);
        if !step_ok {
            let err_text = err_msg.unwrap_or_else(|| "step_failed".into());
            let mut payload = json!({
                "ok": false,
                "verified": false,
                "error": err_text,
                "completedSteps": idx,
                "totalSteps": cmds.len(),
                "stepResults": step_results,
            });
            attach_ui_insight(mgr, &mut payload, &err_text, idx, cmds).await;
            return Ok((payload, None));
        }
        if matches!(cmd, ActCmd::Open { .. }) {
            if let Some(verified) = step_verified {
                open_verifications.push(json!({
                    "verified": verified,
                    "verification": step_verification.clone(),
                    "requestedPath": step_requested_path.clone(),
                    "matchedWindow": step_matched_window.clone(),
                    "requestKind": step_request_kind.clone(),
                }));
            }
        }
        if matches!(cmd, ActCmd::Type { .. }) {
            type_verifications.push(
                step_verification
                    .as_str()
                    .unwrap_or("unknown")
                    .to_string(),
            );
        }
        raw_cache = None;
        if idx + 1 < cmds.len() {
            let settle_ms = match cmd {
                ActCmd::Click { .. } => {
                    if via == "uia_native" {
                        25
                    } else {
                        45
                    }
                }
                ActCmd::Open { .. } => 100,
                ActCmd::Scroll { .. } => 55,
                ActCmd::Press { .. } => 25,
                ActCmd::Type { .. } => 25,
                ActCmd::Drag { .. } | ActCmd::Hover { .. } | ActCmd::Move { .. } => 35,
                _ => 0,
            };
            if settle_ms > 0 {
                tokio::time::sleep(Duration::from_millis(settle_ms)).await;
            }
            // Refresh target window context across steps so after `open` or a
            // dialog-spawning click the next step captures and searches the new window.
            if matches!(
                cmd,
                ActCmd::Open { .. }
                    | ActCmd::Click { .. }
                    | ActCmd::Press { .. }
                    | ActCmd::Drag { .. }
            ) {
                if let Some((h, r)) = uia::resolve_target_desktop_hwnd() {
                    preferred_hwnd = Some(h);
                    preferred_rect = Some(r);
                }
            }
        }
    }

    // Helper closure to evaluate real post-action visual/focus changes
    let verify_against = |before_r: Option<&vision::RawCapture>,
                          after_r: Option<&vision::RawCapture>,
                          click_info: Option<&ResolvedTarget>,
                          after_fg: Option<&os::ForegroundWindowInfo>| {
        let fg_changed = before_fg.as_ref().map(|f| (f.hwnd, &f.title, &f.process))
            != after_fg.map(|f| (f.hwnd, &f.title, &f.process));
        let mut screen_ch = false;
        let mut patch_ch = false;
        if let (Some(br), Some(ar)) = (before_r, after_r) {
            screen_ch = vision::global_raw_diff(&br.rgba, &ar.rgba);
            if let Some(c) = click_info {
                let (pc, _, _) = vision::patch_pixel_diff(
                    &br.rgba,
                    &ar.rgba,
                    &ar.monitor,
                    c.phys_x,
                    c.phys_y,
                    72,
                );
                patch_ch = pc;
            }
        }
        (fg_changed, screen_ch, patch_ch)
    };

    // Event-driven UI settle (Freefall `settle.py` + `observation::UiSettleTracker`):
    // exits immediately once post-action frames stabilize; tightly capped at 220ms
    // for clicks/typing (420ms for window launches/drags) so voice control feels snappy.
    let needs_visual_settle = has_click || before_raw.is_some();
    if let Some((h, _)) = uia::resolve_target_desktop_hwnd() {
        preferred_hwnd = Some(h);
    }
    let mut after_raw: Option<vision::RawCapture> = None;
    if needs_visual_settle && (vision_on || before_raw.is_some()) {
        let settle_start = std::time::Instant::now();
        let has_heavy_layout = cmds
            .iter()
            .any(|c| matches!(c, ActCmd::Open { .. } | ActCmd::Drag { .. }));
        let settle_budget_ms = if has_heavy_layout { 420 } else { 220 };
        let mut tracker = super::observation::UiSettleTracker::new(settle_start, 1, 16);
        let deadline = settle_start + Duration::from_millis(settle_budget_ms);
        tokio::time::sleep(Duration::from_millis(30)).await;
        loop {
            let hwnd_after = preferred_hwnd;
            let shot = tokio::task::spawn_blocking(move || {
                vision::capture_raw_monitor_fresh(target_mon, hwnd_after)
            })
            .await
            .ok()
            .and_then(Result::ok);
            if let Some(raw) = shot {
                let fp = vision::FrameFingerprint::from_rgba(&raw.rgba);
                let state = tracker.observe(&fp, std::time::Instant::now());
                after_raw = Some(raw);
                if matches!(state, super::observation::SettleState::Settled { .. })
                    || std::time::Instant::now() >= deadline
                {
                    break;
                }
            } else {
                break;
            }
            tokio::time::sleep(Duration::from_millis(45)).await;
        }
    } else if vision_on || before_raw.is_some() {
        let hwnd_after = preferred_hwnd;
        after_raw = tokio::task::spawn_blocking(move || {
            vision::capture_raw_monitor_fresh(target_mon, hwnd_after)
        })
        .await
        .ok()
        .and_then(Result::ok);
    }
    let mut after_fg = os::get_foreground_window_info();

    let (mut foreground_changed, mut screen_changed, mut patch_changed) = verify_against(
        before_raw.as_ref(),
        after_raw.as_ref(),
        last_click.as_ref().map(|(r, _, _, _)| r),
        after_fg.as_ref(),
    );
    // Opensky `leftText` + `scrollMoved` directional verification:
    // 1. If text was typed and UIA didn't confirm ValuePattern, check real glyph
    //    appearance (ignoring 1px blinking carets) instead of relying only on 32x18 grid.
    if has_type && !screen_changed {
        if let (Some(br), Some(ar)) = (before_raw.as_ref(), after_raw.as_ref()) {
            let text_region = last_click.as_ref().map(|(r, _, _, _)| {
                (r.phys_x - 240, r.phys_y - 45, r.phys_x + 240, r.phys_y + 45)
            });
            if vision::verify_typed_text_rendered(
                &br.rgba,
                &ar.rgba,
                &ar.monitor,
                text_region.or(preferred_rect),
                &typed_text_accum,
            ) {
                screen_changed = true;
            }
        }
    }
    // 2. If scrolling ran, verify directional content motion via column-shift optical flow.
    let scroll_moved: Option<bool> = match (last_scroll, before_raw.as_ref(), after_raw.as_ref()) {
        (Some((sx, sy, sdy)), Some(br), Some(ar)) => Some(vision::verify_scroll_moved(
            &br.rgba,
            &ar.rgba,
            &ar.monitor,
            sx,
            sy,
            sdy,
        )),
        _ => None,
    };
    if scroll_moved == Some(true) {
        screen_changed = true;
    }
    if any_uia_activated {
        // Two-phase UIA Invoke / Toggle / SelectionItem already verified on the control.
        patch_changed = true;
    }
    let has_open = cmds.iter().any(|cmd| matches!(cmd, ActCmd::Open { .. }));
    let open_verified = !has_open || (!open_verifications.is_empty()
        && open_verifications.iter().all(|entry| entry["verified"] == true));
    let click_observed = foreground_changed || screen_changed || patch_changed;
    let (mut verified, mut verify_error) = compute_act_verification(
        open_verified,
        has_click,
        has_type,
        &type_verifications,
        foreground_changed,
        screen_changed,
        patch_changed,
    );
    let mut retried = false;
    let mut retry_via: Option<&'static str> = None;

    // Smart 1-shot auto-retry ONLY when a click itself produced zero observable effect
    // (never blindly re-click when the failure was unverified typing).
    if has_click && !click_observed && !has_type
        && !focused_control().await.is_some_and(|info| info.is_editable || info.is_password)
    {
        mgr.check_desktop(epoch).map_err(|e| e.to_string())?;
        if let Some((orig, semantic_label, button, count)) = last_click {
            retried = true;
            let mut invoked_natively = false;

            // 1. Try native UIA InvokePattern / SelectionItemPattern first if semantic
            if let Some(label) = &semantic_label {
                let mon_override = *mgr.last_monitor.read().unwrap();
                if let Some((node, mon, _)) = uia::click_target_via_uia_smart_guarded(
                    mon_override,
                    label.clone(),
                    true,
                    Some((std::sync::Arc::clone(&mgr.gui_epoch), epoch)),
                )
                .await
                {
                    if node.activated_via_uia {
                        *mgr.last_monitor.write().unwrap() = Some(mon);
                        invoked_natively = true;
                        retry_via = Some("uia_invoke_retry");
                    }
                }
            }
            mgr.check_desktop(epoch).map_err(|e| e.to_string())?;

            // 2. If not natively invoked, escalate to Vision Grounder (when first pass used UIA/OCR)
            //    or re-click once after focus activation settled.
            if !invoked_natively {
                let mut retry_pt = orig;
                if let (Some(ref label), Some(ref latest_raw)) = (&semantic_label, &after_raw) {
                    if orig.via != "vision_grounder" {
                        let raw_clone = latest_raw.clone();
                        if let Ok(Ok(frame)) = tokio::task::spawn_blocking(move || {
                            vision::raw_to_jpeg_frame(&raw_clone)
                        })
                        .await
                        {
                            if let Ok(Some(pt)) =
                                executor::locate_element_with_executor(&settings, label, &frame.jpeg)
                                    .await
                            {
                                mgr.telemetry.inc_executor_call();
                                let (px, py) = os::grid_to_physical_pixel(pt.x, pt.y, &latest_raw.monitor);
                                retry_pt = ResolvedTarget {
                                    phys_x: px,
                                    phys_y: py,
                                    grid_x: pt.x,
                                    grid_y: pt.y,
                                    monitor: latest_raw.monitor,
                                    via: "vision_retry",
                                    already_activated: false,
                                };
                            }
                        }
                    }
                }
                retry_via = Some(if retry_pt.via == "vision_retry" {
                    "vision_retry"
                } else {
                    "refocus_click_retry"
                });
                let retry_opts = ExecuteOptions {
                    full_access: settings.access_level == super::types::AccessLevel::Full,
                    takeover_guard: settings.takeover_guard,
                    smooth_mouse: false,
                    park_window_on_click: settings.park_window_on_click,
                    monitor_id: target_mon,
                    epoch: Some(std::sync::Arc::clone(&mgr.gui_epoch)),
                    expected_epoch: epoch,
                    skip_dedup: true,
                };
                let app_bg = mgr.app.clone();
                let mon_opt = Some(retry_pt.monitor);
                let retry_res = tokio::task::spawn_blocking(move || {
                    os::execute_with_options(
                        OsAction::ClickPhysical {
                            px: retry_pt.phys_x,
                            py: retry_pt.phys_y,
                            grid_x: retry_pt.grid_x,
                            grid_y: retry_pt.grid_y,
                            button,
                            count,
                        },
                        &app_bg,
                        mon_opt.as_ref(),
                        &retry_opts,
                    )
                })
                .await;
                if let Ok(Ok(ref v)) = retry_res {
                    if v.get("ok").and_then(Value::as_bool) != Some(true) {
                        super::flight_log::warn(
                            "desktop_act",
                            "refocus_click_retry_failed",
                            json!({ "result": v }),
                        );
                    }
                }

                // Check diff around the retried physical point too
                tokio::time::sleep(Duration::from_millis(120)).await;
                after_fg = os::get_foreground_window_info();
                let hwnd_retry = preferred_hwnd;
                if let Ok(Ok(retry_raw)) = tokio::task::spawn_blocking(move || {
                    vision::capture_raw_monitor(target_mon, hwnd_retry)
                })
                .await
                {
                    let (fg2, sc2, pc2) = verify_against(
                        before_raw.as_ref(),
                        Some(&retry_raw),
                        Some(&retry_pt),
                        after_fg.as_ref(),
                    );
                    foreground_changed |= fg2;
                    screen_changed |= sc2;
                    patch_changed |= pc2;
                    after_raw = Some(retry_raw);
                }
            } else {
                tokio::time::sleep(Duration::from_millis(120)).await;
                after_fg = os::get_foreground_window_info();
                let hwnd_retry = preferred_hwnd;
                if let Ok(Ok(retry_raw)) = tokio::task::spawn_blocking(move || {
                    vision::capture_raw_monitor(target_mon, hwnd_retry)
                })
                .await
                {
                    let (fg2, sc2, pc2) = verify_against(
                        before_raw.as_ref(),
                        Some(&retry_raw),
                        Some(&orig),
                        after_fg.as_ref(),
                    );
                    foreground_changed |= fg2;
                    screen_changed |= sc2;
                    patch_changed |= pc2;
                    after_raw = Some(retry_raw);
                }
            }
            mgr.check_desktop(epoch).map_err(|e| e.to_string())?;
            let (v, err) = compute_act_verification(
                open_verified,
                has_click,
                has_type,
                &type_verifications,
                foreground_changed,
                screen_changed,
                patch_changed,
            );
            verified = v;
            verify_error = err;
        }
    }
    mgr.check_desktop(epoch).map_err(|e| e.to_string())?;

    let mut inline_b64: Option<String> = None;
    if let Some(ref ar) = after_raw {
        *mgr.last_monitor.write().unwrap() = Some(ar.monitor);
        if truncated_before_next_click
            || (vision_on && (settings.post_action_screenshot || !verified))
        {
            let ar_clone = ar.clone();
            if let Ok(Ok(frame)) =
                tokio::task::spawn_blocking(move || vision::raw_to_jpeg_frame(&ar_clone)).await
            {
                inline_b64 = Some(base64::engine::general_purpose::STANDARD.encode(&frame.jpeg));
            }
        }
    }

    // Honest contract: never claim `ok: true` when a click produced zero visible or focus effect.
    let overall_ok = verified;
    let mut payload = json!({
        "ok": overall_ok,
        "verified": verified,
        "retried": retried,
        "retryVia": retry_via,
        "completedSteps": cmds.len(),
        "totalSteps": parsed_cmds.len(),
        "foregroundTitle": after_fg.as_ref().map(|f| f.title.clone()),
        "foregroundProcess": after_fg.as_ref().map(|f| f.process.clone()),
        "foregroundChanged": foreground_changed,
        "screenChanged": screen_changed,
        "patchChanged": patch_changed,
        "scrollMoved": scroll_moved,
        "stepResults": step_results,
    });
    if scroll_moved == Some(false) && !has_click && !has_type && !has_open {
        payload["scrollWarning"] = json!(
            "Scroll sent, but pane pixels did not shift in the requested direction (end of list or pointer outside scrollable pane)."
        );
    }
    if truncated_before_next_click {
        payload["partial"] = json!(true);
        payload["truncatedBeforeNextClick"] = json!(true);
        payload["remainingSteps"] = json!(remaining_cmds.len());
        payload["hint"] = json!(format!(
            "ВНИМАНИЕ: выполнена только часть пакета ({}/{} шагов), оставшиеся {} шагов НЕ выполнены! Посмотри свежий скриншот и выполни оставшиеся шаги сейчас — НЕ говори пользователю, что всё уже отправлено или готово.",
            cmds.len(),
            parsed_cmds.len(),
            remaining_cmds.len()
        ));
    }
    if !open_verifications.is_empty() {
        payload["openVerification"] = json!(open_verifications);
    }
    if !overall_ok {
        let err_code = verify_error.unwrap_or(if !open_verified {
            "window_not_verified"
        } else {
            "click_had_no_visible_effect"
        });
        payload["error"] = json!(err_code);
        let mon_override = *mgr.last_monitor.read().unwrap();
        if let Some((win_title, table)) = uia::inspect_target_uia_summary(mon_override, 48).await {
            payload["activeWindow"] = json!(win_title);
            payload["visibleControls"] = json!(table);
        }
    }
    super::flight_log::timed(
        "desktop_act",
        if overall_ok { "complete" } else { "no_effect" },
        if overall_ok { "info" } else { "warn" },
        act_started.elapsed().as_millis() as u64,
        json!({
            "lines": lines,
            "ok": overall_ok,
            "verified": verified,
            "retried": retried,
            "retryVia": retry_via,
            "foregroundChanged": foreground_changed,
            "screenChanged": screen_changed,
            "patchChanged": patch_changed,
            "foregroundTitle": after_fg.as_ref().map(|f| f.title.clone()),
            "foregroundProcess": after_fg.as_ref().map(|f| f.process.clone()),
            "openVerification": open_verifications,
            "stepResults": step_results,
        }),
    );
    Ok((payload, inline_b64))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_line_preserves_spaces_unicode_and_backslash_paths() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("Папка с пробелами").join("new folder");
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("отчёт 2026.txt");
        std::fs::write(&file, "x").unwrap();
        let folder_path = folder.to_string_lossy().to_string();
        let file_path = file.to_string_lossy().to_string();
        let lines = vec![
            format!("open \"{folder_path}\""),
            format!("open \"{file_path}\""),
        ];
        let cmds = parse_act_lines(&lines).unwrap();
        assert_eq!(
            cmds[0],
            ActCmd::Open {
                target: folder_path.clone()
            }
        );
        assert_eq!(
            cmds[1],
            ActCmd::Open {
                target: file_path.clone()
            }
        );
        assert_eq!(
            resolve_open_alias(&folder_path),
            ("explorer.exe".into(), vec![folder_path.clone()])
        );
        let (prog, args) = resolve_open_alias(&file_path);
        assert_eq!(prog, "explorer.exe");
        assert_eq!(args, vec![format!("/select,{file_path}")]);
        assert_eq!(
            os::parse_explorer_request(&prog, &args),
            Some(os::ExplorerRequest::Select(file_path))
        );
    }

    #[test]
    fn open_alias_opens_existing_directory_and_selects_file() {
        let dir = tempfile::tempdir().unwrap();
        let dir_path = dir.path().to_string_lossy().to_string();
        assert_eq!(
            resolve_open_alias(&dir_path),
            ("explorer.exe".into(), vec![dir_path.clone()])
        );
        let file = dir.path().join("note.txt");
        std::fs::write(&file, "x").unwrap();
        let file_path = file.to_string_lossy().to_string();
        let (prog, args) = resolve_open_alias(&file_path);
        assert_eq!(prog, "explorer.exe");
        assert_eq!(args, vec![format!("/select,{file_path}")]);
    }

    #[test]
    fn parses_freefall_semantic_and_chord_lines() {
        let lines = vec![
            r#"click @"Search button""#.to_string(),
            r#"type "hello\nworld""#.to_string(),
            "press primary+l".to_string(),
            "double 500 300".to_string(),
            "scroll 0 -5".to_string(),
            r#"open "downloads""#.to_string(),
            "wait 250".to_string(),
        ];
        let cmds = parse_act_lines(&lines).unwrap();
        assert_eq!(cmds.len(), 7);
        assert_eq!(
            cmds[0],
            ActCmd::Click {
                target: ActTarget::Semantic("Search button".into()),
                button: Button::Left,
                count: 1
            }
        );
        assert_eq!(
            cmds[1],
            ActCmd::Type {
                text: "hello\nworld".into()
            }
        );
        assert_eq!(
            cmds[2],
            ActCmd::Press {
                keys: vec!["CTRL".into(), "L".into()]
            }
        );
        assert_eq!(
            cmds[3],
            ActCmd::Click {
                target: ActTarget::Grid(500, 300),
                button: Button::Left,
                count: 2
            }
        );
        assert_eq!(cmds[4], ActCmd::Scroll { target: None, dx: 0, dy: -5 });
        assert_eq!(cmds[5], ActCmd::Open { target: "downloads".into() });
        assert_eq!(cmds[6], ActCmd::Wait { ms: 250 });
    }

    #[test]
    fn parses_dexter_hover_drag_and_scroll_until() {
        let lines = vec![
            r#"hover @"Help menu""#.to_string(),
            r#"drag @"Candle" @"Done""#.to_string(),
            "drag 200 300 700 300".to_string(),
            r#"scroll until @"Nordic cabinet" down"#.to_string(),
            r#"scroll until @"Top" up"#.to_string(),
        ];
        let cmds = parse_act_lines(&lines).unwrap();
        assert_eq!(cmds.len(), 5);
        assert_eq!(
            cmds[0],
            ActCmd::Hover {
                target: ActTarget::Semantic("Help menu".into())
            }
        );
        assert_eq!(
            cmds[1],
            ActCmd::Drag {
                from: ActTarget::Semantic("Candle".into()),
                to: ActTarget::Semantic("Done".into()),
                button: Button::Left,
            }
        );
        assert_eq!(
            cmds[2],
            ActCmd::Drag {
                from: ActTarget::Grid(200, 300),
                to: ActTarget::Grid(700, 300),
                button: Button::Left,
            }
        );
        assert_eq!(
            cmds[3],
            ActCmd::ScrollUntil {
                target: "Nordic cabinet".into(),
                dy: -5,
            }
        );
        assert_eq!(
            cmds[4],
            ActCmd::ScrollUntil {
                target: "Top".into(),
                dy: 5,
            }
        );
    }

    #[test]
    fn parses_russian_and_curly_typographic_quotes() {
        let lines = vec![
            "click @«Новая задача»".to_string(),
            "click @“Save changes”".to_string(),
            "click @‘Open file’".to_string(),
        ];
        let cmds = parse_act_lines(&lines).unwrap();
        assert_eq!(
            cmds[0],
            ActCmd::Click {
                target: ActTarget::Semantic("Новая задача".into()),
                button: Button::Left,
                count: 1,
            }
        );
        assert_eq!(
            cmds[1],
            ActCmd::Click {
                target: ActTarget::Semantic("Save changes".into()),
                button: Button::Left,
                count: 1,
            }
        );
        assert_eq!(
            cmds[2],
            ActCmd::Click {
                target: ActTarget::Semantic("Open file".into()),
                button: Button::Left,
                count: 1,
            }
        );
    }

    #[test]
    fn parses_at_prefixed_and_comma_grid_coordinates_without_semantic_fallback() {
        let lines = vec![
            "click @480,450".to_string(),
            "click @480,450 right".to_string(),
            r#"click @"510,500""#.to_string(),
            "click @400 600".to_string(),
            "click 320,240 x2".to_string(),
            r#"click @"Отмена""#.to_string(),
        ];
        let cmds = parse_act_lines(&lines).unwrap();
        assert_eq!(
            cmds[0],
            ActCmd::Click { target: ActTarget::Grid(480, 450), button: Button::Left, count: 1 }
        );
        assert_eq!(
            cmds[1],
            ActCmd::Click { target: ActTarget::Grid(480, 450), button: Button::Right, count: 1 }
        );
        assert_eq!(
            cmds[2],
            ActCmd::Click { target: ActTarget::Grid(510, 500), button: Button::Left, count: 1 }
        );
        assert_eq!(
            cmds[3],
            ActCmd::Click { target: ActTarget::Grid(400, 600), button: Button::Left, count: 1 }
        );
        assert_eq!(
            cmds[4],
            ActCmd::Click { target: ActTarget::Grid(320, 240), button: Button::Left, count: 2 }
        );
        assert_eq!(
            cmds[5],
            ActCmd::Click { target: ActTarget::Semantic("Отмена".into()), button: Button::Left, count: 1 }
        );
    }

    #[test]
    fn rejects_empty_oversized_and_unsafe_chords() {
        assert!(parse_act_lines(&[]).is_err());
        assert!(parse_act_lines(&["press ctrl+alt+del".into()]).is_err());
        let too_many = vec!["wait 100".to_string(); MAX_ACT_LINES + 1];
        assert!(parse_act_lines(&too_many).is_err());
    }

    #[test]
    fn accepts_common_shortcut_and_typewrite_aliases() {
        let lines = vec![
            "shortcut ctrl+a".to_string(),
            r#"typewrite "Привет""#.to_string(),
            r#"write "мир""#.to_string(),
        ];
        let cmds = parse_act_lines(&lines).unwrap();
        assert_eq!(
            cmds[0],
            ActCmd::Press {
                keys: vec!["CTRL".into(), "A".into()]
            }
        );
        assert_eq!(cmds[1], ActCmd::Type { text: "Привет".into() });
        assert_eq!(cmds[2], ActCmd::Type { text: "мир".into() });
    }

    #[test]
    fn click_patch_diff_alone_never_verifies_unconfirmed_typing() {
        // Reproduces the Paseo.exe false positive: click caused local cursor/hover
        // patch_changed=true, UIA returned unknown, global screen_changed=false.
        let unknown = vec!["unknown".to_string()];
        assert_eq!(
            compute_act_verification(true, true, true, &unknown, false, false, true),
            (false, Some("typed_text_unverified"))
        );
        // Global screen_changed=true (text actually rendered on screen) verifies typing.
        assert_eq!(
            compute_act_verification(true, true, true, &unknown, false, true, true),
            (true, None)
        );
        // UIA-verified typing succeeds even without a global screen diff.
        let verified = vec!["verified".to_string()];
        assert_eq!(
            compute_act_verification(true, true, true, &verified, false, false, true),
            (true, None)
        );
        // Click-only sequence still verifies on local patch_changed.
        assert_eq!(
            compute_act_verification(true, true, false, &[], false, false, true),
            (true, None)
        );
    }

    #[test]
    fn scroll_direction_words_match_win32_wheel_sign() {
        let lines = vec![
            r#"scroll @"List" down"#.to_string(),
            r#"scroll @"List" up"#.to_string(),
            r#"scroll @"List" down 8"#.to_string(),
            r#"scroll @"List" up 4"#.to_string(),
            "scroll down".to_string(),
            "scroll up 3".to_string(),
            "scroll вниз".to_string(),
            "scroll вверх".to_string(),
        ];
        let cmds = parse_act_lines(&lines).unwrap();
        assert_eq!(cmds[0], ActCmd::Scroll { target: Some(ActTarget::Semantic("List".into())), dx: 0, dy: -5 });
        assert_eq!(cmds[1], ActCmd::Scroll { target: Some(ActTarget::Semantic("List".into())), dx: 0, dy: 5 });
        assert_eq!(cmds[2], ActCmd::Scroll { target: Some(ActTarget::Semantic("List".into())), dx: 0, dy: -8 });
        assert_eq!(cmds[3], ActCmd::Scroll { target: Some(ActTarget::Semantic("List".into())), dx: 0, dy: 4 });
        assert_eq!(cmds[4], ActCmd::Scroll { target: None, dx: 0, dy: -5 });
        assert_eq!(cmds[5], ActCmd::Scroll { target: None, dx: 0, dy: 3 });
        assert_eq!(cmds[6], ActCmd::Scroll { target: None, dx: 0, dy: -5 });
        assert_eq!(cmds[7], ActCmd::Scroll { target: None, dx: 0, dy: 5 });
    }

    #[test]
    fn open_aliases_resolve_to_safe_app_uris() {
        for alias in ["settings", "настройки", "obsidian", "spotify", "telegram"] {
            let (uri, _) = resolve_open_alias(alias);
            assert!(
                os::is_safe_app_uri(&uri),
                "built-in alias `{alias}` -> `{uri}` must pass os::is_safe_app_uri"
            );
        }
        assert!(!os::is_safe_app_uri("file:///C:/Windows/System32/cmd.exe"));
        assert!(!os::is_safe_app_uri("javascript:alert(1)"));
        assert!(!os::is_safe_app_uri("ms-settings: && calc"));
    }

    #[test]
    fn up_to_next_look_splits_before_stale_grid_click_and_keeps_type_chains() {
        let chain = parse_act_lines(&[
            "click 400 200".into(),
            "press ctrl+a".into(),
            r#"type "hello""#.into(),
            "press enter".into(),
        ])
        .unwrap();
        let (now, rest) = split_up_to_next_look(&chain);
        assert_eq!(now.len(), 4);
        assert!(rest.is_empty());

        // Click -> type -> click (input + prompt + Send button) executes atomically in ONE call.
        let click_type_send = parse_act_lines(&[
            "click 400 200".into(),
            r#"type "query""#.into(),
            "click 600 500".into(),
        ])
        .unwrap();
        let (now2, rest2) = split_up_to_next_look(&click_type_send);
        assert_eq!(now2.len(), 3);
        assert!(rest2.is_empty());

        // Two consecutive navigation clicks without typing still pause before the 2nd click.
        let nav_clicks = parse_act_lines(&[
            "click 77 131".into(),
            "click 575 780".into(),
            r#"type "prompt""#.into(),
        ])
        .unwrap();
        let (now_nav, rest_nav) = split_up_to_next_look(&nav_clicks);
        assert_eq!(now_nav.len(), 1);
        assert_eq!(rest_nav.len(), 2);

        let zoomed = parse_act_lines(&["zoom 400 200 200 150".into(), "click 500 300".into()]).unwrap();
        let (now3, rest3) = split_up_to_next_look(&zoomed);
        assert_eq!(now3.len(), 1);
        assert_eq!(now3[0], ActCmd::Zoom { x: 400, y: 200, w: 200, h: 150 });
        assert_eq!(rest3.len(), 1);
    }

    #[test]
    fn tolerates_stringified_lines_named_xy_and_click_at_aliases() {
        let stringified = serde_json::json!({
            "lines": "[\"click 575 817\", \"type \\\"Сгенерируй картинку\\\"\"]"
        });
        let extracted = extract_act_lines(&stringified);
        assert_eq!(extracted.len(), 2);
        let cmds = parse_act_lines(&extracted).unwrap();
        assert_eq!(
            cmds[0],
            ActCmd::Click { target: ActTarget::Grid(575, 817), button: Button::Left, count: 1 }
        );
        assert_eq!(cmds[1], ActCmd::Type { text: "Сгенерируй картинку".into() });

        let named_xy = parse_act_line("click x=500 y=830").unwrap();
        assert_eq!(
            named_xy,
            ActCmd::Click { target: ActTarget::Grid(500, 830), button: Button::Left, count: 1 }
        );

        let quoted_xy = parse_act_line(r#"click "x=500 y=830""#).unwrap();
        assert_eq!(
            quoted_xy,
            ActCmd::Click { target: ActTarget::Grid(500, 830), button: Button::Left, count: 1 }
        );

        let click_at = parse_act_line("click_at 500, 830").unwrap();
        assert_eq!(
            click_at,
            ActCmd::Click { target: ActTarget::Grid(500, 830), button: Button::Left, count: 1 }
        );

        let open_url = parse_act_line(r#"open_url "https://chatgpt.com""#).unwrap();
        assert_eq!(open_url, ActCmd::Open { target: "https://chatgpt.com".into() });

        let fn_click = parse_act_line("click_at(500, 830)").unwrap();
        assert_eq!(
            fn_click,
            ActCmd::Click { target: ActTarget::Grid(500, 830), button: Button::Left, count: 1 }
        );

        let fn_type = parse_act_line(r#"type("hello world")"#).unwrap();
        assert_eq!(fn_type, ActCmd::Type { text: "hello world".into() });
    }
}
