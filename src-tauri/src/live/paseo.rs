//! Direct Paseo CLI bridge for Live dev tasks (Track B R01/R05).
//!
//! On Windows the bundled `Paseo.exe` is executed directly as Node
//! (`ELECTRON_RUN_AS_NODE=1`) with `CREATE_NO_WINDOW` — never through
//! `cmd.exe`, so multi-line prompts are not truncated and no console
//! window flashes. Falls back to `paseo` on PATH when the bundled
//! install is absent.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::types::bound_text;

pub const DEFAULT_PROVIDER: &str = "omp/opencode-go/muse-ember-1.1-free";
const TIMEOUT: Duration = Duration::from_secs(30);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoProject {
    pub project_id: String,
    pub name: String,
    pub kind: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoSessionSummary {
    pub id: String,
    pub short_id: Option<String>,
    pub name: String,
    pub provider: String,
    pub status: String,
    pub cwd: String,
    pub updated_at: Option<String>,
}

/// `inspect --json` payload: PascalCase wire fields (`Id`, `Name`, …),
/// accepted via aliases next to the camelCase primary names.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaseoSessionDetail {
    #[serde(alias = "Id")]
    pub id: String,
    #[serde(alias = "Name")]
    pub name: String,
    #[serde(alias = "Provider")]
    pub provider: String,
    #[serde(alias = "Model")]
    pub model: Option<String>,
    #[serde(alias = "Status")]
    pub status: String,
    #[serde(alias = "Mode")]
    pub mode: Option<String>,
    #[serde(alias = "Cwd")]
    pub cwd: String,
    #[serde(alias = "UpdatedAt")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenPaseoRun {
    pub agent_id: String,
    pub title: String,
    pub project_path: String,
}

/// Structured dev task the model assembles from the user's free speech
/// (R02): the prompt sent to Paseo is composed from these fields, never
/// the raw utterance.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DevTaskRequest {
    pub project_path: String,
    pub title: String,
    pub tier: String,
    pub goal: String,
    pub context: Option<String>,
    pub constraints: Option<String>,
    pub acceptance: Option<String>,
    #[serde(default)]
    pub use_worktree: bool,
    pub provider: Option<String>,
}

/// `run --no-wait --json` stdout shape.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedPaseoRun {
    pub agent_id: String,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
}

pub fn parse_projects_json(raw: &str) -> Result<Vec<PaseoProject>, String> {
    serde_json::from_str(raw).map_err(|e| format!("paseo_projects_parse_failed: {e}"))
}

pub fn parse_sessions_json(raw: &str) -> Result<Vec<PaseoSessionSummary>, String> {
    serde_json::from_str(raw).map_err(|e| format!("paseo_sessions_parse_failed: {e}"))
}

pub fn parse_inspect_json(raw: &str) -> Result<PaseoSessionDetail, String> {
    serde_json::from_str(raw).map_err(|e| format!("paseo_inspect_parse_failed: {e}"))
}

/// Extracts `set "BUNDLED_CLI=..."` from a `paseo.cmd` shim body.
pub fn parse_paseo_cmd_bundled_path(cmd_contents: &str) -> Option<PathBuf> {
    for line in cmd_contents.lines() {
        let t = line.trim();
        if !t.get(..4).is_some_and(|p| p.eq_ignore_ascii_case("set ")) {
            continue;
        }
        let rest = t[4..].trim().strip_prefix('"').unwrap_or_else(|| t[4..].trim());
        if let Some(v) = rest.strip_prefix("BUNDLED_CLI=") {
            let v = v.trim().trim_end_matches('"').trim();
            if !v.is_empty() {
                return Some(PathBuf::from(v));
            }
        }
    }
    None
}

fn tier_of(req: &DevTaskRequest) -> String {
    let t = req.tier.trim();
    if t.is_empty() {
        "T1".to_string()
    } else {
        t.to_uppercase()
    }
}

