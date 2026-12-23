pub mod capture;
pub mod clipboard;

pub use capture::{capture_source, list_sources, CaptureError, CaptureSource, Rect, SourceKind};

#[tauri::command]
pub async fn screenshot_ocr(png: Vec<u8>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (_, _, lines) = crate::live::grounding::recognize_image_bytes(&png)?;
        Ok(lines.into_iter().map(|line| line.text).collect::<Vec<_>>().join("\n"))
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Lists all available capture sources (Fullscreen, Monitors, Windows).
#[tauri::command]
pub async fn screenshot_list_sources() -> Result<Vec<CaptureSource>, String> {
    tokio::task::spawn_blocking(capture::list_sources)
        .await
        .map_err(|e| format!("screenshot list task failed: {e}"))?
        .map_err(|e| e.to_string())
}

/// Captures from a specific source ID, optionally cropping to a region.
/// Runs on a blocking pool thread and returns raw binary PNG bytes via
/// `tauri::ipc::Response` (avoiding multi-megabyte JSON array serialization).
#[tauri::command]
pub async fn screenshot_capture(
    source_id: u32,
    region: Option<Rect>,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tokio::task::spawn_blocking(move || capture::capture_by_id(source_id, region))
        .await
        .map_err(|e| format!("screenshot capture task failed: {e}"))?
        .map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Opens the dedicated fullscreen transparent screenshot overlay window.
#[tauri::command]
pub fn screenshot_open_overlay(app: tauri::AppHandle) -> Result<bool, String> {
    use tauri::Emitter;
    crate::open_screenshot_overlay(&app)?;
    let _ = app.emit("tempo://screenshot/reset", ());
    Ok(true)
}

/// Copies PNG-encoded image bytes to the OS clipboard.
#[tauri::command]
pub async fn screenshot_copy_png(png: Vec<u8>) -> Result<(), String> {
    clipboard::copy_png_to_clipboard(&png)
}

/// Saves PNG bytes via native OS save file dialog.
#[tauri::command]
pub async fn screenshot_save_png(
    app: tauri::AppHandle,
    png: Vec<u8>,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    if png.is_empty() {
        return Err("Cannot save empty PNG data".to_string());
    }

    let default_name = format!(
        "tempo-screenshot-{}.png",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    );
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&default_name)
        .add_filter("PNG Image", &["png"])
        .save_file(move |file_path| {
            let res = file_path.map(|p| p.to_string());
            let _ = tx.send(res);
        });

    let chosen = rx.await.map_err(|e| format!("Dialog cancelled or failed: {e}"))?;
    if let Some(path) = chosen {
        std::fs::write(&path, &png)
            .map_err(|e| format!("Failed to write screenshot file '{path}': {e}"))?;
        Ok(Some(path))
    } else {
        Ok(None)
    }
}
