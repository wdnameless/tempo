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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct VocabRecord {
    pub id: String,
    pub wrong: String,
    pub right: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MemoryHit {
    pub id: String,
    pub snippet: String,
    pub rank: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct JobProfile {
    pub id: String,
    pub name: String,
    pub resume_doc_id: Option<String>,
    pub vacancy_doc_id: Option<String>,
    pub is_active: bool,
    pub updated_at: i64,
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

/// Lists all vocabulary corrections ordered by updated_at descending.
pub fn list_vocab(conn: &Connection) -> Result<Vec<VocabRecord>, String> {
    let mut stmt = conn
        .prepare("SELECT id, wrong, right, updated_at FROM interview_vocab ORDER BY updated_at DESC")
        .map_err(|e| format!("Failed to prepare list_vocab: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(VocabRecord {
                id: row.get(0)?,
                wrong: row.get(1)?,
                right: row.get(2)?,
                updated_at: row.get(3)?,
            })
        })
        .map_err(|e| format!("Failed to query interview_vocab: {e}"))?;

    let mut list = Vec::new();
    for row in rows {
        list.push(row.map_err(|e| format!("Failed to read vocab row: {e}"))?);
    }
    Ok(list)
}

/// Saves or updates a vocabulary correction (wrong -> right).
/// If id is provided and exists, updates it.
/// If no id is provided, updates by wrong if existing, otherwise inserts a new record.
/// Returns the vocab record ID.
pub fn save_vocab(
    conn: &Connection,
    wrong: &str,
    right: &str,
    id: Option<&str>,
) -> Result<String, String> {
    let trimmed_wrong = wrong.trim();
    if trimmed_wrong.is_empty() {
        return Err("Wrong text cannot be empty".to_string());
    }
    let trimmed_right = right.trim();
    if trimmed_right.is_empty() {
        return Err("Right text cannot be empty".to_string());
    }

    let now = now_monotonic_millis();

    let target_id = match id.map(str::trim).filter(|s| !s.is_empty()) {
        Some(tid) => tid.to_string(),
        None => conn
            .query_row(
                "SELECT id FROM interview_vocab WHERE wrong = ?1",
                params![trimmed_wrong],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| format!("Failed to check existing vocab: {e}"))?
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string()),
    };

    conn.execute(
        "INSERT INTO interview_vocab (id, wrong, right, updated_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(id) DO UPDATE SET wrong = excluded.wrong, right = excluded.right, updated_at = excluded.updated_at",
        params![target_id, trimmed_wrong, trimmed_right, now],
    )
    .map_err(|e| format!("Failed to save interview vocab: {e}"))?;

    Ok(target_id)
}

/// Deletes a vocabulary correction by ID.
pub fn delete_vocab(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM interview_vocab WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete interview vocab: {e}"))?;
    Ok(())
}

/// Indexes a text snippet into interview_memory_fts.
/// Trims text, rejects empty text with Err, truncates to 4000 unicode characters,
/// assigns a new UUID and monotonic timestamp, and returns the ID.
pub fn index_memory(
    conn: &Connection,
    session_id: Option<&str>,
    text: &str,
) -> Result<String, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("Memory text cannot be empty".to_string());
    }

    let truncated: String = if trimmed.chars().count() > 4000 {
        trimmed.chars().take(4000).collect()
    } else {
        trimmed.to_string()
    };

    let id = uuid::Uuid::new_v4().to_string();
    let created_at = now_monotonic_millis();
    let session_id_clean = session_id.map(str::trim).filter(|s| !s.is_empty());

    conn.execute(
        "INSERT INTO interview_memory_fts (id, session_id, text, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, session_id_clean, truncated, created_at],
    )
    .map_err(|e| format!("Failed to index memory: {e}"))?;

    Ok(id)
}

