//! Screen capture and coordinate normalization for Gemini Live vision.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, LazyLock, Mutex};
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

/// Diagnostic summary of available screen capture backends on the current OS.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureBackendInfo {
    pub active: &'static str,
    pub wgc_available: bool,
}

pub fn capture_backend_info() -> CaptureBackendInfo {
    CaptureBackendInfo {
        active: if cfg!(windows) { "wgc+xcap" } else { "xcap" },
        wgc_available: cfg!(windows),
    }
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

/// Compact 16x9 grayscale thumbnail used for fast perceptual frame deduplication.
/// Avoids wasting Gemini Live video tokens when the desktop is static, while
/// tolerating tiny 1-pixel taskbar clock ticks or blinking text carets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrameFingerprint {
    pub samples: [u8; 144],
}

/// Summary of per-tile visual differences between two 16x9 frame fingerprints.
#[derive(Debug, Clone, PartialEq)]
pub struct TileDiffReport {
    pub changed_tiles: usize,
    pub total_tiles: usize,
    pub change_ratio: f32,
    pub max_delta: u8,
    /// Bounding box `(cx, cy, w, h)` in `[0..1000]` monitor grid covering all changed tiles.
    pub roi_grid: Option<(i32, i32, i32, i32)>,
}

impl FrameFingerprint {
    pub fn from_rgb(rgb: &[u8], width: u32, height: u32) -> Self {
        const GW: usize = 16;
        const GH: usize = 9;
        let mut samples = [0u8; GW * GH];
        if width == 0 || height == 0 || rgb.len() < (width as usize) * (height as usize) * 3 {
            return Self { samples };
        }
        let w = width as usize;
        let h = height as usize;
        for gy in 0..GH {
            let py = ((gy * 2 + 1) * h) / (GH * 2);
            for gx in 0..GW {
                let px = ((gx * 2 + 1) * w) / (GW * 2);
                let idx = (py.min(h - 1) * w + px.min(w - 1)) * 3;
                let r = rgb[idx] as u32;
                let g = rgb[idx + 1] as u32;
                let b = rgb[idx + 2] as u32;
                // Integer BT.601 luma
                samples[gy * GW + gx] = ((r * 77 + g * 150 + b * 29) >> 8) as u8;
            }
        }
        Self { samples }
    }

    pub fn from_rgba(img: &image::RgbaImage) -> Self {
        const GW: usize = 16;
        const GH: usize = 9;
        let mut samples = [0u8; GW * GH];
        let (width, height) = img.dimensions();
        let raw = img.as_raw();
        if width == 0 || height == 0 || raw.len() < (width as usize) * (height as usize) * 4 {
            return Self { samples };
        }
        let w = width as usize;
        let h = height as usize;
        for gy in 0..GH {
            let py = ((gy * 2 + 1) * h) / (GH * 2);
            for gx in 0..GW {
                let px = ((gx * 2 + 1) * w) / (GW * 2);
                let idx = (py.min(h - 1) * w + px.min(w - 1)) * 4;
                let r = raw[idx] as u32;
                let g = raw[idx + 1] as u32;
                let b = raw[idx + 2] as u32;
                samples[gy * GW + gx] = ((r * 77 + g * 150 + b * 29) >> 8) as u8;
            }
        }
        Self { samples }
    }

    /// Mean absolute luma difference (0..255) against another frame fingerprint.
    pub fn mean_abs_diff(&self, other: &Self) -> f32 {
        let sum: u32 = self
            .samples
            .iter()
            .zip(other.samples.iter())
            .map(|(&a, &b)| (a as i32 - b as i32).unsigned_abs())
            .sum();
        sum as f32 / (self.samples.len() as f32)
    }

    /// True when the screen visually changed enough to justify uploading a new frame.
    pub fn is_meaningfully_different(&self, other: &Self) -> bool {
        // Any single tile jumping by >= 18 luma (e.g. a small popup/toast/button hover)
        // OR overall average drift >= 2.5 luma counts as a real visual change.
        let max_tile = self
            .samples
            .iter()
            .zip(other.samples.iter())
            .map(|(&a, &b)| (a as i32 - b as i32).unsigned_abs())
            .max()
            .unwrap_or(0);
        max_tile >= 18 || self.mean_abs_diff(other) >= 2.5
    }

    /// Checks whether the local 3x3 tile neighborhood (~240..360px patch) around
    /// a clicked `[0..1000]` coordinate `(gx, gy)` visibly changed (Opensky patch-diff parity).
    pub fn patch_changed_around_grid(&self, other: &Self, gx: i32, gy: i32) -> (bool, u8) {
        const GW: i32 = 16;
        const GH: i32 = 9;
        let cx = ((gx.clamp(0, 999) * GW) / 1000).clamp(0, GW - 1);
        let cy = ((gy.clamp(0, 999) * GH) / 1000).clamp(0, GH - 1);
        let mut max_delta: u8 = 0;
        for dy in -1..=1 {
            let ny = cy + dy;
            if !(0..GH).contains(&ny) {
                continue;
            }
            for dx in -1..=1 {
                let nx = cx + dx;
                if !(0..GW).contains(&nx) {
                    continue;
                }
                let idx = (ny * GW + nx) as usize;
                let d = (self.samples[idx] as i32 - other.samples[idx] as i32).unsigned_abs() as u8;
                if d > max_delta {
                    max_delta = d;
                }
            }
        }
        (max_delta >= 12, max_delta)
    }

