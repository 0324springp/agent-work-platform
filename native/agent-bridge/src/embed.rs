use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::DwmFlush;
use windows::Win32::Graphics::Gdi::{
    RedrawWindow, RDW_ALLCHILDREN, RDW_ERASE, RDW_FRAME, RDW_INVALIDATE, RDW_UPDATENOW,
};
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::SetFocus;
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetForegroundWindow, GetMessageW, GetParent,
    GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsChild, IsWindow, SetForegroundWindow,
    SetParent, SetWindowLongPtrW, SetWindowPos, SetWindowsHookExW, ShowWindow, SwitchToThisWindow,
    TranslateMessage, UnhookWindowsHookEx, WindowFromPoint, GWL_EXSTYLE, GWL_STYLE, HWND_TOP, MSG,
    MSLLHOOKSTRUCT, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOW,
    SW_SHOWNOACTIVATE, WH_MOUSE_LL, WM_LBUTTONDOWN,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedParams {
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
pub struct TargetParams {
    pub target_hwnd: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VisibleParams {
    pub target_hwnd: i64,
    pub visible: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExistsParams {
    pub hwnd: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParentParams {
    pub target_hwnd: i64,
}

/// Electron 侧持久化的还原信息；bridge 崩溃重启后仍可用它把窗口放回原位
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreParams {
    pub target_hwnd: i64,
    #[serde(default)]
    pub original_parent: i64,
    pub style: i64,
    pub exstyle: i64,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RectState {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedStateInfo {
    pub original_parent: i64,
    pub style: i64,
    pub exstyle: i64,
    pub rect: RectState,
}

struct EmbedState {
    original_parent: isize,
    style: isize,
    exstyle: isize,
    rect: RECT,
}

impl EmbedState {
    fn info(&self) -> EmbedStateInfo {
        EmbedStateInfo {
            original_parent: self.original_parent as i64,
            style: self.style as i64,
            exstyle: self.exstyle as i64,
            rect: RectState {
                left: self.rect.left,
                top: self.rect.top,
                right: self.rect.right,
                bottom: self.rect.bottom,
            },
        }
    }
}

static EMBEDS: OnceLock<Mutex<HashMap<isize, EmbedState>>> = OnceLock::new();

fn embeds() -> &'static Mutex<HashMap<isize, EmbedState>> {
    EMBEDS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn wnd(hwnd: i64) -> HWND {
    HWND(hwnd as _)
}

const WS_POPUP: isize = 0x8000_0000u32 as isize;
const WS_CAPTION: isize = 0x00C0_0000;
const WS_THICKFRAME: isize = 0x0004_0000;
const WS_CHILD: isize = 0x4000_0000;
const WS_VISIBLE: isize = 0x1000_0000;
const WS_EX_APPWINDOW: isize = 0x0004_0000;

pub fn embed(params: EmbedParams) -> Result<Value> {
    let parent = wnd(params.parent_hwnd);
    let target = wnd(params.target_hwnd);
    if parent.0.is_null() || target.0.is_null() {
        return Err(anyhow!("parentHwnd / targetHwnd invalid"));
    }

    let mut map = embeds().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(state) = map.get(&(params.target_hwnd as isize)) {
        let info = state.info();
        drop(map);
        return set_bounds(BoundsParams {
            target_hwnd: params.target_hwnd,
            x: params.x,
            y: params.y,
            width: params.width,
            height: params.height,
        })
        .map(|_| json!({ "ok": true, "alreadyEmbedded": true, "state": info }));
    }

    let original_parent = unsafe { GetParent(target) }
        .map(|hwnd| hwnd.0 as isize)
        .unwrap_or(0);
    let style = unsafe { GetWindowLongPtrW(target, GWL_STYLE) };
    let exstyle = unsafe { GetWindowLongPtrW(target, GWL_EXSTYLE) };
    let mut rect = RECT::default();
    unsafe { GetWindowRect(target, &mut rect).context("GetWindowRect failed")? };

    let new_style = (style & !(WS_POPUP | WS_CAPTION | WS_THICKFRAME)) | WS_CHILD | WS_VISIBLE;
    let new_exstyle = exstyle & !WS_EX_APPWINDOW;

    if let Err(error) = unsafe { SetParent(target, Some(parent)) } {
        return Err(anyhow!("SetParent failed: {error}"));
    }
    unsafe {
        SetWindowLongPtrW(target, GWL_STYLE, new_style);
        SetWindowLongPtrW(target, GWL_EXSTYLE, new_exstyle);
    }

    if let Err(error) = unsafe {
        SetWindowPos(
            target,
            Some(HWND_TOP),
            params.x,
            params.y,
            params.width,
            params.height,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
    } {
        unsafe {
            SetWindowLongPtrW(target, GWL_STYLE, style);
            SetWindowLongPtrW(target, GWL_EXSTYLE, exstyle);
            let _ = SetParent(
                target,
                if original_parent == 0 {
                    None
                } else {
                    Some(wnd(original_parent as i64))
                },
            );
        }
        return Err(anyhow!("SetWindowPos failed: {error}"));
    }
    unsafe {
        let _ = ShowWindow(target, SW_SHOW);
        let _ = RedrawWindow(
            Some(target),
            None,
            None,
            RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_FRAME,
        );
    }
    nudge_window(target, params.x, params.y, params.width, params.height);
    // 跨进程子窗口不会自动拿到键盘焦点：让宿主 UI 线程与目标线程共享输入队列，
    // 用户点击目标窗口时再显式 SetFocus，键盘 / 输入法才会进入目标应用。
    let parent_thread = unsafe { GetWindowThreadProcessId(parent, None) };
    let target_thread = unsafe { GetWindowThreadProcessId(target, None) };
    attach_input(parent_thread, target_thread, true);
    ensure_focus_hook();
    // 目标应用可能正在加载 / 重建合成器：稍后再推两次，覆盖首帧黑屏
    let target_raw = params.target_hwnd;
    let parent_raw = params.parent_hwnd;
    let (x, y, width, height) = (params.x, params.y, params.width, params.height);
    std::thread::spawn(move || {
        for delay in [350u64, 1200] {
            std::thread::sleep(std::time::Duration::from_millis(delay));
            let target = wnd(target_raw);
            let parent = unsafe { GetParent(target) }
                .map(|hwnd| hwnd.0 as i64)
                .unwrap_or(0);
            if parent != parent_raw {
                return;
            }
            nudge_window(target, x, y, width, height);
        }
    });

    let state = EmbedState {
        original_parent,
        style,
        exstyle,
        rect,
    };
    let info = state.info();
    map.insert(params.target_hwnd as isize, state);
    Ok(json!({ "ok": true, "state": info }))
}

pub fn set_bounds(params: BoundsParams) -> Result<Value> {
    if !embeds()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .contains_key(&(params.target_hwnd as isize))
    {
        return Err(anyhow!("window is not embedded"));
    }
    unsafe {
        SetWindowPos(
            wnd(params.target_hwnd),
            Some(HWND_TOP),
            params.x,
            params.y,
            params.width,
            params.height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        )
        .context("SetWindowPos failed")?;
        let _ = RedrawWindow(
            Some(wnd(params.target_hwnd)),
            None,
            None,
            RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_FRAME,
        );
    }
    nudge_window(
        wnd(params.target_hwnd),
        params.x,
        params.y,
        params.width,
        params.height,
    );
    Ok(json!({ "ok": true }))
}

pub fn set_visible(params: VisibleParams) -> Result<Value> {
    if !embeds()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .contains_key(&(params.target_hwnd as isize))
    {
        return Ok(json!({ "ok": false, "reason": "not-embedded" }));
    }
    unsafe {
        let _ = ShowWindow(
            wnd(params.target_hwnd),
            if params.visible { SW_SHOWNOACTIVATE } else { SW_HIDE },
        );
    }
    Ok(json!({ "ok": true }))
}

pub fn detach(params: TargetParams) -> Result<Value> {
    let state = embeds()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(&(params.target_hwnd as isize));
    let Some(state) = state else {
        return Ok(json!({ "ok": false, "reason": "not-embedded" }));
    };

    let target = wnd(params.target_hwnd);
    release_input(target);
    restore_window(
        target,
        state.original_parent,
        state.style,
        state.exstyle,
        state.rect,
    );
    Ok(json!({ "ok": true }))
}

/* --------------------------- 键盘焦点：跨进程子窗口 -------------------------- */

fn attach_input(from: u32, to: u32, attach: bool) {
    if from == 0 || to == 0 || from == to {
        return;
    }
    unsafe {
        let _ = AttachThreadInput(from, to, attach);
    }
}

/// 解除宿主 / 目标线程的输入队列绑定（目标窗口还挂在当前宿主下时调用）
fn release_input(target: HWND) {
    let parent = unsafe { GetParent(target) }
        .map(|hwnd| hwnd.0 as i64)
        .unwrap_or(0);
    if parent == 0 {
        return;
    }
    let parent_thread = unsafe { GetWindowThreadProcessId(wnd(parent), None) };
    let target_thread = unsafe { GetWindowThreadProcessId(target, None) };
    attach_input(parent_thread, target_thread, false);
}

/// 鼠标左键按下且落在目标窗口（或其子窗口）上时，把键盘 / 输入法焦点交给目标应用。
///
/// 用 WH_MOUSE_LL 而不是轮询 GetAsyncKeyState：轮询间隔内完成的快速点击会被漏掉，
/// 导致「点了但不生效，第二次点才行」，而 IME 仍挂在宿主窗口上时，候选框会跑到
/// 屏幕左上角（宿主没有文本输入上下文，拿不到光标矩形）。
static HOOK_STARTED: OnceLock<()> = OnceLock::new();

fn ensure_focus_hook() {
    HOOK_STARTED.get_or_init(|| {
        let _ = std::thread::Builder::new()
            .name("awp-embed-focus".to_string())
            .spawn(|| unsafe {
                let Ok(hook) = SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), None, 0) else {
                    return;
                };
                let mut msg = MSG::default();
                while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
                let _ = UnhookWindowsHookEx(hook);
            });
    });
}

unsafe extern "system" fn mouse_hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && wparam.0 as u32 == WM_LBUTTONDOWN {
        let info = unsafe { &*(lparam.0 as *const MSLLHOOKSTRUCT) };
        focus_embedded_at(info.pt);
    }
    unsafe { CallNextHookEx(None, code, wparam, lparam) }
}

fn focus_embedded_at(point: POINT) {
    let hit = unsafe { WindowFromPoint(point) };
    if hit.0.is_null() {
        return;
    }
    // 先取出目标集合再释放锁：SetFocus / AttachThreadInput 可能触发消息回流
    let targets: Vec<HWND> = embeds()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .keys()
        .map(|raw| HWND(*raw as _))
        .collect();
    for target in targets {
        if target == hit || unsafe { IsChild(target, hit).as_bool() } {
            focus_child(target);
            return;
        }
    }
}

fn focus_child(target: HWND) {
    unsafe {
        // 点击嵌入窗口时要把宿主顶层窗口一起带到前台。
        // 嵌入窗口属于目标进程的线程，单独点击它不会激活宿主，宿主/输入法上下文
        // 仍停留在旧状态，候选框会跑到屏幕左上角（拿不到光标矩形）。
        if let Ok(parent) = GetParent(target) {
            if !parent.0.is_null() {
                activate_window(parent);
            }
        }
        let target_thread = GetWindowThreadProcessId(target, None);
        let self_thread = GetCurrentThreadId();
        if target_thread == 0 || target_thread == self_thread {
            return;
        }
        if AttachThreadInput(self_thread, target_thread, true).as_bool() {
            let _ = SetFocus(Some(target));
            let _ = AttachThreadInput(self_thread, target_thread, false);
        }
    }
}

/// 尽力把窗口带到前台（前台锁会让 SetForegroundWindow 失败，失败时用 SwitchToThisWindow 兜底）
fn activate_window(hwnd: HWND) {
    unsafe {
        if GetForegroundWindow() == hwnd {
            return;
        }
        let target_thread = GetWindowThreadProcessId(hwnd, None);
        let self_thread = GetCurrentThreadId();
        let attached = target_thread != 0
            && target_thread != self_thread
            && AttachThreadInput(self_thread, target_thread, true).as_bool();
        let activated = SetForegroundWindow(hwnd).as_bool();
        if attached {
            let _ = AttachThreadInput(self_thread, target_thread, false);
        }
        if !activated {
            SwitchToThisWindow(hwnd, true);
        }
    }
}

/// Chromium/Electron 窗口被 SetParent 后，合成器可能仍然按旧尺寸 / 旧窗口状态出黑屏。
/// 用 ±1px 的 SetWindowPos 触发 WM_SIZE，再 DwmFlush，强制重建交换链与重绘。
fn nudge_window(target: HWND, x: i32, y: i32, width: i32, height: i32) {
    if unsafe { !IsWindow(Some(target)).as_bool() } {
        return;
    }
    unsafe {
        let _ = SetWindowPos(
            target,
            Some(HWND_TOP),
            x,
            y,
            width + 1,
            height + 1,
            SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED,
        );
        let _ = SetWindowPos(
            target,
            Some(HWND_TOP),
            x,
            y,
            width,
            height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
        let _ = RedrawWindow(
            Some(target),
            None,
            None,
            RDW_INVALIDATE | RDW_ALLCHILDREN | RDW_UPDATENOW | RDW_FRAME | RDW_ERASE,
        );
        let _ = DwmFlush();
    }
}

fn restore_window(
    target: HWND,
    original_parent: isize,
    style: isize,
    exstyle: isize,
    rect: RECT,
) {    unsafe {
        let parent = if original_parent == 0 {
            None
        } else {
            Some(wnd(original_parent as i64))
        };
        let _ = SetParent(target, parent);
        SetWindowLongPtrW(target, GWL_STYLE, style);
        SetWindowLongPtrW(target, GWL_EXSTYLE, exstyle);
        let _ = SetWindowPos(
            target,
            Some(HWND_TOP),
            rect.left,
            rect.top,
            rect.right - rect.left,
            rect.bottom - rect.top,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
        let _ = ShowWindow(target, SW_SHOWNOACTIVATE);
    }
}

/// 用 Electron 保存的原始状态还原窗口，bridge 重启后也能执行
pub fn restore_embed(params: RestoreParams) -> Result<Value> {
    let target = wnd(params.target_hwnd);
    if unsafe { !IsWindow(Some(target)).as_bool() } {
        return Ok(json!({ "ok": false, "reason": "window-gone" }));
    }
    embeds()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .remove(&(params.target_hwnd as isize));
    release_input(target);
    restore_window(
        target,
        params.original_parent as isize,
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

/// 窗口是否仍存在（目标应用重建窗口 / 进程退出时用于自愈）
pub fn exists(params: ExistsParams) -> Result<Value> {
    let alive = unsafe { IsWindow(Some(wnd(params.hwnd))) }.as_bool();
    Ok(json!({ "exists": alive }))
}

/// 当前 parent；用于检测 Chromium 类应用是否自行解除了嵌入
pub fn parent_of(params: ParentParams) -> Result<Value> {
    let target = wnd(params.target_hwnd);
    if unsafe { !IsWindow(Some(target)).as_bool() } {
        return Ok(json!({ "exists": false, "parent": null }));
    }
    let parent = unsafe { GetParent(target) }
        .map(|hwnd| hwnd.0 as i64)
        .unwrap_or(0);
    Ok(json!({ "exists": true, "parent": parent }))
}
