//! Zero-stall pre-click window/child layout freshness guard (`stale_target`).
//!
//! Ported from Freefall Windows `clients/windows/src/layout.rs` + `win/input.rs::layout_now`.
//! Uses pure non-blocking Win32 reads (`EnumWindows`, `EnumChildWindows`, `IsWindowVisible`,
//! `GetAncestor`, `GetWindowRect`, `GWL_EXSTYLE`) — zero window messages and zero UIA calls,
//! so a hung app can never stall verification.

use std::collections::VecDeque;
use std::sync::Arc;

/// Past this many child windows in one snapshot it is not kept whole, and a
/// check against it fails closed.
pub const MAX_CHILDREN: usize = 20_000;

/// Error code returned when the window or child control under a planned click
/// point changed between frame capture and click delivery.
pub const STALE_TARGET: &str = "stale_target";

/// One window as the layout snapshot keeps it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LayoutWin {
    pub hwnd: isize,
    /// `GetAncestor(GA_PARENT)` for a child window; `0` for a top-level window.
    pub parent: isize,
    pub pid: u32,
    /// `[left, top, right, bottom]` in physical pixels.
    pub rect: [i32; 4],
    /// Top-level window mouse input passes through (`WS_EX_LAYERED | WS_EX_TRANSPARENT`).
    pub click_through: bool,
}

impl LayoutWin {
    pub fn contains(&self, x: i32, y: i32) -> bool {
        let [l, t, r, b] = self.rect;
        x >= l && x < r && y >= t && y < b
    }
}

/// The windows on screen at one moment.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WindowLayout {
    /// On-screen top-level windows (visible, not cloaked, not minimized), topmost first.
    pub tops: Vec<LayoutWin>,
    /// Visible child windows in z-order (topmost first).
    pub children: Vec<LayoutWin>,
    /// True when every child window was read (`<= MAX_CHILDREN`).
    pub complete: bool,
}

/// What a click at a point would land on: topmost clickable top-level window
/// and deepest visible child under it.
pub type LayoutUnder = Option<(LayoutWin, Option<LayoutWin>)>;

impl WindowLayout {
    pub fn new(tops: Vec<LayoutWin>, mut children: Vec<LayoutWin>) -> Self {
        let complete = children.len() <= MAX_CHILDREN;
        children.truncate(MAX_CHILDREN);
        Self {
            tops,
            children,
            complete,
        }
    }

    /// Walks top-level windows front-to-back, then deepest visible child at `(x, y)`.
    pub fn under(&self, x: i32, y: i32) -> LayoutUnder {
        let top = *self
            .tops
            .iter()
            .find(|w| !w.click_through && w.contains(x, y))?;
        let mut control = None;
        let mut at = top.hwnd;
        for _ in 0..=self.children.len() {
            match self
                .children
                .iter()
                .find(|c| c.parent == at && c.contains(x, y))
            {
                Some(c) => {
                    control = Some(*c);
                    at = c.hwnd;
                }
                None => break,
            }
        }
        Some((top, control))
    }
}

/// Verifies every physical `(x, y)` click/drag point lands on the same top-level
/// window and deepest child control in `now` as in `then`. Fails closed if either
/// snapshot was truncated.
pub fn same_under_points(
    then: &WindowLayout,
    now: &WindowLayout,
    points: &[(i32, i32)],
) -> Result<(), &'static str> {
    if points.is_empty() {
        return Ok(());
    }
    if !then.complete || !now.complete {
        return Err(STALE_TARGET);
    }
    for &(x, y) in points {
        if then.under(x, y) != now.under(x, y) {
            return Err(STALE_TARGET);
        }
    }
    Ok(())
}

/// Bounded history of frame layouts keyed by frame sequence number.
/// Consecutive identical layouts share a single `Arc<WindowLayout>`.
#[derive(Debug, Default)]
pub struct FrameLayoutHistory {
    kept: VecDeque<(u64, Arc<WindowLayout>)>,
    max_entries: usize,
}

impl FrameLayoutHistory {
    pub fn new(max_entries: usize) -> Self {
        Self {
            kept: VecDeque::new(),
            max_entries: max_entries.max(1),
        }
    }

