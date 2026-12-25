use std::collections::HashSet;

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, TRUE};
use windows::Win32::System::Threading::{
    AttachThreadInput, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, EnumWindows, GetClassNameW, GetClientRect, GetForegroundWindow,
    GetWindowLongPtrW, GetWindowRect, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, GWL_EXSTYLE, IsIconic, IsWindowVisible, SetForegroundWindow,
    ShowWindow, SwitchToThisWindow, SW_RESTORE,
};

const WS_EX_TOOLWINDOW: isize = 0x0000_0080;
const WS_EX_TRANSPARENT: isize = 0x0000_0020;
use windows::core::{BOOL, PWSTR};

use crate::process::job_process_ids;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PidParams {
    pub pid: u32,
}

#[derive(Debug, Deserialize)]
pub struct HwndParams {
    pub hwnd: i64,
}

#[derive(Debug, Deserialize)]
pub struct ExeParams {
    pub exe: String,
}

#[derive(Debug, Deserialize)]
pub struct ClientSizeParams {
    pub hwnd: i64,
}

#[derive(Debug, Clone)]
struct WindowInfo {
    hwnd: isize,
    pid: u32,
    title: String,
    rect: RECT,
    minimized: bool,
    area: i64,
    has_title: bool,
}

struct FindContext {
    pids: Option<HashSet<u32>>,
    windows: Vec<WindowInfo>,
}

fn window_title(hwnd: HWND) -> String {
    unsafe {
        let len = GetWindowTextLengthW(hwnd);
        if len <= 0 {
            return String::new();
        }
        let mut buffer = vec![0u16; len as usize + 1];
        let written = GetWindowTextW(hwnd, &mut buffer);
        String::from_utf16_lossy(&buffer[..written.max(0) as usize])
    }
}

fn window_class(hwnd: HWND) -> String {
    let mut buffer = vec![0u16; 256];
    unsafe {
        let len = GetClassNameW(hwnd, &mut buffer);
        String::from_utf16_lossy(&buffer[..len.max(0) as usize])
    }
}

/// 桌面 / 任务栏 / 输入体验等 shell 窗口不是 Agent 主窗口
fn is_shell_window(class: &str) -> bool {
    matches!(
        class,
        "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd" | "Windows.UI.Core.CoreWindow"
    )
}

unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let context = &mut *(lparam.0 as *mut FindContext);
    if !IsWindowVisible(hwnd).as_bool() {
        return TRUE;
    }

    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if let Some(expected) = &context.pids {
        if !expected.contains(&pid) {
            return TRUE;
        }
    }

    if is_shell_window(&window_class(hwnd)) {
        return TRUE;
    }

    // 跳过鼠标穿透的透明覆盖层或工具浮窗（如 ChatGPT 的全屏辅助层 exstyle=0x2800a8），
    // 否则按面积排序时会压过真正的主聊天窗口。
    let exstyle = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    if (exstyle & WS_EX_TOOLWINDOW) != 0 || (exstyle & WS_EX_TRANSPARENT) != 0 {
        return TRUE;
    }

    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err() {
        return TRUE;
    }
    let width = (rect.right - rect.left).max(0) as i64;
    let height = (rect.bottom - rect.top).max(0) as i64;
    if width < 40 || height < 40 {
        return TRUE;
    }

    let title = window_title(hwnd);
    context.windows.push(WindowInfo {
        hwnd: hwnd.0 as isize,
        pid,
        has_title: !title.trim().is_empty(),
        title,
        rect,
        minimized: IsIconic(hwnd).as_bool(),
        area: width * height,
    });
    TRUE
}

fn find_windows(pids: Option<HashSet<u32>>) -> Result<Vec<WindowInfo>> {
    let mut context = FindContext {
        pids,
        windows: Vec::new(),
    };
    unsafe {
        EnumWindows(
            Some(enum_proc),
            LPARAM(&mut context as *mut FindContext as isize),
        )
        .context("EnumWindows 失败")?;
    }
    context.windows.sort_by(|a, b| {
        b.has_title
            .cmp(&a.has_title)
            // 非最小化窗口优先，DWM 缩略图对最小化窗口是黑屏
            .then_with(|| a.minimized.cmp(&b.minimized))
            .then_with(|| b.area.cmp(&a.area))
            .then_with(|| a.hwnd.cmp(&b.hwnd))
    });
    Ok(context.windows)
}

fn to_value(info: &WindowInfo) -> Value {
    json!({
        "hwnd": info.hwnd,
        "pid": info.pid,
        "title": info.title,
        "rect": {
            "x": info.rect.left,
            "y": info.rect.top,
            "width": info.rect.right - info.rect.left,
            "height": info.rect.bottom - info.rect.top
        },
        "minimized": info.minimized
    })
}

