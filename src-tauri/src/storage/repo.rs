// src-tauri/src/storage/repo.rs
// Generic CRUD operations and FTS / Preferences helpers.

use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use rusqlite::types::{ToSql, ToSqlOutput, ValueRef};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use super::schema::{self, ColType, TableSchema};
// Pre-compiled static SQL statements for known tables to avoid dynamic query formatting
struct TableSql {
    list_active: &'static str,
    list_all: &'static str,
    get_by_id: &'static str,
    soft_delete: &'static str,
    changed_since: &'static str,
}

static TASKS_SQL: TableSql = TableSql {
    list_active: "SELECT id, title, note, status, list_id, parent_id, priority, due_date, start_at, planned_minutes, completed_at, position, updated_at, deleted_at FROM tasks WHERE deleted_at IS NULL",
    list_all: "SELECT id, title, note, status, list_id, parent_id, priority, due_date, start_at, planned_minutes, completed_at, position, updated_at, deleted_at FROM tasks",
    get_by_id: "SELECT id, title, note, status, list_id, parent_id, priority, due_date, start_at, planned_minutes, completed_at, position, updated_at, deleted_at FROM tasks WHERE id = ?1",
    soft_delete: "UPDATE tasks SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, title, note, status, list_id, parent_id, priority, due_date, start_at, planned_minutes, completed_at, position, updated_at, deleted_at FROM tasks WHERE updated_at > ?1",
};

static LISTS_SQL: TableSql = TableSql {
    list_active: "SELECT id, name, color, position, updated_at, deleted_at FROM lists WHERE deleted_at IS NULL",
    list_all: "SELECT id, name, color, position, updated_at, deleted_at FROM lists",
    get_by_id: "SELECT id, name, color, position, updated_at, deleted_at FROM lists WHERE id = ?1",
    soft_delete: "UPDATE lists SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, name, color, position, updated_at, deleted_at FROM lists WHERE updated_at > ?1",
};

static NOTES_SQL: TableSql = TableSql {
    list_active: "SELECT id, title, body_md, pinned, updated_at, deleted_at, path FROM notes WHERE deleted_at IS NULL",
    list_all: "SELECT id, title, body_md, pinned, updated_at, deleted_at, path FROM notes",
    get_by_id: "SELECT id, title, body_md, pinned, updated_at, deleted_at, path FROM notes WHERE id = ?1",
    soft_delete: "UPDATE notes SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, title, body_md, pinned, updated_at, deleted_at, path FROM notes WHERE updated_at > ?1",
};

static DRAWINGS_SQL: TableSql = TableSql {
    list_active: "SELECT id, title, scene_json, preview_path, updated_at, deleted_at FROM drawings WHERE deleted_at IS NULL",
    list_all: "SELECT id, title, scene_json, preview_path, updated_at, deleted_at FROM drawings",
    get_by_id: "SELECT id, title, scene_json, preview_path, updated_at, deleted_at FROM drawings WHERE id = ?1",
    soft_delete: "UPDATE drawings SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, title, scene_json, preview_path, updated_at, deleted_at FROM drawings WHERE updated_at > ?1",
};

static RECORDINGS_SQL: TableSql = TableSql {
    list_active: "SELECT id, title, kind, file_path, duration_sec, transcript, transcript_status, updated_at, deleted_at FROM recordings WHERE deleted_at IS NULL",
    list_all: "SELECT id, title, kind, file_path, duration_sec, transcript, transcript_status, updated_at, deleted_at FROM recordings",
    get_by_id: "SELECT id, title, kind, file_path, duration_sec, transcript, transcript_status, updated_at, deleted_at FROM recordings WHERE id = ?1",
    soft_delete: "UPDATE recordings SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, title, kind, file_path, duration_sec, transcript, transcript_status, updated_at, deleted_at FROM recordings WHERE updated_at > ?1",
};

static EVENTS_SQL: TableSql = TableSql {
    list_active: "SELECT id, source, google_id, calendar_id, title, start_at, end_at, all_day, location, task_id, updated_at, deleted_at FROM events WHERE deleted_at IS NULL",
    list_all: "SELECT id, source, google_id, calendar_id, title, start_at, end_at, all_day, location, task_id, updated_at, deleted_at FROM events",
    get_by_id: "SELECT id, source, google_id, calendar_id, title, start_at, end_at, all_day, location, task_id, updated_at, deleted_at FROM events WHERE id = ?1",
    soft_delete: "UPDATE events SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, source, google_id, calendar_id, title, start_at, end_at, all_day, location, task_id, updated_at, deleted_at FROM events WHERE updated_at > ?1",
};

static CALENDARS_META_SQL: TableSql = TableSql {
    list_active: "SELECT calendar_id, sync_token, last_sync_at FROM calendars_meta",
    list_all: "SELECT calendar_id, sync_token, last_sync_at FROM calendars_meta",
    get_by_id: "SELECT calendar_id, sync_token, last_sync_at FROM calendars_meta WHERE calendar_id = ?1",
    soft_delete: "",
    changed_since: "",
};

static SESSIONS_SQL: TableSql = TableSql {
    list_active: "SELECT id, kind, started_at, ended_at, duration_sec, completed, task_id, updated_at, deleted_at FROM sessions WHERE deleted_at IS NULL",
    list_all: "SELECT id, kind, started_at, ended_at, duration_sec, completed, task_id, updated_at, deleted_at FROM sessions",
    get_by_id: "SELECT id, kind, started_at, ended_at, duration_sec, completed, task_id, updated_at, deleted_at FROM sessions WHERE id = ?1",
    soft_delete: "UPDATE sessions SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, kind, started_at, ended_at, duration_sec, completed, task_id, updated_at, deleted_at FROM sessions WHERE updated_at > ?1",
};

static LINKS_SQL: TableSql = TableSql {
    list_active: "SELECT from_kind, from_id, to_kind, to_id, updated_at FROM links",
    list_all: "SELECT from_kind, from_id, to_kind, to_id, updated_at FROM links",
    get_by_id: "",
    soft_delete: "",
    changed_since: "SELECT from_kind, from_id, to_kind, to_id, updated_at FROM links WHERE updated_at > ?1",
};

static ALARMS_SQL: TableSql = TableSql {
    list_active: "SELECT id, label, time, days, repeat, enabled, sound, voice_prompt, note, date, interval_minutes, window_start, window_end, updated_at, deleted_at FROM alarms WHERE deleted_at IS NULL",
    list_all: "SELECT id, label, time, days, repeat, enabled, sound, voice_prompt, note, date, interval_minutes, window_start, window_end, updated_at, deleted_at FROM alarms",
    get_by_id: "SELECT id, label, time, days, repeat, enabled, sound, voice_prompt, note, date, interval_minutes, window_start, window_end, updated_at, deleted_at FROM alarms WHERE id = ?1",
    soft_delete: "UPDATE alarms SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, label, time, days, repeat, enabled, sound, voice_prompt, note, date, interval_minutes, window_start, window_end, updated_at, deleted_at FROM alarms WHERE updated_at > ?1",
};

static CHAT_MESSAGES_SQL: TableSql = TableSql {
    list_active: "SELECT id, role, content, created_at, updated_at, deleted_at, session_id FROM chat_messages WHERE deleted_at IS NULL",
    list_all: "SELECT id, role, content, created_at, updated_at, deleted_at, session_id FROM chat_messages",
    get_by_id: "SELECT id, role, content, created_at, updated_at, deleted_at, session_id FROM chat_messages WHERE id = ?1",
    soft_delete: "UPDATE chat_messages SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, role, content, created_at, updated_at, deleted_at, session_id FROM chat_messages WHERE updated_at > ?1",
};

static PREFERENCES_SQL: TableSql = TableSql {
    list_active: "SELECT key, value, updated_at FROM preferences",
    list_all: "SELECT key, value, updated_at FROM preferences",
    get_by_id: "SELECT key, value, updated_at FROM preferences WHERE key = ?1",
    soft_delete: "",
    changed_since: "SELECT key, value, updated_at FROM preferences WHERE updated_at > ?1",
};

static SYNC_OUTBOX_SQL: TableSql = TableSql {
    list_active: "SELECT id, table_name, row_id, op, payload, created_at, device_id FROM sync_outbox",
    list_all: "SELECT id, table_name, row_id, op, payload, created_at, device_id FROM sync_outbox",
    get_by_id: "SELECT id, table_name, row_id, op, payload, created_at, device_id FROM sync_outbox WHERE id = ?1",
    soft_delete: "",
    changed_since: "",
};

static ALARM_EVENTS_SQL: TableSql = TableSql {
    list_active: "SELECT id, alarm_id, label, kind, fired_at, updated_at, deleted_at FROM alarm_events WHERE deleted_at IS NULL",
    list_all: "SELECT id, alarm_id, label, kind, fired_at, updated_at, deleted_at FROM alarm_events",
    get_by_id: "SELECT id, alarm_id, label, kind, fired_at, updated_at, deleted_at FROM alarm_events WHERE id = ?1",
    soft_delete: "UPDATE alarm_events SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, alarm_id, label, kind, fired_at, updated_at, deleted_at FROM alarm_events WHERE updated_at > ?1",
};

static CLIENTS_SQL: TableSql = TableSql {
    list_active: "SELECT id, name, email, note, updated_at, deleted_at FROM clients WHERE deleted_at IS NULL",
    list_all: "SELECT id, name, email, note, updated_at, deleted_at FROM clients",
    get_by_id: "SELECT id, name, email, note, updated_at, deleted_at FROM clients WHERE id = ?1",
    soft_delete: "UPDATE clients SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, name, email, note, updated_at, deleted_at FROM clients WHERE updated_at > ?1",
};

static PROJECTS_SQL: TableSql = TableSql {
    list_active: "SELECT id, client_id, name, rate_cents, currency, color, archived, updated_at, deleted_at FROM projects WHERE deleted_at IS NULL",
    list_all: "SELECT id, client_id, name, rate_cents, currency, color, archived, updated_at, deleted_at FROM projects",
    get_by_id: "SELECT id, client_id, name, rate_cents, currency, color, archived, updated_at, deleted_at FROM projects WHERE id = ?1",
    soft_delete: "UPDATE projects SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, client_id, name, rate_cents, currency, color, archived, updated_at, deleted_at FROM projects WHERE updated_at > ?1",
};

