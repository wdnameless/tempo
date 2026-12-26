use std::collections::{HashMap, VecDeque};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::LiveManager;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_SUSPENDED: u32 = 0x0000_0004;
const MAX_CAPTURE_BYTES: usize = 64 * 1024;
const MAX_COMMAND_CHARS: usize = 16_000;
const DEFAULT_SHELL_TIMEOUT_MS: u64 = 60_000;
const DEFAULT_SERVER_TIMEOUT_MS: u64 = 30_000;
const MAX_SCAN_DIRS: usize = 4000;
const MAX_SCAN_DEPTH: usize = 4;

type ProgressSink<'a> = dyn Fn(&str, &str, Option<&str>) + Send + Sync + 'a;

struct Ctx<'a> {
    emit: Box<ProgressSink<'a>>,
    check: Box<dyn FnMut() -> Result<(), &'static str> + Send + 'a>,
    terminal_owner: bool,
}

pub(super) async fn execute(
    mgr: &LiveManager,
    id: &str,
    args: &Value,
    epoch: u64,
    terminal_owner: bool,
) -> Value {
    if let Err(error) = mgr.check_desktop(epoch) {
        return json!({"ok":false, "error":error});
    }
    if !mgr.os_armed.load(std::sync::atomic::Ordering::SeqCst) {
        return json!({"ok":false, "error":"os_not_armed"});
    }
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let mut ctx = Ctx {
        emit: Box::new(move |label, status, message| {
            emit_job_update(&mgr.app, id, label, status, message);
        }),
        check: Box::new(move || mgr.check_desktop(epoch)),
        terminal_owner,
    };
    match action {
        "" | "shell" | "os_shell" => run_shell(args, &mut ctx).await,
        "start_server" => start_server(args, &mut ctx).await,
        "stop_server" => stop_server(args, &mut ctx),
        "status" => status(args),
        _ => json!({ "ok": false, "error": "unknown_action" }),
    }
}

fn emit_job_update(
    app: &tauri::AppHandle,
    id: &str,
    label: &str,
    status: &str,
    message: Option<&str>,
) {
    use tauri::Emitter;
    let mut obj = serde_json::Map::new();
    obj.insert("id".into(), json!(id));
    obj.insert("kind".into(), json!("shell"));
    obj.insert("label".into(), json!(sanitize_text(label, 160)));
    obj.insert("status".into(), json!(status));
    if let Some(msg) = message {
        obj.insert("message".into(), json!(sanitize_text(msg, 600)));
    }
    let _ = app.emit("live://job", Value::Object(obj));
}