    /// Computes a fast per-tile diff report (< 1 us on CPU) including the changed
    /// bounding region in `[0..1000]` monitor grid coordinates for targeted ROI zoom.
    pub fn diff_report(&self, other: &Self, tile_threshold: u8) -> TileDiffReport {
        const GW: usize = 16;
        const GH: usize = 9;
        let mut changed_tiles = 0usize;
        let mut max_delta = 0u8;
        let mut min_x = GW;
        let mut min_y = GH;
        let mut max_x = 0usize;
        let mut max_y = 0usize;

        for gy in 0..GH {
            for gx in 0..GW {
                let idx = gy * GW + gx;
                let d = self.samples[idx].abs_diff(other.samples[idx]);
                if d > max_delta {
                    max_delta = d;
                }
                if d >= tile_threshold {
                    changed_tiles += 1;
                    min_x = min_x.min(gx);
                    min_y = min_y.min(gy);
                    max_x = max_x.max(gx);
                    max_y = max_y.max(gy);
                }
            }
        }

        let roi_grid = if changed_tiles > 0 {
            let left = (min_x as f64 / GW as f64) * 1000.0;
            let right = ((max_x + 1) as f64 / GW as f64) * 1000.0;
            let top = (min_y as f64 / GH as f64) * 1000.0;
            let bottom = ((max_y + 1) as f64 / GH as f64) * 1000.0;
            let cx = ((left + right) * 0.5).round() as i32;
            let cy = ((top + bottom) * 0.5).round() as i32;
            let w = (right - left).round().clamp(1.0, 1000.0) as i32;
            let h = (bottom - top).round().clamp(1.0, 1000.0) as i32;
            Some((cx, cy, w, h))
        } else {
            None
        };

        let total_tiles = GW * GH;
        TileDiffReport {
            changed_tiles,
            total_tiles,
            change_ratio: changed_tiles as f32 / total_tiles as f32,
            max_delta,
            roi_grid,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Frame {
    pub jpeg: Vec<u8>,
    pub monitor: MonitorRect,
    pub width: u32,
    pub height: u32,
    pub fingerprint: FrameFingerprint,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
struct CacheKey {
    requested: Option<u32>,
    resolved: Option<u32>,
}

impl CacheKey {
    fn direct(target: Option<u32>) -> Self {
        Self {
            requested: target,
            resolved: target,
        }
    }
}

struct CacheEntry {
    captured_at: Instant,
    seq: u64,
    frame: Arc<Frame>,
}

struct InFlight {
    generation: u64,
    outcome: Mutex<Option<Result<Arc<Frame>, LiveError>>>,
    ready: Condvar,
}

impl InFlight {
    fn wait(&self) -> Result<Arc<Frame>, LiveError> {
        let mut slot = self.outcome.lock().unwrap();
        while slot.is_none() {
            slot = self.ready.wait(slot).unwrap();
        }
        slot.as_ref().unwrap().clone()
    }
}

struct CacheState {
    generation: u64,
    next_seq: u64,
    entries: HashMap<CacheKey, CacheEntry>,
    in_flight: HashMap<CacheKey, Arc<InFlight>>,
}

struct FrameCache {
    state: Mutex<CacheState>,
}

impl FrameCache {
    fn new() -> Self {
        Self {
            state: Mutex::new(CacheState {
                generation: 0,
                next_seq: 1,
                entries: HashMap::new(),
                in_flight: HashMap::new(),
            }),
        }
    }

    fn observe_with<F>(
        &self,
        target: CacheKey,
        max_age: Duration,
        capture: F,
    ) -> Result<Arc<Frame>, LiveError>
    where
        F: FnOnce() -> Result<Frame, LiveError>,
    {
        let (flight, generation, seq) = {
            let mut state = self.state.lock().unwrap();
            if max_age > Duration::ZERO {
                if let Some(entry) = state.entries.get(&target) {
                    if entry.captured_at.elapsed() < max_age {
                        return Ok(Arc::clone(&entry.frame));
                    }
                }
            }
            let generation = state.generation;
            let join = state
                .in_flight
                .get(&target)
                .filter(|flight| flight.generation == generation)
                .cloned();
            if let Some(flight) = join {
                drop(state);
                return flight.wait();
            }
            let seq = state.next_seq;
            state.next_seq = state.next_seq.wrapping_add(1);
            let flight = Arc::new(InFlight {
                generation,
                outcome: Mutex::new(None),
                ready: Condvar::new(),
            });
            state.in_flight.insert(target, Arc::clone(&flight));
            (flight, generation, seq)
        };

        let result = capture().map(Arc::new);
        self.finish(target, flight, generation, seq, result)
    }

    fn fresh_with<F>(&self, target: CacheKey, capture: F) -> Result<Arc<Frame>, LiveError>
    where
        F: FnOnce() -> Result<Frame, LiveError>,
    {
        let (generation, seq) = {
            let mut state = self.state.lock().unwrap();
            let seq = state.next_seq;
            state.next_seq = state.next_seq.wrapping_add(1);
            (state.generation, seq)
        };
        let frame = Arc::new(capture()?);
        let mut state = self.state.lock().unwrap();
        if state.generation == generation {
            let publish = state
                .entries
                .get(&target)
                .is_none_or(|entry| entry.seq < seq);
            if publish {
                state.entries.insert(
                    target,
                    CacheEntry {
                        captured_at: Instant::now(),
                        seq,
                        frame: Arc::clone(&frame),
                    },
                );
            }
        }
        Ok(frame)
    }

    fn finish(
        &self,
        target: CacheKey,
        flight: Arc<InFlight>,
        generation: u64,
        seq: u64,
        result: Result<Arc<Frame>, LiveError>,
    ) -> Result<Arc<Frame>, LiveError> {
        {
            let mut state = self.state.lock().unwrap();
            if state.generation == generation {
                if let Ok(frame) = &result {
                    let publish = state
                        .entries
                        .get(&target)
                        .is_none_or(|entry| entry.seq < seq);
                    if publish {
                        state.entries.insert(
                            target,
                            CacheEntry {
                                captured_at: Instant::now(),
                                seq,
                                frame: Arc::clone(frame),
                            },
                        );
                    }
                }
            }
            if state
                .in_flight
                .get(&target)
                .is_some_and(|current| Arc::ptr_eq(current, &flight))
            {
                state.in_flight.remove(&target);
            }
        }
        let mut slot = flight.outcome.lock().unwrap();
        *slot = Some(result.clone());
        drop(slot);
        flight.ready.notify_all();
        result
    }

    fn invalidate(&self) {
        let mut state = self.state.lock().unwrap();
        state.generation = state.generation.wrapping_add(1);
        state.entries.clear();
        state.in_flight.clear();
    }
}

static FRAME_CACHE: LazyLock<FrameCache> = LazyLock::new(FrameCache::new);

/// Projects an exact physical screen pixel `(px, py)` into Windows `SendInput`
/// `MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK` coordinates `[0..65535]`
/// using the exact pixel-center `((rel + 0.5) * 65536 / dim).floor()` formula
/// so Windows maps it back to the exact physical pixel with 0-pixel rounding drift.
pub fn physical_pixel_to_sendinput(
    px: i32,
    py: i32,
    virtual_desktop: (i32, i32, u32, u32),
) -> (i32, i32) {
    let (vx, vy, vw, vh) = virtual_desktop;
    if vw == 0 || vh == 0 {
        return (0, 0);
    }
    let nx = (((px - vx) as f64 + 0.5) * 65536.0 / (vw as f64))
        .floor()
        .clamp(0.0, 65535.0) as i32;
    let ny = (((py - vy) as f64 + 0.5) * 65536.0 / (vh as f64))
        .floor()
        .clamp(0.0, 65535.0) as i32;
    (nx, ny)
}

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

fn monitor_rect_for(monitor: &xcap::Monitor) -> Result<MonitorRect, LiveError> {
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
    Ok(MonitorRect {
        x: mon_x,
        y: mon_y,
        w: mon_w,
        h: mon_h,
        scale,
    })
}

/// Selects the target monitor and reads its geometry without capturing pixels.
fn select_monitor(monitor_id: Option<u32>) -> Result<(xcap::Monitor, MonitorRect), LiveError> {
    select_monitor_for_hwnd(monitor_id, None)
}

/// Selects the target monitor, preferring:
/// 1. Explicit `monitor_id` (user-locked display)
/// 2. The monitor containing `preferred_hwnd` (the actual target app window)
/// 3. The monitor under the OS cursor, falling back to the primary display.
fn select_monitor_for_hwnd(
    monitor_id: Option<u32>,
    preferred_hwnd: Option<isize>,
) -> Result<(xcap::Monitor, MonitorRect), LiveError> {
    let mut pt = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
    let mut got_window_pt = false;

    #[cfg(windows)]
    if monitor_id.is_none() {
        if let Some(raw_hwnd) = preferred_hwnd.filter(|&h| h != 0) {
            let mut wr = windows_sys::Win32::Foundation::RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            let ok = unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::GetWindowRect(
                    raw_hwnd as windows_sys::Win32::Foundation::HWND,
                    &mut wr,
                ) != 0
            };
            if ok && wr.right > wr.left && wr.bottom > wr.top {
                pt.x = (wr.left + wr.right) / 2;
                pt.y = (wr.top + wr.bottom) / 2;
                got_window_pt = true;
            }
        }
    }

    if !got_window_pt {
        unsafe {
            windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt);
        }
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
            .ok_or_else(|| LiveError {
                code: LiveErrorCode::Unknown,
                message: format!("Monitor {target_id} not found"),
            })?
    } else {
        xcap::Monitor::from_point(pt.x, pt.y)
            .ok()
            .or_else(|| monitors.into_iter().next())
            .ok_or_else(|| LiveError {
                code: LiveErrorCode::Unknown,
                message: "No monitor found under cursor".into(),
            })?
    };

    let rect = monitor_rect_for(&monitor)?;
    Ok((monitor, rect))
}

/// Uncompressed full-resolution screen capture kept in memory so OCR, local
/// pixel-patch verification, and optional JPEG encoding share ONE `xcap` grab.
#[derive(Clone)]
pub struct RawCapture {
    pub rgba: image::RgbaImage,
    pub monitor: MonitorRect,
}

/// Dexter-inspired continuous free-threaded `Windows.Graphics.Capture` (WGC)
/// frame slot: keeps the newest full-resolution RGBA frame ready in memory
/// (< 1 ms read latency) with automatic idle shutdown after 25 s and seamless
/// fallback to `xcap` on first call or display changes.
#[cfg(windows)]
mod wgc_slot {
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Condvar, LazyLock, Mutex};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use windows_capture::capture::{CaptureControl, Context, GraphicsCaptureApiHandler};
    use windows_capture::frame::Frame as WgcFrame;
    use windows_capture::graphics_capture_api::InternalCaptureControl;
    use windows_capture::monitor::Monitor as WgcMonitor;
    use windows_capture::settings::{
        ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
        MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
    };

    use super::MonitorRect;

    const IDLE_SHUTDOWN_MS: u64 = 25_000;

    fn now_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }

    struct LatestEntry {
        rgba: Arc<image::RgbaImage>,
        captured_at: Instant,
    }

    struct SlotInner {
        latest: Mutex<Option<LatestEntry>>,
        ready: Condvar,
        last_read_ms: AtomicU64,
        closed: AtomicBool,
    }

    struct SlotHandler {
        slot: Arc<SlotInner>,
        scratch: Vec<u8>,
    }

    impl GraphicsCaptureApiHandler for SlotHandler {
        type Flags = Arc<SlotInner>;
        type Error = String;

        fn new(ctx: Context<Self::Flags>) -> Result<Self, Self::Error> {
            Ok(Self {
                slot: ctx.flags,
                scratch: Vec::new(),
            })
        }

