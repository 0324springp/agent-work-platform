use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::DwmFlush;
use windows::Win32::Graphics::Gdi::{
    ClientToScreen, RedrawWindow, RDW_ALLCHILDREN, RDW_ERASE, RDW_FRAME, RDW_INVALIDATE,
    RDW_UPDATENOW,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetClassNameW, GetForegroundWindow, GetParent, GetWindow, GetWindowLongPtrW, GetWindowRect,
    GetWindowTextW, GetWindowThreadProcessId, GW_OWNER, IsWindow, SetWindowLongPtrW, SetWindowPos,
    ShowWindow, GWLP_HWNDPARENT, GWL_EXSTYLE, GWL_STYLE, HWND_NOTOPMOST, HWND_TOP,
    SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, SWP_SHOWWINDOW,
    SW_HIDE, SW_SHOWNOACTIVATE,
};

const WS_CAPTION: isize = 0x00C0_0000;
const WS_THICKFRAME: isize = 0x0004_0000;
const WS_SYSMENU: isize = 0x0008_0000;
const WS_MINIMIZEBOX: isize = 0x0002_0000;
const WS_MAXIMIZEBOX: isize = 0x0001_0000;
const WS_POPUP: isize = 0x8000_0000u32 as isize;
const WS_VISIBLE: isize = 0x1000_0000;
const WS_EX_APPWINDOW: isize = 0x0004_0000;
const WS_EX_TOOLWINDOW: isize = 0x0000_0080;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InfoParams {
    pub hwnd: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachParams {
    pub parent_hwnd: i64,
    pub target_hwnd: i64,
    #[serde(default)]
    pub x: i32,
    #[serde(default)]
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoundsParams {
    pub target_hwnd: i64,
    #[serde(default)]
    pub x: i32,
    #[serde(default)]
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisibleParams {
    pub target_hwnd: i64,
    pub visible: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetParams {
    pub target_hwnd: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RaiseParams {
    pub target_hwnd: i64,
    pub topmost: bool,
}

/// 降级：浮层退出 TOPMOST，并压到工作台主窗口之下
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DepthParams {
    pub target_hwnd: i64,
    /// 降级后浮层压在谁下面（工作台主窗口句柄）
    pub parent_hwnd: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreParams {
    pub target_hwnd: i64,
    #[serde(default)]
    pub original_owner: i64,
    pub style: i64,
    pub exstyle: i64,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayInfo {
    pub original_owner: i64,
    pub style: i64,
    pub exstyle: i64,
    pub rect: RectInfo,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RectInfo {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

struct OverlayState {
    original_owner: isize,
    style: isize,
    exstyle: isize,
    rect: RECT,
    /// 嵌入后的 owner（工作台主窗口句柄）。降级期间 owner 被清零，恢复时写回这里。
    embed_owner: isize,
    /// true = 已降级：普通顶层窗口（不再是 owned），压在工作台主窗口之下。
    degraded: bool,
}

static OVERLAYS: OnceLock<Mutex<HashMap<isize, OverlayState>>> = OnceLock::new();

fn overlays() -> &'static Mutex<HashMap<isize, OverlayState>> {
    OVERLAYS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn wnd(hwnd: i64) -> HWND {
    HWND(hwnd as _)
}

fn info_of(state: &OverlayState) -> OverlayInfo {
    OverlayInfo {
        original_owner: state.original_owner as i64,
        style: state.style as i64,
        exstyle: state.exstyle as i64,
        rect: RectInfo {
            left: state.rect.left,
            top: state.rect.top,
            right: state.rect.right,
            bottom: state.rect.bottom,
        },
    }
}

/// 目标窗口的样式 / 类名 / 标题，用于判断是否支持 SetParent 子窗口嵌入
pub fn info(params: InfoParams) -> Result<Value> {
    let target = wnd(params.hwnd);
    if unsafe { !IsWindow(Some(target)).as_bool() } {
        return Ok(json!({ "exists": false }));
    }
    let mut rect = RECT::default();
    unsafe { GetWindowRect(target, &mut rect)? };
    let mut class = [0u16; 256];
    let class_len = unsafe { GetClassNameW(target, &mut class) } as usize;
    let mut title = [0u16; 512];
    let title_len = unsafe { GetWindowTextW(target, &mut title) } as usize;
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(target, Some(&mut pid)) };
    let parent_hwnd = unsafe { GetParent(target) }
        .ok()
        .filter(|h| !h.0.is_null())
        .or_else(|| unsafe { GetWindow(target, GW_OWNER) }.ok().filter(|h| !h.0.is_null()));
    Ok(json!({
        "exists": true,
        "pid": pid,
        "style": unsafe { GetWindowLongPtrW(target, GWL_STYLE) } as i64,
        "exstyle": unsafe { GetWindowLongPtrW(target, GWL_EXSTYLE) } as i64,
        "class": String::from_utf16_lossy(&class[..class_len]),
        "title": String::from_utf16_lossy(&title[..title_len]),
        "parent": parent_hwnd.map(|hwnd| hwnd.0 as i64).unwrap_or(0),
        "rect": {
            "left": rect.left,
            "top": rect.top,
            "right": rect.right,
            "bottom": rect.bottom
        }
    }))
}

fn screen_origin(parent: HWND, x: i32, y: i32) -> Result<POINT> {
    let mut origin = POINT { x, y };
    if unsafe { !ClientToScreen(parent, &mut origin).as_bool() } {
        return Err(anyhow!("ClientToScreen 失败"));
    }
    Ok(origin)
}

/// keep_zorder = true 时只挪位置，不改层级。
/// 降级期间必须保持这一点：HWND_TOP 会把浮层重新抬到主窗口之上，又盖住设置面板。
fn apply_bounds(
    target: HWND,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    keep_zorder: bool,
) -> Result<()> {
    unsafe {
        let flags = SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED;
        if keep_zorder {
            SetWindowPos(target, None, x, y, width, height, flags | SWP_NOZORDER)
        } else {
            SetWindowPos(target, Some(HWND_TOP), x, y, width, height, flags)
        }
        .context("SetWindowPos failed")?;
        let _ = RedrawWindow(
            Some(target),
            None,
            None,
            RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_FRAME | RDW_ERASE,
        );
        let _ = DwmFlush();
    }
    Ok(())
}

/// 浮层嵌入：不改 parent，只改 owner / 去边框 / 精确覆盖到预览区。
/// 适用于带 WS_EX_NOREDIRECTIONBITMAP 的 Chromium 窗口（Qoder 0.5.7）。
pub fn attach(params: AttachParams) -> Result<Value> {
    let parent = wnd(params.parent_hwnd);
    let target = wnd(params.target_hwnd);
    if parent.0.is_null() || target.0.is_null() {
        return Err(anyhow!("parentHwnd / targetHwnd invalid"));
    }
    let mut map = overlays().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(state) = map.get(&(params.target_hwnd as isize)) {
        let info = info_of(state);
        drop(map);
        set_bounds(BoundsParams {
            target_hwnd: params.target_hwnd,
            x: params.x,
            y: params.y,
            width: params.width,
            height: params.height,
        })?;
        return Ok(json!({ "ok": true, "alreadyOverlay": true, "state": info }));
    }

    let original_owner = unsafe { GetWindowLongPtrW(target, GWLP_HWNDPARENT) };
    let style = unsafe { GetWindowLongPtrW(target, GWL_STYLE) };
    let exstyle = unsafe { GetWindowLongPtrW(target, GWL_EXSTYLE) };
    let mut rect = RECT::default();
    unsafe { GetWindowRect(target, &mut rect).context("GetWindowRect failed")? };

    let new_style = (style
        & !(WS_CAPTION
            | WS_THICKFRAME
            | WS_SYSMENU
            | WS_MINIMIZEBOX
            | WS_MAXIMIZEBOX
            | WS_POPUP))
        | WS_POPUP
        | WS_VISIBLE;
    let new_exstyle = (exstyle & !WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW;

    let origin = screen_origin(parent, params.x, params.y)?;
    unsafe {
        SetWindowLongPtrW(target, GWLP_HWNDPARENT, parent.0 as isize);
        SetWindowLongPtrW(target, GWL_STYLE, new_style);
        SetWindowLongPtrW(target, GWL_EXSTYLE, new_exstyle);
    }
    if let Err(error) = apply_bounds(target, origin.x, origin.y, params.width, params.height, false) {
        unsafe {
            SetWindowLongPtrW(target, GWLP_HWNDPARENT, original_owner);
            SetWindowLongPtrW(target, GWL_STYLE, style);
            SetWindowLongPtrW(target, GWL_EXSTYLE, exstyle);
            let _ = apply_bounds(
                target,
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                false,
            );
        }
        return Err(error);
    }

    let state = OverlayState {
        original_owner,
        style,
        exstyle,
        rect,
        embed_owner: parent.0 as isize,
        degraded: false,
    };
    let info = info_of(&state);
    map.insert(params.target_hwnd as isize, state);

    // Chromium 首次绘制可能晚于 attach：稍后再推两次，避免预览区一直黑
    let target_raw = params.target_hwnd;
    let parent_raw = params.parent_hwnd;
    let (x, y, width, height) = (params.x, params.y, params.width, params.height);
    std::thread::spawn(move || {
        for delay in [400u64, 1200] {
            std::thread::sleep(std::time::Duration::from_millis(delay));
            let target = wnd(target_raw);
            let owner = unsafe { GetParent(target) }
                .map(|hwnd| hwnd.0 as i64)
                .unwrap_or(0);
            // 降级期间 owner 已被清空（浮层是普通顶层窗口），此时仍要跟随主窗口挪位置，
            // 但不能改层级，否则会把浮层重新抬到主窗口之上。
            let degraded = overlay_degraded(target_raw);
            if owner != parent_raw && !degraded {
                return;
            }
            let parent = wnd(parent_raw);
            if let Ok(origin) = screen_origin(parent, x, y) {
                let _ = apply_bounds(target, origin.x, origin.y, width, height, degraded);
            }
        }
    });
    Ok(json!({ "ok": true, "state": info }))
}

pub fn set_bounds(params: BoundsParams) -> Result<Value> {
    // 用记录下来的 embed_owner 换算屏幕坐标：降级期间实时 owner 已被清空，
    // 直接读 owner 会把坐标算到桌面原点上。
    let (parent_owner, degraded) = {
        let map = overlays().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(state) = map.get(&(params.target_hwnd as isize)) else {
            return Err(anyhow!("window is not overlay-embedded"));
        };
        (state.embed_owner, state.degraded)
    };
    let origin = screen_origin(HWND(parent_owner as _), params.x, params.y)?;
    apply_bounds(
        wnd(params.target_hwnd),
        origin.x,
        origin.y,
        params.width,
        params.height,
        degraded,
    )?;
    Ok(json!({ "ok": true }))
}

/// 某个浮层当前是否处于降级状态
fn overlay_degraded(target_hwnd: i64) -> bool {
    overlays()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .get(&(target_hwnd as isize))
        .map(|state| state.degraded)
        .unwrap_or(false)
}

pub fn set_visible(params: VisibleParams) -> Result<Value> {
    if !overlays()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .contains_key(&(params.target_hwnd as isize))
    {
        return Ok(json!({ "ok": false, "reason": "not-overlay" }));
    }
    unsafe {
        let _ = ShowWindow(
            wnd(params.target_hwnd),
            if params.visible { SW_SHOWNOACTIVATE } else { SW_HIDE },
        );
    }
    Ok(json!({ "ok": true }))
}

/// Chromium / DirectComposition 窗口可能被 owner 的渲染表面盖住。
/// 这里始终留在普通 Z-order 层（禁止使用全局 HWND_TOPMOST）：
/// owned 窗口由 Windows 原生保证画在 owner 之上，使用 HWND_NOTOPMOST + HWND_TOP
/// 既能盖住工作台预览区，又不会压盖其他普通桌面应用。
///
/// 浮层处于降级状态时，这里顺带把它恢复成 owned 窗口：
/// 降级期间它是普通顶层窗口，不挂回主窗口就盖不住预览区。
pub fn raise(params: RaiseParams) -> Result<Value> {
    let mut map = overlays().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(state) = map.get_mut(&(params.target_hwnd as isize)) else {
        return Ok(json!({ "ok": false, "reason": "not-overlay" }));
    };
    let embed_owner = state.embed_owner;
    let degraded = state.degraded;
    if degraded {
        state.degraded = false;
    }
    let target = wnd(params.target_hwnd);
    unsafe {
        if degraded {
            SetWindowLongPtrW(target, GWLP_HWNDPARENT, embed_owner);
        }
        // 始终确保退出全局 TOPMOST 层，避免切到其他普通应用时被本应用压盖
        SetWindowPos(
            target,
            Some(HWND_NOTOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
        .context("SetWindowPos HWND_NOTOPMOST failed")?;
        if params.topmost {
            SetWindowPos(
                target,
                Some(HWND_TOP),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            )
            .context("SetWindowPos HWND_TOP failed")?;
        }
    }
    Ok(json!({ "ok": true }))
}

/// 应用内浮层（设置面板等）打开时降级：浮层退出 TOPMOST，并压到工作台主窗口之下。
///
/// owned 窗口永远画在 owner 之上，想让工作台自己的界面盖住浮层，就必须先解除 owner；
/// 降级期间浮层是普通顶层窗口，恢复时再挂回主窗口并重新置顶。
pub fn demote(params: DepthParams) -> Result<Value> {
    let target = wnd(params.target_hwnd);
    let parent = wnd(params.parent_hwnd);
    if parent.0.is_null() {
        return Err(anyhow!("parentHwnd invalid"));
    }
    let mut map = overlays().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(state) = map.get_mut(&(params.target_hwnd as isize)) else {
        return Ok(json!({ "ok": false, "reason": "not-overlay" }));
    };
    state.degraded = true;
    unsafe {
        // 先退出 TOPMOST 层，再解除 owner，最后放到主窗口正下方
        SetWindowPos(
            target,
            Some(HWND_NOTOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
        .context("SetWindowPos failed")?;
        SetWindowLongPtrW(target, GWLP_HWNDPARENT, 0);
        SetWindowPos(
            target,
            Some(parent),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        )
        .context("SetWindowPos failed")?;
    }
    Ok(json!({ "ok": true }))
}

pub fn foreground() -> Result<Value> {
    let hwnd = unsafe { GetForegroundWindow() };
    Ok(json!({ "hwnd": hwnd.0 as i64 }))
}

fn restore_window(
    target: HWND,
    original_owner: isize,
    style: isize,
    exstyle: isize,
    rect: RECT,
) {
    unsafe {
        let _ = SetWindowPos(
            target,
            Some(HWND_NOTOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
        SetWindowLongPtrW(target, GWLP_HWNDPARENT, original_owner);
        SetWindowLongPtrW(target, GWL_STYLE, style);
        SetWindowLongPtrW(target, GWL_EXSTYLE, exstyle);
        let _ = apply_bounds(
            target,
            rect.left,
            rect.top,
            rect.right - rect.left,
            rect.bottom - rect.top,
            false,
        );
    }
}

pub fn detach(params: TargetParams) -> Result<Value> {
    let state = overlays().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&(params.target_hwnd as isize));
    let Some(state) = state else {
        return Ok(json!({ "ok": false, "reason": "not-overlay" }));
    };
    restore_window(
        wnd(params.target_hwnd),
        state.original_owner,
        state.style,
        state.exstyle,
        state.rect,
    );
    Ok(json!({ "ok": true }))
}

/// bridge 崩溃重启后，用 Electron 保存的原始状态还原
pub fn restore(params: RestoreParams) -> Result<Value> {
    let target = wnd(params.target_hwnd);
    if unsafe { !IsWindow(Some(target)).as_bool() } {
        return Ok(json!({ "ok": false, "reason": "window-gone" }));
    }
    overlays()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(&(params.target_hwnd as isize));
    restore_window(
        target,
        params.original_owner as isize,
        params.style as isize,
        params.exstyle as isize,
        RECT {
            left: params.left,
            top: params.top,
            right: params.right,
            bottom: params.bottom,
        },
    );
    Ok(json!({ "ok": true }))
}