fn sanitize_inline(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_space = false;
    for c in s.chars() {
        let ch = if c == '\n' || c == '\r' || c == '\t' || c.is_control() {
            ' '
        } else {
            c
        };
        if ch == ' ' {
            if !prev_space {
                out.push(' ');
            }
            prev_space = true;
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out.trim().to_string()
}

fn sanitize_text(s: &str, max: usize) -> String {
    let cleaned = sanitize_inline(&super::flight_log::sanitize_str(s));
    let mut out: String = cleaned.chars().take(max).collect();
    if cleaned.chars().count() > max {
        out.push('…');
    }
    out
}

fn snapshot_strings(snap: &OutputSnapshot) -> (String, String) {
    (
        super::types::bound_text(&super::flight_log::sanitize_str(&snap.stdout), 8000),
        super::types::bound_text(&super::flight_log::sanitize_str(&snap.stderr), 4000),
    )
}

struct OutputSnapshot {
    stdout: String,
    stderr: String,
    stdout_truncated: bool,
    stderr_truncated: bool,
}

#[derive(Default)]
struct CaptureState {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    stdout_truncated: bool,
    stderr_truncated: bool,
    generation: u64,
}

struct SharedOutput {
    state: Mutex<CaptureState>,
}

impl Default for SharedOutput {
    fn default() -> Self {
        Self {
            state: Mutex::new(CaptureState::default()),
        }
    }
}

impl SharedOutput {
    fn append(&self, is_stderr: bool, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        let mut state = self.state.lock().unwrap();
        let st = &mut *state;
        let (buf, truncated) = if is_stderr {
            (&mut st.stderr, &mut st.stderr_truncated)
        } else {
            (&mut st.stdout, &mut st.stdout_truncated)
        };
        if chunk.len() >= MAX_CAPTURE_BYTES {
            *truncated |= !buf.is_empty() || chunk.len() > MAX_CAPTURE_BYTES;
            buf.clear();
            buf.extend_from_slice(&chunk[chunk.len() - MAX_CAPTURE_BYTES..]);
        } else {
            let excess = (buf.len() + chunk.len()).saturating_sub(MAX_CAPTURE_BYTES);
            if excess > 0 {
                *truncated = true;
                buf.drain(..excess.max(MAX_CAPTURE_BYTES / 4).min(buf.len()));
            }
            buf.extend_from_slice(chunk);
        }
        st.generation = st.generation.wrapping_add(1);
    }

    fn generation(&self) -> u64 {
        self.state.lock().unwrap().generation
    }

    fn snapshot(&self) -> OutputSnapshot {
        let st = self.state.lock().unwrap();
        OutputSnapshot {
            stdout: String::from_utf8_lossy(&st.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&st.stderr).into_owned(),
            stdout_truncated: st.stdout_truncated,
            stderr_truncated: st.stderr_truncated,
        }
    }

    fn tail(&self, max_chars: usize) -> String {
        let snap = self.snapshot();
        let mut combined = String::new();
        let safe_tail = |text: &str| {
            let start = text.char_indices().rev().nth(max_chars + 256).map_or(0, |(idx, _)| idx);
            sanitize_inline(&super::flight_log::sanitize_str(&text[start..]))
        };
        let out = safe_tail(&snap.stdout);
        let err = safe_tail(&snap.stderr);
        if !out.is_empty() {
            combined.push_str(&out);
        }
        if !err.is_empty() {
            if !combined.is_empty() {
                combined.push_str(" | ");
            }
            combined.push_str(&err);
        }
        let count = combined.chars().count();
        if count <= max_chars {
            return combined;
        }
        let skip = count - max_chars;
        let tail: String = combined.chars().skip(skip).collect();
        format!("…{tail}")
    }
}

fn spawn_readers(child: &mut Child) -> (Arc<SharedOutput>, Vec<std::thread::JoinHandle<()>>) {
    let out = Arc::new(SharedOutput::default());
    let mut handles = Vec::new();
    if let Some(mut stdout) = child.stdout.take() {
        let o = Arc::clone(&out);
        handles.push(std::thread::spawn(move || {
            read_bounded(&mut stdout, &o, false);
        }));
    }
    if let Some(mut stderr) = child.stderr.take() {
        let o = Arc::clone(&out);
        handles.push(std::thread::spawn(move || {
            read_bounded(&mut stderr, &o, true);
        }));
    }
    (out, handles)
}

fn read_bounded<R: Read>(reader: &mut R, out: &SharedOutput, is_stderr: bool) {
    let mut buf = [0u8; 8192];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => out.append(is_stderr, &buf[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

#[cfg(windows)]
struct JobHandle(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
unsafe impl Send for JobHandle {}

#[cfg(windows)]
unsafe impl Sync for JobHandle {}

#[cfg(windows)]
impl JobHandle {
    fn create() -> Option<Self> {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return None;
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let ok = unsafe {
            SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if ok == 0 {
            unsafe {
                CloseHandle(handle);
            }
            return None;
        }
        Some(Self(handle))
    }

    fn assign(&self, child: &Child) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
        let process = child.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE;
        unsafe { AssignProcessToJobObject(self.0, process) != 0 }
    }

    fn terminate(&self) {
        use windows_sys::Win32::System::JobObjects::TerminateJobObject;
        unsafe {
            TerminateJobObject(self.0, 1);
        }
    }

    fn pids(&self) -> Vec<u32> {
        use std::ffi::c_void;
        use windows_sys::Win32::System::JobObjects::{
            JobObjectBasicProcessIdList, QueryInformationJobObject,
        };
        let mut buf = vec![0usize; 2048];
        let mut returned = 0u32;
        let ok = unsafe {
            QueryInformationJobObject(
                self.0,
                JobObjectBasicProcessIdList,
                buf.as_mut_ptr() as *mut c_void,
                (buf.len() * std::mem::size_of::<usize>()) as u32,
                &mut returned,
            )
        };
        if ok == 0 {
            return Vec::new();
        }
        unsafe {
            let header = buf.as_ptr() as *const u32;
            let assigned = *header;
            let listed = *header.add(1);
            let max_entries =
                (buf.len() * std::mem::size_of::<usize>() - 8) / std::mem::size_of::<usize>();
            let count = (listed as usize).min(assigned as usize).min(max_entries);
            let list = (buf.as_ptr() as *const u8).add(8) as *const usize;
            (0..count).map(|i| *list.add(i) as u32).collect()
        }
    }
}

#[cfg(windows)]
impl Drop for JobHandle {
    fn drop(&mut self) {
        use windows_sys::Win32::Foundation::CloseHandle;
        unsafe {
            CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
fn resume_main_thread(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, THREADENTRY32, TH32CS_SNAPTHREAD,
    };
    use windows_sys::Win32::System::Threading::{
        OpenThread, ResumeThread, THREAD_SUSPEND_RESUME,
    };
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
    if snapshot.is_null() || snapshot == INVALID_HANDLE_VALUE {
        return false;
    }
    let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
    let mut ok = unsafe { Thread32First(snapshot, &mut entry) != 0 };
    let mut resumed = false;
    while ok {
        if entry.th32OwnerProcessID == pid {
            let thread = unsafe { OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID) };
            if !thread.is_null() {
                resumed = unsafe { ResumeThread(thread) } != u32::MAX;
                unsafe {
                    CloseHandle(thread);
                }
            }
            break;
        }
        ok = unsafe { Thread32Next(snapshot, &mut entry) != 0 };
    }
    unsafe {
        CloseHandle(snapshot);
    }
    resumed
}

#[derive(Clone)]
struct ProcessTree {
    #[cfg(windows)]
    job: Option<Arc<JobHandle>>,
    pid: u32,
}

impl ProcessTree {
    fn attach(child: &Child) -> Result<Self, &'static str> {
        #[cfg(windows)]
        {
            let job = JobHandle::create().ok_or("job_object_failed")?;
            if !job.assign(child) {
                job.terminate();
                return Err("job_assign_failed");
            }
            if !resume_main_thread(child.id()) {
                job.terminate();
                return Err("resume_failed");
            }
            Ok(Self {
                job: Some(Arc::new(job)),
                pid: child.id(),
            })
        }
        #[cfg(not(windows))]
        {
            Ok(Self { pid: child.id() })
        }
    }

    fn pid(&self) -> u32 {
        self.pid
    }

    fn terminate(&self) {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.terminate();
        }
    }

    fn pids(&self) -> Vec<u32> {
        #[cfg(windows)]
        if let Some(job) = &self.job {
            return job.pids();
        }
        vec![self.pid]
    }
}

struct KillOnDrop(Option<ProcessTree>);

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        if let Some(tree) = self.0.take() {
            tree.terminate();
        }
    }
}

fn parse_timeout(args: &Value, default_ms: u64, min: u64, max: u64) -> u64 {
    args.get("timeoutMs")
        .and_then(Value::as_u64)
        .unwrap_or(default_ms)
        .clamp(min, max)
}

async fn run_shell(args: &Value, ctx: &mut Ctx<'_>) -> Value {
    let command = match args.get("command").and_then(Value::as_str) {
        Some(c) if !c.trim().is_empty() => c,
        _ => return json!({ "ok": false, "error": "missing_command" }),
    };
    if command.chars().count() > MAX_COMMAND_CHARS {
        return json!({ "ok": false, "error": "command_too_long" });
    }
    if super::safety::is_catastrophic_command(command) {
        return json!({ "ok": false, "error": "catastrophic_command" });
    }
    let shell_raw = args
        .get("shell")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    let use_cmd = match shell_raw.as_str() {
        "" | "powershell" | "powershell.exe" | "pwsh" | "ps" => false,
        "cmd" | "cmd.exe" => true,
        _ => return json!({ "ok": false, "error": "unsupported_shell" }),
    };
    let cwd = args
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    if let Some(dir) = &cwd {
        if !dir.is_dir() {
            return json!({ "ok": false, "error": "invalid_cwd" });
        }
    }
    let timeout_ms = parse_timeout(args, DEFAULT_SHELL_TIMEOUT_MS, 100, 600_000);
    if let Err(reason) = (ctx.check)() {
        return json!({
            "ok": false,
            "verified": false,
            "cancelled": true,
            "error": reason
        });
    }

    let mut cmd = if use_cmd {
        let mut c = Command::new("cmd.exe");
        c.args(["/D", "/C", command]);
        c
    } else {
        let wrapped = super::os::wrap_powershell_strict(command);
        let mut c = Command::new("powershell.exe");
        c.args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            wrapped.as_str(),
        ]);
        c
    };
    if let Some(dir) = &cwd {
        cmd.current_dir(dir);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
    }

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let message = sanitize_text(&e.to_string(), 160);
            return json!({
                "ok": false,
                "verified": false,
                "error": format!("spawn_failed: {message}")
            });
        }
    };
    let tree = match ProcessTree::attach(&child) {
        Ok(t) => t,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return json!({ "ok": false, "verified": false, "error": error });
        }
    };
    let mut guard = KillOnDrop(Some(tree.clone()));
    let pid = tree.pid();
    let (out, readers) = spawn_readers(&mut child);
    let label = if use_cmd { "CMD" } else { "PowerShell" };
    emit_running(ctx, label, &format!("pid {pid}"));

    let started = Instant::now();
    let deadline = started + Duration::from_millis(timeout_ms);
    let mut last_gen = 0u64;
    let mut last_emit = Instant::now();
    let mut timed_out = false;
    let mut cancelled: Option<&'static str> = None;
    let mut exit_status: Option<std::process::ExitStatus> = None;
    loop {
        if let Err(reason) = (ctx.check)() {
            cancelled = Some(reason);
            tree.terminate();
            let _ = child.wait();
            break;
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_status = Some(status);
                break;
            }
            Ok(None) => {}
            Err(_) => break,
        }
        if Instant::now() >= deadline {
            timed_out = true;
            tree.terminate();
            let _ = child.wait();
            break;
        }
        let gen = out.generation();
        if gen != last_gen && last_emit.elapsed() >= Duration::from_millis(250) {
            last_gen = gen;
            last_emit = Instant::now();
            let tail = out.tail(240);
            let message = if tail.is_empty() {
                format!("pid {pid}")
            } else {
                format!("pid {pid} · {tail}")
            };
            emit_running(ctx, label, &message);
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    tree.terminate();
    guard.0.take();
    for handle in readers {
        let _ = handle.join();
    }

    let snap = out.snapshot();
    let (stdout, stderr) = snapshot_strings(&snap);
    let exit_code = exit_status.and_then(|s| s.code()).unwrap_or(-1);
    let ok = exit_status.is_some_and(|s| s.success()) && !timed_out && cancelled.is_none();
    let mut payload = json!({
        "ok": ok,
        "verified": ok,
        "shell": if use_cmd { "cmd" } else { "powershell" },
        "exitCode": exit_code,
        "pid": pid,
        "timedOut": timed_out,
        "cancelled": cancelled.is_some(),
        "stdout": stdout,
        "stderr": stderr,
        "stdoutTruncated": snap.stdout_truncated,
        "stderrTruncated": snap.stderr_truncated,
        "durationMs": started.elapsed().as_millis() as u64,
    });
    if let Some(reason) = cancelled {
        payload["error"] = json!(reason);
    } else if timed_out {
        payload["error"] = json!("timeout");
    } else if !ok {
        payload["error"] = json!(format!("shell_exit_{exit_code}"));
    }
    let tail = out.tail(240);
    let suffix = if cancelled.is_some() {
        "cancelled".to_string()
    } else if timed_out {
        "timeout".to_string()
    } else {
        format!("exit {exit_code}")
    };
    let final_msg = if tail.is_empty() {
        format!("pid {pid} · {suffix}")
    } else {
        format!("pid {pid} · {suffix} · {tail}")
    };
    let final_status = if cancelled.is_some() {
        "cancelled"
    } else if ok {
        "completed"
    } else {
        "failed"
    };
    emit_final(ctx, label, &final_msg, final_status);
    payload
}

