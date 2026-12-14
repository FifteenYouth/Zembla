//! Windows 受控命令行探测与执行（供 Harness `run_command` 使用）。
//!
//! 优先级严格遵循：`Git Bash > PowerShell 7 > PowerShell 5`。

use crate::{Error, Result, db::WorkDb, index::scan_work, work_fs::WorkRoot};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use zembla_core::{path::WorkPath, work::Manifest};

const MAX_COMMAND_LEN: usize = 4096;
const DEFAULT_TIMEOUT_SECS: u32 = 30;
const MAX_TIMEOUT_SECS: u32 = 120;
const MAX_STREAM_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShellKind {
    GitBash,
    Pwsh,
    Powershell5,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShellInfo {
    pub kind: ShellKind,
    pub executable: String,
    pub version: Option<String>,
    pub display_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommandOutcome {
    pub shell_kind: ShellKind,
    pub shell_name: String,
    pub cwd: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub cancelled: bool,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
}

static DETECTED_SHELL: OnceLock<Option<ShellInfo>> = OnceLock::new();

pub fn detect_shell() -> Option<ShellInfo> {
    DETECTED_SHELL.get_or_init(detect_shell_uncached).clone()
}

pub fn is_wsl_bash_stub(path: &Path) -> bool {
    let normalized = path
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    normalized.ends_with("\\windows\\system32\\bash.exe")
        || normalized.ends_with("\\windows\\syswow64\\bash.exe")
        || normalized.ends_with("\\windowsapps\\bash.exe")
}

fn is_git_bash_candidate(path: &Path) -> bool {
    if is_wsl_bash_stub(path) {
        return false;
    }
    let normalized = path
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    normalized.contains("\\git\\")
        || normalized.contains("\\gitforwindows\\")
        || normalized.contains("\\msys")
}

pub fn select_shell_from_candidates(
    git_bash_candidates: &[PathBuf],
    pwsh_candidates: &[PathBuf],
    ps5_candidates: &[PathBuf],
) -> Option<(ShellKind, PathBuf)> {
    for candidate in git_bash_candidates {
        if !is_wsl_bash_stub(candidate) && candidate.is_file() {
            return Some((ShellKind::GitBash, candidate.clone()));
        }
    }
    for candidate in pwsh_candidates {
        if candidate.is_file() {
            return Some((ShellKind::Pwsh, candidate.clone()));
        }
    }
    for candidate in ps5_candidates {
        if candidate.is_file() {
            return Some((ShellKind::Powershell5, candidate.clone()));
        }
    }
    None
}

fn path_entries() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|raw| std::env::split_paths(&raw).collect())
        .unwrap_or_default()
}

fn collect_in_path(exe_name: &str) -> Vec<PathBuf> {
    path_entries()
        .into_iter()
        .map(|dir| dir.join(exe_name))
        .filter(|path| path.is_file())
        .collect()
}

#[cfg(windows)]
fn git_install_paths_from_registry() -> Vec<PathBuf> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};

    let mut roots = Vec::new();
    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        let predef = RegKey::predef(hive);
        for subkey in [
            "SOFTWARE\\GitForWindows",
            "SOFTWARE\\WOW6432Node\\GitForWindows",
        ] {
            if let Ok(key) = predef.open_subkey(subkey)
                && let Ok(install) = key.get_value::<String, _>("InstallPath")
            {
                let base = PathBuf::from(install);
                roots.push(base.join("bin").join("bash.exe"));
                roots.push(base.join("usr").join("bin").join("bash.exe"));
            }
        }
    }
    roots
}

#[cfg(not(windows))]
fn git_install_paths_from_registry() -> Vec<PathBuf> {
    Vec::new()
}

fn gather_git_bash_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    for path in collect_in_path("bash.exe") {
        if is_git_bash_candidate(&path) {
            candidates.push(path);
        }
    }
    candidates.extend(git_install_paths_from_registry());
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(base) = std::env::var_os(var) {
            let git = PathBuf::from(base).join("Git");
            candidates.push(git.join("bin").join("bash.exe"));
            candidates.push(git.join("usr").join("bin").join("bash.exe"));
        }
    }
    if let Some(local) = std::env::var_os("LocalAppData") {
        let git = PathBuf::from(local).join("Programs").join("Git");
        candidates.push(git.join("bin").join("bash.exe"));
        candidates.push(git.join("usr").join("bin").join("bash.exe"));
    }
    candidates
}