pub fn find(params: PidParams) -> Result<Value> {
    let pids: HashSet<u32> = job_process_ids(params.pid).into_iter().collect();
    let windows = find_windows(Some(pids))?;
    match windows.first() {
        Some(info) => Ok(json!({ "found": true, "window": to_value(info) })),
        None => Ok(json!({ "found": false, "window": Value::Null })),
    }
}

pub fn list(params: PidParams) -> Result<Value> {
    let pids: HashSet<u32> = job_process_ids(params.pid).into_iter().collect();
    let windows = find_windows(Some(pids))?;
    Ok(json!({
        "found": !windows.is_empty(),
        "windows": windows.iter().map(to_value).collect::<Vec<_>>()
    }))
}

fn process_image_path(pid: u32) -> Option<String> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buffer = vec![0u16; 32_768];
        let mut size = buffer.len() as u32;
        let result = QueryFullProcessImageNameW(
            process,
            PROCESS_NAME_WIN32,
            PWSTR(buffer.as_mut_ptr()),
            &mut size,
        );
        let _ = CloseHandle(process);
        result.ok()?;
        Some(String::from_utf16_lossy(&buffer[..size as usize]))
    }
}

/// 找到某个可执行文件已经在运行的窗口（单实例应用 / 用户已手动打开）
///
/// 先按完整路径精确匹配；找不到时退化为按文件名匹配。版本管理型 launcher
/// （如 Qoder 的 `Qoder CN.exe` → `.qoder-versions/0.5.7/Qoder CN.exe`）会转发启动，
/// 窗口属于版本目录下的真实进程，路径不同但文件名相同。
pub fn find_by_exe(params: ExeParams) -> Result<Value> {
    let expected = params.exe.replace('/', "\\").to_lowercase();
    let expected_name = expected.rsplit('\\').next().unwrap_or("").to_string();
    let windows = find_windows(None)?;
    let mut fallback: Option<&WindowInfo> = None;
    for info in &windows {
        if let Some(path) = process_image_path(info.pid) {
            let actual = path.replace('/', "\\").to_lowercase();
            if actual == expected {
                return Ok(json!({ "found": true, "window": to_value(info) }));
            }
            if fallback.is_none()
                && !expected_name.is_empty()
                && actual.rsplit('\\').next() == Some(expected_name.as_str())
            {
                fallback = Some(info);
            }
        }
    }
    if let Some(info) = fallback {
        return Ok(json!({ "found": true, "via": "name", "window": to_value(info) }));
    }
    Ok(json!({ "found": false, "window": Value::Null }))
}

/// 返回 HWND 客户区的物理像素尺寸，用于 CSS → 物理坐标换算
pub fn client_size(params: ClientSizeParams) -> Result<Value> {
    let mut rect = RECT::default();
    unsafe {
        GetClientRect(HWND(params.hwnd as _), &mut rect).context("GetClientRect 失败")?;
    }
    Ok(json!({
        "width": (rect.right - rect.left).max(0),
        "height": (rect.bottom - rect.top).max(0)
    }))
}

/// 调试用：列出当前桌面前 N 个可见窗口及其所属进程
pub fn dump() -> Result<Value> {
    let windows = find_windows(None)?;
    let mut context_windows = Vec::new();
    for info in windows.iter().take(40) {
        let mut value = to_value(info);
        let mut pid = 0u32;
        unsafe {
            GetWindowThreadProcessId(HWND(info.hwnd as _), Some(&mut pid));
        }
        value["pid"] = json!(pid);
        context_windows.push(value);
    }
    Ok(json!({ "windows": context_windows }))
}

pub fn focus(params: HwndParams) -> Result<Value> {
    let hwnd = HWND(params.hwnd as _);
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }

        let target_thread = GetWindowThreadProcessId(hwnd, None);
        let current_thread = GetCurrentThreadId();
        let attached = target_thread != 0
            && target_thread != current_thread
            && AttachThreadInput(current_thread, target_thread, true).as_bool();

        let focused = SetForegroundWindow(hwnd).as_bool();
        let _ = BringWindowToTop(hwnd);

        if attached {
            let _ = AttachThreadInput(current_thread, target_thread, false);
        }

        // 前台锁（foreground lock）可能让 SetForegroundWindow 失败；
        // SwitchToThisWindow 是 Windows 自己的兜底路径。
        if !focused {
            SwitchToThisWindow(hwnd, true);
        }

        let active = GetForegroundWindow() == hwnd;
        Ok(json!({ "ok": focused || active, "foreground": active }))
    }
}