        fn on_frame_arrived(
            &mut self,
            frame: &mut WgcFrame,
            capture_control: InternalCaptureControl,
        ) -> Result<(), Self::Error> {
            let last_read = self.slot.last_read_ms.load(Ordering::Relaxed);
            if now_ms().saturating_sub(last_read) > IDLE_SHUTDOWN_MS {
                self.slot.closed.store(true, Ordering::SeqCst);
                capture_control.stop();
                return Ok(());
            }

            let w = frame.width();
            let h = frame.height();
            if w == 0 || h == 0 {
                return Ok(());
            }
            if let Ok(fb) = frame.buffer() {
                let slice = fb.as_nopadding_buffer(&mut self.scratch);
                let expected = (w as usize) * (h as usize) * 4;
                if slice.len() == expected {
                    if let Some(img) = image::RgbaImage::from_raw(w, h, slice.to_vec()) {
                        let mut guard = self.slot.latest.lock().unwrap();
                        *guard = Some(LatestEntry {
                            rgba: Arc::new(img),
                            captured_at: Instant::now(),
                        });
                        drop(guard);
                        self.slot.ready.notify_all();
                    }
                }
            }
            Ok(())
        }

        fn on_closed(&mut self) -> Result<(), Self::Error> {
            self.slot.closed.store(true, Ordering::SeqCst);
            self.slot.ready.notify_all();
            Ok(())
        }
    }

    struct ActiveStream {
        key: (i32, i32, u32, u32),
        slot: Arc<SlotInner>,
        _control: CaptureControl<SlotHandler, String>,
    }

    static ACTIVE: LazyLock<Mutex<Option<ActiveStream>>> = LazyLock::new(|| Mutex::new(None));

    fn resolve_wgc_monitor(mon: &MonitorRect, device_name: Option<&str>) -> Option<WgcMonitor> {
        let monitors = WgcMonitor::enumerate().ok()?;
        if let Some(name) = device_name {
            if let Some(found) = monitors
                .iter()
                .find(|m| m.device_name().ok().as_deref() == Some(name))
            {
                return Some(*found);
            }
        }
        monitors
            .into_iter()
            .find(|m| m.width().ok() == Some(mon.w) && m.height().ok() == Some(mon.h))
            .or_else(|| WgcMonitor::primary().ok())
    }

    fn ensure_stream(mon: &MonitorRect, device_name: Option<&str>) -> Option<Arc<SlotInner>> {
        let key = (mon.x, mon.y, mon.w, mon.h);
        let mut guard = ACTIVE.lock().ok()?;
        if let Some(ref active) = *guard {
            if active.key == key && !active.slot.closed.load(Ordering::SeqCst) {
                active.slot.last_read_ms.store(now_ms(), Ordering::Relaxed);
                return Some(Arc::clone(&active.slot));
            }
        }
        *guard = None;

        let wgc_mon = resolve_wgc_monitor(mon, device_name)?;
        let slot = Arc::new(SlotInner {
            latest: Mutex::new(None),
            ready: Condvar::new(),
            last_read_ms: AtomicU64::new(now_ms()),
            closed: AtomicBool::new(false),
        });
        let settings = Settings::new(
            wgc_mon,
            CursorCaptureSettings::WithoutCursor,
            DrawBorderSettings::WithoutBorder,
            SecondaryWindowSettings::Default,
            MinimumUpdateIntervalSettings::Custom(Duration::from_millis(100)),
            DirtyRegionSettings::Default,
            ColorFormat::Rgba8,
            Arc::clone(&slot),
        );
        let control = SlotHandler::start_free_threaded(settings).ok()?;
        *guard = Some(ActiveStream {
            key,
            slot: Arc::clone(&slot),
            _control: control,
        });
        Some(slot)
    }

    pub fn try_latest(
        mon: &MonitorRect,
        device_name: Option<&str>,
        max_age: Duration,
    ) -> Option<Arc<image::RgbaImage>> {
        let slot = ensure_stream(mon, device_name)?;
        let guard = slot.latest.lock().ok()?;
        let entry = guard.as_ref()?;
        if entry.captured_at.elapsed() <= max_age
            && entry.rgba.width() == mon.w
            && entry.rgba.height() == mon.h
        {
            Some(Arc::clone(&entry.rgba))
        } else {
            None
        }
    }

    pub fn wait_fresh(
        mon: &MonitorRect,
        device_name: Option<&str>,
        after: Instant,
        timeout: Duration,
    ) -> Option<Arc<image::RgbaImage>> {
        let slot = ensure_stream(mon, device_name)?;
        let deadline = Instant::now() + timeout;
        let mut guard = slot.latest.lock().ok()?;
        loop {
            if let Some(ref entry) = *guard {
                if entry.captured_at >= after
                    && entry.rgba.width() == mon.w
                    && entry.rgba.height() == mon.h
                {
                    return Some(Arc::clone(&entry.rgba));
                }
            }
            if slot.closed.load(Ordering::SeqCst) {
                return None;
            }
            let now = Instant::now();
            if now >= deadline {
                return None;
            }
            let (next_guard, _) = slot.ready.wait_timeout(guard, deadline - now).ok()?;
            guard = next_guard;
        }
    }

    pub fn drop_stream() {
        if let Ok(mut guard) = ACTIVE.lock() {
            *guard = None;
        }
    }
}

static HIDE_PASSWORD_MANAGERS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(true);

pub fn set_hide_password_managers(enabled: bool) {
    HIDE_PASSWORD_MANAGERS.store(enabled, std::sync::atomic::Ordering::SeqCst);
}

pub fn hide_password_managers_enabled() -> bool {
    HIDE_PASSWORD_MANAGERS.load(std::sync::atomic::Ordering::SeqCst)
}

/// Applies before-and-after occlusion-aware password-manager pixel blackout
/// onto `rgba` before JPEG encoding or OCR (Freefall privacy parity).
fn apply_privacy_blackout(
    rgba: &mut image::RgbaImage,
    mon: &MonitorRect,
    vaults_before: &[[i32; 4]],
) {
    if !hide_password_managers_enabled() {
        return;
    }
    let vaults_after = super::privacy::probe_visible_vault_rects();
    let merged = super::privacy::merge_vault_rects(vaults_before, &vaults_after);
    if !merged.is_empty() {
        let _ = super::privacy::black_out_rgba(rgba, mon, &merged);
    }
}

/// Captures a full-resolution raw RGBA frame for `monitor_id` (or the display
/// hosting `preferred_hwnd`). Uses the Dexter-style WGC in-memory frame slot
/// (< 1 ms) when warm, seamlessly falling back to `xcap` on cold start.
/// Blacks out visible password manager / credential windows before returning.
pub fn capture_raw_monitor(
    monitor_id: Option<u32>,
    preferred_hwnd: Option<isize>,
) -> Result<RawCapture, LiveError> {
    let (monitor, monitor_rect) = select_monitor_for_hwnd(monitor_id, preferred_hwnd)?;
    let vaults_before = if hide_password_managers_enabled() {
        super::privacy::probe_visible_vault_rects()
    } else {
        Vec::new()
    };
    #[cfg(windows)]
    {
        let dev_name = monitor.name().ok();
        if let Some(rgba) =
            wgc_slot::try_latest(&monitor_rect, dev_name.as_deref(), Duration::from_millis(240))
        {
            let mut img = (*rgba).clone();
            apply_privacy_blackout(&mut img, &monitor_rect, &vaults_before);
            return Ok(RawCapture {
                rgba: img,
                monitor: monitor_rect,
            });
        }
    }
    let mut raw_img = monitor.capture_image().map_err(|e| LiveError {
        code: LiveErrorCode::Unknown,
        message: format!("Failed to capture monitor: {e}"),
    })?;
    if raw_img.width() == 0 || raw_img.height() == 0 {
        return Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "Captured frame has zero dimensions".into(),
        });
    }
    apply_privacy_blackout(&mut raw_img, &monitor_rect, &vaults_before);
    Ok(RawCapture {
        rgba: raw_img,
        monitor: monitor_rect,
    })
}