fn gather_pwsh_candidates() -> Vec<PathBuf> {
    let mut candidates = collect_in_path("pwsh.exe");
    for var in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(base) = std::env::var_os(var) {
            candidates.push(
                PathBuf::from(base)
                    .join("PowerShell")
                    .join("7")
                    .join("pwsh.exe"),
            );
        }
    }
    if let Some(local) = std::env::var_os("LocalAppData") {
        candidates.push(
            PathBuf::from(local)
                .join("Microsoft")
                .join("WindowsApps")
                .join("pwsh.exe"),
        );
    }
    candidates
}

fn gather_ps5_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(sys_root) = std::env::var_os("SystemRoot") {
        candidates.push(
            PathBuf::from(sys_root)
                .join("System32")
                .join("WindowsPowerShell")
                .join("v1.0")
                .join("powershell.exe"),
        );
    }
    candidates.extend(collect_in_path("powershell.exe"));
    candidates
}

fn detect_shell_uncached() -> Option<ShellInfo> {
    let git_candidates = gather_git_bash_candidates();
    let pwsh_candidates = gather_pwsh_candidates();
    let ps5_candidates = gather_ps5_candidates();

    let (kind, exe) =
        select_shell_from_candidates(&git_candidates, &pwsh_candidates, &ps5_candidates)?;
    let display_name = match kind {
        ShellKind::GitBash => "Git Bash".to_owned(),
        ShellKind::Pwsh => "PowerShell 7".to_owned(),
        ShellKind::Powershell5 => "PowerShell 5".to_owned(),
    };
    let version = probe_version(kind, &exe);
    Some(ShellInfo {
        kind,
        executable: exe.to_string_lossy().into_owned(),
        version,
        display_name,
    })
}

fn probe_version(kind: ShellKind, exe: &Path) -> Option<String> {
    let mut cmd = Command::new(exe);
    apply_safe_base_env(&mut cmd);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    match kind {
        ShellKind::GitBash => {
            cmd.args(["--version"]);
        }
        ShellKind::Pwsh => {
            cmd.args([
                "-NoLogo",
                "-NoProfile",
                "-Command",
                "$PSVersionTable.PSVersion.ToString()",
            ]);
        }
        ShellKind::Powershell5 => {
            cmd.args([
                "-NoLogo",
                "-NoProfile",
                "-Command",
                "$PSVersionTable.PSVersion.ToString()",
            ]);
        }
    }
    cmd.stdin(Stdio::null());
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout);
    text.lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(ToOwned::to_owned)
}

fn apply_safe_base_env(cmd: &mut Command) {
    const ALLOWED_VARS: &[&str] = &[
        "SystemRoot",
        "WINDIR",
        "COMSPEC",
        "PATHEXT",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "HOMEDRIVE",
        "HOMEPATH",
        "PATH",
        "PROCESSOR_ARCHITECTURE",
        "NUMBER_OF_PROCESSORS",
        "OS",
        "APPDATA",
        "LOCALAPPDATA",
        "PROGRAMFILES",
        "ProgramFiles(x86)",
        "COMMONPROGRAMFILES",
        "HOME",
        "LANG",
    ];
    let preserved: Vec<(OsString, OsString)> = ALLOWED_VARS
        .iter()
        .filter_map(|name| std::env::var_os(name).map(|val| (OsString::from(name), val)))
        .collect();
    cmd.env_clear();
    for (k, v) in preserved {
        cmd.env(k, v);
    }
}

fn resolve_cwd(root: &WorkRoot, cwd: Option<&WorkPath>) -> Result<(PathBuf, String)> {
    match cwd {
        None => Ok((root.path().to_path_buf(), ".".to_owned())),
        Some(rel) => {
            let entry = root.inspect_entry(rel)?;
            if !entry.is_dir {
                return Err(Error::InvalidPath("工作目录必须是作品内的文件夹。".into()));
            }
            Ok((root.path().join(rel.as_str()), rel.to_string()))
        }
    }
}

fn read_capped_stream<R: Read>(mut reader: R, cap: usize) -> (Vec<u8>, bool) {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if buf.len() < cap {
                    let room = cap - buf.len();
                    let take = n.min(room);
                    buf.extend_from_slice(&chunk[..take]);
                    if take < n {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
        }
    }
    (buf, truncated)
}

