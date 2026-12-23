use super::{input, inspect_foreground_uia};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::UpdateWindow;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetDlgItem,
    GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, IsWindow, LoadCursorW,
    PeekMessageW, PostQuitMessage, RegisterClassW, SetForegroundWindow, ShowWindow,
    TranslateMessage, UnregisterClassW, CS_HREDRAW, CS_VREDRAW, ES_AUTOHSCROLL, ES_READONLY,
    GUITHREADINFO, IDC_ARROW, MSG, PM_REMOVE, SW_SHOW, WM_DESTROY, WM_QUIT, WNDCLASSW, WS_BORDER,
    WS_CHILD, WS_OVERLAPPEDWINDOW, WS_TABSTOP, WS_VISIBLE,
};

const ID_UNNAMED: i32 = 101;
const ID_TARGET: i32 = 102;
const ID_READONLY: i32 = 103;
const READONLY_TEXT: &str = "readonly fixture";

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_DESTROY {
        unsafe { PostQuitMessage(0) };
        return 0;
    }
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

struct Fixture {
    hwnd: isize,
    stop: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

struct EditSpec<'a> {
    id: i32,
    text: &'a str,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    readonly: bool,
}

fn control(parent: HWND, hinst: *mut c_void, spec: EditSpec<'_>) {
    let class = wide("EDIT");
    let label = wide(spec.text);
    let mut style = WS_CHILD | WS_VISIBLE | WS_BORDER | WS_TABSTOP | ES_AUTOHSCROLL as u32;
    if spec.readonly {
        style |= ES_READONLY as u32;
    }
    unsafe {
        CreateWindowExW(
            0,
            class.as_ptr(),
            label.as_ptr(),
            style,
            spec.x,
            spec.y,
            spec.w,
            spec.h,
            parent,
            spec.id as usize as *mut c_void,
            hinst,
            std::ptr::null(),
        );
    }
}

fn start_fixture() -> Result<Fixture, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let thread_stop = Arc::clone(&stop);
    let (tx, rx) = mpsc::sync_channel::<Result<isize, String>>(1);
    let join = thread::Builder::new()
        .name("tempo-uia-fixture".into())
        .spawn(move || {
            let outcome = unsafe { run_fixture(&tx, &thread_stop) };
            if let Err(err) = outcome {
                let _ = tx.send(Err(err));
            }
        })
        .map_err(|e| format!("fixture_thread_spawn_failed: {e}"))?;
    match rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(hwnd)) => Ok(Fixture {
            hwnd,
            stop,
            join: Some(join),
        }),
        Ok(Err(err)) => {
            let _ = join.join();
            Err(err)
        }
        Err(_) => {
            stop.store(true, Ordering::Release);
            let _ = join.join();
            Err("fixture_window_timeout".into())
        }
    }
}

unsafe fn run_fixture(
    tx: &mpsc::SyncSender<Result<isize, String>>,
    stop: &AtomicBool,
) -> Result<(), String> {
    unsafe {
        let hinst = std::ptr::null_mut();
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let class_name = wide(&format!(
            "TempoUiaFixtureClass_{}_{}",
            std::process::id(),
            stamp
        ));
        let title = wide("TempoUiaFixture");
        let wc = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinst,
            hIcon: std::ptr::null_mut(),
            hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: class_name.as_ptr(),
        };
        if RegisterClassW(&wc) == 0 {
            return Err("fixture_register_class_failed".into());
        }
        let hwnd = CreateWindowExW(
            0,
            class_name.as_ptr(),
            title.as_ptr(),
            WS_OVERLAPPEDWINDOW | WS_VISIBLE,
            200,
            200,
            560,
            380,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            hinst,
            std::ptr::null(),
        );
        if hwnd.is_null() {
            let _ = UnregisterClassW(class_name.as_ptr(), hinst);
            return Err("fixture_create_window_failed".into());
        }
        control(
            hwnd,
            hinst,
            EditSpec {
                id: ID_UNNAMED,
                text: "",
                x: 24,
                y: 24,
                w: 300,
                h: 28,
                readonly: false,
            },
        );
        control(
            hwnd,
            hinst,
            EditSpec {
                id: ID_TARGET,
                text: "",
                x: 24,
                y: 72,
                w: 300,
                h: 28,
                readonly: false,
            },
        );
        control(
            hwnd,
            hinst,
            EditSpec {
                id: ID_READONLY,
                text: READONLY_TEXT,
                x: 24,
                y: 120,
                w: 300,
                h: 28,
                readonly: true,
            },
        );
        ShowWindow(hwnd, SW_SHOW);
        UpdateWindow(hwnd);
        SetForegroundWindow(hwnd);
        let first = GetDlgItem(hwnd, ID_UNNAMED);
        if !first.is_null() {
            SetFocus(first);
            let mut pump: MSG = std::mem::zeroed();
            while PeekMessageW(&mut pump, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                TranslateMessage(&pump);
                DispatchMessageW(&pump);
            }
        }
        if tx.send(Ok(hwnd as isize)).is_err() {
            DestroyWindow(hwnd);
            let _ = UnregisterClassW(class_name.as_ptr(), hinst);
            return Ok(());
        }
        let mut running = true;
        let mut msg: MSG = std::mem::zeroed();
        while running && !stop.load(Ordering::Acquire) {
            while PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) != 0 {
                if msg.message == WM_QUIT {
                    running = false;
                    break;
                }
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            thread::sleep(Duration::from_millis(5));
        }
        if IsWindow(hwnd) != 0 {
            DestroyWindow(hwnd);
        }
        let _ = UnregisterClassW(class_name.as_ptr(), hinst);
        Ok(())
    }
}