/// Captures a guaranteed-fresh post-action raw RGBA frame (waits briefly for a
/// new WGC frame arriving after `Instant::now()`, else grabs immediately via `xcap`).
/// Blacks out visible password manager / credential windows before returning.
pub fn capture_raw_monitor_fresh(
    monitor_id: Option<u32>,
    preferred_hwnd: Option<isize>,
) -> Result<RawCapture, LiveError> {
    let (monitor, monitor_rect) = select_monitor_for_hwnd(monitor_id, preferred_hwnd)?;
    let vaults_before = if hide_password_managers_enabled() {
        super::privacy::probe_visible_vault_rects()
    } else {
        Vec::new()
    };
    #[cfg(windows)]
    {
        let dev_name = monitor.name().ok();
        if let Some(rgba) = wgc_slot::wait_fresh(
            &monitor_rect,
            dev_name.as_deref(),
            Instant::now(),
            Duration::from_millis(140),
        ) {
            let mut img = (*rgba).clone();
            apply_privacy_blackout(&mut img, &monitor_rect, &vaults_before);
            return Ok(RawCapture {
                rgba: img,
                monitor: monitor_rect,
            });
        }
    }
    let mut raw_img = monitor.capture_image().map_err(|e| LiveError {
        code: LiveErrorCode::Unknown,
        message: format!("Failed to capture monitor: {e}"),
    })?;
    if raw_img.width() == 0 || raw_img.height() == 0 {
        return Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "Captured frame has zero dimensions".into(),
        });
    }
    apply_privacy_blackout(&mut raw_img, &monitor_rect, &vaults_before);
    Ok(RawCapture {
        rgba: raw_img,
        monitor: monitor_rect,
    })
}

/// Wire screenshot geometry & quality (Opensky `screen-sample.js` parity:
/// 1440px long edge @ JPEG q=78 for full screen; native crop @ JPEG q=92 for zoom).
pub const WIRE_MAX_LONG_EDGE: u32 = 1440;
pub const WIRE_JPEG_QUALITY: u8 = 78;
pub const ZOOM_JPEG_QUALITY: u8 = 92;

fn scale_long_edge(orig_w: u32, orig_h: u32, max_long_edge: u32) -> (u32, u32) {
    let long_edge = orig_w.max(orig_h);
    if long_edge > max_long_edge {
        let factor = max_long_edge as f32 / long_edge as f32;
        (
            ((orig_w as f32 * factor).round() as u32).max(1),
            ((orig_h as f32 * factor).round() as u32).max(1),
        )
    } else {
        (orig_w, orig_h)
    }
}

/// Fast Tier-1 planner resolution (960px q=72): ~2.3x smaller JPEG payload and faster
/// VLM visual prefill while keeping text/SoM badges crisp; Tier-2 escalations use full 1440px.
pub const FAST_TIER1_MAX_LONG_EDGE: u32 = 960;
pub const FAST_TIER1_JPEG_QUALITY: u8 = 72;

/// Encodes an already-captured `RawCapture` into the 1440px JPEG q=78 `Frame` wire format.
pub fn raw_to_jpeg_frame(raw: &RawCapture) -> Result<Frame, LiveError> {
    raw_to_jpeg_frame_sized(raw, WIRE_MAX_LONG_EDGE, WIRE_JPEG_QUALITY)
}

/// Encodes a `RawCapture` at an explicit `(max_long_edge, quality)` budget.
pub fn raw_to_jpeg_frame_sized(
    raw: &RawCapture,
    max_long_edge: u32,
    quality: u8,
) -> Result<Frame, LiveError> {
    let (orig_w, orig_h) = (raw.rgba.width(), raw.rgba.height());
    let (target_w, target_h) = scale_long_edge(orig_w, orig_h, max_long_edge.max(64));

    let resized_rgba = if target_w != orig_w || target_h != orig_h {
        image::imageops::resize(
            &raw.rgba,
            target_w,
            target_h,
            image::imageops::FilterType::Triangle,
        )
    } else {
        raw.rgba.clone()
    };

    let rgb_img = image::DynamicImage::ImageRgba8(resized_rgba).into_rgb8();
    let fingerprint = FrameFingerprint::from_rgb(rgb_img.as_raw(), target_w, target_h);
    let mut jpeg = Vec::new();
    let mut encoder =
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, quality.clamp(40, 95));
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
        monitor: raw.monitor,
        width: target_w,
        height: target_h,
        fingerprint,
    })
}

/// Crops a `[0..1000]` normalized close-up rectangle directly from native
/// full-resolution pixels (`raw.rgba`) and encodes it at high JPEG quality (q=92).
/// Rounds crop edges inward (`ceil` for left/top, `floor` for right/bottom)
/// matching Opensky `detailRect` so translated coordinates stay strictly inside.
pub fn crop_raw_zoom_jpeg(
    raw: &RawCapture,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> Result<Frame, LiveError> {
    if !(0..=1000).contains(&x)
        || !(0..=1000).contains(&y)
        || !(10..=500).contains(&w)
        || !(10..=500).contains(&h)
        || x + w > 1000
        || y + h > 1000
    {
        return Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "invalid_zoom_region: require 0<=x,y<=1000, 10<=w,h<=500, x+w<=1000, y+h<=1000".into(),
        });
    }
    let (img_w, img_h) = (raw.rgba.width(), raw.rgba.height());
    if img_w == 0 || img_h == 0 {
        return Err(LiveError {
            code: LiveErrorCode::Unknown,
            message: "empty_image".into(),
        });
    }
    let left = (((x as f64) * (img_w as f64) / 1000.0).ceil() as u32).min(img_w - 1);
    let top = (((y as f64) * (img_h as f64) / 1000.0).ceil() as u32).min(img_h - 1);
    let right = ((((x + w) as f64) * (img_w as f64) / 1000.0).floor() as u32)
        .max(left + 1)
        .min(img_w);
    let bottom = ((((y + h) as f64) * (img_h as f64) / 1000.0).floor() as u32)
        .max(top + 1)
        .min(img_h);
    let crop_w = right - left;
    let crop_h = bottom - top;

    let cropped = image::imageops::crop_imm(&raw.rgba, left, top, crop_w, crop_h).to_image();
    let (target_w, target_h) = scale_long_edge(crop_w, crop_h, WIRE_MAX_LONG_EDGE);
    let final_rgba = if target_w != crop_w || target_h != crop_h {
        image::imageops::resize(
            &cropped,
            target_w,
            target_h,
            image::imageops::FilterType::Triangle,
        )
    } else {
        cropped
    };
    let rgb_img = image::DynamicImage::ImageRgba8(final_rgba).into_rgb8();
    let fingerprint = FrameFingerprint::from_rgb(rgb_img.as_raw(), target_w, target_h);
    let mut jpeg = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, ZOOM_JPEG_QUALITY);
    encoder
        .encode(
            rgb_img.as_raw(),
            target_w,
            target_h,
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| LiveError {
            code: LiveErrorCode::Unknown,
            message: format!("Failed to encode zoom JPEG: {e}"),
        })?;
    Ok(Frame {
        jpeg,
        monitor: raw.monitor,
        width: target_w,
        height: target_h,
        fingerprint,
    })
}

/// Fast full-resolution pixel diff in a `(2*radius) x (2*radius)` patch around
/// physical screen pixel `(phys_x, phys_y)`. Catches tiny checkboxes, button
/// press highlights, dropdown arrows, and subtle focus rings in < 0.1 ms.
pub fn patch_pixel_diff(
    before: &image::RgbaImage,
    after: &image::RgbaImage,
    mon: &MonitorRect,
    phys_x: i32,
    phys_y: i32,
    radius_px: i32,
) -> (bool, f32, u8) {
    let (bw, bh) = (before.width() as i32, before.height() as i32);
    if bw == 0 || bh == 0 || before.dimensions() != after.dimensions() || mon.w == 0 || mon.h == 0 {
        return (false, 0.0, 0);
    }
    let scale_x = bw as f64 / mon.w as f64;
    let scale_y = bh as f64 / mon.h as f64;
    let cx = (((phys_x - mon.x) as f64) * scale_x).round() as i32;
    let cy = (((phys_y - mon.y) as f64) * scale_y).round() as i32;
    let r = radius_px.clamp(16, 240);
    let x0 = (cx - r).clamp(0, bw - 1);
    let y0 = (cy - r).clamp(0, bh - 1);
    let x1 = (cx + r).clamp(0, bw - 1);
    let y1 = (cy + r).clamp(0, bh - 1);
    if x1 <= x0 || y1 <= y0 {
        return (false, 0.0, 0);
    }

    let b_raw = before.as_raw();
    let a_raw = after.as_raw();
    let stride_w = bw as usize;
    let mut sampled = 0u32;
    let mut changed = 0u32;
    let mut max_delta = 0u8;

    // Freefall `redraw.py` POINTER_BOX = (-8, -8, 32, 32): exclude cursor shadow/arrow
    // around (cx, cy) so mouse arrival never masquerades as UI click feedback.
    let ptr_x0 = cx - 8;
    let ptr_y0 = cy - 8;
    let ptr_x1 = cx + 32;
    let ptr_y1 = cy + 32;

    let mut y = y0;
    while y <= y1 {
        let row = (y as usize) * stride_w;
        let mut x = x0;
        while x <= x1 {
            if x >= ptr_x0 && x <= ptr_x1 && y >= ptr_y0 && y <= ptr_y1 {
                x += 2;
                continue;
            }
            let idx = (row + x as usize) * 4;
            let dr = b_raw[idx].abs_diff(a_raw[idx]);
            let dg = b_raw[idx + 1].abs_diff(a_raw[idx + 1]);
            let db = b_raw[idx + 2].abs_diff(a_raw[idx + 2]);
            let d = dr.max(dg).max(db);
            if d > max_delta {
                max_delta = d;
            }
            if d >= 18 {
                changed += 1;
            }
            sampled += 1;
            x += 2;
        }
        y += 2;
    }

    if sampled == 0 {
        return (false, 0.0, 0);
    }
    let ratio = changed as f32 / sampled as f32;
    (ratio >= 0.012 || (changed >= 6 && max_delta >= 34), ratio, max_delta)
}

