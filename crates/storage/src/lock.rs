//! 作品锁的基础原语。
//!
//! 仅锁定调用方已经安全打开的文件句柄，不负责路径验证或打开作品。
//! 调用方必须保证所有进程使用同一个锁文件，且持锁期间不替换或删除它。

use std::{fs::File, io};

/// 持有操作系统排他锁；句柄关闭或进程退出时释放。
#[derive(Debug)]
pub struct WorkLock {
    _file: File,
}

impl WorkLock {
    /// 非阻塞获取锁。冲突返回 `WouldBlock`；其他 I/O 错误原样返回。
    /// 调用方需以读写权限打开并安全持有同一个普通文件。
    pub fn try_acquire(file: File) -> io::Result<Self> {
        try_lock(&file)?;
        Ok(Self { _file: file })
    }
}

#[cfg(unix)]
fn try_lock(file: &File) -> io::Result<()> {
    use std::os::fd::AsRawFd;
    unsafe extern "C" {
        fn flock(fd: std::os::raw::c_int, operation: std::os::raw::c_int) -> std::os::raw::c_int;
    }
    const LOCK_EX: i32 = 2;
    const LOCK_NB: i32 = 4;
    // SAFETY: fd 是本函数期间保持有效的文件描述符；flock 不持有指针。
    if unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(windows)]
fn try_lock(file: &File) -> io::Result<()> {
    use std::{ffi::c_void, os::windows::io::AsRawHandle};
    #[repr(C)]
    struct Overlapped {
        internal: usize,
        internal_high: usize,
        offset: u32,
        offset_high: u32,
        event: *mut c_void,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn LockFileEx(
            file: *mut c_void,
            flags: u32,
            reserved: u32,
            low: u32,
            high: u32,
            overlapped: *mut Overlapped,
        ) -> i32;
    }
    let mut overlapped = Overlapped {
        internal: 0,
        internal_high: 0,
        offset: 0,
        offset_high: 0,
        event: std::ptr::null_mut(),
    };
    // SAFETY: 句柄有效、OVERLAPPED 结构与 Windows ABI 一致；文件按同步方式打开。
    // 非阻塞锁覆盖整个文件，句柄关闭时由系统释放。
    let result = unsafe {
        LockFileEx(
            file.as_raw_handle(),
            0x2 | 0x1,
            0,
            u32::MAX,
            u32::MAX,
            &mut overlapped,
        )
    };
    if result != 0 {
        return Ok(());
    }
    let error = io::Error::last_os_error();
    if error.raw_os_error() == Some(33) {
        Err(io::Error::new(io::ErrorKind::WouldBlock, error))
    } else {
        Err(error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs::OpenOptions,
        path::Path,
        process::{Command, Stdio},
        thread,
        time::{Duration, Instant},
    };

    fn open(path: &Path) -> File {
        OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
            .unwrap()
    }

    #[test]
    fn exclusive_and_released_on_drop() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("lock");
        let held = WorkLock::try_acquire(open(&path)).unwrap();
        assert_eq!(
            WorkLock::try_acquire(open(&path)).unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
        drop(held);
        let _reopened = WorkLock::try_acquire(open(&path)).unwrap();
    }

    #[test]
    fn child_lock_helper() {
        let Some(path) = std::env::var_os("ZEMBLA_LOCK_TEST_PATH") else {
            return;
        };
        let ready = std::env::var_os("ZEMBLA_LOCK_TEST_READY").unwrap();
        let _held = WorkLock::try_acquire(open(Path::new(&path))).unwrap();
        std::fs::write(ready, b"ready").unwrap();
        loop {
            thread::sleep(Duration::from_secs(1));
        }
    }

    #[test]
    fn another_process_cannot_lock_and_killed_process_releases() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("lock");
        let ready = dir.path().join("ready");
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "lock::tests::child_lock_helper", "--nocapture"])
            .env("ZEMBLA_LOCK_TEST_PATH", &path)
            .env("ZEMBLA_LOCK_TEST_READY", &ready)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        while !ready.exists() && Instant::now() < deadline {
            if let Some(status) = child.try_wait().unwrap() {
                panic!("锁测试子进程提前退出：{status}");
            }
            thread::sleep(Duration::from_millis(20));
        }
        if !ready.exists() {
            let _ = child.kill();
            let _ = child.wait();
            panic!("锁测试子进程未就绪");
        }
        let result = WorkLock::try_acquire(open(&path));
        let killed = child.kill();
        let _ = child.wait();
        killed.unwrap();
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::WouldBlock);
        let _after_crash = WorkLock::try_acquire(open(&path)).unwrap();
    }
}
