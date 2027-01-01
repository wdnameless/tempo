//! Native Web AI Subscriptions Hub (Gemini, ChatGPT, Claude, Perplexity, Custom).
//!
//! Opens dedicated native Tauri WebView2 windows backed by a persistent local
//! profile directory inside Tempo's app data folder. Users log in normally once
//! to their own official web subscriptions (Gemini Pro, ChatGPT Plus, Claude Pro)
//! without cookie scraping, ToS violations, or anti-bot bypasses, and stay
//! seamlessly inside Tempo.

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

fn sanitize_label(id: &str) -> String {
    let clean: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(32)
        .collect();
    if clean.is_empty() {
        "webai-custom".to_string()
    } else {
        format!("webai-{clean}")
    }
}

fn validate_https_url(url: &str) -> Result<tauri::Url, String> {
    let parsed = tauri::Url::parse(url.trim()).map_err(|_| "invalid_web_ai_url".to_string())?;
    if !matches!(parsed.scheme(), "https" | "http") {
        return Err("only_http_https_allowed".into());
    }
    Ok(parsed)
}

/// Opens or focuses a persistent native Web AI window for the user's own web subscription.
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
        .title(if title.trim().is_empty() { "Tempo Web AI" } else { title.trim() })
        .inner_size(1120.0, 780.0)
        .min_inner_size(480.0, 520.0)
        .resizable(true)
        .decorations(true)
        .always_on_top(always_on_top.unwrap_or(false));

    if let Ok(base_dir) = app.path().app_local_data_dir() {
        let profile_dir = base_dir.join("web-ai-profile");
        let _ = std::fs::create_dir_all(&profile_dir);
        builder = builder.data_directory(profile_dir);
    }

    builder
        .build()
        .map_err(|e| format!("web_ai_window_failed: {e}"))?;
    Ok(())
}

/// Closes an open Web AI window by id.
#[tauri::command]
pub async fn web_ai_close(app: AppHandle, id: String) -> Result<(), String> {
    let label = sanitize_label(&id);
    if let Some(win) = app.get_webview_window(&label) {
        win.close().map_err(|e| format!("web_ai_close_failed: {e}"))?;
    }
    Ok(())
}

/// Returns IDs of currently open Web AI windows.
#[tauri::command]
pub fn web_ai_list_open(app: AppHandle) -> Vec<String> {
    app.webview_windows()
        .keys()
        .filter_map(|k| k.strip_prefix("webai-").map(String::from))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_labels_and_rejects_non_http_urls() {
        assert_eq!(sanitize_label("gemini-pro"), "webai-gemini-pro");
        assert_eq!(sanitize_label("../bad!"), "webai-bad");
        assert!(validate_https_url("https://gemini.google.com/app").is_ok());
        assert!(validate_https_url("javascript:alert(1)").is_err());
        assert!(validate_https_url("file:///C:/Windows").is_err());
    }
}