    pub fn record(&mut self, seq: u64, layout: WindowLayout) {
        let shared = match self.kept.back() {
            Some((_, last)) if **last == layout => Arc::clone(last),
            _ => Arc::new(layout),
        };
        self.kept.push_back((seq, shared));
        while self.kept.len() > self.max_entries {
            self.kept.pop_front();
        }
    }

    pub fn latest(&self) -> Option<Arc<WindowLayout>> {
        self.kept.back().map(|(_, l)| Arc::clone(l))
    }

    pub fn check_against_latest(
        &self,
        points: &[(i32, i32)],
        dragging: bool,
        now: impl FnOnce() -> WindowLayout,
    ) -> Result<(), &'static str> {
        if dragging || points.is_empty() {
            return Ok(());
        }
        let Some((_, then)) = self.kept.back() else {
            return Ok(());
        };
        same_under_points(then, &now(), points)
    }
}

/// Captures the current on-screen window + child layout using pure non-blocking Win32 reads.
#[cfg(windows)]
pub fn capture_layout_now() -> WindowLayout {
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumChildWindows, EnumWindows, GetAncestor, GetWindowLongPtrW, GetWindowRect,
        GetWindowThreadProcessId, IsIconic, IsWindowVisible, GA_PARENT, GWL_EXSTYLE,
        WS_EX_LAYERED, WS_EX_TRANSPARENT,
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

    unsafe extern "system" fn collect_hwnd(h: HWND, lparam: LPARAM) -> BOOL {
        let out = &mut *(lparam as *mut Vec<HWND>);
        out.push(h);
        1
    }

    let own_pid = std::process::id();
    let mut top_hwnds: Vec<HWND> = Vec::new();
    unsafe {
        EnumWindows(Some(collect_hwnd), (&mut top_hwnds as *mut Vec<HWND>) as LPARAM);
    }

    let mut tops = Vec::with_capacity(top_hwnds.len());
    let mut children = Vec::new();

    for h in top_hwnds {
        unsafe {
            if IsWindowVisible(h) == 0 || IsIconic(h) != 0 {
                continue;
            }
            let mut cloaked: u32 = 0;
            let hr_cloak = DwmGetWindowAttribute(
                h,
                DWMWA_CLOAKED,
                (&mut cloaked as *mut u32).cast(),
                std::mem::size_of::<u32>() as u32,
            );
            if hr_cloak == 0 && cloaked != 0 {
                continue;
            }
            let mut r = RECT {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            };
            let hr_bounds = DwmGetWindowAttribute(
                h,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                (&mut r as *mut RECT).cast(),
                std::mem::size_of::<RECT>() as u32,
            );
            if hr_bounds != 0 || r.right <= r.left || r.bottom <= r.top {
                if GetWindowRect(h, &mut r) == 0 || r.right <= r.left || r.bottom <= r.top {
                    continue;
                }
            }

            let mut pid = 0u32;
            GetWindowThreadProcessId(h, &mut pid);
            let ex = GetWindowLongPtrW(h, GWL_EXSTYLE) as u32;
            // Tempo's own HUD/annotate overlays are click-through or self-owned;
            // treat layered+transparent windows as click-through so they never mask targets.
            let click_through = ((ex & WS_EX_LAYERED) != 0 && (ex & WS_EX_TRANSPARENT) != 0)
                || (pid == own_pid && (ex & WS_EX_TRANSPARENT) != 0);

            tops.push(LayoutWin {
                hwnd: h as isize,
                parent: 0,
                pid,
                rect: [r.left, r.top, r.right, r.bottom],
                click_through,
            });

            if click_through || children.len() > MAX_CHILDREN {
                continue;
            }

            let mut child_hwnds: Vec<HWND> = Vec::new();
            EnumChildWindows(
                h,
                Some(collect_hwnd),
                (&mut child_hwnds as *mut Vec<HWND>) as LPARAM,
            );
            for c in child_hwnds {
                if IsWindowVisible(c) == 0 {
                    continue;
                }
                let mut cr = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                if GetWindowRect(c, &mut cr) == 0 || cr.right <= cr.left || cr.bottom <= cr.top {
                    continue;
                }
                let parent = GetAncestor(c, GA_PARENT);
                let mut cpid = 0u32;
                GetWindowThreadProcessId(c, &mut cpid);
                children.push(LayoutWin {
                    hwnd: c as isize,
                    parent: parent as isize,
                    pid: cpid,
                    rect: [cr.left, cr.top, cr.right, cr.bottom],
                    click_through: false,
                });
                if children.len() > MAX_CHILDREN {
                    break;
                }
            }
        }
    }

    WindowLayout::new(tops, children)
}

