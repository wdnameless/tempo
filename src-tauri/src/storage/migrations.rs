// src-tauri/src/storage/migrations.rs
// DDL versioning and idempotent migration runner.

use rusqlite::{params, Connection};

pub const SCHEMA_VERSION_LATEST: u32 = 14;
pub fn migrate(conn: &Connection) -> Result<u32, String> {
    // 1. Ensure schema_version table exists
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_version (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL
        );"
    ).map_err(|e| format!("Failed to create schema_version table: {e}"))?;

    let current_version: u32 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_version;",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    if current_version < 1 {
        apply_migration_0001(conn)?;
    }
    if current_version < 2 {
        apply_migration_0002(conn)?;
    }
    if current_version < 3 {
        apply_migration_0003(conn)?;
    }
    if current_version < 4 {
        apply_migration_0004(conn)?;
    }
    if current_version < 5 {
        apply_migration_0005(conn)?;
    }
    if current_version < 6 {
        apply_migration_0006(conn)?;
    }
    if current_version < 7 {
        apply_migration_0007(conn)?;
    }
    if current_version < 8 {
        apply_migration_0008(conn)?;
    }
    if current_version < 9 {
        apply_migration_0009(conn)?;
    }
    if current_version < 10 {
        apply_migration_0010(conn)?;
    }
    if current_version < 11 {
        apply_migration_0011(conn)?;
    }
    if current_version < 12 {
        apply_migration_0012(conn)?;
    }
    if current_version < 13 {
        apply_migration_0013(conn)?;
    }
    if current_version < 14 {
        apply_migration_0014(conn)?;
    }
    // Return the latest applied version
    let latest_version: u32 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_version;",
            [],
            |row| row.get(0),
        )
        .map_err(|e| format!("Failed to query latest schema version: {e}"))?;

    Ok(latest_version)
}

