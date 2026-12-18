//! Direct Git integration for the autonomous Live dev operator (Hermes/Harness parity).
//!
//! Runs `git` directly via `Command` with `CREATE_NO_WINDOW` (no shell
//! interpolation), bounded timeouts, and bounded output.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Value};

use super::types::bound_text;

const DEFAULT_GIT_TIMEOUT: Duration = Duration::from_secs(30);
const CLONE_GIT_TIMEOUT: Duration = Duration::from_secs(120);

async fn run_git(
    args: Vec<String>,
    cwd: Option<String>,
    timeout: Duration,
) -> Result<(bool, i32, String, String), String> {
    let blocked = tokio::task::spawn_blocking(move || {
        let mut cmd = std::process::Command::new("git");
        cmd.arg("--no-pager")
            .arg("-c")
            .arg("core.fsmonitor=false")
            .args(&args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        if let Some(dir) = cwd.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
            cmd.current_dir(dir);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd.output().map_err(|e| format!("git_spawn_failed: {e}"))
    });

    let output = match tokio::time::timeout(timeout, blocked).await {
        Err(_) => return Err("git_timeout".into()),
        Ok(Err(_)) => return Err("git_task_panicked".into()),
        Ok(Ok(Err(e))) => return Err(e),
        Ok(Ok(Ok(o))) => o,
    };

    let stdout = bound_text(&String::from_utf8_lossy(&output.stdout), 10_000);
    let stderr = bound_text(&String::from_utf8_lossy(&output.stderr), 4_000);
    Ok((
        output.status.success(),
        output.status.code().unwrap_or(-1),
        stdout,
        stderr,
    ))
}

fn ensure_repo_dir(repo_path: &str) -> Result<String, String> {
    let trimmed = repo_path.trim();
    if trimmed.is_empty() || !Path::new(trimmed).is_dir() {
        return Err(format!("repo_dir_not_found: {trimmed}"));
    }
    Ok(trimmed.to_string())
}

pub async fn status(repo_path: &str) -> Result<Value, String> {
    let dir = ensure_repo_dir(repo_path)?;
    let (ok, code, stdout, stderr) = run_git(
        vec!["status".into(), "--porcelain=v1".into(), "-b".into()],
        Some(dir.clone()),
        DEFAULT_GIT_TIMEOUT,
    )
    .await?;
    Ok(json!({ "ok": ok, "repo": dir, "exitCode": code, "output": stdout, "stderr": stderr }))
}

pub async fn diff(
    repo_path: &str,
    staged: bool,
    path: Option<&str>,
    stat_only: bool,
) -> Result<Value, String> {
    let dir = ensure_repo_dir(repo_path)?;
    let mut args = vec!["diff".into(), "--no-color".into()];
    if staged {
        args.push("--cached".into());
    }
    if stat_only {
        args.push("--stat".into());
    }
    if let Some(p) = path.map(str::trim).filter(|p| !p.is_empty()) {
        args.push("--".into());
        args.push(p.to_string());
    }
    let (ok, code, stdout, stderr) = run_git(args, Some(dir.clone()), DEFAULT_GIT_TIMEOUT).await?;
    Ok(json!({
        "ok": ok,
        "repo": dir,
        "exitCode": code,
        "statOnly": stat_only,
        "diff": stdout,
        "stderr": stderr,
    }))
}

pub async fn show(repo_path: &str, rev: &str, path: Option<&str>) -> Result<Value, String> {
    let dir = ensure_repo_dir(repo_path)?;
    let rev_t = rev.trim();
    if rev_t.is_empty() || rev_t.starts_with('-') {
        return Err("invalid_rev".into());
    }
    let mut args = vec!["show".into(), "--no-color".into(), rev_t.to_string()];
    if let Some(p) = path.map(str::trim).filter(|p| !p.is_empty()) {
        args.push("--".into());
        args.push(p.to_string());
    }
    let (ok, code, stdout, stderr) = run_git(args, Some(dir.clone()), DEFAULT_GIT_TIMEOUT).await?;
    Ok(json!({
        "ok": ok,
        "repo": dir,
        "rev": rev_t,
        "exitCode": code,
        "output": stdout,
        "stderr": stderr,
    }))
}

pub async fn log(repo_path: &str, limit: Option<usize>) -> Result<Value, String> {
    let dir = ensure_repo_dir(repo_path)?;
    let n = limit.unwrap_or(15).clamp(1, 50);
    let (ok, code, stdout, stderr) = run_git(
        vec![
            "log".into(),
            "--oneline".into(),
            "--decorate".into(),
            "-n".into(),
            n.to_string(),
        ],
        Some(dir.clone()),
        DEFAULT_GIT_TIMEOUT,
    )
    .await?;
    Ok(json!({ "ok": ok, "repo": dir, "exitCode": code, "log": stdout, "stderr": stderr }))
}

pub async fn branches(repo_path: &str) -> Result<Value, String> {
    let dir = ensure_repo_dir(repo_path)?;
    let (ok, code, stdout, stderr) = run_git(
        vec!["branch".into(), "-a".into(), "--no-color".into()],
        Some(dir.clone()),
        DEFAULT_GIT_TIMEOUT,
    )
    .await?;
    Ok(json!({ "ok": ok, "repo": dir, "exitCode": code, "branches": stdout, "stderr": stderr }))
}

pub async fn clone_repo(url: &str, dest_path: &str, depth: Option<u32>) -> Result<Value, String> {
    let url_t = url.trim();
    let dest_t = dest_path.trim();
    if url_t.is_empty() || dest_t.is_empty() {
        return Err("missing_url_or_dest".into());
    }
    if let Some(parent) = Path::new(dest_t).parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| format!("mkdir_failed: {e}"))?;
        }
    }
    let mut args = vec!["clone".into()];
    if let Some(d) = depth.filter(|&d| d > 0) {
        args.push("--depth".into());
        args.push(d.to_string());
    }
    args.push(url_t.to_string());
    args.push(dest_t.to_string());

    let (ok, code, stdout, stderr) = run_git(args, None, CLONE_GIT_TIMEOUT).await?;
    if !ok {
        return Ok(json!({
            "ok": false,
            "verified": false,
            "error": format!("git_exit_{code}"),
            "url": url_t,
            "dest": dest_t,
            "exitCode": code,
            "stdout": stdout,
            "stderr": stderr,
        }));
    }
    let git_dir_exists = Path::new(dest_t).join(".git").exists();
    if !git_dir_exists {
        return Ok(json!({
            "ok": false,
            "verified": false,
            "error": "clone_verification_failed",
            "url": url_t,
            "dest": dest_t,
            "exitCode": code,
            "stdout": stdout,
            "stderr": stderr,
        }));
    }
    let resolved_dest = std::fs::canonicalize(dest_t)
        .map(|p| {
            let s = p.to_string_lossy().to_string();
            s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
        })
        .unwrap_or_else(|_| dest_t.to_string());
    Ok(json!({
        "ok": true,
        "verified": true,
        "url": url_t,
        "dest": dest_t,
        "resolvedDest": resolved_dest,
        "exitCode": code,
        "stdout": stdout,
        "stderr": stderr,
    }))
}

