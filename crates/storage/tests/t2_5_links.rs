//! T2.5 验收集成测试：链接索引、歧义解析、改名/移动级联更新、快照留存、代码块保护与失败回滚。

use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
};
use tempfile::tempdir;
use zembla_core::{path::WorkPath, work::LevelDef};
use zembla_storage::{
    Error,
    fs_ops::{move_node, preview_impact, rename_node},
    index::{
        Resolution, get_file_by_path, list_all_links, list_file_snapshots, list_links_to, resolve,
    },
    recent::SettingsStore,
    work::create_work,
    work_access::open_work,
    work_fs::WorkRoot,
    work_manager::WorkManager,
};

fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/示例作品")
        .canonicalize()
        .unwrap()
}

fn copy_dir_recursive(src: &Path, dst: &Path) {
    fs::create_dir_all(dst).unwrap();
    for entry in fs::read_dir(src).unwrap() {
        let entry = entry.unwrap();
        if entry
            .file_name()
            .to_string_lossy()
            .eq_ignore_ascii_case(".zembla")
        {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir_recursive(&src_path, &dst_path);
        } else {
            fs::copy(&src_path, &dst_path).unwrap();
        }
    }
}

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

#[test]
fn sample_work_indexes_links_and_resolves_paths_aliases_and_ambiguity_priority() {
    let tmp = tempdir().unwrap();
    let work_dir = tmp.path().join("示例作品_链接解析");
    copy_dir_recursive(&fixture_dir(), &work_dir);

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let db = session.db();
    let manifest = session.manifest();

    let linwan_id = get_file_by_path(db, &WorkPath::new("设定/人物/林晚.md").unwrap())
        .unwrap()
        .unwrap()
        .id;
    let aqing_person_id = get_file_by_path(db, &WorkPath::new("设定/人物/阿青.md").unwrap())
        .unwrap()
        .unwrap()
        .id;
    let aqing_place_id = get_file_by_path(db, &WorkPath::new("设定/地点/阿青.md").unwrap())
        .unwrap()
        .unwrap()
        .id;
    let old_bookstore_entry_id =
        get_file_by_path(db, &WorkPath::new("设定/地点/旧书店.md").unwrap())
            .unwrap()
            .unwrap()
            .id;
    let old_bookstore_ms_id = get_file_by_path(
        db,
        &WorkPath::new("正文/01-初入雨城/01-抵达之前/02-旧书店.md").unwrap(),
    )
    .unwrap()
    .unwrap()
    .id;
    let old_bookstore_out_id = get_file_by_path(
        db,
        &WorkPath::new("大纲/01-初入雨城/01-抵达之前/02-旧书店.md").unwrap(),
    )
    .unwrap()
    .unwrap()
    .id;

    // 1. 唯一命中 + 带路径消歧 + 别名命中 + 未解析
    assert_eq!(
        resolve(&root, db, manifest, "林晚").unwrap(),
        Resolution::Resolved(linwan_id.clone())
    );
    assert_eq!(
        resolve(&root, db, manifest, "人物/阿青").unwrap(),
        Resolution::Resolved(aqing_person_id.clone())
    );
    assert_eq!(
        resolve(&root, db, manifest, "设定/人物/阿青").unwrap(),
        Resolution::Resolved(aqing_person_id.clone())
    );
    assert_eq!(
        resolve(&root, db, manifest, "地点/阿青").unwrap(),
        Resolution::Resolved(aqing_place_id.clone())
    );
    assert_eq!(
        resolve(&root, db, manifest, "小青").unwrap(),
        Resolution::Resolved(aqing_person_id.clone())
    );
    assert_eq!(
        resolve(&root, db, manifest, "不存在的词条").unwrap(),
        Resolution::Unresolved
    );

    // 2. 重名歧义及默认跳转优先级（设定 > 正文 > 大纲 > 资料）
    assert_eq!(
        resolve(&root, db, manifest, "阿青").unwrap(),
        Resolution::Ambiguous(vec![aqing_person_id.clone(), aqing_place_id.clone()])
    );
    assert_eq!(
        resolve(&root, db, manifest, "旧书店").unwrap(),
        Resolution::Ambiguous(vec![
            old_bookstore_entry_id,
            old_bookstore_ms_id,
            old_bookstore_out_id,
        ])
    );

    // 3. 数据库 links 表与代码块过滤校验
    let all_links = list_all_links(db).unwrap();
    assert!(
        !all_links
            .iter()
            .any(|l| l.target_text == "代码块里的假链接"),
        "代码块内的 [[...]] 不应进入 links 表"
    );
    let inbound_linwan = list_links_to(db, &linwan_id).unwrap();
    assert!(
        inbound_linwan.len() >= 10,
        "示例作品中指向林晚的已解析入站链接应超过 10 条，实际：{}",
        inbound_linwan.len()
    );
}

