use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Listener, Manager,
};
use scheduler::ScheduledAlarm;
mod ai;
mod chat_agent;
mod providers;
mod subscription_bridge;
mod web_ai;
mod alarm_sound;
mod credentials;
pub mod hourglass;
mod media;
mod media_protocol;
mod portable_update;
pub mod recording;
mod scheduler;
mod timer;
pub mod storage;
pub mod stt;
pub mod sync;
pub mod vault;
pub mod translate;
pub mod screenshot;
pub mod live;
pub mod interview;
pub mod extensions;

/// Whether this build keeps its data beside the executable.
#[tauri::command]
async fn is_portable_build() -> Result<bool, String> {
    Ok(portable_update::is_portable())
}

/// Downloads, verifies and stages the portable update for this platform.
///
/// The URL is resolved here rather than passed in: the update source is
/// therefore always our own release manifest, and a compromised webview cannot
/// point the updater at an arbitrary binary. The artifact is verified against
/// the project's signing key before anything is written to disk.
#[tauri::command]
async fn portable_stage_update(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Emitter;

    #[derive(Clone, serde::Serialize)]
    struct ProgressPayload {
        downloaded: usize,
        total: usize,
        stage: String,
    }

    let _ = app.emit("update-progress", ProgressPayload {
        downloaded: 0,
        total: 100,
        stage: "manifest".into(),
    });

    let manifest = portable_update::fetch_manifest().await?;
    let entry = manifest
        .portable_entry()
        .ok_or_else(|| "this release has no portable build for this platform".to_string())?;

    let bytes = portable_update::download_with_progress(&entry.url, &app).await?;

    let _ = app.emit("update-progress", ProgressPayload {
        downloaded: bytes.len(),
        total: bytes.len(),
        stage: "verifying".into(),
    });

    portable_update::verify(&bytes, &entry.signature)?;

    let _ = app.emit("update-progress", ProgressPayload {
        downloaded: bytes.len(),
        total: bytes.len(),
        stage: "extracting".into(),
    });

    portable_update::stage(bytes)?;

    let _ = app.emit("update-progress", ProgressPayload {
        downloaded: 100,
        total: 100,
        stage: "ready".into(),
    });

    Ok(())
}

/// True when a staged update is waiting to be applied.
#[tauri::command]
async fn portable_update_ready() -> Result<bool, String> {
    Ok(portable_update::has_staged_update())
}

/// What a portable build found in the release manifest.
#[derive(serde::Serialize)]
pub struct PortableUpdateCheck {
    /// Empty when the running version is already the newest.
    version: String,
    notes: String,
    date: Option<String>,
    /// Set when an update exists: where to download it from.
    #[serde(skip_serializing_if = "Option::is_none")]
    url: Option<String>,
}

/// Checks our own release manifest for a newer portable build.
#[tauri::command]
async fn portable_check_update(app: tauri::AppHandle) -> Result<PortableUpdateCheck, String> {
    let current = app.package_info().version.to_string();
    let manifest = portable_update::fetch_manifest().await?;

    let latest = manifest.version.trim_start_matches('v').to_string();
    if !portable_update::is_newer(&latest, &current) {
        return Ok(PortableUpdateCheck {
            version: String::new(),
            notes: String::new(),
            date: None,
            url: None,
        });
    }

    let url = manifest
        .portable_entry()
        .map(|entry| entry.url)
        .ok_or_else(|| format!("release {latest} has no portable build for this platform"))?;

    Ok(PortableUpdateCheck {
        version: latest,
        notes: manifest.notes,
        date: manifest.pub_date,
        url: Some(url),
    })
}

/// Swaps in the staged binary and restarts, then exits this process.
#[tauri::command]
async fn portable_apply_update(app: tauri::AppHandle) -> Result<(), String> {
    portable_update::launch_swap_and_restart()?;
    app.exit(0);
    Ok(())
}

/// Asks the configured model for a completion.
///
/// Runs from the backend so any OpenAI-compatible endpoint works regardless of
/// the webview's CSP, and returns the failure reason instead of a canned reply.
#[tauri::command]
async fn ai_complete(
    base_url: String,
    model: String,
    messages: Vec<ai::ChatMessage>,
    api_key: Option<String>,
    plain: Option<bool>,
    provider_id: Option<String>,
) -> Result<ai::ChatOutcome, String> {
    if let Some(id) = provider_id {
        providers::validate_model(&model)?;
        let (base_url, key) = providers::resolve(&id)?;
        let outcome = ai::send_chat_completion(&base_url, &key, &model, messages, !plain.unwrap_or(false)).await;
        return Ok(outcome);
    }
    let key = api_key.filter(|k| !k.trim().is_empty()).or_else(credentials::get).unwrap_or_default();
    if plain.unwrap_or(false) {
        let mut system = String::new();
        let mut user = String::new();
        for msg in &messages {
            if msg.role == "system" {
                system.push_str(&msg.content);
            } else if msg.role == "user" {
                user.push_str(&msg.content);
            }
        }
        Ok(ai::complete_plain(&base_url, &key, &model, &system, &user).await)
    } else {
        Ok(ai::complete(&base_url, &key, &model, messages).await)
    }
}
/// Lists models available from the provider's `/models` endpoint.
#[tauri::command]
async fn ai_list_models(base_url: String, provider_id: Option<String>) -> Result<Vec<String>, String> {
    if let Some(id) = provider_id {
        let (url, key) = providers::resolve(&id)?;
        return ai::list_models(&url, &key).await.map_err(|_| "provider_catalog_unavailable".into());
    }
    ai::list_models(&base_url, &credentials::get().unwrap_or_default()).await
}
#[tauri::command]
async fn ai_probe_models(
    base_url: String,
    provider_id: Option<String>,
    models: Vec<String>,
    samples: Option<u32>,
) -> Result<Vec<ai::ModelLatency>, String> {
    let (url, key) = if let Some(id) = provider_id {
        providers::resolve(&id)?
    } else {
        (base_url, credentials::get().unwrap_or_default())
    };
    Ok(ai::probe_models(&url, &key, models, samples).await)
}


#[tauri::command]
async fn web_fetch_url(url: String) -> Result<serde_json::Value, String> {
    live::web::fetch_url(&url).await
}

/// Saves the API key to the OS credential store; an empty key clears it.
#[tauri::command]
async fn set_api_key(key: String) -> Result<(), String> {
    credentials::set(&key)
}

/// Whether a key is stored, without returning it to the webview.
#[tauri::command]
async fn has_api_key(provider_id: Option<String>) -> Result<bool, String> {
    match provider_id {
        Some(id) => providers::resolve(&id).map(|_| true),
        None => Ok(credentials::has()),
    }
}

/// Silences a ring started by the backend (window hidden or in the tray).
#[tauri::command]
async fn stop_alarm_sound(app: tauri::AppHandle) -> Result<(), String> {
    alarm_sound::stop();
    hourglass::stop_animation(&app);
    Ok(())
}

/// Id of the alarm still ringing, so a window opened late still shows the
/// takeover for an alarm that started while it was hidden.
#[tauri::command]
async fn ringing_alarm_id(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let id = alarm_sound::ringing_id();
    if id.is_some() {
        hourglass::start_animation(&app);
    }
    Ok(id)
}

/// Pushes the user's alarm audio preferences down to the backend.
#[tauri::command]
async fn set_alarm_audio_prefs(
    app: tauri::AppHandle,
    volume: Option<f32>,
    enabled: Option<bool>,
    profile: Option<String>,
    custom_path: Option<String>,
    #[allow(non_snake_case)]
    customPath: Option<String>,
) -> Result<(), String> {
    let custom = custom_path.or(customPath);
    alarm_sound::set_prefs_and_persist(&app, volume, enabled, profile, custom)?;
    let p = alarm_sound::get_prefs(Some(&app));
    scheduler::set_audio_prefs(p.volume, p.enabled);
    Ok(())
}

#[tauri::command]
async fn get_alarm_audio_prefs(app: tauri::AppHandle) -> Result<alarm_sound::AlarmAudioPrefs, String> {
    Ok(alarm_sound::get_prefs(Some(&app)))
}

#[tauri::command]
async fn list_alarm_sound_profiles() -> Result<Vec<alarm_sound::AlarmSoundProfileDesc>, String> {
    Ok(alarm_sound::list_profiles())
}

#[tauri::command]
async fn preview_alarm_sound(
    profile: Option<String>,
    custom_path: Option<String>,
    #[allow(non_snake_case)]
    customPath: Option<String>,
    volume: Option<f32>,
) -> Result<(), String> {
    let custom = custom_path.or(customPath);
    alarm_sound::preview(profile.as_deref(), custom.as_deref(), volume)
}

#[tauri::command]
async fn pick_alarm_sound_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Audio Files", &["mp3", "wav", "flac", "ogg", "m4a", "aac"])
        .pick_file(move |file_path| {
            let res = file_path.map(|p| p.to_string());
            let _ = tx.send(res);
        });
    rx.await.map_err(|e| format!("dialog cancelled or failed: {e}"))
}
#[tauri::command]
async fn set_companion_mode(app: tauri::AppHandle, open: bool) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let new_width = if open { 680.0 } else { 340.0 };
        let _ = win.set_size(tauri::LogicalSize::new(new_width, 480.0));
    }
    Ok(())
}

