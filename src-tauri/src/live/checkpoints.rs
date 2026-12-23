//! Pre-mutation checkpoints & atomic rollback engine for Live Operator tasks (Epic 2).
//!
//! Captures lightweight state snapshots before mutating filesystem, git,
//! LiveSettings, or SKILL.md operations so the user can inspect and undo
//! agent mutations straight from the Live chat process panel.
//!
//! Contract (File/Git):
//! - Capture before mutation via `capture_file_before` / `capture_git_before`.
//! - Mutate.
//! - Call `CheckpointPayload::seal()` immediately after the successful
//!   mutation, before inserting the checkpoint into the store / ledger.
//!   `seal` records post-state (file existence + SHA-256, or git
//!   HEAD/branch/stash refs). For `Skill`/`LiveConfig` it is a no-op `Ok(())`.
//! - Rollback via `rollback_file_or_git` refuses (no `force` bypass — the
//!   `force` argument is ignored) when the checkpoint is unsealed, the
//!   sealed post-state is missing, the current state no longer matches the
//!   sealed post-state (external modification), a target is a symlink, or a
//!   git checkout rollback would overwrite dirty worktree/index changes.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::types::LiveSettings;

const MAX_CHECKPOINTS: usize = 120;
const MAX_SNAPSHOT_FILE_BYTES: usize = 2 * 1024 * 1024; // 2 MiB cap

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_false(b: &bool) -> bool {
    !*b
}

/// Streaming SHA-256 of a regular, non-symlink file; `None` otherwise.
fn sha256_file(path: &Path) -> Option<String> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let mut f = std::fs::File::open(path).ok()?;
    let mut h = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        match f.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => h.update(&buf[..n]),
            Err(_) => return None,
        }
    }
    Some(format!("{:x}", h.finalize()))
}

/// Atomically replace `target` with `bytes`: write + fsync a temp file in the
/// same directory, then rename over the target (same filesystem). Existing
/// target permissions are carried onto the replacement.
fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "atomic_write_missing_filename".to_string())?;
    let parent: &Path = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    std::fs::create_dir_all(parent).map_err(|e| format!("atomic_write_failed: {e}"))?;
    let tmp = parent.join(format!(
        ".{file_name}.tempo-tmp-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let write_result = (|| -> Result<(), String> {
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| format!("atomic_write_failed: {e}"))?;
        if let Ok(meta) = std::fs::metadata(target) {
            if meta.is_file() {
                let _ = f.set_permissions(meta.permissions());
            }
        }
        f.write_all(bytes)
            .map_err(|e| format!("atomic_write_failed: {e}"))?;
        f.sync_all()
            .map_err(|e| format!("atomic_write_failed: {e}"))?;
        drop(f);
        std::fs::rename(&tmp, target).map_err(|e| format!("atomic_write_failed: {e}"))
    })();
    if write_result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    #[cfg(unix)]
    if write_result.is_ok() {
        if let Ok(dir) = std::fs::File::open(parent) {
            let _ = dir.sync_all();
        }
    }
    write_result
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CheckpointPayload {
    File {
        path: String,
        existed: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        original_content_b64: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        post_sha256: Option<String>,
        /// Sealed post-mutation existence; `None` means never sealed.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        post_existed: Option<bool>,
    },
    Git {
        repo_path: String,
        operation: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        branch_before: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        head_sha_before: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stash_ref_before: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        head_sha_after: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        branch_after: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stash_ref_after: Option<String>,
        #[serde(default, skip_serializing_if = "is_false")]
        sealed: bool,
    },
    LiveConfig {
        settings_before: Box<LiveSettings>,
    },
    Skill {
        skill_id: String,
        file: Box<CheckpointPayload>,
        enabled_before: bool,
    },
}

