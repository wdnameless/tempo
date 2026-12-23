// src-tauri/src/sync/transport.rs
//
// Folder transport for cross-device sync.
// Exports outbox journal to files, reads peer files, copies media if flag is enabled.

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Component, Path, PathBuf};
use crate::storage::assets::verify_path_inside_assets;
use rusqlite::{params, Connection};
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

fn ensure_processed_files_table(conn: &Connection) -> Result<(), String> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS sync_processed_files (
            filename TEXT PRIMARY KEY,
            media_synced INTEGER NOT NULL DEFAULT 0,
            processed_at TEXT NOT NULL
        )",
        [],
    )
    .map_err(|e| format!("Failed to ensure sync_processed_files table: {e}"))?;
    Ok(())
}

fn load_processed_files(conn: &Connection) -> Result<HashMap<String, bool>, String> {
    ensure_processed_files_table(conn)?;
    let mut stmt = conn
        .prepare("SELECT filename, media_synced FROM sync_processed_files")
        .map_err(|e| format!("Failed to prepare sync_processed_files query: {e}"))?;
    let rows = stmt
        .query_map([], |row| {
            let name: String = row.get(0)?;
            let media_synced: i64 = row.get(1)?;
            Ok((name, media_synced != 0))
        })
        .map_err(|e| format!("Failed to read sync_processed_files: {e}"))?;

    let mut out = HashMap::new();
    for r in rows {
        let (name, media_synced) = r.map_err(|e| e.to_string())?;
        out.insert(name, media_synced);
    }
    Ok(out)
}

fn mark_file_processed(conn: &Connection, filename: &str, media_synced: bool) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO sync_processed_files (filename, media_synced, processed_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(filename) DO UPDATE SET
           media_synced = CASE WHEN excluded.media_synced = 1 THEN 1 ELSE sync_processed_files.media_synced END,
           processed_at = excluded.processed_at",
        params![filename, i64::from(media_synced), now],
    )
    .map_err(|e| format!("Failed to record processed sync file {filename}: {e}"))?;
    Ok(())
}

pub fn perform_folder_sync(
    conn: &Connection,
    sync_dir: &Path,
    app_data_dir: &Path,
    media_enabled: bool,
) -> Result<SyncOutcome, String> {
    fs::create_dir_all(sync_dir)
        .map_err(|e| format!("Failed to create sync directory: {e}"))?;

    let processed_files = load_processed_files(conn)?;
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

    let mut peer_files: Vec<(String, SyncBatchFile)> = Vec::new();

    for entry in dir_entries {
        let path = entry.map_err(|e| e.to_string())?.path();
        if !path.is_dir() {
            let fname = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if fname.starts_with("journal_") && fname.ends_with(".json") {
                if let Some(&already_media_synced) = processed_files.get(fname) {
                    // C1 durable packet cursor: skip already-processed peer files
                    // without deleting shared files. Re-visit only if media sync
                    // was newly turned on for a file previously synced metadata-only.
                    if already_media_synced || !media_enabled {
                        continue;
                    }
                }
                // Read and parse
                match fs::read_to_string(&path) {
                    Ok(content) => match serde_json::from_str::<SyncBatchFile>(&content) {
                        Ok(batch) => {
                            // Don't import our own files
                            if batch.device_id != local_device_id {
                                // If we already processed metadata and the peer exported no media, skip.
                                if processed_files.contains_key(fname) && batch.media == Some(false) {
                                    continue;
                                }
                                peer_files.push((fname.to_string(), batch));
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
    peer_files.sort_by(|a, b| a.1.timestamp.cmp(&b.1.timestamp).then_with(|| a.0.cmp(&b.0)));

    let mut newly_processed: Vec<(String, bool)> = Vec::new();

    for (fname, mut batch) in peer_files {
        let mut batch_failed = false;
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
                    Err(e) => {
                        failures.push(e);
                        batch_failed = true;
                    }
                }
            }
        }
        for entry in &batch.entries {
            match merge::apply_incoming_entry(conn, entry, &local_device_id) {
                Ok((applied, conflict)) => {
                    outcome.applied += u32::from(applied);
                    outcome.conflicts += u32::from(conflict);
                }
                Err(e) => {
                    failures.push(format!("{} {}: {e}", entry.table_name, entry.row_id));
                    batch_failed = true;
                }
            }
        }
        if !batch_failed {
            let media_complete = media_enabled || batch.media == Some(false);
            newly_processed.push((fname, media_complete));
        }
    }
    if !failures.is_empty() {
        return Err(format!("Partial sync ({}): {}", failures.len(), failures[0]));
    }
    // Commit processed peer filenames ONLY after the entire sync succeeds with
    // zero failures, so partial runs or mid-sync crashes safely retry.
    for (fname, media_complete) in newly_processed {
        mark_file_processed(conn, &fname, media_complete)?;
    }
    Ok(outcome)
}
