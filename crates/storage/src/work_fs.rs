//! 作品内文件操作的路径安全边界（T1.3a）。
//!
//! 所有按 [`WorkPath`] 读写作品内容的操作都应经过 [`WorkRoot`]：
//!
//! 1. 作品根由用户选择，视为可信；打开时先规范化。
//! 2. 从根开始逐段打开目录，并**持有每一段的目录句柄直到操作结束**。
//!    Windows 上句柄不授予 `FILE_SHARE_DELETE`，持有期间其他程序无法
//!    改名、删除或替换这些目录，从而关闭「检查后被换成链接」的窗口。
//! 3. 每一段都以「不跟随链接」的方式打开，再对已打开的句柄检查：
//!    符号链接、junction 等「名称代理」类重解析点一律拒绝；OneDrive
//!    等网盘占位符属于非代理类重解析点，允许通过。
//! 4. 读取时最终文件同样不跟随链接打开并在句柄上检查；写入时在已
//!    持有的父目录中创建临时文件，再用 [`atomic_write`](crate::atomic_write)
//!    替换目标。替换只改动目录项，不会穿过链接写到作品外。
//!
//! 已知边界（见 docs 04 §1.1）：
//! - 硬链接无法区分作品内外，读取会读到共享内容；写入采用替换，
//!   不会改动作品外的同一文件。
//! - 非 Windows 平台只用于开发测试：会拒绝符号链接，但不提供抗并发
//!   替换保证。
//! - 网络文件系统是否遵守共享模式取决于服务端，不作保证。
use crate::{Error, Result};
use std::{
    fs, io,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use zembla_core::path::WorkPath;

/// 扫描得到的单个作品磁盘文件。
#[derive(Debug, Clone)]
pub struct ScannedDiskFile {
    pub path: WorkPath,
    pub bytes: Vec<u8>,
    pub mtime_ns: i64,
}

/// 文件区使用的磁盘条目，枚举时不读取文件内容。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkEntry {
    pub path: WorkPath,
    pub is_dir: bool,
}

/// 扫描目录树时的跳过统计。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct WalkSummary {
    pub skipped_links: usize,
    pub skipped_invalid_paths: usize,
}

/// 作品私有目录名；作品内路径不得以任何别名指向它。
const PRIVATE_DIR: &str = ".zembla";

/// 已规范化的可信作品根目录。
#[derive(Debug, Clone)]
pub struct WorkRoot {
    root: PathBuf,
}

/// 从作品根到某个目录的已打开句柄链；释放时一并关闭。
struct DirChain {
    _guards: Vec<DirGuard>,
    path: PathBuf,
}

enum TrashTarget {
    Entry,
    File,
    EmptyDirectory,
}

impl WorkRoot {
    /// `root` 必须是已存在文件夹的绝对路径。
    pub fn new(root: &Path) -> Result<Self> {
        if !root.is_absolute() {
            return Err(Error::InvalidPath("请选择有效的作品文件夹".into()));
        }
        let root = dunce::canonicalize(root)?;
        // 立即打开一次，确认它是文件夹且不是链接。
        DirGuard::open(&root)?;
        Ok(Self { root })
    }

    /// 作品根的规范路径。
    pub fn path(&self) -> &Path {
        &self.root
    }

    /// 仅读取作品内文件头部至多 `max_bytes` 字节（不跟随链接），用于快速提取 frontmatter。
    pub fn read_head(&self, path: &WorkPath, max_bytes: usize) -> Result<Vec<u8>> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let file = open_file_nofollow(&chain.path.join(name))?;
        let mut bytes = Vec::with_capacity(max_bytes.min(4096));
        file.take(max_bytes as u64).read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    /// Agent recycle operations are limited to ordinary files with a single
    /// hard link. A hard-linked file may also have a name outside this work.
    pub(crate) fn read_recyclable_file(
        &self,
        path: &WorkPath,
        max_bytes: usize,
    ) -> Result<Vec<u8>> {
        if !self.exists_exact_case(path)? {
            return Err(Error::InvalidPath(
                "文件路径已变化，请重新列出作品文件。".into(),
            ));
        }
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let target = chain.path.join(name);
        if !fs::symlink_metadata(&target)?.is_file() {
            return Err(Error::InvalidPath("只允许回收单个普通文件。".into()));
        }
        let file = open_file_nofollow(&target)?;
        require_single_link_file(&file)?;
        let mut bytes = Vec::with_capacity(max_bytes.min(4096));
        file.take(max_bytes as u64).read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    /// Read at most one bounded window from the end, without following links.
    /// Drop a leading partial line if complete lines follow. For a single long
    /// UTF-8 paragraph keep the suffix starting at a code point boundary.
    pub(crate) fn read_tail_lines(&self, path: &WorkPath, max_bytes: usize) -> Result<Vec<u8>> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let mut file = open_file_nofollow(&chain.path.join(name))?;
        let offset = file.metadata()?.len().saturating_sub(max_bytes as u64);
        file.seek(SeekFrom::Start(offset))?;
        let mut bytes = Vec::new();
        file.take(max_bytes as u64).read_to_end(&mut bytes)?;
        if offset > 0 {
            let start = bytes
                .iter()
                .position(|&b| b == b'\n')
                .filter(|i| i + 1 < bytes.len())
                .map_or_else(
                    || bytes.iter().take_while(|b| (**b & 0xc0) == 0x80).count(),
                    |i| i + 1,
                );
            bytes.drain(..start);
        }
        Ok(bytes)
    }