fn nonempty(v: &Option<String>) -> Option<&str> {
    v.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

/// Crisp structured Nullform engineering prompt built from the request
/// fields (R02); empty optional sections are omitted.
pub fn compose_structured_dev_prompt(req: &DevTaskRequest) -> String {
    let mut out = format!(
        "# Задача [{}]: {}\n\n## Цель\n{}",
        tier_of(req),
        req.title.trim(),
        req.goal.trim()
    );
    if let Some(c) = nonempty(&req.context) {
        out += &format!("\n\n## Контекст\n{c}");
    }
    if let Some(c) = nonempty(&req.constraints) {
        out += &format!("\n\n## Ограничения\n{c}");
    }
    if let Some(c) = nonempty(&req.acceptance) {
        out += &format!("\n\n## Критерии приёмки\n{c}");
    }
    out += "\n\n## Проверка результата\n\
        - Не заявляй «готово» без доказательств: запускай профильные тесты и проверки проекта, приводи команды и их итог.\n\
        - Если что-то не сработало или заблокировано — честно укажи причину и что уже сделано.\n\
        - Не трогай несвязанные файлы и не ослабляй существующие проверки ради зелёного результата.";
    out
}

/// Compact preview for the `ConfirmOsCard` (R03), bounded to 1800 chars.
pub fn format_confirm_preview(req: &DevTaskRequest) -> String {
    let full = format!(
        "Проект: {}\nТир: {}\nВорктри: {}\nНазвание: {}\n\n{}",
        req.project_path,
        tier_of(req),
        if req.use_worktree { "да" } else { "нет" },
        req.title,
        compose_structured_dev_prompt(req)
    );
    full.chars().take(1800).collect()
}

/// Tail of `s` bounded to the last `max` chars (char-boundary safe).
pub(crate) fn tail_chars(s: &str, max: usize) -> String {
    let total = s.chars().count();
    if total <= max {
        s.to_string()
    } else {
        s.chars().skip(total - max).collect()
    }
}

fn sa(v: &[&str]) -> Vec<String> {
    v.iter().map(|s| s.to_string()).collect()
}

pub(crate) fn build_run_args(req: &DevTaskRequest) -> Vec<String> {
    let provider = req
        .provider
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .unwrap_or(DEFAULT_PROVIDER);
    let mut a = sa(&[
        "run",
        "--no-wait",
        "--json",
        "--title",
        &req.title,
        "--cwd",
        &req.project_path,
        "--provider",
        provider,
    ]);
    if req.use_worktree {
        a.push("--new-workspace".into());
        a.push("worktree".into());
    }
    // Final positional prompt: newlines survive intact (no cmd.exe).
    a.push(compose_structured_dev_prompt(req));
    a
}

fn parse_started_json(raw: &str, req: &DevTaskRequest) -> Result<StartedPaseoRun, String> {
    let mut started: StartedPaseoRun =
        serde_json::from_str(raw).map_err(|e| format!("paseo_run_parse_failed: {e}"))?;
    if started.agent_id.trim().is_empty() {
        return Err("paseo_run_missing_agent_id".into());
    }
    if started.status.trim().is_empty() {
        started.status = "running".into();
    }
    if started.title.is_none() {
        started.title = Some(req.title.clone());
    }
    if started.cwd.is_none() {
        started.cwd = Some(req.project_path.clone());
    }
    Ok(started)
}

/// Windows-safe direct launcher for the Paseo CLI.
pub struct PaseoCli {
    program: String,
    prefix_args: Vec<String>,
    bundled_cmd: Option<PathBuf>,
}

impl PaseoCli {
    /// Bundled install on Windows (via the `%USERPROFILE%\.local\bin\paseo.cmd`
    /// shim), else `paseo` on PATH.
    pub fn discover() -> Self {
        #[cfg(windows)]
        if let Some(cli) = bundled_cmd_path().and_then(|p| Self::from_bundled(&p)) {
            return cli;
        }
        Self {
            program: "paseo".into(),
            prefix_args: Vec::new(),
            bundled_cmd: None,
        }
    }

    #[cfg(windows)]
    fn from_bundled(bundled: &Path) -> Option<Self> {
        // bundled = <resources>/bin/paseo.cmd
        let resources = bundled.parent()?.parent()?;
        let exe = resources.parent()?.join("Paseo.exe");
        let runner = resources.join("app.asar.unpacked/dist/daemon/node-entrypoint-runner.js");
        let asar = resources.join("app.asar");
        let cli_js = asar.join("node_modules/@getpaseo/cli/dist/index.js");
        // On Windows `app.asar` is a single archive file, not an OS directory, so
        // `cli_js.is_file()` always fails under std::fs; Electron resolves inside
        // `app.asar` at runtime via patched `fs`. Accept either the packed archive
        // file or an unpacked dev `cli_js`.
        if !exe.is_file() || !runner.is_file() || !(asar.is_file() || cli_js.is_file()) {
            return None;
        }
        Some(Self {
            program: exe.to_string_lossy().into_owned(),
            prefix_args: vec![
                "--disable-warning=DEP0040".into(),
                runner.to_string_lossy().into_owned(),
                "node-script".into(),
                cli_js.to_string_lossy().into_owned(),
            ],
            bundled_cmd: Some(bundled.to_path_buf()),
        })
    }

    pub async fn run(&self, args: &[String]) -> Result<String, String> {
        // ponytail: tokio's "process" feature is not enabled in this graph
        // (Cargo.toml is locked for this track), so the child runs on
        // spawn_blocking and tokio::time::timeout bounds the caller; on
        // timeout the blocking thread (and its short daemon-roundtrip CLI
        // call) is left to finish on its own instead of being killed.
        let mut cmd = std::process::Command::new(self.program.clone());
        cmd.args(&self.prefix_args).args(args);
        if let Some(bundled) = &self.bundled_cmd {
            cmd.env("ELECTRON_RUN_AS_NODE", "1")
                .env("PASEO_NODE_ENV", "production")
                .env("PASEO_CLI", bundled);
        }
        cmd.stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let blocked = tokio::task::spawn_blocking(move || cmd.output());
        let output = match tokio::time::timeout(TIMEOUT, blocked).await {
            Err(_) => return Err("paseo_timeout".into()),
            Ok(Err(_)) => return Err("paseo_spawn_failed".into()),
            Ok(Ok(Err(e))) => return Err(format!("paseo_spawn_failed: {e}")),
            Ok(Ok(Ok(o))) => o,
        };
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            let err = String::from_utf8_lossy(&output.stderr).into_owned();
            Err(format!(
                "paseo_failed({}): {}",
                output.status,
                bound_text(&tail_chars(&err, 400), 400)
            ))
        }
    }
}

