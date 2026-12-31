//! Visual privacy engine: occlusion-aware password-manager pixel blackout and
//! PID+creation-time process identity binding.
//!
//! Ported from Freefall `clients/core/src/privacy.rs` + `clients/windows/src/win/probe.rs`.
//! Before any captured RGBA monitor frame is JPEG-encoded or passed to OCR/VLMs,
//! every visible non-occluded portion of a password manager or Windows Credential
//! Manager window is zeroed to solid black. Re-probing before AND after capture
//! closes the TOCTOU window where a vault opens mid-grab.

use super::vision::MonitorRect;

/// Desktop password manager executable basenames (lowercased, without `.exe`).
pub const PASSWORD_MANAGER_EXES: &[&str] = &[
    "1password",
    "1password7",
    "1password-browser-support",
    "bitwarden",
    "keepassxc",
    "keepass",
    "dashlane",
    "lastpass",
    "proton pass",
    "protonpass",
    "nordpass",
    "enpass",
    "roboform",
    "keeperpasswordmanager",
    "credentialuibroker",
    "consent",
];

/// Explorer / Windows shell titles that expose stored credentials.
pub const CREDENTIAL_WINDOW_TITLES: &[&str] = &[
    "credential manager",
    "диспетчер учетных данных",
    "диспетчер учётных данных",
    "windows security",
    "безопасность windows",
];

/// Process instance binding immune to Windows PID reuse (`pid` + `FILETIME` creation ticks).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct TargetBinding {
    pub pid: u32,
    pub start_time: u64,
}

/// Top-level window metadata used for occlusion-aware privacy blackout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrivacyWindow {
    pub hwnd: isize,
    pub pid: u32,
    pub exe_name: String,
    pub title: String,
    /// `[left, top, right, bottom]` in physical screen pixels.
    pub bounds: [i32; 4],
    /// Layered/click-through windows cannot be trusted to hide a vault behind them.
    pub see_through: bool,
    /// Windows excluded from capture (`GetWindowDisplayAffinity != 0`) cannot cover a vault.
    pub excluded_from_capture: bool,
}

impl PrivacyWindow {
    pub fn width(&self) -> i32 {
        self.bounds[2] - self.bounds[0]
    }
    pub fn height(&self) -> i32 {
        self.bounds[3] - self.bounds[1]
    }
    pub fn is_non_empty(&self) -> bool {
        self.width() > 0 && self.height() > 0
    }
}

/// Returns true if `(exe_name, title)` represents a password manager or OS credential UI.
pub fn is_password_manager(exe_name: &str, title: &str) -> bool {
    let base = exe_name
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(exe_name)
        .trim()
        .to_ascii_lowercase();
    let stem = base.strip_suffix(".exe").unwrap_or(&base);
    if PASSWORD_MANAGER_EXES.contains(&stem) {
        return true;
    }
    let t = title.trim().to_lowercase();
    if t.is_empty() {
        return false;
    }
    if matches!(stem, "explorer" | "applicationframehost" | "control" | "rundll32")
        && CREDENTIAL_WINDOW_TITLES.iter().any(|c| t == *c || t.starts_with(c))
    {
        return true;
    }
    // Catch localized or versioned vault windows regardless of helper exe name
    t.contains("1password")
        || t.contains("bitwarden")
        || t.contains("keepassxc")
        || t.contains("proton pass")
}

/// Subtracts an opaque `cover` rectangle `[l, t, r, b]` from `rect`, returning
/// up to 4 remaining visible sub-rectangles.
pub fn subtract_rect(rect: [i32; 4], cover: [i32; 4]) -> Vec<[i32; 4]> {
    let [rl, rt, rr, rb] = rect;
    let [cl, ct, cr, cb] = cover;
    let il = rl.max(cl);
    let it = rt.max(ct);
    let ir = rr.min(cr);
    let ib = rb.min(cb);
    if il >= ir || it >= ib {
        return vec![rect];
    }
    let mut out = Vec::with_capacity(4);
    // Top strip
    if rt < it {
        out.push([rl, rt, rr, it]);
    }
    // Bottom strip
    if ib < rb {
        out.push([rl, ib, rr, rb]);
    }
    // Left strip between top & bottom
    if rl < il {
        out.push([rl, it, il, ib]);
    }
    // Right strip between top & bottom
    if ir < rr {
        out.push([ir, it, rr, ib]);
    }
    out
}