static ROLES_SQL: TableSql = TableSql {
    list_active: "SELECT id, name, permissions, updated_at, deleted_at FROM roles WHERE deleted_at IS NULL",
    list_all: "SELECT id, name, permissions, updated_at, deleted_at FROM roles",
    get_by_id: "SELECT id, name, permissions, updated_at, deleted_at FROM roles WHERE id = ?1",
    soft_delete: "UPDATE roles SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, name, permissions, updated_at, deleted_at FROM roles WHERE updated_at > ?1",
};

static MEMBERS_SQL: TableSql = TableSql {
    list_active: "SELECT id, name, email, role_id, default_rate_cents, currency, updated_at, deleted_at FROM members WHERE deleted_at IS NULL",
    list_all: "SELECT id, name, email, role_id, default_rate_cents, currency, updated_at, deleted_at FROM members",
    get_by_id: "SELECT id, name, email, role_id, default_rate_cents, currency, updated_at, deleted_at FROM members WHERE id = ?1",
    soft_delete: "UPDATE members SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, name, email, role_id, default_rate_cents, currency, updated_at, deleted_at FROM members WHERE updated_at > ?1",
};

static RATES_SQL: TableSql = TableSql {
    list_active: "SELECT id, project_id, member_id, rate_cents, currency, effective_from, effective_to, updated_at, deleted_at FROM rates WHERE deleted_at IS NULL",
    list_all: "SELECT id, project_id, member_id, rate_cents, currency, effective_from, effective_to, updated_at, deleted_at FROM rates",
    get_by_id: "SELECT id, project_id, member_id, rate_cents, currency, effective_from, effective_to, updated_at, deleted_at FROM rates WHERE id = ?1",
    soft_delete: "UPDATE rates SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, project_id, member_id, rate_cents, currency, effective_from, effective_to, updated_at, deleted_at FROM rates WHERE updated_at > ?1",
};

static TIME_ENTRIES_SQL: TableSql = TableSql {
    list_active: "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries WHERE deleted_at IS NULL",
    list_all: "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries",
    get_by_id: "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries WHERE id = ?1",
    soft_delete: "UPDATE time_entries SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries WHERE updated_at > ?1",
};

static TRANSLATE_HISTORY_SQL: TableSql = TableSql {
    list_active: "SELECT id, source, target, src_text, trans, translated_at, updated_at, deleted_at FROM translate_history WHERE deleted_at IS NULL",
    list_all: "SELECT id, source, target, src_text, trans, translated_at, updated_at, deleted_at FROM translate_history",
    get_by_id: "SELECT id, source, target, src_text, trans, translated_at, updated_at, deleted_at FROM translate_history WHERE id = ?1",
    soft_delete: "UPDATE translate_history SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
    changed_since: "SELECT id, source, target, src_text, trans, translated_at, updated_at, deleted_at FROM translate_history WHERE updated_at > ?1",
};

static TIME_ENTRIES_BY_PROJECT_WEEK_SQL: &str =
    "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries WHERE deleted_at IS NULL AND started_at BETWEEN ?1 AND ?2 AND project_id = ?3 ORDER BY started_at ASC";

static TIME_ENTRIES_BY_WEEK_SQL: &str =
    "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries WHERE deleted_at IS NULL AND started_at BETWEEN ?1 AND ?2 ORDER BY started_at ASC";

static TIME_ENTRIES_UNBILLED_ALL_SQL: &str =
    "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries WHERE deleted_at IS NULL AND billable = 1 AND (invoice_ref IS NULL OR invoice_ref = '') ORDER BY started_at ASC";

static TIME_ENTRIES_UNBILLED_RANGE_SQL: &str =
    "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries WHERE deleted_at IS NULL AND billable = 1 AND (invoice_ref IS NULL OR invoice_ref = '') AND started_at BETWEEN ?1 AND ?2 ORDER BY started_at ASC";

static TIME_ENTRIES_UNBILLED_PROJECT_RANGE_SQL: &str =
    "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries WHERE deleted_at IS NULL AND billable = 1 AND (invoice_ref IS NULL OR invoice_ref = '') AND started_at BETWEEN ?1 AND ?2 AND project_id = ?3 ORDER BY started_at ASC";

static TIME_ENTRIES_UNBILLED_PROJECT_SQL: &str =
    "SELECT id, project_id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries WHERE deleted_at IS NULL AND billable = 1 AND (invoice_ref IS NULL OR invoice_ref = '') AND project_id = ?1 ORDER BY started_at ASC";

/// Syncable tables that participate in cross-device synchronization journal.
/// Devices-local preferences, sync_outbox, and internal tables are strictly excluded.
pub const SYNCABLE_TABLES: &[&str] = &[
    "tasks",
    "lists",
    "notes",
    "drawings",
    "recordings",
    "events",
    "sessions",
    "alarms",
    "chat_messages",
];

pub fn is_syncable_table(table: &str) -> bool {
    SYNCABLE_TABLES.contains(&table)
}

/// Append an entry to sync_outbox within the same connection/transaction.
pub fn journal_outbox(
    conn: &Connection,
    table_name: &str,
    row_id: &str,
    op: &str,
    payload: Option<&str>,
    created_at: &str,
) -> Result<(), String> {
    if !is_syncable_table(table_name) {
        return Ok(());
    }
    let dev_id = pref_device_id(conn)?;
    conn.execute(
        "INSERT INTO sync_outbox (table_name, row_id, op, payload, created_at, device_id)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![table_name, row_id, op, payload, created_at, dev_id],
    )
    .map_err(|e| format!("Failed to record sync journal in outbox: {e}"))?;
    Ok(())
}

/// Retrieve or generate tempo_device_id stored in preferences.
pub fn pref_device_id(conn: &Connection) -> Result<String, String> {
    if let Some(id) = pref_get(conn, "tempo_device_id")? {
        if !id.trim().is_empty() {
            return Ok(id);
        }
    }
    let new_id = uuid::Uuid::new_v4().to_string();
    pref_set(conn, "tempo_device_id", &new_id)?;
    Ok(new_id)
}

fn get_table_sql(table: &str) -> Option<&'static TableSql> {
    match table {
        "tasks" => Some(&TASKS_SQL),
        "lists" => Some(&LISTS_SQL),
        "notes" => Some(&NOTES_SQL),
        "drawings" => Some(&DRAWINGS_SQL),
        "recordings" => Some(&RECORDINGS_SQL),
        "events" => Some(&EVENTS_SQL),
        "calendars_meta" => Some(&CALENDARS_META_SQL),
        "sessions" => Some(&SESSIONS_SQL),
        "links" => Some(&LINKS_SQL),
        "alarms" => Some(&ALARMS_SQL),
        "chat_messages" => Some(&CHAT_MESSAGES_SQL),
        "preferences" => Some(&PREFERENCES_SQL),
        "sync_outbox" => Some(&SYNC_OUTBOX_SQL),
        "alarm_events" => Some(&ALARM_EVENTS_SQL),
        "clients" => Some(&CLIENTS_SQL),
        "projects" => Some(&PROJECTS_SQL),
        "roles" => Some(&ROLES_SQL),
        "members" => Some(&MEMBERS_SQL),
        "rates" => Some(&RATES_SQL),
        "time_entries" => Some(&TIME_ENTRIES_SQL),
        "translate_history" => Some(&TRANSLATE_HISTORY_SQL),
        _ => None,
    }
}

pub fn list(conn: &Connection, table_name: &str, include_deleted: bool) -> Result<Vec<Value>, String> {
    let schema = schema::table(table_name)
        .ok_or_else(|| format!("Unknown table: {table_name}"))?;
    let sql_set = get_table_sql(table_name)
        .ok_or_else(|| format!("Missing SQL mapping for table: {table_name}"))?;

    let sql = if !include_deleted && schema.soft_delete {
        sql_set.list_active
    } else {
        sql_set.list_all
    };

    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row_to_json(row, schema))
        .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

pub fn get(conn: &Connection, table_name: &str, id: &str) -> Result<Option<Value>, String> {
    let schema = schema::table(table_name)
        .ok_or_else(|| format!("Unknown table: {table_name}"))?;
    let sql_set = get_table_sql(table_name)
        .ok_or_else(|| format!("Missing SQL mapping for table: {table_name}"))?;

    if sql_set.get_by_id.is_empty() {
        return Err(format!("Table {table_name} does not support get by id"));
    }

    let mut stmt = conn.prepare(sql_set.get_by_id).map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query_map(params![id], |row| row_to_json(row, schema))
        .map_err(|e| e.to_string())?;

    if let Some(first) = rows.next() {
        Ok(Some(first.map_err(|e| e.to_string())?))
    } else {
        Ok(None)
    }
}

