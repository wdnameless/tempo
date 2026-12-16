use std::collections::HashMap;
use std::sync::Mutex;
use serde::{Deserialize, Serialize};

/// Source type for capture operations.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceKind {
    Region,
    Monitor,
    Window,
    Fullscreen,
}

/// A capturable display, window, or virtual screen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CaptureSource {
    pub kind: SourceKind,
    pub id: u32,
    pub name: String,
}

/// Pixel rectangle within a capture source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

/// Typed error returned on capture failures.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum CaptureError {
    PermissionDenied(String),
    WaylandUnsupported(String),
    SourceNotFound(u32),
    EmptyCapture,
    InvalidRegion(String),
    Internal(String),
}

impl std::fmt::Display for CaptureError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::PermissionDenied(msg) => write!(f, "permission_denied: {msg}"),
            Self::WaylandUnsupported(msg) => write!(f, "wayland_unsupported: {msg}"),
            Self::SourceNotFound(id) => write!(f, "source_not_found: id {id}"),
            Self::EmptyCapture => write!(f, "empty_capture: captured image is empty"),
            Self::InvalidRegion(msg) => write!(f, "invalid_region: {msg}"),
            Self::Internal(msg) => write!(f, "capture_error: {msg}"),
        }
    }
}

impl std::error::Error for CaptureError {}

/// Cached sources to ensure stable source_id lookup across Tauri invocations.
static SOURCES_CACHE: Mutex<Option<HashMap<u32, CaptureSource>>> = Mutex::new(None);

/// Checks whether running on Linux Wayland.
pub fn is_wayland() -> bool {
    #[cfg(target_os = "linux")]
    {
        std::env::var_os("WAYLAND_DISPLAY").is_some()
            || std::env::var("XDG_SESSION_TYPE")
                .map(|v| v.eq_ignore_ascii_case("wayland"))
                .unwrap_or(false)
    }
    #[cfg(not(target_os = "linux"))]
    {
        false
    }
}

/// Maps an xcap error to a typed CaptureError with user-facing guidance.
pub fn map_xcap_error(err: xcap::XCapError) -> CaptureError {
    let msg = err.to_string();
    let lower = msg.to_lowercase();
    if lower.contains("permission")
        || lower.contains("denied")
        || lower.contains("tcc")
        || lower.contains("not permitted")
    {
        CaptureError::PermissionDenied(
            "Screen recording permission missing. Please enable Screen Recording for Tempo in System Settings > Privacy & Security > Screen Recording.".to_string(),
        )
    } else if lower.contains("wayland") {
        CaptureError::WaylandUnsupported(
            "Window capture is unavailable on Linux Wayland. Please select a monitor, fullscreen, or region.".to_string(),
        )
    } else {
        CaptureError::Internal(msg)
    }
}

/// Checks captured image for zero dimensions or transparent blank frames (macOS TCC symptom).
pub fn check_captured_image(img: &image::RgbaImage) -> Result<(), CaptureError> {
    if img.width() == 0 || img.height() == 0 {
        return Err(CaptureError::EmptyCapture);
    }

    #[cfg(target_os = "macos")]
    {
        // On macOS without Screen Recording permission, captures return transparent blank frames.
        let pixel_count = img.pixels().len();
        let sample_limit = 100.min(pixel_count);
        let sample_transparent = img.pixels().take(sample_limit).all(|p| p[3] == 0);
        if sample_transparent && img.pixels().all(|p| p[3] == 0) {
            return Err(CaptureError::PermissionDenied(
                "Screen recording permission missing (empty capture received). Please enable Screen Recording for Tempo in System Settings > Privacy & Security > Screen Recording.".to_string(),
            ));
        }
    }

    Ok(())
}

/// Crop an image to a requested rectangle with bounds checking.
pub fn crop_image_rect(img: &image::RgbaImage, region: &Rect) -> Result<image::RgbaImage, CaptureError> {
    if region.w == 0 || region.h == 0 {
        return Err(CaptureError::InvalidRegion(
            "Region dimensions must be positive".to_string(),
        ));
    }
    if region.x >= img.width() || region.y >= img.height() {
        return Err(CaptureError::InvalidRegion(format!(
            "Region origin ({}, {}) outside image bounds ({}x{})",
            region.x, region.y, img.width(), img.height()
        )));
    }

    let crop_w = region.w.min(img.width() - region.x);
    let crop_h = region.h.min(img.height() - region.y);

    let cropped = image::imageops::crop_imm(img, region.x, region.y, crop_w, crop_h).to_image();
    Ok(cropped)
}