    /// 读取作品内文件的全部字节。
    pub fn read(&self, path: &WorkPath) -> Result<Vec<u8>> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let mut file = open_file_nofollow(&chain.path.join(name))?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    /// 原子写入作品内文件；父目录必须已存在。
    pub fn write(&self, path: &WorkPath, bytes: &[u8]) -> Result<()> {
        self.write_with_hook(path, bytes, || {})
    }

    pub(crate) fn write_with_hook<F: FnOnce()>(
        &self,
        path: &WorkPath,
        bytes: &[u8],
        before_replace: F,
    ) -> Result<()> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let target = chain.path.join(name);
        match fs::symlink_metadata(&target) {
            Ok(meta) if meta.is_dir() => {
                return Err(Error::InvalidPath("目标位置是一个文件夹".into()));
            }
            _ => {}
        }
        crate::atomic::atomic_write_with_hook(&target, bytes, before_replace)
        // chain 在此之后才释放，替换期间父目录无法被改名或替换。
    }

    /// 在经过校验的父目录内独占创建空文件。
    pub(crate) fn create_empty_file(&self, path: &WorkPath) -> Result<WorkPath> {
        self.create_file(path, &[])
    }

    pub(crate) fn create_file(&self, path: &WorkPath, bytes: &[u8]) -> Result<WorkPath> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let target = dunce::canonicalize(&chain.path)?.join(name);
        let relative = target
            .strip_prefix(&self.root)
            .map_err(|_| Error::InvalidPath("新建位置超出作品目录。".into()))?;
        let relative = WorkPath::new(relative.to_string_lossy().replace('\\', "/"))?;
        if bytes.is_empty() {
            crate::atomic::atomic_create_empty(&target)?;
        } else {
            crate::atomic::atomic_create(&target, bytes)?;
        }
        Ok(relative)
    }

    /// 新建一个文件夹；父目录必须已存在，已存在时返回 [`Error::AlreadyExists`]。
    pub fn create_dir(&self, path: &WorkPath) -> Result<()> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let target = chain.path.join(name);
        match fs::create_dir(&target) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Err(Error::AlreadyExists),
            Err(e) => return Err(e.into()),
        }
        // 确认新建的确实是普通文件夹（防止并发抢先放入链接）。
        DirGuard::open(&target)?;
        Ok(())
    }

    /// 逐级新建文件夹；已存在的普通文件夹视为成功。
    pub fn create_dir_all(&self, path: &WorkPath) -> Result<()> {
        let segments: Vec<&str> = path.as_str().split('/').collect();
        self.walk(&segments, true).map(drop)
    }

    /// 打开作品私有目录前的检查：`.zembla` 若存在，必须是普通文件夹。
    pub fn check_private_dir(&self) -> Result<()> {
        let private = self.root.join(PRIVATE_DIR);
        match fs::symlink_metadata(&private) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
            Ok(_) => DirGuard::open(&private).map(drop),
        }
    }

    /// 检查路径是否在磁盘上以精确大小写存在（不跟随符号链接或 junction）。
    pub fn exists_exact_case(&self, path: &WorkPath) -> Result<bool> {
        let mut _guards = vec![DirGuard::open(&self.root)?];
        let mut current = self.root.clone();
        let segments: Vec<&str> = path.as_str().split('/').collect();
        for (idx, seg) in segments.iter().enumerate() {
            let mut found = false;
            for item in fs::read_dir(&current)? {
                let entry = item?;
                if entry.file_name().to_str() == Some(*seg) {
                    found = true;
                    break;
                }
            }
            if !found {
                return Ok(false);
            }
            current.push(seg);
            let meta = match fs::symlink_metadata(&current) {
                Ok(m) => m,
                Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
                Err(e) => return Err(e.into()),
            };
            if is_surrogate_entry(&current, &meta)? {
                return Err(link_rejected());
            }
            if idx + 1 < segments.len() {
                if !meta.is_dir() {
                    return Ok(false);
                }
                _guards.push(DirGuard::open(&current)?);
            }
        }
        Ok(true)
    }

    /// 读取受管文件的最后修改时间（纳秒，不跟随链接）。
    pub fn modified_ns(&self, path: &WorkPath) -> Result<i64> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let file = open_file_nofollow(&chain.path.join(name))?;
        modified_ns(&file.metadata()?)
    }

    /// 读取受管文件的字节大小（不跟随链接）。
    pub fn file_size(&self, path: &WorkPath) -> Result<u64> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let file = open_file_nofollow(&chain.path.join(name))?;
        Ok(file.metadata()?.len())
    }

    /// 安全重命名或移动作品内的文件/文件夹（目标不得已存在；只改大小写须由调用方拆成两步）。
    pub fn rename_direct(&self, from: &WorkPath, to: &WorkPath) -> Result<()> {
        if from == to {
            return Err(Error::InvalidPath("源路径和目标路径相同".into()));
        }
        let (from_dirs, from_name) = split(from);
        let (to_dirs, to_name) = split(to);
        let from_chain = self.walk(&from_dirs, false)?;
        let to_chain = self.walk(&to_dirs, false)?;
        let from_target = from_chain.path.join(from_name);
        let to_target = to_chain.path.join(to_name);
        let from_meta = fs::symlink_metadata(&from_target)?;
        if is_surrogate_entry(&from_target, &from_meta)? {
            return Err(link_rejected());
        }
        match fs::symlink_metadata(&to_target) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
            Ok(_) => return Err(Error::AlreadyExists),
        }
        let _from_guard = crate::watcher::global_self_write_registry().register(&from_target);
        let _to_guard = crate::watcher::global_self_write_registry().register(&to_target);
        rename_with_retry(&from_target, &to_target)?;
        if let Err(err) = crate::atomic::sync_parent(&to_chain.path) {
            tracing::warn!(error = %err, path = %to, "重命名后同步目标父目录失败");
        }
        if from_chain.path != to_chain.path
            && let Err(err) = crate::atomic::sync_parent(&from_chain.path)
        {
            tracing::warn!(error = %err, path = %from, "重命名后同步源父目录失败");
        }
        Ok(())
    }

    /// 将作品内的文件或文件夹移入系统回收站（不存在时幂等返回 `Ok(())`）。
    pub fn trash_entry(&self, path: &WorkPath) -> Result<()> {
        self.trash_entry_impl(path, TrashTarget::Entry)
    }

    pub(crate) fn trash_file(&self, path: &WorkPath) -> Result<()> {
        self.trash_entry_impl(path, TrashTarget::File)
    }

    pub(crate) fn trash_empty_dir(&self, path: &WorkPath) -> Result<()> {
        self.trash_entry_impl(path, TrashTarget::EmptyDirectory)
    }

    fn trash_entry_impl(&self, path: &WorkPath, expected: TrashTarget) -> Result<()> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let target = chain.path.join(name);
        match fs::symlink_metadata(&target) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.into()),
            Ok(meta) => {
                if is_surrogate_entry(&target, &meta)? {
                    return Err(link_rejected());
                }
                match expected {
                    TrashTarget::File if !meta.is_file() => {
                        return Err(Error::InvalidPath(
                            "文件类型已变化，请重新确认删除。".into(),
                        ));
                    }
                    TrashTarget::EmptyDirectory
                        if !meta.is_dir()
                            || fs::read_dir(&target)?.next().transpose()?.is_some() =>
                    {
                        return Err(Error::InvalidPath(
                            "文件夹内容已变化，请重新确认删除。".into(),
                        ));
                    }
                    _ => {}
                }
            }
        }
        let _trash_guard = crate::watcher::global_self_write_registry().register(&target);
        trash::delete(&target).map_err(|err| Error::Io(io::Error::other(err.to_string())))?;
        Ok(())
    }

    /// 列出目录中的安全子项。删除预览使用严格模式，遇到无法安全列出的条目时拒绝。
    pub(crate) fn list_directory_entries(
        &self,
        dir: &WorkPath,
        strict: bool,
    ) -> Result<Vec<WorkEntry>> {
        let segments: Vec<&str> = dir.as_str().split('/').collect();
        let chain = self.walk(&segments, false)?;
        let mut entries = Vec::new();
        collect_directory_entries(&chain.path, dir, strict, &mut entries)?;
        entries.sort_by(|a, b| a.path.as_str().cmp(b.path.as_str()));
        Ok(entries)
    }

    pub(crate) fn inspect_entry(&self, path: &WorkPath) -> Result<WorkEntry> {
        let (dirs, name) = split(path);
        let chain = self.walk(&dirs, false)?;
        let target = chain.path.join(name);
        let metadata = fs::symlink_metadata(&target)?;
        if is_surrogate_entry(&target, &metadata)? {
            return Err(link_rejected());
        }
        if !metadata.is_dir() && !metadata.is_file() {
            return Err(Error::InvalidPath("目标不是普通文件或文件夹。".into()));
        }
        Ok(WorkEntry {
            path: path.clone(),
            is_dir: metadata.is_dir(),
        })
    }

    /// 安全遍历作品根下所有受管与普通文件（不跟随符号链接或 junction）。
    ///
    /// 忽略 `.zembla/`、`*.tmp`、`desktop.ini`、`Thumbs.db`。遇到符号链接或
    /// junction 时跳过并记录在 [`WalkSummary`]，不向外逃逸，也不修改任何文件。
    pub fn walk_files(&self) -> Result<(Vec<ScannedDiskFile>, WalkSummary)> {
        let root_guard = DirGuard::open(&self.root)?;
        let mut files = Vec::new();
        let mut summary = WalkSummary::default();
        walk_dir(&self.root, "", root_guard, &mut files, &mut summary)?;
        files.sort_by(|a, b| a.path.as_str().cmp(b.path.as_str()));
        Ok((files, summary))
    }

    pub(crate) fn with_existing_subdirectory<T>(
        &self,
        folder: &WorkPath,
        run: impl FnOnce(&Path) -> Result<T>,
    ) -> Result<T> {
        let dirs: Vec<_> = folder.as_str().split('/').collect();
        let chain = self.walk(&dirs, false)?;
        run(&chain.path)
    }

    // The caller chooses the fixed filename; never route generic agent file tools here.
    pub(crate) fn with_private_metadata<T>(
        &self,
        run: impl FnOnce(&Self) -> Result<T>,
    ) -> Result<T> {
        let chain = self.walk(&[PRIVATE_DIR], false)?;
        run(&Self {
            root: chain.path.clone(),
        })
    }

    /// Hold the root and both directory guards for the entire private operation.
    pub(crate) fn with_attachments<T>(
        &self,
        create: bool,
        run: impl FnOnce(&Self) -> Result<T>,
    ) -> Result<T> {
        let chain = self.walk(&[PRIVATE_DIR, "attachments"], create)?;
        run(&Self {
            root: chain.path.clone(),
        })
    }

    fn walk(&self, segments: &[&str], create: bool) -> Result<DirChain> {
        let mut guards = vec![DirGuard::open(&self.root)?];
        let mut current = self.root.clone();
        for segment in segments {
            current.push(segment);
            if create {
                match fs::create_dir(&current) {
                    Ok(()) => {}
                    Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                    Err(e) => return Err(e.into()),
                }
            }
            guards.push(DirGuard::open(&current)?);
        }
        Ok(DirChain {
            _guards: guards,
            path: current,
        })
    }
}