#[test]
fn rename_updates_links_preserves_alias_anchor_and_code_blocks_and_creates_snapshots() {
    let tmp = tempdir().unwrap();
    let work_dir = tmp.path().join("改名级联_测试");
    copy_dir_recursive(&fixture_dir(), &work_dir);

    let root = WorkRoot::new(&work_dir).unwrap();
    // 在笔记里补充含别名、锚点、代码块与转义的测试用例，并包含 CRLF + BOM。
    let note_wp = WorkPath::new("资料/笔记/雨城气候笔记.md").unwrap();
    let note_content = concat!(
        "\u{feff}---\r\n",
        "tags: [\"参考\"]\r\n",
        "---\r\n\r\n",
        "# 雨城气候笔记\r\n\r\n",
        "主角[[林晚]]与[[林晚|她]]及[[林晚#调查经历|记者]]。\r\n",
        "行内 `[[林晚]]` 与转义 \\[[林晚]] 保持不变。\r\n\r\n",
        "```markdown\r\n",
        "[[林晚]]\r\n",
        "```\r\n"
    );
    root.write(&note_wp, note_content.as_bytes()).unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();

    let linwan_wp = WorkPath::new("设定/人物/林晚.md").unwrap();
    let linwan_id = get_file_by_path(db, &linwan_wp).unwrap().unwrap().id;
    let note_id = get_file_by_path(db, &note_wp).unwrap().unwrap().id;

    let preview = preview_impact(&root, db, manifest, &linwan_wp).unwrap();
    assert!(
        preview
            .affected_links
            .iter()
            .any(|f| f.path == note_wp.as_str() && f.match_count == 3),
        "笔记中仅应统计 3 处真实链接（排除行内代码、转义和围栏代码块）：{:?}",
        preview.affected_links
    );

    let outcome = rename_node(&root, db, manifest, &linwan_wp, "林晓").unwrap();
    assert_eq!(outcome.target_path.as_str(), "设定/人物/林晓.md");
    assert_eq!(
        get_file_by_path(db, &outcome.target_path)
            .unwrap()
            .unwrap()
            .id,
        linwan_id
    );

    // 1. 笔记文件保留 BOM 与 CRLF，且代码块/行内代码/转义不变，|别名 和 #锚点 保留
    let updated_note_bytes = root.read(&note_wp).unwrap();
    let updated_note = std::str::from_utf8(&updated_note_bytes).unwrap();
    let expected_note = concat!(
        "\u{feff}---\r\n",
        "tags: [\"参考\"]\r\n",
        "---\r\n\r\n",
        "# 雨城气候笔记\r\n\r\n",
        "主角[[林晓]]与[[林晓|她]]及[[林晓#调查经历|记者]]。\r\n",
        "行内 `[[林晚]]` 与转义 \\[[林晚]] 保持不变。\r\n\r\n",
        "```markdown\r\n",
        "[[林晚]]\r\n",
        "```\r\n"
    );
    assert_eq!(updated_note, expected_note);

    // 2. frontmatter 与正文中所有指向林晚的链接同步更新
    let root_outline =
        String::from_utf8(root.read(&WorkPath::new("大纲/_大纲.md").unwrap()).unwrap()).unwrap();
    assert!(root_outline.contains("[[林晓]]"));
    assert!(!root_outline.contains("[[林晚]]"));

    let ch3_outline = String::from_utf8(
        root.read(&WorkPath::new("大纲/01-初入雨城/01-抵达之前/03-雨夜.md").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert!(ch3_outline.contains("pov: \"[[林晓]]\""));
    assert!(ch3_outline.contains("\"[[林晓]]\""));

    let chensu = String::from_utf8(
        root.read(&WorkPath::new("设定/人物/陈溯.md").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert!(chensu.contains("to: \"[[林晓]]\""));

    // 3. 写入前已为受影响文件创建快照
    let snapshots = list_file_snapshots(db, &note_id).unwrap();
    assert_eq!(snapshots.len(), 1);
    assert_eq!(snapshots[0].source, "restore");
    assert_eq!(
        snapshots[0].blob_hash,
        blake3::hash(note_content.as_bytes()).to_hex().to_string()
    );

    // 4. 数据库 links 表同步更新
    let inbound_after = list_links_to(db, &linwan_id).unwrap();
    assert!(inbound_after.iter().all(|l| l.target_text == "林晓"));
    assert!(inbound_after.iter().any(|l| l.source_id == note_id));
}

#[test]
fn rename_to_ambiguous_name_rewrites_links_with_disambiguating_path() {
    let tmp = tempdir().unwrap();
    let work_dir = tmp.path().join("重名歧义_测试");
    copy_dir_recursive(&fixture_dir(), &work_dir);

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let db = session.db();
    let manifest = session.manifest();

    // 将「设定/人物/林晚.md」改名为「钟楼」，与「设定/地点/钟楼.md」跨分类重名！
    let linwan_wp = WorkPath::new("设定/人物/林晚.md").unwrap();
    let linwan_id = get_file_by_path(db, &linwan_wp).unwrap().unwrap().id;
    rename_node(&root, db, manifest, &linwan_wp, "钟楼").unwrap();

    let arrive_ms = String::from_utf8(
        root.read(&WorkPath::new("正文/01-初入雨城/01-抵达之前/01-抵达.md").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert!(
        arrive_ms.contains("[[人物/钟楼]]"),
        "新名与地点/钟楼重名时，原 [[林晚]] 应自动升级为带路径的 [[人物/钟楼]]：{arrive_ms}"
    );
    assert!(!arrive_ms.contains("[[林晚]]"));

    let inbound = list_links_to(db, &linwan_id).unwrap();
    assert!(inbound.iter().all(|l| l.target_text == "人物/钟楼"));
}

#[test]
fn rename_disambiguated_entry_updates_path_and_frontmatter_title_and_chapter_self_anchor() {
    let tmp = tempdir().unwrap();
    let work_dir = tmp.path().join("路径与章节锚点_测试");
    copy_dir_recursive(&fixture_dir(), &work_dir);

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let db = session.db();
    let manifest = session.manifest();

    // 1. 重命名带 frontmatter title 的「设定/人物/阿青.md」->「阿蓝」
    let aqing_wp = WorkPath::new("设定/人物/阿青.md").unwrap();
    rename_node(&root, db, manifest, &aqing_wp, "阿蓝").unwrap();

    let alan_text = String::from_utf8(
        root.read(&WorkPath::new("设定/人物/阿蓝.md").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert!(alan_text.contains("title: \"阿蓝\""));

    let yuye_ms = String::from_utf8(
        root.read(&WorkPath::new("正文/01-初入雨城/01-抵达之前/03-雨夜.md").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert!(yuye_ms.contains("[[人物/阿蓝]]"));
    assert!(yuye_ms.contains("[[地点/阿青]]"));

    // 原来模糊的 [[阿青]] 未明确指向人物/阿青，不应被错误改写
    let yuye_outline_path = WorkPath::new("大纲/01-初入雨城/01-抵达之前/03-雨夜.md").unwrap();
    let yuye_outline_before = String::from_utf8(root.read(&yuye_outline_path).unwrap()).unwrap();
    assert!(yuye_outline_before.contains("巷口的[[阿青]]茶馆"));

    // 2. 重命名章节「03-雨夜.md」->「03-暴雨夜.md」，自身中的 [[雨夜#二]] 应更新为 [[暴雨夜#二]]
    rename_node(&root, db, manifest, &yuye_outline_path, "暴雨夜").unwrap();
    let new_outline = String::from_utf8(
        root.read(&WorkPath::new("大纲/01-初入雨城/01-抵达之前/03-暴雨夜.md").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert!(new_outline.contains("[[暴雨夜#二]]"));
    assert!(!new_outline.contains("[[雨夜#二]]"));
}

#[test]
fn move_node_updates_path_qualified_links() {
    let tmp = tempdir().unwrap();
    let work_dir = tmp.path().join("移动更新路径_测试");
    copy_dir_recursive(&fixture_dir(), &work_dir);

    let root = WorkRoot::new(&work_dir).unwrap();
    let note_wp = WorkPath::new("资料/笔记/雨城气候笔记.md").unwrap();
    root.write(
        &note_wp,
        "# note\n\n[[初入雨城/抵达之前/抵达#开头|起点]] 与 [[正文/初入雨城/抵达之前/抵达]]。\n"
            .as_bytes(),
    )
    .unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();

    let src_ch = WorkPath::new("大纲/01-初入雨城/01-抵达之前/01-抵达.md").unwrap();
    let dst_act = WorkPath::new("大纲/01-初入雨城/02-匿名之信/_大纲.md").unwrap();
    move_node(&root, db, manifest, &src_ch, Some(&dst_act)).unwrap();

    let note_after = String::from_utf8(root.read(&note_wp).unwrap()).unwrap();
    assert!(note_after.contains("[[初入雨城/匿名之信/抵达#开头|起点]]"));
    assert!(note_after.contains("[[正文/初入雨城/匿名之信/抵达]]"));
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