struct ProjectSpec {
    dir: PathBuf,
    name: String,
    manager: &'static str,
    script: String,
    script_body: String,
}

struct Registry {
    servers: HashMap<u16, ManagedServer>,
}

static REGISTRY: LazyLock<Mutex<Registry>> = LazyLock::new(|| {
    Mutex::new(Registry {
        servers: HashMap::new(),
    })
});

fn registry() -> &'static Mutex<Registry> {
    &REGISTRY
}

struct ManagedServer {
    project: PathBuf,
    script: String,
    manager: &'static str,
    pid: u32,
    url: String,
    started_at_ms: u64,
    tree: ProcessTree,
    child: Child,
    output: Arc<SharedOutput>,
}

impl Drop for ManagedServer {
    fn drop(&mut self) {
        self.tree.terminate();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn parse_port(args: &Value) -> Result<u16, &'static str> {
    let raw = args
        .get("port")
        .and_then(Value::as_u64)
        .ok_or("invalid_port")?;
    if raw == 0 || raw > u16::MAX as u64 {
        return Err("invalid_port");
    }
    Ok(raw as u16)
}

fn port_in_use(port: u16) -> bool {
    if !listener_pids(port).is_empty() {
        return true;
    }
    let v4 = TcpListener::bind(("127.0.0.1", port));
    if let Err(e) = &v4 {
        if e.kind() == std::io::ErrorKind::AddrInUse {
            return true;
        }
    }
    drop(v4);
    match TcpListener::bind(("::1", port)) {
        Ok(listener) => {
            drop(listener);
            false
        }
        Err(e) => e.kind() == std::io::ErrorKind::AddrInUse,
    }
}

#[cfg(windows)]
fn listener_pids(port: u16) -> Vec<u32> {
    use std::ffi::c_void;
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GetExtendedTcpTable, MIB_TCP6ROW_OWNER_PID, MIB_TCPROW_OWNER_PID,
        TCP_TABLE_OWNER_PID_LISTENER,
    };
    fn query_rows<F: Fn(usize, &[u8]) -> Option<u32>>(
        af: u32,
        row_size: usize,
        extract: F,
    ) -> Vec<u32> {
        let mut size: u32 = 0;
        let probe = unsafe {
            GetExtendedTcpTable(
                std::ptr::null_mut(),
                &mut size,
                0,
                af,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if probe != 122 || size == 0 {
            return Vec::new();
        }
        let mut buf = vec![0u8; size as usize];
        let ret = unsafe {
            GetExtendedTcpTable(
                buf.as_mut_ptr() as *mut c_void,
                &mut size,
                0,
                af,
                TCP_TABLE_OWNER_PID_LISTENER,
                0,
            )
        };
        if ret != 0 || buf.len() < 4 {
            return Vec::new();
        }
        let count = u32::from_ne_bytes([buf[0], buf[1], buf[2], buf[3]]) as usize;
        let mut pids = Vec::new();
        for i in 0..count {
            let off = 4usize.saturating_add(i.saturating_mul(row_size));
            if off + row_size > buf.len() {
                break;
            }
            if let Some(pid) = extract(off, &buf) {
                pids.push(pid);
            }
        }
        pids
    }

    let mut result = Vec::new();
    let row4 = std::mem::size_of::<MIB_TCPROW_OWNER_PID>();
    for pid in query_rows(2, row4, |off, buf| {
        let row = unsafe {
            std::ptr::read_unaligned(buf.as_ptr().add(off) as *const MIB_TCPROW_OWNER_PID)
        };
        let local = u16::from_be(row.dwLocalPort as u16);
        if local == port {
            Some(row.dwOwningPid)
        } else {
            None
        }
    }) {
        if !result.contains(&pid) {
            result.push(pid);
        }
    }
    let row6 = std::mem::size_of::<MIB_TCP6ROW_OWNER_PID>();
    for pid in query_rows(23, row6, |off, buf| {
        let row = unsafe {
            std::ptr::read_unaligned(buf.as_ptr().add(off) as *const MIB_TCP6ROW_OWNER_PID)
        };
        let local = u16::from_be(row.dwLocalPort as u16);
        if local == port {
            Some(row.dwOwningPid)
        } else {
            None
        }
    }) {
        if !result.contains(&pid) {
            result.push(pid);
        }
    }
    result
}

#[cfg(not(windows))]
fn listener_pids(_port: u16) -> Vec<u32> {
    Vec::new()
}

fn port_connectable(port: u16) -> bool {
    let v4 = SocketAddr::from(([127, 0, 0, 1], port));
    if TcpStream::connect_timeout(&v4, Duration::from_millis(80)).is_ok() {
        return true;
    }
    let v6 = SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port));
    TcpStream::connect_timeout(&v6, Duration::from_millis(80)).is_ok()
}