/// Fast 32x18 full-screen sampled diff on raw RGBA frames (< 0.05 ms) to detect
/// popups, dialogs, sidebars, or navigation changes anywhere on the monitor.
pub fn global_raw_diff(before: &image::RgbaImage, after: &image::RgbaImage) -> bool {
    let (w, h) = before.dimensions();
    if w == 0 || h == 0 || before.dimensions() != after.dimensions() {
        return false;
    }
    const GW: usize = 32;
    const GH: usize = 18;
    let b_raw = before.as_raw();
    let a_raw = after.as_raw();
    let ws = w as usize;
    let hs = h as usize;
    let mut changed_tiles = 0usize;
    let mut total_delta = 0u64;
    for gy in 0..GH {
        let py = ((gy * 2 + 1) * hs) / (GH * 2);
        let row = py.min(hs - 1) * ws;
        for gx in 0..GW {
            let px = ((gx * 2 + 1) * ws) / (GW * 2);
            let idx = (row + px.min(ws - 1)) * 4;
            let d = b_raw[idx]
                .abs_diff(a_raw[idx])
                .max(b_raw[idx + 1].abs_diff(a_raw[idx + 1]))
                .max(b_raw[idx + 2].abs_diff(a_raw[idx + 2]));
            total_delta += u64::from(d);
            if d >= 22 {
                changed_tiles += 1;
            }
        }
    }
    let mean = total_delta as f32 / (GW * GH) as f32;
    changed_tiles >= 3 || mean >= 2.2
}

/// Opensky `controls/review.js` `leftText()` parity: verifies that typed text
/// visibly appeared inside `region_px` (or the full frame if `None`) without
/// false positives from a 1px blinking caret or focus ring.
///
/// Trims top/bottom 15% of a field box to ignore focus borders, counts unique
/// changed columns and rows (L1 RGB delta > 48), and requires at least
/// `clamp(4..=40, letters * 1.5)` distinct changed columns and >= 2 rows.
pub fn verify_typed_text_rendered(
    before: &image::RgbaImage,
    after: &image::RgbaImage,
    mon: &MonitorRect,
    region_px: Option<(i32, i32, i32, i32)>,
    text: &str,
) -> bool {
    let (bw, bh) = (before.width() as i32, before.height() as i32);
    if bw == 0 || bh == 0 || before.dimensions() != after.dimensions() || mon.w == 0 || mon.h == 0 {
        return false;
    }
    let letters = text.chars().filter(|c| !c.is_whitespace()).count();
    if letters == 0 {
        return true;
    }
    let scale_x = bw as f64 / mon.w as f64;
    let scale_y = bh as f64 / mon.h as f64;
    let (x0, y0, x1, y1) = match region_px {
        Some((l, t, r, b)) if r > l + 6 && b > t + 6 => {
            let lx = (((l - mon.x) as f64) * scale_x).round() as i32;
            let ty = (((t - mon.y) as f64) * scale_y).round() as i32;
            let rx = (((r - mon.x) as f64) * scale_x).round() as i32;
            let by = (((b - mon.y) as f64) * scale_y).round() as i32;
            let pad_y = (((by - ty) as f32) * 0.15).round() as i32;
            let pad_x = 3.min((rx - lx) / 6);
            (
                (lx + pad_x).clamp(0, bw - 1),
                (ty + pad_y).clamp(0, bh - 1),
                (rx - pad_x).clamp(0, bw - 1),
                (by - pad_y).clamp(0, bh - 1),
            )
        }
        _ => (0, 0, bw - 1, bh - 1),
    };
    if x1 <= x0 || y1 <= y0 {
        return false;
    }
    let width = (x1 - x0 + 1) as usize;
    let height = (y1 - y0 + 1) as usize;
    let min_cols = ((letters as f32 * 1.5).round() as usize)
        .clamp(4, 40)
        .min((width / 2).max(2));
    let step_x = if width > 640 { 2 } else { 1 };
    let step_y = if height > 480 { 2 } else { 1 };

    let b_raw = before.as_raw();
    let a_raw = after.as_raw();
    let stride = bw as usize;
    let mut changed_cols = vec![false; width];
    let mut changed_rows = vec![false; height];
    let mut col_count = 0usize;
    let mut row_count = 0usize;

    let mut y = y0;
    while y <= y1 {
        let row_off = (y as usize) * stride;
        let ry = (y - y0) as usize;
        let mut x = x0;
        while x <= x1 {
            let idx = (row_off + x as usize) * 4;
            let l1 = u16::from(b_raw[idx].abs_diff(a_raw[idx]))
                + u16::from(b_raw[idx + 1].abs_diff(a_raw[idx + 1]))
                + u16::from(b_raw[idx + 2].abs_diff(a_raw[idx + 2]));
            if l1 > 48 {
                let cx = (x - x0) as usize;
                if !changed_cols[cx] {
                    changed_cols[cx] = true;
                    col_count += 1;
                }
                if !changed_rows[ry] {
                    changed_rows[ry] = true;
                    row_count += 1;
                }
                if col_count >= min_cols && row_count >= 2 {
                    return true;
                }
            }
            x += step_x;
        }
        y += step_y;
    }
    col_count >= min_cols && row_count >= 2
}

