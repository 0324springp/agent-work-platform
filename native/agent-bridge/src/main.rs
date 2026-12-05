mod embed;
mod overlay;
mod process;
mod state;
mod thumb;
mod wide;
mod window;

use std::ffi::c_void;
use std::io::Write;
use std::thread;

use anyhow::{Context, Result};
use serde_json::{json, Value};
use windows::Win32::Foundation::{
    CloseHandle, GetLastError, LocalFree, ERROR_PIPE_CONNECTED, HLOCAL, HANDLE,
};
use windows::Win32::Security::Authorization::{
    ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1,
};
use windows::Win32::Security::{
    GetTokenInformation, PSECURITY_DESCRIPTOR, PSID, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    TokenUser,
};
use windows::Win32::Storage::FileSystem::{ReadFile, WriteFile, PIPE_ACCESS_DUPLEX};
use windows::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, PIPE_READMODE_BYTE,
    PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows::Win32::System::Threading::{
    GetCurrentProcess, OpenProcess, OpenProcessToken, WaitForSingleObject, INFINITE,
    PROCESS_ACCESS_RIGHTS,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::core::{PCWSTR, PWSTR};

use crate::wide::wide_null;

const DEFAULT_PIPE: &str = r"\\.\pipe\awp-agent-bridge";
const VERSION: &str = env!("CARGO_PKG_VERSION");

struct PipeHandle(HANDLE);

// 管道句柄由单个客户端线程独占，跨线程移动是安全的。
unsafe impl Send for PipeHandle {}

impl Drop for PipeHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = DisconnectNamedPipe(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}

/// 只授权当前用户访问的管道安全属性。
///
/// 默认 DACL 下，同用户的任意本地进程都能连上管道，驱动 bridge 启动 / 结束任意进程。
/// 这里把 DACL 显式收窄到创建者本人。
struct PipeSecurity {
    descriptor: PSECURITY_DESCRIPTOR,
    attributes: SECURITY_ATTRIBUTES,
    /// 生效的 SDDL，写进 stderr 便于核对
    sddl: String,
}

impl PipeSecurity {
    fn current_user_only() -> Option<Self> {
        unsafe {
            let sid = current_user_sid()?;
            let sddl = format!("D:P(A;;GA;;;{})", sid);
            let sddl_wide = wide_null(&sddl);
            let mut descriptor = PSECURITY_DESCRIPTOR(std::ptr::null_mut());
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(sddl_wide.as_ptr()),
                SDDL_REVISION_1,
                &mut descriptor,
                None,
            )
            .ok()?;
            let attributes = SECURITY_ATTRIBUTES {
                nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: descriptor.0,
                bInheritHandle: false.into(),
            };
            Some(PipeSecurity { descriptor, attributes, sddl })
        }
    }
}

impl Drop for PipeSecurity {
    fn drop(&mut self) {
        unsafe {
            let _ = LocalFree(Some(HLOCAL(self.descriptor.0)));
        }
    }
}

/// 取当前登录用户的 SID 文本。
unsafe fn current_user_sid() -> Option<String> {
    let mut token = HANDLE::default();
    OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).ok()?;
    let mut needed: u32 = 0;
    let _ = GetTokenInformation(token, TokenUser, None, 0, &mut needed);
    if needed == 0 {
        let _ = CloseHandle(token);
        return None;
    }
    let mut buffer = vec![0u8; needed as usize];
    let ok = GetTokenInformation(
        token,
        TokenUser,
        Some(buffer.as_mut_ptr() as *mut c_void),
        needed,
        &mut needed,
    );
    let _ = CloseHandle(token);
    ok.ok()?;
    let token_user = buffer.as_ptr() as *const TOKEN_USER;
    let sid: PSID = (*token_user).User.Sid;
    let mut raw = PWSTR::null();
    ConvertSidToStringSidW(sid, &mut raw).ok()?;
    let text = raw.to_string().ok();
    let _ = LocalFree(Some(HLOCAL(raw.0 as *mut c_void)));
    text
}

fn write_all(handle: HANDLE, mut data: &[u8]) -> Result<()> {
    while !data.is_empty() {
        let mut written = 0u32;
        unsafe {
            WriteFile(handle, Some(data), Some(&mut written), None).context("WriteFile 失败")?;
        }
        if written == 0 {
            return Err(anyhow::anyhow!("WriteFile 写入 0 字节"));
        }
        data = &data[written as usize..];
    }
    Ok(())
}