impl CheckpointPayload {
    /// Records the post-mutation state in place. Call immediately after a
    /// successful mutation, before inserting the checkpoint.
    ///
    /// - `File`: records existence + streaming SHA-256 of the file now at
    ///   `path` (rejects symlinks and non-regular files). If the mutation
    ///   deleted the file, records `post_existed = false`.
    /// - `Git`: records current HEAD SHA, branch (if attached), and
    ///   `refs/stash` SHA. Errors when `repo_path` is not a git repository.
    /// - `Skill` / `LiveConfig`: no-op; their conflict handling lives with
    ///   the caller.
    pub fn seal(&mut self) -> Result<(), String> {
        match self {
            CheckpointPayload::File {
                path,
                post_sha256,
                post_existed,
                ..
            } => {
                let target = Path::new(path);
                match std::fs::symlink_metadata(target) {
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                        *post_existed = Some(false);
                        *post_sha256 = None;
                        Ok(())
                    }
                    Err(e) => Err(format!("checkpoint_stat_failed: {e}")),
                    Ok(meta) if meta.file_type().is_symlink() => {
                        Err("checkpoint_symlink_rejected".into())
                    }
                    Ok(meta) if !meta.is_file() => Err("checkpoint_not_regular_file".into()),
                    Ok(_) => {
                        let hash = sha256_file(target)
                            .ok_or_else(|| "checkpoint_read_failed".to_string())?;
                        *post_existed = Some(true);
                        *post_sha256 = Some(hash);
                        Ok(())
                    }
                }
            }
            CheckpointPayload::Git {
                repo_path,
                head_sha_after,
                branch_after,
                stash_ref_after,
                sealed,
                ..
            } => {
                if !Path::new(repo_path).is_dir() {
                    return Err("repo_dir_not_found".into());
                }
                run_git_sync(repo_path, &["rev-parse", "--git-dir"])
                    .map_err(|_| "not_a_git_repository".to_string())?;
                *branch_after = git_branch(repo_path);
                *head_sha_after = git_head(repo_path);
                *stash_ref_after = git_stash_ref(repo_path);
                *sealed = true;
                Ok(())
            }
            CheckpointPayload::Skill { file, .. } => file.seal(),
            CheckpointPayload::LiveConfig { .. } => Ok(()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRecord {
    pub id: String,
    pub task_id: String,
    pub label: String,
    pub created_at_ms: u64,
    pub rolled_back: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rolled_back_at_ms: Option<u64>,
    pub payload: CheckpointPayload,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RollbackOutcome {
    pub ok: bool,
    pub checkpoint_id: String,
    pub task_id: String,
    pub summary: String,
}

/// Captures the pre-mutation state of a file (up to 2 MiB). Rejects symlinks
/// and non-regular files.
pub fn capture_file_before(path_str: &str) -> Result<CheckpointPayload, String> {
    let trimmed = path_str.trim();
    if trimmed.is_empty() {
        return Err("missing_path".into());
    }
    let path = Path::new(trimmed);
    let meta = match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(CheckpointPayload::File {
                path: trimmed.to_string(),
                existed: false,
                original_content_b64: None,
                post_sha256: None,
                post_existed: None,
            });
        }
        Err(e) => return Err(format!("checkpoint_stat_failed: {e}")),
        Ok(m) => m,
    };
    if meta.file_type().is_symlink() {
        return Err("checkpoint_symlink_rejected".into());
    }
    if !meta.is_file() {
        return Err("checkpoint_not_regular_file".into());
    }
    if meta.len() as usize > MAX_SNAPSHOT_FILE_BYTES {
        return Err("checkpoint_file_too_large".into());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("checkpoint_read_failed: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(CheckpointPayload::File {
        path: trimmed.to_string(),
        existed: true,
        original_content_b64: Some(b64),
        post_sha256: None,
        post_existed: None,
    })
}

/// Computes the hash of a regular, non-symlink file; `None` for missing
/// files, directories, symlinks, or read errors.
pub fn compute_file_hash(path_str: &str) -> Option<String> {
    sha256_file(Path::new(path_str.trim()))
}

fn run_git_sync(repo_path: &str, args: &[&str]) -> Result<String, String> {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("--no-pager")
        .arg("-c")
        .arg("core.fsmonitor=false")
        .args(args)
        .current_dir(repo_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let out = cmd.output().map_err(|e| format!("git_spawn_failed: {e}"))?;
    if out.status.success() {
        // Porcelain status uses a leading space for unstaged changes.
        Ok(String::from_utf8_lossy(&out.stdout).trim_end_matches(['\r', '\n']).to_string())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

fn git_branch(repo_path: &str) -> Option<String> {
    run_git_sync(repo_path, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .ok()
        .filter(|b| !b.is_empty() && b != "HEAD")
}

fn git_head(repo_path: &str) -> Option<String> {
    run_git_sync(repo_path, &["rev-parse", "--verify", "-q", "HEAD^{commit}"])
        .ok()
        .filter(|s| !s.is_empty())
}

fn git_stash_ref(repo_path: &str) -> Option<String> {
    run_git_sync(repo_path, &["rev-parse", "--verify", "-q", "refs/stash^{commit}"])
        .ok()
        .filter(|s| !s.is_empty())
}

fn short_sha(sha: &str) -> &str {
    sha.get(..8).unwrap_or(sha)
}

/// Parses `git status --porcelain=v1 -z` into (dirty paths, has_unmerged).
fn git_dirty_paths(repo_path: &str) -> Result<(HashSet<String>, bool), String> {
    let raw = run_git_sync(
        repo_path,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?;
    let mut fields = raw.split('\0');
    let mut paths = HashSet::new();
    let mut unmerged = false;
    while let Some(entry) = fields.next() {
        if entry.len() < 4 {
            continue;
        }
        let code = &entry[..2];
        if code.contains('U') || code == "AA" || code == "DD" {
            unmerged = true;
        }
        paths.insert(entry[3..].to_string());
        // Renames/copies in -z format emit a second NUL field (old path).
        if code.contains('R') || code.contains('C') {
            if let Some(old) = fields.next() {
                if !old.is_empty() {
                    paths.insert(old.to_string());
                }
            }
        }
    }
    Ok((paths, unmerged))
}

fn git_diff_names(repo_path: &str, from_sha: &str, to_sha: &str) -> Result<HashSet<String>, String> {
    let raw = run_git_sync(repo_path, &["diff", "--name-only", "-z", from_sha, to_sha])?;
    Ok(raw
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect())
}

/// Captures `HEAD` SHA, active branch, and stash ref before a mutating git
/// operation. Missing refs (unborn HEAD, no stash, detached HEAD branch)
/// are recorded as `None`.
pub fn capture_git_before(repo_path: &str, operation: &str) -> Result<CheckpointPayload, String> {
    let trimmed = repo_path.trim();
    if trimmed.is_empty() || !Path::new(trimmed).is_dir() {
        return Err("repo_dir_not_found".into());
    }
    let branch_before = git_branch(trimmed);
    let head_sha_before = git_head(trimmed);
    if operation == "checkout" && head_sha_before.is_none() {
        return Err("no_previous_ref_to_restore".into());
    }
    Ok(CheckpointPayload::Git {
        repo_path: trimmed.to_string(),
        operation: operation.to_string(),
        branch_before,
        head_sha_before,
        stash_ref_before: git_stash_ref(trimmed),
        head_sha_after: None,
        branch_after: None,
        stash_ref_after: None,
        sealed: false,
    })
}

/// Captures a skill file + enabled state before install/toggle/delete.
pub fn capture_skill_before(
    skills_dir: &Path,
    skill_id: &str,
    enabled_before: bool,
    install: bool,
) -> Result<CheckpointPayload, String> {
    let clean = crate::extensions::plugins::sanitize_ident(skill_id).ok_or("invalid_skill_id")?;
    let dir = skills_dir.join(&clean);
    if dir.is_symlink() {
        return Err("checkpoint_symlink_rejected".into());
    }
    let folder = dir.join("SKILL.md");
    let flat = skills_dir.join(format!("{clean}.md"));
    if !install && !flat.is_file() && !folder.is_file() {
        return Err("skill_not_found".into());
    }
    if flat.exists() && (install || folder.exists()) {
        return Err("skill_path_conflict".into());
    }
    let path = if flat.exists() { flat } else { folder };
    let file = capture_file_before(path.to_str().ok_or("invalid_skill_path")?)?;
    Ok(CheckpointPayload::Skill {
        skill_id: clean,
        file: Box::new(file),
        enabled_before,
    })
}

fn rollback_file(payload: &CheckpointPayload) -> Result<String, String> {
    let CheckpointPayload::File {
        path,
        existed,
        original_content_b64,
        post_sha256,
        post_existed,
    } = payload
    else {
        return Err("handled_by_app_rollback".into());
    };
    let target = Path::new(path);

    // Current state (symlink_metadata does not follow links).
    let (current_existed, current_hash) = match std::fs::symlink_metadata(target) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (false, None),
        Err(e) => return Err(format!("checkpoint_stat_failed: {e}")),
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err("checkpoint_symlink_rejected".into());
        }
        Ok(meta) if !meta.is_file() => return Err("checkpoint_not_regular_file".into()),
        Ok(_) => (
            true,
            Some(
                sha256_file(target).ok_or_else(|| "checkpoint_read_failed".to_string())?,
            ),
        ),
    };

    // Sealed post-state is mandatory; there is no bypass.
    let sealed_existed = post_existed.ok_or_else(|| "missing_post_state".to_string())?;
    if sealed_existed {
        let expected = post_sha256
            .as_deref()
            .ok_or_else(|| "missing_post_hash".to_string())?;
        if !current_existed || current_hash.as_deref() != Some(expected) {
            return Err("external_modification_detected".into());
        }
    } else if current_existed {
        return Err("external_modification_detected".into());
    }

    if *existed {
        let b64 = original_content_b64
            .as_deref()
            .ok_or_else(|| "missing_original_content".to_string())?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("checkpoint_decode_failed: {e}"))?;
        if bytes.len() > MAX_SNAPSHOT_FILE_BYTES {
            return Err("checkpoint_file_too_large".into());
        }
        atomic_write_bytes(target, &bytes)
            .map_err(|e| format!("rollback_write_failed: {e}"))?;
        Ok(format!("Восстановлен файл {path}"))
    } else if current_existed {
        std::fs::remove_file(target).map_err(|e| format!("rollback_delete_failed: {e}"))?;
        Ok(format!("Удалён созданный файл {path}"))
    } else {
        Ok(format!("Созданный файл {path} уже отсутствует"))
    }
}

fn rollback_git(payload: &CheckpointPayload) -> Result<String, String> {
    let CheckpointPayload::Git {
        repo_path,
        operation,
        branch_before,
        head_sha_before,
        head_sha_after,
        branch_after,
        stash_ref_after,
        sealed,
        ..
    } = payload
    else {
        return Err("handled_by_app_rollback".into());
    };
    if !Path::new(repo_path).is_dir() {
        return Err("repo_dir_not_found".into());
    }
    if !*sealed {
        return Err("missing_post_state".into());
    }
    // Any external movement of HEAD/branch/stash since sealing is a conflict.
    if git_stash_ref(repo_path) != *stash_ref_after
        || git_head(repo_path) != *head_sha_after
        || git_branch(repo_path) != *branch_after
    {
        return Err("git_external_modification_detected".into());
    }

    match operation.as_str() {
        "commit" => {
            let Some(target_sha) = head_sha_before.as_deref() else {
                // Initial commit: return only this still-unmoved branch to its
                // unborn state, keeping both the index and working tree.
                let branch = branch_before.as_deref().ok_or("no_previous_commit_to_restore")?;
                let head = head_sha_after.as_deref().ok_or("missing_post_state")?;
                if branch_before != branch_after ||
                    run_git_sync(repo_path, &["rev-list", "--parents", "-1", head])? != head {
                    return Err("git_external_modification_detected".into());
                }
                run_git_sync(repo_path, &["update-ref", "-d", &format!("refs/heads/{branch}"), head])?;
                return Ok("Первый коммит отменён, файлы сохранены в индексе".into());
            };
            if head_sha_after.as_deref() == Some(target_sha) {
                return Ok(format!("HEAD уже находится на {}", short_sha(target_sha)));
            }
            if run_git_sync(repo_path, &["rev-parse", "--verify", "-q", &format!("{target_sha}^{{commit}}")]).is_err() {
                return Err("git_target_ref_missing".into());
            }
            // `reset --soft` moves only HEAD: the index (staged changes from
            // the undone commit) and the working tree are left untouched.
            run_git_sync(repo_path, &["reset", "--soft", target_sha])
                .map_err(|e| format!("git_rollback_failed: {e}"))?;
            if git_head(repo_path).as_deref() != Some(target_sha) {
                return Err("git_rollback_failed: HEAD verification failed".into());
            }
            Ok(format!(
                "Откачен коммит (soft reset на {})",
                short_sha(target_sha)
            ))
        }
        "checkout" => {
            let target_ref = branch_before
                .as_deref()
                .or(head_sha_before.as_deref())
                .ok_or_else(|| "no_previous_ref_to_restore".to_string())?;
            let target_sha = run_git_sync(
                repo_path,
                &["rev-parse", "--verify", "-q", &format!("{target_ref}^{{commit}}")],
            )
            .ok()
            .filter(|s| !s.is_empty());

            if target_sha != *head_sha_before || target_sha.is_none() {
                return Err("git_external_modification_detected".into());
            }
            if branch_before.is_some() {
                if git_branch(repo_path).as_deref() == branch_before.as_deref()
                    && (target_sha.is_none() || git_head(repo_path) == target_sha)
                {
                    return Ok(format!("Уже на ветке {target_ref}"));
                }
            } else if branch_after.is_none() && git_head(repo_path).as_deref() == Some(target_ref) {
                return Ok(format!("HEAD уже находится на {}", short_sha(target_ref)));
            }

            let (dirty_paths, unmerged) = git_dirty_paths(repo_path)?;
            if unmerged {
                return Err("git_rollback_conflicts_unmerged_index".into());
            }
            // Refuse when a dirty path differs between HEAD and the target:
            // `git checkout` would have to overwrite it. Non-overlapping
            // dirty changes are carried across by git checkout untouched.
            if let (Some(current_sha), Some(target_sha)) = (&head_sha_after, &target_sha) {
                let differing = git_diff_names(repo_path, current_sha, target_sha)?;
                if !dirty_paths.is_disjoint(&differing) {
                    return Err("git_rollback_conflicts_dirty_worktree".into());
                }
            } else if target_sha.is_none() && !(branch_before.is_some() && head_sha_after.is_none()) {
                // Target ref cannot be resolved to a commit (deleted) and this
                // is not the unborn-branch switch case handled below.
                return Err("git_target_ref_missing".into());
            }
            // Plain checkout: git itself still refuses any overwrite it can
            // detect (untracked files, conflicts) without moving HEAD.
            run_git_sync(repo_path, &["checkout", "--no-overwrite-ignore", target_ref, "--"])
                .map_err(|e| format!("git_checkout_rollback_failed: {e}"))?;
            if let Some(expected) = &target_sha {
                if git_head(repo_path).as_ref() != Some(expected) {
                    return Err("git_checkout_rollback_failed: HEAD verification failed".into());
                }
            }
            if branch_before.is_some() && git_branch(repo_path).as_deref() != branch_before.as_deref() {
                return Err("git_checkout_rollback_failed: branch verification failed".into());
            }
            Ok(format!("Возвращена ветка {target_ref}"))
        }
        _ => Err(format!("unsupported_git_rollback_operation: {operation}")),
    }
}

/// Executes a pure filesystem/git rollback for File and Git checkpoints.
///
/// `force` is accepted for API compatibility but deliberately ignored:
/// production rollback never bypasses missing post-state, external
/// modifications, symlinks, or dirty-worktree conflicts.
pub fn rollback_file_or_git(payload: &CheckpointPayload, force: bool) -> Result<String, String> {
    let _ = force; // ponytail: no force bypass; seal-time post-state is authoritative
    match payload {
        CheckpointPayload::File { .. } => rollback_file(payload),
        CheckpointPayload::Git { .. } => rollback_git(payload),
        _ => Err("handled_by_app_rollback".into()),
    }
}

#[derive(Debug, Default)]
struct CheckpointStoreInner {
    records: HashMap<String, CheckpointRecord>,
    order: Vec<String>,
}

/// Thread-safe, bounded checkpoint store with optional disk persistence.
pub struct CheckpointStore {
    inner: Mutex<CheckpointStoreInner>,
    persist_path: Option<PathBuf>,
}

impl CheckpointStore {
    pub fn new(persist_path: Option<PathBuf>) -> Self {
        let mut inner = CheckpointStoreInner::default();
        if let Some(p) = &persist_path {
            if let Ok(raw) = std::fs::read_to_string(p) {
                if let Ok(list) = serde_json::from_str::<Vec<CheckpointRecord>>(&raw) {
                    for rec in list {
                        inner.order.push(rec.id.clone());
                        inner.records.insert(rec.id.clone(), rec);
                    }
                }
            }
        }
        Self {
            inner: Mutex::new(inner),
            persist_path,
        }
    }

    fn save_locked(&self, inner: &CheckpointStoreInner) {
        let Some(path) = &self.persist_path else {
            return;
        };
        let ordered: Vec<&CheckpointRecord> = inner
            .order
            .iter()
            .filter_map(|id| inner.records.get(id))
            .collect();
        if let Ok(json) = serde_json::to_string(&ordered) {
            let _ = atomic_write_bytes(path, json.as_bytes());
        }
    }

    pub fn insert(&self, task_id: &str, label: &str, payload: CheckpointPayload) -> CheckpointRecord {
        let ts = now_ms();
        let short = uuid::Uuid::new_v4().simple().to_string();
        let id = format!("chk_{ts}_{}", &short[..8]);
        let rec = CheckpointRecord {
            id: id.clone(),
            task_id: task_id.to_string(),
            label: label.to_string(),
            created_at_ms: ts,
            rolled_back: false,
            rolled_back_at_ms: None,
            payload,
        };
        let mut guard = self.inner.lock().unwrap();
        guard.records.insert(id.clone(), rec.clone());
        guard.order.push(id);
        while guard.order.len() > MAX_CHECKPOINTS {
            let oldest = guard.order.remove(0);
            guard.records.remove(&oldest);
        }
        self.save_locked(&guard);
        rec
    }

    pub fn get(&self, checkpoint_id: &str) -> Option<CheckpointRecord> {
        self.inner.lock().unwrap().records.get(checkpoint_id).cloned()
    }

    pub fn mark_rolled_back(&self, checkpoint_id: &str) {
        let mut guard = self.inner.lock().unwrap();
        if let Some(rec) = guard.records.get_mut(checkpoint_id) {
            rec.rolled_back = true;
            rec.rolled_back_at_ms = Some(now_ms());
            self.save_locked(&guard);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn git(repo: &Path, args: &[&str]) -> String {
        run_git_sync(&repo.to_string_lossy(), args).unwrap()
    }

    fn init_repo(dir: &Path) -> PathBuf {
        let repo = dir.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["init", "-b", "main"]);
        git(&repo, &["config", "user.email", "t@test.local"]);
        git(&repo, &["config", "user.name", "Tester"]);
        git(&repo, &["config", "core.autocrlf", "false"]);
        repo
    }

    fn commit_all(repo: &Path, msg: &str) {
        git(repo, &["add", "-A"]);
        git(repo, &["commit", "-m", msg]);
    }

    #[test]
    fn skill_rollback_preserves_flat_path_and_adjacent_assets() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("notes.md");
        std::fs::write(&path, "original").unwrap();
        assert!(capture_skill_before(dir.path(), "../notes", true, false).is_err());
        let mut cp = capture_skill_before(dir.path(), "notes", true, false).unwrap();
        std::fs::remove_file(&path).unwrap();
        cp.seal().unwrap();
        let CheckpointPayload::Skill { file, .. } = cp else { panic!() };
        rollback_file_or_git(&file, false).unwrap();
        assert_eq!(std::fs::read_to_string(path).unwrap(), "original");
        let mut cp = capture_skill_before(dir.path(), "new", false, true).unwrap();
        let folder = dir.path().join("new");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("SKILL.md"), "installed").unwrap();
        cp.seal().unwrap();
        std::fs::write(folder.join("user.txt"), "mine").unwrap();
        let CheckpointPayload::Skill { file, .. } = cp else { panic!() };
        rollback_file_or_git(&file, false).unwrap();
        assert_eq!(std::fs::read_to_string(folder.join("user.txt")).unwrap(), "mine");
        assert!(!folder.join("SKILL.md").exists());
    }

    #[test]
    fn file_checkpoint_restores_modified_and_deletes_created_with_conflict_detection() {
        let dir = tempdir().unwrap();
        let existing = dir.path().join("notes.txt");
        let created = dir.path().join("fresh.txt");
        std::fs::write(&existing, "original content").unwrap();

        // 1. Modify existing file, seal, external edit must refuse (even forced).
        let store = CheckpointStore::new(None);
        let mut payload = capture_file_before(&existing.to_string_lossy()).unwrap();
        std::fs::write(&existing, "agent edited content").unwrap();
        payload.seal().unwrap();
        let rec = store.insert("t1", "edit notes.txt", payload);

        std::fs::write(&existing, "manual user edit").unwrap();
        let loaded = store.get(&rec.id).unwrap();
        assert_eq!(
            rollback_file_or_git(&loaded.payload, false).unwrap_err(),
            "external_modification_detected"
        );
        assert_eq!(
            rollback_file_or_git(&loaded.payload, true).unwrap_err(),
            "external_modification_detected",
            "force must never bypass a conflict"
        );
        assert_eq!(std::fs::read_to_string(&existing).unwrap(), "manual user edit");

        // Back at the sealed content, rollback restores the original bytes.
        std::fs::write(&existing, "agent edited content").unwrap();
        rollback_file_or_git(&loaded.payload, false).unwrap();
        assert_eq!(std::fs::read_to_string(&existing).unwrap(), "original content");
        // Atomic replacement leaves no temp files behind.
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);

        // 2. Newly created file gets deleted on rollback.
        let mut payload2 = capture_file_before(&created.to_string_lossy()).unwrap();
        std::fs::write(&created, "brand new").unwrap();
        payload2.seal().unwrap();
        rollback_file_or_git(&payload2, false).unwrap();
        assert!(!created.exists());
    }

    #[test]
    fn file_rollback_rejects_unsealed_and_missing_post_hash() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "v1").unwrap();

        // Mutated but never sealed: refuse, with or without force.
        let mut payload = capture_file_before(&file.to_string_lossy()).unwrap();
        std::fs::write(&file, "v2").unwrap();
        assert_eq!(
            rollback_file_or_git(&payload, false).unwrap_err(),
            "missing_post_state"
        );
        assert_eq!(
            rollback_file_or_git(&payload, true).unwrap_err(),
            "missing_post_state"
        );
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "v2");

