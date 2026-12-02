use std::{fs, path::Path};

/// 旧层级测试使用镜像目录，工作区示例则允许独立改名。
pub(crate) fn copy_legacy_sample(destination: &Path) {
    let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/示例作品");
    let renamed = source.join("正文/01-初入雨城/01-抵达之前吗");
    assert!(!renamed.exists() || !renamed.with_file_name("01-抵达之前").exists());
    copy_directory(&source, destination, &renamed);
}

fn copy_directory(source: &Path, destination: &Path, renamed: &Path) {
    fs::create_dir_all(destination).unwrap();
    for entry in fs::read_dir(source).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name();
        if name.eq_ignore_ascii_case(".zembla") {
            continue;
        }
        let path = entry.path();
        let target = if path == renamed {
            destination.join("01-抵达之前")
        } else {
            destination.join(name)
        };
        if entry.file_type().unwrap().is_dir() {
            copy_directory(&path, &target, renamed);
        } else {
            fs::copy(&path, &target).unwrap();
        }
    }
}
