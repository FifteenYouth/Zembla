//! T2.5 验收集成测试：链接改写失败回滚。

use std::{collections::HashMap, fs, path::Path};
use tempfile::tempdir;
use zembla_core::{path::WorkPath, work::LevelDef};
use zembla_storage::{
    Error,
    fs_ops::rename_node,
    index::{get_file_by_path, list_links_to},
    recent::SettingsStore,
    work::create_work,
    work_access::open_work,
    work_fs::WorkRoot,
    work_manager::WorkManager,
};

fn snapshot_all_bytes(dir: &Path, prefix: &str, out: &mut HashMap<String, Vec<u8>>) {
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.eq_ignore_ascii_case(".zembla") {
            continue;
        }
        let rel = if prefix.is_empty() {
            name
        } else {
            format!("{prefix}/{name}")
        };
        let path = entry.path();
        if entry.file_type().unwrap().is_dir() {
            snapshot_all_bytes(&path, &rel, out);
        } else {
            out.insert(rel, fs::read(&path).unwrap());
        }
    }
}

#[cfg(windows)]
#[test]
fn failure_mid_link_rewrite_rolls_back_renamed_files_and_links() {
    let tmp = tempdir().unwrap();
    let levels = vec![LevelDef {
        key: "chapter".into(),
        name: "章".into(),
        numbering: "global".into(),
        style: "chinese".into(),
        extra: Default::default(),
    }];
    let work_dir = create_work(tmp.path(), "链接改写失败回滚", levels).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();

    root.create_dir(&WorkPath::new("设定/人物").unwrap())
        .unwrap();
    let entry_wp = WorkPath::new("设定/人物/林晚.md").unwrap();
    let ch_outline = WorkPath::new("大纲/01-开篇.md").unwrap();
    let ch_ms = WorkPath::new("正文/01-开篇.md").unwrap();
    root.write(&entry_wp, "# 林晚\n".as_bytes()).unwrap();
    root.write(&ch_outline, "# 开篇\n\n登场：[[林晚]]。\n".as_bytes())
        .unwrap();
    root.write(&ch_ms, "# 开篇\n\n[[林晚|她]]站在雨里。\n".as_bytes())
        .unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();

    let mut before_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut before_bytes);
    let linwan_id = get_file_by_path(db, &entry_wp).unwrap().unwrap().id;

    // 把第二个被改写的链接文件设为只读，使改名和第一份链接改写后在写正文时失败并完整回滚。
    let ms_abs = work_dir.join("正文").join("01-开篇.md");
    let orig_perms = fs::metadata(&ms_abs).unwrap().permissions();
    let mut ro_perms = orig_perms.clone();
    ro_perms.set_readonly(true);
    fs::set_permissions(&ms_abs, ro_perms).unwrap();

    let err = rename_node(&root, db, manifest, &entry_wp, "林晓").unwrap_err();
    fs::set_permissions(&ms_abs, orig_perms).unwrap();
    assert!(matches!(err, Error::FileLocked(_) | Error::Io(_)));

    let mut after_bytes = HashMap::new();
    snapshot_all_bytes(&work_dir, "", &mut after_bytes);
    assert_eq!(after_bytes, before_bytes);
    assert_eq!(
        get_file_by_path(db, &entry_wp).unwrap().unwrap().id,
        linwan_id
    );
    let links = list_links_to(db, &linwan_id).unwrap();
    assert_eq!(links.len(), 2);
    assert!(links.iter().all(|l| l.target_text == "林晚"));
}
