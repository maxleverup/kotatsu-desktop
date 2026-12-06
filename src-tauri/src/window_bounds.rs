// src-tauri/src/window_bounds.rs — Rust / Tauri v2 / Windows
use crate::db;
use serde_json::{json, Value};
use std::sync::Mutex;
use tauri::{Manager, PhysicalSize, WebviewWindow, WindowEvent};

pub const PORTRAIT_BASE_WIDTH: u32 = 520;
pub const PORTRAIT_BASE_HEIGHT: u32 = 900;
pub const PORTRAIT_MIN_WIDTH: u32 = 390;
pub const PORTRAIT_MIN_HEIGHT: u32 = 675;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct WindowBounds {
    width: u32,
    height: u32,
}

/// Locks any client size to the fixed 520:900 portrait aspect ratio (>= 390x675).
pub fn lock_portrait_size(width: u32, height: u32) -> (u32, u32) {
    let min_w = PORTRAIT_MIN_WIDTH as f64;
    let base_w = PORTRAIT_BASE_WIDTH as f64;
    let base_h = PORTRAIT_BASE_HEIGHT as f64;
    let scale = (((width as f64 / base_w) + (height as f64 / base_h)) * 0.5).max(min_w / base_w);
    let locked_w = (scale * base_w).round().max(min_w) as u32;
    let locked_h = ((locked_w * PORTRAIT_BASE_HEIGHT + PORTRAIT_BASE_WIDTH / 2) / PORTRAIT_BASE_WIDTH)
        .max(PORTRAIT_MIN_HEIGHT);
    (locked_w, locked_h)
}

/// Snaps a Win32 `WM_SIZING` window rectangle to preserve client aspect 520:900 from the anchored opposite corner.
pub fn snap_sizing_rect(
    edge: u32,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    chrome_w: i32,
    chrome_h: i32,
) -> (i32, i32, i32, i32) {
    let cw = (right - left - chrome_w).max(1) as u32;
    let ch = (bottom - top - chrome_h).max(1) as u32;
    let (new_cw, new_ch) = lock_portrait_size(cw, ch);
    let outer_w = new_cw as i32 + chrome_w.max(0);
    let outer_h = new_ch as i32 + chrome_h.max(0);

    const WMSZ_LEFT: u32 = 1;
    const WMSZ_TOP: u32 = 3;
    const WMSZ_TOPLEFT: u32 = 4;
    const WMSZ_TOPRIGHT: u32 = 5;
    const WMSZ_BOTTOMLEFT: u32 = 7;

    let anchor_right = matches!(edge, WMSZ_LEFT | WMSZ_TOPLEFT | WMSZ_BOTTOMLEFT);
    let anchor_bottom = matches!(edge, WMSZ_TOP | WMSZ_TOPLEFT | WMSZ_TOPRIGHT);

    let new_left = if anchor_right { right - outer_w } else { left };
    let new_right = if anchor_right { right } else { left + outer_w };
    let new_top = if anchor_bottom { bottom - outer_h } else { top };
    let new_bottom = if anchor_bottom { bottom } else { top + outer_h };

    (new_left, new_top, new_right, new_bottom)
}

/// Computes the centered outer window origin inside a monitor work area.
pub fn centered_work_area_origin(
    outer_w: i32,
    outer_h: i32,
    work_left: i32,
    work_top: i32,
    work_w: i32,
    work_h: i32,
) -> (i32, i32) {
    let x = work_left + ((work_w - outer_w) / 2).max(0);
    let y = work_top + ((work_h - outer_h) / 2).max(0);
    (x, y)
}

fn sanitize_window_bounds(settings: &Value) -> Option<WindowBounds> {
    let raw_w = u32::try_from(settings["window_width"].as_u64()?).ok()?;
    let raw_h = u32::try_from(settings["window_height"].as_u64()?).ok()?;
    if !(PORTRAIT_MIN_WIDTH..=7680).contains(&raw_w)
        || !(PORTRAIT_MIN_HEIGHT..=4320).contains(&raw_h)
        || raw_w >= raw_h
    {
        return None;
    }
    let (width, height) = lock_portrait_size(raw_w, raw_h);
    Some(WindowBounds { width, height })
}