#[cfg(windows)]
fn bundled_cmd_path() -> Option<PathBuf> {
    if let Some(home) = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")) {
        let shim = PathBuf::from(home).join(".local/bin/paseo.cmd");
        if let Ok(contents) = std::fs::read_to_string(shim) {
            if let Some(path) = parse_paseo_cmd_bundled_path(&contents) {
                if path.is_file() {
                    return Some(path);
                }
            }
        }
    }
    let mut fallbacks = vec![PathBuf::from(r"D:\progg\Paseo\resources\bin\paseo.cmd")];
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        fallbacks.push(
            PathBuf::from(local)
                .join("Programs")
                .join("Paseo")
                .join("resources")
                .join("bin")
                .join("paseo.cmd"),
        );
    }
    fallbacks.into_iter().find(|p| p.is_file())
}

/// Runs arbitrary Paseo CLI arguments directly via the discovered launcher.
pub async fn run_cli_args(args: &[String]) -> Result<String, String> {
    if args.is_empty() {
        return Err("missing_paseo_args".into());
    }
    let raw = PaseoCli::discover().run(args).await?;
    Ok(bound_text(&raw, 8000))
}

pub async fn list_projects() -> Result<Vec<PaseoProject>, String> {
    let raw = PaseoCli::discover()
        .run(&sa(&["project", "ls", "--json"]))
        .await?;
    parse_projects_json(&raw)
}

pub async fn list_sessions(limit: usize) -> Result<Vec<PaseoSessionSummary>, String> {
    let raw = PaseoCli::discover().run(&sa(&["ls", "--json"])).await?;
    let mut sessions = parse_sessions_json(&raw)?;
    sessions.truncate(limit.clamp(1, 25));
    Ok(sessions)
}

pub async fn inspect_session(id: &str) -> Result<PaseoSessionDetail, String> {
    let raw = PaseoCli::discover()
        .run(&sa(&["inspect", id, "--json"]))
        .await?;
    parse_inspect_json(&raw)
}

pub async fn session_logs_tail(id: &str, max_chars: usize) -> Result<String, String> {
    let raw = PaseoCli::discover().run(&sa(&["logs", id])).await?;
    Ok(tail_chars(&raw, max_chars))
}

