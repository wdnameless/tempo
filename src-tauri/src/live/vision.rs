//! Screen capture and coordinate normalization for Gemini Live vision.

use std::sync::Mutex;
use std::time::{Duration, Instant};
use serde::{Deserialize, Serialize};

use crate::live::{LiveError, LiveErrorCode};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum VisionMode {
    #[default]
    Off,
    Once,
    Continuous,
}

impl VisionMode {
    /// Parses the wire spelling. Returns `Err` for anything unrecognised instead
    /// of falling back to `Off`: a typo must not look like "vision was turned off
    /// successfully". Both callers (the `live_set_vision` command and the
    /// `os_look_at_screen` tool) go through this one function so they cannot
    /// disagree about what a valid mode is.
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.to_lowercase().as_str() {
            "off" => Ok(VisionMode::Off),
            "once" => Ok(VisionMode::Once),
            "continuous" => Ok(VisionMode::Continuous),
            other => Err(format!("unknown_vision_mode: {other}")),
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub scale: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: u32,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub is_primary: bool,
}

/// Enumerates all attached displays so the user (or agent) can pick a specific
/// monitor for screen sharing instead of only following the cursor.
pub fn list_monitors() -> Result<Vec<MonitorInfo>, String> {
    let monitors = xcap::Monitor::all().map_err(|e| format!("Failed to list monitors: {e}"))?;
    let mut out = Vec::with_capacity(monitors.len());
    for (idx, m) in monitors.into_iter().enumerate() {
        let id = m.id().unwrap_or(idx as u32);
        let name = m
            .name()
            .ok()
            .map(|n| n.trim().to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| format!("Monitor {}", idx + 1));
        let width = m.width().unwrap_or(0);
        let height = m.height().unwrap_or(0);
        let x = m.x().unwrap_or(0);
        let y = m.y().unwrap_or(0);
        let is_primary = m.is_primary().unwrap_or(idx == 0);
        out.push(MonitorInfo {
            id,
            name,
            width,
            height,
            x,
            y,
            is_primary,
        });
    }
    Ok(out)
}

#[derive(Debug, Clone)]
pub struct Frame {
    pub jpeg: Vec<u8>,
    pub monitor: MonitorRect,
    pub width: u32,
    pub height: u32,
}

static LAST_FRAME: Mutex<Option<(Instant, Frame)>> = Mutex::new(None);

/// Projects a logical-desktop point into absolute SendInput coordinates
/// (0..65535). Shared tail of both click mappers; each caller converts its
/// own wire format to the logical point first.
fn project_to_desktop(
    px: f64,
    py: f64,
    virtual_desktop: (i32, i32, u32, u32),
) -> (i32, i32) {
    let (vx, vy, vw, vh) = virtual_desktop;
    if vw == 0 || vh == 0 {
        return (0, 0);
    }
    let rel_x = px - vx as f64;
    let rel_y = py - vy as f64;
    let norm_x = (rel_x * 65535.0 / vw as f64).round() as i32;
    let norm_y = (rel_y * 65535.0 / vh as f64).round() as i32;
    (norm_x.clamp(0, 65535), norm_y.clamp(0, 65535))
}

/// Maps a `[0, 1000]` grid point (Tier 2 GUI fallback wire format) to
/// absolute SendInput coordinates (0..65535) across the virtual desktop.
///
/// The grid is monitor-relative: (0,0) is the monitor's top-left, (1000,1000)
/// its bottom-right. Integers keep the model honest — fractional 0..1 coords
/// drifted by a pixel per rounding, which at 200% DPI is a missed button.
///
/// Coordinate spaces: the process is Per-Monitor-V2 aware (tao calls
/// `SetProcessDpiAwarenessContext(PER_MONITOR_AWARE_V2)` at event-loop
/// init), so BOTH inputs are physical pixels — `rect` from xcap
/// (`DEVMODE.dmPels*`/`dmPosition`, always physical) and `virtual_desktop`
/// from `GetSystemMetrics` (unvirtualized for PMV2 processes). No scale
/// conversion anywhere: dividing either side by `rect.scale` mixes spaces
/// and shifts every click on scaled displays. The grid path is the integer
/// twin of `normalize_click` — same math, coarser wire format.
pub fn grid_to_physical(
    x01k: i32,
    y01k: i32,
    rect: &MonitorRect,
    virtual_desktop: (i32, i32, u32, u32),
) -> (i32, i32) {
    let fx = (x01k.clamp(0, 1000) as f64) / 1000.0;
    let fy = (y01k.clamp(0, 1000) as f64) / 1000.0;
    normalize_click(rect, virtual_desktop, fx, fy)
}

/// Normalizes fractional coordinates (0.0..1.0) on a monitor into absolute
/// coordinates (0..65535) across the entire virtual desktop bounding box.
pub fn normalize_click(
    rect: &MonitorRect,
    virtual_desktop: (i32, i32, u32, u32),
    fx: f64,
    fy: f64,
) -> (i32, i32) {
    let clamped_fx = fx.clamp(0.0, 1.0);
    let clamped_fy = fy.clamp(0.0, 1.0);
    let px = rect.x as f64 + clamped_fx * rect.w as f64;
    let py = rect.y as f64 + clamped_fy * rect.h as f64;
    project_to_desktop(px, py, virtual_desktop)
}

/// Captures a screen frame from the monitor containing the cursor (or specific monitor_id),
/// resizes to <=1280 px wide while preserving aspect ratio, and encodes as JPEG q=70.
pub fn capture_frame(monitor_id: Option<u32>) -> Result<Frame, LiveError> {
    let mut pt = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
    unsafe {
        windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt);
    }