fn probe_http(addr: SocketAddr) -> bool {
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_millis(180)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(350)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(350)));
    let request = b"GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
    if stream.write_all(request).is_err() {
        return false;
    }
    let _ = stream.flush();
    let mut buf = [0u8; 64];
    match stream.read(&mut buf) {
        Ok(n) if n >= 12 => {
            buf[..n].starts_with(b"HTTP/")
                && buf[9].is_ascii_digit()
                && buf[10].is_ascii_digit()
                && buf[11].is_ascii_digit()
        }
        _ => false,
    }
}

fn http_ready(port: u16) -> Option<String> {
    let v4 = SocketAddr::from(([127, 0, 0, 1], port));
    if probe_http(v4) {
        return Some(format!("http://127.0.0.1:{port}/"));
    }
    let v6 = SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 1], port));
    if probe_http(v6) {
        return Some(format!("http://[::1]:{port}/"));
    }
    None
}

fn project_roots() -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let push = |p: PathBuf, roots: &mut Vec<PathBuf>, seen: &mut Vec<String>| {
        if !p.is_absolute() || !p.is_dir() {
            return;
        }
        let key = p.to_string_lossy().to_lowercase();
        if seen.iter().any(|s| s == &key) {
            return;
        }
        seen.push(key);
        roots.push(p);
    };
    if let Ok(cwd) = std::env::current_dir() {
        push(cwd, &mut roots, &mut seen);
    }
    for var in ["TEMPO_PROJECT_ROOTS", "TEMPO_PROJECTS_DIR", "PROJECTS_DIR"] {
        if let Ok(raw) = std::env::var(var) {
            for part in raw.split(';').map(str::trim).filter(|s| !s.is_empty()) {
                push(PathBuf::from(part), &mut roots, &mut seen);
            }
        }
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let base = PathBuf::from(profile);
        for sub in [
            "Projects",
            "projects",
            "source\\repos",
            "Desktop",
            "Documents",
        ] {
            push(base.join(sub), &mut roots, &mut seen);
        }
    }
    for p in ["D:\\WORK", "D:\\Projects", "C:\\Projects"] {
        push(PathBuf::from(p), &mut roots, &mut seen);
    }
    roots
}

fn is_ignored_dir(name_lower: &str) -> bool {
    matches!(
        name_lower,
        ".git"
            | "node_modules"
            | "target"
            | "dist"
            | "build"
            | ".next"
            | ".nuxt"
            | ".cache"
            | "vendor"
            | "appdata"
            | "$recycle.bin"
            | "windows"
            | "program files"
            | "program files (x86)"
            | "programdata"
    )
}

fn validate_project_name(name: &str) -> bool {
    !name.is_empty()
        && name.chars().count() <= 64
        && name != "."
        && name != ".."
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains(':')
        && !name.chars().any(|c| c.is_control())
}

fn discover_in_roots(name: &str, roots: &[PathBuf]) -> Result<PathBuf, &'static str> {
    let target = name.to_lowercase();
    let mut fallback: Option<PathBuf> = None;
    let mut scanned = 0usize;
    for root in roots {
        let candidate = root.join(name);
        if candidate.join("package.json").is_file() {
            return Ok(candidate);
        }
    }
    for root in roots {
        if !root.is_dir() {
            continue;
        }
        let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
        queue.push_back((root.clone(), 0));
        while let Some((dir, depth)) = queue.pop_front() {
            if scanned >= MAX_SCAN_DIRS {
                break;
            }
            let entries = match std::fs::read_dir(&dir) {
                Ok(e) => e,
                Err(_) => continue,
            };
            for entry in entries.flatten() {
                if scanned >= MAX_SCAN_DIRS {
                    break;
                }
                let ft = match entry.file_type() {
                    Ok(ft) => ft,
                    Err(_) => continue,
                };
                if !ft.is_dir() {
                    continue;
                }
                scanned += 1;
                let fname = entry.file_name();
                let fname_lower = fname.to_string_lossy().to_lowercase();
                if fname_lower == target {
                    let path = entry.path();
                    if path.join("package.json").is_file() {
                        return Ok(path);
                    }
                    if fallback.is_none() {
                        fallback = Some(path);
                    }
                    continue;
                }
                if depth < MAX_SCAN_DEPTH && !is_ignored_dir(&fname_lower) {
                    queue.push_back((entry.path(), depth + 1));
                }
            }
        }
        if scanned >= MAX_SCAN_DIRS {
            break;
        }
    }
    match fallback {
        Some(_) => Err("not_a_node_project"),
        None => Err("project_not_found"),
    }
}

fn resolve_project(input: &str) -> Result<PathBuf, &'static str> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("missing_project");
    }
    let path = Path::new(trimmed);
    let looks_like_path = path.is_absolute()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':');
    if looks_like_path {
        if !path.is_absolute() {
            return Err("cwd_must_be_absolute");
        }
        if !path.is_dir() {
            return Err("project_not_found");
        }
        let dir = path.to_path_buf();
        if !dir.join("package.json").is_file() {
            return Err("not_a_node_project");
        }
        return Ok(dir);
    }
    if !validate_project_name(trimmed) {
        return Err("invalid_project_name");
    }
    let roots = project_roots();
    discover_in_roots(trimmed, &roots)
}

