use std::collections::HashMap;
use std::ffi::c_void;
use std::mem::size_of;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use windows::Win32::Foundation::{CloseHandle, FILETIME};
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, QueryInformationJobObject, SetInformationJobObject,
    TerminateJobObject, JobObjectBasicProcessIdList, JobObjectExtendedLimitInformation,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS};
use windows::Win32::System::Threading::{
    CreateProcessW, GetExitCodeProcess, GetProcessTimes, OpenProcess, ResumeThread,
    TerminateProcess, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION,
    PROCESS_QUERY_INFORMATION, PROCESS_SET_QUOTA, PROCESS_TERMINATE, PROCESS_VM_READ,
    STARTUPINFOW,
};
use windows::core::{PCWSTR, PWSTR};

use crate::state::{state, SafeHandle};
use crate::wide::{wide, wide_null};

const STILL_ACTIVE: u32 = 259;
const MAX_JOB_PIDS: usize = 1024;
/// FILETIME（1601-01-01 起算）与 Unix 纪元的毫秒差
const FILETIME_UNIX_EPOCH_MS: u64 = 11_644_473_600_000;

/// 读缓冲区里的 u32；越界返回 None，不 panic。
fn read_u32(buffer: &[u8], offset: usize) -> Option<u32> {
    let bytes = buffer.get(offset..offset + size_of::<u32>())?;
    Some(u32::from_ne_bytes(bytes.try_into().ok()?))
}

/// 读缓冲区里的 usize；越界返回 None，不 panic。
fn read_usize(buffer: &[u8], offset: usize) -> Option<usize> {
    let bytes = buffer.get(offset..offset + size_of::<usize>())?;
    Some(usize::from_ne_bytes(bytes.try_into().ok()?))
}