    let monitors = xcap::Monitor::all().map_err(|e| LiveError {
        code: LiveErrorCode::Unknown,
        message: format!("Failed to list monitors: {e}"),
    })?;

    if monitors.is_empty() {
        return Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "No monitors found".into(),
        });
    }

    let monitor = if let Some(target_id) = monitor_id {
        monitors
            .into_iter()
            .find(|m| m.id().map(|id| id == target_id).unwrap_or(false))
            .or_else(|| xcap::Monitor::from_point(pt.x, pt.y).ok())
    } else {
        xcap::Monitor::from_point(pt.x, pt.y).ok().or_else(|| monitors.into_iter().next())
    }
    .ok_or_else(|| LiveError {
        code: LiveErrorCode::Unknown,
        message: "No monitor found under cursor".into(),
    })?;

    let mon_x = monitor.x().map_err(|e| LiveError {
        code: LiveErrorCode::Unknown,
        message: format!("Failed to get monitor x: {e}"),
    })?;
    let mon_y = monitor.y().map_err(|e| LiveError {
        code: LiveErrorCode::Unknown,
        message: format!("Failed to get monitor y: {e}"),
    })?;
    let mon_w = monitor.width().map_err(|e| LiveError {
        code: LiveErrorCode::Unknown,
        message: format!("Failed to get monitor width: {e}"),
    })?;
    let mon_h = monitor.height().map_err(|e| LiveError {
        code: LiveErrorCode::Unknown,
        message: format!("Failed to get monitor height: {e}"),
    })?;
    let scale = monitor.scale_factor().unwrap_or(1.0);

    let monitor_rect = MonitorRect {
        x: mon_x,
        y: mon_y,
        w: mon_w,
        h: mon_h,
        scale,
    };

    let raw_img = monitor.capture_image().map_err(|e| LiveError {
        code: LiveErrorCode::Unknown,
        message: format!("Failed to capture monitor: {e}"),
    })?;

    let (orig_w, orig_h) = (raw_img.width(), raw_img.height());
    if orig_w == 0 || orig_h == 0 {
        return Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "Captured frame has zero dimensions".into(),
        });
    }

    let (target_w, target_h) = if orig_w > 1280 {
        let factor = 1280.0 / orig_w as f32;
        (1280, (orig_h as f32 * factor).round() as u32)
    } else {
        (orig_w, orig_h)
    };

    let resized_rgba = if target_w != orig_w || target_h != orig_h {
        image::imageops::resize(
            &raw_img,
            target_w,
            target_h,
            image::imageops::FilterType::Triangle,
        )
    } else {
        raw_img
    };

    let rgb_img = image::DynamicImage::ImageRgba8(resized_rgba).into_rgb8();
    let mut jpeg = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 70);
    encoder
        .encode(
            rgb_img.as_raw(),
            target_w,
            target_h,
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| LiveError {
            code: LiveErrorCode::Unknown,
            message: format!("Failed to encode JPEG: {e}"),
        })?;

    Ok(Frame {
        jpeg,
        monitor: monitor_rect,
        width: target_w,
        height: target_h,
    })
}

