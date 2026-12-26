//! Unified Live Operator task & background process ledger with DAG dependencies (Epic 2).
//!
//! Tracks every background job, delegated subagent, and mutating tool execution
//! in real time (`live://task-updated`), enforces dependency ordering without
//! cycles, and links checkpoints for one-click rollback inside the Live chat UI.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

const MAX_TASKS: usize = 120;
const MAX_LOGS_PER_TASK: usize = 40;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentTaskKind {
    Hermes,
    Paseo,
    Mcp,
    Shell,
    Fs,
    Git,
    SelfConfig,
    Subagent,
    Plan,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentTaskStatus {
    PendingApproval,
    Blocked,
    Running,
    Completed,
    Failed,
    Cancelled,
    RolledBack,
}

impl AgentTaskStatus {
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            AgentTaskStatus::Completed
                | AgentTaskStatus::Failed
                | AgentTaskStatus::Cancelled
                | AgentTaskStatus::RolledBack
        )
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskLogEntry {
    pub at_ms: u64,
    pub level: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTaskRecord {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub depends_on: Vec<String>,
    pub kind: AgentTaskKind,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    pub status: AgentTaskStatus,
    pub requires_approval: bool,
    pub cancellable: bool,
    #[serde(skip)]
    pub(crate) job_id: Option<String>,
    #[serde(skip)]
    pub(crate) expected: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub confirm_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<String>,
    pub rollback_available: bool,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
    #[serde(default)]
    pub logs: Vec<TaskLogEntry>,
}

#[derive(Debug, Clone)]
pub struct NewTaskInput {
    pub id: String,
    pub parent_id: Option<String>,
    pub depends_on: Vec<String>,
    pub kind: AgentTaskKind,
    pub title: String,
    pub tool_name: Option<String>,
    pub detail: Option<String>,
    pub requires_approval: bool,
    pub confirm_id: Option<String>,
    pub initial_status: AgentTaskStatus,
}

#[derive(Debug, Default)]
struct LedgerInner {
    tasks: HashMap<String, AgentTaskRecord>,
    order: Vec<String>,
}

impl LedgerInner {
    fn would_create_cycle(&self, task_id: &str, deps: &[String]) -> bool {
        if deps.iter().any(|d| d == task_id) {
            return true;
        }
        // DFS from each dependency: if we can reach `task_id`, adding edge task_id -> dep forms a cycle.
        let mut stack: Vec<&str> = deps.iter().map(|s| s.as_str()).collect();
        let mut visited: HashSet<&str> = HashSet::new();
        while let Some(cur) = stack.pop() {
            if cur == task_id {
                return true;
            }
            if !visited.insert(cur) {
                continue;
            }
            if let Some(rec) = self.tasks.get(cur) {
                for next in &rec.depends_on {
                    stack.push(next.as_str());
                }
            }
        }
        false
    }

    fn all_deps_completed(&self, deps: &[String]) -> bool {
        deps.iter().all(|dep_id| {
            self.tasks
                .get(dep_id)
                .is_some_and(|t| t.status == AgentTaskStatus::Completed)
        })
    }

    fn push_log(rec: &mut AgentTaskRecord, level: &str, message: impl Into<String>) {
        let msg = message.into();
        if msg.trim().is_empty() {
            return;
        }
        rec.logs.push(TaskLogEntry {
            at_ms: now_ms(),
            level: level.to_string(),
            message: msg.chars().take(400).collect(),
        });
        if rec.logs.len() > MAX_LOGS_PER_TASK {
            let extra = rec.logs.len() - MAX_LOGS_PER_TASK;
            rec.logs.drain(..extra);
        }
    }
}

pub struct TaskLedger {
    inner: Mutex<LedgerInner>,
    changed: tokio::sync::Notify,
    pub(crate) mutation: std::sync::Arc<tokio::sync::Mutex<()>>,
    pub(crate) rollback: tokio::sync::RwLock<()>,
}

impl Default for TaskLedger {
    fn default() -> Self {
        Self::new()
    }
}

impl TaskLedger {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(LedgerInner::default()),
            changed: tokio::sync::Notify::new(),
            mutation: Default::default(),
            rollback: tokio::sync::RwLock::new(()),
        }
    }

    /// Registers a unique task in the ledger, enforcing DAG acyclicity
    /// and automatic `Blocked` state if dependencies are not yet completed.
    pub fn register(&self, input: NewTaskInput) -> Result<AgentTaskRecord, String> {
        let mut guard = self.inner.lock().unwrap();
        let deps: Vec<String> = input
            .depends_on
            .into_iter()
            .map(|d| d.trim().to_string())
            .filter(|d| !d.is_empty())
            .collect();
        if guard.would_create_cycle(&input.id, &deps) {
            return Err("task_dependency_cycle".into());
        }
        if input.id.trim().is_empty() || guard.tasks.contains_key(&input.id) {
            return Err("invalid_or_duplicate_task_id".into());
        }
        for dep in &deps {
            let prev = guard.tasks.get(dep).ok_or("unknown_dependency")?;
            if prev.status.is_terminal() && prev.status != AgentTaskStatus::Completed {
                return Err("dependency_failed".into());
            }
        }
        if guard.order.len() >= MAX_TASKS {
            let pos = guard.order.iter().position(|id| {
                guard.tasks[id].status.is_terminal() && !deps.contains(id)
                    && !guard.tasks.values().any(|t| t.depends_on.contains(id))
            }).ok_or("task_ledger_full")?;
            let old = guard.order.remove(pos);
            guard.tasks.remove(&old);
        }
        let status = if !deps.is_empty()
            && !input.initial_status.is_terminal()
            && !guard.all_deps_completed(&deps)
        {
            AgentTaskStatus::Blocked
        } else {
            input.initial_status
        };
        let ts = now_ms();
        let cancellable = matches!(status, AgentTaskStatus::PendingApproval | AgentTaskStatus::Blocked)
            || (status == AgentTaskStatus::Running && super::task_runner::cancellable(input.tool_name.as_deref()));
        let mut rec = AgentTaskRecord {
            id: input.id.clone(),
            parent_id: input.parent_id,
            depends_on: deps,
            kind: input.kind,
            title: input.title.chars().take(120).collect(),
            tool_name: input.tool_name,
            detail: input.detail,
            status,
            requires_approval: input.requires_approval,
            cancellable,
            job_id: None,
            expected: None,
            confirm_id: input.confirm_id,
            checkpoint_id: None,
            rollback_available: false,
            created_at_ms: ts,
            updated_at_ms: ts,
            logs: Vec::new(),
        };
        let init_msg = match status {
            AgentTaskStatus::PendingApproval => "Ожидает подтверждения пользователя",
            AgentTaskStatus::Blocked => "Ожидает завершения зависимых задач",
            AgentTaskStatus::Running => "Задача запущена",
            _ => "Задача зарегистрирована",
        };
        LedgerInner::push_log(&mut rec, "info", init_msg);

        guard.order.push(rec.id.clone());
        guard.tasks.insert(rec.id.clone(), rec.clone());
        Ok(rec)
    }

    /// Updates a task's status and appends an optional log entry.
    /// Returns all updated records (including any downstream `Blocked` tasks
    /// newly unblocked when this task reaches `Completed`).
    pub fn set_status(
        &self,
        id: &str,
        status: AgentTaskStatus,
        log_level: &str,
        log_msg: Option<&str>,
    ) -> Vec<AgentTaskRecord> {
        self.transition(id, status, log_level, log_msg, false)
    }

    pub fn decide(&self, id: &str, approve: bool) -> Vec<AgentTaskRecord> {
        if approve {
            self.transition(id, AgentTaskStatus::Running, "info", Some("Подтверждено пользователем"), true)
        } else {
            self.transition(id, AgentTaskStatus::Cancelled, "warn", Some("Запуск отменён"), true)
        }
    }

    fn transition(&self, id: &str, status: AgentTaskStatus, log_level: &str,
        log_msg: Option<&str>, decision: bool) -> Vec<AgentTaskRecord> {
        let mut guard = self.inner.lock().unwrap();
        let mut changed = Vec::new();
        let Some(rec) = guard.tasks.get_mut(id) else {
            return changed;
        };
        if decision && rec.status != AgentTaskStatus::PendingApproval
            && !(rec.status == AgentTaskStatus::Blocked && status == AgentTaskStatus::Cancelled) {
            return changed;
        }
        if rec.status.is_terminal() || (status == AgentTaskStatus::Running
            && rec.status != AgentTaskStatus::PendingApproval && rec.status != AgentTaskStatus::Running)
        {
            return changed;
        }
        rec.status = status;
        rec.cancellable = status == AgentTaskStatus::Running
            && (rec.job_id.is_some() || super::task_runner::cancellable(rec.tool_name.as_deref()));
        rec.updated_at_ms = now_ms().max(rec.updated_at_ms + 1);
        if status != AgentTaskStatus::PendingApproval {
            rec.confirm_id = None;
        }
        if let Some(msg) = log_msg {
            LedgerInner::push_log(rec, log_level, msg);
        }
        changed.push(rec.clone());

        if status == AgentTaskStatus::Completed {
            let candidates: Vec<String> = guard
                .tasks
                .values()
                .filter(|t| {
                    t.status == AgentTaskStatus::Blocked
                        && t.depends_on.iter().any(|d| d == id)
                })
                .map(|t| t.id.clone())
                .collect();
            for cid in candidates {
                let ready = guard
                    .tasks
                    .get(&cid)
                    .is_some_and(|t| guard.all_deps_completed(&t.depends_on));
                if ready {
                    if let Some(dep_task) = guard.tasks.get_mut(&cid) {
                        dep_task.status = if dep_task.requires_approval {
                            AgentTaskStatus::PendingApproval
                        } else {
                            AgentTaskStatus::Running
                        };
                        dep_task.cancellable = dep_task.requires_approval
                            || super::task_runner::cancellable(dep_task.tool_name.as_deref());
                        dep_task.updated_at_ms = now_ms().max(dep_task.updated_at_ms + 1);
                        LedgerInner::push_log(
                            dep_task,
                            "info",
                            format!("Зависимость {id} выполнена — задача разблокирована"),
                        );
                        changed.push(dep_task.clone());
                    }
                }
            }
        }
        if matches!(status, AgentTaskStatus::Failed | AgentTaskStatus::Cancelled) {
            // Registration only accepts earlier dependencies, so creation order is topological.
            let LedgerInner { tasks, order } = &mut *guard;
            for key in order {
                let t = &tasks[key];
                if t.status == AgentTaskStatus::Blocked
                    && t.depends_on.iter().any(|d| matches!(tasks[d].status, AgentTaskStatus::Failed | AgentTaskStatus::Cancelled))
                {
                    let t = tasks.get_mut(key).unwrap();
                    t.status = AgentTaskStatus::Cancelled;
                    t.confirm_id = None;
                    t.cancellable = false;
                    t.updated_at_ms = now_ms().max(t.updated_at_ms + 1);
                    LedgerInner::push_log(t, "warn", "Зависимость не выполнена");
                    changed.push(t.clone());
                }
            }
        }
        self.changed.notify_waiters();
        changed
    }

    pub fn has_pending(&self) -> bool {
        self.inner.lock().unwrap().tasks.values().any(|t| t.status == AgentTaskStatus::PendingApproval)
    }

    pub async fn wait_for_decision(&self, id: &str) {
        loop {
            let notified = self.changed.notified();
            if !self.inner.lock().unwrap().tasks.get(id).is_some_and(|t| t.status == AgentTaskStatus::PendingApproval) {
                return;
            }
            notified.await;
        }
    }

    pub async fn wait_until_stopped(&self, id: &str) {
        loop {
            let notified = self.changed.notified();
            if !self.inner.lock().unwrap().tasks.get(id).is_some_and(|t| t.status == AgentTaskStatus::Running) {
                return;
            }
            notified.await;
        }
    }

    pub async fn wait_until_ready(&self, id: &str) -> Option<AgentTaskStatus> {
        loop {
            let notified = self.changed.notified();
            let status = self.inner.lock().unwrap().tasks.get(id)?.status;
            if status != AgentTaskStatus::Blocked {
                return Some(status);
            }
            notified.await;
        }
    }

    pub fn bind_job(&self, id: &str, job_id: &str) {
        if let Some(t) = self.inner.lock().unwrap().tasks.get_mut(id) {
            t.job_id = Some(job_id.into());
        }
    }

    pub fn job_tasks(&self, job_id: &str) -> Vec<String> {
        self.inner.lock().unwrap().tasks.values()
            .filter(|t| !t.status.is_terminal() && t.job_id.as_deref() == Some(job_id))
            .map(|t| t.id.clone()).collect()
    }

    pub fn ensure_rollback_allowed(&self, id: &str) -> Result<(), String> {
        let guard = self.inner.lock().unwrap();
        if !guard.tasks.get(id).is_some_and(|t| t.status == AgentTaskStatus::Completed && t.rollback_available) {
            return Err("rollback_unavailable".into());
        }
        if guard.tasks.values().any(|t| t.depends_on.iter().any(|d| d == id)
            && !matches!(t.status, AgentTaskStatus::Cancelled | AgentTaskStatus::Failed | AgentTaskStatus::RolledBack)) {
            return Err("rollback_dependents_first".into());
        }
        Ok(())
    }

    pub fn attach_checkpoint(&self, id: &str, checkpoint_id: String, expected: Option<serde_json::Value>) -> Option<AgentTaskRecord> {
        let mut guard = self.inner.lock().unwrap();
        let rec = guard.tasks.get_mut(id)?;
        rec.checkpoint_id = Some(checkpoint_id);
        rec.expected = expected;
        rec.rollback_available = true;
        rec.updated_at_ms = now_ms().max(rec.updated_at_ms + 1);
        LedgerInner::push_log(rec, "info", "Сохранён чекпоинт для отката");
        Some(rec.clone())
    }

    pub fn mark_rolled_back(&self, id: &str, summary: &str) -> Option<AgentTaskRecord> {
        let mut guard = self.inner.lock().unwrap();
        let rec = guard.tasks.get_mut(id)?;
        rec.status = AgentTaskStatus::RolledBack;
        rec.rollback_available = false;
        rec.expected = None;
        rec.updated_at_ms = now_ms().max(rec.updated_at_ms + 1);
        LedgerInner::push_log(rec, "warn", format!("Откат выполнен: {summary}"));
        Some(rec.clone())
    }

    pub fn get(&self, id: &str) -> Option<AgentTaskRecord> {
        self.inner.lock().unwrap().tasks.get(id).cloned()
    }

    /// Returns all tracked tasks, newest first.
    pub fn list(&self) -> Vec<AgentTaskRecord> {
        let guard = self.inner.lock().unwrap();
        guard
            .order
            .iter()
            .rev()
            .filter_map(|id| guard.tasks.get(id).cloned())
            .collect()
    }

    /// Clears only terminal tasks (Completed / Failed / Cancelled / RolledBack).
    #[allow(dead_code)]
    pub fn clear_finished(&self) -> Vec<AgentTaskRecord> {
        let mut guard = self.inner.lock().unwrap();
        let mut keep = HashSet::new();
        for id in guard.order.iter().rev() {
            let task = &guard.tasks[id];
            if !task.status.is_terminal() || keep.contains(id) {
                keep.insert(id.clone());
                keep.extend(task.depends_on.iter().cloned());
            }
        }
        guard.tasks.retain(|id, _| keep.contains(id));
        guard.order.retain(|id| keep.contains(id));
        guard
            .order
            .iter()
            .rev()
            .filter_map(|id| guard.tasks.get(id).cloned())
            .collect()
    }

    /// Removes every tracked task from the ledger regardless of status so
    /// clicking "Очистить" completely empties and hides the Tasks panel.
    pub fn clear_all(&self) -> Vec<AgentTaskRecord> {
        let mut guard = self.inner.lock().unwrap();
        guard.tasks.clear();
        guard.order.clear();
        Vec::new()
    }

    /// Computes topological DAG depth per task (0 = root, max(dep depth)+1 = dependent).
    pub fn dag_depths(&self) -> HashMap<String, usize> {
        let guard = self.inner.lock().unwrap();
        let mut memo: HashMap<String, usize> = HashMap::new();
        fn depth_of(
            id: &str,
            tasks: &HashMap<String, AgentTaskRecord>,
            memo: &mut HashMap<String, usize>,
            visiting: &mut HashSet<String>,
        ) -> usize {
            if let Some(&d) = memo.get(id) {
                return d;
            }
            if !visiting.insert(id.to_string()) {
                return 0;
            }
            let d = match tasks.get(id) {
                Some(rec) if !rec.depends_on.is_empty() => rec
                    .depends_on
                    .iter()
                    .filter(|dep| tasks.contains_key(*dep))
                    .map(|dep| depth_of(dep, tasks, memo, visiting) + 1)
                    .max()
                    .unwrap_or(0),
                _ => 0,
            };
            visiting.remove(id);
            memo.insert(id.to_string(), d);
            d
        }
        let mut visiting = HashSet::new();
        for id in guard.tasks.keys() {
            depth_of(id, &guard.tasks, &mut memo, &mut visiting);
        }
        memo
    }
}