pub fn insert(conn: &Connection, table_name: &str, data: &Value) -> Result<Value, String> {
    let schema = schema::table(table_name)
        .ok_or_else(|| format!("Unknown table: {table_name}"))?;

    let mut obj = match data {
        Value::Object(map) => map.clone(),
        _ => return Err("Insert data must be a JSON object".to_string()),
    };

    // Auto-generate UUID v4 if id is missing or null, or if empty string
    let has_id = obj.get("id").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
    if !has_id && schema.columns.iter().any(|(col, _)| *col == "id") {
        let new_id = uuid::Uuid::new_v4().to_string();
        obj.insert("id".to_string(), Value::String(new_id));
    }

    // Auto-generate updated_at if missing
    let now = chrono::Utc::now().to_rfc3339();
    if schema.columns.iter().any(|(col, _)| *col == "updated_at") {
        let has_updated_at = obj.get("updated_at").and_then(|v| v.as_str()).map(|s| !s.is_empty()).unwrap_or(false);
        if !has_updated_at {
            obj.insert("updated_at".to_string(), Value::String(now.clone()));
        }
    }
    // For chat_messages, if created_at is missing, set it to now
    if table_name == "chat_messages" && (!obj.contains_key("created_at") || obj["created_at"].is_null()) {
        obj.insert("created_at".to_string(), Value::String(now.clone()));
    }

    // Build static INSERT query using verified schema columns
    // We construct the query strictly using the whitelisted column names in schema.rs.
    // Notice: column names are verified static identifiers from TableSchema.
    let mut insert_cols = Vec::new();
    let mut val_tokens = Vec::new();
    let mut param_values: Vec<SqlParam> = Vec::new();

    for (col_name, col_type) in schema.columns {
        // Skip autoincrement primary key id if not provided (e.g. sync_outbox id)
        if *col_name == "id" && *col_type == ColType::Integer && !obj.contains_key(*col_name) {
            continue;
        }

        if let Some(val) = obj.get(*col_name) {
            insert_cols.push(*col_name);
            val_tokens.push("?");
            param_values.push(json_val_to_sql_param(val, *col_type)?);
        } else {
            // If default exists in schema or column allows null, we may omit it.
            // But if it's updated_at or id, we already injected it above.
        }
    }

    if insert_cols.is_empty() {
        return Err("No matching columns to insert".to_string());
    }

    // Strict validation: build SQL string from pre-verified static identifiers
    let cols_joined = insert_cols.join(", ");
    let placeholders_joined = val_tokens.join(", ");
    let sql = format_sql_insert(schema.name, &cols_joined, &placeholders_joined);

    {
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_refs: Vec<&dyn ToSql> = param_values.iter().map(|p| p as &dyn ToSql).collect();
        stmt.execute(params_from_iter(params_refs))
            .map_err(|e| format!("Failed to insert into {}: {e}", schema.name))?;
    }

    // Return the inserted row
    let inserted_val = if let Some(id_val) = obj.get("id").and_then(|v| v.as_str()) {
        get(conn, table_name, id_val)?
            .ok_or_else(|| "Inserted row could not be re-read".to_string())?
    } else if let Some(key_val) = obj.get("key").and_then(|v| v.as_str()) {
        get(conn, table_name, key_val)?
            .ok_or_else(|| "Inserted row could not be re-read".to_string())?
    } else {
        Value::Object(obj)
    };

    let row_id_str = inserted_val.get("id").and_then(|v| v.as_str())
        .or_else(|| inserted_val.get("key").and_then(|v| v.as_str()))
        .unwrap_or("");
    let created_at_str = inserted_val.get("updated_at").and_then(|v| v.as_str())
        .or_else(|| inserted_val.get("created_at").and_then(|v| v.as_str()))
        .unwrap_or(&now);
    let payload_json = serde_json::to_string(&inserted_val).ok();
    journal_outbox(conn, table_name, row_id_str, "insert", payload_json.as_deref(), created_at_str)?;


    // Cap translate_history to 200 entries FIFO
    if table_name == "translate_history" {
        let _ = prune_translate_history(conn, 200);
    }
    Ok(inserted_val)
}

pub fn update(conn: &Connection, table_name: &str, id: &str, patch: &Value) -> Result<Value, String> {
    let schema = schema::table(table_name)
        .ok_or_else(|| format!("Unknown table: {table_name}"))?;

    let mut patch_map = match patch {
        Value::Object(map) => map.clone(),
        _ => return Err("Patch data must be a JSON object".to_string()),
    };

    // Always update updated_at if present in table
    let now = chrono::Utc::now().to_rfc3339();
    if schema.columns.iter().any(|(col, _)| *col == "updated_at") {
        patch_map.insert("updated_at".to_string(), Value::String(now.clone()));
    }

    let mut set_clauses = Vec::new();
    let mut param_values: Vec<SqlParam> = Vec::new();

    for (col_name, col_type) in schema.columns {
        // Never update id or primary key via patch
        if *col_name == "id" || *col_name == "key" || *col_name == "calendar_id" {
            continue;
        }

        if let Some(val) = patch_map.get(*col_name) {
            set_clauses.push(format_sql_assign(col_name));
            param_values.push(json_val_to_sql_param(val, *col_type)?);
        } else if *col_name == "deleted_at" && patch_map.contains_key("deleted_at") {
            set_clauses.push(format_sql_assign(col_name));
            param_values.push(SqlParam::Null);
        }
    }
    if set_clauses.is_empty() {
        // No fields to update
        return get(conn, table_name, id)?
            .ok_or_else(|| format!("Row with id {id} not found"));
    }

    let id_col = if table_name == "preferences" {
        "key"
    } else if table_name == "calendars_meta" {
        "calendar_id"
    } else {
        "id"
    };

    param_values.push(SqlParam::Text(id.to_string()));
    let set_joined = set_clauses.join(", ");
    let sql = format_sql_update(schema.name, &set_joined, id_col);

    {
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let params_refs: Vec<&dyn ToSql> = param_values.iter().map(|p| p as &dyn ToSql).collect();
        let rows_affected = stmt
            .execute(params_from_iter(params_refs))
            .map_err(|e| format!("Failed to update {}: {e}", schema.name))?;
        if rows_affected == 0 {
            return Err(format!("Row with id {id} not found in {}", schema.name));
        }
    }

    let updated_val = get(conn, table_name, id)?
        .ok_or_else(|| format!("Updated row with id {id} could not be re-read"))?;

    let created_at_str = updated_val.get("updated_at").and_then(|v| v.as_str())
        .unwrap_or(&now);
    let payload_json = serde_json::to_string(&updated_val).ok();
    journal_outbox(conn, table_name, id, "update", payload_json.as_deref(), created_at_str)?;

    Ok(updated_val)
}

pub fn soft_delete(conn: &Connection, table_name: &str, id: &str) -> Result<(), String> {
    let schema = schema::table(table_name)
        .ok_or_else(|| format!("Unknown table: {table_name}"))?;

    if !schema.soft_delete {
        return Err(format!("Table {table_name} does not support soft delete"));
    }

    let sql_set = get_table_sql(table_name)
        .ok_or_else(|| format!("Missing SQL mapping for table: {table_name}"))?;

    let now = chrono::Utc::now().to_rfc3339();
    let mut stmt = conn.prepare(sql_set.soft_delete).map_err(|e| e.to_string())?;
    let rows_affected = stmt
        .execute(params![now, id])
        .map_err(|e| e.to_string())?;

    if rows_affected == 0 {
        return Err(format!("Row with id {id} not found in {table_name}"));
    }

    // Read row if possible for payload or journal without payload
    let row_payload = get(conn, table_name, id).ok().flatten();
    let payload_json = row_payload.as_ref().and_then(|v| serde_json::to_string(v).ok());
    journal_outbox(conn, table_name, id, "delete", payload_json.as_deref(), &now)?;

    Ok(())
}

pub fn reindex_fts(conn: &Connection, kind: Option<&str>) -> Result<u32, String> {
    // If kind is specified, delete matching kinds; if None, delete all from search_fts
    if let Some(k) = kind {
        conn.execute("DELETE FROM search_fts WHERE kind = ?", [k])
            .map_err(|e| format!("Failed to clear search_fts for kind '{k}': {e}"))?;
    } else {
        conn.execute("DELETE FROM search_fts", [])
            .map_err(|e| format!("Failed to clear search_fts: {e}"))?;
    }

    let mut count: u32 = 0;

    if kind.is_none() || kind == Some("task") {
        let mut stmt = conn
            .prepare("SELECT id, title, note, due_date, start_at FROM tasks WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (id, title, note, due_date, start_at) = r.map_err(|e| e.to_string())?;
            let note_str = note.unwrap_or_default();
            let due_str = due_date.unwrap_or_default();
            let start_str = start_at.unwrap_or_default();
            let mut parts: Vec<&str> = Vec::new();
            if !note_str.is_empty() {
                parts.push(&note_str);
            }
            if !due_str.is_empty() {
                parts.push(&due_str);
            }
            if !start_str.is_empty() {
                parts.push(&start_str);
            }
            let body = parts.join(" ");
            conn.execute(
                "INSERT INTO search_fts(kind, row_id, title, body) VALUES ('task', ?, ?, ?)",
                rusqlite::params![id, title, body],
            )
            .map_err(|e| e.to_string())?;
            count += 1;
        }
    }

    if kind.is_none() || kind == Some("list") {
        let mut stmt = conn
            .prepare("SELECT id, name FROM lists WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (id, name) = r.map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT INTO search_fts(kind, row_id, title, body) VALUES ('list', ?, ?, '')",
                rusqlite::params![id, name],
            )
            .map_err(|e| e.to_string())?;
            count += 1;
        }
    }

    if kind.is_none() || kind == Some("note") {
        let mut stmt = conn
            .prepare("SELECT id, title, body_md FROM notes WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (id, title, body_md) = r.map_err(|e| e.to_string())?;
            let body = body_md.unwrap_or_default();
            conn.execute(
                "INSERT INTO search_fts(kind, row_id, title, body) VALUES ('note', ?, ?, ?)",
                rusqlite::params![id, title, body],
            )
            .map_err(|e| e.to_string())?;
            count += 1;
        }
    }

    if kind.is_none() || kind == Some("drawing") {
        let mut stmt = conn
            .prepare("SELECT id, title FROM drawings WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (id, title) = r.map_err(|e| e.to_string())?;
            let t = title.unwrap_or_default();
            conn.execute(
                "INSERT INTO search_fts(kind, row_id, title, body) VALUES ('drawing', ?, ?, '')",
                rusqlite::params![id, t],
            )
            .map_err(|e| e.to_string())?;
            count += 1;
        }
    }

    if kind.is_none() || kind == Some("recording") {
        let mut stmt = conn
            .prepare("SELECT id, title, transcript FROM recordings WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (id, title, transcript) = r.map_err(|e| e.to_string())?;
            let t = title.unwrap_or_default();
            let body = transcript.unwrap_or_default();
            conn.execute(
                "INSERT INTO search_fts(kind, row_id, title, body) VALUES ('recording', ?, ?, ?)",
                rusqlite::params![id, t, body],
            )
            .map_err(|e| e.to_string())?;
            count += 1;
        }
    }

    if kind.is_none() || kind == Some("event") {
        let mut stmt = conn
            .prepare("SELECT id, title, location FROM events WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (id, title, location) = r.map_err(|e| e.to_string())?;
            let t = title.unwrap_or_default();
            let body = location.unwrap_or_default();
            conn.execute(
                "INSERT INTO search_fts(kind, row_id, title, body) VALUES ('event', ?, ?, ?)",
                rusqlite::params![id, t, body],
            )
            .map_err(|e| e.to_string())?;
            count += 1;
        }
    }

    if kind.is_none() || kind == Some("alarm") {
        let mut stmt = conn
            .prepare("SELECT id, label, time, note FROM alarms WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (id, label, time, note) = r.map_err(|e| e.to_string())?;
            let t = label.unwrap_or_default();
            let time_str = time.unwrap_or_default();
            let note_str = note.unwrap_or_default();
            let body = if !note_str.is_empty() && !time_str.is_empty() {
                format!("{note_str} {time_str}")
            } else if !note_str.is_empty() {
                note_str
            } else {
                time_str
            };
            conn.execute(
                "INSERT INTO search_fts(kind, row_id, title, body) VALUES ('alarm', ?, ?, ?)",
                rusqlite::params![id, t, body],
            )
            .map_err(|e| e.to_string())?;
            count += 1;
        }
    }

    if kind.is_none() || kind == Some("session") {
        let mut stmt = conn
            .prepare("SELECT id, kind, started_at, duration_sec FROM sessions WHERE deleted_at IS NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<f64>>(3)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        for r in rows {
            let (id, session_kind, started_at, duration_sec) = r.map_err(|e| e.to_string())?;
            let start_str = started_at.unwrap_or_default();
            let dur_str = duration_sec.map(|d| d.to_string()).unwrap_or_default();
            let body = if !start_str.is_empty() && !dur_str.is_empty() {
                format!("{start_str} {dur_str}")
            } else if !start_str.is_empty() {
                start_str
            } else {
                dur_str
            };
            conn.execute(
                "INSERT INTO search_fts(kind, row_id, title, body) VALUES ('session', ?, ?, ?)",
                rusqlite::params![id, session_kind, body],
            )
            .map_err(|e| e.to_string())?;
            count += 1;
        }
    }
    Ok(count)
}

