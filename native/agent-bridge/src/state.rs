use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use windows::Win32::Foundation::HANDLE;

/// HANDLE 本身不实现 Send/Sync，但我们的互斥锁保证同一时刻只有一个线程使用它。
pub struct SafeHandle(pub HANDLE);
unsafe impl Send for SafeHandle {}
unsafe impl Sync for SafeHandle {}

impl Drop for SafeHandle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(self.0);
            }
        }
    }
}

pub struct BridgeState {
    /// pid -> Job Object（KILL_ON_JOB_CLOSE）
    pub jobs: HashMap<u32, SafeHandle>,
}

static STATE: OnceLock<Mutex<BridgeState>> = OnceLock::new();

pub fn state() -> &'static Mutex<BridgeState> {
    STATE.get_or_init(|| {
        Mutex::new(BridgeState {
            jobs: HashMap::new(),
        })
    })
}
