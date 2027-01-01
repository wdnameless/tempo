//! Player media import: pick files via dialog, copy into `<data>/assets/player`,
//! serve via the `tempo-media` scheme (see media_protocol.rs).

use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;
use tauri_plugin_dialog::DialogExt;

use crate::storage::assets::verify_path_inside_assets;

const PLAYER_DIR: &str = "player";
const ALARMS_DIR: &str = "alarms";
const MAX_GENERATED_IMAGE_BYTES: usize = 12 * 1024 * 1024;

const AUDIO_EXTS: &[&str] = &["mp3", "wav", "flac", "ogg", "m4a", "aac", "opus", "wma"];
const VIDEO_EXTS: &[&str] = &["mp4", "webm", "mkv", "mov", "avi", "m4v"];
const IMAGE_EXTS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif"];

/// A media file imported into the player library.
#[derive(Debug, Clone, Serialize)]
pub struct MediaItem {
    /// Display name (original file name).
    pub name: String,
    /// Absolute filesystem path of the imported copy — feed to `convertFileSrc(p, 'tempo-media')`.
    pub path: String,
    pub mime: String,
    pub bytes: u64,
}

/// Per-file import failure; the batch continues.
#[derive(Debug, Clone, Serialize)]
pub struct MediaImportError {
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct MediaImportOutcome {
    pub imported: Vec<MediaItem>,
    pub failed: Vec<MediaImportError>,
}

pub fn mime_for_ext(ext: &str) -> &'static str {
    match ext.to_ascii_lowercase().as_str() {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "opus" => "audio/opus",
        "wma" => "audio/x-ms-wma",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "application/octet-stream",
    }
}

/// Strips directories / traversal; returns a bare file name or None.
pub fn sanitize_file_name(raw: &str) -> Option<String> {
    let base = Path::new(raw).file_name()?.to_str()?;
    let base = base.trim();
    if base.is_empty() || base == "." || base == ".." {
        return None;
    }
    Some(base.to_string())
}

fn unique_dest(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(name).file_stem().and_then(|s| s.to_str()).unwrap_or(name);
    let ext = Path::new(name).extension().and_then(|s| s.to_str()).unwrap_or("");
    for n in 2..u32::MAX {
        let next = if ext.is_empty() {
            dir.join(format!("{stem} ({n})"))
        } else {
            dir.join(format!("{stem} ({n}).{ext}"))
        };
        if !next.exists() {
            return next;
        }
    }
    candidate
}

/// Copies one file into the player assets dir. Pure over `player_dir` for tests.
pub fn import_one(player_dir: &Path, source: &Path) -> Result<MediaItem, String> {
    let raw_name = source.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let name = sanitize_file_name(raw_name).ok_or_else(|| "bad file name".to_string())?;
    let ext = Path::new(&name).extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if !AUDIO_EXTS.contains(&ext.as_str()) && !VIDEO_EXTS.contains(&ext.as_str()) {
        return Err(format!("unsupported extension: .{ext}"));
    }
    std::fs::create_dir_all(player_dir).map_err(|e| format!("mkdir: {e}"))?;
    let dest = unique_dest(player_dir, &name);
    // Safety: dest is built from a sanitized bare name inside player_dir; verify anyway.
    verify_path_inside_assets(player_dir, &dest).map_err(|e| format!("path: {e}"))?;
    let bytes = std::fs::copy(source, &dest).map_err(|e| format!("copy: {e}"))?;
    let rel = dest.to_string_lossy().to_string();
    Ok(MediaItem { name, path: rel, mime: mime_for_ext(&ext).to_string(), bytes })
}

