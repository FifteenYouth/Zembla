//! T3.1 源码模式存储层验收测试：打开、保存、baseHash 冲突拦截、换行与 BOM 保留、未修改不重写磁盘、按需建正文与编码转换。

use std::fs;
use tempfile::tempdir;
use zembla_core::{path::WorkPath, work::LevelDef};
use zembla_storage::{
    Error,
    encoding::LineEnding,
    file_io::{convert_file_to_utf8, create_manuscript_for_outline, open_file, save_file},
    index::{Resolution, list_links_from, resolve},
    recent::SettingsStore,
    snapshots::list_snapshots_for_file,
    work::create_work,
    work_access::open_work,
    work_fs::WorkRoot,
    work_manager::WorkManager,
};

fn one_chapter_levels() -> Vec<LevelDef> {
    vec![LevelDef {
        key: "chapter".into(),
        name: "章".into(),
        numbering: "global".into(),
        style: "chinese".into(),
        extra: Default::default(),
    }]
}

#[test]
fn save_preserves_crlf_and_bom_and_unmodified_save_keeps_exact_bytes() {
    let tmp = tempdir().unwrap();
    let work_dir = create_work(tmp.path(), "编辑器保存测试", one_chapter_levels()).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();

    // 包含 BOM + 混合换行（以 CRLF 为主）的原始文件。
    let crlf_bom_path = WorkPath::new("正文/01-雨夜.md").unwrap();
    let original_bytes = b"\xef\xbb\xbf# \xe9\x9b\xa8\xe5\xa4\x9c\r\n\r\n\xe7\xac\xac\xe4\xb8\x80\xe6\xae\xb5\n\xe7\xac\xac\xe4\xba\x8c\xe6\xae\xb5\r\n".to_vec();
    root.write(&crlf_bom_path, &original_bytes).unwrap();

    let lf_path = WorkPath::new("正文/02-晴天.md").unwrap();
    let lf_original = "# 晴天\n\n阳光照在书桌上。\n".as_bytes().to_vec();
    root.write(&lf_path, &lf_original).unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();

    // 1. 打开 BOM+CRLF 文件后未做改动直接保存：磁盘字节一字节都不应变化。
    let opened_crlf = open_file(&root, db, manifest, &crlf_bom_path).unwrap();
    assert!(opened_crlf.has_bom);
    assert_eq!(opened_crlf.line_ending, LineEnding::Crlf);
    assert!(!opened_crlf.read_only);
    let editor_text = opened_crlf.content.as_deref().unwrap();
    assert!(!editor_text.contains('\r'), "编辑器内部应统一使用 LF");

    let unmodified = save_file(
        &root,
        db,
        manifest,
        &crlf_bom_path,
        editor_text,
        &opened_crlf.base_hash,
    )
    .unwrap();
    assert!(!unmodified.bytes_written);
    assert_eq!(unmodified.new_hash, opened_crlf.base_hash);
    assert_eq!(root.read(&crlf_bom_path).unwrap(), original_bytes);

    // 2. 编辑内容后保存：还原 UTF-8 BOM 与 CRLF。
    let edited_text = format!("{editor_text}\n新增第三段。\n");
    let saved_crlf = save_file(
        &root,
        db,
        manifest,
        &crlf_bom_path,
        &edited_text,
        &unmodified.new_hash,
    )
    .unwrap();
    assert!(saved_crlf.bytes_written);
    let disk_after = root.read(&crlf_bom_path).unwrap();
    assert!(disk_after.starts_with(&[0xEF, 0xBB, 0xBF]));
    let body_after = std::str::from_utf8(&disk_after[3..]).unwrap();
    assert!(body_after.contains("\r\n新增第三段。\r\n"));
    assert!(!body_after.replace("\r\n", "").contains('\n'));

    // 3. LF 无 BOM 文件编辑保存后仍保持 LF 无 BOM。
    let opened_lf = open_file(&root, db, manifest, &lf_path).unwrap();
    assert!(!opened_lf.has_bom);
    assert_eq!(opened_lf.line_ending, LineEnding::Lf);
    let saved_lf = save_file(
        &root,
        db,
        manifest,
        &lf_path,
        "# 晴天\n\n窗外风停了。\n",
        &opened_lf.base_hash,
    )
    .unwrap();
    let disk_lf = root.read(&lf_path).unwrap();
    assert!(!disk_lf.starts_with(&[0xEF, 0xBB, 0xBF]));
    assert!(!disk_lf.contains(&b'\r'));
    assert_eq!(
        saved_lf.new_hash,
        blake3::hash(&disk_lf).to_hex().to_string()
    );
}