/// Given top-level on-screen windows in front-to-back Z-order, returns all
/// visible (non-occluded) screen rectangles `[l, t, r, b]` belonging to password
/// managers or OS credential prompts.
pub fn visible_vault_rects(windows: &[PrivacyWindow]) -> Vec<[i32; 4]> {
    let mut covers: Vec<[i32; 4]> = Vec::new();
    let mut hidden: Vec<[i32; 4]> = Vec::new();

    for w in windows {
        if !w.is_non_empty() {
            continue;
        }
        if is_password_manager(&w.exe_name, &w.title) {
            let mut pieces = vec![w.bounds];
            for &cov in &covers {
                let mut next = Vec::new();
                for p in pieces {
                    next.extend(subtract_rect(p, cov));
                }
                pieces = next;
                if pieces.is_empty() {
                    break;
                }
            }
            hidden.extend(pieces);
        }
        // Only opaque windows that actually appear in screen captures can occlude vaults behind them.
        if !w.see_through && !w.excluded_from_capture {
            covers.push(w.bounds);
        }
    }

    hidden
}

/// Unions vault rectangles collected before and after frame capture (defeating
/// TOCTOU where a password manager appears or moves during the grab).
pub fn merge_vault_rects(before: &[[i32; 4]], after: &[[i32; 4]]) -> Vec<[i32; 4]> {
    let mut out = Vec::with_capacity(before.len() + after.len());
    out.extend_from_slice(before);
    for &r in after {
        if !out.contains(&r) {
            out.push(r);
        }
    }
    out
}

/// Blacks out every `[left, top, right, bottom]` physical-screen rectangle in
/// `hide_rects` on `rgba` (in-place, solid opaque black `[0, 0, 0, 255]`) mapped
/// through `mon`. Uses outward rounding so boundary pixels never leak.
/// Returns the number of rectangles that overlapped the frame.
pub fn black_out_rgba(
    rgba: &mut image::RgbaImage,
    mon: &MonitorRect,
    hide_rects: &[[i32; 4]],
) -> usize {
    if hide_rects.is_empty() || mon.w == 0 || mon.h == 0 {
        return 0;
    }
    let img_w = rgba.width() as i32;
    let img_h = rgba.height() as i32;
    if img_w <= 0 || img_h <= 0 {
        return 0;
    }
    let scale_x = img_w as f64 / mon.w as f64;
    let scale_y = img_h as f64 / mon.h as f64;
    let raw = rgba.as_mut();
    let stride = img_w as usize * 4;
    let mut applied = 0usize;

    for &[l, t, r, b] in hide_rects {
        if r <= l || b <= t {
            continue;
        }
        // Outward rounding (floor on min, ceil on max) so no 1px edge bleeds through.
        let x0 = (((l - mon.x) as f64) * scale_x).floor() as i32;
        let y0 = (((t - mon.y) as f64) * scale_y).floor() as i32;
        let x1 = (((r - mon.x) as f64) * scale_x).ceil() as i32;
        let y1 = (((b - mon.y) as f64) * scale_y).ceil() as i32;

        let cx0 = x0.clamp(0, img_w);
        let cy0 = y0.clamp(0, img_h);
        let cx1 = x1.clamp(0, img_w);
        let cy1 = y1.clamp(0, img_h);
        if cx1 <= cx0 || cy1 <= cy0 {
            continue;
        }
        applied += 1;
        for y in cy0..cy1 {
            let row_start = y as usize * stride;
            for x in cx0..cx1 {
                let idx = row_start + x as usize * 4;
                raw[idx] = 0;
                raw[idx + 1] = 0;
                raw[idx + 2] = 0;
                raw[idx + 3] = 255;
            }
        }
    }
    applied
}

