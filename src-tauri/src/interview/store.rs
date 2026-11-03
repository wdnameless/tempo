// src-tauri/src/interview/store.rs
// SQLite persistence for interview sessions, turns, and prompt templates.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicI64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static LAST_UPDATED_AT: AtomicI64 = AtomicI64::new(0);

/// Returns a monotonically increasing timestamp in milliseconds since UNIX epoch.
/// Ensures strict monotonicity even under rapid back-to-back writes.
pub fn now_monotonic_millis() -> i64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    loop {
        let prev = LAST_UPDATED_AT.load(Ordering::Acquire);
        let next = if now > prev { now } else { prev + 1 };
        if LAST_UPDATED_AT
            .compare_exchange_weak(prev, next, Ordering::Release, Ordering::Relaxed)
            .is_ok()
        {
            return next;
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionSummary {
    pub id: String,
    pub title: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionRecord {
    pub id: String,
    pub title: Option<String>,
    pub scenario: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TurnRecord {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub text: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionDetail {
    pub session: SessionRecord,
    pub turns: Vec<TurnRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PromptRecord {
    pub id: String,
    pub name: String,
    pub body: String,
    pub is_default: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DocRecord {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub body: String,
    pub enabled: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RuleRecord {
    pub id: String,
    pub text: String,
    pub source: String,
    pub enabled: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ScoreRecord {
    pub id: String,
    pub session_id: String,
    pub score: i64,
    pub summary: Option<String>,
    pub created_at: i64,
}

/// Creates a new interview session and returns its unique ID.
pub fn create_session(
    conn: &Connection,
    title: Option<&str>,
    scenario: Option<&str>,
) -> Result<String, String> {
    let scenario = match scenario.map(str::trim).filter(|s| !s.is_empty()) {
        Some("interview") | None => "interview",
        Some("chat") => "chat",
        Some("code") => "code",
        Some(other) => {
            return Err(format!(
                "Invalid scenario: '{other}'. Expected interview, chat, or code."
            ))
        }
    };
    let title = title.map(str::trim).filter(|t| !t.is_empty());
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_monotonic_millis();

    conn.execute(
        "INSERT INTO interview_sessions (id, title, scenario, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, title, scenario, now, now],
    )
    .map_err(|e| format!("Failed to create interview session: {e}"))?;

    Ok(id)
}

/// Appends a new turn to an existing session and updates the session's updated_at.
/// Returns the new turn's unique ID.
pub fn append_turn(
    conn: &Connection,
    session_id: &str,
    role: &str,
    text: &str,
) -> Result<String, String> {
    let role = match role.trim() {
        "question" => "question",
        "answer" => "answer",
        "note" => "note",
        other => {
            return Err(format!(
                "Invalid turn role: '{other}'. Expected question, answer, or note."
            ))
        }
    };

    let now = now_monotonic_millis();

    // Verify session exists and bump updated_at monotonically
    let updated = conn
        .execute(
            "UPDATE interview_sessions SET updated_at = ?1 WHERE id = ?2",
            params![now, session_id],
        )
        .map_err(|e| format!("Failed to update session updated_at: {e}"))?;

    if updated == 0 {
        return Err(format!("Session '{session_id}' not found"));
    }

    let turn_id = uuid::Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO interview_turns (id, session_id, role, text, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![turn_id, session_id, role, text, now],
    )
    .map_err(|e| format!("Failed to insert interview turn: {e}"))?;

    Ok(turn_id)
}

/// Lists all interview sessions ordered by updated_at descending.
pub fn list_sessions(conn: &Connection) -> Result<Vec<SessionSummary>, String> {
    let mut stmt = conn
        .prepare("SELECT id, title, updated_at FROM interview_sessions ORDER BY updated_at DESC")
        .map_err(|e| format!("Failed to prepare list_sessions: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(SessionSummary {
                id: row.get(0)?,
                title: row.get(1)?,
                updated_at: row.get(2)?,
            })
        })
        .map_err(|e| format!("Failed to query interview sessions: {e}"))?;

    let mut sessions = Vec::new();
    for row in rows {
        sessions.push(row.map_err(|e| format!("Failed to read session row: {e}"))?);
    }
    Ok(sessions)
}

/// Retrieves a session and its turns ordered by created_at ascending.
pub fn get_session(conn: &Connection, id: &str) -> Result<Option<SessionDetail>, String> {
    let session = conn
        .query_row(
            "SELECT id, title, scenario, created_at, updated_at FROM interview_sessions WHERE id = ?1",
            params![id],
            |row| {
                Ok(SessionRecord {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    scenario: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(|e| format!("Failed to query interview session: {e}"))?;

    let Some(session) = session else {
        return Ok(None);
    };

    let mut stmt = conn
        .prepare(
            "SELECT id, session_id, role, text, created_at FROM interview_turns WHERE session_id = ?1 ORDER BY created_at ASC",
        )
        .map_err(|e| format!("Failed to prepare get_session turns: {e}"))?;

    let turn_rows = stmt
        .query_map(params![id], |row| {
            Ok(TurnRecord {
                id: row.get(0)?,
                session_id: row.get(1)?,
                role: row.get(2)?,
                text: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| format!("Failed to query interview turns: {e}"))?;

    let mut turns = Vec::new();
    for row in turn_rows {
        turns.push(row.map_err(|e| format!("Failed to read turn row: {e}"))?);
    }

    Ok(Some(SessionDetail { session, turns }))
}

/// Deletes a session and all its associated turns.
pub fn delete_session(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM interview_turns WHERE session_id = ?1", params![id])
        .map_err(|e| format!("Failed to delete interview turns: {e}"))?;
    conn.execute("DELETE FROM interview_sessions WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete interview session: {e}"))?;
    Ok(())
}

/// Lists all prompt templates ordered by is_default descending, then updated_at descending.
pub fn list_prompts(conn: &Connection) -> Result<Vec<PromptRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, body, is_default, updated_at FROM interview_prompts ORDER BY is_default DESC, updated_at DESC",
        )
        .map_err(|e| format!("Failed to prepare list_prompts: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            let is_default_num: i64 = row.get(3)?;
            Ok(PromptRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                body: row.get(2)?,
                is_default: is_default_num != 0,
                updated_at: row.get(4)?,
            })
        })
        .map_err(|e| format!("Failed to query interview prompts: {e}"))?;

    let mut prompts = Vec::new();
    for row in rows {
        prompts.push(row.map_err(|e| format!("Failed to read prompt row: {e}"))?);
    }
    Ok(prompts)
}

/// Saves or updates a prompt template. If id is provided and exists, updates it.
/// If no id is provided, updates by name if existing, otherwise inserts a new record.
/// Returns the prompt ID.
pub fn save_prompt(
    conn: &Connection,
    name: &str,
    body: &str,
    id: Option<&str>,
) -> Result<String, String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err("Prompt name cannot be empty".to_string());
    }

    let now = now_monotonic_millis();

    let target_id = match id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(tid) => tid.to_string(),
        None => conn
            .query_row(
                "SELECT id FROM interview_prompts WHERE name = ?1",
                params![trimmed_name],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to check existing prompt: {e}"))?
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
    };

    conn.execute(
        "INSERT INTO interview_prompts (id, name, body, is_default, updated_at) VALUES (?1, ?2, ?3, 0, ?4)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, body = excluded.body, updated_at = excluded.updated_at",
        params![target_id, trimmed_name, body, now],
    )
    .map_err(|e| format!("Failed to save interview prompt: {e}"))?;

    Ok(target_id)
}

/// Deletes a prompt template by ID.
pub fn delete_prompt(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM interview_prompts WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete interview prompt: {e}"))?;
    Ok(())
}

/// Sets a prompt as default (is_default = 1), clearing the default flag from all other prompts.
/// Passing None (or an empty ID) unsets all default prompts.
pub fn set_default_prompt(conn: &Connection, id: Option<&str>) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction: {e}"))?;

    tx.execute("UPDATE interview_prompts SET is_default = 0 WHERE is_default != 0", [])
        .map_err(|e| format!("Failed to clear default prompts: {e}"))?;

    if let Some(target_id) = id.map(str::trim).filter(|s| !s.is_empty()) {
        let now = now_monotonic_millis();
        let updated = tx
            .execute(
                "UPDATE interview_prompts SET is_default = 1, updated_at = ?1 WHERE id = ?2",
                params![now, target_id],
            )
            .map_err(|e| format!("Failed to set default prompt: {e}"))?;

        if updated == 0 {
            return Err(format!("Prompt '{target_id}' not found"));
        }
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit default prompt: {e}"))?;

    Ok(())
}

/// Lists all interview documents ordered by updated_at descending.
pub fn list_docs(conn: &Connection) -> Result<Vec<DocRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, kind, body, enabled, updated_at FROM interview_docs ORDER BY updated_at DESC",
        )
        .map_err(|e| format!("Failed to prepare list_docs: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            let enabled_num: i64 = row.get(4)?;
            Ok(DocRecord {
                id: row.get(0)?,
                name: row.get(1)?,
                kind: row.get(2)?,
                body: row.get(3)?,
                enabled: enabled_num != 0,
                updated_at: row.get(5)?,
            })
        })
        .map_err(|e| format!("Failed to query interview docs: {e}"))?;

    let mut docs = Vec::new();
    for row in rows {
        docs.push(row.map_err(|e| format!("Failed to read doc row: {e}"))?);
    }
    Ok(docs)
}

/// Saves or updates an interview document. If id is provided and exists, updates it.
/// If no id is provided, updates by name if existing, otherwise inserts a new record.
/// Returns the document ID.
pub fn save_doc(
    conn: &Connection,
    name: &str,
    body: &str,
    kind: Option<&str>,
    id: Option<&str>,
) -> Result<String, String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err("Document name cannot be empty".to_string());
    }

    let kind = kind
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .unwrap_or("doc");

    let now = now_monotonic_millis();

    let target_id = match id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(tid) => tid.to_string(),
        None => conn
            .query_row(
                "SELECT id FROM interview_docs WHERE name = ?1 ORDER BY updated_at DESC LIMIT 1",
                params![trimmed_name],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to check existing document: {e}"))?
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
    };

    conn.execute(
        "INSERT INTO interview_docs (id, name, kind, body, enabled, updated_at) VALUES (?1, ?2, ?3, ?4, 1, ?5)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, kind = excluded.kind, body = excluded.body, updated_at = excluded.updated_at",
        params![target_id, trimmed_name, kind, body, now],
    )
    .map_err(|e| format!("Failed to save interview doc: {e}"))?;

    Ok(target_id)
}

/// Deletes an interview document by ID.
pub fn delete_doc(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM interview_docs WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete interview doc: {e}"))?;
    Ok(())
}

/// Enables or disables an interview document.
pub fn set_doc_enabled(conn: &Connection, id: &str, enabled: bool) -> Result<(), String> {
    let now = now_monotonic_millis();
    let enabled_num: i64 = if enabled { 1 } else { 0 };
    let updated = conn
        .execute(
            "UPDATE interview_docs SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
            params![enabled_num, now, id],
        )
        .map_err(|e| format!("Failed to update interview doc enabled status: {e}"))?;

    if updated == 0 {
        return Err(format!("Document '{id}' not found"));
    }

    Ok(())
}

/// Lists all interview rules ordered by updated_at descending.
pub fn list_rules(conn: &Connection) -> Result<Vec<RuleRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, text, source, enabled, updated_at FROM interview_rules ORDER BY updated_at DESC",
        )
        .map_err(|e| format!("Failed to prepare list_rules: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            let enabled_num: i64 = row.get(3)?;
            Ok(RuleRecord {
                id: row.get(0)?,
                text: row.get(1)?,
                source: row.get(2)?,
                enabled: enabled_num != 0,
                updated_at: row.get(4)?,
            })
        })
        .map_err(|e| format!("Failed to query interview rules: {e}"))?;

    let mut rules = Vec::new();
    for row in rows {
        rules.push(row.map_err(|e| format!("Failed to read rule row: {e}"))?);
    }
    Ok(rules)
}

/// Saves or updates an interview rule.
/// If id is provided and exists, updates it.
/// If no id is provided, inserts a new record with a new UUID.
/// Text is trimmed and must be non-empty. Source defaults to 'manual'.
/// Returns the rule ID.
pub fn save_rule(
    conn: &Connection,
    text: &str,
    source: Option<&str>,
    id: Option<&str>,
) -> Result<String, String> {
    let trimmed_text = text.trim();
    if trimmed_text.is_empty() {
        return Err("Rule text cannot be empty".to_string());
    }

    let source = source
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("manual");

    let now = now_monotonic_millis();

    let target_id = match id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(tid) => tid.to_string(),
        None => uuid::Uuid::new_v4().to_string(),
    };

    conn.execute(
        "INSERT INTO interview_rules (id, text, source, enabled, updated_at) VALUES (?1, ?2, ?3, 1, ?4)
         ON CONFLICT(id) DO UPDATE SET text = excluded.text, source = excluded.source, updated_at = excluded.updated_at",
        params![target_id, trimmed_text, source, now],
    )
    .map_err(|e| format!("Failed to save interview rule: {e}"))?;

    Ok(target_id)
}

/// Deletes an interview rule by ID.
pub fn delete_rule(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM interview_rules WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete interview rule: {e}"))?;
    Ok(())
}

/// Enables or disables an interview rule.
pub fn set_rule_enabled(conn: &Connection, id: &str, enabled: bool) -> Result<(), String> {
    let now = now_monotonic_millis();
    let enabled_num: i64 = if enabled { 1 } else { 0 };
    let updated = conn
        .execute(
            "UPDATE interview_rules SET enabled = ?1, updated_at = ?2 WHERE id = ?3",
            params![enabled_num, now, id],
        )
        .map_err(|e| format!("Failed to update interview rule enabled status: {e}"))?;

    if updated == 0 {
        return Err(format!("Rule '{id}' not found"));
    }

    Ok(())
}

/// Saves an evaluation score for an interview session.
/// Score is clamped to 0..=10. Summary is truncated to at most 2000 unicode characters.
/// Returns the new score ID.
pub fn save_score(
    conn: &Connection,
    session_id: &str,
    score: i64,
    summary: Option<&str>,
) -> Result<String, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_monotonic_millis();
    let clamped_score = score.clamp(0, 10);

    let truncated_summary: Option<String> = summary.map(|s| {
        if s.chars().count() > 2000 {
            s.chars().take(2000).collect()
        } else {
            s.to_string()
        }
    });

    conn.execute(
        "INSERT INTO interview_scores (id, session_id, score, summary, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, session_id, clamped_score, truncated_summary, now],
    )
    .map_err(|e| format!("Failed to save interview score: {e}"))?;

    Ok(id)
}

