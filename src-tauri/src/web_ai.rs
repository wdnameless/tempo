//! Hybrid Native Web AI Subscriptions Engine (Embedded Child WebViews inside
//! Tempo's Chat pane + optional Pop-out Window).
//!
//! Uses Tauri v2 multi-webview (`Window::add_child`) with a shared persistent
//! WebView2 profile directory under Tempo's local app data folder so Gemini Pro,
//! ChatGPT Plus, Claude Pro, Perplexity, DeepSeek, and NotebookLM render right
//! inside Tempo's Chat area with persistent official login — no separate browser
//! windows, no cookie scraping, zero account-ban risk.

use tauri::{
    webview::WebviewBuilder, AppHandle, LogicalPosition, LogicalSize, Manager, Rect, WebviewUrl,
    WebviewWindowBuilder,
};

const EMBED_PREFIX: &str = "webai-embed-";
const WINDOW_PREFIX: &str = "webai-";

fn sanitize_id(id: &str) -> String {
    let clean: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(32)
        .collect();
    if clean.is_empty() {
        "custom".to_string()
    } else {
        clean
    }
}

fn sanitize_label(id: &str) -> String {
    format!("{WINDOW_PREFIX}{}", sanitize_id(id))
}

fn sanitize_embed_label(id: &str) -> String {
    format!("{EMBED_PREFIX}{}", sanitize_id(id))
}

fn validate_https_url(url: &str) -> Result<tauri::Url, String> {
    let parsed = tauri::Url::parse(url.trim()).map_err(|_| "invalid_web_ai_url".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("only_http_https_allowed".into());
    }
    Ok(parsed)
}

fn web_ai_profile_dir(app: &AppHandle) -> Option<std::path::PathBuf> {
    let base_dir = app.path().app_local_data_dir().ok()?;
    let profile_dir = base_dir.join("web-ai-profile");
    let _ = std::fs::create_dir_all(&profile_dir);
    Some(profile_dir)
}

fn hide_other_embedded(app: &AppHandle, keep_label: Option<&str>) {
    for (label, wv) in app.webviews() {
        if label.starts_with(EMBED_PREFIX) && keep_label != Some(label.as_str()) {
            let _ = wv.hide();
        }
    }
}

/// Embeds (or reveals and repositions) a live Web AI child webview directly
/// inside Tempo's main window at the given logical viewport coordinates.
#[tauri::command]
pub async fn web_ai_embed_show(
    app: AppHandle,
    id: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let target_url = validate_https_url(&url)?;
    let label = sanitize_embed_label(&id);
    let safe_w = width.max(200.0);
    let safe_h = height.max(200.0);
    let pos = LogicalPosition::new(x.max(0.0), y.max(0.0));
    let size = LogicalSize::new(safe_w, safe_h);

    hide_other_embedded(&app, Some(&label));

    if let Some(existing) = app.get_webview(&label) {
        let _ = existing.set_bounds(Rect {
            position: pos.into(),
            size: size.into(),
        });
        let _ = existing.show();
        return Ok(());
    }

    let main_window = app
        .get_window("main")
        .ok_or_else(|| "main_window_not_found".to_string())?;

    let mut builder = WebviewBuilder::new(&label, WebviewUrl::External(target_url));
    if let Some(profile_dir) = web_ai_profile_dir(&app) {
        builder = builder.data_directory(profile_dir);
    }

    main_window
        .add_child(builder, pos, size)
        .map_err(|e| format!("web_ai_embed_failed: {e}"))?;

    Ok(())
}

/// Updates bounds of an already-embedded Web AI child webview (e.g. on window resize).
#[tauri::command]
pub async fn web_ai_embed_bounds(
    app: AppHandle,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let label = sanitize_embed_label(&id);
    if let Some(wv) = app.get_webview(&label) {
        let pos = LogicalPosition::new(x.max(0.0), y.max(0.0));
        let size = LogicalSize::new(width.max(120.0), height.max(120.0));
        wv.set_bounds(Rect {
            position: pos.into(),
            size: size.into(),
        })
        .map_err(|e| format!("web_ai_bounds_failed: {e}"))?;
    }
    Ok(())
}

/// Hides all embedded Web AI child webviews (when switching back to Native Chat,
/// opening popovers above the viewport, or leaving the Chat tab).
#[tauri::command]
pub async fn web_ai_embed_hide_all(app: AppHandle) -> Result<(), String> {
    hide_other_embedded(&app, None);
    Ok(())
}

/// Reloads the active embedded Web AI view.
#[tauri::command]
pub async fn web_ai_embed_reload(app: AppHandle, id: String) -> Result<(), String> {
    let label = sanitize_embed_label(&id);
    if let Some(wv) = app.get_webview(&label) {
        let _ = wv.eval("window.location.reload()");
    }
    Ok(())
}

/// Optional: pops out a Web AI subscription into a standalone floating window.
#[tauri::command]
pub async fn web_ai_open(
    app: AppHandle,
    id: String,
    title: String,
    url: String,
    always_on_top: Option<bool>,
) -> Result<(), String> {
    let target_url = validate_https_url(&url)?;
    let label = sanitize_label(&id);

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        if let Some(pin) = always_on_top {
            let _ = existing.set_always_on_top(pin);
        }
        return Ok(());
    }

    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(target_url))
        .title(if title.trim().is_empty() {
            "Tempo Web AI"
        } else {
            title.trim()
        })
        .inner_size(1120.0, 780.0)
        .min_inner_size(480.0, 520.0)
        .resizable(true)
        .decorations(true)
        .always_on_top(always_on_top.unwrap_or(false));

    if let Some(profile_dir) = web_ai_profile_dir(&app) {
        builder = builder.data_directory(profile_dir);
    }

    builder
        .build()
        .map_err(|e| format!("web_ai_window_failed: {e}"))?;
    Ok(())
}

/// Closes a standalone Web AI window by id.
#[tauri::command]
pub async fn web_ai_close(app: AppHandle, id: String) -> Result<(), String> {
    let label = sanitize_label(&id);
    if let Some(win) = app.get_webview_window(&label) {
        win.close().map_err(|e| format!("web_ai_close_failed: {e}"))?;
    }
    Ok(())
}

/// Returns IDs of currently open standalone Web AI windows.
#[tauri::command]
pub fn web_ai_list_open(app: AppHandle) -> Vec<String> {
    app.webview_windows()
        .keys()
        .filter_map(|k| k.strip_prefix(WINDOW_PREFIX).map(String::from))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_labels_and_rejects_non_http_urls() {
        assert_eq!(sanitize_label("gemini-pro"), "webai-gemini-pro");
        assert_eq!(sanitize_embed_label("gemini-pro"), "webai-embed-gemini-pro");
        assert_eq!(sanitize_label("../bad!"), "webai-bad");
        assert!(validate_https_url("https://gemini.google.com/app").is_ok());
        assert!(validate_https_url("javascript:alert(1)").is_err());
        assert!(validate_https_url("file:///C:/Windows").is_err());
    }
}
