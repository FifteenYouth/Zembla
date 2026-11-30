use std::fs;
use tempfile::tempdir;
use zembla_core::{path::WorkPath, work::FileKind};
use zembla_storage::{
    Error,
    file_io::{open_file, save_file},
    recent::SettingsStore,
    work::create_work,
    work_access::{import_work, open_work},
    work_folders::{create_draft, list_folders},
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
        let opened = create_draft(&root, db, manifest, folder, "雨夜.md").unwrap();
        assert_eq!(opened.path.as_str(), format!("{directory}/雨夜.md"));
        let expected_path = WorkPath::new(format!("{directory}/雨夜.md")).unwrap();
        save_file(&root, db, manifest, &expected_path, body, &opened.base_hash).unwrap();
        assert!(matches!(
            create_draft(&root, db, manifest, folder, "雨夜"),
            Err(Error::AlreadyExists)
        ));
        let reopened = open_file(&root, db, manifest, &expected_path).unwrap();
        assert_eq!(reopened.content.as_deref(), Some(body));
        let folders = list_folders(db, &manifest.groups).unwrap();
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
        let create = |title| create_draft(&root, db, manifest, FileKind::Manuscript, title);
        let first = scope.spawn(move || create("第一稿"));
        let second = scope.spawn(move || create("第二稿"));
        first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();
    });
    assert_eq!(
        list_folders(db, &manifest.groups).unwrap()[1].files,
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
    let files = list_folders(db, &groups).unwrap();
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
    create_draft(&root, db, manifest, FileKind::Outline, "计划").unwrap();
    assert!(path.join("大纲/计划.md").is_file());
    assert_eq!(root.read(&first).unwrap(), "旧稿一".as_bytes());
    assert_eq!(root.read(&second).unwrap(), "新写第二卷。".as_bytes());
}