/// Opensky `controls/outcome.js` `scrollMoved()` parity: directional column-shift
/// optical-flow verifier that detects whether scrolling at `(phys_x, phys_y)`
/// actually shifted pane content in the requested Win32 wheel direction
/// (`dy < 0` = scroll down -> pixels move UP; `dy > 0` = scroll up -> pixels move DOWN).
///
/// Automatically locates the scroll pane's vertical boundaries around the pointer
/// so unrelated clocks/animations elsewhere on screen never cause false positives,
/// and rejects opposite-direction shifts or end-of-list bounces.
pub fn verify_scroll_moved(
    before: &image::RgbaImage,
    after: &image::RgbaImage,
    mon: &MonitorRect,
    phys_x: i32,
    phys_y: i32,
    dy: i32,
) -> bool {
    if dy == 0 {
        return false;
    }
    let (bw, bh) = (before.width() as i32, before.height() as i32);
    if bw < 64 || bh < 64 || before.dimensions() != after.dimensions() || mon.w == 0 || mon.h == 0 {
        return false;
    }
    let scale_x = bw as f64 / mon.w as f64;
    let scale_y = bh as f64 / mon.h as f64;
    let cx = (((phys_x - mon.x) as f64) * scale_x).round() as i32;
    let cy = (((phys_y - mon.y) as f64) * scale_y).round() as i32;
    let cx = cx.clamp(0, bw - 1);
    let cy = cy.clamp(0, bh - 1);

    // Sample vertical columns around the pointer (skipping a 24px cursor mask).
    let col_w = (bw / 34).clamp(12, 48);
    let mut col_starts = Vec::new();
    for offset in [-3, -2, -1, 0, 1, 2, 3] {
        let sx = cx + offset * col_w - col_w / 2;
        if sx >= 0 && sx + col_w <= bw {
            col_starts.push(sx);
        }
    }
    if col_starts.len() < 2 {
        return false;
    }

    let b_raw = before.as_raw();
    let a_raw = after.as_raw();
    let stride = bw as usize;
    let row_step: i32 = if bh > 1200 { 2 } else { 1 };
    let rows = (bh / row_step) as usize;
    if rows < 24 {
        return false;
    }

    // Build 16-sample row signatures for each column with [1, 2, 1]/4 vertical blur.
    let sample_col = |raw: &[u8], sx: i32| -> Vec<[u8; 16]> {
        let mut sigs = vec![[0u8; 16]; rows];
        for (r, row) in sigs.iter_mut().enumerate() {
            let py = (r as i32 * row_step).clamp(0, bh - 1);
            let py_prev = (py - 1).max(0);
            let py_next = (py + 1).min(bh - 1);
            for (p, sample) in row.iter_mut().enumerate() {
                let px = (sx + ((p as i32 * (col_w - 1)) / 15)).clamp(0, bw - 1) as usize;
                let ch = p % 3;
                let v0 = u16::from(raw[(py_prev as usize * stride + px) * 4 + ch]);
                let v1 = u16::from(raw[(py as usize * stride + px) * 4 + ch]);
                let v2 = u16::from(raw[(py_next as usize * stride + px) * 4 + ch]);
                *sample = ((v0 + 2 * v1 + v2 + 2) / 4) as u8;
            }
        }
        sigs
    };

    let row_dist = |u: &[u8; 16], v: &[u8; 16]| -> u32 {
        let mut s = 0u32;
        for i in 0..16 {
            s += u32::from(u[i].abs_diff(v[i]));
        }
        s
    };
    let row_contrast = |u: &[u8; 16]| -> u8 {
        let mut lo = 255u8;
        let mut hi = 0u8;
        for &v in u {
            lo = lo.min(v);
            hi = hi.max(v);
        }
        hi - lo
    };

    // Win32 wheel: dy < 0 scrolls DOWN (content moves UP: after[r] matches before[r + shift]).
    //              dy > 0 scrolls UP   (content moves DOWN: after[r] matches before[r - shift]).
    let forward_sign: isize = if dy < 0 { 1 } else { -1 };
    let max_shift = ((rows as f32) * 0.85) as usize;
    let min_shift = (2usize).max((4 / row_step as usize).max(1));

    let mut fwd_votes = vec![0.0f32; max_shift + 2];
    let mut bwd_votes = vec![0.0f32; max_shift + 2];
    let mut fwd_cols = vec![0u32; max_shift + 2];
    let mut fwd_bands = vec![0u32; max_shift + 2];
    let mut total_weight = 0.0f32;

    let cy_row = ((cy / row_step) as usize).min(rows - 1);

    for (col_idx, &sx) in col_starts.iter().enumerate() {
        let b_sig = sample_col(b_raw, sx);
        let a_sig = sample_col(a_raw, sx);

        // Scan outward from pointer row to find the scroll pane's top & bottom bounds.
        let mut top = cy_row;
        let mut still = 0usize;
        for r in (0..cy_row).rev() {
            if row_contrast(&b_sig[r]) >= 12 && row_dist(&b_sig[r], &a_sig[r]) <= 24 {
                still += 1;
                if still >= 3 {
                    top = r + still;
                    break;
                }
            } else {
                still = 0;
                top = r;
            }
        }
        let mut bottom = cy_row;
        still = 0;
        for r in cy_row..rows {
            if row_contrast(&b_sig[r]) >= 12 && row_dist(&b_sig[r], &a_sig[r]) <= 24 {
                still += 1;
                if still >= 3 {
                    bottom = r.saturating_sub(still);
                    break;
                }
            } else {
                still = 0;
                bottom = r;
            }
        }
        if bottom <= top + min_shift + 4 {
            continue;
        }
        let pane_h = bottom - top + 1;
        let band_size = (pane_h / 8).max(1);
        let col_bit = 1u32 << (col_idx.min(31));

        for r in top..=bottom {
            // Skip rows right on top of the scroll pointer if inside center column
            let py = r as i32 * row_step;
            if (sx <= cx && cx < sx + col_w) && (py - cy).abs() <= 16 {
                continue;
            }
            let contrast = row_contrast(&a_sig[r]);
            if contrast < 10 {
                continue;
            }
            // Skip vertically flat interior strips (aperture problem): only vote on
            // horizontal edges / text glyphs that change from the previous row so
            // solid card fills don't smear one match across 10 identical shifts.
            if r > top && row_dist(&a_sig[r], &a_sig[r - 1]) <= 16 {
                continue;
            }
            if row_dist(&a_sig[r], &b_sig[r]) <= 28 {
                continue; // unchanged row
            }
            let worth = if contrast < 24 { 0.25f32 } else { 1.0f32 };
            let band_bit = 1u32 << (((r - top) / band_size).min(31));

            let mut fwd_fits = Vec::new();
            let mut bwd_fits = Vec::new();
            let upper_s = max_shift.min(pane_h.saturating_sub(1));
            for s in min_shift..=upper_s {
                let src_fwd = r as isize + forward_sign * (s as isize);
                if (top as isize..=bottom as isize).contains(&src_fwd)
                    && row_dist(&a_sig[r], &b_sig[src_fwd as usize]) <= 36
                {
                    fwd_fits.push(s);
                }
                let src_bwd = r as isize - forward_sign * (s as isize);
                if (top as isize..=bottom as isize).contains(&src_bwd)
                    && row_dist(&a_sig[r], &b_sig[src_bwd as usize]) <= 36
                {
                    bwd_fits.push(s);
                }
            }
            if fwd_fits.is_empty() && bwd_fits.is_empty() {
                // Newly revealed edge rows scrolled in from outside the viewport don't
                // have a match in `before`; don't dilute explainable shift share.
                continue;
            }
            total_weight += worth;
            if !fwd_fits.is_empty() && fwd_fits.len() <= 24 {
                let w_each = worth / (fwd_fits.len() as f32);
                for s in fwd_fits {
                    fwd_votes[s] += w_each;
                    fwd_cols[s] |= col_bit;
                    fwd_bands[s] |= band_bit;
                }
            }
            if !bwd_fits.is_empty() && bwd_fits.len() <= 24 {
                let w_each = worth / (bwd_fits.len() as f32);
                for s in bwd_fits {
                    bwd_votes[s] += w_each;
                }
            }
        }
    }

    if total_weight < 5.0 {
        return false;
    }
    let mut best_fwd = 0.0f32;
    let mut best_cols = 0u32;
    let mut best_bands = 0u32;
    for s in min_shift..max_shift {
        let score = fwd_votes[s] + fwd_votes[s + 1];
        if score > best_fwd {
            best_fwd = score;
            best_cols = (fwd_cols[s] | fwd_cols[s + 1]).count_ones();
            best_bands = (fwd_bands[s] | fwd_bands[s + 1]).count_ones();
        }
    }
    let mut best_bwd = 0.0f32;
    for s in min_shift..max_shift {
        let score = bwd_votes[s] + bwd_votes[s + 1];
        if score > best_bwd {
            best_bwd = score;
        }
    }
    let fwd_share = best_fwd / total_weight;
    let bwd_share = best_bwd / total_weight;
    best_cols >= 2
        && best_bands >= 3
        && best_fwd >= 5.0
        && fwd_share >= 0.35
        && (best_fwd * fwd_share) > 3.0 * (best_bwd * bwd_share)
}

/// Returns the geometry of the monitor `capture_frame` would use, without capturing pixels.
pub fn target_monitor_rect(monitor_id: Option<u32>) -> Result<MonitorRect, LiveError> {
    select_monitor(monitor_id).map(|(_, rect)| rect)
}

/// Captures a screen frame from the monitor containing the cursor (or specific monitor_id),
/// resizes to <=1280 px wide while preserving aspect ratio, and encodes as JPEG q=70.
pub fn capture_frame(monitor_id: Option<u32>) -> Result<Frame, LiveError> {
    let (monitor, monitor_rect) = select_monitor(monitor_id)?;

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

    let (target_w, target_h) = scale_long_edge(orig_w, orig_h, WIRE_MAX_LONG_EDGE);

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
    let fingerprint = FrameFingerprint::from_rgb(rgb_img.as_raw(), target_w, target_h);
    let mut jpeg = Vec::new();
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, WIRE_JPEG_QUALITY);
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
        fingerprint,
    })
}

fn resolve_cache_key(target: Option<u32>) -> (CacheKey, Option<u32>) {
    match target {
        Some(id) => (CacheKey::direct(Some(id)), Some(id)),
        None => {
            let resolved = select_monitor(None)
                .ok()
                .and_then(|(monitor, _)| monitor.id().ok());
            (
                CacheKey {
                    requested: None,
                    resolved,
                },
                resolved,
            )
        }
    }
}

pub fn observe_frame(
    target: Option<u32>,
    max_age: Duration,
) -> Result<Arc<Frame>, LiveError> {
    let (key, capture_target) = resolve_cache_key(target);
    FRAME_CACHE.observe_with(key, max_age, || capture_frame(capture_target))
}

/// Captures a frame reusing the recent throttle cache (1 s window).
pub fn capture_frame_throttled(monitor_id: Option<u32>) -> Result<Arc<Frame>, LiveError> {
    observe_frame(monitor_id, super::observation::RECENT)
}