fn split(path: &WorkPath) -> (Vec<&str>, &str) {
    let mut segments: Vec<&str> = path.as_str().split('/').collect();
    // WorkPath 保证非空且每段非空。
    let name = segments.pop().unwrap_or_default();
    (segments, name)
}

fn link_rejected() -> Error {
    Error::InvalidPath(
        "作品中有指向其他位置的快捷链接（符号链接或 junction），为保护文件已停止操作".into(),
    )
}

fn private_alias_rejected() -> Error {
    Error::InvalidPath("路径指向作品的私有数据目录".into())
}

/// 持有的目录句柄。
struct DirGuard {
    _file: fs::File,
}

#[cfg(windows)]
mod sys {
    use super::*;
    use std::{
        ffi::c_void,
        os::windows::{ffi::OsStringExt, fs::OpenOptionsExt, io::AsRawHandle},
    };

    pub const FILE_LIST_DIRECTORY: u32 = 0x1;
    pub const FILE_READ_ATTRIBUTES: u32 = 0x80;
    pub const SYNCHRONIZE: u32 = 0x0010_0000;
    pub const FILE_SHARE_READ: u32 = 0x1;
    pub const FILE_SHARE_WRITE: u32 = 0x2;
    pub const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
    pub const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    const FILE_ATTRIBUTE_TAG_INFO_CLASS: i32 = 9;
    const FILE_STANDARD_INFO_CLASS: i32 = 1;
    /// IsReparseTagNameSurrogate：符号链接、junction 等指向别处的重解析点。
    const NAME_SURROGATE_BIT: u32 = 0x2000_0000;