fn detect_manager(dir: &Path) -> &'static str {
    if dir.join("bun.lock").exists() || dir.join("bun.lockb").exists() {
        "bun"
    } else if dir.join("pnpm-lock.yaml").exists() {
        "pnpm"
    } else if dir.join("yarn.lock").exists() {
        "yarn"
    } else {
        "npm"
    }
}

fn valid_script_name(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('-')
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | ':' | '.'))
}

fn inspect_project(
    dir: PathBuf,
    requested_script: Option<&str>,
) -> Result<ProjectSpec, (&'static str, Vec<String>)> {
    let manifest = match std::fs::metadata(dir.join("package.json")) {
        Ok(m) if m.len() <= 2 * 1024 * 1024 => dir.join("package.json"),
        _ => return Err(("package_json_invalid", Vec::new())),
    };
    let raw = match std::fs::read_to_string(&manifest) {
        Ok(r) => r,
        Err(_) => return Err(("package_json_invalid", Vec::new())),
    };
    let parsed: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => return Err(("package_json_invalid", Vec::new())),
    };
    let scripts = parsed.get("scripts").and_then(Value::as_object);
    let mut available: Vec<String> = scripts
        .map(|m| m.keys().cloned().collect())
        .unwrap_or_default();
    available.sort();
    available.truncate(32);
    let scripts = match scripts {
        Some(s) => s,
        None => return Err(("no_scripts", available)),
    };
    let script = match requested_script.map(str::trim).filter(|s| !s.is_empty()) {
        Some(s) => {
            if !valid_script_name(s) {
                return Err(("invalid_script_name", available));
            }
            if !scripts.contains_key(s) {
                return Err(("script_not_found", available));
            }
            s.to_string()
        }
        None => {
            if scripts.contains_key("dev") {
                "dev".to_string()
            } else if scripts.contains_key("start") {
                "start".to_string()
            } else if scripts.contains_key("serve") {
                "serve".to_string()
            } else {
                return Err(("script_required", available));
            }
        }
    };
    let script_body = scripts
        .get(&script)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let manager = match parsed["packageManager"].as_str().and_then(|s| s.split('@').next()) {
        Some("npm") => "npm",
        Some("pnpm") => "pnpm",
        Some("yarn") => "yarn",
        Some("bun") => "bun",
        _ => detect_manager(&dir),
    };
    let name = dir
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "project".to_string());
    Ok(ProjectSpec {
        dir,
        name,
        manager,
        script,
        script_body,
    })
}

fn server_command_line(spec: &ProjectSpec, port: u16) -> String {
    let body_lower = spec.script_body.to_ascii_lowercase();
    let vite = body_lower.contains("vite") && !body_lower.contains("build");
    let mut line = format!("{} run {}", spec.manager, spec.script);
    if vite && !body_lower.contains("--port") {
        if spec.manager == "npm" {
            line.push_str(" --");
        }
        line.push_str(&format!(" --host 127.0.0.1 --port {port} --strictPort"));
    }
    line
}

fn emit_running(ctx: &Ctx<'_>, label: &str, message: &str) {
    (ctx.emit)(label, "running", Some(message));
}

fn emit_final(ctx: &Ctx<'_>, label: &str, message: &str, status: &str) {
    (ctx.emit)(
        label,
        if ctx.terminal_owner {
            status
        } else {
            "running"
        },
        Some(message),
    );
}