#[test]
fn save_rejects_stale_base_hash_without_overwriting_external_changes() {
    let tmp = tempdir().unwrap();
    let work_dir = create_work(tmp.path(), "冲突校验测试", one_chapter_levels()).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let path = WorkPath::new("正文/01-章节.md").unwrap();
    root.write(&path, "初始内容\n".as_bytes()).unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();

    let opened = open_file(&root, db, manifest, &path).unwrap();

    // 模拟外部程序修改了磁盘文件。
    let external_bytes = "外部编辑器的新内容\n".as_bytes();
    fs::write(work_dir.join("正文").join("01-章节.md"), external_bytes).unwrap();

    let err = save_file(
        &root,
        db,
        manifest,
        &path,
        "本地未保存修改\n",
        &opened.base_hash,
    )
    .unwrap_err();
    assert!(matches!(err, Error::Conflict(_)));
    assert_eq!(root.read(&path).unwrap(), external_bytes);
}

#[test]
fn create_manuscript_for_outline_and_save_updates_links_index() {
    let tmp = tempdir().unwrap();
    let work_dir = create_work(tmp.path(), "按需正文测试", one_chapter_levels()).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let outline_wp = WorkPath::new("大纲/01-初见.md").unwrap();
    let entry_wp = WorkPath::new("设定/林晚.md").unwrap();
    root.write(&outline_wp, "# 初见\n\n大纲内容。\n".as_bytes())
        .unwrap();
    root.write(&entry_wp, "# 林晚\n".as_bytes()).unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();

    let opened = create_manuscript_for_outline(&root, db, manifest, &outline_wp).unwrap();
    assert_eq!(opened.path.as_str(), "正文/01-初见.md");
    assert!(opened.content.as_deref().unwrap().contains("# 初见"));

    // 保存正文中添加 [[林晚]]，links 表立即同步。
    let saved = save_file(
        &root,
        db,
        manifest,
        &opened.path,
        "# 初见\n\n[[林晚]]推门走了进来。\n",
        &opened.base_hash,
    )
    .unwrap();
    let links = list_links_from(db, &saved.file_id).unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0].target_text, "林晚");
    assert!(matches!(
        resolve(&root, db, manifest, "林晚").unwrap(),
        Resolution::Resolved(_)
    ));
}

#[test]
fn non_utf8_file_opens_read_only_and_conversion_snapshots_original_bytes() {
    let tmp = tempdir().unwrap();
    let work_dir = create_work(tmp.path(), "编码转换测试", one_chapter_levels()).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let gbk_wp = WorkPath::new("资料/笔记/旧稿.md").unwrap();
    let original_text = "这是一段旧时代遗留的中文文稿，包含许多段落与标点符号。".repeat(6);
    let (gbk_bytes, _, had_err) = encoding_rs::GBK.encode(&original_text);
    assert!(!had_err);
    root.write(&gbk_wp, &gbk_bytes).unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();

    let opened = open_file(&root, db, manifest, &gbk_wp).unwrap();
    assert!(opened.read_only);
    assert_eq!(opened.encoding, "GBK");
    assert!(save_file(&root, db, manifest, &gbk_wp, "x", &opened.base_hash).is_err());

    let converted = convert_file_to_utf8(&root, db, manifest, &gbk_wp).unwrap();
    assert!(!converted.read_only);
    assert_eq!(converted.encoding, "UTF-8");
    assert_eq!(converted.content.as_deref(), Some(original_text.as_str()));

    let snaps = list_snapshots_for_file(db, &converted.file_id).unwrap();
    assert_eq!(snaps.len(), 1);
    assert_eq!(snaps[0].source, "external");
    assert_eq!(
        snaps[0].blob_hash,
        blake3::hash(&gbk_bytes).to_hex().to_string()
    );
}