/// Shows or hides the compact always-on-top mini overlay.
#[tauri::command]
async fn toggle_mini_overlay(app: tauri::AppHandle, open: Option<bool>) -> Result<(), String> {
    const LABEL: &str = "mini-overlay";

    let should_close = match open {
        Some(true) => false,
        Some(false) => true,
        None => app.get_webview_window(LABEL).is_some(),
    };

    if should_close {
        if let Some(win) = app.get_webview_window(LABEL) {
            let _ = win.close();
        }
        return Ok(());
    }

    if let Some(win) = app.get_webview_window(LABEL) {
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    // Anchor bottom-right of the primary monitor so it never covers the main dial.
    let (x, y) = if let Some(main) = app.get_webview_window("main") {
        match (main.primary_monitor(), main.outer_position()) {
            (Ok(Some(monitor)), Ok(_)) => {
                let size = monitor.size();
                let scale = monitor.scale_factor();
                let logical_w = size.width as f64 / scale;
                let logical_h = size.height as f64 / scale;
                (logical_w - 220.0, logical_h - 120.0)
            }
            _ => (40.0, 40.0),
        }
    } else {
        (40.0, 40.0)
    };

    apply_cdp_args(tauri::WebviewWindowBuilder::new(
        &app,
        LABEL,
        tauri::WebviewUrl::App("index.html?window=mini-overlay".into()),
    ))
    .title("Tempo — Мини")
    .inner_size(200.0, 100.0)
    .position(x, y)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .build()
    .map_err(|e| format!("Failed to create mini overlay: {e}"))?;

    Ok(())
}

/// Logical size of the bounded STT overlay window: the widest card the page
/// draws (460px live panel) plus the stage padding, and panel+pill+padding.
/// The window is only this big — never fullscreen — so even before the Win32
/// region below is applied it cannot cover or eat hits from the desktop.
pub const STT_OVERLAY_WIN_W: f64 = 492.0;
pub const STT_OVERLAY_WIN_H: f64 = 176.0;

/// Pure anchor math for the bounded overlay: centred horizontally on the
/// monitor work area `(x, y, w, h)`, `margin` from its bottom (or top)
/// edge. Physical px.
fn overlay_anchor(
    work: (i32, i32, i32, i32),
    win: (i32, i32),
    top: bool,
    margin: i32,
) -> (i32, i32) {
    let (work_x, work_y, work_w, work_h) = work;
    let (win_w, win_h) = win;
    let x = work_x + ((work_w - win_w) / 2).max(0);
    let y = if top {
        work_y + margin
    } else {
        work_y + (work_h - win_h - margin).max(0)
    };
    (x, y)
}

/// Pure bounds math for the Win32 hit region: logical CSS px from the page
/// (`getBoundingClientRect` of the card) scaled to physical px, rejecting
/// empty/non-finite rects (jsdom reports zeros) so a bogus region can never
/// be applied. Returns `(x, y, x2, y2)` for `CreateRoundRectRgn`.
fn overlay_region_geom(x: f64, y: f64, w: f64, h: f64, scale: f64) -> Option<(i32, i32, i32, i32)> {
    if ![x, y, w, h, scale].iter().all(|v| v.is_finite()) || w <= 0.0 || h <= 0.0 || scale <= 0.0 {
        return None;
    }
    let s = |v: f64| (v * scale).round() as i32;
    let (x1, y1, x2, y2) = (s(x), s(y), s(x + w), s(y + h));
    if x2 > x1 && y2 > y1 {
        Some((x1, y1, x2, y2))
    } else {
        None
    }
}

/// Builds the dictation overlay window: bounded (never fullscreen — a
/// fullscreen topmost surface eats every desktop click and its WebView
/// context menu pops over other apps), hidden at build so first paint
/// replaces the bare titled window instead of flashing the white
/// "Tempo STT" strip, and NEVER focused (focusing steals the caret and the
/// paste lands in the overlay instead of the text field). The visible hit
/// area is further clipped to the painted card by `set_overlay_region`;
/// the window stays realised between dictations so WebView2 stays alive.
pub fn open_stt_overlay(app: &tauri::AppHandle) -> Result<(), String> {
    if app.get_webview_window(stt::OVERLAY_LABEL).is_some() {
        return Ok(());
    }
    build_bounded_stt_overlay(app)?;
    if let Some(window) = app.get_webview_window(stt::OVERLAY_LABEL) {
        configure_overlay_window_win32(&window);
    }
    Ok(())
}

/// Builds the hidden bounded STT overlay window (see `open_stt_overlay`).
/// Matches Handy's Windows overlay flags (`focusable(false)`, non-resizable,
/// non-maximizable/minimizable/closable, empty title) so `tao` never allocates
/// caption chrome or steals focus.
fn build_bounded_stt_overlay(app: &tauri::AppHandle) -> Result<tauri::WebviewWindow, String> {
    apply_cdp_args(tauri::WebviewWindowBuilder::new(
        app,
        stt::OVERLAY_LABEL,
        tauri::WebviewUrl::App("index.html?window=stt-overlay".into()),
    ))
    .title("")
    .inner_size(STT_OVERLAY_WIN_W, STT_OVERLAY_WIN_H)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .closable(false)
    .decorations(false)
    .transparent(true)
    .background_color(tauri::window::Color(0, 0, 0, 0))
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .focusable(false)
    .visible(false)
    .focused(false)
    .build()
    .map_err(|e| format!("Failed to create STT overlay: {e}"))
}

/// Centres the bounded overlay on the monitor under the cursor (primary as
/// fallback), at the bottom or top of its work area per the user setting.
/// Returns the TARGET monitor's scale factor (the caller uses it for the
/// region geometry — the window's own scale still describes the old
/// monitor until the move lands). Callers place only on reveal, never on
/// per-update transcript growth, so the window cannot chase the cursor.
pub fn place_stt_overlay(window: &tauri::WebviewWindow, top: bool) -> f64 {
    let monitor = window
        .cursor_position()
        .ok()
        .and_then(|cursor| {
            window.available_monitors().ok().and_then(|monitors| {
                monitors.into_iter().find(|m| {
                    let p = m.position();
                    let s = m.size();
                    cursor.x >= p.x as f64
                        && cursor.x < (p.x + s.width as i32) as f64
                        && cursor.y >= p.y as f64
                        && cursor.y < (p.y + s.height as i32) as f64
                })
            })
        })
        .or_else(|| window.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return window.scale_factor().unwrap_or(1.0);
    };
    let scale = monitor.scale_factor();
    let win_w = (STT_OVERLAY_WIN_W * scale).round() as i32;
    let win_h = (STT_OVERLAY_WIN_H * scale).round() as i32;
    let margin = (12.0 * scale).round() as i32;
    let area = monitor.work_area();
    let (x, y) = overlay_anchor(
        (
            area.position.x,
            area.position.y,
            area.size.width as i32,
            area.size.height as i32,
        ),
        (win_w, win_h),
        top,
        margin,
    );
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    scale
}

/// Validates the overlay card geometry before reveal.
///
/// NOTE: On Windows 10/11, calling Win32 `SetWindowRgn` on a transparent
/// WebView2 window disables DWM composition and makes Windows paint a pale-blue
/// legacy "Windows Basic" caption strip (`Tempo STT`). We therefore keep the
/// window tightly bounded without `SetWindowRgn` so DWM alpha stays intact,
/// while still rejecting empty/non-finite rects before showing.
pub fn set_overlay_region(
    _window: &tauri::WebviewWindow,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    scale: f64,
) -> bool {
    overlay_region_geom(x, y, w, h, scale).is_some()
}

/// No-op now that `SetWindowRgn` is never applied (see `set_overlay_region`).
pub fn clear_overlay_region(_window: &tauri::WebviewWindow) {}

/// Pure style transform: strip every caption/border bit, ensure `WS_POPUP`.
fn frameless_overlay_style(style: i32) -> i32 {
    // WS_CAPTION | WS_THICKFRAME | WS_BORDER | WS_DLGFRAME | WS_SYSMENU |
    // WS_MINIMIZEBOX | WS_MAXIMIZEBOX
    const STRIP: i32 = 0x00C0_0000 | 0x0004_0000 | 0x0080_0000 | 0x0040_0000
        | 0x0008_0000 | 0x0002_0000 | 0x0001_0000;
    (style & !STRIP) | i32::MIN // WS_POPUP
}

/// Pure exstyle transform: `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TOPMOST`,
/// stripping `WS_EX_APPWINDOW` so the overlay never behaves as an app window.
fn overlay_exstyle(style: i32) -> i32 {
    (style & !0x0004_0000) | 0x0800_0000 | 0x0080 | 0x0008
}

/// Interactive floating overlay exstyle: `WS_EX_TOOLWINDOW | WS_EX_TOPMOST`
/// without `WS_EX_NOACTIVATE` so clicking and typing into the Live HUD works,
/// while still staying out of Alt-Tab and the taskbar.
fn interactive_overlay_exstyle(style: i32) -> i32 {
    (style & !0x0004_0000) | 0x0080 | 0x0008
}

/// Pure Win32 non-client message filter used by our overlay subclass so
/// `DefWindowProcW` can NEVER allocate or paint the legacy pale-blue Windows Basic
/// caption strip behind transparent WebView2 pixels.
/// - `WM_NCCALCSIZE (0x0083)` -> `Some(0)`: 0px non-client area on all edges.
/// - `WM_NCPAINT (0x0085)` -> `Some(0)`: suppress all legacy GDI NC painting.
/// - `WM_NCACTIVATE (0x0086)` -> `Some(1)`: suppress NC caption repaint on focus change.
fn swallow_overlay_nc_message(msg: u32) -> Option<isize> {
    match msg {
        0x0083 => Some(0), // WM_NCCALCSIZE
        0x0085 => Some(0), // WM_NCPAINT
        0x0086 => Some(1), // WM_NCACTIVATE
        _ => None,
    }
}
#[cfg(windows)]
static OVERLAY_ORIG_WNDPROCS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<isize, isize>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

#[cfg(windows)]
unsafe extern "system" fn overlay_frameless_wndproc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: usize,
    lparam: isize,
) -> isize {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{PatBlt, BLACKNESS, HDC};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CallWindowProcW, DefWindowProcW, GetClientRect, WM_ERASEBKGND, WM_NCDESTROY,
    };

    if let Some(handled) = swallow_overlay_nc_message(msg) {
        return handled;
    }
    if msg == WM_ERASEBKGND {
        let hdc = wparam as HDC;
        if !hdc.is_null() {
            let mut rc: RECT = std::mem::zeroed();
            if GetClientRect(hwnd, &mut rc) != 0 {
                PatBlt(
                    hdc,
                    0,
                    0,
                    rc.right - rc.left,
                    rc.bottom - rc.top,
                    BLACKNESS,
                );
            }
        }
        return 1;
    }

    let key = hwnd as isize;
    let orig = if msg == WM_NCDESTROY {
        OVERLAY_ORIG_WNDPROCS
            .lock()
            .ok()
            .and_then(|mut map| map.remove(&key))
    } else {
        OVERLAY_ORIG_WNDPROCS
            .lock()
            .ok()
            .and_then(|map| map.get(&key).copied())
    };

    if let Some(proc_ptr) = orig.filter(|&p| p != 0) {
        let orig_fn: unsafe extern "system" fn(
            windows_sys::Win32::Foundation::HWND,
            u32,
            usize,
            isize,
        ) -> isize = std::mem::transmute(proc_ptr);
        CallWindowProcW(Some(orig_fn), hwnd, msg, wparam, lparam)
    } else {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }
}

#[cfg(windows)]
fn install_overlay_frameless_subclass(hwnd: windows_sys::Win32::Foundation::HWND) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowLongPtrW, GWLP_WNDPROC};

    let key = hwnd as isize;
    let Ok(mut map) = OVERLAY_ORIG_WNDPROCS.lock() else {
        return;
    };
    if map.contains_key(&key) {
        return;
    }
    let new_proc = overlay_frameless_wndproc as *const () as usize as isize;
    let prev = unsafe { SetWindowLongPtrW(hwnd, GWLP_WNDPROC, new_proc) };
    if prev != 0 && prev != new_proc {
        map.insert(key, prev);
    }
}

#[cfg(windows)]
fn configure_dwm_transparent_overlay_win32(hwnd: windows_sys::Win32::Foundation::HWND) {
    #[repr(C)]
    struct Margins {
        cx_left_width: i32,
        cx_right_width: i32,
        cy_top_height: i32,
        cy_bottom_height: i32,
    }
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: windows_sys::Win32::Foundation::HWND,
            dw_attribute: u32,
            pv_attribute: *const core::ffi::c_void,
            cb_attribute: u32,
        ) -> i32;
        fn DwmExtendFrameIntoClientArea(
            hwnd: windows_sys::Win32::Foundation::HWND,
            p_mar_inset: *const Margins,
        ) -> i32;
    }
    // Keep DWM active (never DWMNCRP_DISABLED which falls back to legacy GDI Basic
    // painting) with DONOTROUND, BORDER_COLOR = NONE, and full-sheet glass margins (-1).
    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_DONOTROUND: u32 = 1;
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;
    unsafe {
        let corner: u32 = DWMWCP_DONOTROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            (&corner as *const u32).cast(),
            core::mem::size_of::<u32>() as u32,
        );
        let border_none: u32 = DWMWA_COLOR_NONE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            (&border_none as *const u32).cast(),
            core::mem::size_of::<u32>() as u32,
        );
        let margins = Margins {
            cx_left_width: -1,
            cx_right_width: -1,
            cy_top_height: -1,
            cy_bottom_height: -1,
        };
        let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
    }
}