#[tauri::command]
pub async fn media_pick_files(app: tauri::AppHandle) -> Result<MediaImportOutcome, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .add_filter("Audio", AUDIO_EXTS)
        .add_filter("Video", VIDEO_EXTS)
        .pick_files(move |paths| {
            let _ = tx.send(paths.unwrap_or_default().into_iter().map(|p| p.to_string()).collect::<Vec<_>>());
        });
    let picked: Vec<String> = rx.await.map_err(|e| format!("dialog failed: {e}"))?;

    let assets = crate::storage::assets_path(&app)?;
    let player_dir = assets.join(PLAYER_DIR);
    let mut imported = Vec::new();
    let mut failed = Vec::new();
    for p in picked {
        let src = PathBuf::from(&p);
        let label = src.file_name().and_then(|s| s.to_str()).unwrap_or(&p).to_string();
        match import_one(&player_dir, &src) {
            Ok(item) => imported.push(item),
            Err(reason) => failed.push(MediaImportError { name: label, reason }),
        }
    }
    Ok(MediaImportOutcome { imported, failed })
}

#[tauri::command]
pub async fn pick_alarm_media_file(app: tauri::AppHandle) -> Result<Option<MediaItem>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut exts = Vec::with_capacity(IMAGE_EXTS.len() + VIDEO_EXTS.len());
    exts.extend_from_slice(IMAGE_EXTS);
    exts.extend_from_slice(VIDEO_EXTS);
    app.dialog()
        .file()
        .add_filter("Media (Photo, GIF, Video)", &exts)
        .pick_file(move |path| {
            let _ = tx.send(path.map(|p| p.to_string()));
        });
    let Some(picked) = rx.await.map_err(|e| format!("dialog failed: {e}"))? else {
        return Ok(None);
    };

    let src = PathBuf::from(&picked);
    let raw_name = src.file_name().and_then(|s| s.to_str()).unwrap_or("");
    let name = sanitize_file_name(raw_name).ok_or_else(|| "bad file name".to_string())?;
    let ext = Path::new(&name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !IMAGE_EXTS.contains(&ext.as_str()) && !VIDEO_EXTS.contains(&ext.as_str()) {
        return Err(format!("unsupported extension: .{ext}"));
    }

    let assets = crate::storage::assets_path(&app)?;
    let alarms_dir = assets.join(ALARMS_DIR);
    std::fs::create_dir_all(&alarms_dir).map_err(|e| format!("mkdir: {e}"))?;
    let dest = unique_dest(&alarms_dir, &name);
    verify_path_inside_assets(&alarms_dir, &dest).map_err(|e| format!("path: {e}"))?;
    let bytes = std::fs::copy(&src, &dest).map_err(|e| format!("copy: {e}"))?;
    Ok(Some(MediaItem {
        name,
        path: dest.to_string_lossy().to_string(),
        mime: mime_for_ext(&ext).to_string(),
        bytes,
    }))
}

// Only the importer's absolute, direct-child paths qualify. Never resolve a
// user-entered URL or relative path to a same-named file in the import folder.
fn delete_alarm_media_file_in_dir(alarms_dir: &Path, raw_path: &str) -> Result<bool, String> {
    let path = Path::new(raw_path);
    if !path.is_absolute() || path.parent() != Some(alarms_dir) {
        return Err("outside alarms media dir".into());
    }
    let ext = path.extension().and_then(|s| s.to_str()).unwrap_or("").to_ascii_lowercase();
    if !IMAGE_EXTS.contains(&ext.as_str()) && !VIDEO_EXTS.contains(&ext.as_str()) {
        return Err("not alarm media".into());
    }
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("stat: {e}")),
        Ok(meta) if !meta.is_file() => return Err("not a regular file".into()),
        Ok(_) => {}
    }
    let assets = alarms_dir.parent().ok_or("missing assets directory")?;
    verify_path_inside_assets(assets, alarms_dir)?;
    verify_path_inside_assets(alarms_dir, path)?;
    std::fs::remove_file(path).map_err(|e| format!("delete: {e}"))?;
    Ok(true)
}