/// Encode RgbaImage to PNG bytes using fast lossless compression so large
/// desktop captures return in tens of milliseconds instead of stalling UI.
pub fn image_to_png_bytes(img: &image::RgbaImage) -> Result<Vec<u8>, CaptureError> {
    use image::codecs::png::{CompressionType, FilterType, PngEncoder};
    use image::ImageEncoder;
    let mut bytes = Vec::with_capacity((img.width() as usize * img.height() as usize) / 4);
    let encoder = PngEncoder::new_with_quality(&mut bytes, CompressionType::Fast, FilterType::Sub);
    encoder
        .write_image(
            img.as_raw(),
            img.width(),
            img.height(),
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|e| CaptureError::Internal(format!("Failed to encode PNG: {e}")))?;
    Ok(bytes)
}

/// Stitches multiple monitors into a virtual screen bounding box.
fn stitch_monitors(monitors: &[xcap::Monitor]) -> Result<image::RgbaImage, CaptureError> {
    struct MonBounds<'a> {
        monitor: &'a xcap::Monitor,
        x: i32,
        y: i32,
        w: u32,
        h: u32,
    }

    let mut bounds_list = Vec::with_capacity(monitors.len());
    for m in monitors {
        let x = m.x().map_err(map_xcap_error)?;
        let y = m.y().map_err(map_xcap_error)?;
        let w = m.width().map_err(map_xcap_error)?;
        let h = m.height().map_err(map_xcap_error)?;
        bounds_list.push(MonBounds { monitor: m, x, y, w, h });
    }

    let min_x = bounds_list.iter().map(|b| b.x).min().unwrap_or(0);
    let min_y = bounds_list.iter().map(|b| b.y).min().unwrap_or(0);
    let max_x = bounds_list.iter().map(|b| b.x + b.w as i32).max().unwrap_or(0);
    let max_y = bounds_list.iter().map(|b| b.y + b.h as i32).max().unwrap_or(0);

    let total_w = (max_x - min_x).max(1) as u32;
    let total_h = (max_y - min_y).max(1) as u32;

    let mut canvas = image::RgbaImage::new(total_w, total_h);

    for b in bounds_list {
        let img = b.monitor.capture_image().map_err(map_xcap_error)?;
        let offset_x = (b.x - min_x) as i64;
        let offset_y = (b.y - min_y) as i64;
        image::imageops::overlay(&mut canvas, &img, offset_x, offset_y);
    }

    Ok(canvas)
}

/// Captures all monitors stitched, or falls back to primary monitor.
fn capture_fullscreen() -> Result<image::RgbaImage, CaptureError> {
    let monitors = xcap::Monitor::all().map_err(map_xcap_error)?;
    if monitors.is_empty() {
        return Err(CaptureError::EmptyCapture);
    }
    if monitors.len() == 1 {
        let img = monitors[0].capture_image().map_err(map_xcap_error)?;
        check_captured_image(&img)?;
        return Ok(img);
    }

    match stitch_monitors(&monitors) {
        Ok(stitched) => {
            check_captured_image(&stitched)?;
            Ok(stitched)
        }
        Err(e) => {
            eprintln!("Multi-monitor stitch failed ({e}), falling back to primary monitor");
            let primary = monitors
                .iter()
                .find(|m| m.is_primary().unwrap_or(false))
                .unwrap_or(&monitors[0]);
            let img = primary.capture_image().map_err(map_xcap_error)?;
            check_captured_image(&img)?;
            Ok(img)
        }
    }
}

/// Lists all available capture sources: Fullscreen, Monitors, and Windows (omitted on Wayland).
pub fn list_sources() -> Result<Vec<CaptureSource>, CaptureError> {
    let mut sources = Vec::new();

    // 1. Fullscreen source (ID 0)
    sources.push(CaptureSource {
        kind: SourceKind::Fullscreen,
        id: 0,
        name: "Fullscreen".to_string(),
    });

    // 2. Monitors
    let monitors = xcap::Monitor::all().map_err(map_xcap_error)?;
    for (i, m) in monitors.into_iter().enumerate() {
        let id = m.id().unwrap_or((i + 1) as u32);
        let name = m
            .friendly_name()
            .or_else(|_| m.name())
            .unwrap_or_else(|_| format!("Monitor {}", i + 1));
        let is_primary = m.is_primary().unwrap_or(false);
        let label = if is_primary {
            format!("{name} (Primary)")
        } else {
            name
        };
        sources.push(CaptureSource {
            kind: SourceKind::Monitor,
            id,
            name: label,
        });
    }

    // 3. Windows (omitted on Wayland per degraded mode requirement)
    if !is_wayland() {
        if let Ok(windows) = xcap::Window::all() {
            for w in windows {
                if w.is_minimized().unwrap_or(false) {
                    continue;
                }
                let title = w.title().unwrap_or_default();
                if title.trim().is_empty() {
                    continue;
                }
                let id = match w.id() {
                    Ok(id) => id,
                    Err(_) => continue,
                };
                let app = w.app_name().unwrap_or_default();
                let name = if app.is_empty() || app == title {
                    title
                } else {
                    format!("{app} — {title}")
                };
                sources.push(CaptureSource {
                    kind: SourceKind::Window,
                    id,
                    name,
                });
            }
        }
    }

    // Update cache
    let mut map = HashMap::new();
    for s in &sources {
        map.insert(s.id, s.clone());
    }
    if let Ok(mut cache) = SOURCES_CACHE.lock() {
        *cache = Some(map);
    }

    Ok(sources)
}