static OVERLAY_CAPTURE_EXCLUDED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn overlay_capture_excluded() -> bool {
    OVERLAY_CAPTURE_EXCLUDED.load(std::sync::atomic::Ordering::SeqCst)
}

/// Applies the overlay screenshot/invisibility stance to one HWND. Disabled by
/// default so OS screenshots capture the widget; enabled only by explicit
/// user opt-in (`overlayInvisibleToCapture`).
#[cfg(windows)]
fn apply_overlay_capture_affinity(
    hwnd: windows_sys::Win32::Foundation::HWND,
    excluded: bool,
) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE,
    };
    const WDA_NONE: u32 = 0;
    let affinity = if excluded { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE };
    unsafe {
        let _ = SetWindowDisplayAffinity(hwnd, affinity);
    }
}

#[cfg(windows)]
fn sync_overlay_capture_affinity(hwnd: windows_sys::Win32::Foundation::HWND) {
    apply_overlay_capture_affinity(hwnd, overlay_capture_excluded());
}

/// Toggles capture exclusion for all Tempo overlay windows (`live-hud`,
/// `live-annotate`, `live-captions`, `stt-overlay`). Default `false` keeps
/// them visible in screenshots and in the app's own screen capture.
pub fn set_overlay_capture_exclusion(app: &tauri::AppHandle, enabled: bool) {
    OVERLAY_CAPTURE_EXCLUDED.store(enabled, std::sync::atomic::Ordering::SeqCst);
    #[cfg(windows)]
    {
        for label in ["live-hud", "live-annotate", "live-captions", "stt-overlay"] {
            if let Some(win) = app.get_webview_window(label) {
                if let Ok(hwnd) = win.hwnd() {
                    apply_overlay_capture_affinity(
                        hwnd.0 as windows_sys::Win32::Foundation::HWND,
                        enabled,
                    );
                }
            }
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(windows)]
fn apply_overlay_win32_chrome(window: &tauri::WebviewWindow, interactive: bool) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::Graphics::Gdi::{
        RedrawWindow, RDW_ALLCHILDREN, RDW_ERASE, RDW_FRAME, RDW_INVALIDATE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, HWND_TOPMOST,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0 as HWND;
    install_overlay_frameless_subclass(hwnd);
    unsafe {
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as i32;
        let next = frameless_overlay_style(style);
        if next != style {
            SetWindowLongPtrW(hwnd, GWL_STYLE, next as isize);
        }
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as i32;
        let next_ex = if interactive {
            interactive_overlay_exstyle(ex)
        } else {
            overlay_exstyle(ex)
        };
        if next_ex != ex {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, next_ex as isize);
        }
        configure_dwm_transparent_overlay_win32(hwnd);
        sync_overlay_capture_affinity(hwnd);
        let _ = SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
        let _ = RedrawWindow(
            hwnd,
            std::ptr::null(),
            std::ptr::null_mut(),
            RDW_ERASE | RDW_INVALIDATE | RDW_FRAME | RDW_ALLCHILDREN,
        );
    }
}

/// One-time Win32 setup for non-activating overlays (`stt-overlay`, `live-captions`, `live-annotate`).
#[cfg(windows)]
pub fn configure_overlay_window_win32(window: &tauri::WebviewWindow) {
    apply_overlay_win32_chrome(window, false);
}

#[cfg(not(windows))]
pub fn configure_overlay_window_win32(_window: &tauri::WebviewWindow) {}

/// One-time Win32 setup for interactive floating overlays (`live-hud`, `mini-overlay`):
/// strips all caption/border chrome and installs the NC-swallow subclass while keeping
/// keyboard/mouse focusability intact.
#[cfg(windows)]
pub fn configure_interactive_overlay_win32(window: &tauri::WebviewWindow) {
    apply_overlay_win32_chrome(window, true);
}

#[cfg(not(windows))]
pub fn configure_interactive_overlay_win32(_window: &tauri::WebviewWindow) {}

/// Real Win32 visibility check (never relies on `tao`'s cached WindowFlags).
pub fn is_overlay_visible_native(window: &tauri::WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible;
        window
            .hwnd()
            .map(|h| unsafe { IsWindowVisible(h.0 as HWND) != 0 })
            .unwrap_or(false)
    }
    #[cfg(not(windows))]
    {
        window.is_visible().unwrap_or(false)
    }
}

/// Reveal without activation: `SW_SHOWNOACTIVATE` + `SetWindowPos` with
/// `SWP_NOACTIVATE | SWP_SHOWWINDOW`. Never steals focus, never mutates
/// `tao`'s `WindowFlags` (which would re-apply `WS_CAPTION`).
pub fn show_overlay_no_activate(window: &tauri::WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetWindowLongPtrW, SetWindowLongPtrW, SetWindowPos, ShowWindow, GWL_STYLE,
            HWND_TOPMOST, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
            SWP_SHOWWINDOW, SW_SHOWNOACTIVATE,
        };
        let hwnd = window.hwnd().map_err(|e| e.to_string())?;
        let hwnd = hwnd.0 as HWND;
        unsafe {
            // Guard against any style drift back to WS_CAPTION / DWM border before showing.
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as i32;
            let next = frameless_overlay_style(style);
            if next != style {
                SetWindowLongPtrW(hwnd, GWL_STYLE, next as isize);
                let _ = SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
                );
            }
            configure_dwm_transparent_overlay_win32(hwnd);
            sync_overlay_capture_affinity(hwnd);
            ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        window.show().map_err(|e| e.to_string())
    }
}

/// Unconditional native hide paired with `show_overlay_no_activate`.
///
/// Why not `window.hide()`? `show_overlay_no_activate` reveals via Win32
/// `ShowWindow(SW_SHOWNOACTIVATE)` without setting `tao`'s cached
/// `WindowFlags::VISIBLE`, so `tao`'s `window.hide()` saw `old == new`
/// (`false == false`) and returned early WITHOUT ever calling `SW_HIDE`,
/// leaving the overlay stuck visible forever. Calling `ShowWindow(SW_HIDE)`
/// directly guarantees the HWND always hides.
pub fn hide_overlay_no_activate(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                ShowWindow(hwnd.0 as HWND, SW_HIDE);
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window.hide();
    }
}

fn open_fullscreen_overlay(
    app: &tauri::AppHandle,
    label: &str,
    url: &str,
    title: &str,
) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    let window = build_fullscreen_overlay(app, label, url, title)?;
    // Revealed right after build: screenshot/OCR are interactive and need focus,
    // unlike the STT overlay which stays hidden until `show_overlay` wakes it.
    let _ = window.show();
    let _ = window.set_focus();

    Ok(())
}