fn remember(settings: &Value) -> bool {
    settings["remember_window_bounds"].as_bool().unwrap_or(true)
}

fn normal_bounds(window: &WebviewWindow) -> Option<WindowBounds> {
    if window.is_minimized().ok()? || window.is_maximized().ok()? || window.is_fullscreen().ok()? {
        return None;
    }
    let size = window.inner_size().ok()?;
    Some(WindowBounds {
        width: size.width,
        height: size.height,
    })
}

#[cfg(target_os = "windows")]
mod win32_portrait {
    use super::{centered_work_area_origin, snap_sizing_rect, PORTRAIT_BASE_HEIGHT, PORTRAIT_BASE_WIDTH};
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicIsize, Ordering};

    const GWLP_WNDPROC: i32 = -4;
    const WM_NCDESTROY: u32 = 0x0082;
    const WM_NCHITTEST: u32 = 0x0084;
    const WM_SIZING: u32 = 0x0214;

    const HTLEFT: isize = 10;
    const HTRIGHT: isize = 11;
    const HTTOP: isize = 12;
    const HTBOTTOM: isize = 15;
    const HTBORDER: isize = 18;

    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;

    static ORIG_WNDPROC: AtomicIsize = AtomicIsize::new(0);

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct WinPoint {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct WinRect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: WinRect,
        rc_work: WinRect,
        dw_flags: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowLongPtrW(hwnd: *mut c_void, index: i32, new_long: isize) -> isize;
        fn CallWindowProcW(prev: isize, hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
        fn GetWindowRect(hwnd: *mut c_void, rect: *mut WinRect) -> i32;
        fn GetClientRect(hwnd: *mut c_void, rect: *mut WinRect) -> i32;
        fn IsZoomed(hwnd: *mut c_void) -> i32;
        fn GetCursorPos(pt: *mut WinPoint) -> i32;
        fn MonitorFromPoint(pt: WinPoint, flags: u32) -> *mut c_void;
        fn MonitorFromWindow(hwnd: *mut c_void, flags: u32) -> *mut c_void;
        fn GetMonitorInfoW(hmonitor: *mut c_void, lpmi: *mut MonitorInfo) -> i32;
        fn SetWindowPos(hwnd: *mut c_void, hwnd_after: *mut c_void, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
    }

    unsafe extern "system" fn portrait_wnd_proc(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
    ) -> isize {
        let orig = ORIG_WNDPROC.load(Ordering::Acquire);
        match msg {
            WM_NCDESTROY => {
                if orig != 0 {
                    SetWindowLongPtrW(hwnd, GWLP_WNDPROC, orig);
                    CallWindowProcW(orig, hwnd, msg, wparam, lparam)
                } else {
                    0
                }
            }
            WM_NCHITTEST => {
                let hit = if orig != 0 {
                    CallWindowProcW(orig, hwnd, msg, wparam, lparam)
                } else {
                    0
                };
                match hit {
                    HTLEFT | HTRIGHT | HTTOP | HTBOTTOM => HTBORDER,
                    _ => hit,
                }
            }
            WM_SIZING => {
                let res = if orig != 0 {
                    CallWindowProcW(orig, hwnd, msg, wparam, lparam)
                } else {
                    0
                };
                if lparam != 0 && IsZoomed(hwnd) == 0 {
                    let mut wr = WinRect { left: 0, top: 0, right: 0, bottom: 0 };
                    let mut cr = WinRect { left: 0, top: 0, right: 0, bottom: 0 };
                    let (chrome_w, chrome_h) =
                        if GetWindowRect(hwnd, &mut wr) != 0 && GetClientRect(hwnd, &mut cr) != 0 {
                            (
                                ((wr.right - wr.left) - (cr.right - cr.left)).max(0),
                                ((wr.bottom - wr.top) - (cr.bottom - cr.top)).max(0),
                            )
                        } else {
                            (16, 39)
                        };
                    let rc = &mut *(lparam as *mut WinRect);
                    let (l, t, r, b) = snap_sizing_rect(
                        wparam as u32,
                        rc.left,
                        rc.top,
                        rc.right,
                        rc.bottom,
                        chrome_w,
                        chrome_h,
                    );
                    rc.left = l;
                    rc.top = t;
                    rc.right = r;
                    rc.bottom = b;
                    return 1;
                }
                res
            }
            _ => {
                if orig != 0 {
                    CallWindowProcW(orig, hwnd, msg, wparam, lparam)
                } else {
                    0
                }
            }
        }
    }

    pub fn install_diagonal_lock(window: &tauri::WebviewWindow) {
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                let prev = SetWindowLongPtrW(hwnd.0, GWLP_WNDPROC, portrait_wnd_proc as *const () as isize);
                if prev != 0 && prev != (portrait_wnd_proc as *const () as isize) {
                    ORIG_WNDPROC.store(prev, Ordering::Release);
                }
            }
        }
    }

    pub fn center_on_active_work_area(window: &tauri::WebviewWindow) -> bool {
        let Ok(hwnd) = window.hwnd() else {
            return false;
        };
        unsafe {
            let mut wr = WinRect { left: 0, top: 0, right: 0, bottom: 0 };
            let mut cr = WinRect { left: 0, top: 0, right: 0, bottom: 0 };
            if GetWindowRect(hwnd.0, &mut wr) == 0 || GetClientRect(hwnd.0, &mut cr) == 0 {
                return false;
            }
            let mut pt = WinPoint { x: 0, y: 0 };
            let mut hmon = if GetCursorPos(&mut pt) != 0 {
                MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST)
            } else {
                std::ptr::null_mut()
            };
            if hmon.is_null() {
                hmon = MonitorFromWindow(hwnd.0, MONITOR_DEFAULTTONEAREST);
            }
            if hmon.is_null() {
                return false;
            }
            let mut mi = MonitorInfo {
                cb_size: std::mem::size_of::<MonitorInfo>() as u32,
                rc_monitor: WinRect { left: 0, top: 0, right: 0, bottom: 0 },
                rc_work: WinRect { left: 0, top: 0, right: 0, bottom: 0 },
                dw_flags: 0,
            };
            if GetMonitorInfoW(hmon, &mut mi) == 0 {
                return false;
            }
            let work = mi.rc_work;
            let work_w = (work.right - work.left).max(1);
            let work_h = (work.bottom - work.top).max(1);
            let chrome_w = ((wr.right - wr.left) - (cr.right - cr.left)).max(0);
            let chrome_h = ((wr.bottom - wr.top) - (cr.bottom - cr.top)).max(0);
            let mut outer_w = (wr.right - wr.left).max(1);
            let mut outer_h = (wr.bottom - wr.top).max(1);
            let mut flags = SWP_NOZORDER | SWP_NOACTIVATE;

            if outer_w > work_w || outer_h > work_h {
                let avail_w = (work_w - chrome_w).max(1) as f64;
                let avail_h = (work_h - chrome_h).max(1) as f64;
                let scale = (avail_w / PORTRAIT_BASE_WIDTH as f64).min(avail_h / PORTRAIT_BASE_HEIGHT as f64);
                let new_cw = (scale * PORTRAIT_BASE_WIDTH as f64).floor().max(1.0) as i32;
                let new_ch = ((new_cw as i64 * PORTRAIT_BASE_HEIGHT as i64 + PORTRAIT_BASE_WIDTH as i64 / 2)
                    / PORTRAIT_BASE_WIDTH as i64)
                    .max(1) as i32;
                outer_w = (new_cw + chrome_w).min(work_w);
                outer_h = (new_ch + chrome_h).min(work_h);
            } else {
                flags |= SWP_NOSIZE;
            }

            let (cx, cy) = centered_work_area_origin(outer_w, outer_h, work.left, work.top, work_w, work_h);
            SetWindowPos(hwnd.0, std::ptr::null_mut(), cx, cy, outer_w, outer_h, flags) != 0
        }
    }
}

