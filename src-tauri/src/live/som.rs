//! Set-of-Mark (SoM) overlay renderer and 2x ROI cropper for high-precision GUI grounding.
//!
//! Renders crisp numbered badges (`[1]`, `[2]`, ...) onto an in-memory JPEG copy of
//! the captured screen using Windows UI Automation bounding boxes (zero screen flicker).
//! Models select targets by `mark_id` (`os_click_mark`) instead of guessing raw `(x, y)`
//! pixels on downscaled full-screen frames, eliminating misclicks on small tabs and form inputs.

use std::io::Cursor;
use std::time::{Duration, Instant};

use image::codecs::jpeg::JpegEncoder;
use image::imageops::{crop_imm, resize, FilterType};
use image::{Rgb, RgbImage};
use serde::Serialize;

use super::uia::UiaControlNode;
use super::vision::MonitorRect;

pub const MAX_SOM_MARKS: usize = 48;
const SOM_TTL: Duration = Duration::from_secs(20);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SomMark {
    pub id: u32,
    pub name: String,
    pub control_type: String,
    pub automation_id: String,
    /// Center & dimensions normalized to `[0..1000]` monitor grid.
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

#[derive(Debug, Clone)]
pub struct SomSnapshot {
    pub epoch: u64,
    pub monitor: MonitorRect,
    pub window_title: String,
    pub marks: Vec<SomMark>,
    pub captured_at: Instant,
}

#[derive(Debug, Default)]
pub struct SomCache {
    latest: Option<SomSnapshot>,
}

impl SomCache {
    pub fn store(&mut self, snap: SomSnapshot) {
        self.latest = Some(snap);
    }

    pub fn clear(&mut self) {
        self.latest = None;
    }

    /// Resolves a `mark_id` against the latest cached snapshot, enforcing both
    /// `gui_epoch` freshness and TTL so stale marks from an old window or aborted
    /// action can never be clicked.
    pub fn resolve(&self, mark_id: u32, current_epoch: u64) -> Result<(SomMark, MonitorRect), &'static str> {
        let Some(snap) = self.latest.as_ref() else {
            return Err("som_no_active_snapshot");
        };
        if snap.epoch != current_epoch {
            return Err("som_stale_epoch");
        }
        if snap.captured_at.elapsed() > SOM_TTL {
            return Err("som_snapshot_expired");
        }
        let Some(mark) = snap.marks.iter().find(|m| m.id == mark_id) else {
            return Err("som_mark_not_found");
        };
        Ok((mark.clone(), snap.monitor))
    }
}

/// Deduplicates overlapping UIA controls, sorts in top-to-bottom / left-to-right
/// reading order, and assigns 1-based mark IDs capped at `max_marks`.
pub fn build_marks(controls: &[UiaControlNode], max_marks: usize) -> Vec<SomMark> {
    let cap = max_marks.clamp(1, MAX_SOM_MARKS);
    let mut filtered: Vec<&UiaControlNode> = Vec::with_capacity(controls.len());
    for node in controls {
        if node.w <= 0 || node.h <= 0 || !(0..=1000).contains(&node.x) || !(0..=1000).contains(&node.y) {
            continue;
        }
        let dup = filtered.iter().any(|prev| {
            (prev.x - node.x).abs() <= 6
                && (prev.y - node.y).abs() <= 6
                && prev.control_type == node.control_type
                && prev.name.eq_ignore_ascii_case(&node.name)
        });
        if !dup {
            filtered.push(node);
        }
    }

    // Group into ~20-unit vertical rows for natural reading order.
    filtered.sort_by_key(|n| (n.y / 20, n.x));

    filtered
        .into_iter()
        .take(cap)
        .enumerate()
        .map(|(idx, n)| SomMark {
            id: (idx + 1) as u32,
            name: n.name.clone(),
            control_type: n.control_type.clone(),
            automation_id: n.automation_id.clone(),
            x: n.x,
            y: n.y,
            w: n.w,
            h: n.h,
        })
        .collect()
}