/// Builds a hidden fullscreen overlay window; the caller decides when to show it.
fn build_fullscreen_overlay(
    app: &tauri::AppHandle,
    label: &str,
    url: &str,
    title: &str,
) -> Result<tauri::WebviewWindow, String> {
    apply_cdp_args(tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App(url.into())))
        .title(title)
        .fullscreen(true)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .visible(false)
        .focused(false)
        .build()
        .map_err(|e| format!("Failed to create {label} overlay: {e}"))
}
pub(crate) fn open_screenshot_overlay(app: &tauri::AppHandle) -> Result<(), String> {
    use tauri::Emitter;
    open_fullscreen_overlay(
        app,
        "screenshot-overlay",
        "index.html?window=screenshot",
        "Tempo — Screenshot",
    )?;
    let _ = app.emit("tempo://screenshot/reset", ());
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TrayLabels {
    show: &'static str,
    hide: &'static str,
    live_hud: &'static str,
    screenshot: &'static str,
    copy_last: &'static str,
    hotkeys: &'static str,
    quit: &'static str,
    tooltip: &'static str,
}

fn tray_labels(lang: &str) -> TrayLabels {
    if lang.trim().eq_ignore_ascii_case("en") {
        TrayLabels {
            show: "Show Tempo",
            hide: "Hide to tray",
            live_hud: "Live widget: show/hide",
            screenshot: "Take screenshot",
            copy_last: "Copy last transcript",
            hotkeys: "Global hotkeys: on/off",
            quit: "Quit",
            tooltip: "Tempo — Smart Workspace",
        }
    } else {
        TrayLabels {
            show: "Показать Tempo",
            hide: "Скрыть в трей",
            live_hud: "Live-виджет: показать/скрыть",
            screenshot: "Снимок экрана",
            copy_last: "Скопировать последний текст",
            hotkeys: "Горячие клавиши: вкл/выкл",
            quit: "Выход",
            tooltip: "Tempo — Умный таймер",
        }
    }
}

fn saved_app_lang(app: &tauri::AppHandle) -> String {
    crate::storage::with_db(app, |conn| {
        let lang = crate::storage::repo::pref_get(conn, "tempo_lang")?
            .or_else(|| crate::storage::repo::pref_get(conn, "alarmer_lang").ok().flatten())
            .unwrap_or_else(|| "ru".to_string());
        Ok(lang)
    })
    .unwrap_or_else(|_| "ru".to_string())
    .trim_matches('"')
    .to_ascii_lowercase()
}

fn build_tray_menu(app: &tauri::AppHandle, lang: &str) -> tauri::Result<Menu<tauri::Wry>> {
    let l = tray_labels(lang);
    let show_i = MenuItem::with_id(app, "show", l.show, true, None::<&str>)?;
    let hide_i = MenuItem::with_id(app, "hide", l.hide, true, None::<&str>)?;
    let hud_i = MenuItem::with_id(app, "live_hud", l.live_hud, true, None::<&str>)?;
    let shot_i = MenuItem::with_id(app, "screenshot", l.screenshot, true, None::<&str>)?;
    let copy_i = MenuItem::with_id(app, "copy_last", l.copy_last, true, None::<&str>)?;
    let hotkeys_i = MenuItem::with_id(app, "hotkeys", l.hotkeys, true, None::<&str>)?;
    let quit_i = MenuItem::with_id(app, "quit", l.quit, true, None::<&str>)?;
    Menu::with_items(app, &[&show_i, &hide_i, &hud_i, &shot_i, &copy_i, &hotkeys_i, &quit_i])
}

#[tauri::command]
fn set_tray_language(app: tauri::AppHandle, lang: String) -> Result<(), String> {
    let menu = build_tray_menu(&app, &lang).map_err(|e| format!("failed to build tray menu: {e}"))?;
    let tooltip = tray_labels(&lang).tooltip;
    if let Some(tray) = app.tray_by_id(hourglass::TRAY_ID) {
        tray.set_menu(Some(menu))
            .map_err(|e| format!("failed to update tray menu: {e}"))?;
        let _ = tray.set_tooltip(Some(tooltip));
    }
    Ok(())
}

fn resolve_translate_endpoint(app: &tauri::AppHandle) -> translate::Endpoint {
    let base_url = crate::storage::with_db(app, |conn| {
        let u = crate::storage::repo::pref_get(conn, "tempo_ai_base_url")?
            .or_else(|| crate::storage::repo::pref_get(conn, "alarmer_ai_base_url").ok().flatten())
            .unwrap_or_else(|| "https://api.openai.com/v1".to_string());
        Ok(u)
    })
    .unwrap_or_else(|_| "https://api.openai.com/v1".to_string());

    let model = crate::storage::with_db(app, |conn| {
        let m = crate::storage::repo::pref_get(conn, "tempo_ai_model")?
            .or_else(|| crate::storage::repo::pref_get(conn, "alarmer_ai_model").ok().flatten())
            .unwrap_or_else(|| "gpt-4o-mini".to_string());
        Ok(m)
    })
    .unwrap_or_else(|_| "gpt-4o-mini".to_string());

    let api_key = credentials::get().unwrap_or_default();
    translate::Endpoint {
        base_url,
        model,
        api_key,
    }
}

fn resolve_translate_provider_options(
    app: &tauri::AppHandle,
    provider_arg: Option<String>,
) -> translate::ProviderOptions {
    let provider_str = provider_arg.or_else(|| {
        crate::storage::with_db(app, |conn| {
            crate::storage::repo::pref_get(conn, "tempo_translate_provider")
        })
        .ok()
        .flatten()
        .map(|s| s.trim_matches('"').to_string())
        .filter(|s| !s.is_empty())
    });
    let provider = translate::TranslateProvider::parse(provider_str.as_deref());
    let key_id = match provider {
        translate::TranslateProvider::DeepL => Some("provider-deepl"),
        translate::TranslateProvider::Yandex => Some("provider-yandex"),
        translate::TranslateProvider::Libre => Some("provider-libre"),
        _ => None,
    };
    let api_key = key_id.and_then(credentials::translate_key_get);
    let custom_url = if provider == translate::TranslateProvider::Libre {
        crate::storage::with_db(app, |conn| {
            crate::storage::repo::pref_get(conn, "tempo_translate_libre_url")
        })
        .ok()
        .flatten()
        .map(|s| s.trim_matches('"').trim().to_string())
        .filter(|s| !s.is_empty())
    } else {
        None
    };
    translate::ProviderOptions {
        provider,
        api_key,
        custom_url,
    }
}

#[tauri::command]
async fn translate_text(
    app: tauri::AppHandle,
    text: String,
    source: String,
    target: String,
    provider: Option<String>,
) -> Result<translate::TranslateResponse, String> {
    let endpoint = resolve_translate_endpoint(&app);
    let opts = resolve_translate_provider_options(&app, provider);
    let req = translate::TranslateRequest {
        text,
        source,
        target,
    };
    translate::translate_with_provider(req, &endpoint, &opts)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn translate_back(
    app: tauri::AppHandle,
    text: String,
    source: String,
    target: String,
    provider: Option<String>,
) -> Result<translate::TranslateResponse, String> {
    if source.trim().eq_ignore_ascii_case("auto") {
        return Err("model: cannot reverse translation when source is auto".to_string());
    }
    let endpoint = resolve_translate_endpoint(&app);
    let opts = resolve_translate_provider_options(&app, provider);
    let req = translate::TranslateRequest {
        text,
        source: target,
        target: source,
    };
    translate::translate_with_provider(req, &endpoint, &opts)
        .await
        .map_err(|e| e.to_string())
}


#[tauri::command]
async fn translate_key_set(id: String, key: String) -> Result<(), String> {
    credentials::translate_key_set(&id, &key)
}

#[tauri::command]
async fn translate_key_has(id: String) -> Result<bool, String> {
    credentials::validate_key_id(&id)?;
    Ok(credentials::translate_key_has(&id))
}

#[tauri::command]
async fn translate_key_get(id: String) -> Result<Option<String>, String> {
    credentials::validate_key_id(&id)?;
    Ok(credentials::translate_key_get(&id))
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DefineTermResponse {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wiktionary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wikipedia: Option<String>,
    pub images: Vec<translate::reference::RefImage>,
}

#[tauri::command]
async fn define_term(
    term: String,
    lang: Option<String>,
) -> Result<DefineTermResponse, String> {
    let clean_term = term.trim();
    if clean_term.is_empty() {
        return Err("empty: term is empty".to_string());
    }
    let eff_lang = lang.as_deref().unwrap_or("en");

    let (def_res, images_res) = tokio::join!(
        translate::reference::define(clean_term, eff_lang),
        translate::reference::commons_images(clean_term),
    );

    let (wiktionary, wikipedia) = match def_res {
        Ok(d) => (d.wiktionary, d.wikipedia),
        Err(e) => {
            if images_res.is_err() {
                return Err(e.to_string());
            }
            (None, None)
        }
    };

    let images = images_res.unwrap_or_default();

    Ok(DefineTermResponse {
        wiktionary,
        wikipedia,
        images,
    })
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct GlossaryLookupResponse {
    pub meaning: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct GlossaryConfigPref {
    pub path: String,
    #[serde(default)]
    pub term_col: usize,
    #[serde(default = "default_glossary_def_col")]
    pub def_col: usize,
}

fn default_glossary_def_col() -> usize {
    1
}

#[tauri::command]
async fn glossary_lookup(
    app: tauri::AppHandle,
    term: String,
    path: Option<String>,
    term_col: Option<usize>,
    def_col: Option<usize>,
) -> Result<GlossaryLookupResponse, String> {
    let clean_term = term.trim();
    if clean_term.is_empty() {
        return Ok(GlossaryLookupResponse { meaning: None });
    }

    let (csv_path, t_col, d_col) = if let Some(p) = path {
        (p, term_col.unwrap_or(0), def_col.unwrap_or(1))
    } else {
        let pref_val = crate::storage::with_db(&app, |conn| {
            crate::storage::repo::pref_get(conn, "tempo_translate_glossary")
        })
        .ok()
        .flatten();

        if let Some(raw_json) = pref_val {
            if let Ok(cfg) = serde_json::from_str::<GlossaryConfigPref>(&raw_json) {
                (cfg.path, term_col.unwrap_or(cfg.term_col), def_col.unwrap_or(cfg.def_col))
            } else {
                return Ok(GlossaryLookupResponse { meaning: None });
            }
        } else {
            return Ok(GlossaryLookupResponse { meaning: None });
        }
    };

    let meaning = translate::reference::glossary_lookup(&csv_path, t_col, d_col, clean_term);
    Ok(GlossaryLookupResponse { meaning })
}

#[tauri::command]
async fn translate_summarize(
    app: tauri::AppHandle,
    text: String,
    length: String,
) -> Result<translate::TranslateAiResponse, String> {
    let endpoint = resolve_translate_endpoint(&app);
    let summarized = translate::summarize(&text, &length, &endpoint)
        .await
        .map_err(|e| e.to_string())?;
    Ok(translate::TranslateAiResponse { text: summarized })
}

#[tauri::command]
async fn translate_rewrite(
    app: tauri::AppHandle,
    text: String,
    style: String,
) -> Result<translate::TranslateAiResponse, String> {
    let endpoint = resolve_translate_endpoint(&app);
    let rewritten = translate::rewrite(&text, &style, &endpoint)
        .await
        .map_err(|e| e.to_string())?;
    Ok(translate::TranslateAiResponse { text: rewritten })
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TranslateDocResponse {
    pub job_id: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DocProgressPayload {
    pub job_id: String,
    pub done: usize,
    pub total: usize,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct DocDonePayload {
    pub job_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
static DOC_JOBS: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<std::sync::atomic::AtomicBool>>>,
> = std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));
#[tauri::command]
async fn translate_document(
    app: tauri::AppHandle,
    path: String,
    source: String,
    target: String,
    provider: Option<String>,
) -> Result<TranslateDocResponse, String> {
    use tauri::Emitter;

    let cancel_flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let job_id = uuid::Uuid::new_v4().to_string();

    {
        let mut jobs = DOC_JOBS.lock().unwrap_or_else(|e| e.into_inner());
        if jobs.len() >= 4 {
            return Err("model: too many jobs".to_string());
        }
        jobs.insert(job_id.clone(), cancel_flag.clone());
    }

    let endpoint = resolve_translate_endpoint(&app);
    let provider_opts = resolve_translate_provider_options(&app, provider);
    let app_clone = app.clone();
    let job_id_clone = job_id.clone();
    let cancel_flag_clone = cancel_flag.clone();

    tokio::spawn(async move {
        let app_prog = app_clone.clone();
        let jid = job_id_clone.clone();
        let job = translate::docs::JobHandle::with_progress(
            jid.clone(),
            cancel_flag_clone,
            move |done, total| {
                let _ = app_prog.emit(
                    "translate-doc-progress",
                    DocProgressPayload {
                        job_id: jid.clone(),
                        done,
                        total,
                    },
                );
            },
        );

        let res = translate::docs::translate_document_with_provider(
            &path,
            &source,
            &target,
            job,
            &endpoint,
            &provider_opts,
        )
        .await;

        {
            let mut jobs = DOC_JOBS.lock().unwrap_or_else(|e| e.into_inner());
            jobs.remove(&job_id_clone);
        }

        match res {
            Ok(out_path) => {
                let _ = app_clone.emit(
                    "translate-doc-done",
                    DocDonePayload {
                        job_id: job_id_clone,
                        path: Some(out_path),
                        error: None,
                    },
                );
            }
            Err(translate::docs::DocError::Cancelled) => {
                let _ = app_clone.emit(
                    "translate-doc-done",
                    DocDonePayload {
                        job_id: job_id_clone,
                        path: None,
                        error: Some("cancelled: job was cancelled".to_string()),
                    },
                );
            }
            Err(e) => {
                let _ = app_clone.emit(
                    "translate-doc-done",
                    DocDonePayload {
                        job_id: job_id_clone,
                        path: None,
                        error: Some(e.to_string()),
                    },
                );
            }
        }
    });

    Ok(TranslateDocResponse { job_id })
}

#[tauri::command]
async fn translate_doc_cancel(job_id: String) -> Result<(), String> {
    let jobs = DOC_JOBS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(flag) = jobs.get(&job_id) {
        flag.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    Ok(())
}

#[tauri::command]
async fn pick_document_file(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Documents", &["txt", "md", "srt", "vtt", "docx"])
        .pick_file(move |file_path| {
            let path_str = file_path.map(|p| p.to_string());
            let _ = tx.send(path_str);
        });
    rx.await.map_err(|e| format!("dialog cancelled or failed: {e}"))
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn focus_main_window(
    app: tauri::AppHandle,
    tab: Option<String>,
    maximize: Option<bool>,
) -> Result<(), String> {
    use tauri::Emitter;
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        if maximize == Some(true) {
            let _ = win.maximize();
        }
        let _ = win.set_focus();
    }
    if let Some(target_tab) = tab {
        let _ = app.emit("tempo://focus-tab", serde_json::json!({ "tab": target_tab }));
    }
    Ok(())
}

#[tauri::command]
fn open_local_path(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("file not found: {path}"));
    }
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| format!("failed to open file: {e}"))
}

#[tauri::command]
fn reveal_local_path(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("file not found: {path}"));
    }
    app.opener()
        .reveal_item_in_dir(p)
        .map_err(|e| format!("failed to reveal file: {e}"))
}

#[tauri::command]
fn read_document_preview(path: String, max_chars: Option<usize>) -> Result<String, String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err(format!("file not found: {path}"));
    }
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "txt" | "md" | "srt" | "vtt") {
        return Ok(String::new());
    }
    let content = std::fs::read_to_string(p)
        .map_err(|e| format!("failed to read preview: {e}"))?;
    let limit = max_chars.unwrap_or(12000).min(100_000);
    if content.chars().count() <= limit {
        Ok(content)
    } else {
        let mut truncated: String = content.chars().take(limit).collect();
        truncated.push_str("\n…");
        Ok(truncated)
    }
}

