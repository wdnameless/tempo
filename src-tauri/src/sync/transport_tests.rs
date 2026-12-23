// src-tauri/src/sync/transport_tests.rs
//
// Tests for folder transport and media flag.

#[cfg(test)]
mod tests {
    use std::fs;
    use tempfile::tempdir;
    use serde_json::json;

    use crate::storage::migrations::migrate;
    use crate::storage::repo;
    use crate::sync::transport::perform_folder_sync;
    use crate::sync::{set_sync_media, set_sync_transport, sync_now_internal};
    use rusqlite::Connection;

    fn setup_mem_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn test_folder_transport_two_devices_bidirectional_and_corrupt_file_skipped() {
        let tmp = tempdir().unwrap();
        let sync_dir = tmp.path().join("sync_folder");
        let app_data_a = tmp.path().join("app_data_a");
        let app_data_b = tmp.path().join("app_data_b");
        fs::create_dir_all(&sync_dir).unwrap();
        fs::create_dir_all(&app_data_a).unwrap();
        fs::create_dir_all(&app_data_b).unwrap();

        // Device A
        let conn_a = setup_mem_db();
        let dev_a = repo::pref_device_id(&conn_a).unwrap();

        // Device B
        let conn_b = setup_mem_db();
        let dev_b = repo::pref_device_id(&conn_b).unwrap();
        assert_ne!(dev_a, dev_b);

        // A creates task A1
        repo::insert(&conn_a, "tasks", &json!({
            "id": "task-A1",
            "title": "Task by A",
            "updated_at": "2026-09-20T12:00:00Z"
        })).unwrap();

        // B creates task B1
        repo::insert(&conn_b, "tasks", &json!({
            "id": "task-B1",
            "title": "Task by B",
            "updated_at": "2026-09-20T12:05:00Z"
        })).unwrap();

        let outcome_a = perform_folder_sync(&conn_a, &sync_dir, &app_data_a, false).unwrap();
        assert_eq!(outcome_a.sent, 1);

        // A broken peer must not block valid peers or look like a clean sync.
        let corrupt_path = sync_dir.join("journal_corrupt_device_123.json");
        fs::write(&corrupt_path, b"{").unwrap();
        let err = perform_folder_sync(&conn_b, &sync_dir, &app_data_b, false).unwrap_err();
        assert!(err.contains("journal_corrupt_device_123.json"));
        fs::remove_file(corrupt_path).unwrap();
        let retry = perform_folder_sync(&conn_b, &sync_dir, &app_data_b, false).unwrap();
        assert_eq!(retry.sent, 0);
        assert_eq!(retry.received, 1);

        // Verify B now has task-A1
        let row_on_b = repo::get(&conn_b, "tasks", "task-A1").unwrap();
        assert!(row_on_b.is_some(), "B must have received task-A1 from A");

        // Perform sync on A again: A should import B1
        let outcome_a2 = perform_folder_sync(&conn_a, &sync_dir, &app_data_a, false).unwrap();
        assert_eq!(outcome_a2.received, 1, "A received B's entry");
        assert_eq!(outcome_a2.applied, 1, "A applied B's entry");

        // Verify A now has task-B1
        let row_on_a = repo::get(&conn_a, "tasks", "task-B1").unwrap();
        assert!(row_on_a.is_some(), "A must have received task-B1 from B");

        // Check outbox on A is now empty (applied marked)
        let outbox_a = repo::list(&conn_a, "sync_outbox", false).unwrap();
        assert_eq!(outbox_a.len(), 0, "Outbox should be drained after export");
    }