/// Searches interview_memory_fts using FTS5 MATCH.
/// Sanitizes query by stripping/quoting special characters `"*()^:`,
/// falls back to double-quoted phrase matching if needed.
/// Returns empty vector if query is empty after sanitization.
/// Uses snippet(interview_memory_fts, 2, '', '', '...', 32) for a 32-token snippet.
/// Ranks by FTS5 bm25 score via the built-in rank column (ordered by rank ASC).
pub fn search_memory(
    conn: &Connection,
    query: &str,
    limit: Option<u32>,
) -> Result<Vec<MemoryHit>, String> {
    let limit = limit.unwrap_or(5);
    let limit = if limit == 0 { 5 } else { limit };

    // Replace special chars `"*()^:` with spaces so word tokens separate cleanly
    let sanitized_raw: String = query
        .chars()
        .map(|c| if matches!(c, '"' | '*' | '(' | ')' | '^' | ':') { ' ' } else { c })
        .collect();

    let raw_tokens: Vec<&str> = sanitized_raw.split_whitespace().collect();
    if raw_tokens.is_empty() {
        return Ok(Vec::new());
    }

    let mut sanitized_tokens = Vec::with_capacity(raw_tokens.len());
    for (i, token) in raw_tokens.iter().enumerate() {
        let escaped = token.replace('"', "\"\"");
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

    let match_query = sanitized_tokens.join(" ");

    let execute_search = |q: &str| -> Result<Vec<MemoryHit>, rusqlite::Error> {
        let mut stmt = conn.prepare(
            "SELECT id, snippet(interview_memory_fts, 2, '', '', '...', 32), rank, text \
             FROM interview_memory_fts \
             WHERE interview_memory_fts MATCH ?1 \
             ORDER BY rank \
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![q, limit], |row| {
            let id: String = row.get(0)?;
            let mut snippet: String = row.get(1).unwrap_or_default();
            let rank: f64 = row.get(2).unwrap_or(0.0);
            let text: String = row.get(3).unwrap_or_default();
            if snippet.trim().is_empty() {
                snippet = text.chars().take(200).collect();
            }
            Ok(MemoryHit { id, snippet, rank })
        })?;

        let mut hits = Vec::new();
        for r in rows {
            hits.push(r?);
        }
        Ok(hits)
    };

    match execute_search(&match_query) {
        Ok(hits) => Ok(hits),
        Err(_) => {
            // Fallback to double-quoted phrase
            let clean_phrase: String = query
                .chars()
                .filter(|c| !matches!(c, '"' | '*' | '(' | ')' | '^' | ':'))
                .collect();
            let trimmed = clean_phrase.trim();
            if trimmed.is_empty() {
                return Ok(Vec::new());
            }
            let fallback_query = format!("\"{}\"", trimmed.replace('"', "\"\""));
            execute_search(&fallback_query).or(Ok(Vec::new()))
        }
    }
}

/// Lists all job profiles ordered by updated_at descending.
pub fn list_job_profiles(conn: &Connection) -> Result<Vec<JobProfile>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, name, resume_doc_id, vacancy_doc_id, is_active, updated_at \
             FROM interview_job_profiles \
             ORDER BY updated_at DESC",
        )
        .map_err(|e| format!("Failed to prepare list_job_profiles: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            let is_active_int: i64 = row.get(4)?;
            Ok(JobProfile {
                id: row.get(0)?,
                name: row.get(1)?,
                resume_doc_id: row.get(2)?,
                vacancy_doc_id: row.get(3)?,
                is_active: is_active_int != 0,
                updated_at: row.get(5)?,
            })
        })
        .map_err(|e| format!("Failed to query interview_job_profiles: {e}"))?;

    let mut list = Vec::new();
    for row in rows {
        list.push(row.map_err(|e| format!("Failed to read job profile row: {e}"))?);
    }
    Ok(list)
}


/// Saves or updates a job profile.
/// Trims name; returns Err if empty.
/// Upserts by id if provided, else generates a new UUID.
/// Preserves is_active on update; sets is_active = 0 on insert.
pub fn jobprofile_save(
    conn: &Connection,
    name: &str,
    resume_doc_id: Option<&str>,
    vacancy_doc_id: Option<&str>,
    id: Option<&str>,
) -> Result<String, String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err("Job profile name cannot be empty".to_string());
    }

    let resume_id = resume_doc_id.map(str::trim).filter(|s| !s.is_empty());
    let vacancy_id = vacancy_doc_id.map(str::trim).filter(|s| !s.is_empty());
    let target_id = id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

    let now = now_monotonic_millis();

    conn.execute(
        "INSERT INTO interview_job_profiles (id, name, resume_doc_id, vacancy_doc_id, is_active, updated_at) \
         VALUES (?1, ?2, ?3, ?4, 0, ?5) \
         ON CONFLICT(id) DO UPDATE SET \
           name = excluded.name, \
           resume_doc_id = excluded.resume_doc_id, \
           vacancy_doc_id = excluded.vacancy_doc_id, \
           updated_at = excluded.updated_at",
        params![target_id, trimmed_name, resume_id, vacancy_id, now],
    )
    .map_err(|e| format!("Failed to save job profile: {e}"))?;

    Ok(target_id)
}