/// Lists all evaluation scores for a session ordered by created_at ascending.
pub fn list_scores(conn: &Connection, session_id: &str) -> Result<Vec<ScoreRecord>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, session_id, score, summary, created_at FROM interview_scores WHERE session_id = ?1 ORDER BY created_at ASC",
        )
        .map_err(|e| format!("Failed to prepare list_scores: {e}"))?;

    let rows = stmt
        .query_map(params![session_id], |row| {
            Ok(ScoreRecord {
                id: row.get(0)?,
                session_id: row.get(1)?,
                score: row.get(2)?,
                summary: row.get(3)?,
                created_at: row.get(4)?,
            })
        })
        .map_err(|e| format!("Failed to query interview scores: {e}"))?;

    let mut scores = Vec::new();
    for row in rows {
        scores.push(row.map_err(|e| format!("Failed to read score row: {e}"))?);
    }
    Ok(scores)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    fn setup_test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        crate::storage::migrations::migrate(&conn).unwrap();
        conn
    }

    #[test]
    fn test_session_lifecycle_create_append_get_delete() {
        let conn = setup_test_db();

        // 1. Create session
        let session_id = create_session(&conn, Some("Junior Rust Developer"), Some("interview")).unwrap();
        assert!(!session_id.is_empty());

        // Initial get
        let detail = get_session(&conn, &session_id).unwrap().expect("session should exist");
        assert_eq!(detail.session.id, session_id);
        assert_eq!(detail.session.title.as_deref(), Some("Junior Rust Developer"));
        assert_eq!(detail.session.scenario, "interview");
        assert!(detail.turns.is_empty());
        let created_at = detail.session.created_at;
        let updated_at_initial = detail.session.updated_at;
        assert_eq!(created_at, updated_at_initial);

        // 2. Append turns: question, answer, note
        let q_id = append_turn(&conn, &session_id, "question", "Tell me about borrow checker").unwrap();
        let a_id = append_turn(
            &conn,
            &session_id,
            "answer",
            "The borrow checker enforces aliasing XOR mutability at compile time.",
        )
        .unwrap();
        let n_id = append_turn(&conn, &session_id, "note", "Good concise explanation").unwrap();

        assert_ne!(q_id, a_id);
        assert_ne!(a_id, n_id);

        // 3. Get session with turns in order
        let detail_after = get_session(&conn, &session_id).unwrap().expect("session should exist");
        assert_eq!(detail_after.turns.len(), 3);
        assert_eq!(detail_after.turns[0].id, q_id);
        assert_eq!(detail_after.turns[0].role, "question");
        assert_eq!(detail_after.turns[1].id, a_id);
        assert_eq!(detail_after.turns[1].role, "answer");
        assert_eq!(detail_after.turns[2].id, n_id);
        assert_eq!(detail_after.turns[2].role, "note");

        // Verify monotonic updated_at
        assert!(detail_after.session.updated_at > updated_at_initial);
        assert!(detail_after.turns[0].created_at <= detail_after.turns[1].created_at);
        assert!(detail_after.turns[1].created_at <= detail_after.turns[2].created_at);

        // 4. List sessions
        let list = list_sessions(&conn).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, session_id);
        assert_eq!(list[0].title.as_deref(), Some("Junior Rust Developer"));
        assert_eq!(list[0].updated_at, detail_after.session.updated_at);

        // 5. Delete session
        delete_session(&conn, &session_id).unwrap();
        let detail_deleted = get_session(&conn, &session_id).unwrap();
        assert!(detail_deleted.is_none());

        // Turns must also be deleted
        let turn_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM interview_turns WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(turn_count, 0);

        let list_empty = list_sessions(&conn).unwrap();
        assert!(list_empty.is_empty());
    }

    fn only_default_prompt_id(conn: &Connection) -> Option<String> {
        let prompts = list_prompts(conn).unwrap();
        let defs: Vec<_> = prompts.into_iter().filter(|p| p.is_default).collect();
        match defs.as_slice() {
            [] => None,
            [single] => Some(single.id.clone()),
            _ => panic!("Multiple default prompts found: {}", defs.len()),
        }
    }

    #[test]
    fn test_prompt_default_uniqueness() {
        let conn = setup_test_db();

        let p1 = save_prompt(&conn, "Prompt 1", "Body 1", None).unwrap();
        let p2 = save_prompt(&conn, "Prompt 2", "Body 2", None).unwrap();
        let p3 = save_prompt(&conn, "Prompt 3", "Body 3", None).unwrap();

        assert_eq!(list_prompts(&conn).unwrap().len(), 3);
        assert_eq!(only_default_prompt_id(&conn), None);

        // Set p1 as default
        set_default_prompt(&conn, Some(&p1)).unwrap();
        assert_eq!(only_default_prompt_id(&conn).as_deref(), Some(p1.as_str()));

        // Set p2 as default -> p1 must no longer be default
        set_default_prompt(&conn, Some(&p2)).unwrap();
        assert_eq!(only_default_prompt_id(&conn).as_deref(), Some(p2.as_str()));

        // Set p3 as default -> only p3 is default
        set_default_prompt(&conn, Some(&p3)).unwrap();
        assert_eq!(only_default_prompt_id(&conn).as_deref(), Some(p3.as_str()));

        // Set None as default -> no default prompt
        set_default_prompt(&conn, None).unwrap();
        assert_eq!(only_default_prompt_id(&conn), None);

        // Setting nonexistent prompt as default errors
        assert!(set_default_prompt(&conn, Some("nonexistent_id")).is_err());
    }

    #[test]
    fn test_prompt_crud_and_save_by_name() {
        let conn = setup_test_db();

        let p_id = save_prompt(&conn, "Rust Senior", "Original instructions", None).unwrap();
        // Update by name without id
        let p_id_updated = save_prompt(&conn, "Rust Senior", "Updated instructions", None).unwrap();
        assert_eq!(p_id, p_id_updated);

        let prompts = list_prompts(&conn).unwrap();
        assert_eq!(prompts.len(), 1);
        assert_eq!(prompts[0].body, "Updated instructions");

        // Delete prompt
        delete_prompt(&conn, &p_id).unwrap();
        let prompts_after = list_prompts(&conn).unwrap();
        assert!(prompts_after.is_empty());
    }

    #[test]
    fn test_doc_round_trip() {
        let conn = setup_test_db();

        // 1. save
        let doc_id = save_doc(&conn, "Context Doc", "Context body", Some("doc"), None).unwrap();
        assert!(!doc_id.is_empty());

        // 2. list
        let docs = list_docs(&conn).unwrap();
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].id, doc_id);
        assert_eq!(docs[0].name, "Context Doc");
        assert_eq!(docs[0].kind, "doc");
        assert_eq!(docs[0].body, "Context body");
        assert!(docs[0].enabled);

        // 3. toggle (disable)
        set_doc_enabled(&conn, &doc_id, false).unwrap();

        // 4. get-via-list
        let docs = list_docs(&conn).unwrap();
        assert_eq!(docs.len(), 1);
        assert_eq!(docs[0].id, doc_id);
        assert!(!docs[0].enabled);

        // 5. delete
        delete_doc(&conn, &doc_id).unwrap();

        // 6. list empty
        let docs = list_docs(&conn).unwrap();
        assert!(docs.is_empty());
    }

    #[test]
    fn test_doc_save_by_name_upsert() {
        let conn = setup_test_db();

        // Save initially with no id
        let id1 = save_doc(&conn, "System Architecture", "Version 1", None, None).unwrap();
        assert!(!id1.is_empty());

        let docs1 = list_docs(&conn).unwrap();
        assert_eq!(docs1.len(), 1);
        assert_eq!(docs1[0].body, "Version 1");
        assert_eq!(docs1[0].kind, "doc");
        assert!(docs1[0].enabled);

        // Toggle enabled to false
        set_doc_enabled(&conn, &id1, false).unwrap();

        // Save again with same name, no id (upsert by name)
        let id2 = save_doc(
            &conn,
            "System Architecture",
            "Version 2",
            Some("architecture"),
            None,
        )
        .unwrap();
        assert_eq!(id1, id2);

        let docs2 = list_docs(&conn).unwrap();
        assert_eq!(docs2.len(), 1);
        assert_eq!(docs2[0].id, id1);
        assert_eq!(docs2[0].name, "System Architecture");
        assert_eq!(docs2[0].body, "Version 2");
        assert_eq!(docs2[0].kind, "architecture");
        // Enabled status should be preserved across upsert
        assert!(!docs2[0].enabled);
        assert!(docs2[0].updated_at >= docs1[0].updated_at);
    }

    #[test]
    fn test_rule_round_trip() {
        let conn = setup_test_db();

        // 1. save_rule with trim, default source 'manual'
        let rule_id = save_rule(&conn, "  Speak clearly and concisely  ", None, None).unwrap();
        assert!(!rule_id.is_empty());

        // 2. list_rules (updated_at DESC)
        let rules = list_rules(&conn).unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].id, rule_id);
        assert_eq!(rules[0].text, "Speak clearly and concisely");
        assert_eq!(rules[0].source, "manual");
        assert!(rules[0].enabled);

        // 3. toggle (disable)
        set_rule_enabled(&conn, &rule_id, false).unwrap();

        // 4. get via list
        let rules = list_rules(&conn).unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].id, rule_id);
        assert!(!rules[0].enabled);

        // 5. delete
        delete_rule(&conn, &rule_id).unwrap();

        // 6. list empty
        let rules = list_rules(&conn).unwrap();
        assert!(rules.is_empty());
    }

    #[test]
    fn test_rule_save_upsert_and_validation() {
        let conn = setup_test_db();

        // Empty text -> Err
        assert!(save_rule(&conn, "   ", None, None).is_err());

        // Save initially with custom source
        let id1 = save_rule(&conn, "First rule", Some("custom_src"), None).unwrap();
        let rules1 = list_rules(&conn).unwrap();
        assert_eq!(rules1.len(), 1);
        assert_eq!(rules1[0].text, "First rule");
        assert_eq!(rules1[0].source, "custom_src");
        assert!(rules1[0].enabled);

        // Disable it
        set_rule_enabled(&conn, &id1, false).unwrap();

        // Upsert by id: updates text, keeps enabled status
        let id2 = save_rule(&conn, "Updated first rule", Some("manual"), Some(&id1)).unwrap();
        assert_eq!(id1, id2);

        let rules2 = list_rules(&conn).unwrap();
        assert_eq!(rules2.len(), 1);
        assert_eq!(rules2[0].id, id1);
        assert_eq!(rules2[0].text, "Updated first rule");
        assert!(!rules2[0].enabled);
    }

    #[test]
    fn test_score_round_trip_and_ordering() {
        let conn = setup_test_db();
        let session_id = "sess-123";

        // Save score 1
        let id1 = save_score(&conn, session_id, 7, Some("First assessment")).unwrap();
        assert!(!id1.is_empty());

        // Save score 2
        let id2 = save_score(&conn, session_id, 9, Some("Second assessment")).unwrap();
        assert!(!id2.is_empty());

        // Scores should be ordered by created_at ASC
        let scores = list_scores(&conn, session_id).unwrap();
        assert_eq!(scores.len(), 2);
        assert_eq!(scores[0].id, id1);
        assert_eq!(scores[0].session_id, session_id);
        assert_eq!(scores[0].score, 7);
        assert_eq!(scores[0].summary.as_deref(), Some("First assessment"));

        assert_eq!(scores[1].id, id2);
        assert_eq!(scores[1].session_id, session_id);
        assert_eq!(scores[1].score, 9);
        assert_eq!(scores[1].summary.as_deref(), Some("Second assessment"));
        assert!(scores[0].created_at <= scores[1].created_at);

        // Listing for a different session returns empty
        let other_scores = list_scores(&conn, "other-sess").unwrap();
        assert!(other_scores.is_empty());
    }

    #[test]
    fn test_score_clamp_and_truncate() {
        let conn = setup_test_db();
        let session_id = "sess-clamp-trunc";

        // Clamp below 0 -> 0
        let id_low = save_score(&conn, session_id, -5, None).unwrap();
        // Clamp above 10 -> 10
        let id_high = save_score(&conn, session_id, 15, None).unwrap();

        // Truncate summary > 2000 chars (2500 chars)
        let long_summary: String = "a".repeat(2500);
        let id_trunc = save_score(&conn, session_id, 8, Some(&long_summary)).unwrap();

        let scores = list_scores(&conn, session_id).unwrap();
        assert_eq!(scores.len(), 3);

        assert_eq!(scores[0].id, id_low);
        assert_eq!(scores[0].score, 0);
        assert_eq!(scores[0].summary, None);

        assert_eq!(scores[1].id, id_high);
        assert_eq!(scores[1].score, 10);
        assert_eq!(scores[1].summary, None);

        assert_eq!(scores[2].id, id_trunc);
        assert_eq!(scores[2].score, 8);
        let trunc_summary = scores[2].summary.as_ref().unwrap();
        assert_eq!(trunc_summary.chars().count(), 2000);
        assert_eq!(trunc_summary, &"a".repeat(2000));
    }
}