/// Formats a compact, token-efficient legend mapping `[id]` -> role + name + grid coords.
pub fn format_som_legend(marks: &[SomMark]) -> String {
    let mut out = String::new();
    for m in marks {
        let label = if !m.name.is_empty() {
            m.name.as_str()
        } else {
            m.automation_id.as_str()
        };
        out.push_str(&format!(
            "[{}] {} \"{}\" ({},{})\n",
            m.id, m.control_type, label, m.x, m.y
        ));
    }
    out
}

/// Compact 3x5 bitmap glyphs for digits `0`..`9` (rendered at 2x scale = 6x10 px).
const DIGIT_GLYPHS: [[u8; 5]; 10] = [
    [0b111, 0b101, 0b101, 0b101, 0b111], // 0
    [0b010, 0b110, 0b010, 0b010, 0b111], // 1
    [0b111, 0b001, 0b111, 0b100, 0b111], // 2
    [0b111, 0b001, 0b111, 0b001, 0b111], // 3
    [0b101, 0b101, 0b111, 0b001, 0b001], // 4
    [0b111, 0b100, 0b111, 0b001, 0b111], // 5
    [0b111, 0b100, 0b111, 0b101, 0b111], // 6
    [0b111, 0b001, 0b001, 0b010, 0b010], // 7
    [0b111, 0b101, 0b111, 0b101, 0b111], // 8
    [0b111, 0b101, 0b111, 0b001, 0b111], // 9
];

fn put_pixel_safe(img: &mut RgbImage, x: i32, y: i32, color: Rgb<u8>) {
    if x >= 0 && y >= 0 && (x as u32) < img.width() && (y as u32) < img.height() {
        img.put_pixel(x as u32, y as u32, color);
    }
}

fn fill_rect(img: &mut RgbImage, x: i32, y: i32, w: i32, h: i32, color: Rgb<u8>) {
    for dy in 0..h {
        for dx in 0..w {
            put_pixel_safe(img, x + dx, y + dy, color);
        }
    }
}

fn stroke_rect(img: &mut RgbImage, x: i32, y: i32, w: i32, h: i32, color: Rgb<u8>) {
    if w <= 1 || h <= 1 {
        return;
    }
    for dx in 0..w {
        put_pixel_safe(img, x + dx, y, color);
        put_pixel_safe(img, x + dx, y + h - 1, color);
    }
    for dy in 0..h {
        put_pixel_safe(img, x, y + dy, color);
        put_pixel_safe(img, x + w - 1, y + dy, color);
    }
}

fn draw_badge(img: &mut RgbImage, x: i32, y: i32, id: u32, accent: Rgb<u8>) {
    let text = id.to_string();
    let digits: Vec<usize> = text
        .bytes()
        .filter_map(|b| b.checked_sub(b'0').map(usize::from).filter(|&d| d < 10))
        .collect();
    if digits.is_empty() {
        return;
    }
    let scale = 2i32;
    let char_w = 3 * scale;
    let char_h = 5 * scale;
    let gap = 2i32;
    let pad_x = 4i32;
    let pad_y = 3i32;
    let badge_w = pad_x * 2 + (digits.len() as i32) * char_w + ((digits.len() as i32) - 1) * gap;
    let badge_h = pad_y * 2 + char_h;

    let max_x = (img.width() as i32 - badge_w).max(0);
    let max_y = (img.height() as i32 - badge_h).max(0);
    let bx = x.clamp(0, max_x);
    let by = y.clamp(0, max_y);

    let bg = Rgb([14, 16, 22]);
    let fg = Rgb([255, 255, 255]);
    fill_rect(img, bx, by, badge_w, badge_h, bg);
    stroke_rect(img, bx, by, badge_w, badge_h, accent);

    let mut cx = bx + pad_x;
    let cy = by + pad_y;
    for d in digits {
        let glyph = DIGIT_GLYPHS[d];
        for (row_idx, row_bits) in glyph.iter().enumerate() {
            for col in 0..3 {
                if (row_bits >> (2 - col)) & 1 == 1 {
                    fill_rect(
                        img,
                        cx + col * scale,
                        cy + (row_idx as i32) * scale,
                        scale,
                        scale,
                        fg,
                    );
                }
            }
        }
        cx += char_w + gap;
    }
}