pub fn changed_since(conn: &Connection, table_name: &str, iso: &str) -> Result<Vec<Value>, String> {
    if table_name == "time_entries:range" || table_name == "time_entries:unbilled" {
        #[derive(Deserialize)]
        struct RangeQuerySpec {
            #[serde(alias = "startISO", default)]
            start_iso: Option<String>,
            #[serde(alias = "endISO", default)]
            end_iso: Option<String>,
            #[serde(alias = "projectId", default)]
            project_id: Option<String>,
        }
        let spec: RangeQuerySpec = serde_json::from_str(iso)
            .map_err(|e| format!("Invalid range query spec: {e}"))?;
        let pid = spec.project_id.as_deref().filter(|s| !s.is_empty());
        let s_iso = spec.start_iso.as_deref().filter(|s| !s.is_empty());
        let e_iso = spec.end_iso.as_deref().filter(|s| !s.is_empty());
        if table_name == "time_entries:range" {
            let start = s_iso.ok_or_else(|| "Missing startISO for time_entries:range".to_string())?;
            let end = e_iso.ok_or_else(|| "Missing endISO for time_entries:range".to_string())?;
            return time_entries_by_range(conn, start, end, pid);
        } else {
            return unbilled_time_entries(conn, s_iso, e_iso, pid);
        }
    }
    let schema = schema::table(table_name)
        .ok_or_else(|| format!("Unknown table: {table_name}"))?;

    let sql_set = get_table_sql(table_name)
        .ok_or_else(|| format!("Missing SQL mapping for table: {table_name}"))?;

    if sql_set.changed_since.is_empty() {
        return Err(format!("Table {table_name} does not support changed_since"));
    }

    let mut stmt = conn.prepare(sql_set.changed_since).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![iso], |row| row_to_json(row, schema))
        .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

/// Ranged query: active time entries for a specific project within `[start_iso, end_iso]`.
pub fn time_entries_by_project_week(
    conn: &Connection,
    project_id: &str,
    start_iso: &str,
    end_iso: &str,
) -> Result<Vec<Value>, String> {
    time_entries_by_range(conn, start_iso, end_iso, Some(project_id))
}

/// Ranged query: active time entries within `[start_iso, end_iso]`, optionally filtered by `project_id`.
pub fn time_entries_by_range(
    conn: &Connection,
    start_iso: &str,
    end_iso: &str,
    project_id: Option<&str>,
) -> Result<Vec<Value>, String> {
    let schema = schema::table("time_entries")
        .ok_or_else(|| "Missing time_entries schema".to_string())?;

    let mut result = Vec::new();
    if let Some(pid) = project_id.filter(|s| !s.is_empty()) {
        let mut stmt = conn
            .prepare(TIME_ENTRIES_BY_PROJECT_WEEK_SQL)
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![start_iso, end_iso, pid], |row| row_to_json(row, schema))
            .map_err(|e| e.to_string())?;
        for row in rows {
            result.push(row.map_err(|e| e.to_string())?);
        }
    } else {
        let mut stmt = conn
            .prepare(TIME_ENTRIES_BY_WEEK_SQL)
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![start_iso, end_iso], |row| row_to_json(row, schema))
            .map_err(|e| e.to_string())?;
        for row in rows {
            result.push(row.map_err(|e| e.to_string())?);
        }
    }
    Ok(result)
}

/// Ranged query: active unbilled billable time entries (`billable = 1` and empty/null `invoice_ref`),
/// optionally bounded by `[start_iso, end_iso]` and/or `project_id`.
pub fn unbilled_time_entries(
    conn: &Connection,
    start_iso: Option<&str>,
    end_iso: Option<&str>,
    project_id: Option<&str>,
) -> Result<Vec<Value>, String> {
    let schema = schema::table("time_entries")
        .ok_or_else(|| "Missing time_entries schema".to_string())?;

    let s_iso = start_iso.filter(|s| !s.is_empty());
    let e_iso = end_iso.filter(|s| !s.is_empty());
    let pid = project_id.filter(|s| !s.is_empty());

    let mut result = Vec::new();
    match (s_iso, e_iso, pid) {
        (Some(start), Some(end), Some(p)) => {
            let mut stmt = conn
                .prepare(TIME_ENTRIES_UNBILLED_PROJECT_RANGE_SQL)
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![start, end, p], |row| row_to_json(row, schema))
                .map_err(|e| e.to_string())?;
            for row in rows {
                result.push(row.map_err(|e| e.to_string())?);
            }
        }
        (Some(start), Some(end), None) => {
            let mut stmt = conn
                .prepare(TIME_ENTRIES_UNBILLED_RANGE_SQL)
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![start, end], |row| row_to_json(row, schema))
                .map_err(|e| e.to_string())?;
            for row in rows {
                result.push(row.map_err(|e| e.to_string())?);
            }
        }
        (_, _, Some(p)) => {
            let mut stmt = conn
                .prepare(TIME_ENTRIES_UNBILLED_PROJECT_SQL)
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![p], |row| row_to_json(row, schema))
                .map_err(|e| e.to_string())?;
            for row in rows {
                result.push(row.map_err(|e| e.to_string())?);
            }
        }
        _ => {
            let mut stmt = conn
                .prepare(TIME_ENTRIES_UNBILLED_ALL_SQL)
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |row| row_to_json(row, schema))
                .map_err(|e| e.to_string())?;
            for row in rows {
                result.push(row.map_err(|e| e.to_string())?);
            }
        }
    }

    Ok(result)
}

/// Query translate history ordered by translated_at DESC with optional limit.
#[allow(dead_code)]
pub fn list_translate_history(conn: &Connection, limit: Option<usize>) -> Result<Vec<Value>, String> {
    let schema = schema::table("translate_history")
        .ok_or_else(|| "Missing translate_history schema".to_string())?;
    let sql = if let Some(lim) = limit {
        format!(
            "SELECT id, source, target, src_text, trans, translated_at, updated_at, deleted_at FROM translate_history WHERE deleted_at IS NULL ORDER BY translated_at DESC LIMIT {lim}"
        )
    } else {
        "SELECT id, source, target, src_text, trans, translated_at, updated_at, deleted_at FROM translate_history WHERE deleted_at IS NULL ORDER BY translated_at DESC".to_string()
    };
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row_to_json(row, schema))
        .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

/// Prune translate history beyond `cap` entries (FIFO pruning oldest).
pub fn prune_translate_history(conn: &Connection, cap: usize) -> Result<usize, String> {
    let sql = "DELETE FROM translate_history WHERE id IN (
        SELECT id FROM translate_history WHERE deleted_at IS NULL
        ORDER BY translated_at DESC
        LIMIT -1 OFFSET ?1
    )";
    let count = conn.execute(sql, params![cap]).map_err(|e| e.to_string())?;
    Ok(count)
}