/// Throttled capture: at most 1 frame per second. If invoked again within 1 second,
/// returns a clone of the previously captured frame.
pub fn capture_frame_throttled(monitor_id: Option<u32>) -> Result<Frame, LiveError> {
    let mut guard = LAST_FRAME.lock().unwrap();
    if let Some((instant, ref frame)) = *guard {
        if instant.elapsed() < Duration::from_millis(1000) {
            return Ok(frame.clone());
        }
    }

    let frame = capture_frame(monitor_id)?;
    *guard = Some((Instant::now(), frame.clone()));
    Ok(frame)
}

/// Drops the throttled-cache frame. Called on vision-target switch so the
/// next capture re-reads the newly selected monitor instead of serving the
/// stale screen for up to a second.
pub fn drop_cached_frame() {
    *LAST_FRAME.lock().unwrap() = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_click_single_monitor() {
        let rect = MonitorRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
            scale: 1.0,
        };
        let virtual_desktop = (0, 0, 1920, 1080);

        // Top-left
        assert_eq!(normalize_click(&rect, virtual_desktop, 0.0, 0.0), (0, 0));
        // Center
        assert_eq!(
            normalize_click(&rect, virtual_desktop, 0.5, 0.5),
            (32768, 32768)
        );
        // Bottom-right
        assert_eq!(
            normalize_click(&rect, virtual_desktop, 1.0, 1.0),
            (65535, 65535)
        );
    }

    #[test]
    fn test_normalize_click_two_monitors_side_by_side() {
        let left = MonitorRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
            scale: 1.0,
        };
        let right = MonitorRect {
            x: 1920,
            y: 0,
            w: 1920,
            h: 1080,
            scale: 1.0,
        };
        let virtual_desktop = (0, 0, 3840, 1080);

        // Left monitor center
        assert_eq!(
            normalize_click(&left, virtual_desktop, 0.5, 0.5),
            (16384, 32768)
        );
        // Right monitor top-left
        assert_eq!(
            normalize_click(&right, virtual_desktop, 0.0, 0.0),
            (32768, 0)
        );
        // Right monitor center
        assert_eq!(
            normalize_click(&right, virtual_desktop, 0.5, 0.5),
            (49151, 32768)
        );
        // Right monitor bottom-right
        assert_eq!(
            normalize_click(&right, virtual_desktop, 1.0, 1.0),
            (65535, 65535)
        );
    }

    #[test]
    fn test_normalize_click_monitor_negative_x() {
        let left_neg = MonitorRect {
            x: -1920,
            y: 0,
            w: 1920,
            h: 1080,
            scale: 1.0,
        };
        let right_primary = MonitorRect {
            x: 0,
            y: 0,
            w: 1920,
            h: 1080,
            scale: 1.0,
        };
        let virtual_desktop = (-1920, 0, 3840, 1080);

        // Negative-x monitor top-left
        assert_eq!(
            normalize_click(&left_neg, virtual_desktop, 0.0, 0.0),
            (0, 0)
        );
        // Negative-x monitor right edge
        assert_eq!(
            normalize_click(&left_neg, virtual_desktop, 1.0, 0.0),
            (32768, 0)
        );
        // Primary monitor top-left
        assert_eq!(
            normalize_click(&right_primary, virtual_desktop, 0.0, 0.0),
            (32768, 0)
        );
        // Primary monitor bottom-right
        assert_eq!(
            normalize_click(&right_primary, virtual_desktop, 1.0, 1.0),
            (65535, 65535)
        );
    }

    #[test]
    fn test_throttled_cache_logic() {
        let dummy_frame = Frame {
            jpeg: vec![1, 2, 3],
            monitor: MonitorRect {
                x: 0,
                y: 0,
                w: 100,
                h: 100,
                scale: 1.0,
            },
            width: 100,
            height: 100,
        };
        {
            let mut guard = LAST_FRAME.lock().unwrap();
            *guard = Some((Instant::now(), dummy_frame.clone()));
        }
        let res = capture_frame_throttled(None);
        assert!(res.is_ok());
        let frame = res.unwrap();
        assert_eq!(frame.jpeg, vec![1, 2, 3]);
    }

    #[test]
    fn test_grid_center_matches_normalize_at_scale_1() {
        // At 100% DPI the grid path must agree with the fractional path.
        let rect = MonitorRect { x: 0, y: 0, w: 1920, h: 1080, scale: 1.0 };
        let vd = (0, 0, 1920, 1080);
        assert_eq!(grid_to_physical(500, 500, &rect, vd), (32768, 32768));
        assert_eq!(grid_to_physical(0, 0, &rect, vd), (0, 0));
        assert_eq!(grid_to_physical(1000, 1000, &rect, vd), (65535, 65535));
    }

    #[test]
    fn test_grid_applies_per_monitor_dpi() {
        // 4K panel at 200% in a PMV2 process: xcap reports physical
        // 3840x2160 AND the virtual desktop is physical too — no division.
        // Dividing by scale would land the center at 16384 (quarter point).
        let rect = MonitorRect { x: 0, y: 0, w: 3840, h: 2160, scale: 2.0 };
        let vd = (0, 0, 3840, 2160);
        assert_eq!(grid_to_physical(1000, 1000, &rect, vd), (65535, 65535));
        assert_eq!(grid_to_physical(500, 500, &rect, vd), (32768, 32768));
        assert_eq!(grid_to_physical(0, 0, &rect, vd), (0, 0));
    }

    #[test]
    fn test_grid_clamps_and_survives_zero_scale() {
        let rect = MonitorRect { x: 0, y: 0, w: 1920, h: 1080, scale: 0.0 };
        let vd = (0, 0, 1920, 1080);
        // Out-of-range grid clamps to the monitor edges, never wraps.
        assert_eq!(grid_to_physical(-50, 2000, &rect, vd), (0, 65535));
        // Scale is ignored (physical space throughout): zero scale cannot
        // divide by zero, it simply rides along in the struct.
        assert_eq!(grid_to_physical(500, 500, &rect, vd), (32768, 32768));
        let empty_vd = (0, 0, 0, 0);
        assert_eq!(grid_to_physical(500, 500, &rect, empty_vd), (0, 0));
    }

    #[test]
    fn test_grid_secondary_monitor_offset() {
        // Right-hand monitor at logical x=1920. Its grid (0,0) is the
        // seam: absolute 32768 on a 3840-wide virtual desktop.
        let rect = MonitorRect { x: 1920, y: 0, w: 1920, h: 1080, scale: 1.0 };
        let vd = (0, 0, 3840, 1080);
        assert_eq!(grid_to_physical(0, 0, &rect, vd), (32768, 0));
        assert_eq!(grid_to_physical(500, 500, &rect, vd), (49151, 32768));
    }

    #[test]
    fn test_grid_scaled_secondary_monitor_physical_origin() {
        // Primary 1920@100% + secondary 4K@200% to the right, all physical:
        // secondary origin x=1920 is NOT divided (dividing gives 960 and
        // shifts every click left); vd union is 5760x2160 physical.
        let rect = MonitorRect { x: 1920, y: 0, w: 3840, h: 2160, scale: 2.0 };
        let vd = (0, 0, 5760, 2160);
        assert_eq!(grid_to_physical(0, 0, &rect, vd), (21845, 0));
        assert_eq!(grid_to_physical(500, 500, &rect, vd), (43690, 32768));
    }
}
#[cfg(test)]
mod vision_mode_tests {
    use super::VisionMode;

    #[test]
    fn parses_every_valid_spelling() {
        assert_eq!(VisionMode::parse("off").unwrap(), VisionMode::Off);
        assert_eq!(VisionMode::parse("once").unwrap(), VisionMode::Once);
        assert_eq!(VisionMode::parse("continuous").unwrap(), VisionMode::Continuous);
        assert_eq!(VisionMode::parse("ONCE").unwrap(), VisionMode::Once);
    }

    #[test]
    fn refuses_unknown_instead_of_silently_switching_off() {
        // The bug this pins: `bogus` used to coerce to Off and return success,
        // which reported "vision off" for a request the user never made.
        assert!(VisionMode::parse("bogus").is_err());
        assert!(VisionMode::parse("").is_err());
        assert!(VisionMode::parse("on").is_err());
    }
}
