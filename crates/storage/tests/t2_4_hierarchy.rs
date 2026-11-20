//! 作品层级管理与全书迁移测试：
//! 1. 空白作品创建、打开与在未配置层级时拦截非法建节；
//! 2. 空白作品配置层级定义；
//! 3. 跨合法同级父容器移动章节与非法跨层移动拦截；
//! 4. 插入中间层（卷→章 到 卷→幕→章）全书自动同步与正文保持；
//! 5. 删除中间层（卷→幕→章 到 卷→章）章节自动提升与大纲内容安全保留。

use tempfile::tempdir;
use zembla_core::{path::WorkPath, work::LevelDef};
use zembla_storage::{
    fs_ops::{
        create_node, execute_insert_level, execute_remove_level, move_node, preview_insert_level,
        preview_remove_level, update_level_definitions,
    },
    recent::SettingsStore,
    work::create_work,
    work_access::open_work,
    work_fs::WorkRoot,
    work_manager::WorkManager,
};

fn volume_level() -> LevelDef {
    LevelDef {
        key: "volume".into(),
        name: "卷".into(),
        numbering: "global".into(),
        style: "chinese".into(),
        extra: Default::default(),
    }
}

fn act_level() -> LevelDef {
    LevelDef {
        key: "act".into(),
        name: "幕".into(),
        numbering: "local".into(),
        style: "chinese".into(),
        extra: Default::default(),
    }
}

fn chapter_level() -> LevelDef {
    LevelDef {
        key: "chapter".into(),
        name: "章".into(),
        numbering: "global".into(),
        style: "chinese".into(),
        extra: Default::default(),
    }
}

#[test]
fn blank_work_creation_opening_and_level_setup() {
    let tmp = tempdir().unwrap();
    // 1. 空白创建：真正的空层级
    let work_dir = create_work(tmp.path(), "空白作品测试", vec![]).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    let opened = open_work(&mut manager, &work_dir, &settings).unwrap();
    assert_eq!(opened.title, "空白作品测试");

    let session = manager.active().unwrap();
    assert!(
        session.manifest().levels.is_empty(),
        "空白作品必须真正不含默认层级"
    );

    // 2. 尚未设置层级时，创建章节必须明确被拒绝
    let err = create_node(
        &root,
        session.db(),
        session.manifest(),
        None,
        "outline",
        "第一章",
    )
    .unwrap_err();
    assert!(
        err.to_string().contains("尚未配置层级规则"),
        "应当明确提示先在 Preference 中配置层级：{err}"
    );

    // 3. 在 Preference 中配置第一套全书层级（卷 -> 章）
    let mut manifest = session.manifest().clone();
    let initial_levels = vec![volume_level(), chapter_level()];
    update_level_definitions(&root, session.db(), &mut manifest, initial_levels.clone()).unwrap();
    assert_eq!(manifest.levels, initial_levels);

    // 4. 配置后能正常创建第一卷和章节
    let vol = create_node(&root, session.db(), &manifest, None, "outline", "初入雨城").unwrap();
    let ch = create_node(
        &root,
        session.db(),
        &manifest,
        Some(&vol.target_path),
        "outline",
        "雨夜",
    )
    .unwrap();
    assert!(root.exists_exact_case(&ch.target_path).unwrap());
}