#[cfg(windows)]
struct JobObject(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl JobObject {
    fn new() -> Option<Self> {
        use std::mem::size_of;
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JobObjectExtendedLimitInformation,
            SetInformationJobObject,
        };

        // SAFETY: 调用 Win32 CreateJobObjectW 与 SetInformationJobObject，无悬垂指针。
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const info).cast(),
                u32::try_from(size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>()).ok()?,
            );
            if ok == 0 {
                windows_sys::Win32::Foundation::CloseHandle(handle);
                return None;
            }
            Some(Self(handle))
        }
    }

    fn assign(&self, child: &std::process::Child) {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;

        // SAFETY: `child` 为有效子进程句柄，`self.0` 为有效 Job 句柄。
        unsafe {
            let _ = AssignProcessToJobObject(self.0, child.as_raw_handle());
        }
    }
}

#[cfg(windows)]
impl Drop for JobObject {
    fn drop(&mut self) {
        // SAFETY: 释放由 CreateJobObjectW 创建的句柄；设置 KILL_ON_JOB_CLOSE 后会自动结束关联子进程树。
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

pub struct CommandOptions<'a> {
    pub read_only: bool,
    pub command: &'a str,
    pub cwd: Option<&'a WorkPath>,
    pub timeout_seconds: Option<u32>,
    pub cancel_flag: Option<&'a AtomicBool>,
}

pub fn run_command(
    root: &WorkRoot,
    db: &WorkDb,
    manifest: &Manifest,
    options: CommandOptions<'_>,
) -> Result<CommandOutcome> {
    let CommandOptions {
        read_only,
        command,
        cwd,
        timeout_seconds,
        cancel_flag,
    } = options;
    let trimmed = command.trim();
    if trimmed.is_empty() || command.len() > MAX_COMMAND_LEN || command.contains('\0') {
        return Err(Error::InvalidPath(
            "命令不能为空、不能包含空字符，且长度不能超过 4096 字符。".into(),
        ));
    }

    let shell = detect_shell().ok_or_else(|| {
        Error::Io(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "未在本机检测到可用的命令行环境。",
        ))
    })?;
    let (work_dir, cwd_label) = resolve_cwd(root, cwd)?;
    let timeout = Duration::from_secs(u64::from(
        timeout_seconds
            .unwrap_or(DEFAULT_TIMEOUT_SECS)
            .clamp(1, MAX_TIMEOUT_SECS),
    ));

    let mut cmd = Command::new(&shell.executable);
    apply_safe_base_env(&mut cmd);
    cmd.current_dir(&work_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }

    match shell.kind {
        ShellKind::GitBash => {
            cmd.env("LC_ALL", "C.UTF-8")
                .env("LANG", "C.UTF-8")
                .env("MSYS_NO_PATHCONV", "1");
            cmd.args(["--noprofile", "--norc", "-c", command]);
        }
        ShellKind::Pwsh | ShellKind::Powershell5 => {
            let wrapped = format!(
                "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); \
                 [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); \
                 $OutputEncoding = [System.Text.UTF8Encoding]::new($false); \
                 {command}"
            );
            cmd.args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                &wrapped,
            ]);
        }
    }

    let mut child = cmd.spawn()?;
    #[cfg(windows)]
    let job = JobObject::new();
    #[cfg(windows)]
    if let Some(ref job) = job {
        job.assign(&child);
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let stdout_handle =
        std::thread::spawn(move || stdout_pipe.map(|r| read_capped_stream(r, MAX_STREAM_BYTES)));
    let stderr_handle =
        std::thread::spawn(move || stderr_pipe.map(|r| read_capped_stream(r, MAX_STREAM_BYTES)));

    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    let mut cancelled = false;
    let status = loop {
        if cancel_flag.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
            cancelled = true;
            #[cfg(windows)]
            drop(job);
            let _ = child.kill();
            break child.wait().ok();
        }
        match child.try_wait()? {
            Some(status) => break Some(status),
            None => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    #[cfg(windows)]
                    drop(job);
                    let _ = child.kill();
                    break child.wait().ok();
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    };

    let (stdout_bytes, stdout_trunc) = stdout_handle.join().ok().flatten().unwrap_or_default();
    let (stderr_bytes, stderr_trunc) = stderr_handle.join().ok().flatten().unwrap_or_default();

    let stdout = String::from_utf8_lossy(&stdout_bytes).into_owned();
    let stderr = String::from_utf8_lossy(&stderr_bytes).into_owned();
    let exit_code = status.and_then(|s| s.code());
    let truncated = stdout_trunc || stderr_trunc;

    if !read_only && let Err(err) = scan_work(root, db, manifest) {
        tracing::warn!(error = %err, cwd = %cwd_label, "命令执行后刷新作品索引失败");
    }

    tracing::info!(
        shell_kind = ?shell.kind,
        cwd = %cwd_label,
        exit_code = ?exit_code,
        timed_out,
        cancelled,
        stdout_len = stdout.len(),
        stderr_len = stderr.len(),
        "Agent 命令行工具执行完成"
    );

    Ok(CommandOutcome {
        shell_kind: shell.kind,
        shell_name: shell.display_name,
        cwd: cwd_label,
        exit_code,
        timed_out,
        cancelled,
        stdout,
        stderr,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::work::create_work;

    #[test]
    fn prefers_git_bash_over_pwsh_and_ps5_and_rejects_wsl_stub() {
        let tmp = tempfile::tempdir().unwrap();
        let git_bash = tmp.path().join("Git").join("bin").join("bash.exe");
        let pwsh = tmp.path().join("pwsh.exe");
        let ps5 = tmp.path().join("powershell.exe");
        std::fs::create_dir_all(git_bash.parent().unwrap()).unwrap();
        std::fs::write(&git_bash, b"").unwrap();
        std::fs::write(&pwsh, b"").unwrap();
        std::fs::write(&ps5, b"").unwrap();

        let wsl_stub = PathBuf::from(r"C:\Windows\System32\bash.exe");
        assert!(is_wsl_bash_stub(&wsl_stub));

        let picked = select_shell_from_candidates(
            std::slice::from_ref(&wsl_stub),
            std::slice::from_ref(&pwsh),
            std::slice::from_ref(&ps5),
        )
        .unwrap();
        assert_eq!(picked.0, ShellKind::Pwsh);

        let picked_git = select_shell_from_candidates(
            &[wsl_stub, git_bash.clone()],
            &[pwsh],
            std::slice::from_ref(&ps5),
        )
        .unwrap();
        assert_eq!(picked_git, (ShellKind::GitBash, git_bash));

        let picked_ps5 =
            select_shell_from_candidates(&[], &[], std::slice::from_ref(&ps5)).unwrap();
        assert_eq!(picked_ps5, (ShellKind::Powershell5, ps5));
    }

    #[test]
    fn runs_utf8_command_in_work_root_and_rejects_invalid_cwd() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "命令测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        let missing_dir = WorkPath::new("不存在目录").unwrap();
        assert!(
            run_command(
                &root,
                &db,
                &manifest,
                CommandOptions {
                    read_only: false,
                    command: "echo hi",
                    cwd: Some(&missing_dir),
                    timeout_seconds: None,
                    cancel_flag: None,
                },
            )
            .is_err()
        );

        let outcome = run_command(
            &root,
            &db,
            &manifest,
            CommandOptions {
                read_only: false,
                command: "echo 微火Zembla",
                cwd: None,
                timeout_seconds: Some(10),
                cancel_flag: None,
            },
        )
        .unwrap();
        assert_eq!(outcome.exit_code, Some(0));
        assert!(!outcome.timed_out);
        assert!(!outcome.cancelled);
        assert!(outcome.stdout.contains("微火Zembla"));
    }

    #[test]
    fn cancels_running_command_promptly() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = create_work(tmp.path(), "取消测试", vec![]).unwrap();
        let root = WorkRoot::new(&dir).unwrap();
        let manifest: Manifest =
            serde_json::from_slice(&root.read(&WorkPath::new("zembla.json").unwrap()).unwrap())
                .unwrap();
        let db = WorkDb::open_in_memory().unwrap();

        let flag = AtomicBool::new(true);
        let outcome = run_command(
            &root,
            &db,
            &manifest,
            CommandOptions {
                read_only: false,
                command: "echo should_cancel",
                cwd: None,
                timeout_seconds: Some(10),
                cancel_flag: Some(&flag),
            },
        )
        .unwrap();
        assert!(outcome.cancelled);
    }
}