fn encode_jpeg(img: &RgbImage, quality: u8) -> Result<Vec<u8>, String> {
    let mut buf = Cursor::new(Vec::new());
    let mut enc = JpegEncoder::new_with_quality(&mut buf, quality);
    enc.encode(
        img.as_raw(),
        img.width(),
        img.height(),
        image::ExtendedColorType::Rgb8,
    )
    .map_err(|e| format!("som_jpeg_encode_failed: {e}"))?;
    Ok(buf.into_inner())
}

/// Renders Set-of-Mark bounding boxes and numeric pills onto a copy of `jpeg_bytes`.
pub fn render_som_overlay(jpeg_bytes: &[u8], marks: &[SomMark]) -> Result<Vec<u8>, String> {
    let dyn_img =
        image::load_from_memory(jpeg_bytes).map_err(|e| format!("som_jpeg_decode_failed: {e}"))?;
    let mut img = dyn_img.to_rgb8();
    let iw = img.width() as f64;
    let ih = img.height() as f64;

    for m in marks {
        let cx = (f64::from(m.x) / 1000.0 * iw).round() as i32;
        let cy = (f64::from(m.y) / 1000.0 * ih).round() as i32;
        let bw = ((f64::from(m.w) / 1000.0 * iw).round() as i32).max(12);
        let bh = ((f64::from(m.h) / 1000.0 * ih).round() as i32).max(12);
        let left = (cx - bw / 2).clamp(0, (img.width() as i32 - 1).max(0));
        let top = (cy - bh / 2).clamp(0, (img.height() as i32 - 1).max(0));

        // Color-code interactive inputs (amber) vs buttons/tabs/links (cyan).
        let accent = match m.control_type.as_str() {
            "Edit" | "ComboBox" | "Document" => Rgb([250, 185, 35]),
            _ => Rgb([45, 212, 191]),
        };
        stroke_rect(&mut img, left, top, bw, bh, accent);
        draw_badge(&mut img, left, (top - 16).max(0), m.id, accent);
    }

    encode_jpeg(&img, 82)
}

