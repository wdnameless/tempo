// src-tauri/src/sync/transport.rs
//
// Folder transport for cross-device sync.
// Exports outbox journal to files, reads peer files, copies media if flag is enabled.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use crate::storage::assets::verify_path_inside_assets;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::journal::{self, JournalEntry};
use super::merge;
use super::SyncOutcome;
use crate::storage::repo;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncBatchFile {
    pub version: u32,
    pub device_id: String,
    pub timestamp: String,
    pub entries: Vec<JournalEntry>,
    // Old journals did not distinguish metadata-only exports from missing files.
    #[serde(default)]
    pub media: Option<bool>,
}

// Only recordings carry transferable files. A note's `path` is a vault key.
fn recording_path(entry: &mut JournalEntry, root: &Path, exporting: bool) -> Result<Option<PathBuf>, String> {
    if entry.table_name != "recordings" {
        return Ok(None);
    }
    let Some(payload) = &mut entry.payload else { return Ok(None) };
    let mut row: serde_json::Value = serde_json::from_str(payload).map_err(|e| e.to_string())?;
    let Some(raw) = row["file_path"].as_str().filter(|s| !s.is_empty()) else { return Ok(None) };
    let path = Path::new(raw);
    let rel = if exporting && path.is_absolute() {
        path.strip_prefix(root).map_err(|_| "Recording outside local profile")?
    } else {
        path
    };
    if !rel.components().all(|c| matches!(c, Component::Normal(_)))
        || !(rel.starts_with("assets") || rel.starts_with("recordings"))
        || !matches!(rel.extension().and_then(|e| e.to_str()), Some("wav" | "mp4"))
        || raw.contains(':') && !path.is_absolute()
    {
        return Err("Unsupported recording path; media unavailable".into());
    }
    let rel = rel.to_owned();
    let local = root.join(&rel);
    verify_path_inside_assets(root, &local)?;
    row["file_path"] = if exporting {
        rel.to_string_lossy().replace('\\', "/").into()
    } else {
        serde_json::to_value(local).map_err(|e| e.to_string())?
    };
    *payload = row.to_string();
    Ok(Some(rel))
}

// Recordings have immutable UUID names. Never overwrite an original or expose
// a partial destination to a retry, even if the two roots alias one another.
fn copy_recording(from: &Path, to: &Path, rel: &Path) -> Result<bool, String> {
    let source = from.join(rel);
    let dest = to.join(rel);
    verify_path_inside_assets(from, &source)?;
    verify_path_inside_assets(to, &dest)?;
    let transfer = || -> std::io::Result<bool> {
        if dest.try_exists()? {
            if dest.is_file() && fs::metadata(&dest)?.len() == fs::metadata(&source)?.len() {
                return Ok(false);
            }
            return Err(std::io::Error::other("Existing recording has a different size"));
        }
        let mut input = fs::File::open(&source)?;
        let parent = dest.parent().unwrap();
        fs::create_dir_all(parent)?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
        std::io::copy(&mut input, &mut tmp)?;
        tmp.persist_noclobber(&dest)?;
        Ok(true)
    };
    transfer().map_err(|e| format!("Recording {}: {e}", rel.display()))
}

fn media_paths(entries: &mut [JournalEntry], root: &Path, exporting: bool) -> Result<BTreeSet<PathBuf>, String> {
    let mut paths = BTreeSet::new();
    for entry in entries {
        if let Some(rel) = recording_path(entry, root, exporting)? {
            if entry.op == "delete" {
                paths.remove(&rel);
            } else {
                paths.insert(rel);
            }
        }
    }
    Ok(paths)
}