    #[repr(C)]
    struct FileAttributeTagInfo {
        attributes: u32,
        reparse_tag: u32,
    }

    #[repr(C)]
    struct FileStandardInfo {
        allocation_size: i64,
        end_of_file: i64,
        number_of_links: u32,
        delete_pending: u8,
        directory: u8,
    }

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetFileInformationByHandleEx(
            file: *mut c_void,
            class: i32,
            info: *mut c_void,
            size: u32,
        ) -> i32;
        fn GetFinalPathNameByHandleW(file: *mut c_void, buf: *mut u16, len: u32, flags: u32)
        -> u32;
    }

    pub struct Info {
        pub is_dir: bool,
        pub is_surrogate: bool,
    }

    pub fn info(file: &fs::File) -> io::Result<Info> {
        let mut info = FileAttributeTagInfo {
            attributes: 0,
            reparse_tag: 0,
        };
        // SAFETY: 句柄有效；缓冲区大小与 FILE_ATTRIBUTE_TAG_INFO 一致。
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FILE_ATTRIBUTE_TAG_INFO_CLASS,
                (&mut info as *mut FileAttributeTagInfo).cast(),
                std::mem::size_of::<FileAttributeTagInfo>() as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        let reparse = info.attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0;
        Ok(Info {
            is_dir: info.attributes & FILE_ATTRIBUTE_DIRECTORY != 0,
            is_surrogate: reparse && info.reparse_tag & NAME_SURROGATE_BIT != 0,
        })
    }

    pub fn link_count(file: &fs::File) -> io::Result<u32> {
        let mut details: FileStandardInfo = unsafe { std::mem::zeroed() };
        // SAFETY: the handle is valid and the buffer matches FILE_STANDARD_INFO.
        let ok = unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FILE_STANDARD_INFO_CLASS,
                (&mut details as *mut FileStandardInfo).cast(),
                std::mem::size_of::<FileStandardInfo>() as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(details.number_of_links)
    }

    /// 句柄对应对象的真实（长）文件名，用于识别 8.3 短名等别名。
    pub fn final_name(file: &fs::File) -> io::Result<Option<std::ffi::OsString>> {
        let mut buf = vec![0u16; 512];
        loop {
            // SAFETY: 句柄有效，缓冲区长度如实传入。
            let len = unsafe {
                GetFinalPathNameByHandleW(
                    file.as_raw_handle(),
                    buf.as_mut_ptr(),
                    buf.len() as u32,
                    0,
                )
            } as usize;
            if len == 0 {
                return Err(io::Error::last_os_error());
            }
            if len < buf.len() {
                let path = PathBuf::from(std::ffi::OsString::from_wide(&buf[..len]));
                return Ok(path.file_name().map(|n| n.to_owned()));
            }
            buf.resize(len + 1, 0);
        }
    }

    pub fn open_dir(path: &Path) -> io::Result<fs::File> {
        fs::OpenOptions::new()
            .access_mode(FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | SYNCHRONIZE)
            // 不含 FILE_SHARE_DELETE：持有期间该目录不能被改名、删除或替换。
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
    }

    pub fn open_file(path: &Path) -> io::Result<fs::File> {
        fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
    }

    pub fn open_reparse_attributes(path: &Path) -> io::Result<fs::File> {
        fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES | SYNCHRONIZE)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
            .open(path)
    }
}