async fn start_server(args: &Value, ctx: &mut Ctx<'_>) -> Value {
    let port = match parse_port(args) {
        Ok(p) => p,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let input = match args
        .get("cwd")
        .or_else(|| args.get("project"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(s) => s,
        None => return json!({ "ok": false, "error": "missing_project" }),
    };
    emit_running(ctx, "Поиск проекта", input);
    let requested_script = args.get("script").and_then(Value::as_str).map(str::to_owned);
    let input = input.to_owned();
    let spec = match tokio::task::spawn_blocking(move || {
        let dir = resolve_project(&input).map_err(|error| (error, Vec::new()))?;
        inspect_project(dir, requested_script.as_deref())
    }).await {
        Ok(Ok(s)) => s,
        Err(_) => return json!({ "ok": false, "error": "project_inspection_failed" }),
        Ok(Err((error, available))) => {
            return json!({
                "ok": false,
                "error": error,
                "port": port,
                "scripts": available,
            });
        }
    };
    let label = format!("start_server: {} :{}", sanitize_text(&spec.name, 64), port);
    {
        let mut reg = registry().lock().unwrap();
        if reg.servers.get_mut(&port).is_some_and(|s| matches!(s.child.try_wait(), Ok(Some(_)))) {
            reg.servers.remove(&port);
        }
        if reg.servers.contains_key(&port) {
            return json!({
                "ok": false,
                "error": "port_already_managed",
                "port": port,
            });
        }
    }
    if port_in_use(port) {
        let owners = listener_pids(port);
        return json!({
            "ok": false,
            "error": "port_in_use",
            "port": port,
            "portOccupied": true,
            "ownerPid": owners.first().copied(),
        });
    }
    let cmd_line = server_command_line(&spec, port);
    if super::safety::is_catastrophic_command(&cmd_line)
        || super::safety::is_catastrophic_command(&spec.script_body)
    {
        return json!({ "ok": false, "error": "catastrophic_command", "port": port });
    }
    let timeout_ms = parse_timeout(args, DEFAULT_SERVER_TIMEOUT_MS, 500, 180_000);
    if let Err(reason) = (ctx.check)() {
        return json!({
            "ok": false,
            "cancelled": true,
            "error": reason,
            "port": port
        });
    }

    let mut cmd = Command::new("cmd.exe");
    cmd.args(["/D", "/C", cmd_line.as_str()])
        .current_dir(&spec.dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("PORT", port.to_string())
        .env("HOST", "127.0.0.1")
        .env("BROWSER", "none")
        .env("NO_COLOR", "1");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return json!({
                "ok": false,
                "error": format!("spawn_failed: {}", sanitize_text(&e.to_string(), 160)),
                "port": port,
            });
        }
    };
    let tree = match ProcessTree::attach(&child) {
        Ok(t) => t,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return json!({ "ok": false, "error": error, "port": port });
        }
    };
    let mut guard = KillOnDrop(Some(tree.clone()));
    let pid = tree.pid();
    let (out, readers) = spawn_readers(&mut child);
    emit_running(ctx, &label, &format!("pid {pid} starting {}", spec.name));

    let started = Instant::now();
    let deadline = started + Duration::from_millis(timeout_ms);
    let mut last_emit = Instant::now();
    let mut last_gen = 0u64;
    loop {
        if let Err(reason) = (ctx.check)() {
            tree.terminate();
            let _ = child.kill();
            let _ = child.wait();
            guard.0.take();
            for handle in readers {
                let _ = handle.join();
            }
            let tail = out.tail(240);
            let message = if tail.is_empty() {
                format!("pid {pid} cancelled")
            } else {
                format!("pid {pid} cancelled · {tail}")
            };
            emit_final(ctx, &label, &message, "cancelled");
            let snap = out.snapshot();
            let (stdout, stderr) = snapshot_strings(&snap);
            return json!({
                "ok": false,
                "cancelled": true,
                "error": reason,
                "port": port,
                "pid": pid,
                "stdout": stdout,
                "stderr": stderr,
            });
        }
        match child.try_wait() {
            Ok(Some(status)) => {
                tree.terminate();
                guard.0.take();
                for handle in readers {
                    let _ = handle.join();
                }
                let code = status.code().unwrap_or(-1);
                let snap = out.snapshot();
                let (stdout, stderr) = snapshot_strings(&snap);
                let tail = out.tail(240);
                let message = if tail.is_empty() {
                    format!("pid {pid} exited {code}")
                } else {
                    format!("pid {pid} exited {code} · {tail}")
                };
                emit_final(ctx, &label, &message, "failed");
                return json!({
                    "ok": false,
                    "error": "server_exited",
                    "port": port,
                    "pid": pid,
                    "exitCode": code,
                    "stdout": stdout,
                    "stderr": stderr,
                });
            }
            Ok(None) => {}
            Err(_) => {}
        }
        let owned = tree.pids();
        let listeners = listener_pids(port);
        if !listeners.is_empty() && listeners.iter().all(|pid| owned.contains(pid)) {
            if let Ok(Some(url)) = tokio::task::spawn_blocking(move || http_ready(port)).await {
                if let Err(reason) = (ctx.check)() {
                    emit_final(ctx, &label, &format!("pid {pid} cancelled"), "cancelled");
                    return json!({"ok":false, "error":reason, "cancelled":true, "pid":pid});
                }
                let listener_pid = listeners[0];
                if !listener_pids(port).contains(&listener_pid) {
                    continue;
                }
                guard.0.take();
                let tail = out.tail(240);
                let message = if tail.is_empty() {
                    format!("pid {pid} ready {url}")
                } else {
                    format!("pid {pid} ready {url} · {tail}")
                };
                emit_final(ctx, &label, &message, "completed");
                let server = ManagedServer {
                    project: spec.dir.clone(),
                    script: spec.script.clone(),
                    manager: spec.manager,
                    pid,
                    url: url.clone(),
                    started_at_ms: now_ms(),
                    tree,
                    child,
                    output: out,
                };
                registry().lock().unwrap().servers.insert(port, server);
                return json!({
                    "ok": true,
                    "verified": true,
                    "ready": true,
                    "port": port,
                    "url": url,
                    "pid": pid,
                    "listenerPid": listener_pid,
                    "project": spec.dir.to_string_lossy(),
                    "name": spec.name,
                    "manager": spec.manager,
                    "script": spec.script,
                });
            }
        }
        if Instant::now() >= deadline {
            tree.terminate();
            let _ = child.kill();
            let _ = child.wait();
            guard.0.take();
            for handle in readers {
                let _ = handle.join();
            }
            let snap = out.snapshot();
            let (stdout, stderr) = snapshot_strings(&snap);
            let tail = out.tail(240);
            let message = if tail.is_empty() {
                format!("pid {pid} start timeout")
            } else {
                format!("pid {pid} start timeout · {tail}")
            };
            emit_final(ctx, &label, &message, "failed");
            return json!({
                "ok": false,
                "error": "server_start_timeout",
                "timedOut": true,
                "port": port,
                "pid": pid,
                "stdout": stdout,
                "stderr": stderr,
            });
        }
        let gen = out.generation();
        if gen != last_gen && last_emit.elapsed() >= Duration::from_millis(250) {
            last_gen = gen;
            last_emit = Instant::now();
            let tail = out.tail(240);
            let message = if tail.is_empty() {
                format!("pid {pid} starting")
            } else {
                format!("pid {pid} · {tail}")
            };
            emit_running(ctx, &label, &message);
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn stop_server(args: &Value, ctx: &mut Ctx<'_>) -> Value {
    let port = match parse_port(args) {
        Ok(p) => p,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let removed = registry().lock().unwrap().servers.remove(&port);
    let server = match removed {
        Some(s) => s,
        None => {
            let occupied = !listener_pids(port).is_empty() || port_connectable(port);
            return json!({
                "ok": false,
                "error": "not_managed",
                "port": port,
                "portOccupied": occupied,
            });
        }
    };
    let pid = server.pid;
    let label = format!("stop_server: :{port}");
    emit_running(ctx, &label, &format!("pid {pid} stopping"));
    let tail = server.output.tail(240);
    drop(server);
    let mut released = false;
    for _ in 0..40 {
        if listener_pids(port).is_empty() {
            released = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let message = if tail.is_empty() {
        format!("pid {pid} stopped")
    } else {
        format!("pid {pid} stopped · {tail}")
    };
    emit_final(
        ctx,
        &label,
        &message,
        if released { "completed" } else { "failed" },
    );
    if released {
        json!({
            "ok": true,
            "verified": true,
            "stopped": true,
            "port": port,
            "pid": pid,
        })
    } else {
        json!({
            "ok": false,
            "error": "port_still_in_use",
            "port": port,
            "pid": pid,
        })
    }
}

fn status(args: &Value) -> Value {
    let port = match parse_port(args) {
        Ok(p) => p,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let mut reg = registry().lock().unwrap();
    let mut remove = false;
    let value = if let Some(server) = reg.servers.get_mut(&port) {
        let exit = server.child.try_wait().ok().flatten();
        let exit_code = exit.and_then(|s| s.code());
        let running = exit.is_none();
        let listeners = listener_pids(port);
        let owned = server.tree.pids();
        let listener_pid = listeners.iter().copied().find(|p| owned.contains(p));
        let tail = server.output.tail(240);
        if !running {
            remove = true;
        }
        let ready = running && listener_pid.is_some() && http_ready(port).is_some();
        json!({
            "ok": true,
            "managed": true,
            "running": running,
            "ready": ready,
            "port": port,
            "pid": server.pid,
            "listenerPid": listener_pid,
            "url": server.url,
            "project": server.project.to_string_lossy(),
            "manager": server.manager,
            "script": server.script,
            "exitCode": exit_code,
            "startedAtMs": server.started_at_ms,
            "output": tail,
        })
    } else {
        let listeners = listener_pids(port);
        let occupied = !listeners.is_empty() || port_connectable(port);
        json!({
            "ok": true,
            "managed": false,
            "running": false,
            "ready": false,
            "port": port,
            "portOccupied": occupied,
            "ownerPid": listeners.first().copied(),
        })
    };
    if remove {
        reg.servers.remove(&port);
    }
    value
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

    type Events = Arc<Mutex<Vec<(String, String, Option<String>)>>>;

    fn test_ctx(
        events: Events,
        cancelled: Arc<AtomicBool>,
    ) -> Ctx<'static> {
        Ctx {
            emit: Box::new(move |label, status, message| {
                events.lock().unwrap().push((
                    label.to_string(),
                    status.to_string(),
                    message.map(str::to_string),
                ));
            }),
            check: Box::new(move || {
                if cancelled.load(Ordering::SeqCst) {
                    Err("cancelled")
                } else {
                    Ok(())
                }
            }),
            terminal_owner: true,
        }
    }

    fn fresh_events() -> Events {
        Arc::new(Mutex::new(Vec::new()))
    }

    fn pid_alive(pid: u32) -> bool {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
        if handle.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = unsafe { GetExitCodeProcess(handle, &mut code) };
        unsafe {
            CloseHandle(handle);
        }
        ok != 0 && code == 259
    }

    fn free_port() -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        listener.local_addr().unwrap().port()
    }

    fn write_http_fixture(dir: &Path) {
        std::fs::write(
            dir.join("package.json"),
            r#"{"name":"tempo-http-fixture","private":true,"scripts":{"dev":"node server.js"}}"#,
        )
        .unwrap();
        std::fs::write(
            dir.join("server.js"),
            "const http=require('http');const port=Number(process.env.PORT||0);const host='127.0.0.1';const server=http.createServer((req,res)=>{res.writeHead(404,{'Content-Type':'text/plain'});res.end('not found');});server.listen(port,host,()=>{console.log('listening '+port);});process.on('SIGTERM',()=>server.close());\n",
        )
        .unwrap();
    }

    #[tokio::test]
    async fn shell_timeout_kills_hanging_tree_and_reports_failure() {
        let events = fresh_events();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut ctx = test_ctx(Arc::clone(&events), cancel);
        let res = run_shell(
            &json!({
                "action": "shell",
                "command": "Start-Sleep -Seconds 30",
                "shell": "powershell",
                "timeoutMs": 400
            }),
            &mut ctx,
        )
        .await;
        assert_eq!(res["ok"], json!(false));
        assert_eq!(res["error"], json!("timeout"));
        assert_eq!(res["timedOut"], json!(true));
        let pid = res["pid"].as_u64().unwrap() as u32;
        assert!(pid > 0);
        let events = events.lock().unwrap().clone();
        assert!(events.iter().any(|(_, status, msg)| {
            status == "running"
                && msg
                    .as_deref()
                    .is_some_and(|m| m.contains(&format!("pid {pid}")))
        }));
        assert!(events.iter().any(|(_, status, msg)| {
            status == "failed"
                && msg
                    .as_deref()
                    .is_some_and(|m| m.contains("timeout"))
        }));
        std::thread::sleep(Duration::from_millis(250));
        assert!(!pid_alive(pid));
    }

    #[tokio::test]
    async fn shell_cancel_kills_process_tree_and_reports_cancelled() {
        let events = fresh_events();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut ctx = test_ctx(Arc::clone(&events), Arc::clone(&cancel));
        let flag = Arc::clone(&cancel);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(250)).await;
            flag.store(true, Ordering::SeqCst);
        });
        let res = run_shell(
            &json!({
                "action": "os_shell",
                "command": "Write-Output 'child-start'; Start-Sleep -Seconds 30",
                "shell": "powershell"
            }),
            &mut ctx,
        )
        .await;
        assert_eq!(res["ok"], json!(false));
        assert_eq!(res["cancelled"], json!(true));
        assert_eq!(res["error"], json!("cancelled"));
        let pid = res["pid"].as_u64().unwrap() as u32;
        std::thread::sleep(Duration::from_millis(250));
        assert!(!pid_alive(pid));
        let events = events.lock().unwrap().clone();
        assert!(events.iter().any(|(_, _, msg)| {
            msg.as_deref()
                .is_some_and(|m| m.contains("cancelled") && m.contains(&format!("pid {pid}")))
        }));
    }

    #[tokio::test]
    async fn shell_drop_kills_hanging_process_tree() {
        let events = fresh_events();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut ctx = test_ctx(Arc::clone(&events), cancel);
        let task = tokio::spawn(async move {
            let args = json!({
                "action": "shell",
                "command": "Write-Output 'ready'; Start-Sleep -Seconds 30",
                "shell": "powershell"
            });
            run_shell(&args, &mut ctx).await
        });
        tokio::time::sleep(Duration::from_millis(700)).await;
        task.abort();
        let _ = task.await;
        let pid = {
            let ev = events.lock().unwrap();
            ev.iter().find_map(|(_, _, msg)| {
                let text = msg.as_deref()?;
                text.strip_prefix("pid ")
                    .and_then(|rest| rest.split_whitespace().next())
                    .and_then(|n| n.parse::<u32>().ok())
            })
        }
        .expect("initial running event with pid");
        std::thread::sleep(Duration::from_millis(250));
        assert!(!pid_alive(pid));
    }

    #[tokio::test]
    async fn catastrophic_command_rejected_before_spawn() {
        let events = fresh_events();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut ctx = test_ctx(events, cancel);
        let res = run_shell(
            &json!({
                "action": "shell",
                "command": "format c: /q",
                "shell": "cmd"
            }),
            &mut ctx,
        )
        .await;
        assert_eq!(res["ok"], json!(false));
        assert_eq!(res["error"], json!("catastrophic_command"));
    }

    #[tokio::test]
    async fn shell_captures_bounded_output_and_strips_control_chars_in_events() {
        let events = fresh_events();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut ctx = test_ctx(Arc::clone(&events), cancel);
        let res = run_shell(
            &json!({
                "action": "shell",
                "command": "Write-Output ('A' * 100000); Write-Output \"line1`nline2\"",
                "shell": "powershell",
                "timeoutMs": 20000
            }),
            &mut ctx,
        )
        .await;
        assert_eq!(res["ok"], json!(true));
        assert_eq!(res["stdoutTruncated"], json!(true));
        assert!(res["stdout"].as_str().unwrap().chars().count() <= 8000);
        let events = events.lock().unwrap().clone();
        for (_, _, msg) in events {
            if let Some(m) = msg {
                assert!(!m.contains('\n') && !m.contains('\r'));
            }
        }
    }

    #[tokio::test]
    async fn start_status_stop_http_project_and_rejects_occupied_port() {
        let dir = tempfile::tempdir().unwrap();
        write_http_fixture(dir.path());
        let port = free_port();
        let events = fresh_events();
        let cancel = Arc::new(AtomicBool::new(false));
        let mut ctx = test_ctx(Arc::clone(&events), cancel);
        let started = start_server(
            &json!({
                "action": "start_server",
                "cwd": dir.path().to_string_lossy(),
                "port": port,
                "timeoutMs": 20000
            }),
            &mut ctx,
        )
        .await;
        assert_eq!(started["ok"], json!(true), "start failed: {started}");
        assert_eq!(started["ready"], json!(true));
        assert_eq!(started["port"], json!(port));
        let pid = started["pid"].as_u64().unwrap() as u32;
        assert!(pid > 0);
        let url = started["url"].as_str().unwrap().to_string();
        assert!(url.contains(&port.to_string()));
        let ready = status(&json!({ "action": "status", "port": port }));
        assert_eq!(ready["managed"], json!(true));
        assert_eq!(ready["running"], json!(true));
        assert_eq!(ready["ready"], json!(true));
        assert_eq!(ready["pid"], json!(pid));
        let occupied_events = fresh_events();
        let cancel2 = Arc::new(AtomicBool::new(false));
        let mut ctx2 = test_ctx(occupied_events, cancel2);
        let occupied = start_server(
            &json!({
                "action": "start_server",
                "cwd": dir.path().to_string_lossy(),
                "port": port,
                "timeoutMs": 2000
            }),
            &mut ctx2,
        )
        .await;
        assert_eq!(occupied["ok"], json!(false));
        assert_eq!(occupied["error"], json!("port_already_managed"));
        let foreign_port = free_port();
        let listener = TcpListener::bind(("127.0.0.1", foreign_port)).unwrap();
        let foreign = start_server(
            &json!({
                "action": "start_server",
                "cwd": dir.path().to_string_lossy(),
                "port": foreign_port,
                "timeoutMs": 2000
            }),
            &mut ctx2,
        )
        .await;
        assert_eq!(foreign["ok"], json!(false));
        assert_eq!(foreign["error"], json!("port_in_use"));
        let foreign_stop = stop_server(
            &json!({ "action": "stop_server", "port": foreign_port }),
            &mut ctx2,
        );
        assert_eq!(foreign_stop["ok"], json!(false));
        assert_eq!(foreign_stop["error"], json!("not_managed"));
        drop(listener);
        assert!(TcpListener::bind(("127.0.0.1", foreign_port)).is_ok());
        let http = TcpStream::connect(("127.0.0.1", port));
        assert!(http.is_ok());
        let stopped = stop_server(&json!({ "action": "stop_server", "port": port }), &mut ctx);
        assert_eq!(stopped["ok"], json!(true), "stop failed: {stopped}");
        assert_eq!(stopped["stopped"], json!(true));
        assert_eq!(stopped["pid"], json!(pid));
        std::thread::sleep(Duration::from_millis(200));
        assert!(!pid_alive(pid));
        let after = status(&json!({ "action": "status", "port": port }));
        assert_eq!(after["managed"], json!(false));
        assert_eq!(after["portOccupied"], json!(false));
        let events = events.lock().unwrap().clone();
        assert!(events.iter().any(|(_, _, msg)| {
            msg.as_deref()
                .is_some_and(|m| m.contains(&format!("pid {pid}")) && m.contains("ready"))
        }));
    }

    #[tokio::test]
    async fn start_server_cancel_during_startup_kills_spawned_process() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("package.json"),
            r#"{"name":"tempo-hang-fixture","private":true,"scripts":{"dev":"node hang.js"}}"#,
        )
        .unwrap();
        std::fs::write(dir.path().join("hang.js"), "setTimeout(() => {}, 30000);\n").unwrap();
        let port = free_port();
        let events = fresh_events();
        let cancel = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&cancel);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            flag.store(true, Ordering::SeqCst);
        });
        let mut ctx = test_ctx(events, cancel);
        let res = start_server(
            &json!({
                "action": "start_server",
                "cwd": dir.path().to_string_lossy(),
                "port": port,
                "timeoutMs": 20000
            }),
            &mut ctx,
        )
        .await;
        assert_eq!(res["ok"], json!(false));
        assert_eq!(res["cancelled"], json!(true));
        assert_eq!(res["error"], json!("cancelled"));
        let pid = res["pid"].as_u64().unwrap() as u32;
        std::thread::sleep(Duration::from_millis(250));
        assert!(!pid_alive(pid));
        assert_eq!(
            status(&json!({ "action": "status", "port": port }))["managed"],
            json!(false)
        );
    }

    #[test]
    fn project_name_discovery_is_bounded_and_case_insensitive() {
        let root = tempfile::tempdir().unwrap();
        let project = root.path().join("MyDemoApp");
        std::fs::create_dir_all(project.join("src")).unwrap();
        std::fs::write(
            project.join("package.json"),
            r#"{"name":"mydemoapp","scripts":{"dev":"node -e \"console.log(1)\""}}"#,
        )
        .unwrap();
        let ignored = root.path().join("node_modules").join("MyDemoApp");
        std::fs::create_dir_all(&ignored).unwrap();
        std::fs::write(ignored.join("package.json"), "{}").unwrap();
        let found = discover_in_roots("mydemoapp", &[root.path().to_path_buf()]).unwrap();
        assert_eq!(
            found.canonicalize().unwrap(),
            project.canonicalize().unwrap()
        );
        assert_eq!(
            discover_in_roots("missing-project-xyz", &[root.path().to_path_buf()]).unwrap_err(),
            "project_not_found"
        );
    }

    #[test]
    fn start_server_rejects_invalid_cwd_and_unknown_script() {
        let dir = tempfile::tempdir().unwrap();
        write_http_fixture(dir.path());
        let spec = inspect_project(dir.path().to_path_buf(), Some("nope"));
        assert!(matches!(spec, Err(("script_not_found", _))));
        assert_eq!(
            resolve_project("relative\\path\\project").unwrap_err(),
            "cwd_must_be_absolute"
        );
        let port = free_port();
        assert_eq!(
            inspect_project(dir.path().to_path_buf(), None)
                .map(|s| s.script)
                .unwrap(),
            "dev"
        );
        assert!(port > 0);
    }
}