/// Global-hotkey kill-switch (R03). Absent pref means enabled.
fn global_hotkeys_enabled(app: &tauri::AppHandle) -> bool {
    crate::storage::with_db(app, |conn| crate::storage::repo::pref_get(conn, "tempo_global_hotkeys_enabled"))
        .ok()
        .flatten()
        .map(|raw| {
            let t = raw.trim_matches('"').trim().to_ascii_lowercase();
            !matches!(t.as_str(), "false" | "0" | "off" | "no")
        })
        .unwrap_or(true)
}

const PREF_LIVE_INVOKE_HOTKEY: &str = "tempo_live_invoke_hotkey";

static LIVE_INVOKE_SHORTCUT: std::sync::Mutex<Option<tauri_plugin_global_shortcut::Shortcut>> =
    std::sync::Mutex::new(None);

fn read_saved_live_invoke_hotkey(app: &tauri::AppHandle) -> String {
    crate::storage::with_db(app, |conn| {
        crate::storage::repo::pref_get(conn, PREF_LIVE_INVOKE_HOTKEY)
    })
    .ok()
    .flatten()
    .map(|raw| {
        serde_json::from_str::<String>(&raw)
            .unwrap_or(raw)
            .trim()
            .to_string()
    })
    .unwrap_or_default()
}

fn unregister_live_invoke_hotkey(app: &tauri::AppHandle) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    if let Ok(mut guard) = LIVE_INVOKE_SHORTCUT.lock() {
        if let Some(prev) = guard.take() {
            let _ = app.global_shortcut().unregister(prev);
        }
    }
}

fn apply_live_invoke_hotkey(app: &tauri::AppHandle, raw: &str) -> Result<String, String> {
    use tauri::Emitter;
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
    let trimmed = raw.trim();
    unregister_live_invoke_hotkey(app);
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if !global_hotkeys_enabled(app) {
        return Ok(trimmed.to_string());
    }
    let shortcut = crate::stt::shortcuts::parse_accelerator(trimmed)?;
    app.global_shortcut()
        .on_shortcut(shortcut, move |app, scut, event| {
            if *scut == shortcut && event.state() == ShortcutState::Pressed {
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = live::hud::show_hud_passive(&app_handle);
                    let _ = app_handle.emit("tempo://live-invoke", serde_json::json!({ "source": "hotkey" }));
                });
            }
        })
        .map_err(|e| format!("Не удалось зарегистрировать глобальную клавишу «{trimmed}»: {e}"))?;
    if let Ok(mut guard) = LIVE_INVOKE_SHORTCUT.lock() {
        *guard = Some(shortcut);
    }
    Ok(trimmed.to_string())
}

fn apply_saved_live_invoke_hotkey(app: &tauri::AppHandle) {
    let saved = read_saved_live_invoke_hotkey(app);
    if !saved.is_empty() {
        if let Err(e) = apply_live_invoke_hotkey(app, &saved) {
            eprintln!("[live] Failed to register saved Live invoke hotkey '{saved}': {e}");
        }
    }
}

static INTERVIEW_PILL_SHORTCUT: std::sync::Mutex<Option<tauri_plugin_global_shortcut::Shortcut>> =
    std::sync::Mutex::new(None);

fn unregister_interview_pill_hotkey(app: &tauri::AppHandle) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    if let Ok(mut guard) = INTERVIEW_PILL_SHORTCUT.lock() {
        if let Some(prev) = guard.take() {
            let _ = app.global_shortcut().unregister(prev);
        }
    }
}

fn apply_interview_pill_hotkey(app: &tauri::AppHandle) {
    use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
    unregister_interview_pill_hotkey(app);
    if !global_hotkeys_enabled(app) {
        return;
    }
    let shortcut = Shortcut::new(Some(Modifiers::CONTROL), Code::Backslash);
    if app.global_shortcut().is_registered(shortcut) {
        return;
    }
    match app.global_shortcut().on_shortcut(shortcut, move |app, scut, event| {
        if *scut == shortcut && event.state() == ShortcutState::Pressed {
            let _ = interview::pill::toggle_interview_pill(app, None);
        }
    }) {
        Ok(()) => {
            if let Ok(mut guard) = INTERVIEW_PILL_SHORTCUT.lock() {
                *guard = Some(shortcut);
            }
        }
        Err(e) => {
            eprintln!("[interview] Failed to register global Ctrl+\\ pill boss-key: {e}");
        }
    }
}

#[tauri::command]
async fn live_get_invoke_hotkey(app: tauri::AppHandle) -> Result<String, String> {
    Ok(read_saved_live_invoke_hotkey(&app))
}

#[tauri::command]
async fn live_set_invoke_hotkey(app: tauri::AppHandle, hotkey: String) -> Result<String, String> {
    use tauri::Emitter;
    let applied = apply_live_invoke_hotkey(&app, &hotkey)?;
    let encoded = serde_json::to_string(&applied).unwrap_or_else(|_| "\"\"".to_string());
    let _ = crate::storage::with_db(&app, |conn| {
        crate::storage::repo::pref_set(conn, PREF_LIVE_INVOKE_HOTKEY, &encoded)
    });
    let _ = app.emit("tempo://live-invoke-hotkey-changed", &applied);
    Ok(applied)
}

/// Former home of process-wide shortcuts (timer, translate, OCR, screenshot,
/// live). Kept for IPC compatibility and reapplies the user-bound Live invoke shortcut.
#[tauri::command]
async fn register_shortcuts(app: tauri::AppHandle) -> Result<(), String> {
    if global_hotkeys_enabled(&app) {
        apply_saved_live_invoke_hotkey(&app);
        apply_interview_pill_hotkey(&app);
    } else {
        unregister_live_invoke_hotkey(&app);
        unregister_interview_pill_hotkey(&app);
    }
    Ok(())
}
/// Replaces the alarm schedule enforced by the backend.
#[tauri::command]
async fn sync_alarms(alarms: Vec<ScheduledAlarm>) -> Result<(), String> {
    scheduler::sync(alarms);
    Ok(())
}

/// Deletes an alarm's pending state and silences it.
#[tauri::command]
async fn snooze_alarm(app: tauri::AppHandle, id: String, minutes: u32) -> Result<(), String> {
    alarm_sound::stop();
    hourglass::stop_animation(&app);
    scheduler::snooze(&id, minutes);
    Ok(())
}

/// Marks an alarm as acknowledged.
#[tauri::command]
async fn dismiss_alarm(app: tauri::AppHandle, id: String) -> Result<(), String> {
    // The backend may be the one ringing (window hidden); silencing it here is
    // what makes Stop work when the webview never saw the alarm.
    alarm_sound::stop();
    hourglass::stop_animation(&app);
    scheduler::dismiss(&id);
    Ok(())
}

/// Previews the next occurrences for a list of alarms.
#[tauri::command]
async fn alarm_preview(
    alarms: Vec<ScheduledAlarm>,
    count: Option<usize>,
) -> Result<Vec<scheduler::AlarmPreview>, String> {
    Ok(scheduler::alarm_preview(alarms, count))
}

/// Resolves the directory the data file lives in.
///
/// A portable build keeps everything next to the executable: the app detects
/// either the `ALARMER_PORTABLE` environment variable or a `portable` marker
/// file beside the binary, and then writes `alarmer.json` into a `data` folder
/// there instead of the per-user application data directory.
/// Checks if a directory contains a portable marker.
pub fn has_portable_marker_in(dir: &std::path::Path) -> bool {
    dir.join("portable").exists() || dir.join(".portable").exists()
}

/// Resolves the application data root based on portable state and directories.
/// When portable is true, returns `<exe_dir>/data`.
/// When portable is false, returns `<os_dir>`.
pub fn resolve_data_root_dir(
    exe_dir: &std::path::Path,
    os_dir: &std::path::Path,
    is_portable: bool,
) -> std::path::PathBuf {
    if is_portable {
        exe_dir.join("data")
    } else {
        os_dir.to_path_buf()
    }
}

/// Resolves the application data root given an explicit portable flag,
/// an executable directory getter, and an OS app data directory getter.
pub fn resolve_data_root_with<FExe, FOs>(
    portable: bool,
    get_exe_dir: FExe,
    get_os_dir: FOs,
) -> Result<std::path::PathBuf, String>
where
    FExe: FnOnce() -> Result<std::path::PathBuf, String>,
    FOs: FnOnce() -> Result<std::path::PathBuf, String>,
{
    let dir = if portable {
        let exe_dir = get_exe_dir()?;
        exe_dir.join("data")
    } else {
        get_os_dir()?
    };
    let _ = std::fs::create_dir_all(&dir);
    Ok(dir)
}

/// The single function that resolves the application's data root:
/// beside the executable when running portable, otherwise the OS app-data directory.
pub fn app_data_root(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    resolve_data_root_with(
        is_portable_running(),
        || {
            let exe = std::env::current_exe()
                .map_err(|e| format!("cannot locate the running executable: {e}"))?;
            let parent = exe
                .parent()
                .ok_or_else(|| "running executable has no parent directory".to_string())?;
            Ok(parent.to_path_buf())
        },
        || {
            app.path()
                .app_data_dir()
                .map_err(|e| format!("no app data dir: {e}"))
        },
    )
}

#[tauri::command]
async fn store_dir(app: tauri::AppHandle) -> Result<String, String> {
    app_data_root(&app).map(|p| p.to_string_lossy().into_owned())
}

/// True when this process is running as a standalone portable application.
///
/// Returns true if:
/// 1. `ALARMER_PORTABLE` or `TEMPO_PORTABLE` environment variable is set, or
/// 2. An explicit `portable` or `.portable` marker file exists beside the executable, or
/// 3. The executable is running outside standard system install directories
///    (not in `Program Files`, `Program Files (x86)`, or `AppData\Local\Programs`).
pub fn is_portable_running() -> bool {
    if std::env::var_os("ALARMER_PORTABLE").is_some() || std::env::var_os("TEMPO_PORTABLE").is_some() {
        return true;
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if has_portable_marker_in(dir) {
                return true;
            }
        }
        let exe_str = exe.to_string_lossy().to_lowercase();
        // Check Windows standard installation directories (system-wide Program Files
        // AND NSIS per-user installs under AppData\Local\Programs or AppData\Local\Tempo).
        let in_program_files = exe_str.contains("program files");
        let in_appdata_programs = exe_str.contains(r"appdata\local\programs");
        let in_appdata_tempo = exe_str.contains(r"appdata\local\tempo");
        if !in_program_files && !in_appdata_programs && !in_appdata_tempo {
            return true;
        }
    }
    false
}