/// 返回 Job Object 里的全部进程；没有 Job 时返回根 PID。
/// GUI 应用常有 launcher → 真正窗口进程的层级，必须按 Job 查而不是只看根 PID。
pub fn job_process_ids(root_pid: u32) -> Vec<u32> {
    let job = {
        let state = state().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        state.jobs.get(&root_pid).map(|job| job.0)
    };
    let Some(job) = job else {
        return vec![root_pid];
    };

    let size = size_of::<u32>() * 2 + size_of::<usize>() * MAX_JOB_PIDS;
    let mut buffer = vec![0u8; size];
    let mut returned = 0u32;
    let ok = unsafe {
        QueryInformationJobObject(
            Some(job),
            JobObjectBasicProcessIdList,
            buffer.as_mut_ptr() as *mut c_void,
            size as u32,
            Some(&mut returned),
        )
    };
    if ok.is_err() {
        return vec![root_pid];
    }

    let assigned = read_u32(&buffer, 0).unwrap_or(0);
    let count = read_u32(&buffer, 4).unwrap_or(0);
    let _ = assigned;
    let count = count.min(MAX_JOB_PIDS as u32) as usize;
    if count == 0 {
        return vec![];
    }

    let mut result = Vec::with_capacity(count);
    for index in 0..count {
        let offset = 8 + index * size_of::<usize>();
        let value = read_usize(&buffer, offset).unwrap_or(0);
        if value != 0 {
            result.push(value as u32);
        }
    }
    result
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchParams {
    pub exe: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub env: Option<HashMap<String, String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PidParams {
    pub pid: u32,
}

/// Windows 命令行参数转义（CommandLineToArgvW 规则）
fn quote_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".to_string();
    }
    if !arg.chars().any(|c| c == ' ' || c == '\t' || c == '"') {
        return arg.to_string();
    }

    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.push_str(&"\\".repeat(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                out.push_str(&"\\".repeat(backslashes));
                backslashes = 0;
                out.push(ch);
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

fn build_command_line(exe: &str, args: &[String]) -> Vec<u16> {
    let mut line = quote_arg(exe);
    for arg in args {
        line.push(' ');
        line.push_str(&quote_arg(arg));
    }
    wide_null(&line)
}

/// 工作台自身处于开发模式（electron-vite dev）时才会设置的变量，
/// 不能泄漏给被启动的 GUI Agent：
/// Qoder / WorkBuddy 等同样是 electron-vite 应用，看到 ELECTRON_RENDERER_URL
/// 就会去加载工作台的开发服务器而不是自带前端，加载失败后渲染进程崩溃，
/// 窗口只剩黑屏（DWM 缩略图和嵌入也是同一块黑帧）。
fn is_dev_only_var(key: &str) -> bool {
    matches!(
        key.to_ascii_uppercase().as_str(),
        "NODE_ENV"
            | "ELECTRON_RENDERER_URL"
            | "VITE_DEV_SERVER_URL"
            | "NODE_ENV_ELECTRON_VITE"
            | "ELECTRON_EXEC_PATH"
            | "ELECTRON_CLI_ARGS"
            | "ELECTRON_MAJOR_VER"
    )
}

/// 合并当前进程环境变量，构造 CREATE_UNICODE_ENVIRONMENT 需要的块。
/// 继承来的开发期变量会被过滤掉；显式传入的 overrides 视为调用方有意为之，原样保留。
fn build_env_block(overrides: Option<&HashMap<String, String>>) -> Vec<u16> {
    let mut vars: HashMap<String, String> = std::env::vars()
        .filter(|(key, _)| !is_dev_only_var(key))
        .collect();
    if let Some(overrides) = overrides {
        for (key, value) in overrides {
            vars.insert(key.clone(), value.clone());
        }
    }
    let mut pairs: Vec<(String, String)> = vars.into_iter().collect();
    pairs.sort_by(|a, b| a.0.to_uppercase().cmp(&b.0.to_uppercase()));

    let mut block: Vec<u16> = Vec::new();
    for (key, value) in pairs {
        let entry = format!("{key}={value}");
        block.extend(wide(&entry));
        block.push(0);
    }
    // 末尾需要额外的 NUL
    block.push(0);
    block
}

fn create_kill_on_close_job() -> Result<SafeHandle> {
    unsafe {
        let job = CreateJobObjectW(None, PCWSTR::null()).context("CreateJobObjectW 失败")?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .context("SetInformationJobObject 失败")?;
        Ok(SafeHandle(job))
    }
}

pub fn launch(params: LaunchParams) -> Result<Value> {
    let exe_wide = wide_null(&params.exe);
    let mut command_line = build_command_line(&params.exe, &params.args);
    let cwd_wide = params.cwd.as_deref().map(wide_null);
    let env_block = build_env_block(params.env.as_ref());

    let mut startup = STARTUPINFOW::default();
    startup.cb = size_of::<STARTUPINFOW>() as u32;
    let mut process_info = PROCESS_INFORMATION::default();

    unsafe {
        CreateProcessW(
            PCWSTR(exe_wide.as_ptr()),
            Some(PWSTR(command_line.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT,
            Some(env_block.as_ptr() as *const c_void),
            cwd_wide
                .as_ref()
                .map(|cwd| PCWSTR(cwd.as_ptr()))
                .unwrap_or(PCWSTR::null()),
            &startup,
            &mut process_info,
        )
        .with_context(|| format!("CreateProcessW 失败: {}", params.exe))?;
    }

    let job = create_kill_on_close_job();
    let job = match job {
        Ok(job) => job,
        Err(error) => {
            unsafe {
                let _ = TerminateProcess(process_info.hProcess, 1);
                let _ = CloseHandle(process_info.hThread);
                let _ = CloseHandle(process_info.hProcess);
            }
            return Err(error);
        }
    };

    if let Err(error) = unsafe { AssignProcessToJobObject(job.0, process_info.hProcess) } {
        unsafe {
            let _ = TerminateProcess(process_info.hProcess, 1);
            let _ = CloseHandle(process_info.hThread);
            let _ = CloseHandle(process_info.hProcess);
        }
        return Err(anyhow!("AssignProcessToJobObject 失败: {error}"));
    }

    unsafe {
        if ResumeThread(process_info.hThread) == u32::MAX {
            let _ = TerminateProcess(process_info.hProcess, 1);
            let _ = CloseHandle(process_info.hThread);
            let _ = CloseHandle(process_info.hProcess);
            return Err(anyhow!("ResumeThread 失败"));
        }
        let _ = CloseHandle(process_info.hThread);
        let _ = CloseHandle(process_info.hProcess);
    }

    let pid = process_info.dwProcessId;
    state().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).jobs.insert(pid, job);
    Ok(json!({ "pid": pid }))
}

/// 把已经在运行的进程（例如 node-pty 拉起的 Agent）挂到 Job Object。
/// 之后 proc.killTree 可以一次性收掉整棵进程树，不再依赖 PID 快照。
pub fn attach(params: PidParams) -> Result<Value> {
    {
        let state = state().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if state.jobs.contains_key(&params.pid) {
            return Ok(json!({ "ok": true, "alreadyAttached": true }));
        }
    }

    unsafe {
        let process = OpenProcess(
            PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_INFORMATION,
            false,
            params.pid,
        )
        .context("OpenProcess 失败，可能进程已退出或权限不足")?;

        let job = match create_kill_on_close_job() {
            Ok(job) => job,
            Err(error) => {
                let _ = CloseHandle(process);
                return Err(error);
            }
        };

        if let Err(error) = AssignProcessToJobObject(job.0, process) {
            let _ = CloseHandle(process);
            return Err(anyhow!(
                "AssignProcessToJobObject 失败（进程可能已在不可嵌套的 Job 中）: {error}"
            ));
        }
        let _ = CloseHandle(process);
        state().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).jobs.insert(params.pid, job);
    }

    Ok(json!({ "ok": true }))
}

pub fn kill_tree(params: PidParams) -> Result<Value> {
    let job = state().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).jobs.remove(&params.pid);
    if let Some(job) = job {
        unsafe {
            let _ = TerminateJobObject(job.0, 1);
        }
        return Ok(json!({ "ok": true, "via": "job" }));
    }

    unsafe {
        let process = match OpenProcess(PROCESS_TERMINATE, false, params.pid) {
            Ok(process) => process,
            // 进程已经退出：对清理流程来说这是成功结果
            Err(_) => return Ok(json!({ "ok": true, "via": "none", "alreadyExited": true })),
        };
        let result = TerminateProcess(process, 1);
        let _ = CloseHandle(process);
        if let Err(error) = result {
            // 进程在 OpenProcess 与 TerminateProcess 之间退出
            return Ok(json!({
                "ok": true,
                "via": "none",
                "alreadyExited": true,
                "note": error.to_string()
            }));
        }
    }
    Ok(json!({ "ok": true, "via": "process" }))
}

pub fn release(params: PidParams) -> Result<Value> {
    let job = state().lock().unwrap_or_else(|poisoned| poisoned.into_inner()).jobs.remove(&params.pid);
    if let Some(job) = job {
        // KILL_ON_JOB_CLOSE 会随句柄关闭终止进程，所以 release 只应在
        // 确实希望结束进程树时调用；正常退出时由 Agent 自己结束后再关闭句柄。
        drop(job);
        Ok(json!({ "ok": true, "closed": true }))
    } else {
        Ok(json!({ "ok": true, "closed": false }))
    }
}

pub fn state_info(params: PidParams) -> Result<Value> {
    let pids = job_process_ids(params.pid);
    let mut alive = false;
    let mut mem_bytes = 0u64;
    let mut cpu_100ns = 0u64;
    let mut root_exit: Option<u32> = None;
    // 根进程的创建时间（Unix 毫秒）：用来判断这个进程是不是我们启动之前就在跑的
    let mut root_created: Option<u64> = None;

    unsafe {
        for pid in pids {
            let process = OpenProcess(
                PROCESS_QUERY_INFORMATION | PROCESS_VM_READ,
                false,
                pid,
            );
            let Ok(process) = process else { continue };

            let mut exit_code = 0u32;
            if GetExitCodeProcess(process, &mut exit_code).is_ok() {
                if exit_code == STILL_ACTIVE {
                    alive = true;
                } else if pid == params.pid {
                    root_exit = Some(exit_code);
                }
            }

            let mut memory = PROCESS_MEMORY_COUNTERS::default();
            memory.cb = size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
            if GetProcessMemoryInfo(process, &mut memory, memory.cb).is_ok() {
                mem_bytes += memory.WorkingSetSize as u64;
            }

            let mut created = FILETIME::default();
            let mut exited = FILETIME::default();
            let mut kernel = FILETIME::default();
            let mut user = FILETIME::default();
            if GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user).is_ok() {
                let to_u64 =
                    |ft: FILETIME| ((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64;
                cpu_100ns += to_u64(kernel) + to_u64(user);
                if pid == params.pid {
                    // FILETIME 是 1601-01-01 起的 100ns 计数，换算成 Unix 毫秒
                    let ms = to_u64(created) / 10_000;
                    root_created = Some(ms.saturating_sub(FILETIME_UNIX_EPOCH_MS));
                }
            }

            let _ = CloseHandle(process);
        }
    }

    Ok(json!({
        "alive": alive,
        "exitCode": if alive { Value::Null } else { root_exit.map(Value::from).unwrap_or(Value::Null) },
        // 进程创建时间（Unix 毫秒）；拿不到时为 null，客户端按「未知」处理
        "createdAt": root_created.map(Value::from).unwrap_or(Value::Null),
        "memBytes": mem_bytes,
        "cpuSeconds": cpu_100ns as f64 / 10_000_000.0,
        "processCount": if alive { job_process_ids(params.pid).len() } else { 0 }
    }))
}

/// proc.wait 的默认超时：没有显式传 timeoutMs 时也必须有上限，
/// 否则一次调用会永久占住那条管道连接（管道是串行处理的）。
const DEFAULT_WAIT_TIMEOUT_MS: u64 = 60_000;
const MAX_WAIT_TIMEOUT_MS: u64 = 10 * 60 * 1000;

/// 等待进程退出（给 proc.wait 使用）
pub fn wait(params: PidParams, timeout_ms: Option<u64>) -> Result<Value> {
    let timeout = timeout_ms
        .unwrap_or(DEFAULT_WAIT_TIMEOUT_MS)
        .min(MAX_WAIT_TIMEOUT_MS);
    let deadline = Instant::now() + Duration::from_millis(timeout);
    loop {
        let info = state_info(PidParams { pid: params.pid })?;
        if info["alive"] == json!(false) {
            return Ok(info);
        }
        if Instant::now() >= deadline {
            return Ok(json!({ "alive": true, "timedOut": true }));
        }
        std::thread::sleep(Duration::from_millis(80));
    }
}