/// Captures a guaranteed-fresh frame bypassing the 1 s throttle cache,
/// updating the cache so subsequent throttled reads stay consistent.
pub fn capture_frame_fresh(monitor_id: Option<u32>) -> Result<Frame, LiveError> {
    let (key, capture_target) = resolve_cache_key(monitor_id);
    let frame = FRAME_CACHE.fresh_with(key, || capture_frame(capture_target))?;
    Ok((*frame).clone())
}

/// Validates and maps a `[0..1000]` crop rectangle onto pixel dimensions.
pub fn grid_region_to_pixels(
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    img_w: u32,
    img_h: u32,
) -> Result<(u32, u32, u32, u32), String> {
    if !(0..=1000).contains(&x)
        || !(0..=1000).contains(&y)
        || w <= 0
        || h <= 0
        || x + w > 1000
        || y + h > 1000
    {
        return Err("invalid_region".into());
    }
    if img_w == 0 || img_h == 0 {
        return Err("empty_image".into());
    }
    let px = ((x as u64 * img_w as u64) / 1000) as u32;
    let py = ((y as u64 * img_h as u64) / 1000) as u32;
    let pw = (((w as u64 * img_w as u64) / 1000) as u32).max(1).min(img_w - px);
    let ph = (((h as u64 * img_h as u64) / 1000) as u32).max(1).min(img_h - py);
    Ok((px, py, pw, ph))
}

/// Captures a normalized `[0..1000]` screen region from the target monitor
/// and writes it as a PNG image to the Windows clipboard.
pub fn copy_region_to_clipboard(
    monitor_id: Option<u32>,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
) -> Result<(u32, u32), String> {
    let (monitor, _) = select_monitor(monitor_id).map_err(|e| e.message)?;

    let raw_img = monitor
        .capture_image()
        .map_err(|e| format!("Failed to capture monitor: {e}"))?;
    let (px, py, pw, ph) = grid_region_to_pixels(x, y, w, h, raw_img.width(), raw_img.height())?;
    let cropped = image::imageops::crop_imm(&raw_img, px, py, pw, ph).to_image();

    let mut png_bytes = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new(&mut png_bytes);
    image::ImageEncoder::write_image(
        encoder,
        cropped.as_raw(),
        pw,
        ph,
        image::ExtendedColorType::Rgba8,
    )
    .map_err(|e| format!("Failed to encode PNG: {e}"))?;

    crate::screenshot::clipboard::copy_png_to_clipboard(&png_bytes)?;
    Ok((pw, ph))
}

