//! Player media import: pick files via dialog, copy into `<data>/assets/player`,
//! serve via the `tempo-media` scheme (see media_protocol.rs).

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri_plugin_dialog::DialogExt;

use crate::storage::assets::verify_path_inside_assets;

const PLAYER_DIR: &str = "player";
const ALARMS_DIR: &str = "alarms";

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
}