/// Captures from a specific source, optionally cropping to a sub-region.
pub fn capture_source(src: &CaptureSource, region: Option<Rect>) -> Result<Vec<u8>, CaptureError> {
    let raw_image = match src.kind {
        SourceKind::Fullscreen | SourceKind::Region => capture_fullscreen()?,
        SourceKind::Monitor => {
            let monitors = xcap::Monitor::all().map_err(map_xcap_error)?;
            let monitor = monitors
                .into_iter()
                .find(|m| m.id().map(|id| id == src.id).unwrap_or(false))
                .ok_or(CaptureError::SourceNotFound(src.id))?;
            let img = monitor.capture_image().map_err(map_xcap_error)?;
            check_captured_image(&img)?;
            img
        }
        SourceKind::Window => {
            if is_wayland() {
                return Err(CaptureError::WaylandUnsupported(
                    "Window capture is unavailable on Linux Wayland. Please select a monitor, fullscreen, or region.".to_string(),
                ));
            }
            let windows = xcap::Window::all().map_err(map_xcap_error)?;
            let window = windows
                .into_iter()
                .find(|w| w.id().map(|id| id == src.id).unwrap_or(false))
                .ok_or(CaptureError::SourceNotFound(src.id))?;
            let img = window.capture_image().map_err(map_xcap_error)?;
            check_captured_image(&img)?;
            img
        }
    };

    let final_img = match region {
        Some(r) => crop_image_rect(&raw_image, &r)?,
        None => raw_image,
    };

    image_to_png_bytes(&final_img)
}

/// Captures by source ID with cache lookup and auto-refresh fallback.
pub fn capture_by_id(source_id: u32, region: Option<Rect>) -> Result<Vec<u8>, CaptureError> {
    if source_id == 0 {
        return capture_source(
            &CaptureSource {
                kind: SourceKind::Fullscreen,
                id: 0,
                name: "Fullscreen".to_string(),
            },
            region,
        );
    }

    let cached = {
        let guard = SOURCES_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        guard.as_ref().and_then(|m| m.get(&source_id).cloned())
    };

    let source = match cached {
        Some(s) => s,
        None => {
            let refreshed = list_sources()?;
            refreshed
                .into_iter()
                .find(|s| s.id == source_id)
                .ok_or(CaptureError::SourceNotFound(source_id))?
        }
    };

    capture_source(&source, region)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rect_crop_math_and_validation() {
        let mut img = image::RgbaImage::new(100, 100);
        for pixel in img.pixels_mut() {
            *pixel = image::Rgba([10, 20, 30, 255]);
        }

        // Valid inside bounds
        let valid_rect = Rect { x: 10, y: 10, w: 20, h: 20 };
        let cropped = crop_image_rect(&img, &valid_rect).expect("should crop");
        assert_eq!(cropped.width(), 20);
        assert_eq!(cropped.height(), 20);

        // Clamping at edge
        let edge_rect = Rect { x: 90, y: 90, w: 50, h: 50 };
        let clamped = crop_image_rect(&img, &edge_rect).expect("should clamp");
        assert_eq!(clamped.width(), 10);
        assert_eq!(clamped.height(), 10);

        // Zero width/height rejected
        let zero_rect = Rect { x: 0, y: 0, w: 0, h: 10 };
        assert!(matches!(
            crop_image_rect(&img, &zero_rect),
            Err(CaptureError::InvalidRegion(_))
        ));

        // Out of bounds origin rejected
        let oob_rect = Rect { x: 150, y: 0, w: 10, h: 10 };
        assert!(matches!(
            crop_image_rect(&img, &oob_rect),
            Err(CaptureError::InvalidRegion(_))
        ));
    }

    #[test]
    fn test_capture_error_display_and_serde() {
        let err = CaptureError::PermissionDenied("check macOS settings".to_string());
        assert!(err.to_string().contains("permission_denied"));

        let wayland_err = CaptureError::WaylandUnsupported("window mode unavailable".to_string());
        assert!(wayland_err.to_string().contains("wayland_unsupported"));

        let src = CaptureSource {
            kind: SourceKind::Monitor,
            id: 42,
            name: "Primary Display".to_string(),
        };
        let json = serde_json::to_string(&src).expect("serialize");
        assert!(json.contains("\"kind\":\"monitor\""));

        let parsed: CaptureSource = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(parsed, src);
    }
}
