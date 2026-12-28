use std::fs;
use tempfile::tempdir;
use zembla_core::{path::WorkPath, work::FileKind};
use zembla_storage::{
    Error,
    file_io::{open_file, save_file},
    recent::SettingsStore,
    work::create_work,
    work_access::{import_work, open_work},
    work_folders::{
        create_draft, create_entry, create_folder, list_entry_cards, list_folders, preview_trash,
        trash_confirmed,
    },
    work_fs::WorkRoot,
    work_manager::WorkManager,
};

#[test]
fn starts_with_six_empty_folders_and_saves_independent_drafts() {
    let tmp = tempdir().unwrap();
    let path = create_work(tmp.path(), "新雨城", vec![]).unwrap();
    let content_folders = ["大纲", "正文", "设定", "资料", "指南", "工作台"];
    let mut entries: Vec<_> = fs::read_dir(&path)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    entries.sort();
    let mut expected = [
        ".zembla",
        "zembla.json",
        "大纲",
        "正文",
        "设定",
        "资料",
        "指南",
        "工作台",
    ];
    expected.sort();
    assert_eq!(entries, expected);
    for directory in content_folders {
        assert_eq!(fs::read_dir(path.join(directory)).unwrap().count(), 0);
    }

    let root = WorkRoot::new(&path).unwrap();
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &path, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();
    for (folder, directory, body) in [
        (FileKind::Outline, "大纲", "雨夜的大纲。"),
        (FileKind::Manuscript, "正文", "走进雨夜。"),
    ] {
        let opened = create_draft(&root, db, manifest, folder, "雨夜.md", None).unwrap();
        assert_eq!(opened.path.as_str(), format!("{directory}/雨夜.md"));
        let expected_path = WorkPath::new(format!("{directory}/雨夜.md")).unwrap();
        save_file(&root, db, manifest, &expected_path, body, &opened.base_hash).unwrap();
        assert!(matches!(
            create_draft(&root, db, manifest, folder, "雨夜", None),
            Err(Error::AlreadyExists)
        ));
        let reopened = open_file(&root, db, manifest, &expected_path).unwrap();
        assert_eq!(reopened.content.as_deref(), Some(body));
        let folders = list_folders(&root, db, &manifest.groups).unwrap();
        assert_eq!(folders.len(), 6);
        assert_eq!(
            folders
                .iter()
                .find(|group| group.kind == folder)
                .unwrap()
                .files,
            [expected_path]
        );
    }
}

#[test]
fn concurrent_creation_keeps_both_new_drafts_in_the_index() {
    let tmp = tempdir().unwrap();
    let path = create_work(tmp.path(), "并发新建", vec![]).unwrap();
    let root = WorkRoot::new(&path).unwrap();
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &path, &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();
    std::thread::scope(|scope| {
        let create = |title| create_draft(&root, db, manifest, FileKind::Manuscript, title, None);
        let first = scope.spawn(move || create("第一稿"));
        let second = scope.spawn(move || create("第二稿"));
        first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();
    });
    assert_eq!(
        list_folders(&root, db, &manifest.groups).unwrap()[1].files,
        [
            WorkPath::new("正文/第一稿.md").unwrap(),
            WorkPath::new("正文/第二稿.md").unwrap()
        ]
    );
}

#[test]
fn imports_existing_drafts_and_creates_missing_directory_only_when_requested() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("旧作品");
    fs::create_dir_all(path.join("正文/第一卷")).unwrap();
    fs::create_dir_all(path.join("正文/第二卷")).unwrap();
    let root = WorkRoot::new(&path).unwrap();
    let first = WorkPath::new("正文/第一卷/雨夜.md").unwrap();
    let second = WorkPath::new("正文/第二卷/雨夜.md").unwrap();
    root.write(&first, "旧稿一".as_bytes()).unwrap();
    root.write(&second, "旧稿二".as_bytes()).unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    import_work(&mut manager, &path, "旧作品", vec![], &settings).unwrap();
    let session = manager.active().unwrap();
    let db = session.db();
    let manifest = session.manifest();
    assert!(!path.join("大纲").exists());
    let mut groups = manifest.groups.clone();
    groups.manuscript = "正文/".into();
    let files = list_folders(&root, db, &groups).unwrap();
    assert_eq!(files[1].files, [first.clone(), second.clone()]);
    let edited = open_file(&root, db, manifest, &second).unwrap();
    save_file(
        &root,
        db,
        manifest,
        &second,
        "新写第二卷。",
        &edited.base_hash,
    )
    .unwrap();
    create_draft(&root, db, manifest, FileKind::Outline, "计划", None).unwrap();
    assert!(path.join("大纲/计划.md").is_file());
    assert_eq!(root.read(&first).unwrap(), "旧稿一".as_bytes());
    assert_eq!(root.read(&second).unwrap(), "新写第二卷。".as_bytes());
}