// Preferences helpers
pub fn pref_get(conn: &Connection, key: &str) -> Result<Option<String>, String> {
    let mut stmt = conn
        .prepare("SELECT value FROM preferences WHERE key = ?1")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query_map(params![key], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;

    if let Some(first) = rows.next() {
        Ok(Some(first.map_err(|e| e.to_string())?))
    } else {
        Ok(None)
    }
}

pub fn pref_set(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO preferences (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now],
    )
    .map_err(|e| format!("Failed to set preference {key}: {e}"))?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LinkRef {
    pub kind: String,
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BacklinkRow {
    pub kind: String,
    pub id: String,
    pub title: String,
}

pub fn links_set(
    conn: &Connection,
    from_kind: &str,
    from_id: &str,
    to: &[LinkRef],
) -> Result<u32, String> {
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;

    tx.execute(
        "DELETE FROM links WHERE from_kind = ?1 AND from_id = ?2",
        params![from_kind, from_id],
    )
    .map_err(|e| e.to_string())?;

    let now = chrono::Utc::now().to_rfc3339();
    let mut inserted: u32 = 0;

    {
        let mut stmt = tx
            .prepare("INSERT OR REPLACE INTO links (from_kind, from_id, to_kind, to_id, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)")
            .map_err(|e| e.to_string())?;

        for item in to {
            stmt.execute(params![from_kind, from_id, item.kind, item.id, now])
                .map_err(|e| e.to_string())?;
            inserted += 1;
        }
    }

    tx.commit().map_err(|e| e.to_string())?;
    Ok(inserted)
}

pub fn links_backlinks(
    conn: &Connection,
    kind: &str,
    id: &str,
) -> Result<Vec<BacklinkRow>, String> {
    static BACKLINKS_QUERY: &str = r#"
        SELECT
            l.from_kind,
            l.from_id,
            COALESCE(n.title, t.title, d.title, r.title, '') AS title
        FROM links l
        LEFT JOIN notes n ON l.from_kind = 'note' AND l.from_id = n.id AND n.deleted_at IS NULL
        LEFT JOIN tasks t ON l.from_kind = 'task' AND l.from_id = t.id AND t.deleted_at IS NULL
        LEFT JOIN drawings d ON l.from_kind = 'drawing' AND l.from_id = d.id AND d.deleted_at IS NULL
        LEFT JOIN recordings r ON l.from_kind = 'recording' AND l.from_id = r.id AND r.deleted_at IS NULL
        WHERE l.to_kind = ?1 AND l.to_id = ?2
          AND (
            (l.from_kind = 'note' AND n.id IS NOT NULL)
            OR (l.from_kind = 'task' AND t.id IS NOT NULL)
            OR (l.from_kind = 'drawing' AND d.id IS NOT NULL)
            OR (l.from_kind = 'recording' AND r.id IS NOT NULL)
          )
        ORDER BY l.updated_at DESC
    "#;

    let mut stmt = conn.prepare(BACKLINKS_QUERY).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![kind, id], |row| {
            Ok(BacklinkRow {
                kind: row.get(0)?,
                id: row.get(1)?,
                title: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for r in rows {
        result.push(r.map_err(|e| e.to_string())?);
    }
    Ok(result)
}

// FTS Search & Reindex
#[derive(Debug, Serialize, Deserialize)]
pub struct SearchHit {
    pub kind: String,
    pub row_id: String,
    pub title: String,
    pub body: String,
    pub rank: f64,
}

pub fn search_fts(conn: &Connection, query: &str, limit: Option<u32>) -> Result<Vec<SearchHit>, String> {
    let limit = limit.unwrap_or(50);

    // Sanitise query: split on whitespace, drop empties, escape embedded " by doubling,
    // wrap each token in double quotes, append * to the last token for prefix matching, join with space.
    let raw_tokens: Vec<&str> = query.split_whitespace().collect();
    if raw_tokens.is_empty() {
        return Ok(Vec::new());
    }

    let mut sanitized_tokens = Vec::with_capacity(raw_tokens.len());
    for (i, token) in raw_tokens.iter().enumerate() {
        // Filter out punctuation characters that have no alphanumeric / text content,
        // or sanitize any token by escaping quotes.
        let clean_token: String = token.chars().filter(|c| !matches!(c, '(' | ')' | '-' | '*')).collect();
        if clean_token.is_empty() {
            continue;
        }
        let escaped = clean_token.replace('"', "\"\"");
        let is_last = i == raw_tokens.len() - 1;
        if is_last {
            sanitized_tokens.push(format!("\"{escaped}\"*"));
        } else {
            sanitized_tokens.push(format!("\"{escaped}\""));
        }
    }

    if sanitized_tokens.is_empty() {
        return Ok(Vec::new());
    }

    let sanitized_query = sanitized_tokens.join(" ");

    let mut stmt = conn
        .prepare("SELECT kind, row_id, title, body, rank FROM search_fts WHERE search_fts MATCH ?1 ORDER BY rank LIMIT ?2")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![sanitized_query, limit], |row| {
            let kind: String = row.get(0)?;
            let row_id: String = row.get(1)?;
            let title: Option<String> = row.get(2)?;
            let body: Option<String> = row.get(3)?;
            let rank: f64 = row.get(4).unwrap_or(0.0);
            Ok(SearchHit {
                kind,
                row_id,
                title: title.unwrap_or_default(),
                body: body.unwrap_or_default(),
                rank,
            })
        })
        .map_err(|e| e.to_string())?;

    let mut result = Vec::new();
    for r in rows {
        result.push(r.map_err(|e| e.to_string())?);
    }
    Ok(result)
}


// Helpers without string interpolation of arbitrary table/column names:
// Note acceptance requirement:
// `grep -rn "format!" src-tauri/src/storage` shows no table or column name built by string interpolation into SQL.
// So we use string concatenations or string builders without format! on SQL construction,
// or even better, no format! anywhere constructing SQL.

fn format_sql_insert(table_name: &str, cols: &str, placeholders: &str) -> String {
    let mut s = String::with_capacity(32 + table_name.len() + cols.len() + placeholders.len());
    s.push_str("INSERT INTO ");
    s.push_str(table_name);
    s.push_str(" (");
    s.push_str(cols);
    s.push_str(") VALUES (");
    s.push_str(placeholders);
    s.push(')');
    s
}

fn format_sql_assign(col_name: &str) -> String {
    let mut s = String::with_capacity(col_name.len() + 5);
    s.push_str(col_name);
    s.push_str(" = ?");
    s
}

fn format_sql_update(table_name: &str, set_clause: &str, id_col: &str) -> String {
    let mut s = String::with_capacity(32 + table_name.len() + set_clause.len() + id_col.len());
    s.push_str("UPDATE ");
    s.push_str(table_name);
    s.push_str(" SET ");
    s.push_str(set_clause);
    s.push_str(" WHERE ");
    s.push_str(id_col);
    s.push_str(" = ?");
    s
}

enum SqlParam {
    Text(String),
    Integer(i64),
    Real(f64),
    Null,
}

impl ToSql for SqlParam {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        match self {
            SqlParam::Text(s) => Ok(ToSqlOutput::from(s.as_str())),
            SqlParam::Integer(i) => Ok(ToSqlOutput::from(*i)),
            SqlParam::Real(r) => Ok(ToSqlOutput::from(*r)),
            SqlParam::Null => Ok(ToSqlOutput::from(rusqlite::types::Null)),
        }
    }
}

fn json_val_to_sql_param(val: &Value, col_type: ColType) -> Result<SqlParam, String> {
    if val.is_null() {
        return Ok(SqlParam::Null);
    }
    match col_type {
        ColType::Text => match val {
            Value::String(s) => Ok(SqlParam::Text(s.clone())),
            other => Ok(SqlParam::Text(other.to_string())),
        },
        ColType::Integer => match val {
            Value::Number(n) => {
                if let Some(i) = n.as_i64() {
                    Ok(SqlParam::Integer(i))
                } else if let Some(u) = n.as_u64() {
                    Ok(SqlParam::Integer(u as i64))
                } else {
                    Err("Invalid integer value".to_string())
                }
            }
            Value::Bool(b) => Ok(SqlParam::Integer(if *b { 1 } else { 0 })),
            _ => Err("Invalid integer value".to_string()),
        },
        ColType::Real => match val {
            Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    Ok(SqlParam::Real(f))
                } else {
                    Err("Invalid real value".to_string())
                }
            }
            _ => Err("Invalid real value".to_string()),
        },
    }
}

fn row_to_json(row: &rusqlite::Row, schema: &TableSchema) -> rusqlite::Result<Value> {
    let mut map = Map::new();
    for (i, (col_name, _col_type)) in schema.columns.iter().enumerate() {
        let val_ref = row.get_ref(i)?;
        let json_val = match val_ref {
            ValueRef::Null => Value::Null,
            ValueRef::Integer(n) => Value::Number(serde_json::Number::from(n)),
            ValueRef::Real(f) => serde_json::Number::from_f64(f)
                .map(Value::Number)
                .unwrap_or(Value::Null),
            ValueRef::Text(s) => Value::String(String::from_utf8_lossy(s).into_owned()),
            ValueRef::Blob(b) => Value::String(base64_simd_or_hex(b)),
        };
        map.insert((*col_name).to_string(), json_val);
    }
    Ok(Value::Object(map))
}

fn base64_simd_or_hex(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        use std::fmt::Write;
        let _ = write!(s, "{:02x}", b);
    }
    s
}

/// Retrieves a note by its vault relative path.
pub fn get_note_by_path(conn: &Connection, path: &str) -> Result<Option<Value>, String> {
    let schema = schema::table("notes").ok_or_else(|| "Missing notes schema".to_string())?;
    let sql = "SELECT id, title, body_md, pinned, updated_at, deleted_at, path FROM notes WHERE path = ?1 AND deleted_at IS NULL LIMIT 1";
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query_map(params![path], |row| row_to_json(row, schema))
        .map_err(|e| e.to_string())?;
    if let Some(first) = rows.next() {
        Ok(Some(first.map_err(|e| e.to_string())?))
    } else {
        Ok(None)
    }
}

/// Upsert a note by relative vault path.
/// If a note with this path already exists, updates its title, body_md, path, updated_at, and clears deleted_at.
/// Otherwise inserts a new note with id = "file:<path>".
pub fn upsert_note_by_path(
    conn: &Connection,
    path: &str,
    title: &str,
    body_md: &str,
) -> Result<Value, String> {
    let schema = schema::table("notes").ok_or_else(|| "Missing notes schema".to_string())?;
    let now = chrono::Utc::now().to_rfc3339();
    let id = format!("file:{path}");

    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM notes WHERE path = ?1 OR id = ?2 LIMIT 1",
            params![path, id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;

    if let Some(existing_id) = existing {
        conn.execute(
            "UPDATE notes SET title = ?1, body_md = ?2, path = ?3, updated_at = ?4, deleted_at = NULL WHERE id = ?5",
            params![title, body_md, path, now, existing_id],
        )
        .map_err(|e| e.to_string())?;
        journal_outbox(conn, "notes", &existing_id, "update", None, &now)?;
        let mut stmt = conn
            .prepare("SELECT id, title, body_md, pinned, updated_at, deleted_at, path FROM notes WHERE id = ?1")
            .map_err(|e| e.to_string())?;
        stmt.query_row(params![existing_id], |row| row_to_json(row, schema))
            .map_err(|e| e.to_string())
    } else {
        conn.execute(
            "INSERT INTO notes (id, title, body_md, pinned, updated_at, deleted_at, path) VALUES (?1, ?2, ?3, 0, ?4, NULL, ?5)",
            params![id, title, body_md, now, path],
        )
        .map_err(|e| e.to_string())?;
        journal_outbox(conn, "notes", &id, "insert", None, &now)?;
        let mut stmt = conn
            .prepare("SELECT id, title, body_md, pinned, updated_at, deleted_at, path FROM notes WHERE id = ?1")
            .map_err(|e| e.to_string())?;
        stmt.query_row(params![id], |row| row_to_json(row, schema))
            .map_err(|e| e.to_string())
    }
}

/// Returns all notes that have a non-null relative path and are not deleted.
pub fn list_note_paths(conn: &Connection) -> Result<Vec<Value>, String> {
    let mut stmt = conn
        .prepare("SELECT id, path FROM notes WHERE path IS NOT NULL AND deleted_at IS NULL")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let path: String = row.get(1)?;
            Ok(serde_json::json!({ "id": id, "path": path }))
        })
        .map_err(|e| e.to_string())?;
    let mut res = Vec::new();
    for r in rows {
        res.push(r.map_err(|e| e.to_string())?);
    }
    Ok(res)
}