pub async fn start_dev_task(req: &DevTaskRequest) -> Result<StartedPaseoRun, String> {
    let raw = PaseoCli::discover().run(&build_run_args(req)).await?;
    parse_started_json(&raw, req)
}

pub async fn send_followup(
    id: &str,
    message: &str,
    behavior: &str,
) -> Result<serde_json::Value, String> {
    let raw = PaseoCli::discover()
        .run(&sa(&["send", id, "--no-wait", "--behavior", behavior, message]))
        .await?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(serde_json::json!({ "ok": true }));
    }
    Ok(serde_json::from_str(trimmed)
        .unwrap_or_else(|_| serde_json::json!({ "ok": true, "output": bound_text(trimmed, 400) })))
}

pub async fn stop_session(id: &str) -> Result<(), String> {
    PaseoCli::discover().run(&sa(&["stop", id])).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_req() -> DevTaskRequest {
        DevTaskRequest {
            project_path: r"D:\WORK\TEMPO".into(),
            title: "Починить таймер".into(),
            tier: "T2".into(),
            goal: "Таймер не запускается после остановки".into(),
            context: Some("src-tauri/src/live".into()),
            constraints: Some("Не трогать фронтенд".into()),
            acceptance: Some("cargo test зелёный".into()),
            use_worktree: true,
            provider: None,
        }
    }

    #[test]
    fn test_parse_projects_json_real_shape() {
        let raw = r#"[{"projectId":"prj_x","name":"TEMPO","kind":"git","path":"D:\\WORK\\TEMPO"}]"#;
        let v = parse_projects_json(raw).unwrap();
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].project_id, "prj_x");
        assert_eq!(v[0].path, r"D:\WORK\TEMPO");
        assert!(parse_projects_json("not json").is_err());
    }

    #[test]
    fn test_parse_sessions_json_real_shape_ignores_extras() {
        let raw = r#"[{"id":"e000ab31","shortId":"e000ab3","name":"Fixer","provider":"omp/opencode-go/muse-ember-1.1-free","thinking":"high","status":"running","cwd":"D:\\WORK\\TEMPO","createdAt":"2026-12-13T23:50:36.557Z","updatedAt":"2026-12-13T23:51:25.781Z","labels":{}}]"#;
        let v = parse_sessions_json(raw).unwrap();
        assert_eq!(v[0].short_id.as_deref(), Some("e000ab3"));
        assert_eq!(v[0].status, "running");
        assert_eq!(v[0].updated_at.as_deref(), Some("2026-12-13T23:51:25.781Z"));
    }

    #[test]
    fn test_parse_inspect_json_pascal_case() {
        let raw = r#"{"Id":"e000ab31","Name":"Fixer","Provider":"omp","Model":"opencode-go/muse-ember-1.1-free","Thinking":"high","Status":"running","Mode":"full","Cwd":"D:\\WORK\\TEMPO","CreatedAt":"2026-12-13T23:50:36.557Z","UpdatedAt":"2026-12-13T23:51:28.824Z","Archived":false}"#;
        let d = parse_inspect_json(raw).unwrap();
        assert_eq!(d.id, "e000ab31");
        assert_eq!(d.provider, "omp");
        assert_eq!(d.model.as_deref(), Some("opencode-go/muse-ember-1.1-free"));
        assert_eq!(d.mode.as_deref(), Some("full"));
        assert_eq!(d.updated_at.as_deref(), Some("2026-12-13T23:51:28.824Z"));
    }

    #[test]
    fn test_parse_paseo_cmd_bundled_path() {
        let shim = "@echo off\nset \"BUNDLED_CLI=D:\\progg\\Paseo\\resources\\bin\\paseo.cmd\"\ncall \"%BUNDLED_CLI%\" %*\n";
        assert_eq!(
            parse_paseo_cmd_bundled_path(shim),
            Some(PathBuf::from(r"D:\progg\Paseo\resources\bin\paseo.cmd"))
        );
        assert_eq!(parse_paseo_cmd_bundled_path("@echo off\necho hi\n"), None);
        assert_eq!(parse_paseo_cmd_bundled_path(""), None);
    }

    #[test]
    fn test_compose_prompt_sections_and_verification() {
        let p = compose_structured_dev_prompt(&sample_req());
        assert!(p.starts_with("# Задача [T2]: Починить таймер"), "got: {p}");
        assert!(p.contains("## Цель\nТаймер не запускается"));
        assert!(p.contains("## Контекст\nsrc-tauri/src/live"));
        assert!(p.contains("## Ограничения\nНе трогать фронтенд"));
        assert!(p.contains("## Критерии приёмки\ncargo test зелёный"));
        assert!(p.contains("тесты"), "must require proof via tests");
        // Empty optional sections are omitted, tier defaults to T1.
        let bare = DevTaskRequest { tier: String::new(), ..sample_req() };
        let bare = DevTaskRequest { context: None, constraints: None, acceptance: None, ..bare };
        let p = compose_structured_dev_prompt(&bare);
        assert!(p.starts_with("# Задача [T1]:"));
        assert!(!p.contains("## Контекст"));
    }

    #[test]
    fn test_format_confirm_preview_bounded_with_labels() {
        let prev = format_confirm_preview(&sample_req());
        assert!(prev.contains("Проект: D:\\WORK\\TEMPO"));
        assert!(prev.contains("Тир: T2"));
        assert!(prev.contains("Ворктри: да"));
        assert!(prev.contains("Название: Починить таймер"));
        let huge = DevTaskRequest { goal: "x".repeat(5000), ..sample_req() };
        assert!(format_confirm_preview(&huge).chars().count() <= 1800);
    }

    #[test]
    fn test_build_run_args_provider_worktree_prompt_last() {
        let a = build_run_args(&sample_req());
        assert_eq!(&a[..3], &["run", "--no-wait", "--json"]);
        let pos = |k: &str| a.iter().position(|x| x == k).expect(k);
        assert_eq!(a[pos("--provider") + 1], DEFAULT_PROVIDER);
        assert_eq!(a[pos("--new-workspace") + 1], "worktree");
        assert!(a.last().unwrap().contains('\n'), "prompt is final positional");
        let mut r = sample_req();
        r.use_worktree = false;
        r.provider = Some("codex/gpt-5.4".into());
        let a = build_run_args(&r);
        assert!(!a.iter().any(|x| x == "--new-workspace"));
        assert_eq!(
            a[a.iter().position(|x| x == "--provider").unwrap() + 1],
            "codex/gpt-5.4"
        );
    }

    #[test]
    fn test_parse_started_json_defaults_and_guard() {
        let req = sample_req();
        let s = parse_started_json(r#"{"agentId":"a1","status":"running","cwd":"D:\\WORK\\TEMPO","title":"T"}"#, &req).unwrap();
        assert_eq!(s.agent_id, "a1");
        let s = parse_started_json(r#"{"agentId":"a1"}"#, &req).unwrap();
        assert_eq!(s.status, "running");
        assert_eq!(s.title.as_deref(), Some("Починить таймер"));
        assert!(parse_started_json(r#"{"status":"running"}"#, &req).is_err());
    }

    #[test]
    fn test_tail_chars_bounded() {
        assert_eq!(tail_chars("abcdef", 3), "def");
        assert_eq!(tail_chars("abc", 10), "abc");
        assert_eq!(tail_chars("привет", 3), "вет");
        assert_eq!(tail_chars("abc", 0), "");
    }

    #[cfg(windows)]
    #[test]
    fn test_from_bundled_accepts_packed_app_asar_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let resources = root.join("resources");
        let bin = resources.join("bin");
        let runner = resources.join("app.asar.unpacked/dist/daemon/node-entrypoint-runner.js");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(runner.parent().unwrap()).unwrap();
        std::fs::write(root.join("Paseo.exe"), b"mz").unwrap();
        let bundled = bin.join("paseo.cmd");
        std::fs::write(&bundled, b"@echo off\n").unwrap();
        std::fs::write(&runner, b"// runner\n").unwrap();
        // Packed Electron archive is a regular file on disk, never a directory.
        std::fs::write(resources.join("app.asar"), b"asar").unwrap();

        let cli = PaseoCli::from_bundled(&bundled).expect("packed app.asar must resolve");
        assert!(cli.program.ends_with("Paseo.exe"));
        assert_eq!(cli.prefix_args.len(), 4);
        assert!(cli.prefix_args[3].ends_with("index.js"));
        assert_eq!(cli.bundled_cmd.as_deref(), Some(bundled.as_path()));
    }
}