/// Masks `rgba` to ONLY the given `allowed_rects` (used for app-scoped Private
/// capture): every pixel outside `allowed_rects` becomes solid black.
pub fn mask_to_allowed_rects(
    rgba: &mut image::RgbaImage,
    mon: &MonitorRect,
    allowed_rects: &[[i32; 4]],
) {
    if mon.w == 0 || mon.h == 0 {
        return;
    }
    let img_w = rgba.width() as i32;
    let img_h = rgba.height() as i32;
    if img_w <= 0 || img_h <= 0 {
        return;
    }
    let scale_x = img_w as f64 / mon.w as f64;
    let scale_y = img_h as f64 / mon.h as f64;
    let mapped: Vec<[i32; 4]> = allowed_rects
        .iter()
        .filter_map(|&[l, t, r, b]| {
            if r <= l || b <= t {
                return None;
            }
            let x0 = (((l - mon.x) as f64) * scale_x).floor() as i32;
            let y0 = (((t - mon.y) as f64) * scale_y).floor() as i32;
            let x1 = (((r - mon.x) as f64) * scale_x).ceil() as i32;
            let y1 = (((b - mon.y) as f64) * scale_y).ceil() as i32;
            let cx0 = x0.clamp(0, img_w);
            let cy0 = y0.clamp(0, img_h);
            let cx1 = x1.clamp(0, img_w);
            let cy1 = y1.clamp(0, img_h);
            (cx1 > cx0 && cy1 > cy0).then_some([cx0, cy0, cx1, cy1])
        })
        .collect();

    let raw = rgba.as_mut();
    let stride = img_w as usize * 4;
    for y in 0..img_h {
        let row_start = y as usize * stride;
        for x in 0..img_w {
            let keep = mapped
                .iter()
                .any(|&[x0, y0, x1, y1]| x >= x0 && x < x1 && y >= y0 && y < y1);
            if !keep {
                let idx = row_start + x as usize * 4;
                raw[idx] = 0;
                raw[idx + 1] = 0;
                raw[idx + 2] = 0;
                raw[idx + 3] = 255;
            }
        }
    }
}

/// Returns the creation `FILETIME` ticks of a live Windows process, or `None` if
/// exited / unreachable. Immune to Windows PID reuse.
#[cfg(windows)]
pub fn process_start_time(pid: u32) -> Option<u64> {
    use windows_sys::Win32::Foundation::{CloseHandle, FILETIME, WAIT_TIMEOUT};
    use windows_sys::Win32::System::Threading::{
        GetProcessTimes, OpenProcess, WaitForSingleObject, PROCESS_QUERY_LIMITED_INFORMATION,
        PROCESS_SYNCHRONIZE,
    };
    if pid == 0 {
        return None;
    }
    unsafe {
        let h = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        );
        if h.is_null() {
            return None;
        }
        let alive = WaitForSingleObject(h, 0) == WAIT_TIMEOUT;
        let mut created = FILETIME {
            dwLowDateTime: 0,
            dwHighDateTime: 0,
        };
        let mut exited = created;
        let mut kernel = created;
        let mut user = created;
        let ok = alive && GetProcessTimes(h, &mut created, &mut exited, &mut kernel, &mut user) != 0;
        let _ = CloseHandle(h);
        if !ok {
            return None;
        }
        let ticks = ((created.dwHighDateTime as u64) << 32) | (created.dwLowDateTime as u64);
        (ticks != 0).then_some(ticks)
    }
}

#[cfg(not(windows))]
pub fn process_start_time(_pid: u32) -> Option<u64> {
    None
}

/// Binds a running process by `(pid, start_time)`.
pub fn bind_process(pid: u32) -> Option<TargetBinding> {
    process_start_time(pid).map(|start_time| TargetBinding { pid, start_time })
}