pub fn perform_folder_sync(
    conn: &Connection,
    sync_dir: &Path,
    app_data_dir: &Path,
    media_enabled: bool,
) -> Result<SyncOutcome, String> {
    fs::create_dir_all(sync_dir)
        .map_err(|e| format!("Failed to create sync directory: {e}"))?;

    let local_device_id = repo::pref_device_id(conn)?;
    let mut outcome = SyncOutcome::default();

    let media_dir = sync_dir.join("media");
    let mut pending = journal::read_pending_entries(conn)?;
    if !pending.is_empty() {
        let max_id = pending.iter().map(|e| e.id).max().unwrap();
        let paths = media_paths(&mut pending, app_data_dir, true)?;
        if media_enabled {
            for rel in paths {
                outcome.media_copied += u32::from(copy_recording(app_data_dir, &media_dir, &rel)?);
            }
        }

        // Publish only after all referenced files are available. An export
        // failure leaves the outbox intact; unrelated peer failures do not resend it.
        let timestamp = chrono::Utc::now().to_rfc3339().replace(':', "-");
        let filename = format!("journal_{local_device_id}_{timestamp}.json");
        let batch = SyncBatchFile {
            version: 1,
            device_id: local_device_id.clone(),
            timestamp,
            entries: pending,
            media: Some(media_enabled),
        };
        let mut tmp = tempfile::NamedTempFile::new_in(sync_dir).map_err(|e| e.to_string())?;
        serde_json::to_writer(&mut tmp, &batch).map_err(|e| e.to_string())?;
        tmp.persist_noclobber(sync_dir.join(filename)).map_err(|e| e.to_string())?;
        journal::mark_entries_applied(conn, max_id)?;
        outcome.sent = batch.entries.len() as u32;
    }

    let mut failures = Vec::new();
    let dir_entries = fs::read_dir(sync_dir)
        .map_err(|e| format!("Failed to read sync directory: {e}"))?;

    let mut peer_files: Vec<SyncBatchFile> = Vec::new();

    for entry in dir_entries {
        let path = entry.map_err(|e| e.to_string())?.path();
        if !path.is_dir() {
            let fname = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if fname.starts_with("journal_") && fname.ends_with(".json") {
                // Read and parse
                match fs::read_to_string(&path) {
                    Ok(content) => match serde_json::from_str::<SyncBatchFile>(&content) {
                        Ok(batch) => {
                            // Don't import our own files
                            if batch.device_id != local_device_id {
                                peer_files.push(batch);
                            }
                        }
                        Err(e) => {
                            // File is corrupt or half-written: report and skip, never apply partially
                            failures.push(format!("{fname}: {e}"));
                        }
                    },
                    Err(e) => {
                        failures.push(format!("{fname}: {e}"));
                    }
                }
            }
        }
    }

    // Sort peer files by timestamp so changes apply chronologically
    peer_files.sort_by(|a, b| a.timestamp.cmp(&b.timestamp));

    for mut batch in peer_files {
        outcome.received += batch.entries.len() as u32;
        let paths = match media_paths(&mut batch.entries, app_data_dir, false) {
            Ok(paths) => paths,
            Err(e) => {
                failures.push(format!("{}: {e}", batch.timestamp));
                continue;
            }
        };
        if media_enabled && batch.media != Some(false) {
            for rel in paths {
                if batch.media.is_none() && !media_dir.join(&rel).exists() {
                    continue;
                }
                match copy_recording(&media_dir, app_data_dir, &rel) {
                    Ok(copied) => outcome.media_copied += u32::from(copied),
                    Err(e) => failures.push(e),
                }
            }
        }
        for entry in &batch.entries {
            match merge::apply_incoming_entry(conn, entry, &local_device_id) {
                Ok((applied, conflict)) => {
                    outcome.applied += u32::from(applied);
                    outcome.conflicts += u32::from(conflict);
                }
                Err(e) => failures.push(format!("{} {}: {e}", entry.table_name, entry.row_id)),
            }
        }
    }
    if !failures.is_empty() {
        return Err(format!("Partial sync ({}): {}", failures.len(), failures[0]));
    }
    Ok(outcome)
}