/// Detects real image file format from leading magic bytes so HTML error pages
/// are never persisted as corrupt image files.
pub fn detect_image_ext_from_bytes(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("jpg");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("webp");
    }
    if bytes.len() >= 6 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        return Some("gif");
    }
    None
}

fn slugify_media_stem(raw: &str) -> String {
    let mut out = String::with_capacity(32);
    let mut last_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= 32 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "alarm".to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn save_alarm_image_bytes(
    alarms_dir: &Path,
    title_or_prompt: &str,
    bytes: &[u8],
) -> Result<MediaItem, String> {
    if bytes.is_empty() {
        return Err("empty_image_response".into());
    }
    if bytes.len() > MAX_GENERATED_IMAGE_BYTES {
        return Err("image_too_large".into());
    }
    let ext = detect_image_ext_from_bytes(bytes).ok_or_else(|| "invalid_image_data".to_string())?;
    std::fs::create_dir_all(alarms_dir).map_err(|e| format!("mkdir: {e}"))?;
    let stem = slugify_media_stem(title_or_prompt);
    let ts = chrono::Utc::now().timestamp_millis();
    let name = format!("gen-{stem}-{ts}.{ext}");
    let dest = unique_dest(alarms_dir, &name);
    verify_path_inside_assets(alarms_dir, &dest).map_err(|e| format!("path: {e}"))?;
    std::fs::write(&dest, bytes).map_err(|e| format!("write: {e}"))?;
    Ok(MediaItem {
        name,
        path: dest.to_string_lossy().to_string(),
        mime: mime_for_ext(ext).to_string(),
        bytes: bytes.len() as u64,
    })
}

async fn try_gemini_image_gen(
    client: &reqwest::Client,
    api_key: &str,
    styled_prompt: &str,
) -> Option<Vec<u8>> {
    let key = api_key.trim();
    if key.is_empty() {
        return None;
    }
    for model in ["gemini-2.5-flash-image", "gemini-2.0-flash-exp-image-generation"] {
        let url = format!(
            "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        );
        let payload = serde_json::json!({
            "contents": [{
                "role": "user",
                "parts": [{ "text": styled_prompt }]
            }],
            "generationConfig": {
                "responseModalities": ["IMAGE"]
            }
        });
        let Ok(resp) = client
            .post(&url)
            .header("x-goog-api-key", key)
            .json(&payload)
            .send()
            .await
        else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(body) = resp.json::<serde_json::Value>().await else {
            continue;
        };
        let Some(parts) = body
            .pointer("/candidates/0/content/parts")
            .and_then(|v| v.as_array())
        else {
            continue;
        };
        for part in parts {
            let inline = part.get("inlineData").or_else(|| part.get("inline_data"));
            if let Some(b64) = inline.and_then(|d| d.get("data")).and_then(|v| v.as_str()) {
                if let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(b64.trim()) {
                    if detect_image_ext_from_bytes(&decoded).is_some() {
                        return Some(decoded);
                    }
                }
            }
        }
    }
    None
}

async fn try_openai_image_gen(
    client: &reqwest::Client,
    base_url: &str,
    api_key: &str,
    styled_prompt: &str,
) -> Option<Vec<u8>> {
    let base = base_url.trim().trim_end_matches('/');
    let key = api_key.trim();
    if base.is_empty() || key.is_empty() || base.contains("generativelanguage.googleapis.com") {
        return None;
    }
    let url = format!("{base}/images/generations");
    for model in ["gpt-image-1", "dall-e-3"] {
        let payload = serde_json::json!({
            "model": model,
            "prompt": styled_prompt,
            "n": 1,
            "size": "1024x1024",
            "response_format": "b64_json"
        });
        let req = crate::ai::apply_provider_headers(
            client.post(&url).bearer_auth(key).json(&payload),
            &url,
        );
        let Ok(resp) = req.send().await else {
            continue;
        };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(body) = resp.json::<serde_json::Value>().await else {
            continue;
        };
        if let Some(b64) = body.pointer("/data/0/b64_json").and_then(|v| v.as_str()) {
            if let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(b64.trim()) {
                if detect_image_ext_from_bytes(&decoded).is_some() {
                    return Some(decoded);
                }
            }
        }
        if let Some(img_url) = body.pointer("/data/0/url").and_then(|v| v.as_str()) {
            if let Ok(r) = client.get(img_url).send().await {
                if r.status().is_success() {
                    if let Ok(bytes) = r.bytes().await {
                        if detect_image_ext_from_bytes(&bytes).is_some() {
                            return Some(bytes.to_vec());
                        }
                    }
                }
            }
        }
    }
    None
}

async fn try_pollinations_image_gen(
    client: &reqwest::Client,
    styled_prompt: &str,
) -> Result<Vec<u8>, String> {
    let encoded =
        percent_encoding::utf8_percent_encode(styled_prompt, percent_encoding::NON_ALPHANUMERIC);
    let seed = (chrono::Utc::now().timestamp_millis() % 999_999).abs();
    let url = format!(
        "https://image.pollinations.ai/prompt/{encoded}?width=768&height=512&nologo=true&seed={seed}"
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("image_network_error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("image_http_{}", resp.status().as_u16()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("image_read_error: {e}"))?;
    if detect_image_ext_from_bytes(&bytes).is_none() {
        return Err("image_invalid_payload".into());
    }
    Ok(bytes.to_vec())
}

/// Generates a clean alarm illustration and persists it inside `<data>/assets/alarms/`.
/// Tries Gemini native image generation, then OpenAI-compatible `/images/generations`,
/// then a zero-config public fallback so the user gets an image in one click.
#[tauri::command]
pub async fn generate_alarm_image(
    app: tauri::AppHandle,
    prompt: String,
    title: Option<String>,
    provider_id: Option<String>,
    base_url: Option<String>,
) -> Result<MediaItem, String> {
    let clean_prompt = prompt.trim();
    if clean_prompt.is_empty() {
        return Err("empty_prompt: укажите описание или название будильника".into());
    }
    let styled_prompt = format!(
        "Minimalist modern editorial illustration, clean composition, crisp lighting, no text or watermarks: {clean_prompt}"
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(35))
        .connect_timeout(Duration::from_secs(8))
        .user_agent("Tempo-Desktop/1.0")
        .build()
        .map_err(|e| format!("http_client_error: {e}"))?;

    let mut image_bytes: Option<Vec<u8>> = None;

    // 1. Gemini native image generation if Live/Google key is available
    if let Some(gemini_key) = crate::credentials::get_live().filter(|k| !k.trim().is_empty()) {
        image_bytes = try_gemini_image_gen(&client, &gemini_key, &styled_prompt).await;
    }

    // 2. OpenAI-compatible /images/generations using active profile or legacy AI key
    if image_bytes.is_none() {
        if let Some(id) = provider_id.as_deref().filter(|s| !s.trim().is_empty()) {
            if let Ok((url, key)) = crate::providers::resolve(id) {
                image_bytes = try_openai_image_gen(&client, &url, &key, &styled_prompt).await;
            }
        } else if let Some(key) = crate::credentials::get().filter(|k| !k.trim().is_empty()) {
            let url = base_url
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("https://api.openai.com/v1");
            image_bytes = try_openai_image_gen(&client, url, &key, &styled_prompt).await;
        }
    }

    // 3. Zero-config public fallback
    let final_bytes = match image_bytes {
        Some(bytes) => bytes,
        None => try_pollinations_image_gen(&client, &styled_prompt).await?,
    };

    let assets = crate::storage::assets_path(&app)?;
    let alarms_dir = assets.join(ALARMS_DIR);
    let label = title
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(clean_prompt);
    save_alarm_image_bytes(&alarms_dir, label, &final_bytes)
}

/// Downloads a remote image/GIF URL OR copies an existing local image/GIF file
/// into `<data>/assets/alarms/` so attached media renders reliably and works offline.
#[tauri::command]
pub async fn save_alarm_media_from_url(
    app: tauri::AppHandle,
    url: String,
    title: Option<String>,
) -> Result<MediaItem, String> {
    let trimmed = url.trim().trim_matches('"').trim_matches('\'');
    let assets = crate::storage::assets_path(&app)?;
    let alarms_dir = assets.join(ALARMS_DIR);

    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        let local_path = std::path::Path::new(trimmed);
        if !local_path.is_file() {
            return Err("invalid_url_or_missing_local_file".into());
        }
        let ext = local_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if !matches!(
            ext.as_str(),
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "mp4" | "webm" | "mov"
        ) {
            return Err("unsupported_local_media_extension".into());
        }
        let meta = std::fs::metadata(local_path)
            .map_err(|e| format!("local_media_stat_error: {e}"))?;
        if meta.len() > 25 * 1024 * 1024 {
            return Err("local_media_too_large".into());
        }
        let bytes = std::fs::read(local_path)
            .map_err(|e| format!("local_media_read_error: {e}"))?;
        return save_alarm_image_bytes(
            &alarms_dir,
            title
                .as_deref()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| local_path.file_stem().and_then(|s| s.to_str()))
                .unwrap_or("alarm"),
            &bytes,
        );
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .connect_timeout(Duration::from_secs(8))
        .user_agent("Tempo-Desktop/1.0")
        .build()
        .map_err(|e| format!("http_client_error: {e}"))?;

    let resp = client
        .get(trimmed)
        .send()
        .await
        .map_err(|e| format!("download_error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("download_http_{}", resp.status().as_u16()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("download_read_error: {e}"))?;
    save_alarm_image_bytes(&alarms_dir, title.as_deref().unwrap_or("alarm"), &bytes)
}

#[tauri::command]
pub async fn delete_alarm_media_file(app: tauri::AppHandle, path: String) -> Result<bool, String> {
    let assets = crate::storage::assets_path(&app)?;
    delete_alarm_media_file_in_dir(&assets.join(ALARMS_DIR), &path)
}

#[tauri::command]
pub async fn media_delete_import(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let clean = sanitize_file_name(&name).ok_or_else(|| "bad file name".to_string())?;
    let assets = crate::storage::assets_path(&app)?;
    let player_dir = assets.join(PLAYER_DIR);
    let target = player_dir.join(&clean);
    let canonical = verify_path_inside_assets(&player_dir, &target).map_err(|e| format!("path: {e}"))?;
    if !canonical.is_file() {
        return Err("not found".to_string());
    }
    std::fs::remove_file(&canonical).map_err(|e| format!("delete: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tempo-media-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn mime_mapping_covers_player_exts() {
        assert_eq!(mime_for_ext("mp3"), "audio/mpeg");
        assert_eq!(mime_for_ext("FLAC"), "audio/flac");
        assert_eq!(mime_for_ext("mkv"), "video/x-matroska");
        assert_eq!(mime_for_ext("xyz"), "application/octet-stream");
    }

    #[test]
    fn sanitize_rejects_traversal_and_dirs() {
        assert_eq!(sanitize_file_name("track.mp3"), Some("track.mp3".into()));
        assert_eq!(sanitize_file_name("C:\\music\\a.mp3"), Some("a.mp3".into()));
        assert_eq!(sanitize_file_name("../../x.mp3"), Some("x.mp3".into()));
        assert_eq!(sanitize_file_name(".."), None);
        assert_eq!(sanitize_file_name(""), None);
    }

    #[test]
    fn import_copies_dedupes_and_rejects_bad_ext() {
        let root = tmp_dir("import");
        let src_dir = root.join("src");
        let player_dir = root.join("player");
        std::fs::create_dir_all(&src_dir).unwrap();
        std::fs::write(src_dir.join("a.mp3"), b"fake-audio").unwrap();
        std::fs::write(src_dir.join("b.txt"), b"nope").unwrap();

        let ok = import_one(&player_dir, &src_dir.join("a.mp3")).unwrap();
        assert_eq!(ok.mime, "audio/mpeg");
        assert!(player_dir.join("a.mp3").exists());

        // Same name again → deduped, both exist.
        let dup = import_one(&player_dir, &src_dir.join("a.mp3")).unwrap();
        assert_ne!(ok.path, dup.path);
        assert!(player_dir.join("a (2).mp3").exists());

        let err = import_one(&player_dir, &src_dir.join("b.txt")).unwrap_err();
        assert!(err.contains("unsupported"), "{err}");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn delete_alarm_media_removes_inside_dir_and_blocks_outside() {
        let root = tmp_dir("alarm-delete");
        let alarms_dir = root.join("alarms");
        let outside = root.join("secret.gif");
        std::fs::create_dir_all(&alarms_dir).unwrap();
        std::fs::write(&outside, b"keep-me").unwrap();

        let target = alarms_dir.join("wake.gif");
        std::fs::write(&target, b"gif89a").unwrap();

        assert!(delete_alarm_media_file_in_dir(&alarms_dir, target.to_str().unwrap()).unwrap());
        assert!(!target.exists());
        // Already gone -> Ok(false)
        assert!(!delete_alarm_media_file_in_dir(&alarms_dir, target.to_str().unwrap()).unwrap());
        // Outside alarms_dir -> refused, file untouched
        let err = delete_alarm_media_file_in_dir(&alarms_dir, outside.to_str().unwrap()).unwrap_err();
        assert!(err.contains("outside"), "{err}");
        assert!(outside.exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn alarm_cleanup_only_removes_explicit_imports() {
        let root = tmp_dir("alarm-targeted");
        let alarms_dir = root.join("alarms");
        std::fs::create_dir_all(&alarms_dir).unwrap();
        let kept = alarms_dir.join("keep.png");
        let draft = alarms_dir.join("unsaved.mp4");
        let other = alarms_dir.join("notes.txt");
        let old = alarms_dir.join("old.gif");
        for file in [&kept, &draft, &other, &old] {
            std::fs::write(file, b"data").unwrap();
        }

        for path in ["keep.png", "../keep.png", other.to_str().unwrap()] {
            assert!(delete_alarm_media_file_in_dir(&alarms_dir, path).is_err());
        }
        assert!(delete_alarm_media_file_in_dir(&alarms_dir, old.to_str().unwrap()).unwrap());
        assert!(!old.exists());
        assert!(kept.exists() && draft.exists() && other.exists());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn detects_image_magic_and_rejects_html() {
        assert_eq!(detect_image_ext_from_bytes(b"\x89PNG\r\n\x1a\nxxxx"), Some("png"));
        assert_eq!(detect_image_ext_from_bytes(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(detect_image_ext_from_bytes(b"RIFF1234WEBP"), Some("webp"));
        assert_eq!(detect_image_ext_from_bytes(b"GIF89a1234"), Some("gif"));
        assert_eq!(detect_image_ext_from_bytes(b"<!DOCTYPE html>"), None);
        assert_eq!(detect_image_ext_from_bytes(b""), None);
    }

    #[test]
    fn save_alarm_image_bytes_persists_valid_png_inside_alarms_dir() {
        let root = tmp_dir("alarm-gen-save");
        let alarms_dir = root.join("alarms");
        let fake_png = b"\x89PNG\r\n\x1a\n0123456789";

        let item = save_alarm_image_bytes(&alarms_dir, "Car Wash", fake_png).unwrap();
        assert_eq!(item.mime, "image/png");
        assert!(item.name.starts_with("gen-car-wash-"));
        assert!(Path::new(&item.path).exists());

        assert!(save_alarm_image_bytes(&alarms_dir, "bad", b"<html>nope</html>").is_err());

        let _ = std::fs::remove_dir_all(&root);
    }
}