/// Drops all cached frames and invalidates in-flight captures so their
/// results cannot repopulate the cache. Called on vision-target switch so the
/// next capture re-reads the newly selected monitor instead of serving the
/// stale screen for up to a second.
pub fn drop_cached_frame() {
    FRAME_CACHE.invalidate();
    #[cfg(windows)]
    wgc_slot::drop_stream();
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

    fn test_frame(tag: u8) -> Frame {
        Frame {
            jpeg: vec![tag],
            monitor: MonitorRect {
                x: 0,
                y: 0,
                w: 100,
                h: 100,
                scale: 1.0,
            },
            width: 100,
            height: 100,
            fingerprint: FrameFingerprint { samples: [0u8; 144] },
        }
    }

    fn key(target: Option<u32>) -> CacheKey {
        CacheKey::direct(target)
    }

    #[test]
    fn test_throttled_cache_logic() {
        let cache = FrameCache::new();
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let first = cache
            .observe_with(key(None), Duration::from_secs(1), || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(test_frame(1))
            })
            .unwrap();
        let cached = cache
            .observe_with(key(None), Duration::from_secs(1), || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(test_frame(2))
            })
            .unwrap();
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert!(Arc::ptr_eq(&first, &cached));
        assert_eq!(cached.jpeg, vec![1]);
    }

    #[test]
    fn cache_is_keyed_by_monitor_including_none() {
        let cache = FrameCache::new();
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let none_frame = cache
            .observe_with(key(None), Duration::from_secs(1), || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(test_frame(0))
            })
            .unwrap();
        let some_frame = cache
            .observe_with(key(Some(7)), Duration::from_secs(1), || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(test_frame(7))
            })
            .unwrap();
        assert_eq!(none_frame.jpeg, vec![0]);
        assert_eq!(some_frame.jpeg, vec![7]);
        let again_none = cache
            .observe_with(key(None), Duration::from_secs(1), || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(test_frame(9))
            })
            .unwrap();
        assert!(Arc::ptr_eq(&none_frame, &again_none));
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    #[test]
    fn stale_entry_is_recaptured_after_max_age() {
        let cache = FrameCache::new();
        let calls = std::sync::atomic::AtomicUsize::new(0);
        let first = cache
            .observe_with(key(None), Duration::from_secs(1), || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(test_frame(1))
            })
            .unwrap();
        assert_eq!(first.jpeg, vec![1]);
        {
            let mut state = cache.state.lock().unwrap();
            state.entries.get_mut(&key(None)).unwrap().captured_at =
                Instant::now() - Duration::from_millis(200);
        }
        let fresh = cache
            .observe_with(key(None), Duration::from_millis(50), || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(test_frame(2))
            })
            .unwrap();
        assert_eq!(fresh.jpeg, vec![2]);
        let forced = cache
            .observe_with(key(None), Duration::ZERO, || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Ok(test_frame(3))
            })
            .unwrap();
        assert_eq!(forced.jpeg, vec![3]);
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 3);
    }

    #[test]
    fn fresh_capture_bypasses_cache_and_publishes_result() {
        let cache = FrameCache::new();
        let cached = cache
            .observe_with(key(None), Duration::from_secs(1), || Ok(test_frame(1)))
            .unwrap();
        assert_eq!(cached.jpeg, vec![1]);
        let fresh = cache.fresh_with(key(None), || Ok(test_frame(2))).unwrap();
        assert_eq!(fresh.jpeg, vec![2]);
        let after = cache
            .observe_with(key(None), Duration::from_secs(1), || {
                panic!("fresh result must be cached")
            })
            .unwrap();
        assert_eq!(after.jpeg, vec![2]);
    }

    #[test]
    fn concurrent_identical_requests_are_coalesced() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::mpsc;

        let cache = Arc::new(FrameCache::new());
        let calls = Arc::new(AtomicUsize::new(0));
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();

        let leader_cache = Arc::clone(&cache);
        let leader_calls = Arc::clone(&calls);
        let leader = std::thread::spawn(move || {
            leader_cache.observe_with(key(Some(1)), Duration::from_secs(10), move || {
                leader_calls.fetch_add(1, Ordering::SeqCst);
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(test_frame(1))
            })
        });
        started_rx.recv().unwrap();

        let waiter_cache = Arc::clone(&cache);
        let waiter_calls = Arc::clone(&calls);
        let waiter = std::thread::spawn(move || {
            waiter_cache.observe_with(key(Some(1)), Duration::from_secs(10), move || {
                waiter_calls.fetch_add(1, Ordering::SeqCst);
                Ok(test_frame(9))
            })
        });

        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let joined = {
                let state = cache.state.lock().unwrap();
                state
                    .in_flight
                    .get(&key(Some(1)))
                    .is_some_and(|flight| Arc::strong_count(flight) >= 3)
            };
            if joined || Instant::now() >= deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        release_tx.send(()).unwrap();

        let a = leader.join().unwrap().unwrap();
        let b = waiter.join().unwrap().unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(Arc::ptr_eq(&a, &b));
        assert_eq!(a.jpeg, vec![1]);
    }

    #[test]
    fn concurrent_requests_for_different_monitors_do_not_coalesce() {
        use std::sync::mpsc;

        let cache = Arc::new(FrameCache::new());
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();

        let leader_cache = Arc::clone(&cache);
        let leader = std::thread::spawn(move || {
            leader_cache.observe_with(key(Some(1)), Duration::from_secs(10), move || {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(test_frame(1))
            })
        });
        started_rx.recv().unwrap();

        let other = cache
            .observe_with(key(Some(2)), Duration::from_secs(10), || Ok(test_frame(2)))
            .unwrap();
        assert_eq!(other.jpeg, vec![2]);

        release_tx.send(()).unwrap();
        let first = leader.join().unwrap().unwrap();
        assert_eq!(first.jpeg, vec![1]);
    }

    #[test]
    fn invalidation_while_in_flight_does_not_publish_stale_result() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::mpsc;

        let cache = Arc::new(FrameCache::new());
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();

        let leader_cache = Arc::clone(&cache);
        let leader = std::thread::spawn(move || {
            leader_cache.observe_with(key(Some(1)), Duration::from_secs(10), move || {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                Ok(test_frame(1))
            })
        });
        started_rx.recv().unwrap();
        cache.invalidate();
        release_tx.send(()).unwrap();
        let stale = leader.join().unwrap().unwrap();
        assert_eq!(stale.jpeg, vec![1]);

        {
            let state = cache.state.lock().unwrap();
            assert!(state.entries.is_empty());
            assert!(state.in_flight.is_empty());
        }

        let calls = AtomicUsize::new(0);
        let current = cache
            .observe_with(key(Some(1)), Duration::from_secs(10), || {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(test_frame(2))
            })
            .unwrap();
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert_eq!(current.jpeg, vec![2]);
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

    #[test]
    fn test_physical_pixel_to_sendinput_roundtrips_with_zero_drift() {
        // Windows translates normalized SendInput coords back to pixel via:
        // pixel = v_origin + floor(norm * v_size / 65536)
        let cases = [
            ((0, 0, 1920u32, 1080u32), vec![(0, 0), (1, 1), (960, 540), (1919, 1079)]),
            ((0, 0, 3840u32, 2160u32), vec![(0, 0), (312, 18), (1920, 1080), (3839, 2159)]),
            ((-1920, 0, 3840u32, 1080u32), vec![(-1920, 0), (-500, 22), (0, 0), (1919, 1079)]),
        ];
        for (vd, pts) in cases {
            let (vx, vy, vw, vh) = vd;
            for (px, py) in pts {
                let (nx, ny) = physical_pixel_to_sendinput(px, py, vd);
                let landed_x = vx + ((nx as i64 * vw as i64) / 65536) as i32;
                let landed_y = vy + ((ny as i64 * vh as i64) / 65536) as i32;
                assert_eq!((landed_x, landed_y), (px, py), "drift on vd={vd:?} pt=({px},{py})");
            }
        }
    }
    #[test]
    fn test_frame_fingerprint_dedups_static_and_detects_local_ui_change() {
        let black = vec![20u8; 160 * 90 * 3];
        let mut slight_noise = black.clone();
        slight_noise[0] = 21;
        let fp1 = FrameFingerprint::from_rgb(&black, 160, 90);
        let fp2 = FrameFingerprint::from_rgb(&slight_noise, 160, 90);
        assert!(!fp1.is_meaningfully_different(&fp2));

        // Simulate a small bright popup in the center tile
        let mut with_popup = black.clone();
        for y in 35..55 {
            for x in 65..95 {
                let i = (y * 160 + x) * 3;
                with_popup[i] = 240;
                with_popup[i + 1] = 240;
                with_popup[i + 2] = 240;
            }
        }
        let fp3 = FrameFingerprint::from_rgb(&with_popup, 160, 90);
        assert!(fp1.is_meaningfully_different(&fp3));
    }

    #[test]
    fn test_grid_region_to_pixels_validates_bounds() {
        assert_eq!(grid_region_to_pixels(0, 0, 1000, 1000, 1920, 1080).unwrap(), (0, 0, 1920, 1080));
        assert_eq!(grid_region_to_pixels(250, 500, 500, 250, 2000, 1000).unwrap(), (500, 500, 1000, 250));
        assert!(grid_region_to_pixels(800, 0, 300, 100, 1920, 1080).is_err());
        assert!(grid_region_to_pixels(0, 0, 0, 100, 1920, 1080).is_err());
        assert!(grid_region_to_pixels(-1, 0, 100, 100, 1920, 1080).is_err());
    }

    #[test]
    fn patch_pixel_diff_detects_local_button_change_and_ignores_static_frame() {
        let mon = MonitorRect {
            x: 0,
            y: 0,
            w: 400,
            h: 300,
            scale: 1.0,
        };
        let before = image::RgbaImage::from_pixel(400, 300, image::Rgba([30, 30, 35, 255]));
        let mut after = before.clone();

        let (changed_same, _, _) = patch_pixel_diff(&before, &after, &mon, 200, 150, 48);
        assert!(!changed_same);
        assert!(!global_raw_diff(&before, &after));

        // Paint a small 30x20 button highlight around (200, 150)
        for y in 140..160 {
            for x in 185..215 {
                after.put_pixel(x, y, image::Rgba([70, 160, 250, 255]));
            }
        }
        let (changed_btn, ratio, max_delta) = patch_pixel_diff(&before, &after, &mon, 200, 150, 48);
        assert!(changed_btn);
        assert!(ratio > 0.02);
        assert!(max_delta >= 200);
    }

    #[test]
    fn crop_raw_zoom_jpeg_crops_native_pixels_and_validates_bounds() {
        let mon = MonitorRect { x: 0, y: 0, w: 2000, h: 1000, scale: 1.0 };
        let rgba = image::RgbaImage::from_pixel(2000, 1000, image::Rgba([20, 40, 60, 255]));
        let raw = RawCapture { rgba, monitor: mon };

        let frame = crop_raw_zoom_jpeg(&raw, 100, 200, 250, 200).unwrap();
        assert_eq!(frame.width, 500);
        assert_eq!(frame.height, 200);
        assert!(!frame.jpeg.is_empty());

        // Rejects oversized (>500) or out-of-bounds regions
        assert!(crop_raw_zoom_jpeg(&raw, 0, 0, 600, 200).is_err());
        assert!(crop_raw_zoom_jpeg(&raw, 900, 0, 200, 200).is_err());
        assert!(crop_raw_zoom_jpeg(&raw, 100, 100, 5, 100).is_err());
    }

    #[test]
    fn verify_typed_text_rendered_ignores_1px_caret_and_detects_short_text() {
        let mon = MonitorRect { x: 0, y: 0, w: 400, h: 200, scale: 1.0 };
        let before = image::RgbaImage::from_pixel(400, 200, image::Rgba([255, 255, 255, 255]));
        let field = Some((50, 80, 300, 120));

        // 1px blinking caret must NOT falsely verify typing
        let mut caret_only = before.clone();
        for y in 90..110 {
            caret_only.put_pixel(60, y, image::Rgba([0, 0, 0, 255]));
        }
        assert!(!verify_typed_text_rendered(&before, &caret_only, &mon, field, "hello"));

        // Actual short text glyphs (~28px wide x 10px tall) MUST verify
        let mut with_text = before.clone();
        for y in 94..104 {
            for x in 60..88 {
                if (x + y) % 2 == 0 {
                    with_text.put_pixel(x, y, image::Rgba([20, 20, 20, 255]));
                }
            }
        }
        assert!(verify_typed_text_rendered(&before, &with_text, &mon, field, "hello"));
    }

    #[test]
    fn verify_scroll_moved_detects_correct_direction_and_rejects_reverse_or_static() {
        let mon = MonitorRect { x: 0, y: 0, w: 320, h: 240, scale: 1.0 };
        // Synthesize a scrollable list with distinct textured rows (y=30..210)
        // surrounded by static header (y=0..30) and footer (y=210..240).
        let render = |scroll_offset: i32| -> image::RgbaImage {
            let mut img = image::RgbaImage::from_pixel(320, 240, image::Rgba([245, 245, 245, 255]));
            // Static header & footer
            for y in 0..30 {
                for x in 0..320 {
                    img.put_pixel(x, y, image::Rgba([40, 45, 55, 255]));
                }
            }
            for y in 210..240 {
                for x in 0..320 {
                    img.put_pixel(x, y, image::Rgba([40, 45, 55, 255]));
                }
            }
            // Non-periodic unique rows inside scroll pane
            for y in 30..210 {
                let content_y = y + scroll_offset;
                let item = content_y / 18;
                let in_item = content_y % 18;
                if (4..=12).contains(&in_item) {
                    let seed = ((item.wrapping_mul(73) + 19) & 0xff) as u32;
                    for x in 20..300 {
                        let hash = ((x as u32).wrapping_mul(31) ^ seed.wrapping_mul(17)) & 0x7;
                        if hash < 3 {
                            let r = (30 + (seed * 3) % 160) as u8;
                            let g = (40 + (seed * 7) % 150) as u8;
                            let b = (50 + (seed * 11) % 140) as u8;
                            img.put_pixel(x as u32, y as u32, image::Rgba([r, g, b, 255]));
                        }
                    }
                }
            }
            img
        };

        let before = render(0);
        let scrolled_down = render(36); // content moved UP by 36px -> Win32 dy < 0
        assert!(verify_scroll_moved(&before, &scrolled_down, &mon, 160, 120, -5));
        // Wrong direction (claimed UP when moved DOWN) must fail
        assert!(!verify_scroll_moved(&before, &scrolled_down, &mon, 160, 120, 5));
        // Unchanged screen must fail
        assert!(!verify_scroll_moved(&before, &before, &mon, 160, 120, -5));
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