/// Kept for backwards compatibility.
pub fn has_portable_marker() -> bool {
    is_portable_running()
}


/// Passed to the executable when the OS starts it, so the app can come up in the
/// tray instead of throwing a window at someone who has not asked for one.
const START_MINIMIZED_FLAG: &str = "--minimized";

fn started_minimized() -> bool {
    std::env::args().any(|arg| arg == START_MINIMIZED_FLAG)
}

/// Writes Rust panics to `crash.log` beside the data dir so a crash leaves a trace.
/// Without this a panic in a background thread just kills the process silently.
fn install_crash_log_hook() {
    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        default_hook(info);
        let msg = if let Some(s) = info.payload().downcast_ref::<&str>() {
            s.to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "unknown panic payload".to_string()
        };
        let location = info.location().map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column())).unwrap_or_else(|| "unknown location".to_string());
        let line = format!("[{}] panic at {location}: {msg}\n", chrono::Local::now().to_rfc3339());
        append_crash_log(&line);
    }));
}

/// Appends one line to `crash.log` in the first writable candidate dir.
/// Shared by the panic hook and by threads that catch their own panics
/// (the panic hook never fires for a caught unwind, so without this the
/// catch sites would stay silent).
pub fn append_crash_log(line: &str) {
    use std::io::Write;
    for dir in crash_log_dirs() {
        let path = dir.join("crash.log");
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
            let _ = f.write_all(line.as_bytes());
            break;
        }
    }
}
/// Candidate dirs for `crash.log`, in priority order. Mirrors portable detection:
/// beside the exe when portable, otherwise the OS app-data dir.
/// Uses the same predicate as data resolution — a crash log that lands in a
/// different dir than the user's data is a crash log nobody finds.
fn crash_log_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();
    if is_portable_running() {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(parent) = exe.parent() {
                dirs.push(parent.join("data"));
            }
        }
    }
    if let Ok(appdata) = std::env::var("LOCALAPPDATA") {
        dirs.push(std::path::PathBuf::from(appdata).join("app.tempo.desktop"));
    }
    if let Ok(appdata) = std::env::var("APPDATA") {
        dirs.push(std::path::PathBuf::from(appdata).join("app.tempo.desktop"));
    }
    dirs
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CdpState {
    pub port: Option<u16>,
}

/// Triple-gated resolution for CDP remote debugging port.
/// Returns Some(port) if and only if:
///   - is_debug_build is true (release builds always return None)
///   - enable_flag == Some("1")
///   - port_str parses as u16 in range 1024..=65535
///
/// Any invalid/empty input safely yields None.
pub fn resolve_remote_debug_port(
    enable_flag: Option<&str>,
    port_str: Option<&str>,
    is_debug_build: bool,
) -> Option<u16> {
    if !is_debug_build {
        return None;
    }
    if enable_flag != Some("1") {
        return None;
    }
    let port = port_str?.trim().parse::<u16>().ok()?;
    if (1024..=65535).contains(&port) {
        Some(port)
    } else {
        None
    }
}

pub fn cdp_remote_debug_port() -> Option<u16> {
    let flag = std::env::var("TEMPO_ENABLE_REMOTE_DEBUG").ok();
    let port = std::env::var("TEMPO_REMOTE_DEBUG_PORT").ok();
    resolve_remote_debug_port(flag.as_deref(), port.as_deref(), cfg!(debug_assertions))
}