/// Probes all visible, non-cloaked, non-minimized top-level windows on Windows
/// in Z-order and returns the visible (non-occluded) vault rectangles to black out.
#[cfg(windows)]
pub fn probe_visible_vault_rects() -> Vec<[i32; 4]> {
    use std::collections::HashMap;
    use windows_sys::Win32::Foundation::{BOOL, CloseHandle, HWND, LPARAM, RECT};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowDisplayAffinity, GetWindowLongPtrW, GetWindowRect, GetWindowTextW,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_LAYERED,
        WS_EX_TRANSPARENT,
    };

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: HWND,
            dwattribute: u32,
            pvattribute: *mut core::ffi::c_void,
            cbattribute: u32,
        ) -> i32;
    }
    const DWMWA_EXTENDED_FRAME_BOUNDS: u32 = 9;
    const DWMWA_CLOAKED: u32 = 14;

    unsafe extern "system" fn collect(h: HWND, lparam: LPARAM) -> BOOL {
        let out = &mut *(lparam as *mut Vec<HWND>);
        out.push(h);
        1
    }

    let mut hwnds: Vec<HWND> = Vec::new();
    unsafe {
        EnumWindows(Some(collect), (&mut hwnds as *mut Vec<HWND>) as LPARAM);
    }

    let mut exe_cache: HashMap<u32, String> = HashMap::new();
    let mut windows = Vec::with_capacity(hwnds.len());

    for h in hwnds {
        unsafe {
            if IsWindowVisible(h) == 0 || IsIconic(h) != 0 {
                continue;
            }
            let mut cloaked: u32 = 0;
            let hr_c = DwmGetWindowAttribute(
                h,
                DWMWA_CLOAKED,
                (&mut cloaked as *mut u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
            if hr_c == 0 && cloaked != 0 {
                continue;
            }
            let mut r = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            let hr_b = DwmGetWindowAttribute(
                h,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                (&mut r as *mut RECT).cast(),
                std::mem::size_of::<RECT>() as u32,
            );
            if hr_b != 0 || r.right <= r.left || r.bottom <= r.top {
                if GetWindowRect(h, &mut r) == 0 || r.right <= r.left || r.bottom <= r.top {
                    continue;
                }
            }

            let mut pid = 0u32;
            GetWindowThreadProcessId(h, &mut pid);
            let exe_name = exe_cache
                .entry(pid)
                .or_insert_with(|| {
                    if pid == 0 {
                        return String::new();
                    }
                    let ph = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                    if ph.is_null() {
                        return String::new();
                    }
                    let mut buf = [0u16; 512];
                    let mut len = buf.len() as u32;
                    let ok = QueryFullProcessImageNameW(ph, 0, buf.as_mut_ptr(), &mut len) != 0;
                    let _ = CloseHandle(ph);
                    if ok {
                        String::from_utf16_lossy(&buf[..len as usize])
                    } else {
                        String::new()
                    }
                })
                .clone();

            let mut title_buf = [0u16; 256];
            let tlen = GetWindowTextW(h, title_buf.as_mut_ptr(), title_buf.len() as i32);
            let title = String::from_utf16_lossy(&title_buf[..tlen.max(0) as usize]);

            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
            let see_through = (ex & (WS_EX_LAYERED | WS_EX_TRANSPARENT)) != 0;
            let mut affinity = 0u32;
            let excluded_from_capture =
                GetWindowDisplayAffinity(h, &mut affinity) == 0 || affinity != 0;

            windows.push(PrivacyWindow {
                hwnd: h as isize,
                pid,
                exe_name,
                title,
                bounds: [r.left, r.top, r.right, r.bottom],
                see_through,
                excluded_from_capture,
            });
        }
    }

    visible_vault_rects(&windows)
}

#[cfg(not(windows))]
pub fn probe_visible_vault_rects() -> Vec<[i32; 4]> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn win(exe: &str, title: &str, bounds: [i32; 4]) -> PrivacyWindow {
        PrivacyWindow {
            hwnd: 1,
            pid: 100,
            exe_name: exe.into(),
            title: title.into(),
            bounds,
            see_through: false,
            excluded_from_capture: false,
        }
    }

    #[test]
    fn detects_password_managers_and_credential_manager() {
        assert!(is_password_manager(r"C:\Apps\1Password.exe", "Personal Vault"));
        assert!(is_password_manager("Bitwarden.exe", "Bitwarden"));
        assert!(is_password_manager("KeePassXC.exe", "db.kdbx"));
        assert!(is_password_manager("CredentialUIBroker.exe", "Windows Security"));
        assert!(is_password_manager("explorer.exe", "Credential Manager"));
        assert!(is_password_manager("explorer.exe", "Диспетчер учетных данных"));
        assert!(!is_password_manager("explorer.exe", "Downloads"));
        assert!(!is_password_manager("notepad.exe", "notes.txt"));
    }

    #[test]
    fn occlusion_subtracts_opaque_front_window_but_not_see_through_or_excluded() {
        let vault = win("Bitwarden.exe", "Bitwarden", [100, 100, 500, 500]);
        let opaque_front = win("chrome.exe", "Docs", [100, 100, 300, 500]);
        let mut excluded_front = win("tempo.exe", "HUD", [300, 100, 500, 500]);
        excluded_front.excluded_from_capture = true;

        let rects = visible_vault_rects(&[excluded_front, opaque_front, vault]);
        // Only the right half (300..500) remains visible; excluded HUD never covers it.
        assert_eq!(rects, vec![[300, 100, 500, 500]]);
    }

    #[test]
    fn black_out_rgba_zeros_vault_region_and_leaves_neighbors_intact() {
        let mut img = image::RgbaImage::from_pixel(100, 100, image::Rgba([200, 150, 100, 255]));
        let mon = MonitorRect {
            x: 0,
            y: 0,
            w: 100,
            h: 100,
            scale: 1.0,
        };
        let n = black_out_rgba(&mut img, &mon, &[[10, 10, 30, 30]]);
        assert_eq!(n, 1);
        assert_eq!(*img.get_pixel(15, 15), image::Rgba([0, 0, 0, 255]));
        assert_eq!(*img.get_pixel(5, 5), image::Rgba([200, 150, 100, 255]));
        assert_eq!(*img.get_pixel(35, 35), image::Rgba([200, 150, 100, 255]));
    }
}