impl DirGuard {
    #[cfg(windows)]
    fn open(path: &Path) -> Result<Self> {
        let file = sys::open_dir(path)?;
        let info = sys::info(&file)?;
        if info.is_surrogate {
            return Err(link_rejected());
        }
        if !info.is_dir {
            return Err(Error::InvalidPath("路径中的某一段不是文件夹".into()));
        }
        if sys::final_name(&file)?.is_some_and(|n| n.eq_ignore_ascii_case(PRIVATE_DIR))
            && path.file_name().is_some_and(|n| n != PRIVATE_DIR)
        {
            return Err(private_alias_rejected());
        }
        Ok(Self { _file: file })
    }

    #[cfg(not(windows))]
    fn open(path: &Path) -> Result<Self> {
        let meta = fs::symlink_metadata(path)?;
        if meta.file_type().is_symlink() {
            return Err(link_rejected());
        }
        if !meta.is_dir() {
            return Err(Error::InvalidPath("路径中的某一段不是文件夹".into()));
        }
        Ok(Self {
            _file: fs::File::open(path)?,
        })
    }
}

#[cfg(windows)]
fn rename_with_retry(from: &Path, to: &Path) -> Result<()> {
    crate::atomic::retry_windows_move(|| fs::rename(from, to), std::thread::sleep)
}

#[cfg(not(windows))]
fn rename_with_retry(from: &Path, to: &Path) -> Result<()> {
    fs::rename(from, to)?;
    Ok(())
}

#[cfg(windows)]
fn open_file_nofollow(path: &Path) -> Result<fs::File> {
    let file = sys::open_file(path)?;
    let info = sys::info(&file)?;
    if info.is_surrogate {
        return Err(link_rejected());
    }
    if info.is_dir {
        return Err(Error::InvalidPath("目标位置是一个文件夹".into()));
    }
    Ok(file)
}