fn dispatch(method: &str, params: Value) -> Result<Value> {
    match method {
        "ping" => Ok(json!({
            "ok": true,
            "version": VERSION,
            "pid": std::process::id()
        })),
        "proc.launch" => process::launch(serde_json::from_value(params)?),
        "job.attach" => process::attach(serde_json::from_value(params)?),
        "proc.killTree" => process::kill_tree(serde_json::from_value(params)?),
        "proc.release" => process::release(serde_json::from_value(params)?),
        "proc.state" => process::state_info(serde_json::from_value(params)?),
        "proc.wait" => {
            let pid: process::PidParams = serde_json::from_value(
                params
                    .get("pid")
                    .map(|pid| json!({ "pid": pid }))
                    .unwrap_or(Value::Null),
            )?;
            let timeout = params.get("timeoutMs").and_then(Value::as_u64);
            process::wait(pid, timeout)
        }
        "window.find" => window::find(serde_json::from_value(params)?),
        "window.list" => window::list(serde_json::from_value(params)?),
        "window.findByExe" => window::find_by_exe(serde_json::from_value(params)?),
        "window.clientSize" => window::client_size(serde_json::from_value(params)?),
        "window.embed" => embed::embed(serde_json::from_value(params)?),
        "window.embedSetBounds" => embed::set_bounds(serde_json::from_value(params)?),
        "window.embedSetVisible" => embed::set_visible(serde_json::from_value(params)?),
        "window.detach" => embed::detach(serde_json::from_value(params)?),
        "window.restoreEmbed" => embed::restore_embed(serde_json::from_value(params)?),
        "window.exists" => embed::exists(serde_json::from_value(params)?),
        "window.parent" => embed::parent_of(serde_json::from_value(params)?),
        "window.info" => overlay::info(serde_json::from_value(params)?),
        "window.overlayAttach" => overlay::attach(serde_json::from_value(params)?),
        "window.overlaySetBounds" => overlay::set_bounds(serde_json::from_value(params)?),
        "window.overlaySetVisible" => overlay::set_visible(serde_json::from_value(params)?),
        "window.overlayDetach" => overlay::detach(serde_json::from_value(params)?),
        "window.overlayRestore" => overlay::restore(serde_json::from_value(params)?),
        "window.overlayRaise" => overlay::raise(serde_json::from_value(params)?),
        "window.foreground" => overlay::foreground(),
        "window.dump" => window::dump(),
        "window.focus" => window::focus(serde_json::from_value(params)?),
        "thumb.bind" => thumb::bind(serde_json::from_value(params)?),
        "thumb.update" => thumb::update(serde_json::from_value(params)?),
        "thumb.unbind" => thumb::unbind(serde_json::from_value(params)?),
        other => Err(anyhow::anyhow!("未知方法: {other}")),
    }
}

/// 单个方法 panic 不应该带走整个 bridge。
/// bridge 一旦退出，所有 Job Object 句柄关闭，被托管的 Agent 进程树会被连带杀掉。
fn dispatch_guarded(method: &str, params: Value) -> Result<Value> {
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| dispatch(method, params))) {
        Ok(result) => result,
        Err(_) => Err(anyhow::anyhow!("方法 {method} 执行时 panic，已捕获")),
    }
}

fn handle_line(line: &[u8]) -> Vec<u8> {
    let request: Value = match serde_json::from_slice(line) {
        Ok(value) => value,
        Err(error) => {
            let response = json!({
                "jsonrpc": "2.0",
                "id": Value::Null,
                "error": { "code": -32700, "message": format!("JSON 解析失败: {error}") }
            });
            let mut bytes = serde_json::to_vec(&response).unwrap_or_default();
            bytes.push(b'\n');
            return bytes;
        }
    };

    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let method = request
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let params = request.get("params").cloned().unwrap_or(json!({}));

    let response = match dispatch_guarded(method, params) {
        Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
        Err(error) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32000, "message": error.to_string() }
        }),
    };

    let mut bytes = serde_json::to_vec(&response).unwrap_or_default();
    bytes.push(b'\n');
    bytes
}

