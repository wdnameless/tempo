// src-tauri/src/interview/mod.rs
// Tauri IPC commands for the interview module.

pub mod coach;
pub mod loopback;
pub mod pill;
pub mod stealth;
pub mod store;

use tauri::AppHandle;
use std::sync::atomic::{AtomicBool, Ordering};

pub static INTERVIEW_SESSION_ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn is_interview_session_active() -> bool {
    INTERVIEW_SESSION_ACTIVE.load(Ordering::Relaxed)
}

pub fn set_interview_session_active(active: bool) {
    INTERVIEW_SESSION_ACTIVE.store(active, Ordering::Relaxed);
}

#[tauri::command]
pub fn interview_set_session_active(active: bool) {
    set_interview_session_active(active);
}
pub use store::{
    DocRecord, JobProfile, MemoryHit, PromptRecord, RuleRecord, ScoreRecord, SessionDetail,
    SessionSummary, VocabRecord,
};

#[tauri::command]
pub fn interview_create_session(
    app: AppHandle,
    title: Option<String>,
    scenario: Option<String>,
) -> Result<String, String> {
    crate::storage::with_db(&app, |conn| {
        store::create_session(conn, title.as_deref(), scenario.as_deref())
    })
}

#[tauri::command]
pub fn interview_append_turn(
    app: AppHandle,
    session_id: String,
    role: String,
    text: String,
) -> Result<String, String> {
    crate::storage::with_db(&app, |conn| {
        store::append_turn(conn, &session_id, &role, &text)
    })
}

#[tauri::command]
pub fn interview_list_sessions(
    app: AppHandle,
) -> Result<Vec<SessionSummary>, String> {
    crate::storage::with_db(&app, store::list_sessions)
}

#[tauri::command]
pub fn interview_get_session(
    app: AppHandle,
    id: String,
) -> Result<Option<SessionDetail>, String> {
    crate::storage::with_db(&app, |conn| store::get_session(conn, &id))
}

#[tauri::command]
pub fn interview_delete_session(
    app: AppHandle,
    id: String,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| store::delete_session(conn, &id))
}

#[tauri::command]
pub fn interview_list_prompts(
    app: AppHandle,
) -> Result<Vec<PromptRecord>, String> {
    crate::storage::with_db(&app, store::list_prompts)
}

#[tauri::command]
pub fn interview_save_prompt(
    app: AppHandle,
    name: String,
    body: String,
    id: Option<String>,
) -> Result<String, String> {
    crate::storage::with_db(&app, |conn| {
        store::save_prompt(conn, &name, &body, id.as_deref())
    })
}

#[tauri::command]
pub fn interview_delete_prompt(
    app: AppHandle,
    id: String,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| store::delete_prompt(conn, &id))
}

#[tauri::command]
pub fn interview_set_default_prompt(
    app: AppHandle,
    id: Option<String>,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| {
        store::set_default_prompt(conn, id.as_deref())
    })
}

#[tauri::command]
pub fn interview_list_docs(
    app: AppHandle,
) -> Result<Vec<DocRecord>, String> {
    crate::storage::with_db(&app, store::list_docs)
}

#[tauri::command]
pub fn interview_save_doc(
    app: AppHandle,
    name: String,
    body: String,
    kind: Option<String>,
    id: Option<String>,
) -> Result<String, String> {
    crate::storage::with_db(&app, |conn| {
        store::save_doc(conn, &name, &body, kind.as_deref(), id.as_deref())
    })
}

#[tauri::command]
pub fn interview_delete_doc(
    app: AppHandle,
    id: String,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| store::delete_doc(conn, &id))
}

#[tauri::command]
pub fn interview_set_doc_enabled(
    app: AppHandle,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| store::set_doc_enabled(conn, &id, enabled))
}

#[tauri::command]
pub fn interview_list_rules(
    app: AppHandle,
) -> Result<Vec<RuleRecord>, String> {
    crate::storage::with_db(&app, store::list_rules)
}