/// Applies CDP remote debugging browser arguments to a WebviewWindowBuilder
/// if the triple gate resolves to an active port.
pub fn apply_cdp_args<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    mut builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    if let Some(port) = cdp_remote_debug_port() {
        let arg = format!("--remote-debugging-port={port}");
        builder = builder.additional_browser_args(&arg);
    }
    builder
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_crash_log_hook();
    // Both `aws-lc-rs` and `ring` are compiled into the dependency graph (the
    // TTS client and reqwest each pull one), so rustls cannot pick a provider
    // on its own and panics on the first HTTPS request — which would break every
    // AI call at runtime while all tests still passed. Name one explicitly.
    if rustls::crypto::ring::default_provider()
        .install_default()
        .is_err()
    {
        // Already installed by another initialiser; nothing to do.
    }

    tauri::Builder::default()
        .manage(storage::DbState(std::sync::Mutex::new(None)))
        // Must precede every other plugin: it decides whether this process runs.
        // Without it a second launch starts a rival app with its own tray, its
        // own global-hotkey ownership and its own claim on every window label —
        // which is why the overlay window could exist and never appear.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(recording::RecordingManager::new())
        .manage(CdpState { port: cdp_remote_debug_port() })
        .plugin(tauri_plugin_notification::init())
        .register_asynchronous_uri_scheme_protocol(media_protocol::SCHEME_NAME, |ctx, req, resp| {
            media_protocol::handle_uri_scheme(ctx.app_handle(), req, resp);
        })
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            // The settings screen promises the app starts in the tray, so the
            // login entry has to say so — otherwise logging in pops a window.
            Some(vec![START_MINIMIZED_FLAG]),
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // The updater checks our own GitHub releases for a newer signed build;
        // `process` is what lets the app relaunch into the installed version.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            set_companion_mode,
            sync_alarms,
            snooze_alarm,
            dismiss_alarm,
            alarm_preview,
            stop_alarm_sound,
            ringing_alarm_id,
            set_alarm_audio_prefs,
            get_alarm_audio_prefs,
            list_alarm_sound_profiles,
            preview_alarm_sound,
            pick_alarm_sound_file,
            media::pick_alarm_media_file,
            media::generate_alarm_image,
            media::save_alarm_media_from_url,
            media::delete_alarm_media_file,
            web_fetch_url,
            chat_agent::chat_agent_run,
            chat_agent::chat_agent_list_tools,
            web_ai::web_ai_open,
            web_ai::web_ai_close,
            web_ai::web_ai_list_open,
            web_ai::web_ai_embed_show,
            web_ai::web_ai_embed_bounds,
            web_ai::web_ai_embed_hide_all,
            web_ai::web_ai_embed_reload,
            ai::providers_discover_local,
            subscription_bridge::subscription_bridge_status,
            subscription_bridge::subscription_bridge_save_gateway,
            subscription_bridge::subscription_bridge_remove_gateway,
            subscription_bridge::subscription_bridge_sync_provider,
            subscription_bridge::subscription_bridge_login_cli,
            subscription_bridge::subscription_bridge_test_model,
            media::media_pick_files,
            media::media_delete_import,
            ai_complete,
            ai_list_models,
            ai_probe_models,
            providers::providers_list,
            providers::provider_save,
            providers::provider_delete,
            set_api_key,
            has_api_key,
            store_dir,
            is_portable_build,
            portable_stage_update,
            portable_check_update,
            portable_update_ready,
            portable_apply_update,
            timer::timer_set_duration,
            timer::timer_start,
            timer::timer_pause,
            timer::timer_reset,
            timer::timer_shift_minutes,
            timer::timer_set_mode,
            timer::timer_set_pomodoro_settings,
            timer::timer_skip_phase,
            timer::timer_get_state,
            register_shortcuts,
            live_get_invoke_hotkey,
            live_set_invoke_hotkey,
            toggle_mini_overlay,
            storage::db_path,
            storage::db_ready,
            storage::db_list,
            storage::db_get,
            storage::db_insert,
            storage::db_update,
            storage::db_delete,
            storage::db_changed_since,
            storage::db_pref_get,
            storage::db_pref_set,
            storage::db_search,
            storage::db_reindex,
            storage::links_set,
            storage::links_backlinks,
            storage::load_legacy_store,
            storage::asset_save,
            storage::asset_delete,
            storage::asset_usage,
            storage::asset_stat,
            storage::asset_prune,
            storage::db_note_by_path,
            vault::vault_root,
            vault::vault_set_root,
            vault::vault_pick_folder,
            vault::vault_list,
            vault::vault_read,
            vault::vault_write,
            vault::vault_create,
            vault::vault_rename,
            vault::vault_delete,
            vault::vault_mkdir,
            vault::vault_daily,
            vault::vault_open,
            recording::recording_devices,
            recording::recording_sources,
            recording::recording_start,
            recording::recording_pause,
            recording::recording_resume,
            recording::recording_stop,
            recording::recording_cancel,
            recording::recording_state,
            recording::recording_level,
            recording::recording_preview,
            recording::recording_channels,
            recording::recording_set_channels,
            stt::stt_prepare_overlay,
            stt::stt_overlay_state,
            stt::stt_overlay_present,
            stt::stt_catalog,
            stt::stt_download,
            stt::stt_download_cancel,
            stt::stt_model_delete,
            stt::stt_download_progress,
            stt::stt_engine,
            stt::stt_set_engine,
            stt::stt_start_dictation,
            stt::stt_stop_dictation,
            stt::stt_cancel_dictation,
            stt::stt_dictation_state,
            stt::stt_transcribe_file,
            stt::stt_transcribe_cloud,
            stt::stt_set_cloud_key,
            stt::stt_has_cloud_key,
            stt::stt_test_cloud,
            stt::stt_rescan_models,
            stt::stt_import_model,
            stt::stt_models_dir,
            stt::stt_open_models_dir,
            stt::stt_free_disk_space,
            stt::stt_speech_settings,
            stt::stt_apply_speech_settings,
            stt::stt_validate_hotkey,
            stt::stt_suspend_shortcuts,
            stt::stt_resume_shortcuts,
            stt::stt_hotkey_status,
            stt::stt_input_devices,
            stt::stt_input_channels,
            stt::stt_output_devices,
            stt::stt_play_test_sound,
            stt::stt_mic_level,
            stt::stt_copy_last_text,
            stt::stt_history_list,
            stt::stt_history_delete,
            stt::stt_history_set_saved,
            stt::stt_history_retry,
            stt::stt_history_clear,
            stt::stt_postprocess,
            stt::stt_cancel_transcription,
            stt::stt_accelerators,
            sync::sync_status,
            sync::sync_set_transport,
            sync::sync_set_media,
            sync::sync_now,
            sync::sync_pending,
            translate_text,
            translate_back,
            translate_key_set,
            translate_key_has,
            translate_key_get,
            define_term,
            glossary_lookup,
            translate_summarize,
            translate_rewrite,
            translate_document,
            translate_doc_cancel,
            pick_document_file,
            quit_app,
            focus_main_window,
            set_tray_language,
            open_local_path,
            reveal_local_path,
            read_document_preview,
            screenshot::screenshot_list_sources,
            screenshot::screenshot_capture,
            screenshot::screenshot_open_overlay,
            screenshot::screenshot_copy_png,
            screenshot::screenshot_save_png,
            live::live_start,
            live::live_stop,
            live::live_pause,
            live::live_resume,
            live::live_send_text,
            live::live_cancel_job,
            live::live_tasks_list,
            live::live_task_create,
            live::live_task_approve,
            live::live_tasks_clear_finished,
            live::live_task_rollback,
            live::live_task_cancel,
            live::live_status,
            live::live_mic_level,
            live::live_agent_level,
            live::live_set_volume,
            live::live_set_speech_rate,
            live::live_switch_voice,
            live::modes::live_modes_get,
            live::modes::live_modes_set,
            live::modes::live_caption_snapshot,
            live::modes::live_caption_rendered,
            live::live_set_vision,
            live::live_arm_os,
            live::live_tool_result,
            live::live_confirm,
            live::live_settings_get,
            live::live_settings_set,
            live::live_get_egress_disclosure,
            live::live_set_key,
            live::live_check_key,
            live::models::live_list_models,
            live::models::live_list_voices,
            live::live_tools_register,
            live::live_tools_unregister,
            live::live_inject_context,
            live::live_set_mic_muted,
            live::live_list_monitors,
            live::live_set_vision_target,
            live::live_set_executor_key,
            live::live_has_executor_key,
            live::live_list_executor_models,
            live::live_local_cua_probe,
            live::live_local_cua_install_runtime,
            live::live_local_cua_pull_model,
            live::live_local_cua_cancel_pull,
            live::live_local_cua_delete_model,
            live::live_local_cua_search_hf,
            live::live_local_cua_apply_profile,
            live::live_clear_annotations,
            live::live_trigger_takeover,
            live::live_set_hindsight_key,
            live::live_has_hindsight_key,
            live::live_hindsight_test,
            live::live_custom_memory_test,
            live::live_memory_import_and_test,
            live::live_pick_memory_file,
            live::live_pick_mcp_config_file,
            live::live_import_mcp_file,
            live::live_test_mcp_server,
            live::live_doctor,
            live::live_diag_info,
            live::live_diag_recent,
            live::live_diag_open_folder,
            live::live_diag_clear,
            live::live_hindsight_recall,
            live::live_hindsight_retain,
            live::live_hindsight_reflect,
            live::live_telemetry_get,
            live::live_rules_list,
            live::live_rules_add,
            live::live_rules_remove,
            live::live_rules_clear,
            live::live_user_rules_get,
            live::live_user_rules_sync,
            live::live_adaptive_profile_get,
            live::live_adaptive_profile_set_enabled,
            live::live_adaptive_profile_add_item,
            live::live_adaptive_profile_delete_item,
            live::live_adaptive_profile_clear,
            live::live_stop_narration,
            live::live_get_ambient_context,
            live::live_prepare_hud,
            live::live_toggle_hud,
            live::live_hud_resize,
            live::live_hud_move_by,
            live::live_hud_transcripts,
            live::live_hud_clear_transcripts,
            extensions::ext_overview,
            extensions::ext_set_plugin_enabled,
            extensions::ext_scaffold_plugin,
            extensions::ext_run_plugin_tool,
            extensions::ext_set_skill_enabled,
            extensions::ext_save_skill,
            extensions::ext_delete_skill,
            extensions::ext_save_outbound_webhooks,
            extensions::ext_send_webhook,
            extensions::ext_start_inbound_webhook,
            extensions::ext_stop_inbound_webhook,
            extensions::ext_open_dir,
            extensions::ext_test_mcp_server,
            interview::interview_create_session,
            interview::interview_append_turn,
            interview::interview_list_sessions,
            interview::interview_get_session,
            interview::interview_delete_session,
            interview::interview_list_prompts,
            interview::interview_save_prompt,
            interview::interview_delete_prompt,
            interview::interview_set_default_prompt,
            interview::interview_list_docs,
            interview::interview_save_doc,
            interview::interview_delete_doc,
            interview::interview_set_doc_enabled,
            interview::interview_list_rules,
            interview::interview_save_rule,
            interview::interview_delete_rule,
            interview::interview_set_rule_enabled,
            interview::interview_save_score,
            interview::interview_list_scores,
            interview::interview_vocab_list,
            interview::interview_vocab_save,
            interview::interview_vocab_delete,
            interview::interview_memory_index,
            interview::interview_memory_search,
            interview::interview_jobprofile_list,
            interview::interview_jobprofile_save,
            interview::interview_jobprofile_delete,
            interview::interview_jobprofile_activate,
            interview::interview_set_session_active,
            interview::pill::pill_show,
            interview::pill::pill_hide,
            interview::pill::pill_toggle,
            interview::pill::pill_popout,
            interview::pill::pill_dock_back,
            interview::pill::pill_set_opacity,
            interview::pill::pill_set_pinned,
            interview::pill::pill_set_stealth,
            interview::stealth::interview_set_stealth,
            interview::stealth::interview_get_stealth,
            interview::coach::interview_coach_configured,
            interview::coach::interview_coach_set_key,
            interview::coach::interview_coach_hint,
            interview::coach::interview_stream_completion,
            interview::interview_web_search,
            interview::loopback::interview_microphone,
            interview::loopback::interview_loopback_start,
            interview::loopback::interview_loopback_stop,
            interview::loopback::interview_loopback_status,
            interview::loopback::interview_warm_llm,
        ])
        .setup(|app| {
            subscription_bridge::start_bridge_server(app.handle().clone());

            let main_win_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .cloned()
                .or_else(|| app.config().app.windows.first().cloned());

            if let Some(win_config) = main_win_config {
                if app.get_webview_window(&win_config.label).is_none() {
                    let win_builder = tauri::WebviewWindowBuilder::from_config(app, &win_config)?;
                    apply_cdp_args(win_builder).build()?;
                }
            }


            // Build Tray Menu in the user's saved language (RU / EN)
            let initial_lang = saved_app_lang(app.handle());
            let menu = build_tray_menu(app.handle(), &initial_lang)?;

            let default_icon = app.default_window_icon().cloned();

            // Setup Tray Icon
            let mut builder = TrayIconBuilder::with_id(hourglass::TRAY_ID)
                .menu(&menu)
                .tooltip(tray_labels(&initial_lang).tooltip);
            let hourglass_bytes = include_bytes!("../icons/icon.ico");
            if let Ok(icon) = tauri::image::Image::from_bytes(hourglass_bytes) {
                builder = builder.icon(icon.clone());
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.set_icon(icon);
                }
            } else if let Some(icon) = default_icon {
                builder = builder.icon(icon);
            }

            let _tray = builder
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.unminimize();
                            let _ = window.set_focus();
                        }
                    }
                    "hide" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.hide();
                        }
                    }
                    "live_hud" => {
                        let app_handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if let Some(mgr) = app_handle.try_state::<live::LiveManager>() {
                                let _ = live::hud::toggle_hud(&app_handle, None, &mgr.focus_tracker);
                            }
                        });
                    }
                    "screenshot" => {
                        let _ = open_screenshot_overlay(app);
                    }
                    "copy_last" => {
                        let app_handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = stt::stt_copy_last_text(app_handle).await;
                        });
                    }
                    "hotkeys" => {
                        let enabled = global_hotkeys_enabled(app);
                        let _ = crate::storage::with_db(app, |conn| {
                            crate::storage::repo::pref_set(conn, "tempo_global_hotkeys_enabled", if enabled { "false" } else { "true" })
                        });
                        if enabled {
                            stt::suspend_and_notify_shortcuts(app);
                            unregister_live_invoke_hotkey(app);
                            unregister_interview_pill_hotkey(app);
                        } else {
                            stt::resume_and_ensure_shortcuts(app);
                            apply_saved_live_invoke_hotkey(app);
                            apply_interview_pill_hotkey(app);
                        }
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let tauri::tray::TrayIconEvent::Click {
                        button: tauri::tray::MouseButton::Left,
                        button_state: tauri::tray::MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            if window.is_visible().unwrap_or(false) {
                                let _ = window.hide();
                            } else {
                                let _ = window.show();
                                let _ = window.unminimize();
                                let _ = window.set_focus();
                            }
                        }
                    }
                })
                .build(app)?;

            // Alarms must fire even with the window hidden or another tab open.
            scheduler::spawn(app.handle().clone());

            // The timer tick loop outlives any screen it is displayed on.
            timer::spawn(app.handle().clone());

            // Flip the hourglass tray icon while an alarm is ringing
            let app_handle = app.handle().clone();
            let _ = app.listen("alarm://fired", move |_| {
                hourglass::start_animation(&app_handle);
            });
            if alarm_sound::ringing_id().is_some() {
                hourglass::start_animation(app.handle());
            }

            // Started by the OS at login: come up in the tray, as promised, and
            // let the scheduler wake the window when an alarm actually rings.
            if started_minimized() {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }

            let data_dir = stt::resolve_data_dir(app.handle());
            let ext_manager = extensions::ExtensionsManager::new(&data_dir);
            app.manage(ext_manager);
            let stt_state = stt::SttState::new(data_dir);
            stt_state.models.set_app_handle(app.handle().clone());

            let driver = stt::TempoDictationDriver {
                app: app.handle().clone(),
                models: std::sync::Arc::clone(&stt_state.models),
                engine: std::sync::Arc::clone(&stt_state.engine),
                capture_state: std::sync::Arc::clone(&stt_state.capture_state),
                current_capture: std::sync::Arc::clone(&stt_state.current_capture),
                shared_live_prev_muted: std::sync::Arc::new(std::sync::Mutex::new(None)),
                recording_started_at: std::sync::Arc::clone(&stt_state.recording_started_at),
                level_stop: std::sync::Arc::clone(&stt_state.level_stop),
                session_hotkey: std::sync::Arc::clone(&stt_state.session_hotkey),
                stream_router: std::sync::Arc::new(stt::StreamRouter::new()),
            };
            let coordinator = stt::TranscriptionCoordinator::new(driver);
            app.manage(coordinator);
            let capture_state = std::sync::Arc::clone(&stt_state.capture_state);
            app.manage(stt_state);
            live::flight_log::init(app.handle());
            let live_manager = live::LiveManager::new(
                app.handle().clone(),
                capture_state,
            );
            app.manage(live_manager);
            let overlay_invis = crate::storage::with_db(app.handle(), |conn| {
                crate::storage::repo::pref_get(conn, "tempo_live_overlay_invisible_to_capture")
            })
            .ok()
            .flatten()
            .is_some_and(|v| v.trim().trim_matches('"').eq_ignore_ascii_case("true"));
            set_overlay_capture_exclusion(app.handle(), overlay_invis);
            live::modes::listen_for_captions(app.handle());

            let speech_cfg = stt::load_speech_config(app.handle());
            if speech_cfg.enabled {
                let bindings = stt::SpeechBindings {
                    transcribe: speech_cfg.hotkey,
                    cancel: speech_cfg.cancel_hotkey,
                };
                if let Err(e) = stt::shortcuts::apply_bindings(app.handle(), &bindings) {
                    eprintln!("[stt] Failed to register speech shortcuts on startup: {e}");
                }
            }
            // Kill-switch R03: user-disabled globals start suspended (no PTT bind).
            if !global_hotkeys_enabled(app.handle()) {
                stt::shortcuts::suspend(app.handle());
                unregister_live_invoke_hotkey(app.handle());
                unregister_interview_pill_hotkey(app.handle());
            } else {
                apply_saved_live_invoke_hotkey(app.handle());
                apply_interview_pill_hotkey(app.handle());
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
    // Reached only on clean event-loop exit (quit path). A missing line in
    // crash.log after a "вылет" proves the process died without unwinding —
    // native abort / segfault / OS kill — not a Rust panic.
    append_crash_log(&format!(
        "[{}] event loop exited cleanly\n",
        chrono::Local::now().to_rfc3339()
    ));
}