pub fn install(window: WebviewWindow) {
    #[cfg(target_os = "windows")]
    win32_portrait::install_diagonal_lock(&window);

    if let Ok(settings) = db::get_settings(window.app_handle().clone()) {
        if let Some(saved) = sanitize_window_bounds(&settings).filter(|_| remember(&settings)) {
            if let Err(error) = window.set_size(PhysicalSize::new(saved.width, saved.height)) {
                eprintln!("Could not restore window size: {error}");
            }
        }
    }

    #[cfg(target_os = "windows")]
    let centered = win32_portrait::center_on_active_work_area(&window);
    #[cfg(not(target_os = "windows"))]
    let centered = false;
    if !centered {
        let _ = window.center();
    }

    let normal = normal_bounds(&window);
    let _ = window.show();
    let _ = window.set_focus();

    let tracked = Mutex::new(normal);
    let observed = window.clone();
    window.on_window_event(move |event| {
        let closing = matches!(event, WindowEvent::CloseRequested { .. });
        if !closing && !matches!(event, WindowEvent::Resized(_)) {
            return;
        }
        let snapshot = normal_bounds(&observed);
        let normal = {
            let mut state = tracked.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(bounds) = snapshot {
                *state = Some(bounds);
            }
            *state
        };
        if !closing {
            return;
        }
        let handle = observed.app_handle();
        if let Some(bounds) = normal {
            match db::get_settings(handle.clone()) {
                Ok(settings) if remember(&settings) => {
                    let patch = json!({
                        "window_width": bounds.width,
                        "window_height": bounds.height,
                    });
                    if let Err(error) = db::update_settings(handle.clone(), patch) {
                        eprintln!("Could not save window bounds: {error}");
                    }
                }
                Ok(_) => {}
                Err(error) => eprintln!("Could not read window settings: {error}"),
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_portrait_and_rejects_malformed_or_landscape_bounds() {
        let result = sanitize_window_bounds(&json!({"window_width":520,"window_height":900,"window_x":40,"window_y":40,"window_maximized":true}));
        assert_eq!(result, Some(WindowBounds { width: 520, height: 900 }));
        // Rejects legacy landscape saved bounds and out-of-range portrait sizes
        assert!(sanitize_window_bounds(&json!({"window_width":1280,"window_height":820})).is_none());
        assert!(sanitize_window_bounds(&json!({"window_width":540,"window_height":200})).is_none());
        assert!(sanitize_window_bounds(&json!({"window_width":4294967836_u64,"window_height":820})).is_none());
        assert!(sanitize_window_bounds(&json!({"window_width":"540","window_height":820})).is_none());
        assert!(remember(&json!({})));
        assert!(!remember(&json!({"remember_window_bounds":false})));
    }

    #[test]
    fn locks_portrait_aspect_and_anchors_corner_drag() {
        assert_eq!(lock_portrait_size(520, 900), (520, 900));
        assert_eq!(lock_portrait_size(200, 300), (PORTRAIT_MIN_WIDTH, PORTRAIT_MIN_HEIGHT));
        let (nw, nh) = lock_portrait_size(700, 900);
        assert!(nw < nh);
        assert!((nw as f64 / nh as f64 - 520.0 / 900.0).abs() < 0.01);

        // WMSZ_BOTTOMRIGHT (8): top-left remains anchored while bottom-right follows aspect lock
        let (l, t, r, b) = snap_sizing_rect(8, 100, 50, 720, 990, 16, 38);
        assert_eq!((l, t), (100, 50));
        let cw = r - l - 16;
        let ch = b - t - 38;
        assert!((cw as f64 / ch as f64 - 520.0 / 900.0).abs() < 0.01);

        // WMSZ_TOPLEFT (4): bottom-right remains anchored
        let (l2, t2, r2, b2) = snap_sizing_rect(4, 100, 50, 720, 990, 16, 38);
        assert_eq!((r2, b2), (720, 990));
        assert!(r2 - l2 - 16 >= PORTRAIT_MIN_WIDTH as i32);
        assert!(b2 - t2 - 38 >= PORTRAIT_MIN_HEIGHT as i32);
    }

    #[test]
    fn centers_window_inside_active_monitor_work_area() {
        assert_eq!(centered_work_area_origin(536, 939, 0, 0, 1920, 1032), (692, 46));
        // Secondary monitor positioned to the left of primary
        assert_eq!(centered_work_area_origin(536, 939, -1920, 0, 1920, 1040), (-1228, 50));
        // Never places origin above or left of monitor work area
        assert_eq!(centered_work_area_origin(700, 1200, 0, 0, 640, 1000), (0, 0));
    }
}