#[cfg(not(windows))]
pub fn capture_layout_now() -> WindowLayout {
    WindowLayout::new(Vec::new(), Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn top(hwnd: isize, rect: [i32; 4]) -> LayoutWin {
        LayoutWin {
            hwnd,
            parent: 0,
            pid: hwnd as u32 * 10,
            rect,
            click_through: false,
        }
    }

    fn child(hwnd: isize, parent: isize, rect: [i32; 4]) -> LayoutWin {
        LayoutWin {
            parent,
            ..top(hwnd, rect)
        }
    }

    fn sample_desktop() -> WindowLayout {
        WindowLayout::new(
            vec![top(1, [100, 100, 500, 400]), top(2, [0, 0, 1920, 1080])],
            vec![
                child(11, 1, [120, 120, 220, 150]),
                child(21, 2, [0, 80, 1920, 1080]),
            ],
        )
    }

    #[test]
    fn resolves_topmost_and_deepest_child() {
        let d = sample_desktop();
        assert_eq!(
            d.under(130, 130).map(|(t, c)| (t.hwnd, c.map(|w| w.hwnd))),
            Some((1, Some(11)))
        );
        assert_eq!(
            d.under(300, 300).map(|(t, c)| (t.hwnd, c.map(|w| w.hwnd))),
            Some((1, None))
        );
        assert_eq!(
            d.under(800, 600).map(|(t, c)| (t.hwnd, c.map(|w| w.hwnd))),
            Some((2, Some(21)))
        );
    }

    #[test]
    fn click_through_overlay_is_transparent_to_hit_test() {
        let mut d = sample_desktop();
        d.tops.insert(
            0,
            LayoutWin {
                hwnd: 99,
                parent: 0,
                pid: 999,
                rect: [0, 0, 1920, 1080],
                click_through: true,
            },
        );
        assert_eq!(d.under(130, 130).map(|(t, _)| t.hwnd), Some(1));
    }

    #[test]
    fn popup_toast_or_resize_triggers_stale_target() {
        let then = sample_desktop();
        assert_eq!(same_under_points(&then, &sample_desktop(), &[(130, 130)]), Ok(()));

        // Popup toast appears over (130, 130)
        let mut with_popup = sample_desktop();
        with_popup.tops.insert(0, top(55, [80, 80, 300, 200]));
        assert_eq!(
            same_under_points(&then, &with_popup, &[(130, 130)]),
            Err(STALE_TARGET)
        );
        // Point outside the popup is still valid
        assert_eq!(
            same_under_points(&then, &with_popup, &[(800, 600)]),
            Ok(())
        );
    }

    #[test]
    fn truncated_layout_fails_closed() {
        let mut incomplete = sample_desktop();
        incomplete.complete = false;
        assert_eq!(
            same_under_points(&incomplete, &sample_desktop(), &[(130, 130)]),
            Err(STALE_TARGET)
        );
    }

    #[test]
    fn history_deduplicates_identical_layouts_and_skips_during_drag() {
        let mut h = FrameLayoutHistory::new(8);
        h.record(1, sample_desktop());
        h.record(2, sample_desktop());
        let l1 = h.kept[0].1.clone();
        let l2 = h.kept[1].1.clone();
        assert!(Arc::ptr_eq(&l1, &l2));

        let mut changed = sample_desktop();
        changed.tops.remove(0);
        assert_eq!(
            h.check_against_latest(&[(130, 130)], false, || changed.clone()),
            Err(STALE_TARGET)
        );
        assert_eq!(
            h.check_against_latest(&[(130, 130)], true, || changed),
            Ok(())
        );
    }
}