#[cfg(test)]
mod portable_resolver_tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn test_portable_resolver_returns_exe_dir_when_marker_present_and_os_dir_otherwise() {
        let tmp = tempdir().unwrap();
        let exe_dir = tmp.path().join("bin");
        let os_dir = tmp.path().join("os_appdata");
        std::fs::create_dir_all(&exe_dir).unwrap();
        std::fs::create_dir_all(&os_dir).unwrap();

        // 1. Without marker and not portable -> returns OS dir
        assert!(!has_portable_marker_in(&exe_dir));
        let root_os = resolve_data_root_dir(&exe_dir, &os_dir, false);
        assert_eq!(root_os, os_dir);

        // Assets and models paths built from it
        let assets_os = crate::storage::assets::assets_root_dir(&root_os);
        let models_os = root_os.join("models");
        let vault_os = root_os.join("vault");
        assert_eq!(assets_os, os_dir.join("assets"));
        assert_eq!(models_os, os_dir.join("models"));
        assert_eq!(vault_os, os_dir.join("vault"));

        // 2. With marker present in exe_dir -> returns exe_dir/data
        let marker = exe_dir.join("portable");
        std::fs::write(&marker, "").unwrap();
        assert!(has_portable_marker_in(&exe_dir));

        let is_portable = has_portable_marker_in(&exe_dir);
        let root_portable = resolve_data_root_dir(&exe_dir, &os_dir, is_portable);
        assert_eq!(root_portable, exe_dir.join("data"));

        let assets_port = crate::storage::assets::assets_root_dir(&root_portable);
        let models_port = root_portable.join("models");
        let vault_port = root_portable.join("vault");
        assert_eq!(assets_port, exe_dir.join("data").join("assets"));
        assert_eq!(models_port, exe_dir.join("data").join("models"));
        assert_eq!(vault_port, exe_dir.join("data").join("vault"));

        // 3. With dot-marker .portable -> also recognised
        std::fs::remove_file(&marker).unwrap();
        let dot_marker = exe_dir.join(".portable");
        std::fs::write(&dot_marker, "").unwrap();
        assert!(has_portable_marker_in(&exe_dir));
        let root_dot = resolve_data_root_dir(&exe_dir, &os_dir, has_portable_marker_in(&exe_dir));
        assert_eq!(root_dot, exe_dir.join("data"));
    }
}

#[cfg(test)]
mod overlay_style_tests {
    use super::*;

    #[test]
    fn frameless_overlay_style_strips_caption_and_ensures_popup() {
        // WS_CAPTION|WS_THICKFRAME|WS_BORDER|WS_DLGFRAME|WS_SYSMENU|
        // WS_MINIMIZEBOX|WS_MAXIMIZEBOX set, WS_POPUP clear.
        let dirty: i32 = 0x00C0_0000 | 0x0004_0000 | 0x0080_0000 | 0x0040_0000
            | 0x0008_0000 | 0x0002_0000 | 0x0001_0000;
        let cleaned = frameless_overlay_style(dirty);
        assert_eq!(cleaned & dirty, 0, "caption bits must be stripped: {cleaned:#x}");
        assert!(cleaned & 0x8000_0000u32 as i32 != 0, "WS_POPUP must be set");
        // Idempotent.
        assert_eq!(frameless_overlay_style(cleaned), cleaned);
        // Non-client paint/activation/calcsize messages must be swallowed so Windows
        // never draws the pale-blue Basic caption strip behind transparent overlays.
        assert_eq!(swallow_overlay_nc_message(0x0083), Some(0)); // WM_NCCALCSIZE
        assert_eq!(swallow_overlay_nc_message(0x0085), Some(0)); // WM_NCPAINT
        assert_eq!(swallow_overlay_nc_message(0x0086), Some(1)); // WM_NCACTIVATE
        assert_eq!(swallow_overlay_nc_message(0x000F), None);    // WM_PAINT passes through
        // Interactive overlay keeps TOOLWINDOW|TOPMOST without WS_EX_NOACTIVATE.
        let ex = interactive_overlay_exstyle(0x0004_0000);
        assert_eq!(ex & 0x0004_0000, 0);
        assert_eq!(ex & 0x0800_0000, 0);
        assert_ne!(ex & 0x0088, 0);
    }

    #[test]
    fn overlay_exstyle_adds_noactivate_toolwindow_topmost() {
        let next = overlay_exstyle(0x0004_0000); // WS_EX_APPWINDOW must be stripped
        assert!(next & 0x0800_0000 != 0, "WS_EX_NOACTIVATE");
        assert!(next & 0x0080 != 0, "WS_EX_TOOLWINDOW");
        assert!(next & 0x0000_0008 != 0, "WS_EX_TOPMOST");
        assert_eq!(next & 0x0004_0000, 0, "WS_EX_APPWINDOW must be cleared");
        assert_eq!(overlay_exstyle(next), next);
    }

    #[test]
    fn overlay_anchor_centres_and_hugs_bottom_or_top() {
        // 1920x1040 work area (taskbar excluded), 984x352 window @200%.
        assert_eq!(
            overlay_anchor((0, 0, 1920, 1040), (984, 352), false, 24),
            (468, 664)
        );
        assert_eq!(
            overlay_anchor((1920, 0, 1920, 1040), (984, 352), true, 24),
            (2388, 24)
        );
        // Window larger than the work area clamps instead of going negative.
        assert_eq!(
            overlay_anchor((0, 0, 800, 600), (984, 700), false, 24),
            (0, 0)
        );
        assert_eq!(
            overlay_anchor((0, 0, 800, 600), (984, 700), true, 24),
            (0, 24)
        );
    }

    #[test]
    fn overlay_region_geom_scales_and_rejects_empty_rects() {
        // Closed pill in a 492x176 window at 150%: logical rect -> physical.
        assert_eq!(
            overlay_region_geom(130.0, 124.0, 232.0, 40.0, 1.5),
            Some((195, 186, 543, 246))
        );
        // Open transcript card (widest/tallest the page draws).
        assert_eq!(
            overlay_region_geom(16.0, 20.0, 460.0, 144.0, 1.0),
            Some((16, 20, 476, 164))
        );
        // Zero-size (unpainted/jsdom), negative size and non-finite input
        // must never become a region.
        assert_eq!(overlay_region_geom(0.0, 0.0, 0.0, 0.0, 1.0), None);
        assert_eq!(overlay_region_geom(10.0, 10.0, -5.0, 40.0, 1.0), None);
        assert_eq!(overlay_region_geom(10.0, 10.0, 40.0, 40.0, f64::NAN), None);
        assert_eq!(
            overlay_region_geom(f64::INFINITY, 0.0, 40.0, 40.0, 1.0),
            None
        );
        assert_eq!(overlay_region_geom(10.0, 10.0, 40.0, 40.0, 0.0), None);
    }
}

#[cfg(test)]
mod cdp_gate_tests {
    use super::*;
    use tauri::Manager;

    #[test]
    fn test_gate_matrix_no_flag() {
        // Flag missing or not "1" must always resolve to None (no args attached)
        assert_eq!(resolve_remote_debug_port(None, Some("9222"), true), None);
        assert_eq!(resolve_remote_debug_port(Some(""), Some("9222"), true), None);
        assert_eq!(resolve_remote_debug_port(Some("0"), Some("9222"), true), None);
        assert_eq!(resolve_remote_debug_port(Some("true"), Some("9222"), true), None);
        assert_eq!(resolve_remote_debug_port(Some("2"), Some("9222"), true), None);
    }

    #[test]
    fn test_gate_matrix_invalid_nonnumeric() {
        // Port missing or non-numeric safely yields None
        assert_eq!(resolve_remote_debug_port(Some("1"), None, true), None);
        assert_eq!(resolve_remote_debug_port(Some("1"), Some(""), true), None);
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("   "), true), None);
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("abc"), true), None);
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("9222abc"), true), None);
    }

    #[test]
    fn test_gate_matrix_out_of_range() {
        // Port outside valid u16 range 1024..=65535 safely yields None
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("-1"), true), None);
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("0"), true), None);
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("1023"), true), None);
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("65536"), true), None);
    }

    #[test]
    fn test_gate_matrix_valid_port() {
        // Range boundary 1024
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("1024"), true), Some(1024));
        // Standard CDP debug port 9222
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("9222"), true), Some(9222));
        // Whitespace trimmed port
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("  9222  "), true), Some(9222));
        // Range boundary 65535
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("65535"), true), Some(65535));
    }

    #[test]
    fn test_gate_matrix_release_sim() {
        // When debug_assertions is false (release build simulation), port is NEVER exposed
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("9222"), false), None);
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("1024"), false), None);
        assert_eq!(resolve_remote_debug_port(Some("1"), Some("65535"), false), None);
    }

    fn init_test_app(port: Option<u16>) -> tauri::App<tauri::Wry> {
        tauri::Builder::default()
            .any_thread()
            .manage(CdpState { port })
            .build(tauri::generate_context!())
            .expect("test app must build cleanly")
    }

    #[test]
    fn test_launch_check_without_flag_state_method() {
        let port = resolve_remote_debug_port(None, None, cfg!(debug_assertions));
        assert_eq!(port, None);

        let app = init_test_app(port);
        let state = app.state::<CdpState>();
        assert_eq!(state.port, None, "CdpState must reflect no debug port");
    }

    #[test]
    fn test_launch_check_with_flag_state_method() {
        let port = resolve_remote_debug_port(Some("1"), Some("9222"), true);
        assert_eq!(port, Some(9222));

        let app = init_test_app(port);
        let state = app.state::<CdpState>();
        assert_eq!(state.port, Some(9222), "CdpState must reflect configured debug port");
    }

    #[test]
    fn test_apply_cdp_args_chaining() {
        let app = init_test_app(None);
        let builder = tauri::WebviewWindowBuilder::new(
            &app,
            "test-overlay",
            tauri::WebviewUrl::App("index.html".into()),
        );
        let _builder = apply_cdp_args(builder);
    }

    #[test]
    fn test_tray_labels_bilingual_ru_and_en() {
        let en = tray_labels("en");
        assert_eq!(en.show, "Show Tempo");
        assert_eq!(en.hide, "Hide to tray");
        assert_eq!(en.screenshot, "Take screenshot");
        assert_eq!(en.copy_last, "Copy last transcript");
        assert_eq!(en.hotkeys, "Global hotkeys: on/off");
        assert_eq!(en.quit, "Quit");

        let ru = tray_labels("ru");
        assert_eq!(ru.show, "Показать Tempo");
        assert_eq!(ru.hide, "Скрыть в трей");
        assert_eq!(ru.screenshot, "Снимок экрана");
        assert_eq!(ru.copy_last, "Скопировать последний текст");
        assert_eq!(ru.hotkeys, "Горячие клавиши: вкл/выкл");
        assert_eq!(ru.quit, "Выход");

        // Unknown / empty language defaults cleanly to RU
        assert_eq!(tray_labels("EN"), en);
        assert_eq!(tray_labels(""), ru);
    }
}
