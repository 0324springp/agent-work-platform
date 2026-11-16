use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::OnceLock;
use std::thread;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, TRUE, WPARAM};
use windows::Win32::Graphics::Gdi::ClientToScreen;
use windows::Win32::Graphics::Dwm::{
    DwmIsCompositionEnabled, DwmRegisterThumbnail, DwmUnregisterThumbnail,
    DwmUpdateThumbnailProperties, DWM_THUMBNAIL_PROPERTIES, DWM_TNP_OPACITY,
    DWM_TNP_RECTDESTINATION, DWM_TNP_VISIBLE,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, PeekMessageW, RegisterClassW,
    SetWindowPos, ShowWindow, TranslateMessage, CS_HREDRAW, CS_VREDRAW, HWND_TOP, MSG, PM_REMOVE,
    SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, SW_SHOWNOACTIVATE, WNDCLASSW, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_POPUP, WS_VISIBLE,
};
use windows::core::{w, BOOL, PCWSTR};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindParams {
    pub parent_hwnd: i64,
    pub target_hwnd: i64,
    #[serde(default)]
    pub x: i32,
    #[serde(default)]
    pub y: i32,
    pub width: i32,
    pub height: i32,
    /// 只渲染客户区（去掉标题栏 / 边框）
    #[serde(default)]
    pub client_area_only: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateParams {
    pub id: u64,
    #[serde(default)]
    pub x: i32,
    #[serde(default)]
    pub y: i32,
    pub width: i32,
    pub height: i32,
    /// false 时隐藏缩略图（窗口失焦 / 最小化 / 切标签）
    #[serde(default)]
    pub visible: Option<bool>,
    /// 只渲染客户区（去掉标题栏 / 边框）
    #[serde(default)]
    pub client_area_only: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct IdParams {
    pub id: u64,
}

struct ThumbHost {
    child: HWND,
    parent: HWND,
    thumb: isize,
    client_area_only: bool,
}

enum Command {
    Bind {
        params: BindParams,
        reply: Sender<Result<Value, String>>,
    },
    Update {
        params: UpdateParams,
        reply: Sender<Result<Value, String>>,
    },
    Unbind {
        params: IdParams,
        reply: Sender<Result<Value, String>>,
    },
}

static THUMB_TX: OnceLock<Sender<Command>> = OnceLock::new();

fn sender() -> &'static Sender<Command> {
    THUMB_TX.get_or_init(|| {
        let (tx, rx) = channel();
        thread::Builder::new()
            .name("awp-thumb-ui".to_string())
            .spawn(move || ui_loop(rx))
            .expect("无法启动缩略图 UI 线程");
        tx
    })
}

pub fn bind(params: BindParams) -> Result<Value> {
    let (tx, rx) = channel();
    sender().send(Command::Bind { params, reply: tx })?;
    let result = rx.recv().context("缩略图线程无响应")?;
    result.map_err(|error| anyhow!(error))
}

pub fn update(params: UpdateParams) -> Result<Value> {
    let (tx, rx) = channel();
    sender().send(Command::Update { params, reply: tx })?;
    let result = rx.recv().context("缩略图线程无响应")?;
    result.map_err(|error| anyhow!(error))
}

pub fn unbind(params: IdParams) -> Result<Value> {
    let (tx, rx) = channel();
    sender().send(Command::Unbind { params, reply: tx })?;
    let result = rx.recv().context("缩略图线程无响应")?;
    result.map_err(|error| anyhow!(error))
}

fn pump_messages() {
    let mut msg = MSG::default();
    unsafe {
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

unsafe extern "system" fn thumb_wndproc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    // WM_NCHITTEST = 0x0084, HTTRANSPARENT = -1：鼠标事件穿透到下面的 Electron
    if msg == 0x0084 {
        return LRESULT(-1);
    }
    unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
}

fn update_rect(
    thumb: isize,
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    visible: bool,
    client_area_only: bool,
) -> Result<()> {
    let props = DWM_THUMBNAIL_PROPERTIES {
        dwFlags: DWM_TNP_RECTDESTINATION | DWM_TNP_VISIBLE | DWM_TNP_OPACITY,
        rcDestination: RECT {
            left: x,
            top: y,
            right: x + width,
            bottom: y + height,
        },
        rcSource: RECT::default(),
        opacity: 255,
        fVisible: if visible { TRUE } else { BOOL(0) },
        fSourceClientAreaOnly: if client_area_only { TRUE } else { BOOL(0) },
    };
    unsafe {
        DwmUpdateThumbnailProperties(thumb, &props).context("DwmUpdateThumbnailProperties 失败")?;
    }
    Ok(())
}

fn create_host(params: &BindParams) -> Result<ThumbHost> {
    unsafe {
        if !DwmIsCompositionEnabled().unwrap_or(BOOL(0)).as_bool() {
            return Err(anyhow!("DWM 合成未启用"));
        }

        let module = GetModuleHandleW(None).context("GetModuleHandleW 失败")?;
        let instance = HINSTANCE(module.0);
        let class = WNDCLASSW {
            style: CS_HREDRAW | CS_VREDRAW,
            lpfnWndProc: Some(thumb_wndproc),
            hInstance: instance,
            lpszClassName: w!("AwpThumbHost"),
            ..Default::default()
        };
        // 同一个进程只注册一次；已注册时返回 0，直接忽略
        RegisterClassW(&class);

        let parent = HWND(params.parent_hwnd as *mut c_void);
        let target = HWND(params.target_hwnd as *mut c_void);
        if parent.0.is_null() || target.0.is_null() {
            return Err(anyhow!("parentHwnd / targetHwnd 无效"));
        }

        // DWM 要求目标窗口属于当前进程，因此创建一个由 bridge 拥有的顶层浮层，
        // 再把它压在 parent 窗口上方；坐标从 parent 客户区换算到屏幕坐标。
        let mut origin = POINT {
            x: params.x,
            y: params.y,
        };
        let _ = ClientToScreen(parent, &mut origin);

        let child = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
            w!("AwpThumbHost"),
            PCWSTR::null(),
            WS_POPUP | WS_VISIBLE,
            origin.x,
            origin.y,
            params.width,
            params.height,
            // WS_POPUP 的 hwndParent 即 owner：owned window 始终在 Electron 之上
            Some(parent),
            None,
            Some(instance),
            None,
        )
        .context("CreateWindowExW 失败")?;
        if child.0.is_null() {
            return Err(anyhow!("CreateWindowExW 返回空窗口"));
        }
        let _ = SetWindowPos(
            child,
            Some(HWND_TOP),
            origin.x,
            origin.y,
            params.width,
            params.height,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );

        let thumb = match DwmRegisterThumbnail(child, target) {
            Ok(thumb) => thumb,
            Err(error) => {
                let _ = DestroyWindow(child);
                return Err(anyhow!("DwmRegisterThumbnail 失败: {error}"));
            }
        };

        if let Err(error) = update_rect(
            thumb,
            0,
            0,
            params.width,
            params.height,
            true,
            params.client_area_only,
        ) {
            let _ = DwmUnregisterThumbnail(thumb);
            let _ = DestroyWindow(child);
            return Err(error);
        }

        Ok(ThumbHost {
            child,
            parent,
            thumb,
            client_area_only: params.client_area_only,
        })
    }
}

fn ui_loop(rx: Receiver<Command>) {
    let mut hosts: HashMap<u64, ThumbHost> = HashMap::new();
    let mut next_id: u64 = 1;

    loop {
        match rx.recv_timeout(Duration::from_millis(16)) {
            Ok(Command::Bind { params, reply }) => {
                let result = create_host(&params).map(|host| {
                    let id = next_id;
                    next_id += 1;
                    hosts.insert(id, host);
                    json!({ "id": id })
                });
                let _ = reply.send(result.map_err(|error| error.to_string()));
            }
            Ok(Command::Update { params, reply }) => {
                let result = (|| -> Result<Value> {
                    let host = hosts
                        .get_mut(&params.id)
                        .ok_or_else(|| anyhow!("thumbnail id 不存在"))?;
                    if let Some(value) = params.client_area_only {
                        host.client_area_only = value;
                    }
                    let visible = params.visible.unwrap_or(true);
                    let mut origin = POINT {
                        x: params.x,
                        y: params.y,
                    };
                    unsafe {
                        let _ = ClientToScreen(host.parent, &mut origin);
                        SetWindowPos(
                            host.child,
                            Some(HWND_TOP),
                            origin.x,
                            origin.y,
                            params.width,
                            params.height,
                            SWP_NOACTIVATE | SWP_SHOWWINDOW,
                        )
                        .context("SetWindowPos 失败")?;
                        let _ = ShowWindow(
                            host.child,
                            if visible { SW_SHOWNOACTIVATE } else { SW_HIDE },
                        );
                    }
                    update_rect(
                        host.thumb,
                        0,
                        0,
                        params.width,
                        params.height,
                        visible,
                        params.client_area_only.unwrap_or(host.client_area_only),
                    )?;
                    Ok(json!({ "ok": true }))
                })();
                let _ = reply.send(result.map_err(|error| error.to_string()));
            }
            Ok(Command::Unbind { params, reply }) => {
                let result: Result<Value> = match hosts.remove(&params.id) {
                    Some(host) => {
                        unsafe {
                            let _ = DwmUnregisterThumbnail(host.thumb);
                            let _ = DestroyWindow(host.child);
                        }
                        Ok(json!({ "ok": true }))
                    }
                    None => Ok(json!({ "ok": false, "reason": "not-found" })),
                };
                let _ = reply.send(result.map_err(|error| error.to_string()));
            }
            Err(RecvTimeoutError::Timeout) => pump_messages(),
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }
}
