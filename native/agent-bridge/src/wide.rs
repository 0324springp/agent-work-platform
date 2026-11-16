use std::ffi::OsStr;
use std::iter::once;
use std::os::windows::ffi::OsStrExt;

/// 带结尾 NUL 的 UTF-16，用于 Win32 的 PCWSTR
pub fn wide_null(value: &str) -> Vec<u16> {
    OsStr::new(value).encode_wide().chain(once(0)).collect()
}

/// 不带结尾 NUL 的 UTF-16
pub fn wide(value: &str) -> Vec<u16> {
    OsStr::new(value).encode_wide().collect()
}