/// Alias for jobprofile_save to match store convention.
pub fn save_job_profile(
    conn: &Connection,
    name: &str,
    resume_doc_id: Option<&str>,
    vacancy_doc_id: Option<&str>,
    id: Option<&str>,
) -> Result<String, String> {
    jobprofile_save(conn, name, resume_doc_id, vacancy_doc_id, id)
}

/// Deletes a job profile by ID.
pub fn jobprofile_delete(conn: &Connection, id: &str) -> Result<(), String> {
    conn.execute("DELETE FROM interview_job_profiles WHERE id = ?1", params![id])
        .map_err(|e| format!("Failed to delete job profile: {e}"))?;
    Ok(())
}

/// Alias for jobprofile_delete to match store convention.
pub fn delete_job_profile(conn: &Connection, id: &str) -> Result<(), String> {
    jobprofile_delete(conn, id)
}

/// Activates a single job profile (is_active = 1), clearing active flag from all other profiles.
/// Passing None (or an empty ID) unsets all active job profiles.
/// Returns Err if the specified ID is not found.
pub fn jobprofile_activate(conn: &Connection, id: Option<&str>) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| format!("Failed to start transaction: {e}"))?;

    tx.execute(
        "UPDATE interview_job_profiles SET is_active = 0 WHERE is_active != 0",
        [],
    )
    .map_err(|e| format!("Failed to clear active job profiles: {e}"))?;

    if let Some(target_id) = id.map(str::trim).filter(|s| !s.is_empty()) {
        let now = now_monotonic_millis();
        let updated = tx
            .execute(
                "UPDATE interview_job_profiles SET is_active = 1, updated_at = ?1 WHERE id = ?2",
                params![now, target_id],
            )
            .map_err(|e| format!("Failed to activate job profile: {e}"))?;

        if updated == 0 {
            return Err(format!("Job profile '{target_id}' not found"));
        }
    }

    tx.commit()
        .map_err(|e| format!("Failed to commit job profile activation: {e}"))?;

    Ok(())
}