pub async fn checkout(repo_path: &str, branch: &str, create: bool) -> Result<Value, String> {
    let dir = ensure_repo_dir(repo_path)?;
    let br = branch.trim();
    if br.is_empty() || br.starts_with('-') {
        return Err("invalid_branch".into());
    }
    let mut args = vec!["checkout".into()];
    if create {
        args.push("-b".into());
    }
    args.push(br.to_string());
    // A missing branch must not fall through to restoring a same-named file.
    args.push("--".into());
    let (ok, code, stdout, stderr) = run_git(args, Some(dir.clone()), DEFAULT_GIT_TIMEOUT).await?;
    if !ok {
        return Ok(json!({
            "ok": false,
            "verified": false,
            "error": format!("git_exit_{code}"),
            "repo": dir,
            "branch": br,
            "exitCode": code,
            "stdout": stdout,
            "stderr": stderr,
        }));
    }
    let verified_branch = run_git(
        vec!["rev-parse".into(), "--abbrev-ref".into(), "HEAD".into()],
        Some(dir.clone()),
        DEFAULT_GIT_TIMEOUT,
    )
    .await
    .ok()
    .filter(|(vok, _, _, _)| *vok)
    .map(|(_, _, out, _)| out.trim().to_string())
    .unwrap_or_default();
    let verified = !verified_branch.is_empty() && (verified_branch == br || verified_branch == "HEAD");
    Ok(json!({
        "ok": true,
        "verified": verified,
        "verifiedBranch": verified_branch,
        "repo": dir,
        "branch": br,
        "exitCode": code,
        "stdout": stdout,
        "stderr": stderr,
    }))
}