#[tauri::command]
pub fn interview_save_rule(
    app: AppHandle,
    text: String,
    source: Option<String>,
    id: Option<String>,
) -> Result<String, String> {
    crate::storage::with_db(&app, |conn| {
        store::save_rule(conn, &text, source.as_deref(), id.as_deref())
    })
}

#[tauri::command]
pub fn interview_delete_rule(
    app: AppHandle,
    id: String,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| store::delete_rule(conn, &id))
}

#[tauri::command]
pub fn interview_set_rule_enabled(
    app: AppHandle,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| store::set_rule_enabled(conn, &id, enabled))
}

#[tauri::command]
pub fn interview_save_score(
    app: AppHandle,
    session_id: String,
    score: i64,
    summary: Option<String>,
) -> Result<String, String> {
    crate::storage::with_db(&app, |conn| {
        store::save_score(conn, &session_id, score, summary.as_deref())
    })
}

#[tauri::command]
pub fn interview_list_scores(
    app: AppHandle,
    session_id: String,
) -> Result<Vec<ScoreRecord>, String> {
    crate::storage::with_db(&app, |conn| store::list_scores(conn, &session_id))
}

#[tauri::command]
pub fn interview_vocab_list(
    app: AppHandle,
) -> Result<Vec<VocabRecord>, String> {
    crate::storage::with_db(&app, store::list_vocab)
}

#[tauri::command]
pub fn interview_vocab_save(
    app: AppHandle,
    wrong: String,
    right: String,
    id: Option<String>,
) -> Result<String, String> {
    crate::storage::with_db(&app, |conn| {
        store::save_vocab(conn, &wrong, &right, id.as_deref())
    })
}

#[tauri::command]
pub fn interview_vocab_delete(
    app: AppHandle,
    id: String,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| store::delete_vocab(conn, &id))
}

#[tauri::command]
pub fn interview_memory_index(
    app: AppHandle,
    session_id: Option<String>,
    text: String,
) -> Result<String, String> {
    crate::storage::with_db(&app, |conn| {
        store::index_memory(conn, session_id.as_deref(), &text)
    })
}

#[tauri::command]
pub fn interview_memory_search(
    app: AppHandle,
    query: String,
    limit: Option<u32>,
) -> Result<Vec<MemoryHit>, String> {
    crate::storage::with_db(&app, |conn| {
        store::search_memory(conn, &query, limit)
    })
}

#[tauri::command]
pub fn interview_jobprofile_list(
    app: AppHandle,
) -> Result<Vec<JobProfile>, String> {
    crate::storage::with_db(&app, store::list_job_profiles)
}

#[tauri::command]
pub fn interview_jobprofile_save(
    app: AppHandle,
    name: String,
    resume_doc_id: Option<String>,
    vacancy_doc_id: Option<String>,
    id: Option<String>,
) -> Result<String, String> {
    crate::storage::with_db(&app, |conn| {
        store::jobprofile_save(
            conn,
            &name,
            resume_doc_id.as_deref(),
            vacancy_doc_id.as_deref(),
            id.as_deref(),
        )
    })
}

#[tauri::command]
pub fn interview_jobprofile_delete(
    app: AppHandle,
    id: String,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| store::jobprofile_delete(conn, &id))
}

#[tauri::command]
pub fn interview_jobprofile_activate(
    app: AppHandle,
    id: Option<String>,
) -> Result<(), String> {
    crate::storage::with_db(&app, |conn| store::jobprofile_activate(conn, id.as_deref()))
}

#[tauri::command]
pub async fn interview_web_search(
    query: String,
) -> Result<crate::live::web::WebSearchResult, String> {
    crate::live::web::search_web(&query).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_interview_session_active_flag() {
        set_interview_session_active(false);
        assert!(!is_interview_session_active());
        interview_set_session_active(true);
        assert!(is_interview_session_active());
        interview_set_session_active(false);
        assert!(!is_interview_session_active());
    }
}