fn handle_client(handle: HANDLE) -> Result<()> {
    let mut pending: Vec<u8> = Vec::new();
    let mut buffer = vec![0u8; 64 * 1024];

    loop {
        let mut read = 0u32;
        let result = unsafe { ReadFile(handle, Some(&mut buffer), Some(&mut read), None) };
        if result.is_err() || read == 0 {
            break;
        }
        pending.extend_from_slice(&buffer[..read as usize]);

        while let Some(position) = pending.iter().position(|byte| *byte == b'\n') {
            let line: Vec<u8> = pending.drain(..=position).collect();
            let line = &line[..line.len().saturating_sub(1)];
            if line.iter().all(|byte| byte.is_ascii_whitespace()) {
                continue;
            }
            let response = handle_line(line);
            if let Err(error) = write_all(handle, &response) {
                eprintln!("[agent-bridge] 写回失败: {error}");
                return Ok(());
            }
        }
    }
    Ok(())
}

fn pipe_loop(name: &str) -> Result<()> {
    let name_wide = wide_null(name);
    let pipe_name = PCWSTR(name_wide.as_ptr());

    // 只允许当前用户连接管道
    let security = PipeSecurity::current_user_only();
    match security.as_ref() {
        Some(value) => eprintln!("[agent-bridge] 管道 ACL: {}", value.sddl),
        None => eprintln!("[agent-bridge] 警告：未能设置管道 ACL，将使用默认权限"),
    }
    let attributes = security
        .as_ref()
        .map(|value| &value.attributes as *const SECURITY_ATTRIBUTES);

    loop {
        let handle = unsafe {
            CreateNamedPipeW(
                pipe_name,
                PIPE_ACCESS_DUPLEX,
                PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                PIPE_UNLIMITED_INSTANCES,
                64 * 1024,
                64 * 1024,
                0,
                attributes,
            )
        };
        if handle.is_invalid() {
            let code = unsafe { GetLastError() };
            return Err(anyhow::anyhow!("CreateNamedPipeW 失败: {code:?}"));
        }

        let pipe = PipeHandle(handle);
        let connected = unsafe { ConnectNamedPipe(pipe.0, None) };
        if connected.is_err() {
            let code = unsafe { GetLastError() };
            if code != ERROR_PIPE_CONNECTED {
                eprintln!("[agent-bridge] ConnectNamedPipe 失败: {code:?}");
                continue;
            }
        }

        thread::spawn(move || {
            let pipe = pipe;
            if let Err(error) = handle_client(pipe.0) {
                eprintln!("[agent-bridge] 客户端会话结束: {error}");
            }
        });
    }
}

fn arg_value(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter()
        .position(|arg| arg == name)
        .and_then(|index| args.get(index + 1))
        .cloned()
}

/// Electron 崩溃 / 被强杀时，bridge 不能变成孤儿继续持有 Job Object。
/// 监视父进程句柄，父进程一退出就自杀；Job 句柄关闭会一并终止 Agent 进程树。
fn watch_parent(pid: u32) {
    thread::spawn(move || unsafe {
        match OpenProcess(PROCESS_ACCESS_RIGHTS(0x0010_0000), false, pid) {
            Ok(handle) => {
                eprintln!("[agent-bridge] 监视父进程 {pid}");
                let _ = WaitForSingleObject(handle, INFINITE);
                let _ = CloseHandle(handle);
                eprintln!("[agent-bridge] 父进程已退出，bridge 自行关闭");
                std::process::exit(0);
            }
            Err(error) => eprintln!("[agent-bridge] 无法监视父进程 {pid}: {error}"),
        }
    });
}

fn main() -> Result<()> {
    // panic 不再 abort，但仍要把信息写进 stderr，便于排查
    std::panic::set_hook(Box::new(|info| {
        eprintln!("[agent-bridge] panic: {info}");
    }));

    // 统一使用物理像素坐标：窗口 / 缩略图 / 浮层都依赖 ClientToScreen 与 GetWindowRect
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let pipe_name = arg_value("--pipe").unwrap_or_else(|| DEFAULT_PIPE.to_string());
    if let Some(parent) = arg_value("--parent").and_then(|value| value.parse::<u32>().ok()) {
        watch_parent(parent);
    }

    // 让 stdout 立即刷新，Electron 主进程可以据此判断 bridge 已就绪
    println!("agent-bridge {VERSION} listening on {pipe_name}");
    let _ = std::io::stdout().flush();

    pipe_loop(&pipe_name)
}