#[test]
fn lists_empty_subfolders_and_non_markdown_files_in_custom_content_folders() {
    let tmp = tempdir().unwrap();
    let path = create_work(tmp.path(), "全书目录", vec![]).unwrap();
    let root = WorkRoot::new(&path).unwrap();
    let materials = "取材/史料";
    let material_empty = WorkPath::new("取材/史料/待归档").unwrap();
    let material_file = WorkPath::new("取材/史料/馆藏.pdf").unwrap();
    let guide_empty = WorkPath::new("指南/题材/空目录").unwrap();
    let board_empty = WorkPath::new("工作台/待整理").unwrap();
    for directory in [&material_empty, &guide_empty, &board_empty] {
        root.create_dir_all(directory).unwrap();
    }
    root.write(&material_file, b"%PDF-example").unwrap();

    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &path, &settings).unwrap();
    let session = manager.active().unwrap();
    let mut groups = session.manifest().groups.clone();
    groups.materials = materials.into();
    let folders = list_folders(&root, session.db(), &groups).unwrap();

    for (kind, path) in [
        (FileKind::Material, material_empty),
        (FileKind::Guide, guide_empty),
        (FileKind::Board, board_empty),
    ] {
        let folder = folders.iter().find(|folder| folder.kind == kind).unwrap();
        assert!(folder.directories.contains(&path));
    }
    let material_folder = folders
        .iter()
        .find(|folder| folder.kind == FileKind::Material)
        .unwrap();
    assert_eq!(material_folder.directory, materials);
    assert_eq!(material_folder.files, [material_file]);
}

#[test]
fn manages_nested_markdown_and_recycles_only_confirmed_entries() {
    let tmp = tempdir().unwrap();
    let path = create_work(tmp.path(), "文件树", vec![]).unwrap();
    let root = WorkRoot::new(&path).unwrap();
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &path, &settings).unwrap();
    let session = manager.active().unwrap();
    let (db, manifest) = (session.db(), session.manifest());
    let kind = FileKind::Manuscript;
    let volume = WorkPath::new("正文/第一卷").unwrap();
    let empty = WorkPath::new("正文/第一卷/空目录").unwrap();
    let outline = WorkPath::new("大纲/第一卷").unwrap();
    create_folder(&root, &manifest.groups, kind, "第一卷", None).unwrap();
    create_folder(&root, &manifest.groups, kind, "空目录", Some(&volume)).unwrap();
    create_folder(&root, &manifest.groups, FileKind::Outline, "第一卷", None).unwrap();
    assert_eq!(
        list_folders(&root, db, &manifest.groups).unwrap()[1].directories,
        [volume.clone(), empty]
    );
    assert!(create_folder(&root, &manifest.groups, FileKind::Material, "越界", None).is_err());
    assert!(create_draft(&root, db, manifest, kind, "越界", Some(&outline)).is_err());
    assert!(
        preview_trash(
            &root,
            &manifest.groups,
            kind,
            &WorkPath::new("正文").unwrap()
        )
        .is_err()
    );

    let draft = create_draft(&root, db, manifest, kind, "序章.MD", Some(&volume)).unwrap();
    assert_eq!(draft.path.as_str(), "正文/第一卷/序章.md");
    let preview = preview_trash(&root, &manifest.groups, kind, &volume).unwrap();
    assert_eq!(preview.len(), 3);
    let added = create_draft(&root, db, manifest, kind, "新稿.txt", Some(&volume)).unwrap();
    assert!(added.path.as_str().ends_with(".md"));
    assert!(trash_confirmed(&root, db, manifest, kind, &volume, &preview).is_err());
    assert!(path.join(added.path.to_relative_path_buf()).is_file());

    let file_preview = preview_trash(&root, &manifest.groups, kind, &added.path).unwrap();
    trash_confirmed(&root, db, manifest, kind, &added.path, &file_preview).unwrap();
    assert!(path.join(volume.to_relative_path_buf()).is_dir());
    assert!(!path.join(added.path.to_relative_path_buf()).exists());
    assert!(path.join(draft.path.to_relative_path_buf()).is_file());
    trash_confirmed(&root, db, manifest, kind, &volume, &preview).unwrap();
    assert!(!path.join(volume.to_relative_path_buf()).exists());
    assert!(path.join(outline.to_relative_path_buf()).is_dir());
    let group = &list_folders(&root, db, &manifest.groups).unwrap()[1];
    assert!(group.files.is_empty() && group.directories.is_empty());
}