pub async fn commit(
    repo_path: &str,
    message: &str,
    paths: Option<Vec<String>>,
) -> Result<Value, String> {
    let dir = ensure_repo_dir(repo_path)?;
    let msg = message.trim();
    if msg.is_empty() {
        return Err("missing_commit_message".into());
    }
    let mut add_args = vec!["add".into()];
    match paths.filter(|p| !p.is_empty()) {
        Some(list) => {
            add_args.push("--".into());
            add_args.extend(list);
        }
        None => add_args.push("-A".into()),
    }
    let (add_ok, add_code, _, add_err) =
        run_git(add_args, Some(dir.clone()), DEFAULT_GIT_TIMEOUT).await?;
    if !add_ok {
        return Ok(json!({
            "ok": false,
            "verified": false,
            "error": format!("git_add_exit_{add_code}"),
            "stage": "add",
            "exitCode": add_code,
            "stderr": add_err,
        }));
    }
    let (ok, code, stdout, stderr) = run_git(
        vec!["commit".into(), "-m".into(), msg.to_string()],
        Some(dir.clone()),
        DEFAULT_GIT_TIMEOUT,
    )
    .await?;
    if !ok {
        return Ok(json!({
            "ok": false,
            "verified": false,
            "error": format!("git_commit_exit_{code}"),
            "repo": dir,
            "exitCode": code,
            "stdout": stdout,
            "stderr": stderr,
        }));
    }
    let commit_hash = run_git(
        vec!["rev-parse".into(), "--short".into(), "HEAD".into()],
        Some(dir.clone()),
        DEFAULT_GIT_TIMEOUT,
    )
    .await
    .ok()
    .filter(|(vok, _, _, _)| *vok)
    .map(|(_, _, out, _)| out.trim().to_string())
    .unwrap_or_default();
    Ok(json!({
        "ok": true,
        "verified": !commit_hash.is_empty(),
        "commitHash": commit_hash,
        "repo": dir,
        "exitCode": code,
        "stdout": stdout,
        "stderr": stderr,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[tokio::test]
    async fn full_git_lifecycle_init_commit_diff_branch_and_clone() {
        let dir = tempdir().unwrap();
        let repo = dir.path().join("origin-repo");
        std::fs::create_dir_all(&repo).unwrap();
        let repo_str = repo.to_string_lossy().to_string();

        // Init & configure local identity so commit works in any CI environment
        let (ok, _, _, err) = run_git(vec!["init".into()], Some(repo_str.clone()), DEFAULT_GIT_TIMEOUT)
            .await
            .unwrap();
        assert!(ok, "git init failed: {err}");
        let _ = run_git(
            vec!["config".into(), "user.email".into(), "tempo@test.local".into()],
            Some(repo_str.clone()),
            DEFAULT_GIT_TIMEOUT,
        )
        .await
        .unwrap();
        let _ = run_git(
            vec!["config".into(), "user.name".into(), "Tempo Test".into()],
            Some(repo_str.clone()),
            DEFAULT_GIT_TIMEOUT,
        )
        .await
        .unwrap();

        std::fs::write(repo.join("README.md"), "# Tempo Test\n").unwrap();

        let st = status(&repo_str).await.unwrap();
        assert_eq!(st["ok"], true);
        assert!(st["output"].as_str().unwrap().contains("README.md"));

        let cm = commit(&repo_str, "feat: initial commit", None).await.unwrap();
        assert_eq!(cm["ok"], true);
        assert_eq!(cm["verified"], true);
        assert!(cm["commitHash"].as_str().is_some_and(|h| !h.is_empty()));

        let lg = log(&repo_str, Some(5)).await.unwrap();
        assert_eq!(lg["ok"], true);
        assert!(lg["log"].as_str().unwrap().contains("initial commit"));

        // Checkout new branch and verify diff
        let co = checkout(&repo_str, "feat/test-branch", true).await.unwrap();
        assert_eq!(co["ok"], true);
        assert_eq!(co["verified"], true);
        assert_eq!(co["verifiedBranch"], "feat/test-branch");

        let br = branches(&repo_str).await.unwrap();
        assert!(br["branches"].as_str().unwrap().contains("feat/test-branch"));

        std::fs::write(repo.join("README.md"), "# Tempo Test Updated\n").unwrap();
        let df = diff(&repo_str, false, Some("README.md"), false).await.unwrap();
        assert_eq!(df["ok"], true);
        assert!(df["diff"].as_str().unwrap().contains("Tempo Test Updated"));

        let df_stat = diff(&repo_str, false, None, true).await.unwrap();
        assert_eq!(df_stat["ok"], true);
        assert_eq!(df_stat["statOnly"], true);
        assert!(df_stat["diff"].as_str().unwrap().contains("README.md"));

        let shown = show(&repo_str, "HEAD", Some("README.md")).await.unwrap();
        assert_eq!(shown["ok"], true);
        assert!(shown["output"].as_str().unwrap().contains("initial commit"));
        assert_eq!(show(&repo_str, "--exec=evil", None).await.unwrap_err(), "invalid_rev");
        assert_eq!(checkout(&repo_str, "--orphan", false).await.unwrap_err(), "invalid_branch");

        // Clone local repo into sibling directory
        let clone_dest = dir.path().join("cloned-repo");
        let cl = clone_repo(&repo_str, &clone_dest.to_string_lossy(), Some(1))
            .await
            .unwrap();
        assert_eq!(cl["ok"], true);
        assert_eq!(cl["verified"], true);
        assert!(clone_dest.join("README.md").is_file());
    }
}