#[test]
fn move_node_across_legal_containers_and_reject_illegal_hierarchy() {
    let tmp = tempdir().unwrap();
    let levels = vec![volume_level(), act_level(), chapter_level()];
    let work_dir = create_work(tmp.path(), "跨幕移动测试", levels).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();

    // 创建：第一卷 -> 第一幕、第二幕
    let vol1 = create_node(&root, db, manifest, None, "outline", "第一卷").unwrap();
    let act1 = create_node(
        &root,
        db,
        manifest,
        Some(&vol1.target_path),
        "outline",
        "第一幕",
    )
    .unwrap();
    let act2 = create_node(
        &root,
        db,
        manifest,
        Some(&vol1.target_path),
        "outline",
        "第二幕",
    )
    .unwrap();

    // 在第一幕下创建：第一章 抵达、第二章 雨夜
    let _ch1 = create_node(
        &root,
        db,
        manifest,
        Some(&act1.target_path),
        "outline",
        "抵达",
    )
    .unwrap();
    let ch2 = create_node(
        &root,
        db,
        manifest,
        Some(&act1.target_path),
        "outline",
        "雨夜",
    )
    .unwrap();

    // 为第二章写入对应的正文文件（验证正文同步搬迁）
    let ch2_ms = WorkPath::new("正文/01-第一卷/01-第一幕/02-雨夜.md").unwrap();
    root.write(&ch2_ms, b"# ch2 body\n").unwrap();

    // 1. 非法跨层移动测试：试图把第三层的章直接挂在第一层的卷下（破坏 卷→幕→章 规则）
    let illegal_err = move_node(
        &root,
        db,
        manifest,
        &ch2.target_path,
        Some(&vol1.target_path),
    )
    .unwrap_err();
    assert!(
        illegal_err.to_string().contains("层级不匹配"),
        "必须阻止破坏统一层级的跨层放置：{illegal_err}"
    );

    // 2. 合法移动测试：把第二章从「第一幕」拖动转移到「第二幕」
    let outcome = move_node(
        &root,
        db,
        manifest,
        &ch2.target_path,
        Some(&act2.target_path),
    )
    .unwrap();
    assert_eq!(
        outcome.target_path.as_str(),
        "大纲/01-第一卷/02-第二幕/01-雨夜.md"
    );
    assert!(root.exists_exact_case(&outcome.target_path).unwrap());
    assert!(!root.exists_exact_case(&ch2.target_path).unwrap());

    // 验证正文同步移到第二幕下
    let new_ms = WorkPath::new("正文/01-第一卷/02-第二幕/01-雨夜.md").unwrap();
    assert!(root.exists_exact_case(&new_ms).unwrap());
    assert_eq!(root.read(&new_ms).unwrap(), b"# ch2 body\n");
    assert!(!root.exists_exact_case(&ch2_ms).unwrap());

    // 验证第一幕的大纲目录区块中第二章已标记为未对应保留，第二幕大纲目录区块已追加第二章
    let act1_toc = String::from_utf8(
        root.read(&WorkPath::new("大纲/01-第一卷/01-第一幕/_大纲.md").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert!(act1_toc.contains("### 抵达"));
    assert!(act1_toc.contains("### 雨夜（未对应）"));

    let act2_toc = String::from_utf8(
        root.read(&WorkPath::new("大纲/01-第一卷/02-第二幕/_大纲.md").unwrap())
            .unwrap(),
    )
    .unwrap();
    assert!(act2_toc.contains("### 雨夜"));
}

#[test]
fn insert_level_migrates_all_chapters_into_default_act_without_dummy_manuscript() {
    let tmp = tempdir().unwrap();
    // 初始两级结构：卷 -> 章
    let levels = vec![volume_level(), chapter_level()];
    let work_dir = create_work(tmp.path(), "插入幕层测试", levels).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let mut manifest = session.manifest().clone();

    // 创建两个卷，分别包含章节
    let vol1 = create_node(&root, db, &manifest, None, "outline", "卷一").unwrap();
    let vol2 = create_node(&root, db, &manifest, None, "outline", "卷二").unwrap();

    let _v1_ch1 = create_node(
        &root,
        db,
        &manifest,
        Some(&vol1.target_path),
        "outline",
        "抵达",
    )
    .unwrap();
    let _v1_ch2 = create_node(
        &root,
        db,
        &manifest,
        Some(&vol1.target_path),
        "outline",
        "雨夜",
    )
    .unwrap();
    let _v2_ch1 = create_node(
        &root,
        db,
        &manifest,
        Some(&vol2.target_path),
        "outline",
        "溯源",
    )
    .unwrap();

    // 仅 v1_ch1 存在正文，其余章节没有正文
    let v1_ch1_ms = WorkPath::new("正文/01-卷一/01-抵达.md").unwrap();
    root.write(&v1_ch1_ms, b"# v1 ch1 content\n").unwrap();

    // 1. 预览在索引 1 处插入「幕」层级
    let preview = preview_insert_level(&root, db, &manifest, 1, act_level(), "第一幕").unwrap();
    assert_eq!(preview.after_levels.len(), 3);
    assert_eq!(preview.affected_volumes, vec!["卷一", "卷二"]);
    assert_eq!(preview.moved_chapters_count, 3);

    // 2. 执行全书层级插入
    let executed =
        execute_insert_level(&root, db, &mut manifest, 1, act_level(), "第一幕").unwrap();
    assert_eq!(executed.moved_chapters_count, 3);
    assert_eq!(manifest.levels.len(), 3);
    assert_eq!(manifest.levels[1].name, "幕");

    // 3. 验证结构：卷一和卷二各自动创建「第一幕」，章节全部移入各自默认幕
    assert!(
        root.exists_exact_case(&WorkPath::new("大纲/01-卷一/01-第一幕/01-抵达.md").unwrap())
            .unwrap()
    );
    assert!(
        root.exists_exact_case(&WorkPath::new("大纲/01-卷一/01-第一幕/02-雨夜.md").unwrap())
            .unwrap()
    );
    assert!(
        root.exists_exact_case(&WorkPath::new("大纲/02-卷二/01-第一幕/01-溯源.md").unwrap())
            .unwrap()
    );

    // 4. 验证正文搬迁：原本存在的正文移到了新幕下，原本没有正文的章节绝不产生空正文文件！
    let migrated_ms = WorkPath::new("正文/01-卷一/01-第一幕/01-抵达.md").unwrap();
    assert!(root.exists_exact_case(&migrated_ms).unwrap());
    assert_eq!(root.read(&migrated_ms).unwrap(), b"# v1 ch1 content\n");
    assert!(!root.exists_exact_case(&v1_ch1_ms).unwrap());

    let ch2_dummy_ms = WorkPath::new("正文/01-卷一/01-第一幕/02-雨夜.md").unwrap();
    assert!(
        !root.exists_exact_case(&ch2_dummy_ms).unwrap(),
        "不得凭空生成不存在的空正文文件"
    );

    let v2_dummy_ms = WorkPath::new("正文/02-卷二/01-第一幕/01-溯源.md").unwrap();
    assert!(
        !root.exists_exact_case(&v2_dummy_ms).unwrap(),
        "不得凭空生成不存在的空正文文件"
    );
}

#[test]
fn remove_level_promotes_chapters_and_preserves_outline_content() {
    let tmp = tempdir().unwrap();
    // 初始三级结构：卷 -> 幕 -> 章
    let levels = vec![volume_level(), act_level(), chapter_level()];
    let work_dir = create_work(tmp.path(), "删除幕层测试", levels).unwrap();
    let root = WorkRoot::new(&work_dir).unwrap();
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &work_dir, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let mut manifest = session.manifest().clone();

    // 卷一 -> 第一幕（抵达、雨夜）、第二幕（信件）
    let vol1 = create_node(&root, db, &manifest, None, "outline", "卷一").unwrap();
    let act1 = create_node(
        &root,
        db,
        &manifest,
        Some(&vol1.target_path),
        "outline",
        "第一幕",
    )
    .unwrap();
    let act2 = create_node(
        &root,
        db,
        &manifest,
        Some(&vol1.target_path),
        "outline",
        "第二幕",
    )
    .unwrap();

    let _ch1 = create_node(
        &root,
        db,
        &manifest,
        Some(&act1.target_path),
        "outline",
        "抵达",
    )
    .unwrap();
    let _ch2 = create_node(
        &root,
        db,
        &manifest,
        Some(&act1.target_path),
        "outline",
        "雨夜",
    )
    .unwrap();
    let _ch3 = create_node(
        &root,
        db,
        &manifest,
        Some(&act2.target_path),
        "outline",
        "信件",
    )
    .unwrap();

    // 在第一幕的大纲中写入作者的自由构思与概述
    let act1_index = WorkPath::new("大纲/01-卷一/01-第一幕/_大纲.md").unwrap();
    let author_overview = "# 第一幕\n\n这是作者关于雨城十年前失火案核心线索的重要构思，绝对不能丢失。\n\n## 各章\n\n<!-- zembla:toc -->\n### 抵达\n\n### 雨夜\n<!-- /zembla:toc -->\n";
    root.write(&act1_index, author_overview.as_bytes()).unwrap();

    // 1. 预览删除幕层（索引 1）
    let preview = preview_remove_level(&root, db, &manifest, 1).unwrap();
    assert_eq!(preview.after_levels.len(), 2);
    assert_eq!(preview.promoted_chapters_count, 3);
    assert_eq!(preview.preserved_outlines.len(), 2);
    assert!(preview.conflicts.is_empty());

    // 2. 执行删除幕层
    let executed = execute_remove_level(&root, db, &mut manifest, 1).unwrap();
    assert_eq!(executed.promoted_chapters_count, 3);
    assert_eq!(manifest.levels.len(), 2);
    assert_eq!(manifest.levels[0].name, "卷");
    assert_eq!(manifest.levels[1].name, "章");

    // 3. 验证全部 3 个章节顺序提升至卷一根目录下，连续编号 01, 02, 03
    assert!(
        root.exists_exact_case(&WorkPath::new("大纲/01-卷一/01-抵达.md").unwrap())
            .unwrap()
    );
    assert!(
        root.exists_exact_case(&WorkPath::new("大纲/01-卷一/02-雨夜.md").unwrap())
            .unwrap()
    );
    assert!(
        root.exists_exact_case(&WorkPath::new("大纲/01-卷一/03-信件.md").unwrap())
            .unwrap()
    );

    // 原幕文件夹已清除
    assert!(
        !root
            .exists_exact_case(&WorkPath::new("大纲/01-卷一/01-第一幕").unwrap())
            .unwrap()
    );
    assert!(
        !root
            .exists_exact_case(&WorkPath::new("大纲/01-卷一/02-第二幕").unwrap())
            .unwrap()
    );

    // 4. 验证大纲内容安全保留：第一幕的原大纲已完整归档在 资料/归档大纲/
    let archive_path = WorkPath::new("资料/归档大纲/01-卷一_01-第一幕__大纲.md").unwrap();
    assert!(root.exists_exact_case(&archive_path).unwrap());
    let archived_content = String::from_utf8(root.read(&archive_path).unwrap()).unwrap();
    assert!(
        archived_content.contains("这是作者关于雨城十年前失火案核心线索的重要构思，绝对不能丢失。")
    );
}
