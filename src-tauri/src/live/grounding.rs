//! Local Windows WinRT OCR coordinate grounding for Live Agent GUI actions.
//!
//! Inspired by Opensky's parallel label-grounding worker, upgraded for Windows
//! using native `Windows.Media.Ocr` (supports Russian + English offline with
//! zero external models/WASM).
//!
//! Safety invariant: returns a `[0..1000]` coordinate ONLY when an unambiguous
//! single match is found — never guesses between duplicate buttons.

use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq)]
pub struct OcrWordBox {
    pub text: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct OcrLineBox {
    pub text: String,
    pub words: Vec<OcrWordBox>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroundedPoint {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

static OCR_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

struct OcrInFlight(&'static AtomicBool);

impl OcrInFlight {
    fn try_acquire() -> Option<Self> {
        OCR_IN_FLIGHT
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .ok()
            .map(|_| Self(&OCR_IN_FLIGHT))
    }
}

impl Drop for OcrInFlight {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// Normalizes UI text across Russian and English, stripping punctuation and
/// common spoken filler nouns ("button", "кнопка", "вкладка", etc.).
pub fn normalize_target(raw: &str) -> String {
    let cleaned: String = raw
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect();
    let mut tokens: Vec<&str> = cleaned.split_whitespace().collect();

    // Strip leading articles/filler words
    while let Some(&first) = tokens.first() {
        if matches!(
            first,
            "the" | "a" | "an" | "кнопка" | "кнопку" | "вкладка" | "вкладку" | "ссылка" | "ссылку" | "иконка" | "иконку" | "поле"
        ) {
            tokens.remove(0);
        } else {
            break;
        }
    }
    // Strip trailing UI control nouns
    while let Some(&last) = tokens.last() {
        if matches!(
            last,
            "button" | "tab" | "link" | "icon" | "checkbox" | "field" | "input" | "кнопка" | "кнопку" | "вкладка" | "ссылка"
        ) {
            tokens.pop();
        } else {
            break;
        }
    }
    tokens.join(" ")
}

fn clean_ocr_token(raw: &str) -> String {
    raw.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn union_boxes_to_grid(boxes: &[&OcrWordBox], img_w: u32, img_h: u32) -> Option<GroundedPoint> {
    if boxes.is_empty() || img_w == 0 || img_h == 0 {
        return None;
    }
    let mut left = f32::INFINITY;
    let mut top = f32::INFINITY;
    let mut right = f32::NEG_INFINITY;
    let mut bottom = f32::NEG_INFINITY;
    for b in boxes {
        left = left.min(b.x);
        top = top.min(b.y);
        right = right.max(b.x + b.width);
        bottom = bottom.max(b.y + b.height);
    }
    if !left.is_finite() || !right.is_finite() || right <= left || bottom <= top {
        return None;
    }
    let cx = ((left + right) * 500.0 / img_w as f32).round() as i32;
    let cy = ((top + bottom) * 500.0 / img_h as f32).round() as i32;
    let gw = (((right - left) * 1000.0 / img_w as f32).round() as i32).clamp(1, 1000);
    let gh = (((bottom - top) * 1000.0 / img_h as f32).round() as i32).clamp(1, 1000);
    if (0..=1000).contains(&cx) && (0..=1000).contains(&cy) {
        Some(GroundedPoint {
            x: cx,
            y: cy,
            w: gw,
            h: gh,
        })
    } else {
        None
    }
}

/// Pure matcher over extracted OCR lines.
/// Pass 1: exact normalized line match OR exact contiguous word-window match.
/// Pass 2 (only if pass 1 found 0 matches and target >= 4 chars): unambiguous
/// single-word/line contains match.
/// Returns `Some(point)` ONLY when exactly 1 unambiguous match exists.
pub fn match_ocr_target(
    lines: &[OcrLineBox],
    target: &str,
    img_w: u32,
    img_h: u32,
) -> Option<GroundedPoint> {
    let needle = normalize_target(target);
    if needle.chars().count() < 2 {
        return None;
    }
    let needle_words: Vec<&str> = needle.split_whitespace().collect();
    if needle_words.is_empty() {
        return None;
    }

    let mut exact_matches: Vec<GroundedPoint> = Vec::new();
    for line in lines {
        let cleaned_words: Vec<(String, &OcrWordBox)> = line
            .words
            .iter()
            .filter_map(|w| {
                let c = clean_ocr_token(&w.text);
                if c.is_empty() { None } else { Some((c, w)) }
            })
            .collect();

        if cleaned_words.len() >= needle_words.len() {
            for win in cleaned_words.windows(needle_words.len()) {
                let joined = win
                    .iter()
                    .map(|(t, _)| t.as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                if joined == needle {
                    let refs: Vec<&OcrWordBox> = win.iter().map(|(_, b)| *b).collect();
                    if let Some(pt) = union_boxes_to_grid(&refs, img_w, img_h) {
                        exact_matches.push(pt);
                    }
                }
            }
        }
    }

    if exact_matches.len() == 1 {
        return Some(exact_matches[0]);
    }
    if exact_matches.len() > 1 {
        // Ambiguous: multiple identical labels on screen -> refuse to guess.
        return None;
    }

    // Pass 2: unique substring match for longer labels (>= 4 chars)
    if needle.chars().count() >= 4 {
        let mut partial_matches: Vec<GroundedPoint> = Vec::new();
        for line in lines {
            let clean_line = clean_ocr_token(&line.text);
            if clean_line.contains(&needle) {
                let refs: Vec<&OcrWordBox> = line.words.iter().collect();
                if let Some(pt) = union_boxes_to_grid(&refs, img_w, img_h) {
                    partial_matches.push(pt);
                }
            }
        }
        if partial_matches.len() == 1 {
            return Some(partial_matches[0]);
        }
    }

    None
}

/// Runs native Windows WinRT OCR (`Windows.Media.Ocr`) on an encoded JPEG/PNG frame
/// and extracts all recognized lines + word bounding boxes.
#[cfg(windows)]
pub fn recognize_image_bytes(image_bytes: &[u8]) -> Result<(u32, u32, Vec<OcrLineBox>), String> {
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

    let dyn_img = image::load_from_memory(image_bytes)
        .map_err(|e| format!("ocr_decode_failed: {e}"))?;
    let rgba = dyn_img.to_rgba8();
    let (w, h) = (rgba.width(), rgba.height());
    if w == 0 || h == 0 || (w as u64 * h as u64) > 8_000_000 {
        return Err("ocr_invalid_dimensions".into());
    }

    // Convert RGBA -> BGRA8 premultiplied for WinRT SoftwareBitmap
    let mut bgra = rgba.into_raw();
    let (chunks, _) = bgra.as_chunks_mut::<4>();
    for px in chunks {
        px.swap(0, 2);
    }

    let stream = InMemoryRandomAccessStream::new().map_err(|e| format!("winrt_stream: {e}"))?;
    let writer = DataWriter::CreateDataWriter(&stream).map_err(|e| format!("winrt_writer: {e}"))?;
    writer
        .WriteBytes(&bgra)
        .map_err(|e| format!("winrt_write_bytes: {e}"))?;
    let buf = writer
        .DetachBuffer()
        .map_err(|e| format!("winrt_detach_buffer: {e}"))?;

    let bitmap = SoftwareBitmap::CreateCopyFromBuffer(
        &buf,
        BitmapPixelFormat::Bgra8,
        w as i32,
        h as i32,
    )
    .and_then(|bmp| {
        SoftwareBitmap::ConvertWithAlpha(&bmp, BitmapPixelFormat::Bgra8, BitmapAlphaMode::Premultiplied)
    })
    .map_err(|e| format!("winrt_bitmap: {e}"))?;

    let engine = OcrEngine::TryCreateFromUserProfileLanguages()
        .map_err(|e| format!("winrt_ocr_engine: {e}"))?;
    let async_op = engine
        .RecognizeAsync(&bitmap)
        .map_err(|e| format!("winrt_ocr_start: {e}"))?;
    let result = async_op
        .join()
        .map_err(|e| format!("winrt_ocr_wait: {e}"))?;

    let win_lines = result.Lines().map_err(|e| format!("winrt_ocr_lines: {e}"))?;
    let mut out = Vec::with_capacity(win_lines.Size().unwrap_or(0) as usize);
    for line in win_lines {
        let line_text = line.Text().map(|s| s.to_string()).unwrap_or_default();
        let mut words_out = Vec::new();
        if let Ok(words) = line.Words() {
            for word in words {
                let text = word.Text().map(|s| s.to_string()).unwrap_or_default();
                if let Ok(r) = word.BoundingRect() {
                    words_out.push(OcrWordBox {
                        text,
                        x: r.X,
                        y: r.Y,
                        width: r.Width,
                        height: r.Height,
                    });
                }
            }
        }
        out.push(OcrLineBox {
            text: line_text,
            words: words_out,
        });
    }

    Ok((w, h, out))
}

#[cfg(not(windows))]
pub fn recognize_image_bytes(_image_bytes: &[u8]) -> Result<(u32, u32, Vec<OcrLineBox>), String> {
    Err("winrt_ocr_windows_only".into())
}

/// Attempts to locate a named UI label in `jpeg_bytes` using local WinRT OCR
/// with a strict 700 ms timeout so it never stalls the Live voice loop.
pub async fn locate_label_on_frame(
    jpeg_bytes: Vec<u8>,
    target: String,
) -> Option<GroundedPoint> {
    let slot = OcrInFlight::try_acquire()?;
    let task = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let (w, h, lines) = recognize_image_bytes(&jpeg_bytes).ok()?;
        match_ocr_target(&lines, &target, w, h)
    });
    match tokio::time::timeout(std::time::Duration::from_millis(700), task).await {
        Ok(Ok(pt)) => pt,
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn word(text: &str, x: f32, y: f32, width: f32, height: f32) -> OcrWordBox {
        OcrWordBox {
            text: text.into(),
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn normalize_target_strips_russian_and_english_filler() {
        assert_eq!(normalize_target("the Save button"), "save");
        assert_eq!(normalize_target("кнопку Сохранить"), "сохранить");
        assert_eq!(normalize_target("вкладка Настройки"), "настройки");
        assert_eq!(normalize_target("Start listening button"), "start listening");
    }

    #[test]
    fn match_ocr_target_finds_exact_unique_phrase_in_ru_and_en() {
        let lines = vec![
            OcrLineBox {
                text: "Start listening".into(),
                words: vec![
                    word("Start", 400.0, 200.0, 80.0, 30.0),
                    word("listening", 490.0, 200.0, 110.0, 30.0),
                ],
            },
            OcrLineBox {
                text: "Сохранить файл".into(),
                words: vec![
                    word("Сохранить", 100.0, 500.0, 100.0, 20.0),
                    word("файл", 210.0, 500.0, 50.0, 20.0),
                ],
            },
        ];

        // Center of [400..600] on 1000px = 500, center of [200..230] on 1000px = 215
        let en = match_ocr_target(&lines, "the Start listening button", 1000, 1000).unwrap();
        assert_eq!(en.x, 500);
        assert_eq!(en.y, 215);

        let ru = match_ocr_target(&lines, "кнопку Сохранить", 1000, 1000).unwrap();
        assert_eq!(ru.x, 150);
        assert_eq!(ru.y, 510);
    }

    #[test]
    fn match_ocr_target_rejects_ambiguous_duplicate_buttons() {
        let lines = vec![
            OcrLineBox {
                text: "Save".into(),
                words: vec![word("Save", 100.0, 100.0, 60.0, 20.0)],
            },
            OcrLineBox {
                text: "Save".into(),
                words: vec![word("Save", 800.0, 100.0, 60.0, 20.0)],
            },
        ];
        assert_eq!(match_ocr_target(&lines, "Save", 1000, 1000), None);
    }

    #[test]
    fn match_ocr_target_rejects_single_char_noise() {
        let lines = vec![OcrLineBox {
            text: "X".into(),
            words: vec![word("X", 900.0, 10.0, 20.0, 20.0)],
        }];
        assert_eq!(match_ocr_target(&lines, "X", 1000, 1000), None);
    }

    #[test]
    fn match_ocr_target_rejects_ambiguous_partial_and_repeated_word() {
        let partial_lines = vec![
            OcrLineBox {
                text: "Settings".into(),
                words: vec![word("Settings", 100.0, 100.0, 80.0, 20.0)],
            },
            OcrLineBox {
                text: "Open settings".into(),
                words: vec![
                    word("Open", 400.0, 300.0, 40.0, 20.0),
                    word("settings", 450.0, 300.0, 80.0, 20.0),
                ],
            },
        ];
        assert_eq!(match_ocr_target(&partial_lines, "sett", 1000, 1000), None);
        let unique = vec![OcrLineBox {
            text: "Settings".into(),
            words: vec![word("Settings", 100.0, 100.0, 80.0, 20.0)],
        }];
        assert!(match_ocr_target(&unique, "sett", 1000, 1000).is_some());

        let repeated = vec![OcrLineBox {
            text: "Save Save".into(),
            words: vec![
                word("Save", 100.0, 100.0, 60.0, 20.0),
                word("Save", 800.0, 100.0, 60.0, 20.0),
            ],
        }];
        assert_eq!(match_ocr_target(&repeated, "Save", 1000, 1000), None);
    }

    #[test]
    fn ocr_in_flight_gate_is_single_slot() {
        let first = OcrInFlight::try_acquire().unwrap();
        assert!(OcrInFlight::try_acquire().is_none());
        drop(first);
        assert!(OcrInFlight::try_acquire().is_some());
    }

    /// Manual grounding bench (7-controls style, cf. docs/benchmarks/grounding.md).
    /// Captures the primary monitor, OCRs it once, and matches every label in
    /// `GROUNDING_BENCH_LABELS` (comma-separated). No ground truth on an
    /// arbitrary screen: it reports timing + found/missed per label as JSON
    /// lines for a human to score against what is actually visible.
    /// Run: `GROUNDING_BENCH_LABELS="Save,Cancel,OK" cargo test -p tempo
    /// --lib grounding_bench_current_screen -- --ignored --nocapture`
    #[test]
    #[cfg(windows)]
    #[ignore = "needs a live screen; run manually, see docs/benchmarks/grounding.md"]
    fn grounding_bench_current_screen() {
        use std::time::Instant;

        let labels: Vec<String> = std::env::var("GROUNDING_BENCH_LABELS")
            .unwrap_or_else(|_| "Save,Cancel,OK,Settings".into())
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        assert!(!labels.is_empty(), "no labels to match");

        let t0 = Instant::now();
        let monitor = xcap::Monitor::all()
            .expect("monitor list")[0]
            .capture_image()
            .expect("screen capture");
        let capture_ms = t0.elapsed().as_millis();
        let mut png: Vec<u8> = Vec::new();
        monitor
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .expect("png encode");

        let t1 = Instant::now();
        let (w, h, lines) = recognize_image_bytes(&png).expect("winrt ocr");
        let ocr_ms = t1.elapsed().as_millis();

        for label in &labels {
            let t2 = Instant::now();
            let hit = match_ocr_target(&lines, label, w, h);
            let match_us = t2.elapsed().as_micros();
            match hit {
                Some(pt) => println!(
                    "{{\"label\":{label:?},\"found\":true,\"x\":{},\"y\":{},\"capture_ms\":{capture_ms},\"ocr_ms\":{ocr_ms},\"match_us\":{match_us},\"img\":[{w},{h}]}}",
                    pt.x, pt.y,
                ),
                None => println!(
                    "{{\"label\":{label:?},\"found\":false,\"capture_ms\":{capture_ms},\"ocr_ms\":{ocr_ms},\"match_us\":{match_us},\"img\":[{w},{h}]}}",
                ),
            }
        }
    }
}