    #[test]
    fn test_media_flag_off_prevents_file_copy_and_media_flag_on_copies() {
        let tmp = tempdir().unwrap();
        let sync_dir = tmp.path().join("sync_folder");
        let app_data_a = tmp.path().join("app_data_a");
        let app_data_b = tmp.path().join("app_data_b");
        fs::create_dir_all(&sync_dir).unwrap();
        fs::create_dir_all(&app_data_a).unwrap();
        fs::create_dir_all(&app_data_b).unwrap();

        // Create a media file on A
        let audio_rel = "recordings/note1.wav";
        let local_audio_file = app_data_a.join(audio_rel);
        fs::create_dir_all(local_audio_file.parent().unwrap()).unwrap();
        fs::write(&local_audio_file, b"FAKE_AUDIO_DATA_12345").unwrap();

        let conn_a = setup_mem_db();
        repo::insert(&conn_a, "recordings", &json!({
            "id": "rec-01",
            "title": "Voice Memo",
            "kind": "audio",
            "file_path": audio_rel,
            "duration_sec": 5.0
        })).unwrap();

        // Case 1: media_enabled = false -> no file copied to sync_dir/media
        let outcome_no_media = perform_folder_sync(&conn_a, &sync_dir, &app_data_a, false).unwrap();
        assert_eq!(outcome_no_media.media_copied, 0);
        let sync_media_file = sync_dir.join("media").join(audio_rel);
        assert!(!sync_media_file.exists(), "When media flag is OFF, files must NOT leave device");

        // Insert another recording on A
        let audio_rel2 = "recordings/note2.wav";
        let local_audio_file2 = app_data_a.join(audio_rel2);
        fs::write(&local_audio_file2, b"FAKE_AUDIO_DATA_67890").unwrap();
        repo::insert(&conn_a, "recordings", &json!({
            "id": "rec-02",
            "title": "Voice Memo 2",
            "kind": "audio",
            "file_path": audio_rel2,
            "duration_sec": 10.0
        })).unwrap();

        // Case 2: media_enabled = true -> file copied
        let outcome_with_media = perform_folder_sync(&conn_a, &sync_dir, &app_data_a, true).unwrap();
        assert_eq!(outcome_with_media.media_copied, 1);
        let sync_media_file2 = sync_dir.join("media").join(audio_rel2);
        assert!(sync_media_file2.exists(), "When media flag is ON, file MUST be copied to sync folder");

        // Now B syncs with media enabled
        let conn_b = setup_mem_db();
        let outcome_b = perform_folder_sync(&conn_b, &sync_dir, &app_data_b, true).unwrap();
        assert!(outcome_b.media_copied >= 1);
        let dest_audio_b = app_data_b.join(audio_rel2);
        assert!(dest_audio_b.exists(), "Media file must be transferred to device B");
        assert_eq!(fs::read(&dest_audio_b).unwrap(), b"FAKE_AUDIO_DATA_67890");
    }

    #[test]
    fn absolute_recordings_survive_failed_export_retry_and_repeated_import() {
        let tmp = tempdir().unwrap();
        let shared = tmp.path().join("shared");
        let a = tmp.path().join("a");
        let b = tmp.path().join("b");
        let sender = setup_mem_db();
        let receiver = setup_mem_db();
        let files = [("audio", "assets/audio/voice.wav"), ("screen", "assets/screen/demo.mp4")];
        for (kind, rel) in files {
            let path = a.join(rel);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, kind).unwrap();
            repo::insert(&sender, "recordings", &json!({
                "id": kind, "kind": kind, "title": kind, "file_path": path, "duration_sec": 1.0
            })).unwrap();
        }
        fs::create_dir_all(&shared).unwrap();
        let blocked = shared.join("media");
        fs::write(&blocked, b"not a directory").unwrap();
        set_sync_transport(&sender, "folder", shared.to_str()).unwrap();
        set_sync_media(&sender, true).unwrap();
        assert!(sync_now_internal(&sender, &a).is_err());
        let status = crate::sync::get_sync_status(&sender).unwrap();
        assert_eq!(status.pending, 2);
        assert!(status.last_sync.is_none());
        assert_eq!(fs::read_dir(&shared).unwrap().count(), 1);
        fs::remove_file(blocked).unwrap();