fn require_single_link_file(file: &fs::File) -> Result<()> {
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(Error::InvalidPath("只允许回收单个普通文件。".into()));
    }
    #[cfg(windows)]
    let links = u64::from(sys::link_count(file)?);
    #[cfg(unix)]
    let links = {
        use std::os::unix::fs::MetadataExt;
        metadata.nlink()
    };
    #[cfg(not(any(windows, unix)))]
    let links = 0;
    if links != 1 {
        return Err(Error::InvalidPath("不能回收具有其他硬链接的文件。".into()));
    }
    Ok(())
}

#[cfg(not(windows))]
fn open_file_nofollow(path: &Path) -> Result<fs::File> {
    let meta = fs::symlink_metadata(path)?;
    if meta.file_type().is_symlink() {
        return Err(link_rejected());
    }
    if meta.is_dir() {
        return Err(Error::InvalidPath("目标位置是一个文件夹".into()));
    }
    Ok(fs::File::open(path)?)
}

fn is_ignored_file_name(name: &str) -> bool {
    if name.eq_ignore_ascii_case("desktop.ini") || name.eq_ignore_ascii_case("Thumbs.db") {
        return true;
    }
    let len = name.len();
    len >= 4 && name.is_char_boundary(len - 4) && name[len - 4..].eq_ignore_ascii_case(".tmp")
}

fn collect_directory_entries(
    dir: &Path,
    prefix: &WorkPath,
    strict: bool,
    out: &mut Vec<WorkEntry>,
) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let Ok(path) = name
            .to_str()
            .ok_or_else(|| Error::InvalidPath("目录内有无法识别的文件名。".into()))
            .and_then(|name| WorkPath::new(format!("{prefix}/{name}")).map_err(Error::from))
        else {
            if strict {
                return Err(Error::InvalidPath("目录内有无法安全处理的路径。".into()));
            }
            continue;
        };
        let disk_path = entry.path();
        let metadata = match fs::symlink_metadata(&disk_path) {
            Err(error) if !strict && error.kind() == io::ErrorKind::NotFound => continue,
            result => result?,
        };
        if is_surrogate_entry(&disk_path, &metadata)? {
            if strict {
                return Err(link_rejected());
            }
            continue;
        }
        if metadata.is_dir() {
            let guard = match DirGuard::open(&disk_path) {
                Err(Error::InvalidPath(_)) if !strict => continue,
                Err(Error::Io(error)) if !strict && error.kind() == io::ErrorKind::NotFound => {
                    continue;
                }
                result => result?,
            };
            collect_directory_entries(&disk_path, &path, strict, out)?;
            drop(guard);
        } else if !metadata.is_file() {
            if strict {
                return Err(Error::InvalidPath("目录内有无法安全处理的条目。".into()));
            }
            continue;
        }
        out.push(WorkEntry {
            path,
            is_dir: metadata.is_dir(),
        });
    }
    Ok(())
}

fn is_surrogate_entry(path: &Path, meta: &fs::Metadata) -> Result<bool> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
            return Ok(false);
        }
        let handle = sys::open_reparse_attributes(path)?;
        Ok(sys::info(&handle)?.is_surrogate)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Ok(meta.file_type().is_symlink())
    }
}

fn modified_ns(meta: &fs::Metadata) -> Result<i64> {
    let modified = meta.modified()?;
    match modified.duration_since(UNIX_EPOCH) {
        Ok(d) => Ok(i64::try_from(d.as_nanos()).unwrap_or(i64::MAX)),
        Err(err) => {
            let nanos = i64::try_from(err.duration().as_nanos()).unwrap_or(i64::MAX);
            Ok(nanos.saturating_neg())
        }
    }
}