pub fn emit_task_updated(app: &AppHandle, rec: &AgentTaskRecord) {
    let _ = app.emit("live://task-updated", rec);
}

pub fn emit_tasks_updated(app: &AppHandle, recs: &[AgentTaskRecord]) {
    for rec in recs {
        emit_task_updated(app, rec);
    }
}

pub fn emit_tasks_cleared(app: &AppHandle) {
    let _ = app.emit("live://task-updated", serde_json::json!({ "__cleared": true }));
    let _ = app.emit("live://tasks-cleared", serde_json::json!([]));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk(id: &str, deps: Vec<&str>, req_approval: bool) -> NewTaskInput {
        NewTaskInput {
            id: id.into(),
            parent_id: None,
            depends_on: deps.into_iter().map(String::from).collect(),
            kind: AgentTaskKind::Plan,
            title: format!("Task {id}"),
            tool_name: None,
            detail: None,
            requires_approval: req_approval,
            confirm_id: None,
            initial_status: AgentTaskStatus::Running,
        }
    }

    #[test]
    fn dag_blocks_dependent_task_unblocks_on_completion_and_rejects_cycles() {
        let ledger = TaskLedger::new();
        let t1 = ledger.register(mk("t1", vec![], false)).unwrap();
        assert_eq!(t1.status, AgentTaskStatus::Running);

        let t2 = ledger.register(mk("t2", vec!["t1"], true)).unwrap();
        assert_eq!(t2.status, AgentTaskStatus::Blocked);

        let t3 = ledger.register(mk("t3", vec!["t2"], false)).unwrap();
        assert_eq!(t3.status, AgentTaskStatus::Blocked);

        // Self-cycle and indirect cycle rejected
        assert_eq!(ledger.register(mk("t1", vec!["t3"], false)).unwrap_err(), "task_dependency_cycle");
        assert_eq!(ledger.register(mk("self", vec!["self"], false)).unwrap_err(), "task_dependency_cycle");

        // DAG depths: t1=0, t2=1, t3=2
        let depths = ledger.dag_depths();
        assert_eq!(depths["t1"], 0);
        assert_eq!(depths["t2"], 1);
        assert_eq!(depths["t3"], 2);

        // Completing t1 unblocks t2 into PendingApproval (requires_approval=true)
        let changed = ledger.set_status("t1", AgentTaskStatus::Completed, "info", Some("done"));
        assert_eq!(changed.len(), 2);
        assert_eq!(ledger.get("t2").unwrap().status, AgentTaskStatus::PendingApproval);
        assert_eq!(ledger.get("t3").unwrap().status, AgentTaskStatus::Blocked);

        // Completing t2 unblocks t3 into Running
        ledger.set_status("t2", AgentTaskStatus::Completed, "info", Some("approved & done"));
        assert_eq!(ledger.get("t3").unwrap().status, AgentTaskStatus::Running);
    }

    #[tokio::test]
    async fn failed_dependency_never_starts_children_and_decisions_are_single_use() {
        let ledger = TaskLedger::new();
        let mut root = mk("a", vec![], true);
        root.initial_status = AgentTaskStatus::PendingApproval;
        ledger.register(root).unwrap();
        ledger.register(mk("b", vec!["a"], true)).unwrap();
        ledger.register(mk("c", vec!["b"], false)).unwrap();
        assert!(ledger.decide("b", true).is_empty());
        assert_eq!(ledger.decide("a", true)[0].status, AgentTaskStatus::Running);
        assert!(ledger.decide("a", false).is_empty());
        ledger.bind_job("a", "remote-id");
        assert_eq!(ledger.job_tasks("remote-id"), ["a"]);
        ledger.set_status("a", AgentTaskStatus::Failed, "error", None);
        assert_eq!(ledger.wait_until_ready("c").await, Some(AgentTaskStatus::Cancelled));
        assert!(ledger.set_status("a", AgentTaskStatus::Completed, "info", None).is_empty());
        assert!(ledger.register(mk("d", vec!["missing"], false)).is_err());
    }

    #[test]
    fn attach_checkpoint_and_rollback_transitions_state() {
        let ledger = TaskLedger::new();
        ledger.register(mk("edit-1", vec![], false)).unwrap();
        let with_chk = ledger.attach_checkpoint("edit-1", "chk_123".into(), None).unwrap();
        assert!(with_chk.rollback_available);
        assert_eq!(with_chk.checkpoint_id.as_deref(), Some("chk_123"));

        let rolled = ledger.mark_rolled_back("edit-1", "restored file").unwrap();
        assert_eq!(rolled.status, AgentTaskStatus::RolledBack);
        assert!(!rolled.rollback_available);
    }

    #[test]
    fn clear_all_empties_every_task_regardless_of_status() {
        let ledger = TaskLedger::new();
        ledger.register(mk("running-1", vec![], false)).unwrap();
        let mut pending = mk("pending-1", vec![], true);
        pending.initial_status = AgentTaskStatus::PendingApproval;
        ledger.register(pending).unwrap();
        ledger.register(mk("blocked-1", vec!["running-1"], false)).unwrap();
        ledger.register(mk("done-1", vec![], false)).unwrap();
        ledger.set_status("done-1", AgentTaskStatus::Completed, "info", Some("ok"));

        assert_eq!(ledger.list().len(), 4);
        let remaining = ledger.clear_all();
        assert!(remaining.is_empty());
        assert!(ledger.list().is_empty());
    }
}