        assert_eq!(sync_now_internal(&sender, &a).unwrap().media_copied, 2);
        for expected in [2, 0] {
            let result = perform_folder_sync(&receiver, &shared, &b, true).unwrap();
            assert_eq!(result.media_copied, expected);
            for (kind, rel) in files {
                assert_eq!(fs::read(a.join(rel)).unwrap(), kind.as_bytes());
                assert_eq!(fs::read(b.join(rel)).unwrap(), kind.as_bytes());
                let row = repo::get(&receiver, "recordings", kind).unwrap().unwrap();
                assert_eq!(row["file_path"], json!(b.join(rel)));
            }
        }
    }

    #[test]
    fn metadata_only_rebases_recordings_without_copying_note_paths() {
        let tmp = tempdir().unwrap();
        let shared = tmp.path().join("shared");
        let a = tmp.path().join("a");
        let b = tmp.path().join("b");
        let sender = setup_mem_db();
        let receiver = setup_mem_db();
        let rel = "assets/audio/voice.wav";
        repo::insert(&sender, "recordings", &json!({
            "id": "r", "kind": "audio", "title": "voice", "file_path": a.join(rel), "duration_sec": 1.0
        })).unwrap();
        perform_folder_sync(&sender, &shared, &a, false).unwrap();
        perform_folder_sync(&receiver, &shared, &b, true).unwrap();
        let row = repo::get(&receiver, "recordings", "r").unwrap().unwrap();
        assert_eq!(row["file_path"], json!(b.join(rel)));
        assert!(!b.join(rel).exists());

        fs::create_dir_all(&a).unwrap();
        fs::write(a.join("note.md"), b"local").unwrap();
        repo::insert(&sender, "notes", &json!({
            "id": "n", "title": "note", "body_md": "test", "path": "note.md"
        })).unwrap();
        perform_folder_sync(&sender, &shared, &a, true).unwrap();
        assert!(!shared.join("media/note.md").exists());
    }

    #[test]
    fn test_sync_now_wrapper_and_settings() {
        let tmp = tempdir().unwrap();
        let sync_dir = tmp.path().join("sync_dir");
        fs::create_dir_all(&sync_dir).unwrap();

        let conn = setup_mem_db();

        // Without transport configured
        let err = sync_now_internal(&conn, tmp.path()).unwrap_err();
        assert_eq!(err, "no_transport");

        // Configure transport
        set_sync_transport(&conn, "folder", Some(sync_dir.to_str().unwrap())).unwrap();
        set_sync_media(&conn, true).unwrap();

        // Sync now
        let outcome = sync_now_internal(&conn, tmp.path()).unwrap();
        assert_eq!(outcome.sent, 0);

        // Verify status
        let status = crate::sync::get_sync_status(&conn).unwrap();
        assert_eq!(status.transport, "folder");
        assert!(status.media);
        assert!(status.last_sync.is_some());
    }

    #[test]
    fn repeated_sync_skips_processed_peer_files_without_deleting_them_and_retries_on_failure() {
        let tmp = tempdir().unwrap();
        let sync_dir = tmp.path().join("sync_folder");
        let app_data_a = tmp.path().join("app_data_a");
        let app_data_b = tmp.path().join("app_data_b");
        fs::create_dir_all(&sync_dir).unwrap();
        fs::create_dir_all(&app_data_a).unwrap();
        fs::create_dir_all(&app_data_b).unwrap();

        let conn_a = setup_mem_db();
        let conn_b = setup_mem_db();

        repo::insert(&conn_a, "notes", &json!({
            "id": "note-sync-1",
            "title": "Shared Note",
            "body_md": "Hello from A",
            "path": "shared-note.md",
            "updated_at": "2026-12-22T12:00:00Z"
        })).unwrap();

        let sent = perform_folder_sync(&conn_a, &sync_dir, &app_data_a, false).unwrap();
        assert_eq!(sent.sent, 1);

        // First import on B applies the entry.
        let first = perform_folder_sync(&conn_b, &sync_dir, &app_data_b, false).unwrap();
        assert_eq!(first.received, 1);
        assert_eq!(first.applied, 1);
        assert_eq!(first.conflicts, 0);

        // Shared journal file must NOT be deleted (other peers may still need it).
        let journal_count = fs::read_dir(&sync_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with("journal_"))
            .count();
        assert_eq!(journal_count, 1);

        // Second sync on B with no new peer files must be an idempotent no-op.
        let second = perform_folder_sync(&conn_b, &sync_dir, &app_data_b, false).unwrap();
        assert_eq!(second.received, 0);
        assert_eq!(second.applied, 0);
        assert_eq!(second.conflicts, 0);

        // A corrupt/incomplete file must NOT be marked processed; once repaired it imports cleanly.
        let bad_file = sync_dir.join("journal_peerC_2026-12-22T12-05-00Z.json");
        fs::write(&bad_file, b"{broken").unwrap();
        assert!(perform_folder_sync(&conn_b, &sync_dir, &app_data_b, false).is_err());

        // Repair the file -> next sync imports it once, and a subsequent sync skips it.
        fs::write(
            &bad_file,
            serde_json::to_string(&json!({
                "version": 1,
                "device_id": "peer-c",
                "timestamp": "2026-12-22T12-05-00Z",
                "media": false,
                "entries": [{
                    "id": 1,
                    "table_name": "tasks",
                    "row_id": "task-from-c",
                    "op": "upsert",
                    "payload": serde_json::to_string(&json!({
                        "id": "task-from-c",
                        "title": "Recovered Peer Task",
                        "updated_at": "2026-12-22T12:05:00Z"
                    })).unwrap(),
                    "created_at": "2026-12-22T12:05:00Z",
                    "device_id": "peer-c"
                }]
            }))
            .unwrap(),
        )
        .unwrap();

        let third = perform_folder_sync(&conn_b, &sync_dir, &app_data_b, false).unwrap();
        assert_eq!(third.received, 1);
        assert_eq!(third.applied, 1);
        assert!(repo::get(&conn_b, "tasks", "task-from-c").unwrap().is_some());

        let fourth = perform_folder_sync(&conn_b, &sync_dir, &app_data_b, false).unwrap();
        assert_eq!(fourth.received, 0);
        assert_eq!(fourth.applied, 0);
    }
}