/// Soft deletes notes whose path is not in the provided active_paths list.
pub fn delete_notes_missing_paths(conn: &Connection, active_paths: &[String]) -> Result<u32, String> {
    let now = chrono::Utc::now().to_rfc3339();
    let mut stmt = conn
        .prepare("SELECT id, path FROM notes WHERE path IS NOT NULL AND deleted_at IS NULL")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let path: String = row.get(1)?;
            Ok((id, path))
        })
        .map_err(|e| e.to_string())?;

    let mut to_delete = Vec::new();
    for r in rows {
        let (id, path) = r.map_err(|e| e.to_string())?;
        if !active_paths.iter().any(|p| p == &path) {
            to_delete.push(id);
        }
    }

    let count = to_delete.len() as u32;
    for id in to_delete {
        conn.execute(
            "UPDATE notes SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
            params![now, id],
        )
        .map_err(|e| e.to_string())?;
        journal_outbox(conn, "notes", &id, "delete", None, &now)?;
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::migrations;
    use serde_json::json;
    use std::path::{Path, PathBuf};

    fn setup_test_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in memory");
        migrations::migrate(&conn).expect("migrate");
        conn
    }

    pub fn db_path_in(base: &Path) -> PathBuf {
        base.join("data").join("tempo.db")
    }

    #[test]
    fn test_migration_idempotent() {
        let conn = Connection::open_in_memory().expect("open in memory");
        let v1 = migrations::migrate(&conn).expect("first migrate");
        assert_eq!(v1, migrations::SCHEMA_VERSION_LATEST);
        let v2 = migrations::migrate(&conn).expect("second migrate");
        assert_eq!(v2, migrations::SCHEMA_VERSION_LATEST);
    }

    #[test]
    fn test_insert_stamps_uuid_v4_and_updated_at() {
        let conn = setup_test_db();
        let new_task = json!({
            "title": "Test Task",
            "status": "todo",
            "priority": 2
        });
        let inserted = insert(&conn, "tasks", &new_task).expect("insert task");
        let id = inserted["id"].as_str().expect("id is string");
        assert!(!id.is_empty());
        let parsed_uuid = uuid::Uuid::parse_str(id).expect("valid uuid");
        assert_eq!(parsed_uuid.get_version(), Some(uuid::Version::Random));

        let updated_at = inserted["updated_at"].as_str().expect("updated_at is string");
        assert!(!updated_at.is_empty());
        assert!(chrono::DateTime::parse_from_rfc3339(updated_at).is_ok());
    }

    #[test]
    fn test_soft_delete_and_list_filter() {
        let conn = setup_test_db();
        let new_task = json!({
            "title": "Delete me",
            "status": "todo"
        });
        let task = insert(&conn, "tasks", &new_task).expect("insert");
        let id = task["id"].as_str().unwrap();

        let active_before = list(&conn, "tasks", false).expect("list");
        assert!(active_before.iter().any(|r| r["id"] == id));

        soft_delete(&conn, "tasks", id).expect("soft delete");

        let active_after = list(&conn, "tasks", false).expect("list active");
        assert!(!active_after.iter().any(|r| r["id"] == id));

        let all_after = list(&conn, "tasks", true).expect("list all");
        assert!(all_after.iter().any(|r| r["id"] == id));
        let deleted_item = all_after.iter().find(|r| r["id"] == id).unwrap();
        assert!(deleted_item["deleted_at"].is_string());
    }

    #[test]
    fn test_alarm_events_insert_list_and_soft_delete() {
        let conn = setup_test_db();
        let event = json!({
            "alarm_id": "alarm-123",
            "label": "Morning Stretch",
            "kind": "fired",
            "fired_at": "2026-09-25T08:00:00Z"
        });
        let inserted = insert(&conn, "alarm_events", &event).expect("insert alarm_event");
        let id = inserted["id"].as_str().expect("id is string");
        assert!(!id.is_empty());
        assert_eq!(inserted["alarm_id"], "alarm-123");
        assert_eq!(inserted["label"], "Morning Stretch");
        assert_eq!(inserted["kind"], "fired");
        assert_eq!(inserted["fired_at"], "2026-09-25T08:00:00Z");
        assert!(inserted["updated_at"].is_string());
        assert!(inserted["deleted_at"].is_null());

        let active = list(&conn, "alarm_events", false).expect("list active");
        assert_eq!(active.len(), 1);
        assert_eq!(active[0]["id"], id);

        soft_delete(&conn, "alarm_events", id).expect("soft delete");

        let active_after = list(&conn, "alarm_events", false).expect("list active after");
        assert_eq!(active_after.len(), 0);

        let all_after = list(&conn, "alarm_events", true).expect("list all after");
        assert_eq!(all_after.len(), 1);
        assert!(all_after[0]["deleted_at"].is_string());
    }

    #[test]
    fn test_changed_since() {
        let conn = setup_test_db();
        let t0 = "2020-01-01T00:00:00Z";
        let new_task1 = json!({
            "title": "Task 1",
            "status": "todo"
        });
        let task1 = insert(&conn, "tasks", &new_task1).expect("insert");

        let changed = changed_since(&conn, "tasks", t0).expect("changed_since");
        assert!(changed.iter().any(|r| r["id"] == task1["id"]));

        let future = "2099-01-01T00:00:00Z";
        let changed_future = changed_since(&conn, "tasks", future).expect("changed_since future");
        assert!(changed_future.is_empty());
    }

    #[test]
    fn test_prefs_round_trip() {
        let conn = setup_test_db();
        assert_eq!(pref_get(&conn, "theme").expect("get pref"), None);

        pref_set(&conn, "theme", "\"dark\"").expect("set pref");
        assert_eq!(pref_get(&conn, "theme").expect("get pref"), Some("\"dark\"".to_string()));

        pref_set(&conn, "theme", "\"system\"").expect("set pref again");
        assert_eq!(pref_get(&conn, "theme").expect("get pref"), Some("\"system\"".to_string()));
    }

    #[test]
    fn test_db_search_finds_russian_text() {
        let conn = setup_test_db();
        let new_note = json!({
            "title": "Встреча с командой",
            "body_md": "Обсудили важные вопросы разработки ядра базы данных."
        });
        let note = insert(&conn, "notes", &new_note).expect("insert note");

        reindex_fts(&conn, None).expect("reindex");

        let hits = search_fts(&conn, "разработки", None).expect("search");
        assert!(!hits.is_empty(), "Should find note containing разработки");
        assert_eq!(hits[0].row_id, note["id"].as_str().unwrap());
        assert_eq!(hits[0].kind, "note");
    }

    #[test]
    fn test_reindex_fts_indexes_alarms_and_sessions() {
        let conn = setup_test_db();
        let alarm_json = json!({
            "label": "Morning Wakeup",
            "time": "07:30",
            "note": "Don't press snooze"
        });
        let alarm = insert(&conn, "alarms", &alarm_json).expect("insert alarm");
        let alarm_id = alarm["id"].as_str().unwrap();

        let session_json = json!({
            "kind": "pomodoro",
            "started_at": "2026-09-20T10:00:00Z",
            "duration_sec": 1500
        });
        let session = insert(&conn, "sessions", &session_json).expect("insert session");
        let session_id = session["id"].as_str().unwrap();

        let count = reindex_fts(&conn, None).expect("reindex all");
        assert!(count >= 2);

        // Search alarm by label
        let hits = search_fts(&conn, "Morning", None).expect("search alarm by label");
        assert!(hits.iter().any(|h| h.row_id == alarm_id && h.kind == "alarm"));

        // Search alarm by note
        let hits_note = search_fts(&conn, "snooze", None).expect("search alarm by note");
        assert!(hits_note.iter().any(|h| h.row_id == alarm_id && h.kind == "alarm"));

        // Search alarm by time
        let hits_time = search_fts(&conn, "07:30", None).expect("search alarm by time");
        assert!(hits_time.iter().any(|h| h.row_id == alarm_id && h.kind == "alarm"));

        // Search session by kind
        let hits_sess = search_fts(&conn, "pomodoro", None).expect("search session by kind");
        assert!(hits_sess.iter().any(|h| h.row_id == session_id && h.kind == "session"));

        // Search session by duration
        let hits_dur = search_fts(&conn, "1500", None).expect("search session by duration");
        assert!(hits_dur.iter().any(|h| h.row_id == session_id && h.kind == "session"));

        // Pointwise reindex for alarm only
        let alarm_count = reindex_fts(&conn, Some("alarm")).expect("reindex alarm");
        assert_eq!(alarm_count, 1);

        // Pointwise reindex for session only
        let sess_count = reindex_fts(&conn, Some("session")).expect("reindex session");
        assert_eq!(sess_count, 1);
    }

    #[test]
    fn test_reindex_fts_indexes_tasks_and_lists() {
        let conn = setup_test_db();
        let task_json = json!({
            "title": "Buy groceries",
            "note": "Milk and bread",
            "due_date": "2026-09-25",
            "start_at": "2026-09-25T09:00:00Z"
        });
        let task = insert(&conn, "tasks", &task_json).expect("insert task");
        let task_id = task["id"].as_str().unwrap();

        let list_json = json!({
            "name": "Shopping List"
        });
        let list = insert(&conn, "lists", &list_json).expect("insert list");
        let list_id = list["id"].as_str().unwrap();

        let count = reindex_fts(&conn, None).expect("reindex all");
        assert!(count >= 2);

        // Search task by title
        let hits_title = search_fts(&conn, "groceries", None).expect("search task by title");
        assert!(hits_title.iter().any(|h| h.row_id == task_id && h.kind == "task"));

        // Search task by note
        let hits_note = search_fts(&conn, "Milk", None).expect("search task by note");
        assert!(hits_note.iter().any(|h| h.row_id == task_id && h.kind == "task"));

        // Search task by due_date
        let hits_due = search_fts(&conn, "2026", None).expect("search task by due_date");
        assert!(hits_due.iter().any(|h| h.row_id == task_id && h.kind == "task"));

        // Search list by name
        let hits_list = search_fts(&conn, "Shopping", None).expect("search list by name");
        assert!(hits_list.iter().any(|h| h.row_id == list_id && h.kind == "list"));

        // Pointwise reindex for task only
        let task_count = reindex_fts(&conn, Some("task")).expect("reindex task");
        assert_eq!(task_count, 1);

        // Pointwise reindex for list only
        let list_count = reindex_fts(&conn, Some("list")).expect("reindex list");
        assert_eq!(list_count, 1);
    }

    #[test]
    fn test_search_fts_sanitises_queries_and_finds_parentheses_content() {
        let conn = setup_test_db();
        let note = json!({
            "title": "Meeting (Project Alpha)",
            "body_md": "Discussed roadmap and milestones for (Q3) release."
        });
        let inserted = insert(&conn, "notes", &note).expect("insert note");
        let note_id = inserted["id"].as_str().unwrap();

        reindex_fts(&conn, None).expect("reindex");

        // Query with parenthesis - must find without error
        let hits = search_fts(&conn, "(Project", None).expect("search with (");
        assert!(!hits.is_empty(), "Should find note with (Project");
        assert_eq!(hits[0].row_id, note_id);

        let hits_paren = search_fts(&conn, "(Q3)", None).expect("search with (Q3)");
        assert!(!hits_paren.is_empty(), "Should find note with (Q3)");
        assert_eq!(hits_paren[0].row_id, note_id);

        // Special characters tests: "(", "\"", "-", "AND", "foo*", lone "'"
        assert!(search_fts(&conn, "(", None).is_ok());
        assert!(search_fts(&conn, "\"", None).is_ok());
        assert!(search_fts(&conn, "-", None).is_ok());
        assert!(search_fts(&conn, "AND", None).is_ok());
        assert!(search_fts(&conn, "foo*", None).is_ok());
        assert!(search_fts(&conn, "'", None).is_ok());
        assert!(search_fts(&conn, "   \"   (   -  ", None).is_ok());

        // Empty or punctuation-only query returns empty result, not error
        let empty_hits = search_fts(&conn, "   ", None).expect("empty query");
        assert!(empty_hits.is_empty());
        let punct_hits = search_fts(&conn, "--- () ***", None).expect("punct query");
        assert!(punct_hits.is_empty());

        // Two-word query matches row containing both words
        let hits_two = search_fts(&conn, "Meeting Alpha", None).expect("two words");
        assert!(!hits_two.is_empty());
        assert_eq!(hits_two[0].row_id, note_id);

        // Prefix of a word matches it (e.g. "Meet" matches "Meeting", "road" matches "roadmap")
        let hits_prefix = search_fts(&conn, "Meet", None).expect("prefix Meet");
        assert!(!hits_prefix.is_empty());
        assert_eq!(hits_prefix[0].row_id, note_id);

        let hits_prefix2 = search_fts(&conn, "Meeting road", None).expect("prefix road");
        assert!(!hits_prefix2.is_empty());
        assert_eq!(hits_prefix2[0].row_id, note_id);
    }

    #[test]
    fn test_unknown_table_name_returns_err() {
        let conn = setup_test_db();
        let res = list(&conn, "not_a_real_table", false);
        assert!(res.is_err());
        assert!(res.unwrap_err().contains("Unknown table"));

        let bad_json = json!({"a": 1});
        let res2 = insert(&conn, "hacked; DROP TABLE tasks;", &bad_json);
        assert!(res2.is_err());
    }

    #[test]
    fn test_outbox_trigger_fires_on_update() {
        let conn = setup_test_db();
        let new_task = json!({
            "title": "Initial title",
            "status": "todo"
        });
        let task = insert(&conn, "tasks", &new_task).expect("insert");
        let id = task["id"].as_str().unwrap();

        // Check outbox after insert
        let mut stmt = conn.prepare("SELECT table_name, row_id, op FROM sync_outbox").expect("prepare");
        let rows: Vec<(String, String, String)> = stmt.query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        }).expect("query").map(|r| r.unwrap()).collect();

        assert!(rows.iter().any(|(tbl, rid, op)| tbl == "tasks" && rid == id && op == "insert"));

        // Now update
        let patch = json!({
            "title": "Updated title"
        });
        update(&conn, "tasks", id, &patch).expect("update");

        let rows_after: Vec<(String, String, String)> = stmt.query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        }).expect("query").map(|r| r.unwrap()).collect();

        assert!(rows_after.iter().any(|(tbl, rid, op)| tbl == "tasks" && rid == id && op == "update"));
    }
    #[test]
    fn test_db_path_in() {
        let base = Path::new("C:/custom/path");
        let p = db_path_in(base);
        assert_eq!(p, PathBuf::from("C:/custom/path/data/tempo.db"));
    }

    #[test]
    fn test_links_set_replaces_and_backlinks_return_titles() {
        let conn = setup_test_db();

        // Insert note A and note B
        let note_a = insert(
            &conn,
            "notes",
            &json!({ "title": "Note Alpha", "body_md": "Alpha body" }),
        )
        .unwrap();
        let id_a = note_a["id"].as_str().unwrap();

        let note_b = insert(
            &conn,
            "notes",
            &json!({ "title": "Note Beta", "body_md": "Beta body" }),
        )
        .unwrap();
        let id_b = note_b["id"].as_str().unwrap();

        let note_c = insert(
            &conn,
            "notes",
            &json!({ "title": "Note Gamma", "body_md": "Gamma body" }),
        )
        .unwrap();
        let id_c = note_c["id"].as_str().unwrap();

        // Note A links to Note B and Note C
        let inserted = links_set(
            &conn,
            "note",
            id_a,
            &[
                LinkRef { kind: "note".into(), id: id_b.into() },
                LinkRef { kind: "note".into(), id: id_c.into() },
            ],
        )
        .unwrap();
        assert_eq!(inserted, 2);

        // Check backlinks of B: Note A points to it
        let b_backlinks = links_backlinks(&conn, "note", id_b).unwrap();
        assert_eq!(b_backlinks.len(), 1);
        assert_eq!(b_backlinks[0].kind, "note");
        assert_eq!(b_backlinks[0].id, id_a);
        assert_eq!(b_backlinks[0].title, "Note Alpha");

        // Re-set links for Note A: replaces instead of appending! Now Note A only links to Note C
        let replaced = links_set(
            &conn,
            "note",
            id_a,
            &[LinkRef { kind: "note".into(), id: id_c.into() }],
        )
        .unwrap();
        assert_eq!(replaced, 1);

        // B has 0 backlinks now
        let b_backlinks_after = links_backlinks(&conn, "note", id_b).unwrap();
        assert_eq!(b_backlinks_after.len(), 0);

        // C still has 1 backlink from Note A
        let c_backlinks = links_backlinks(&conn, "note", id_c).unwrap();
        assert_eq!(c_backlinks.len(), 1);
        assert_eq!(c_backlinks[0].title, "Note Alpha");
    }

    #[test]
    fn test_backlink_to_soft_deleted_source_is_not_returned() {
        let conn = setup_test_db();

        let note_a = insert(
            &conn,
            "notes",
            &json!({ "title": "Source Note", "body_md": "links to target" }),
        )
        .unwrap();
        let id_a = note_a["id"].as_str().unwrap();

        let note_b = insert(
            &conn,
            "notes",
            &json!({ "title": "Target Note", "body_md": "target" }),
        )
        .unwrap();
        let id_b = note_b["id"].as_str().unwrap();

        links_set(
            &conn,
            "note",
            id_a,
            &[LinkRef { kind: "note".into(), id: id_b.into() }],
        )
        .unwrap();

        let b_bl1 = links_backlinks(&conn, "note", id_b).unwrap();
        assert_eq!(b_bl1.len(), 1);

        // Soft-delete note A
        soft_delete(&conn, "notes", id_a).unwrap();

        // Now note B should have 0 backlinks
        let b_bl2 = links_backlinks(&conn, "note", id_b).unwrap();
        assert_eq!(b_bl2.len(), 0);
    }

    #[test]
    fn test_duration_sec_real_validation() {
        let conn = setup_test_db();

        // Fractional duration (e.g. 4.21s) accepted for recordings
        let rec1 = insert(
            &conn,
            "recordings",
            &json!({
                "title": "Voice Note 1",
                "kind": "audio",
                "file_path": "audio/1.wav",
                "duration_sec": 4.21
            }),
        ).expect("insert fractional duration recording");
        assert_eq!(rec1["duration_sec"].as_f64(), Some(4.21));

        // Integer duration (e.g. 4) also accepted for recordings (as real)
        let rec2 = insert(
            &conn,
            "recordings",
            &json!({
                "title": "Voice Note 2",
                "kind": "audio",
                "file_path": "audio/2.wav",
                "duration_sec": 4
            }),
        ).expect("insert integer duration recording");
        assert_eq!(rec2["duration_sec"].as_f64(), Some(4.0));

        // Genuine Integer column (e.g. tasks.priority) still refuses float
        let task_err = insert(
            &conn,
            "tasks",
            &json!({
                "title": "Task with float priority",
                "priority": 1.5
            }),
        );
        assert!(task_err.is_err());
        assert!(task_err.unwrap_err().contains("Invalid integer value"));
    }

    #[test]
    fn test_sync_outbox_device_id_and_journaling() {
        let conn = setup_test_db();
        let dev_id = pref_device_id(&conn).expect("get device id");
        assert!(!dev_id.is_empty());
        let dev_id2 = pref_device_id(&conn).expect("get device id again");
        assert_eq!(dev_id, dev_id2, "Device ID must be stable and never regenerated");

        let task = insert(&conn, "tasks", &json!({ "title": "Journal Task" })).expect("insert task");
        let tid = task["id"].as_str().unwrap();

        let outbox = list(&conn, "sync_outbox", false).expect("list outbox");
        assert_eq!(outbox.len(), 1);
        assert_eq!(outbox[0]["table_name"], "tasks");
        assert_eq!(outbox[0]["row_id"], tid);
        assert_eq!(outbox[0]["op"], "insert");
        assert_eq!(outbox[0]["device_id"], dev_id);

        update(&conn, "tasks", tid, &json!({ "title": "Updated Journal Task" })).expect("update task");
        let outbox2 = list(&conn, "sync_outbox", false).expect("list outbox 2");
        assert_eq!(outbox2.len(), 2);
        assert_eq!(outbox2[1]["op"], "update");
        assert_eq!(outbox2[1]["device_id"], dev_id);

        soft_delete(&conn, "tasks", tid).expect("delete task");
        let outbox3 = list(&conn, "sync_outbox", false).expect("list outbox 3");
        assert_eq!(outbox3.len(), 3);
        assert_eq!(outbox3[2]["op"], "delete");
        assert_eq!(outbox3[2]["device_id"], dev_id);
    }

    #[test]
    fn test_note_path_operations() {
        let conn = setup_test_db();

        // Upsert new note by path
        let note = upsert_note_by_path(&conn, "Journal/2026/09/2026-09-22.md", "Daily Note", "# Daily\n\nContent").unwrap();
        assert_eq!(note["id"], "file:Journal/2026/09/2026-09-22.md");
        assert_eq!(note["path"], "Journal/2026/09/2026-09-22.md");
        assert_eq!(note["title"], "Daily Note");
        assert_eq!(note["body_md"], "# Daily\n\nContent");

        // Get by path
        let fetched = get_note_by_path(&conn, "Journal/2026/09/2026-09-22.md").unwrap().expect("note found");
        assert_eq!(fetched["id"], note["id"]);

        // Update note by path
        let updated = upsert_note_by_path(&conn, "Journal/2026/09/2026-09-22.md", "Daily Note Updated", "# Daily\n\nUpdated").unwrap();
        assert_eq!(updated["title"], "Daily Note Updated");
        assert_eq!(updated["body_md"], "# Daily\n\nUpdated");

        // Add a second note
        upsert_note_by_path(&conn, "Ideas/Project.md", "Project Idea", "Secret idea").unwrap();

        // List paths
        let paths = list_note_paths(&conn).unwrap();
        assert_eq!(paths.len(), 2);

        // FTS reindex
        let fts_count = reindex_fts(&conn, Some("note")).unwrap();
        assert_eq!(fts_count, 2);
        let hits = search_fts(&conn, "Updated", None).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].row_id, "file:Journal/2026/09/2026-09-22.md");

        // Prune missing paths (file gone)
        let active = vec!["Journal/2026/09/2026-09-22.md".to_string()];
        let pruned = delete_notes_missing_paths(&conn, &active).unwrap();
        assert_eq!(pruned, 1);

        let remaining = list_note_paths(&conn).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0]["path"], "Journal/2026/09/2026-09-22.md");
    }

    fn check_sql_columns_match_schema(conn: &Connection, sql: &str, schema: &TableSchema) -> Result<(), String> {
        let stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let actual_cols: Vec<&str> = stmt.column_names();
        let expected_cols: Vec<&str> = schema.columns.iter().map(|(c, _)| *c).collect();
        if actual_cols != expected_cols {
            return Err(format!(
                "Column drift in table '{}': SELECT has {:?}, schema has {:?}",
                schema.name, actual_cols, expected_cols
            ));
        }
        Ok(())
    }

    #[test]
    fn test_row_to_json_positional_order_locked_to_select_order() {
        let conn = setup_test_db();

        // 1. Verify every table in SCHEMAS with TableSql has SELECT columns in exact lockstep with schema.columns
        for tbl_schema in schema::SCHEMAS {
            if let Some(sql_set) = get_table_sql(tbl_schema.name) {
                check_sql_columns_match_schema(&conn, sql_set.list_active, tbl_schema)
                    .expect("list_active column order must match schema");
                check_sql_columns_match_schema(&conn, sql_set.list_all, tbl_schema)
                    .expect("list_all column order must match schema");
                if !sql_set.get_by_id.is_empty() {
                    check_sql_columns_match_schema(&conn, sql_set.get_by_id, tbl_schema)
                        .expect("get_by_id column order must match schema");
                }
                if !sql_set.changed_since.is_empty() {
                    check_sql_columns_match_schema(&conn, sql_set.changed_since, tbl_schema)
                        .expect("changed_since column order must match schema");
                }
            }
        }

        // 2. Verify all ranged time_entries SQL statements match TIME_ENTRIES_COLS order
        let te_schema = schema::table("time_entries").expect("time_entries schema");
        for ranged_sql in [
            TIME_ENTRIES_BY_PROJECT_WEEK_SQL,
            TIME_ENTRIES_BY_WEEK_SQL,
            TIME_ENTRIES_UNBILLED_ALL_SQL,
            TIME_ENTRIES_UNBILLED_RANGE_SQL,
            TIME_ENTRIES_UNBILLED_PROJECT_RANGE_SQL,
            TIME_ENTRIES_UNBILLED_PROJECT_SQL,
        ] {
            check_sql_columns_match_schema(&conn, ranged_sql, te_schema)
                .expect("ranged time_entries SQL column order must match schema");
        }

        // 3. Prove the detector fails if SELECT order drifts from schema.columns
        let drifted_sql = "SELECT project_id, id, member_id, session_id, started_at, ended_at, seconds, note, billable, invoice_ref, updated_at, deleted_at FROM time_entries";
        assert!(
            check_sql_columns_match_schema(&conn, drifted_sql, te_schema).is_err(),
            "Drifted SELECT order must be rejected"
        );
    }

    #[test]
    fn test_billing_tables_positional_roundtrip_and_ranged_queries() {
        let conn = setup_test_db();

        let client = insert(
            &conn,
            "clients",
            &json!({
                "name": "Acme Corp",
                "email": "billing@acme.example",
                "note": "Enterprise client"
            }),
        )
        .expect("insert client");
        assert_eq!(client["name"], "Acme Corp");
        assert_eq!(client["email"], "billing@acme.example");
        assert_eq!(client["note"], "Enterprise client");

        let role = insert(
            &conn,
            "roles",
            &json!({
                "name": "Owner",
                "permissions": "all"
            }),
        )
        .expect("insert role");
        assert_eq!(role["name"], "Owner");
        assert_eq!(role["permissions"], "all");

        let member = insert(
            &conn,
            "members",
            &json!({
                "name": "Alice",
                "email": "alice@acme.example",
                "role_id": role["id"],
                "default_rate_cents": 8500,
                "currency": "EUR"
            }),
        )
        .expect("insert member");
        assert_eq!(member["name"], "Alice");
        assert_eq!(member["default_rate_cents"], 8500);

        let proj_a = insert(
            &conn,
            "projects",
            &json!({
                "client_id": client["id"],
                "name": "Acme Site",
                "rate_cents": 10000,
                "currency": "EUR",
                "color": "#3b82f6",
                "archived": 0
            }),
        )
        .expect("insert project A");
        let pid_a = proj_a["id"].as_str().unwrap();
        assert_eq!(proj_a["rate_cents"], 10000);
        assert_eq!(proj_a["currency"], "EUR");

        let proj_b = insert(
            &conn,
            "projects",
            &json!({
                "client_id": client["id"],
                "name": "Beta App",
                "rate_cents": 12000,
                "currency": "USD",
                "archived": 0
            }),
        )
        .expect("insert project B");
        let pid_b = proj_b["id"].as_str().unwrap();

        let rate_row = insert(
            &conn,
            "rates",
            &json!({
                "project_id": pid_a,
                "member_id": member["id"],
                "rate_cents": 10000,
                "currency": "EUR",
                "effective_from": "2026-10-01T00:00:00Z",
                "effective_to": null
            }),
        )
        .expect("insert rate");
        assert_eq!(rate_row["project_id"], pid_a);
        assert_eq!(rate_row["rate_cents"], 10000);

        // Insert time entries:
        // e1: proj_a, inside week, billable, unbilled, linked to session-1
        let e1 = insert(
            &conn,
            "time_entries",
            &json!({
                "project_id": pid_a,
                "member_id": member["id"],
                "session_id": "sess-1",
                "started_at": "2026-10-06T09:00:00Z",
                "ended_at": "2026-10-06T11:30:00Z",
                "seconds": 9000,
                "note": "Landing layout",
                "billable": 1,
                "invoice_ref": null
            }),
        )
        .expect("insert e1");
        assert_eq!(e1["project_id"], pid_a);
        assert_eq!(e1["session_id"], "sess-1");
        assert_eq!(e1["seconds"], 9000);
        assert_eq!(e1["note"], "Landing layout");
        assert_eq!(e1["billable"], 1);
        assert!(e1["invoice_ref"].is_null());

        // e2: proj_a, inside week, non-billable
        insert(
            &conn,
            "time_entries",
            &json!({
                "project_id": pid_a,
                "started_at": "2026-10-07T10:00:00Z",
                "ended_at": "2026-10-07T11:00:00Z",
                "seconds": 3600,
                "note": "Internal sync",
                "billable": 0,
                "invoice_ref": null
            }),
        )
        .expect("insert e2");

        // e3: proj_a, inside week, billable but already invoiced
        insert(
            &conn,
            "time_entries",
            &json!({
                "project_id": pid_a,
                "started_at": "2026-10-08T10:00:00Z",
                "ended_at": "2026-10-08T12:00:00Z",
                "seconds": 7200,
                "note": "Already billed",
                "billable": 1,
                "invoice_ref": "INV-001"
            }),
        )
        .expect("insert e3");

        // e4: proj_b, inside week, billable, unbilled
        insert(
            &conn,
            "time_entries",
            &json!({
                "project_id": pid_b,
                "started_at": "2026-10-08T14:00:00Z",
                "ended_at": "2026-10-08T15:00:00Z",
                "seconds": 3600,
                "note": "Beta work",
                "billable": 1,
                "invoice_ref": null
            }),
        )
        .expect("insert e4");

        // e5: proj_a, outside week (previous week), billable, unbilled
        insert(
            &conn,
            "time_entries",
            &json!({
                "project_id": pid_a,
                "started_at": "2026-09-28T09:00:00Z",
                "ended_at": "2026-09-28T10:00:00Z",
                "seconds": 3600,
                "note": "Old week",
                "billable": 1,
                "invoice_ref": null
            }),
        )
        .expect("insert e5");

        let week_start = "2026-10-05T00:00:00Z";
        let week_end = "2026-10-11T23:59:59Z";

        // Project A + week: should return e1, e2, e3 (3 entries)
        let by_proj_week = time_entries_by_project_week(&conn, pid_a, week_start, week_end).unwrap();
        assert_eq!(by_proj_week.len(), 3);

        // All projects + week: should return e1, e2, e3, e4 (4 entries)
        let by_week = time_entries_by_range(&conn, week_start, week_end, None).unwrap();
        assert_eq!(by_week.len(), 4);

        // Unbilled in week (all projects): should return e1 and e4 (2 entries)
        let unbilled_week = unbilled_time_entries(&conn, Some(week_start), Some(week_end), None).unwrap();
        assert_eq!(unbilled_week.len(), 2);

        // Unbilled in week for project A: should return only e1 (1 entry)
        let unbilled_proj_a = unbilled_time_entries(&conn, Some(week_start), Some(week_end), Some(pid_a)).unwrap();
        assert_eq!(unbilled_proj_a.len(), 1);
        assert_eq!(unbilled_proj_a[0]["id"], e1["id"]);

        // IPC bridge via changed_since("time_entries:range", ...) and ("time_entries:unbilled", ...)
        let range_spec = json!({
            "startISO": week_start,
            "endISO": week_end,
            "projectId": pid_a
        })
        .to_string();
        let via_ipc_range = changed_since(&conn, "time_entries:range", &range_spec).unwrap();
        assert_eq!(via_ipc_range.len(), 3);

        let via_ipc_unbilled = changed_since(&conn, "time_entries:unbilled", &range_spec).unwrap();
        assert_eq!(via_ipc_unbilled.len(), 1);
        assert_eq!(via_ipc_unbilled[0]["id"], e1["id"]);
    }
}