        // Sealed existence without a hash is also refused.
        payload.seal().unwrap();
        if let CheckpointPayload::File { post_sha256, .. } = &mut payload {
            *post_sha256 = None;
        }
        assert_eq!(
            rollback_file_or_git(&payload, false).unwrap_err(),
            "missing_post_hash"
        );
    }

    #[test]
    fn file_rollback_created_file_external_edit_and_deleted_restore() {
        let dir = tempdir().unwrap();

        // Created file edited externally after sealing: refuse, file stays.
        let created = dir.path().join("new.txt");
        let mut payload = capture_file_before(&created.to_string_lossy()).unwrap();
        std::fs::write(&created, "agent").unwrap();
        payload.seal().unwrap();
        std::fs::write(&created, "user").unwrap();
        assert_eq!(
            rollback_file_or_git(&payload, true).unwrap_err(),
            "external_modification_detected"
        );
        assert_eq!(std::fs::read_to_string(&created).unwrap(), "user");

        // Mutation deleted the file (and its parent dir); rollback recreates both.
        let nested = dir.path().join("sub").join("gone.txt");
        std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
        std::fs::write(&nested, "precious").unwrap();
        let mut payload = capture_file_before(&nested.to_string_lossy()).unwrap();
        std::fs::remove_file(&nested).unwrap();
        std::fs::remove_dir(nested.parent().unwrap()).unwrap();
        payload.seal().unwrap();
        rollback_file_or_git(&payload, false).unwrap();
        assert_eq!(std::fs::read_to_string(&nested).unwrap(), "precious");
    }

    #[test]
    fn file_rollback_is_byte_exact_for_binary_content() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("bin.dat");
        let original: Vec<u8> = (0u8..=255).collect();
        std::fs::write(&file, &original).unwrap();
        let mut payload = capture_file_before(&file.to_string_lossy()).unwrap();
        std::fs::write(&file, b"tampered-by-agent").unwrap();
        payload.seal().unwrap();
        rollback_file_or_git(&payload, false).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), original);
    }

    #[cfg(unix)]
    #[test]
    fn file_checkpoint_rejects_symlinks_everywhere() {
        let dir = tempdir().unwrap();
        let real = dir.path().join("real.txt");
        std::fs::write(&real, "real").unwrap();
        let link = dir.path().join("link.txt");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        assert_eq!(
            capture_file_before(&link.to_string_lossy()).unwrap_err(),
            "checkpoint_symlink_rejected"
        );
        assert_eq!(compute_file_hash(&link.to_string_lossy()), None);

        // Replacing the target with a symlink after sealing: refuse.
        let mut payload = capture_file_before(&real.to_string_lossy()).unwrap();
        std::fs::write(&real, "agent").unwrap();
        payload.seal().unwrap();
        std::fs::remove_file(&real).unwrap();
        std::os::unix::fs::symlink(dir.path().join("other.txt"), &real).unwrap();
        assert_eq!(
            rollback_file_or_git(&payload, true).unwrap_err(),
            "checkpoint_symlink_rejected"
        );

        // Seal itself refuses a symlinked post-state.
        let mut payload = capture_file_before(&dir.path().join("fresh.txt").to_string_lossy()).unwrap();
        let fresh_link_target = dir.path().join("fresh_target.txt");
        std::os::unix::fs::symlink(&fresh_link_target, dir.path().join("fresh.txt")).unwrap();
        assert_eq!(payload.seal().unwrap_err(), "checkpoint_symlink_rejected");
    }

    #[test]
    fn rollback_initial_commit_keeps_staged_files() {
        let dir = tempdir().unwrap();
        let repo = init_repo(dir.path());
        let path = repo.to_str().unwrap();
        let mut cp = capture_git_before(path, "commit").unwrap();
        std::fs::write(repo.join("a.txt"), "initial").unwrap();
        commit_all(&repo, "first");
        cp.seal().unwrap();
        rollback_file_or_git(&cp, false).unwrap();
        assert_eq!(git_head(path), None);
        assert_eq!(git_branch(path).as_deref(), Some("main"));
        assert_eq!(git(&repo, &["show", ":a.txt"]), "initial");
    }

    #[test]
    fn git_checkpoint_soft_resets_commit_and_restores_branch() {
        let dir = tempdir().unwrap();
        let repo = init_repo(dir.path());
        let r = repo.to_string_lossy().to_string();
        std::fs::write(repo.join("a.txt"), "v1\n").unwrap();
        commit_all(&repo, "init");
        let initial_sha = git(&repo, &["rev-parse", "HEAD"]);

        // Capture before second commit, seal after it, then soft-reset rollback.
        let mut chk = capture_git_before(&r, "commit").unwrap();
        std::fs::write(repo.join("a.txt"), "v2\n").unwrap();
        commit_all(&repo, "second");
        chk.seal().unwrap();
        assert_ne!(git(&repo, &["rev-parse", "HEAD"]), initial_sha);

        // Post-seal work that must survive the rollback: a staged new file
        // and an unstaged edit (soft reset touches neither index nor tree).
        std::fs::write(repo.join("staged.txt"), "staged\n").unwrap();
        git(&repo, &["add", "staged.txt"]);
        std::fs::write(repo.join("a.txt"), "v3-unstaged\n").unwrap();

        rollback_file_or_git(&chk, false).unwrap();
        assert_eq!(git(&repo, &["rev-parse", "HEAD"]), initial_sha);
        assert_eq!(std::fs::read_to_string(repo.join("a.txt")).unwrap(), "v3-unstaged\n");
        let staged = git(&repo, &["diff", "--cached", "--name-only"]);
        assert!(staged.lines().any(|l| l == "a.txt"), "commit content staged again: {staged}");
        assert!(staged.lines().any(|l| l == "staged.txt"), "post-seal staged file kept: {staged}");
    }

    #[test]
    fn git_rollback_rejects_unsealed_external_head_and_stash_changes() {
        let dir = tempdir().unwrap();
        let repo = init_repo(dir.path());
        let r = repo.to_string_lossy().to_string();
        std::fs::write(repo.join("a.txt"), "v1\n").unwrap();
        commit_all(&repo, "init");

        // Unsealed: refuse even though refs could be guessed.
        let mut chk = capture_git_before(&r, "commit").unwrap();
        std::fs::write(repo.join("a.txt"), "v2\n").unwrap();
        commit_all(&repo, "agent commit");
        assert_eq!(
            rollback_file_or_git(&chk, true).unwrap_err(),
            "missing_post_state"
        );

        // Sealed, then an external commit moves HEAD: refuse, HEAD stays.
        chk.seal().unwrap();
        std::fs::write(repo.join("a.txt"), "v3\n").unwrap();
        commit_all(&repo, "external commit");
        let external_head = git(&repo, &["rev-parse", "HEAD"]);
        assert_eq!(
            rollback_file_or_git(&chk, true).unwrap_err(),
            "git_external_modification_detected"
        );
        assert_eq!(git(&repo, &["rev-parse", "HEAD"]), external_head);

        // Sealed, then stash ref moves: refuse.
        let dir2 = tempdir().unwrap();
        let repo2 = init_repo(dir2.path());
        let r2 = repo2.to_string_lossy().to_string();
        std::fs::write(repo2.join("a.txt"), "v1\n").unwrap();
        commit_all(&repo2, "init");
        let mut chk2 = capture_git_before(&r2, "commit").unwrap();
        std::fs::write(repo2.join("a.txt"), "v2\n").unwrap();
        commit_all(&repo2, "agent commit");
        chk2.seal().unwrap();
        std::fs::write(repo2.join("a.txt"), "dirty\n").unwrap();
        git(&repo2, &["stash", "push", "-m", "external"]);
        assert_eq!(
            rollback_file_or_git(&chk2, false).unwrap_err(),
            "git_external_modification_detected"
        );
    }

    #[test]
    fn git_checkout_rollback_preserves_nonoverlapping_dirty_and_refuses_overlap() {
        let dir = tempdir().unwrap();
        let repo = init_repo(dir.path());
        let r = repo.to_string_lossy().to_string();
        // a.txt differs across branches; shared.txt is identical on both.
        std::fs::write(repo.join("a.txt"), "main\n").unwrap();
        std::fs::write(repo.join("shared.txt"), "shared\n").unwrap();
        commit_all(&repo, "main init");
        git(&repo, &["checkout", "-b", "feature"]);
        std::fs::write(repo.join("a.txt"), "feature\n").unwrap();
        commit_all(&repo, "feature change");
        git(&repo, &["checkout", "main"]);

        // Agent switches main -> feature; seal; dirty shared.txt edit must
        // survive the rollback checkout back to main.
        let mut chk = capture_git_before(&r, "checkout").unwrap();
        git(&repo, &["checkout", "feature"]);
        chk.seal().unwrap();
        std::fs::write(repo.join("shared.txt"), "shared+dirty\n").unwrap();
        std::fs::write(repo.join("untracked.txt"), "keep me\n").unwrap();
        rollback_file_or_git(&chk, false).unwrap();
        assert_eq!(git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]), "main");
        assert_eq!(std::fs::read_to_string(repo.join("a.txt")).unwrap(), "main\n");
        assert_eq!(
            std::fs::read_to_string(repo.join("shared.txt")).unwrap(),
            "shared+dirty\n",
            "non-overlapping dirty change preserved"
        );
        assert_eq!(std::fs::read_to_string(repo.join("untracked.txt")).unwrap(), "keep me\n");

        // Same rollback, but now the dirty file differs between branches:
        // refuse and stay on feature with the edit intact.
        let mut chk = capture_git_before(&r, "checkout").unwrap();
        git(&repo, &["checkout", "feature"]);
        chk.seal().unwrap();
        std::fs::write(repo.join("a.txt"), "feature+dirty\n").unwrap();
        assert_eq!(
            rollback_file_or_git(&chk, true).unwrap_err(),
            "git_rollback_conflicts_dirty_worktree"
        );
        assert_eq!(git(&repo, &["rev-parse", "--abbrev-ref", "HEAD"]), "feature");
        assert_eq!(
            std::fs::read_to_string(repo.join("a.txt")).unwrap(),
            "feature+dirty\n"
        );
    }

    #[test]
    fn git_seal_rejects_non_repository() {
        let dir = tempdir().unwrap();
        let mut chk = capture_git_before(&dir.path().to_string_lossy(), "commit").unwrap();
        assert_eq!(chk.seal().unwrap_err(), "not_a_git_repository");
    }
}