fn wait_for_foreground(hwnd: HWND, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if unsafe { GetForegroundWindow() } == hwnd {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        unsafe { SetForegroundWindow(hwnd) };
        thread::sleep(Duration::from_millis(20));
    }
}

fn focused_hwnd(hwnd: HWND) -> Option<HWND> {
    unsafe {
        let tid = GetWindowThreadProcessId(hwnd, std::ptr::null_mut());
        let mut info: GUITHREADINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
        if GetGUIThreadInfo(tid, &mut info) == 0 {
            return None;
        }
        Some(info.hwndFocus)
    }
}

#[tokio::test]
#[ignore = "desktop smoke: owns a native Win32 window and drives UIA focus"]
async fn windows_native_field_smoke() {
    let fixture = start_fixture().expect("fixture window");
    let hwnd = fixture.hwnd as HWND;
    assert!(
        wait_for_foreground(hwnd, Duration::from_secs(3)),
        "fixture window never became foreground"
    );

    let deadline = Instant::now() + Duration::from_secs(3);
    let snap = loop {
        let snap = inspect_foreground_uia(None, None).expect("uia snapshot");
        let all_present = [ID_UNNAMED, ID_TARGET, ID_READONLY].iter().all(|id| {
            snap.controls
                .iter()
                .any(|c| c.control_type == "Edit" && c.automation_id == id.to_string())
        });
        if all_present || Instant::now() >= deadline {
            break snap;
        }
        thread::sleep(Duration::from_millis(100));
    };

    let find = |id: i32| {
        snap.controls
            .iter()
            .find(|c| c.control_type == "Edit" && c.automation_id == id.to_string())
            .unwrap_or_else(|| panic!("Edit control id:{id} not discovered in snapshot"))
    };

    let unnamed = find(ID_UNNAMED);
    assert!(unnamed.name.is_empty(), "unnamed edit must have empty Name");
    assert!(unnamed.is_editable, "unnamed edit must be editable");
    let readonly = find(ID_READONLY);
    assert_eq!(
        readonly.value.as_deref(),
        Some(READONLY_TEXT),
        "readonly edit must be discovered with its value"
    );
    let target = find(ID_TARGET);
    assert_eq!(target.automation_id, ID_TARGET.to_string());

    let expected_hwnd = unsafe { GetDlgItem(hwnd, ID_TARGET) };
    assert!(!expected_hwnd.is_null(), "target HWND missing");

    assert!(!readonly.is_editable);
    let focused =
        input::fixture_fill(fixture.hwnd, &format!("id:{ID_TARGET}"), "Проверка 123").unwrap();
    let after = inspect_foreground_uia(None, None).unwrap();
    let value = |id: i32| {
        after
            .controls
            .iter()
            .find(|c| c.automation_id == id.to_string())
            .unwrap()
            .value
            .as_deref()
    };
    assert_eq!(value(ID_TARGET), Some("Проверка 123"));
    assert_eq!(value(ID_UNNAMED), None);
    assert_eq!(value(ID_READONLY), Some(READONLY_TEXT));
    assert_eq!(
        focused["automationId"],
        ID_TARGET.to_string(),
        "focus resolved wrong control"
    );
    assert!(
        focused["hasKeyboardFocus"] == true && focused["verified"] == true,
        "UIA did not report keyboard focus on target"
    );

    let focus_deadline = Instant::now() + Duration::from_secs(1);
    loop {
        let current = focused_hwnd(hwnd);
        if current == Some(expected_hwnd) {
            break;
        }
        assert!(
            Instant::now() < focus_deadline,
            "OS focus not on target edit: got {current:?}, expected {expected_hwnd:?}"
        );
        thread::sleep(Duration::from_millis(10));
    }
    let other = unsafe { GetDlgItem(hwnd, ID_UNNAMED) };
    assert_ne!(
        focused_hwnd(hwnd),
        Some(other),
        "first edit unexpectedly retains focus"
    );
}