#[test]
fn lists_direct_entry_cards_and_keeps_legacy_markdown_compatible() {
    let tmp = tempdir().unwrap();
    let path = create_work(tmp.path(), "设定卡", vec![]).unwrap();
    let root = WorkRoot::new(&path).unwrap();
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &path, &settings).unwrap();
    let session = manager.active().unwrap();
    let (db, manifest) = (session.db(), session.manifest());
    create_folder(&root, &manifest.groups, FileKind::Entry, "人物", None).unwrap();
    let directory = WorkPath::new("设定/人物").unwrap();
    let draft = "---\ntitle: 林晚\nsummary: 雨城译者\n---\n\n全文";
    assert!(create_entry(&root, db, manifest, Some(&directory), "缺少设定属性").is_err());
    let created = create_entry(&root, db, manifest, Some(&directory), draft).unwrap();
    assert_eq!(created.path.as_str(), "设定/人物/林晚.md");
    assert!(matches!(
        create_entry(&root, db, manifest, Some(&directory), draft),
        Err(Error::AlreadyExists)
    ));
    let old = WorkPath::new("设定/旧条目.md").unwrap();
    root.write(&old, b"legacy").unwrap();
    open_file(&root, db, manifest, &old).unwrap();
    let cards = list_entry_cards(&root, db, &manifest.groups, Some(&directory)).unwrap();
    assert_eq!(cards.len(), 1);
    assert_eq!(cards[0].1.summary.as_deref(), Some("雨城译者"));
    let root_cards = list_entry_cards(&root, db, &manifest.groups, None).unwrap();
    assert_eq!(root_cards.len(), 1);
    assert_eq!(root_cards[0].0, old);
    assert!(root_cards[0].1.title.is_none());
}

#[test]
fn explorer_lists_only_unassigned_visible_texts() {
    let tmp = tempdir().unwrap();
    let path = create_work(tmp.path(), "分区外文稿", vec![]).unwrap();
    let root = WorkRoot::new(&path).unwrap();
    root.create_dir(&WorkPath::new("旧稿").unwrap()).unwrap();
    for name in ["AGENTS.md", "旧稿/雨夜.TXT", "正文/第一章.md", "提纲.json"] {
        root.write(&WorkPath::new(name).unwrap(), b"text").unwrap();
    }
    let settings = SettingsStore::new(tmp.path().join("settings.json"));
    let mut manager = WorkManager::new();
    open_work(&mut manager, &path, &settings).unwrap();
    let session = manager.active().unwrap();
    let mut paths =
        zembla_storage::work_folders::list_loose_texts(session.db(), &session.manifest().groups)
            .unwrap();
    paths.sort_by(|a, b| a.as_str().cmp(b.as_str()));
    assert_eq!(
        paths,
        [
            WorkPath::new("AGENTS.md").unwrap(),
            WorkPath::new("旧稿/雨夜.TXT").unwrap()
        ]
    );
}