fn apply_migration_0001(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0001: {e}"))?;

    // DDL verbatim from interfaces §2 (order matters: referenced tables first)
    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'open',
  list_id TEXT, parent_id TEXT, priority INTEGER DEFAULT 0,
  due_date TEXT, start_at TEXT, planned_minutes INTEGER,
  completed_at TEXT, position REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL, deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT, position REAL,
  updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, title TEXT, body_md TEXT NOT NULL DEFAULT '',
  pinned INTEGER DEFAULT 0, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS drawings (id TEXT PRIMARY KEY, title TEXT, scene_json TEXT NOT NULL,
  preview_path TEXT, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS recordings (id TEXT PRIMARY KEY, title TEXT,
  kind TEXT NOT NULL,                       -- audio | screen
  -- Note: duration_sec is declared REAL (floating point seconds). Existing installs keep an INTEGER-affinity
  -- column where SQLite stores fractional values unchanged; no table migration is needed.
  file_path TEXT NOT NULL, duration_sec REAL, transcript TEXT, transcript_status TEXT,
  updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS events (id TEXT PRIMARY KEY, source TEXT NOT NULL,   -- local | google
  google_id TEXT, calendar_id TEXT, title TEXT, start_at TEXT, end_at TEXT,
  all_day INTEGER DEFAULT 0, location TEXT, task_id TEXT,
  updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS calendars_meta (calendar_id TEXT PRIMARY KEY, sync_token TEXT, last_sync_at TEXT);
CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, kind TEXT NOT NULL,    -- pomodoro | stopwatch
  started_at TEXT, ended_at TEXT, duration_sec REAL, completed INTEGER, task_id TEXT,
  updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS links (from_kind TEXT, from_id TEXT, to_kind TEXT, to_id TEXT,
  updated_at TEXT NOT NULL, PRIMARY KEY (from_kind, from_id, to_kind, to_id));
CREATE TABLE IF NOT EXISTS alarms (id TEXT PRIMARY KEY, label TEXT, time TEXT, days TEXT, repeat TEXT,
  enabled INTEGER, sound TEXT, voice_prompt TEXT, note TEXT,
  updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS chat_messages (id TEXT PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sync_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT, row_id TEXT,
  op TEXT, payload TEXT, created_at TEXT NOT NULL);
CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(kind UNINDEXED, row_id UNINDEXED, title, body,
  tokenize='unicode61');
        ",
    )
    .map_err(|e| format!("Migration 0001 DDL failed: {e}"))?;

    // Triggers that insert into sync_outbox on insert and on update of each soft-deleted entity table.
    // Soft-deleted entity tables: tasks, lists, notes, drawings, recordings, events, sessions, alarms, chat_messages.
    // On INSERT: op = 'insert', table_name = '...', row_id = NEW.id, created_at = NEW.updated_at
    // On UPDATE: op = 'update', table_name = '...', row_id = NEW.id, created_at = NEW.updated_at
    tx.execute_batch(
        "
-- tasks triggers
CREATE TRIGGER IF NOT EXISTS trg_tasks_insert AFTER INSERT ON tasks
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('tasks', NEW.id, 'insert', NULL, NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_tasks_update AFTER UPDATE ON tasks
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('tasks', NEW.id, 'update', NULL, NEW.updated_at);
END;

-- lists triggers
CREATE TRIGGER IF NOT EXISTS trg_lists_insert AFTER INSERT ON lists
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('lists', NEW.id, 'insert', NULL, NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_lists_update AFTER UPDATE ON lists
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('lists', NEW.id, 'update', NULL, NEW.updated_at);
END;

-- notes triggers
CREATE TRIGGER IF NOT EXISTS trg_notes_insert AFTER INSERT ON notes
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('notes', NEW.id, 'insert', NULL, NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_notes_update AFTER UPDATE ON notes
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('notes', NEW.id, 'update', NULL, NEW.updated_at);
END;

-- drawings triggers
CREATE TRIGGER IF NOT EXISTS trg_drawings_insert AFTER INSERT ON drawings
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('drawings', NEW.id, 'insert', NULL, NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_drawings_update AFTER UPDATE ON drawings
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('drawings', NEW.id, 'update', NULL, NEW.updated_at);
END;

-- recordings triggers
CREATE TRIGGER IF NOT EXISTS trg_recordings_insert AFTER INSERT ON recordings
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('recordings', NEW.id, 'insert', NULL, NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_recordings_update AFTER UPDATE ON recordings
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('recordings', NEW.id, 'update', NULL, NEW.updated_at);
END;

-- events triggers
CREATE TRIGGER IF NOT EXISTS trg_events_insert AFTER INSERT ON events
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('events', NEW.id, 'insert', NULL, NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_events_update AFTER UPDATE ON events
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('events', NEW.id, 'update', NULL, NEW.updated_at);
END;

-- sessions triggers
CREATE TRIGGER IF NOT EXISTS trg_sessions_insert AFTER INSERT ON sessions
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('sessions', NEW.id, 'insert', NULL, NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_sessions_update AFTER UPDATE ON sessions
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('sessions', NEW.id, 'update', NULL, NEW.updated_at);
END;

-- alarms triggers
CREATE TRIGGER IF NOT EXISTS trg_alarms_insert AFTER INSERT ON alarms
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('alarms', NEW.id, 'insert', NULL, NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_alarms_update AFTER UPDATE ON alarms
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('alarms', NEW.id, 'update', NULL, NEW.updated_at);
END;

-- chat_messages triggers
CREATE TRIGGER IF NOT EXISTS trg_chat_messages_insert AFTER INSERT ON chat_messages
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('chat_messages', NEW.id, 'insert', NULL, NEW.updated_at);
END;
CREATE TRIGGER IF NOT EXISTS trg_chat_messages_update AFTER UPDATE ON chat_messages
BEGIN
    INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at)
    VALUES ('chat_messages', NEW.id, 'update', NULL, NEW.updated_at);
END;
        ",
    )
    .map_err(|e| format!("Migration 0001 triggers failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![1, now],
    )
    .map_err(|e| format!("Failed to record schema version 1: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0001: {e}"))?;

    Ok(())
}
fn apply_migration_0002(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0002: {e}"))?;

    // Drop legacy trigger-based sync_outbox population because journal is now written in repo layer
    tx.execute_batch(
        "
DROP TRIGGER IF EXISTS trg_tasks_insert;
DROP TRIGGER IF EXISTS trg_tasks_update;
DROP TRIGGER IF EXISTS trg_lists_insert;
DROP TRIGGER IF EXISTS trg_lists_update;
DROP TRIGGER IF EXISTS trg_notes_insert;
DROP TRIGGER IF EXISTS trg_notes_update;
DROP TRIGGER IF EXISTS trg_drawings_insert;
DROP TRIGGER IF EXISTS trg_drawings_update;
DROP TRIGGER IF EXISTS trg_recordings_insert;
DROP TRIGGER IF EXISTS trg_recordings_update;
DROP TRIGGER IF EXISTS trg_events_insert;
DROP TRIGGER IF EXISTS trg_events_update;
DROP TRIGGER IF EXISTS trg_sessions_insert;
DROP TRIGGER IF EXISTS trg_sessions_update;
DROP TRIGGER IF EXISTS trg_alarms_insert;
DROP TRIGGER IF EXISTS trg_alarms_update;
DROP TRIGGER IF EXISTS trg_chat_messages_insert;
DROP TRIGGER IF EXISTS trg_chat_messages_update;
        ",
    )
    .map_err(|e| format!("Migration 0002 DROP TRIGGERS failed: {e}"))?;

    // Guarded check: add device_id to sync_outbox if missing
    let has_device_id: bool = {
        let mut stmt = tx
            .prepare("PRAGMA table_info(sync_outbox);")
            .map_err(|e| format!("Failed to inspect sync_outbox pragma: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                let col_name: String = row.get(1)?;
                Ok(col_name)
            })
            .map_err(|e| format!("Failed to query table_info: {e}"))?;
        let mut found = false;
        for name in rows.flatten() {
            if name == "device_id" {
                found = true;
                break;
            }
        }
        found
    };

    if !has_device_id {
        tx.execute("ALTER TABLE sync_outbox ADD COLUMN device_id TEXT;", [])
            .map_err(|e| format!("Migration 0002 ALTER TABLE failed: {e}"))?;
    }

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![2, now],
    )
    .map_err(|e| format!("Failed to record schema version 2: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0002: {e}"))?;

    Ok(())
}

fn apply_migration_0003(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0003: {e}"))?;

    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS stt_history (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  duration_ms INTEGER,
  model_id TEXT,
  language TEXT,
  audio_path TEXT,
  saved INTEGER NOT NULL DEFAULT 0,
  app_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_stt_history_created_at ON stt_history(created_at DESC);
        ",
    )
    .map_err(|e| format!("Migration 0003 DDL failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![3, now],
    )
    .map_err(|e| format!("Failed to record schema version 3: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0003: {e}"))?;

    Ok(())
}
fn table_column_names(conn: &Connection, table: &str) -> Result<Vec<String>, String> {
    let sql = format!("PRAGMA table_info({table});");
    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| format!("Failed to inspect {table} pragma: {e}"))?;
    let rows = stmt
        .query_map([], |row| row.get(1))
        .map_err(|e| format!("Failed to query table_info for {table}: {e}"))?;
    Ok(rows.flatten().collect())
}

fn apply_migration_0004(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0004: {e}"))?;

    let existing_cols = table_column_names(&tx, "alarms")?;

    if !existing_cols.contains(&"date".to_string()) {
        tx.execute("ALTER TABLE alarms ADD COLUMN date TEXT;", [])
            .map_err(|e| format!("Migration 0004 ALTER TABLE date failed: {e}"))?;
    }
    if !existing_cols.contains(&"interval_minutes".to_string()) {
        tx.execute("ALTER TABLE alarms ADD COLUMN interval_minutes INTEGER;", [])
            .map_err(|e| format!("Migration 0004 ALTER TABLE interval_minutes failed: {e}"))?;
    }
    if !existing_cols.contains(&"window_start".to_string()) {
        tx.execute("ALTER TABLE alarms ADD COLUMN window_start TEXT;", [])
            .map_err(|e| format!("Migration 0004 ALTER TABLE window_start failed: {e}"))?;
    }
    if !existing_cols.contains(&"window_end".to_string()) {
        tx.execute("ALTER TABLE alarms ADD COLUMN window_end TEXT;", [])
            .map_err(|e| format!("Migration 0004 ALTER TABLE window_end failed: {e}"))?;
    }

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![4, now],
    )
    .map_err(|e| format!("Failed to record schema version 4: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0004: {e}"))?;

    Ok(())
}

fn apply_migration_0005(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0005: {e}"))?;

    let existing_cols = table_column_names(&tx, "notes")?;

    if !existing_cols.contains(&"path".to_string()) {
        tx.execute("ALTER TABLE notes ADD COLUMN path TEXT;", [])
            .map_err(|e| format!("Migration 0005 ALTER TABLE path failed: {e}"))?;
        tx.execute("CREATE INDEX IF NOT EXISTS idx_notes_path ON notes(path);", [])
            .map_err(|e| format!("Migration 0005 CREATE INDEX idx_notes_path failed: {e}"))?;
    }

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![5, now],
    )
    .map_err(|e| format!("Failed to record schema version 5: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0005: {e}"))?;

    Ok(())
}
fn apply_migration_0006(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0006: {e}"))?;

    let existing_cols = table_column_names(&tx, "chat_messages")?;

    if !existing_cols.contains(&"session_id".to_string()) {
        tx.execute("ALTER TABLE chat_messages ADD COLUMN session_id TEXT;", [])
            .map_err(|e| format!("Migration 0006 ALTER TABLE session_id failed: {e}"))?;
        tx.execute(
            "UPDATE chat_messages SET session_id = 'default' WHERE session_id IS NULL;",
            [],
        )
        .map_err(|e| format!("Migration 0006 backfill session_id failed: {e}"))?;
        tx.execute(
            "CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id);",
            [],
        )
        .map_err(|e| format!("Migration 0006 CREATE INDEX idx_chat_messages_session failed: {e}"))?;
    }

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![6, now],
    )
    .map_err(|e| format!("Failed to record schema version 6: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0006: {e}"))?;

    Ok(())
}

fn apply_migration_0007(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0007: {e}"))?;

    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS alarm_events (
  id TEXT PRIMARY KEY,
  alarm_id TEXT NOT NULL,
  label TEXT NOT NULL,
  kind TEXT NOT NULL,
  fired_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_alarm_events_alarm_id ON alarm_events(alarm_id);
CREATE INDEX IF NOT EXISTS idx_alarm_events_fired_at ON alarm_events(fired_at DESC);
        ",
    )
    .map_err(|e| format!("Migration 0007 DDL failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![7, now],
    )
    .map_err(|e| format!("Failed to record schema version 7: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0007: {e}"))?;

    Ok(())
}

fn apply_migration_0008(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0008: {e}"))?;

    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT,
  note TEXT,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  client_id TEXT,
  name TEXT NOT NULL,
  rate_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'EUR',
  color TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_projects_client_id ON projects(client_id);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  permissions TEXT,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT,
  role_id TEXT,
  default_rate_cents INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'EUR',
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE TABLE IF NOT EXISTS rates (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  member_id TEXT,
  rate_cents INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'EUR',
  effective_from TEXT NOT NULL,
  effective_to TEXT,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_rates_project_member ON rates(project_id, member_id, effective_from);

CREATE TABLE IF NOT EXISTS time_entries (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  member_id TEXT,
  session_id TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  seconds INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  billable INTEGER NOT NULL DEFAULT 1,
  invoice_ref TEXT,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_time_entries_started_project ON time_entries(started_at, project_id);
CREATE INDEX IF NOT EXISTS idx_time_entries_project_started ON time_entries(project_id, started_at);
CREATE INDEX IF NOT EXISTS idx_time_entries_unbilled ON time_entries(invoice_ref, billable, started_at);
CREATE INDEX IF NOT EXISTS idx_time_entries_session_id ON time_entries(session_id);
        ",
    )
    .map_err(|e| format!("Migration 0008 DDL failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![8, now],
    )
    .map_err(|e| format!("Failed to record schema version 8: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0008: {e}"))?;

    Ok(())
}

fn apply_migration_0009(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0009: {e}"))?;

    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS translate_history (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  target TEXT NOT NULL,
  src_text TEXT NOT NULL,
  trans TEXT NOT NULL,
  translated_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_translate_history_translated_at ON translate_history(translated_at DESC);
        ",
    )
    .map_err(|e| format!("Migration 0009 DDL failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![9, now],
    )
    .map_err(|e| format!("Failed to record schema version 9: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0009: {e}"))?;

    Ok(())
}
fn apply_migration_0010(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0010: {e}"))?;

    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS interview_sessions (
  id TEXT PRIMARY KEY,
  title TEXT,
  scenario TEXT NOT NULL DEFAULT 'interview',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_sessions_updated_at ON interview_sessions(updated_at DESC);

CREATE TABLE IF NOT EXISTS interview_turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_turns_session_id ON interview_turns(session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS interview_prompts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  body TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_prompts_updated_at ON interview_prompts(updated_at DESC);
        ",
    )
    .map_err(|e| format!("Migration 0010 DDL failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![10, now],
    )
    .map_err(|e| format!("Failed to record schema version 10: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0010: {e}"))?;

    Ok(())
}
fn apply_migration_0011(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0011: {e}"))?;

    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS interview_docs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'doc',
  body TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_docs_updated_at ON interview_docs(updated_at DESC);
        ",
    )
    .map_err(|e| format!("Migration 0011 DDL failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![11, now],
    )
    .map_err(|e| format!("Failed to record schema version 11: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0011: {e}"))?;

    Ok(())
}
fn apply_migration_0012(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0012: {e}"))?;

    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS interview_rules (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_rules_updated_at ON interview_rules(updated_at DESC);

CREATE TABLE IF NOT EXISTS interview_scores (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  score INTEGER NOT NULL,
  summary TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_scores_session_id ON interview_scores(session_id, created_at ASC);
        ",
    )
    .map_err(|e| format!("Migration 0012 DDL failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![12, now],
    )
    .map_err(|e| format!("Failed to record schema version 12: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0012: {e}"))?;

    Ok(())
}
fn apply_migration_0013(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0013: {e}"))?;

    tx.execute_batch(
        "
CREATE TABLE IF NOT EXISTS interview_vocab (
  id TEXT PRIMARY KEY,
  wrong TEXT NOT NULL UNIQUE,
  right TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_vocab_updated_at ON interview_vocab(updated_at DESC);
        ",
    )
    .map_err(|e| format!("Migration 0013 DDL failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![13, now],
    )
    .map_err(|e| format!("Failed to record schema version 13: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0013: {e}"))?;

    Ok(())
}
fn apply_migration_0014(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction for migration 0014: {e}"))?;

    tx.execute_batch(
        "
CREATE VIRTUAL TABLE IF NOT EXISTS interview_memory_fts USING fts5(
  id UNINDEXED,
  session_id UNINDEXED,
  text,
  created_at UNINDEXED
);

CREATE TABLE IF NOT EXISTS interview_job_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  resume_doc_id TEXT,
  vacancy_doc_id TEXT,
  is_active INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interview_job_profiles_updated_at ON interview_job_profiles(updated_at DESC);
        ",
    )
    .map_err(|e| format!("Migration 0014 DDL failed: {e}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    tx.execute(
        "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2);",
        params![14, now],
    )
    .map_err(|e| format!("Failed to record schema version 14: {e}"))?;

    tx.commit()
        .map_err(|e| format!("Failed to commit migration 0014: {e}"))?;

    Ok(())
}





#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn table_columns(conn: &Connection, table: &str) -> Vec<String> {
        let sql = format!("PRAGMA table_info({table});");
        let mut stmt = conn.prepare(&sql).unwrap();
        stmt.query_map([], |row| row.get(1))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    }

    fn migrated_db() -> (Connection, u32) {
        let conn = Connection::open_in_memory().unwrap();
        let version = migrate(&conn).unwrap();
        (conn, version)
    }
    fn db_up_to(up_to: u32) -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);",
        ).unwrap();
        if up_to >= 1 { apply_migration_0001(&conn).unwrap(); }
        if up_to >= 2 { apply_migration_0002(&conn).unwrap(); }
        if up_to >= 3 { apply_migration_0003(&conn).unwrap(); }
        if up_to >= 4 { apply_migration_0004(&conn).unwrap(); }
        if up_to >= 5 { apply_migration_0005(&conn).unwrap(); }
        if up_to >= 6 { apply_migration_0006(&conn).unwrap(); }
        if up_to >= 7 { apply_migration_0007(&conn).unwrap(); }
        if up_to >= 8 { apply_migration_0008(&conn).unwrap(); }
        if up_to >= 9 { apply_migration_0009(&conn).unwrap(); }
        if up_to >= 10 { apply_migration_0010(&conn).unwrap(); }
        if up_to >= 11 { apply_migration_0011(&conn).unwrap(); }
        if up_to >= 12 { apply_migration_0012(&conn).unwrap(); }
        if up_to >= 13 { apply_migration_0013(&conn).unwrap(); }
        if up_to >= 14 { apply_migration_0014(&conn).unwrap(); }
        conn
    }

    #[test]
    fn test_migration_0002_adds_device_id_column() {
        let (conn, _) = migrated_db();
        let cols = table_columns(&conn, "sync_outbox");
        assert!(cols.contains(&"device_id".to_string()), "sync_outbox must contain device_id column");
    }

    #[test]
    fn test_migration_0003_creates_stt_history_table() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);
        let cols = table_columns(&conn, "stt_history");
        assert!(cols.contains(&"id".to_string()));
        assert!(cols.contains(&"text".to_string()));
        assert!(cols.contains(&"created_at".to_string()));
        assert!(cols.contains(&"updated_at".to_string()));
        assert!(cols.contains(&"deleted_at".to_string()));
        assert!(cols.contains(&"duration_ms".to_string()));
        assert!(cols.contains(&"model_id".to_string()));
        assert!(cols.contains(&"language".to_string()));
        assert!(cols.contains(&"audio_path".to_string()));
        assert!(cols.contains(&"saved".to_string()));
        assert!(cols.contains(&"app_name".to_string()));
    }

    #[test]
    fn test_migration_0004_adds_alarm_columns() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);
        let cols = table_columns(&conn, "alarms");
        assert!(cols.contains(&"date".to_string()));
        assert!(cols.contains(&"interval_minutes".to_string()));
        assert!(cols.contains(&"window_start".to_string()));
        assert!(cols.contains(&"window_end".to_string()));
    }

    #[test]
    fn test_migration_0004_preserves_old_alarms_and_reads_none() {
        let conn = db_up_to(3);
        // Insert legacy alarm without new columns
        conn.execute(
            "INSERT INTO alarms (id, label, time, days, repeat, enabled, sound, voice_prompt, note, updated_at)
             VALUES ('old1', 'Old Alarm', '07:30', '[]', 'daily', 1, 'gentle', NULL, NULL, '2026-01-01T00:00:00Z');",
            [],
        ).unwrap();

        // Migrate to v4
        let version = migrate(&conn).unwrap();
        assert_eq!(version, SCHEMA_VERSION_LATEST);

        // Read back via repo
        let loaded = crate::storage::repo::get(&conn, "alarms", "old1").unwrap().expect("alarm exists");
        assert_eq!(loaded["id"], "old1");
        assert_eq!(loaded["label"], "Old Alarm");
        assert_eq!(loaded["time"], "07:30");
        assert!(loaded["date"].is_null());
        assert!(loaded["interval_minutes"].is_null());
        assert!(loaded["window_start"].is_null());
        assert!(loaded["window_end"].is_null());
    }

    #[test]
    fn test_migration_0005_adds_notes_path_column() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);
        let cols = table_columns(&conn, "notes");
        assert!(cols.contains(&"path".to_string()), "notes must contain path column");
    }

    #[test]
    fn test_migration_0006_adds_session_id_column() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);
        let cols = table_columns(&conn, "chat_messages");
        assert!(cols.contains(&"session_id".to_string()), "chat_messages must contain session_id column");
    }

    #[test]
    fn test_migration_0006_preserves_old_messages_with_default_session() {
        let conn = db_up_to(5);
        conn.execute(
            "INSERT INTO chat_messages (id, role, content, created_at, updated_at)
             VALUES ('old_msg', 'user', 'Hello old world', '2026-09-01T10:00:00Z', '2026-09-01T10:00:00Z');",
            [],
        ).unwrap();

        let version = migrate(&conn).unwrap();
        assert_eq!(version, SCHEMA_VERSION_LATEST);

        let loaded = crate::storage::repo::get(&conn, "chat_messages", "old_msg").unwrap().expect("msg exists");
        assert_eq!(loaded["id"], "old_msg");
        assert_eq!(loaded["session_id"], "default");
    }

    #[test]
    fn test_migration_0007_creates_alarm_events_table() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);
        let cols = table_columns(&conn, "alarm_events");
        assert!(cols.contains(&"id".to_string()));
        assert!(cols.contains(&"alarm_id".to_string()));
        assert!(cols.contains(&"label".to_string()));
        assert!(cols.contains(&"kind".to_string()));
        assert!(cols.contains(&"fired_at".to_string()));
        assert!(cols.contains(&"updated_at".to_string()));
        assert!(cols.contains(&"deleted_at".to_string()));
    }

    #[test]
    fn test_migration_0008_applies_on_v7_db_and_is_idempotent_noop_on_rerun() {
        let conn = db_up_to(7);
        let v_before: u32 = conn
            .query_row("SELECT COALESCE(MAX(version), 0) FROM schema_version;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(v_before, 7);

        let v_after = migrate(&conn).unwrap();
        assert_eq!(v_after, SCHEMA_VERSION_LATEST);

        for tbl in ["clients", "projects", "roles", "members", "rates", "time_entries"] {
            let cols = table_columns(&conn, tbl);
            assert!(!cols.is_empty(), "table {tbl} must exist after migration 0008");
        }
        let te_cols = table_columns(&conn, "time_entries");
        assert_eq!(
            te_cols,
            vec![
                "id",
                "project_id",
                "member_id",
                "session_id",
                "started_at",
                "ended_at",
                "seconds",
                "note",
                "billable",
                "invoice_ref",
                "updated_at",
                "deleted_at",
            ]
        );

        let count_rows_before: u32 = conn
            .query_row("SELECT COUNT(*) FROM schema_version;", [], |r| r.get(0))
            .unwrap();
        let v_rerun = migrate(&conn).unwrap();
        assert_eq!(v_rerun, SCHEMA_VERSION_LATEST);
        let count_rows_after: u32 = conn
            .query_row("SELECT COUNT(*) FROM schema_version;", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count_rows_before, count_rows_after, "re-running migrate must be a no-op");
    }

    #[test]
    fn test_migration_0009_creates_translate_history_table() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);
        let cols = table_columns(&conn, "translate_history");
        assert_eq!(
            cols,
            vec![
                "id",
                "source",
                "target",
                "src_text",
                "trans",
                "translated_at",
                "updated_at",
                "deleted_at",
            ]
        );
    }

    #[test]
    fn test_migration_0010_creates_interview_tables() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);

        let session_cols = table_columns(&conn, "interview_sessions");
        assert_eq!(
            session_cols,
            vec!["id", "title", "scenario", "created_at", "updated_at"]
        );

        let turn_cols = table_columns(&conn, "interview_turns");
        assert_eq!(
            turn_cols,
            vec!["id", "session_id", "role", "text", "created_at"]
        );

        let prompt_cols = table_columns(&conn, "interview_prompts");
        assert_eq!(
            prompt_cols,
            vec!["id", "name", "body", "is_default", "updated_at"]
        );
    }

    #[test]
    fn test_migration_0011_creates_interview_docs_table() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);

        let doc_cols = table_columns(&conn, "interview_docs");
        assert_eq!(
            doc_cols,
            vec!["id", "name", "kind", "body", "enabled", "updated_at"]
        );
    }

    #[test]
    fn test_migration_0012_creates_interview_rules_and_scores_tables() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);

        let rule_cols = table_columns(&conn, "interview_rules");
        assert_eq!(
            rule_cols,
            vec!["id", "text", "source", "enabled", "updated_at"]
        );

        let score_cols = table_columns(&conn, "interview_scores");
        assert_eq!(
            score_cols,
            vec!["id", "session_id", "score", "summary", "created_at"]
        );
    }
    #[test]
    fn test_migration_0013_creates_interview_vocab_table() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);

        let vocab_cols = table_columns(&conn, "interview_vocab");
        assert_eq!(
            vocab_cols,
            vec!["id", "wrong", "right", "updated_at"]
        );
    }
    #[test]
    fn test_migration_0014_creates_memory_and_job_profiles_tables() {
        let (conn, version) = migrated_db();
        assert_eq!(version, SCHEMA_VERSION_LATEST);

        let mem_cols = table_columns(&conn, "interview_memory_fts");
        assert_eq!(
            mem_cols,
            vec!["id", "session_id", "text", "created_at"]
        );

        let job_cols = table_columns(&conn, "interview_job_profiles");
        assert_eq!(
            job_cols,
            vec![
                "id",
                "name",
                "resume_doc_id",
                "vacancy_doc_id",
                "is_active",
                "updated_at",
            ]
        );
    }
}