fn walk_dir(
    dir: &Path,
    prefix: &str,
    _guard: DirGuard,
    out: &mut Vec<ScannedDiskFile>,
    summary: &mut WalkSummary,
) -> Result<()> {
    let mut entries = Vec::new();
    for item in fs::read_dir(dir)? {
        entries.push(item?);
    }
    entries.sort_by_key(|e| e.file_name());

    for entry in entries {
        let name_os = entry.file_name();
        let Some(name) = name_os.to_str() else {
            tracing::warn!(parent = %prefix, "跳过非 UTF-8 文件名");
            summary.skipped_invalid_paths += 1;
            continue;
        };
        if name.eq_ignore_ascii_case(PRIVATE_DIR) {
            continue;
        }
        let entry_path = entry.path();
        let meta = fs::symlink_metadata(&entry_path)?;
        let rel = if prefix.is_empty() {
            name.to_owned()
        } else {
            format!("{prefix}/{name}")
        };
        if is_surrogate_entry(&entry_path, &meta)? {
            tracing::warn!(path = %rel, "扫描时跳过符号链接或 junction");
            summary.skipped_links += 1;
            continue;
        }
        if meta.is_dir() {
            match DirGuard::open(&entry_path) {
                Ok(child_guard) => {
                    walk_dir(&entry_path, &rel, child_guard, out, summary)?;
                }
                Err(Error::InvalidPath(reason)) => {
                    tracing::warn!(path = %rel, %reason, "扫描时跳过不可安全访问的目录");
                    summary.skipped_links += 1;
                }
                Err(e) => return Err(e),
            }
            continue;
        }
        if is_ignored_file_name(name) {
            continue;
        }
        let Ok(work_path) = WorkPath::new(rel.as_str()) else {
            tracing::warn!(path = %rel, "扫描时跳过不符合作品路径规范的文件");
            summary.skipped_invalid_paths += 1;
            continue;
        };
        match open_file_nofollow(&entry_path) {
            Ok(mut file) => {
                let file_meta = file.metadata()?;
                let mtime_ns = modified_ns(&file_meta)?;
                let mut bytes = Vec::new();
                file.read_to_end(&mut bytes)?;
                out.push(ScannedDiskFile {
                    path: work_path,
                    bytes,
                    mtime_ns,
                });
            }
            Err(Error::InvalidPath(reason)) => {
                tracing::warn!(path = %rel, %reason, "扫描时跳过符号链接或非常规文件");
                summary.skipped_links += 1;
            }
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wp(s: &str) -> WorkPath {
        WorkPath::new(s).unwrap()
    }

    fn book() -> (tempfile::TempDir, WorkRoot) {
        let tmp = tempfile::tempdir().unwrap();
        let root = WorkRoot::new(tmp.path()).unwrap();
        (tmp, root)
    }

    #[test]
    fn ordinary_nested_read_write_and_dirs() {
        let (_tmp, root) = book();
        root.create_dir_all(&wp("正文/第一卷/抵达之前")).unwrap();
        root.create_dir_all(&wp("正文/第一卷")).unwrap();
        let file = wp("正文/第一卷/抵达之前/01-雨夜.md");
        root.write(&file, "雨从星期二开始下\r\n".as_bytes())
            .unwrap();
        assert_eq!(root.read(&file).unwrap(), "雨从星期二开始下\r\n".as_bytes());
        root.write(&file, b"second").unwrap();
        assert_eq!(root.read(&file).unwrap(), b"second");
        assert!(matches!(
            root.create_dir(&wp("正文")),
            Err(Error::AlreadyExists)
        ));
        root.create_dir(&wp("设定")).unwrap();
    }

    #[test]
    fn missing_parent_and_directory_target_are_errors() {
        let (_tmp, root) = book();
        assert!(root.write(&wp("不存在/a.md"), b"x").is_err());
        root.create_dir(&wp("大纲")).unwrap();
        assert!(root.write(&wp("大纲"), b"x").is_err());
        assert!(root.read(&wp("大纲")).is_err());
    }

    #[test]
    fn relative_or_missing_root_is_rejected() {
        assert!(WorkRoot::new(Path::new("relative")).is_err());
        let tmp = tempfile::tempdir().unwrap();
        assert!(WorkRoot::new(&tmp.path().join("不存在")).is_err());
    }

    /// 在 `link` 处创建指向 `target` 目录的链接：Windows 用 junction（无需开发者模式）。
    fn dir_link(target: &Path, link: &Path) {
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, link).unwrap();
        #[cfg(windows)]
        {
            let output = std::process::Command::new("cmd")
                .args(["/C", "mklink", "/J"])
                .arg(link)
                .arg(target)
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "无法创建 junction：{}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn linked_directory_is_rejected_for_every_operation() {
        let (tmp, root) = book();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("秘密.md"), b"secret").unwrap();
        dir_link(outside.path(), &tmp.path().join("资料"));
        assert!(matches!(
            root.read(&wp("资料/秘密.md")),
            Err(Error::InvalidPath(_))
        ));
        assert!(matches!(
            root.write(&wp("资料/秘密.md"), b"overwritten"),
            Err(Error::InvalidPath(_))
        ));
        assert!(matches!(
            root.create_dir(&wp("资料/新目录")),
            Err(Error::InvalidPath(_))
        ));
        assert!(matches!(
            root.create_dir_all(&wp("资料/新/深")),
            Err(Error::InvalidPath(_))
        ));
        assert_eq!(fs::read(outside.path().join("秘密.md")).unwrap(), b"secret");
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 1);
    }

    #[test]
    fn directory_swapped_for_link_between_operations_is_rejected() {
        let (tmp, root) = book();
        let outside = tempfile::tempdir().unwrap();
        root.create_dir(&wp("正文")).unwrap();
        root.write(&wp("正文/章.md"), b"inside").unwrap();
        // 模拟其他程序在两次操作之间把文件夹换成了链接。
        fs::remove_file(tmp.path().join("正文/章.md")).unwrap();
        fs::remove_dir(tmp.path().join("正文")).unwrap();
        dir_link(outside.path(), &tmp.path().join("正文"));
        assert!(root.write(&wp("正文/章.md"), b"escaped").is_err());
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
    }

    #[test]
    fn private_dir_link_is_detected() {
        let (tmp, root) = book();
        root.check_private_dir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        dir_link(outside.path(), &tmp.path().join(".zembla"));
        assert!(root.check_private_dir().is_err());
    }

    #[cfg(unix)]
    #[test]
    fn linked_file_is_not_read_and_write_replaces_only_the_link() {
        let (tmp, root) = book();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("secret.md");
        fs::write(&secret, b"secret").unwrap();
        std::os::unix::fs::symlink(&secret, tmp.path().join("链接.md")).unwrap();
        assert!(matches!(
            root.read(&wp("链接.md")),
            Err(Error::InvalidPath(_))
        ));
        root.write(&wp("链接.md"), b"inside").unwrap();
        assert_eq!(fs::read(&secret).unwrap(), b"secret");
        assert!(
            !fs::symlink_metadata(tmp.path().join("链接.md"))
                .unwrap()
                .file_type()
                .is_symlink()
        );
    }

    #[cfg(windows)]
    #[test]
    fn linked_file_is_not_read_and_write_replaces_only_the_link() {
        // 文件符号链接需要开发者模式或管理员权限；无法创建时跳过。
        let (tmp, root) = book();
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("secret.md");
        fs::write(&secret, b"secret").unwrap();
        let link = tmp.path().join("链接.md");
        if std::os::windows::fs::symlink_file(&secret, &link).is_err() {
            eprintln!("跳过：当前环境不允许创建文件符号链接");
            return;
        }
        assert!(matches!(
            root.read(&wp("链接.md")),
            Err(Error::InvalidPath(_))
        ));
        root.write(&wp("链接.md"), b"inside").unwrap();
        assert_eq!(fs::read(&secret).unwrap(), b"secret");
        assert_eq!(fs::read(&link).unwrap(), b"inside");
    }

    /// 写入过程中（替换前）尝试把父目录改名或换成 junction，应被系统拒绝。
    #[cfg(windows)]
    #[test]
    fn parent_cannot_be_moved_or_swapped_during_write() {
        let (tmp, root) = book();
        let outside = tempfile::tempdir().unwrap();
        root.create_dir_all(&wp("正文/第一卷")).unwrap();
        let volume = tmp.path().join("正文").join("第一卷");
        let moved = tmp.path().join("正文").join("已移走");
        let mut rename_result = None;
        let mut parent_rename_result = None;
        root.write_with_hook(&wp("正文/第一卷/章.md"), b"inside", || {
            rename_result = Some(fs::rename(&volume, &moved));
            parent_rename_result = Some(fs::rename(
                tmp.path().join("正文"),
                tmp.path().join("正文2"),
            ));
        })
        .unwrap();
        assert!(
            rename_result.unwrap().is_err(),
            "持有期间父目录不应能被改名"
        );
        assert!(
            parent_rename_result.unwrap().is_err(),
            "持有期间上级目录不应能被改名"
        );
        assert_eq!(fs::read(volume.join("章.md")).unwrap(), b"inside");
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
        // 操作结束后句柄释放，可以正常改名。
        fs::rename(&volume, &moved).unwrap();
    }

    /// 8.3 短名可能成为 `.zembla` 的别名；卷上未启用短名时跳过。
    #[cfg(windows)]
    #[test]
    fn short_name_alias_of_private_dir_is_rejected() {
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetShortPathNameW(long: *const u16, short: *mut u16, len: u32) -> u32;
        }
        let (tmp, root) = book();
        let private = tmp.path().join(".zembla");
        fs::create_dir(&private).unwrap();
        let wide: Vec<u16> = private.as_os_str().encode_wide().chain([0]).collect();
        let mut buf = vec![0u16; 1024];
        // SAFETY: 输入以 NUL 结尾，输出缓冲区长度如实传入。
        let len = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) };
        if len == 0 {
            return;
        }
        let short = PathBuf::from(std::ffi::OsString::from_wide(&buf[..len as usize]));
        let short_name = short.file_name().unwrap().to_string_lossy().into_owned();
        if short_name.eq_ignore_ascii_case(".zembla") {
            eprintln!("跳过：卷上未生成短名");
            return;
        }
        let Ok(alias) = WorkPath::new(format!("{short_name}/lock")) else {
            return;
        };
        assert!(root.write(&alias, b"x").is_err());
        assert!(!private.join("lock").exists());
    }
}