/// Alias for jobprofile_activate to match store convention.
pub fn activate_job_profile(conn: &Connection, id: Option<&str>) -> Result<(), String> {
    jobprofile_activate(conn, id)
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

    #[test]
    fn test_vocab_round_trip_and_upsert() {
        let conn = setup_test_db();

        // 1. Save new vocab
        let id1 = save_vocab(&conn, "  тайпскрипт  ", " TypeScript ", None).unwrap();
        assert!(!id1.is_empty());

        // 2. List vocab
        let vocabs = list_vocab(&conn).unwrap();
        assert_eq!(vocabs.len(), 1);
        assert_eq!(vocabs[0].id, id1);
        assert_eq!(vocabs[0].wrong, "тайпскрипт");
        assert_eq!(vocabs[0].right, "TypeScript");

        // 3. Upsert by wrong without id
        let id2 = save_vocab(&conn, "тайпскрипт", "TS", None).unwrap();
        assert_eq!(id1, id2);

        let vocabs = list_vocab(&conn).unwrap();
        assert_eq!(vocabs.len(), 1);
        assert_eq!(vocabs[0].right, "TS");

        // 4. Update by id
        let id3 = save_vocab(&conn, "тайп скрипт", "TypeScript", Some(&id1)).unwrap();
        assert_eq!(id1, id3);

        let vocabs = list_vocab(&conn).unwrap();
        assert_eq!(vocabs.len(), 1);
        assert_eq!(vocabs[0].wrong, "тайп скрипт");
        assert_eq!(vocabs[0].right, "TypeScript");

        // 5. Validation error on empty
        assert!(save_vocab(&conn, "  ", "TS", None).is_err());
        assert!(save_vocab(&conn, "TS", "  ", None).is_err());

        // 6. Delete vocab
        delete_vocab(&conn, &id1).unwrap();
        assert!(list_vocab(&conn).unwrap().is_empty());
    }

    #[test]
    fn test_memory_round_trip_search_and_sanitize() {
        let conn = setup_test_db();

        // 1. Index 2 documents
        let doc1 = "Rust concurrency model is based on fearless concurrency with Send and Sync traits.";
        let doc2 = "TypeScript provides static type analysis on top of modern ECMAScript standard.";

        let id1 = index_memory(&conn, Some("sess_1"), doc1).unwrap();
        let id2 = index_memory(&conn, None, doc2).unwrap();
        assert!(!id1.is_empty());
        assert!(!id2.is_empty());
        assert_ne!(id1, id2);

        // 2. Reject empty text
        assert!(index_memory(&conn, None, "   ").is_err());

        // 3. Search hits & snippet non-empty
        let hits = search_memory(&conn, "fearless concurrency", Some(5)).unwrap();
        assert!(!hits.is_empty());
        assert_eq!(hits[0].id, id1);
        assert!(!hits[0].snippet.is_empty());

        let hits_ts = search_memory(&conn, "TypeScript static", None).unwrap();
        assert!(!hits_ts.is_empty());
        assert_eq!(hits_ts[0].id, id2);
        assert!(!hits_ts[0].snippet.is_empty());

        // 4. Special-char query safe
        // Special chars query that becomes empty after stripping -> Ok(vec![])
        let hits_special_empty = search_memory(&conn, "*()^:\"\"", None).unwrap();
        assert!(hits_special_empty.is_empty());

        // Special chars mixed with valid query -> strips special chars and finds result safely
        let hits_special_safe = search_memory(&conn, "rust*()^:concurrency", None).unwrap();
        assert!(!hits_special_safe.is_empty());
        assert_eq!(hits_special_safe[0].id, id1);

        // 5. Empty query returns empty vector
        assert!(search_memory(&conn, "", None).unwrap().is_empty());
        assert!(search_memory(&conn, "   ", None).unwrap().is_empty());

        // 6. Truncate 4000 chars without error
        let long_text = "a".repeat(5000);
        let id_long = index_memory(&conn, None, &long_text).unwrap();
        assert!(!id_long.is_empty());
    }

    #[test]
    fn test_job_profile_crud_and_single_active() {
        let conn = setup_test_db();

        // 1. Save new profiles
        let id1 = jobprofile_save(&conn, "  Rust Systems Engineer  ", Some("res_1"), Some("vac_1"), None).unwrap();
        let id2 = jobprofile_save(&conn, "Frontend Architect", None, None, None).unwrap();
        assert!(!id1.is_empty());
        assert!(!id2.is_empty());
        assert_ne!(id1, id2);

        // 2. List profiles
        let profiles = list_job_profiles(&conn).unwrap();
        assert_eq!(profiles.len(), 2);
        assert_eq!(profiles[0].id, id2); // id2 saved later -> updated_at DESC
        assert_eq!(profiles[1].id, id1);
        assert_eq!(profiles[1].name, "Rust Systems Engineer");
        assert_eq!(profiles[1].resume_doc_id.as_deref(), Some("res_1"));
        assert_eq!(profiles[1].vacancy_doc_id.as_deref(), Some("vac_1"));
        assert!(!profiles[0].is_active);
        assert!(!profiles[1].is_active);

        // 3. Upsert by ID
        let id2_updated = jobprofile_save(&conn, "Senior Frontend Architect", None, Some("vac_2"), Some(&id2)).unwrap();
        assert_eq!(id2, id2_updated);
        let profiles = list_job_profiles(&conn).unwrap();
        assert_eq!(profiles[0].id, id2);
        assert_eq!(profiles[0].name, "Senior Frontend Architect");
        assert_eq!(profiles[0].vacancy_doc_id.as_deref(), Some("vac_2"));

        // 4. Reject empty name
        assert!(jobprofile_save(&conn, "   ", None, None, None).is_err());

        // 5. Single-active activation
        jobprofile_activate(&conn, Some(&id1)).unwrap();
        let profiles = list_job_profiles(&conn).unwrap();
        let p1 = profiles.iter().find(|p| p.id == id1).unwrap();
        let p2 = profiles.iter().find(|p| p.id == id2).unwrap();
        assert!(p1.is_active);
        assert!(!p2.is_active);

        // Switch active to id2
        jobprofile_activate(&conn, Some(&id2)).unwrap();
        let profiles = list_job_profiles(&conn).unwrap();
        let p1 = profiles.iter().find(|p| p.id == id1).unwrap();
        let p2 = profiles.iter().find(|p| p.id == id2).unwrap();
        assert!(!p1.is_active);
        assert!(p2.is_active);

        // Deactivate all (passing None)
        jobprofile_activate(&conn, None).unwrap();
        let profiles = list_job_profiles(&conn).unwrap();
        assert!(profiles.iter().all(|p| !p.is_active));

        // Activating nonexistent ID returns error
        assert!(jobprofile_activate(&conn, Some("nonexistent_id")).is_err());

        // 6. Delete profile
        jobprofile_delete(&conn, &id1).unwrap();
        let profiles = list_job_profiles(&conn).unwrap();
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].id, id2);
    }
}