/// Crops a region of interest around `(cx_grid, cy_grid)` with side length `span_grid`
/// (in `[0..1000]` units, clamped `[100..500]`) and upscales 2x for crisp small-control inspection.
pub fn crop_roi_2x(
    jpeg_bytes: &[u8],
    cx_grid: i32,
    cy_grid: i32,
    span_grid: i32,
) -> Result<(Vec<u8>, u32, u32), String> {
    let dyn_img =
        image::load_from_memory(jpeg_bytes).map_err(|e| format!("roi_jpeg_decode_failed: {e}"))?;
    let img = dyn_img.to_rgb8();
    let iw = img.width();
    let ih = img.height();
    if iw < 4 || ih < 4 {
        return Err("roi_image_too_small".into());
    }

    let span = span_grid.clamp(100, 500) as f64 / 1000.0;
    let crop_w = ((iw as f64) * span).round().clamp(32.0, iw as f64) as u32;
    let crop_h = ((ih as f64) * span).round().clamp(32.0, ih as f64) as u32;

    let cx = ((cx_grid.clamp(0, 1000) as f64 / 1000.0) * (iw as f64)).round() as i64;
    let cy = ((cy_grid.clamp(0, 1000) as f64 / 1000.0) * (ih as f64)).round() as i64;
    let left = (cx - i64::from(crop_w / 2)).clamp(0, i64::from(iw - crop_w)) as u32;
    let top = (cy - i64::from(crop_h / 2)).clamp(0, i64::from(ih - crop_h)) as u32;

    let sub = crop_imm(&img, left, top, crop_w, crop_h).to_image();
    let out_w = (crop_w * 2).min(1600);
    let out_h = (crop_h * 2).min(1200);
    let zoomed = resize(&sub, out_w, out_h, FilterType::Triangle);
    let out_jpeg = encode_jpeg(&zoomed, 86)?;
    Ok((out_jpeg, out_w, out_h))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_jpeg(w: u32, h: u32) -> Vec<u8> {
        let img = RgbImage::from_pixel(w, h, Rgb([40, 44, 52]));
        encode_jpeg(&img, 90).unwrap()
    }

    fn ctrl(name: &str, ct: &str, x: i32, y: i32) -> UiaControlNode {
        UiaControlNode {
            name: name.into(),
            control_type: ct.into(),
            automation_id: String::new(),
            help_text: String::new(),
            labeled_by: String::new(),
            value: None,
            is_enabled: true,
            is_editable: ct == "Edit",
            is_password: false,
            x,
            y,
            w: 80,
            h: 36,
            phys_x: x,
            phys_y: y,
            phys_left: x - 40,
            phys_top: y - 18,
            phys_right: x + 40,
            phys_bottom: y + 18,
            has_keyboard_focus: false,
            activated_via_uia: false,
            control_state: None,
            dialog_context: None,
            in_modal_or_menu: false,
        }
    }

    #[test]
    fn build_marks_dedupes_sorts_reading_order_and_caps() {
        let mut nodes = vec![
            ctrl("Bottom", "Button", 100, 900),
            ctrl("TopRight", "Button", 800, 105),
            ctrl("TopLeft", "Edit", 100, 102),
            // Duplicate within 6 grid units of TopLeft
            ctrl("TopLeft", "Edit", 103, 104),
        ];
        for i in 0..60 {
            nodes.push(ctrl(&format!("Item{i}"), "Button", (i * 17) % 980, 200 + i * 10));
        }
        let marks = build_marks(&nodes, 64);
        assert_eq!(marks.len(), MAX_SOM_MARKS);
        assert_eq!(marks[0].id, 1);
        assert_eq!(marks[0].name, "TopLeft");
        assert_eq!(marks[1].id, 2);
        assert_eq!(marks[1].name, "TopRight");
    }

    #[test]
    fn som_cache_rejects_stale_epoch_and_unknown_mark() {
        let mut cache = SomCache::default();
        let mon = MonitorRect { x: 0, y: 0, w: 1920, h: 1080, scale: 1.0 };
        cache.store(SomSnapshot {
            epoch: 7,
            monitor: mon,
            window_title: "Browser".into(),
            marks: vec![SomMark {
                id: 3,
                name: "Submit".into(),
                control_type: "Button".into(),
                automation_id: "submit".into(),
                x: 500,
                y: 600,
                w: 80,
                h: 30,
            }],
            captured_at: Instant::now(),
        });

        assert_eq!(cache.resolve(3, 7).unwrap().0.name, "Submit");
        assert_eq!(cache.resolve(3, 8).unwrap_err(), "som_stale_epoch");
        assert_eq!(cache.resolve(99, 7).unwrap_err(), "som_mark_not_found");
    }

    #[test]
    fn render_som_overlay_draws_badges_and_preserves_dimensions() {
        let raw = sample_jpeg(640, 360);
        let marks = vec![SomMark {
            id: 12,
            name: "Address".into(),
            control_type: "Edit".into(),
            automation_id: "addr".into(),
            x: 500,
            y: 500,
            w: 200,
            h: 60,
        }];
        let annotated = render_som_overlay(&raw, &marks).unwrap();
        let decoded = image::load_from_memory(&annotated).unwrap().to_rgb8();
        assert_eq!((decoded.width(), decoded.height()), (640, 360));
        assert_ne!(annotated, raw, "overlay must modify pixels");
    }

    #[test]
    fn crop_roi_2x_zooms_region_and_clamps_near_edges() {
        let raw = sample_jpeg(640, 360);
        let (zoomed, w, h) = crop_roi_2x(&raw, 10, 10, 200).unwrap();
        assert_eq!(w, 256); // 640 * 0.20 * 2
        assert_eq!(h, 144); // 360 * 0.20 * 2
        let decoded = image::load_from_memory(&zoomed).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (w, h));
    }
}
