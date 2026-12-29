//! 阶段 3（迁移与最小 Forge）端到端验收测试。
//!
//! 严格对应 `docs/redesign/development-plan.md` 阶段 3 五项验收门槛：
//! 1. 旧 Markdown 文件字节不变；
//! 2. 旧会话和历史署名可读；
//! 3. 迁移失败可以恢复（双库自动回滚 + 已完成迁移手动回滚）；
//! 4. 插件不能直接访问磁盘、密钥、网络或其他作品（含升级失败回滚与停用后只读降级）；
//! 5. 插件记录可以从正文反查，正文变化后引用会失效并等待刷新（官方时间线与物件追踪插件）。

use serde_json::json;
use std::collections::BTreeSet;
use tempfile::TempDir;
use zembla_core::{
    agent_profile::{AgentMemoryMode, AgentProfilesBundle, AgentSouls},
    harness::{
        context::MemoryStatus,
        forge_engine::{
            ConfirmationStatus, ForgeEvent, ForgePluginCapability, ForgePluginManifest,
            ForgeRecord, ForgeRelation, OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID,
            PluginModelContextPolicy, ProvenanceTargetKind, official_timeline_objects_plugin,
            query_object_trace,
        },
        identity::Studio,
        ids::{Revision, StudioId, WorkId},
    },
    path::WorkPath,
    work::Manifest,
};
use zembla_storage::{
    agent::{
        conversations::{self, Area, Effort, Preferences},
        papyrus,
    },
    db::WorkDb,
    file_io::save_file,
    forge_engine::{AttachProvenanceRequest, ForgePluginHost},
    index::scan_work,
    migration::{
        ExecuteMigrationParams, execute_legacy_migration, preview_legacy_migration,
        rollback_legacy_migration, snapshot_all_markdown_hashes,
    },
    studio_db::StudioDb,
    work::{create_work, read_manifest},
    work_fs::WorkRoot,
};

struct LegacyWorkFixture {
    _tmp: TempDir,
    work_id: WorkId,
    root: WorkRoot,
    db: WorkDb,
    manifest: Manifest,
}

fn setup_legacy_work(title: &str, files: &[(&str, &[u8])]) -> LegacyWorkFixture {
    let tmp = tempfile::tempdir().unwrap();
    let dir = create_work(tmp.path(), title, vec![]).unwrap();
    let root = WorkRoot::new(&dir).unwrap();
    let manifest = read_manifest(&dir).unwrap();
    let work_id = WorkId::parse(&manifest.id).unwrap();
    for (rel, bytes) in files {
        let wp = WorkPath::new(*rel).unwrap();
        if let Some((parent, _)) = rel.rsplit_once('/') {
            let p_wp = WorkPath::new(parent).unwrap();
            root.create_dir_all(&p_wp).unwrap();
        }
        root.write(&wp, bytes).unwrap();
    }
    let db = WorkDb::open(&dir.join(".zembla").join("project.db")).unwrap();
    scan_work(&root, &db, &manifest).unwrap();
    LegacyWorkFixture {
        _tmp: tmp,
        work_id,
        root,
        db,
        manifest,
    }
}

#[test]
fn phase3_legacy_migration_is_byte_lossless_preserves_history_and_recovers_on_failure() {
    // 包含 UTF-8 BOM + CRLF 的真实旧稿与旧 SKILL.md，验证迁移前后逐字节完全一致
    let ch1_bytes = "\u{feff}# 第一章\r\n\r\n林晚把旧借书卡塞回书页。\r\n".as_bytes();
    let skill_bytes = "---\nname: 对白减法\ndescription: 少写解释句\ntrigger: manual\nenabled: true\n---\n\n删去多余的心理总结。\n".as_bytes();
    let work = setup_legacy_work(
        "雨城旧书",
        &[
            ("正文/01-借书卡.md", ch1_bytes),
            ("指南/正文/对白减法/SKILL.md", skill_bytes),
        ],
    );

    // 写入旧会话与旧 Papyrus 委派名单
    let conv = conversations::create(
        &work.db,
        Area::Outline,
        Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "demo-model".into(),
            effort: Effort::Default,
            native_effort: true,
        },
    )
    .unwrap();
    let roster: papyrus::Roster = serde_json::from_value(json!({
        "area": "outline",
        "session": conv.summary.id,
        "nodes": [{ "name": "伏笔核对官", "parent": null }]
    }))
    .unwrap();
    papyrus::manage(&work.db, Some(roster)).unwrap();

    let profiles = AgentProfilesBundle {
        memory_mode: AgentMemoryMode::Proactive,
        user_profile: "喜欢短句。\n\n## 动态记忆\n- 避免解释性套语\n".into(),
        souls: AgentSouls {
            manuscript: "# 执笔人格\n克制、留白。\n\n## 动态记忆\n- 《雨城旧书》里林晚戴灰围巾\n"
                .into(),
            ..AgentSouls::default()
        },
    };

    let studio_db = StudioDb::open_in_memory().unwrap();
    let studio_id = StudioId::generate();
    studio_db
        .upsert_studio(&Studio {
            id: studio_id.clone(),
            name: "我的编辑室".into(),
            revision: Revision::INITIAL,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        })
        .unwrap();

    let before_hashes = snapshot_all_markdown_hashes(&work.root).unwrap();

    // 1. 只读预览：列出助手、待审记忆、旧 Skill 与 Papyrus，不改动任何表
    let preview =
        preview_legacy_migration(&work.root, &work.db, &work.manifest, &profiles).unwrap();
    assert_eq!(preview.parsed_profiles.len(), 1);
    assert_eq!(preview.review_queue.len(), 3);
    assert_eq!(preview.legacy_skill_count, 1);
    assert_eq!(preview.legacy_conversation_count, 1);
    assert_eq!(preview.legacy_papyrus_roster_count, 1);

    // 2. 迁移失败故障注入：模拟中途故障，确认 studio.db 与 project.db 全部原子回滚
    let failed = execute_legacy_migration(ExecuteMigrationParams {
        root: &work.root,
        work_db: &work.db,
        studio_db: &studio_db,
        studio_id: &studio_id,
        manifest: &work.manifest,
        profiles: &profiles,
        migrated_at: "2026-12-29T01:00:00Z",
        simulate_work_db_failure: true,
    });
    assert!(failed.is_err());
    assert!(studio_db.list_assistants(&studio_id).unwrap().is_empty());
    assert!(
        studio_db
            .list_studio_memories(&studio_id)
            .unwrap()
            .is_empty()
    );
    assert!(
        studio_db
            .list_skill_definitions(&studio_id)
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        snapshot_all_markdown_hashes(&work.root).unwrap(),
        before_hashes
    );

    // 3. 正式执行迁移：全部落库，且所有 Markdown 文件逐字节不变
    let report = execute_legacy_migration(ExecuteMigrationParams {
        root: &work.root,
        work_db: &work.db,
        studio_db: &studio_db,
        studio_id: &studio_id,
        manifest: &work.manifest,
        profiles: &profiles,
        migrated_at: "2026-12-29T01:01:00Z",
        simulate_work_db_failure: false,
    })
    .unwrap();
    assert_eq!(report.assistants_migrated, 1);
    assert_eq!(report.roles_migrated, 6);
    assert_eq!(report.skills_migrated, 1);
    assert_eq!(report.historical_papyrus_runs_migrated, 1);
    assert!(!report.deduplicated);
    assert_eq!(
        snapshot_all_markdown_hashes(&work.root).unwrap(),
        before_hashes
    );

    // 3b. 二次幂等执行迁移：返回 deduplicated=true，绝不重复建对象，Markdown 字节 100% 不变
    let repeat_report = execute_legacy_migration(ExecuteMigrationParams {
        root: &work.root,
        work_db: &work.db,
        studio_db: &studio_db,
        studio_id: &studio_id,
        manifest: &work.manifest,
        profiles: &profiles,
        migrated_at: "2026-12-29T01:02:00Z",
        simulate_work_db_failure: false,
    })
    .unwrap();
    assert!(repeat_report.deduplicated);
    assert_eq!(repeat_report.migration_id, report.migration_id);
    assert_eq!(studio_db.list_assistants(&studio_id).unwrap().len(), 1);
    assert_eq!(studio_db.list_studio_memories(&studio_id).unwrap().len(), 3);
    assert_eq!(
        studio_db.list_skill_definitions(&studio_id).unwrap().len(),
        1
    );
    let role_count_after_repeat: i64 = work
        .db
        .with_conn(|c| Ok(c.query_row("SELECT COUNT(*) FROM work_roles", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(role_count_after_repeat, 6);
    assert_eq!(
        snapshot_all_markdown_hashes(&work.root).unwrap(),
        before_hashes
    );
    assert_eq!(
        work.root
            .read(&WorkPath::new("正文/01-借书卡.md").unwrap())
            .unwrap(),
        ch1_bytes
    );

    // 旧动态记忆一律标为 Candidate，绝不自动当 Active 跨书生效
    let migrated_mems = studio_db.list_studio_memories(&studio_id).unwrap();
    assert_eq!(migrated_mems.len(), 3);
    assert!(
        migrated_mems
            .iter()
            .all(|m| m.entry.status == MemoryStatus::Candidate)
    );

    // 旧会话与历史署名完全可读
    let loaded_conv = conversations::load(&work.db, Area::Outline, &conv.summary.id).unwrap();
    assert_eq!(loaded_conv.summary.id, conv.summary.id);
    let papyrus_after = papyrus::manage(&work.db, None).unwrap();
    assert!(papyrus_after.contains("伏笔核对官"));

    // 4. 手动回滚：清理全部新迁移记录，旧表与 Markdown 完好无损
    rollback_legacy_migration(
        &work.db,
        &studio_db,
        &report.migration_id,
        &report.rollback_ledger,
        "2026-12-29T01:05:00Z",
    )
    .unwrap();
    assert!(studio_db.list_assistants(&studio_id).unwrap().is_empty());
    assert!(
        studio_db
            .list_studio_memories(&studio_id)
            .unwrap()
            .is_empty()
    );
    assert!(
        studio_db
            .list_skill_definitions(&studio_id)
            .unwrap()
            .is_empty()
    );
    let role_count: i64 = work
        .db
        .with_conn(|c| Ok(c.query_row("SELECT COUNT(*) FROM work_roles", [], |r| r.get(0))?))
        .unwrap();
    assert_eq!(role_count, 0);
    assert_eq!(
        snapshot_all_markdown_hashes(&work.root).unwrap(),
        before_hashes
    );
}

#[test]
fn phase3_forge_sandbox_plugin_lifecycle_official_timeline_and_provenance_invalidation() {
    let ch9_original = "# 抽屉\n\n掌柜把借书卡锁进抽屉，林晚已经离店。\n";
    let ch14_original = "# 还书\n\n林晚从书里抽出那张借书卡。\n";
    let ch18_original = "# 真相\n\n插叙：第十二章夜里，掌柜悄悄把借书卡夹回书里。\n";
    let book_a = setup_legacy_work(
        "旧书店借书卡",
        &[
            ("正文/09-抽屉.md", ch9_original.as_bytes()),
            ("正文/14-还书.md", ch14_original.as_bytes()),
            ("正文/18-真相.md", ch18_original.as_bytes()),
        ],
    );
    let book_b = setup_legacy_work(
        "隔离乙书",
        &[("正文/01-序章.md", "# 序章\n\n乙书。\n".as_bytes())],
    );

    let host_a = ForgePluginHost::new(&book_a.db, &book_a.work_id);

    // 1. 沙箱边界：试图申请磁盘、网络、密钥、SQLite、Shell 或跨作品能力的插件一律被拒绝安装
    for forbidden in [
        ForgePluginCapability::RawDiskAccess,
        ForgePluginCapability::RawSqliteAccess,
        ForgePluginCapability::CredentialAccess,
        ForgePluginCapability::NetworkAccess,
        ForgePluginCapability::ShellAccess,
        ForgePluginCapability::CrossWorkAccess,
    ] {
        let malicious = ForgePluginManifest {
            plugin_id: "evil.plugin".into(),
            name: "越权插件".into(),
            version: 1,
            upstream_version: None,
            host_min_version: "1.0.0".into(),
            description: "试图逃逸沙箱".into(),
            record_types: vec!["x".into()],
            relation_types: vec![],
            event_kinds: vec![],
            capabilities: BTreeSet::from([ForgePluginCapability::ForgeRead, forbidden]),
            model_context_policy: PluginModelContextPolicy::OptInOnly,
            migrations: vec![],
            degraded_read_label: "只读".into(),
        };
        assert!(
            host_a
                .install_plugin(&malicious, "2026-12-29T00:00:00Z")
                .is_err()
        );
    }

    // 2. 安装官方「时间线与物件追踪」插件（走通用契约，无宿主特判）
    host_a
        .install_official_timeline_objects("2026-12-29T00:00:00Z")
        .unwrap();

    // 跨作品拒绝：把乙书 work_id 写入甲书宿主必须失败
    let cross_work_record = ForgeRecord {
        id: "rec_cross".into(),
        work_id: book_b.work_id.clone(),
        plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
        record_type: "object_item".into(),
        title: "跨书物件".into(),
        aliases: vec![],
        branch: "main".into(),
        fields: json!({}),
        story_order: None,
        narrative_chapter_order: None,
        confirmation_status: ConfirmationStatus::Confirmed,
        manual_override: false,
        revision: Revision::INITIAL,
        created_at: "2026-12-29T00:00:01Z".into(),
        updated_at: "2026-12-29T00:00:01Z".into(),
    };
    assert!(host_a.upsert_record(&cross_work_record).is_err());

    // 3. 写入物件记录、有向关系与三幕事件（含第18章插叙第12章放回）
    let card_rec = ForgeRecord {
        id: "rec_card".into(),
        work_id: book_a.work_id.clone(),
        plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
        record_type: "object_item".into(),
        title: "旧借书卡".into(),
        aliases: vec!["借书卡".into(), "蓝卡".into()],
        branch: "main".into(),
        fields: json!({ "origin": "旧书店" }),
        story_order: Some(30),
        narrative_chapter_order: Some(3),
        confirmation_status: ConfirmationStatus::Confirmed,
        manual_override: true,
        revision: Revision::INITIAL,
        created_at: "2026-12-29T00:00:02Z".into(),
        updated_at: "2026-12-29T00:00:02Z".into(),
    };
    let drawer_rec = ForgeRecord {
        id: "rec_drawer".into(),
        title: "柜台抽屉".into(),
        aliases: vec!["抽屉".into()],
        record_type: "timeline_anchor".into(),
        ..card_rec.clone()
    };
    host_a.upsert_record(&card_rec).unwrap();
    host_a.upsert_record(&drawer_rec).unwrap();
    host_a
        .upsert_relation(&ForgeRelation {
            id: "rel_card_drawer".into(),
            work_id: book_a.work_id.clone(),
            plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
            relation_type: "object_location".into(),
            from_record_id: "rec_card".into(),
            to_record_id: "rec_drawer".into(),
            role_label: "锁入".into(),
            branch: "main".into(),
            effective_story_order: Some(90),
            effective_narrative_order: Some(9),
            confirmation_status: ConfirmationStatus::Confirmed,
            revision: Revision::INITIAL,
            created_at: "2026-12-29T00:00:02Z".into(),
            updated_at: "2026-12-29T00:00:02Z".into(),
        })
        .unwrap();
    // 反向查询：从抽屉也能查回借书卡
    assert_eq!(
        host_a.list_relations_touching("rec_drawer").unwrap().len(),
        1
    );

    for (id, title, story_ord, narr_ch, from_loc, to_loc) in [
        ("evt_9", "掌柜锁卡进抽屉", 90, 9, "柜台", "抽屉"),
        ("evt_14", "林晚从书里抽卡", 140, 14, "书里", "林晚手中"),
        ("evt_18", "插叙：掌柜夹回书里", 120, 18, "抽屉", "书里"),
    ] {
        host_a
            .upsert_event(&ForgeEvent {
                id: id.into(),
                work_id: book_a.work_id.clone(),
                plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
                event_kind: "object_transfer".into(),
                title: title.into(),
                branch: "main".into(),
                story_order: Some(story_ord),
                narrative_chapter_order: Some(narr_ch),
                participants: json!(["掌柜", "林晚"]),
                state_changes: json!({
                    "objectRecordId": "rec_card",
                    "fromLocation": from_loc,
                    "toLocation": to_loc
                }),
                confirmation_status: ConfirmationStatus::Confirmed,
                source_run_id: None,
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:03Z".into(),
                updated_at: "2026-12-29T00:00:03Z".into(),
            })
            .unwrap();
    }

    // 4. 锚定正文双向出处（绝不向 Markdown 写入任何私有标记）
    let ch9_before = book_a
        .root
        .read(&WorkPath::new("正文/09-抽屉.md").unwrap())
        .unwrap();
    let prov9 = host_a
        .attach_provenance(
            &book_a.root,
            AttachProvenanceRequest {
                provenance_id: "prov_ch9",
                plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID,
                target_kind: ProvenanceTargetKind::Event,
                target_id: "evt_9",
                file_id: "file_ch9",
                source_path: "正文/09-抽屉.md",
                excerpt_text: "掌柜把借书卡锁进抽屉",
                chapter_order: Some(9),
                recorded_at: "2026-12-29T00:00:04Z",
            },
        )
        .unwrap();
    assert!(!prov9.stale);
    assert_eq!(
        book_a
            .root
            .read(&WorkPath::new("正文/09-抽屉.md").unwrap())
            .unwrap(),
        ch9_before
    );
    host_a
        .attach_provenance(
            &book_a.root,
            AttachProvenanceRequest {
                provenance_id: "prov_ch18",
                plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID,
                target_kind: ProvenanceTargetKind::Event,
                target_id: "evt_18",
                file_id: "file_ch18",
                source_path: "正文/18-真相.md",
                excerpt_text: "掌柜悄悄把借书卡夹回书里",
                chapter_order: Some(18),
                recorded_at: "2026-12-29T00:00:04Z",
            },
        )
        .unwrap();

    // 从正文反查关联的 Forge 记录，并验证盲读截止点隐藏第 18 章出处
    assert!(
        host_a
            .sources_for_target("evt_18", Some(14))
            .unwrap()
            .is_empty()
    );
    let sources = host_a.sources_for_target("evt_18", None).unwrap();
    assert_eq!(sources.len(), 1);
    assert_eq!(sources[0].source_path, "正文/18-真相.md");
    let rev9 = host_a
        .reverse_lookup_by_path("正文/09-抽屉.md", Some(14))
        .unwrap();
    assert_eq!(rev9.len(), 1);
    assert_eq!(rev9[0].target_id, "evt_9");
    assert!(
        host_a
            .reverse_lookup_by_path("正文/18-真相.md", Some(14))
            .unwrap()
            .is_empty()
    );

    // 5. 正文变化后，出处立即标为 stale 等待刷新，且反映在物件行迹报告中
    let ch9_wp = WorkPath::new("正文/09-抽屉.md").unwrap();
    let ch9_hash = blake3::hash(&ch9_before).to_hex().to_string();
    save_file(
        &book_a.root,
        &book_a.db,
        &book_a.manifest,
        &ch9_wp,
        "# 抽屉\n\n掌柜把借书卡直接塞进了信封。\n",
        &ch9_hash,
    )
    .unwrap();
    let invalidated = host_a
        .refresh_provenance_for_path(&book_a.root, "正文/09-抽屉.md", "第9章正文已修改")
        .unwrap();
    assert_eq!(invalidated, 1);
    let rev9_after = host_a
        .reverse_lookup_by_path("正文/09-抽屉.md", None)
        .unwrap();
    assert!(rev9_after[0].stale);

    let all_events = host_a
        .list_events(Some(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID))
        .unwrap();
    let trace = query_object_trace("rec_card", &all_events, &rev9_after, "main", Some(14));
    assert!(
        trace
            .steps
            .iter()
            .any(|s| s.event_id == "evt_9" && s.has_stale_provenance)
    );
    assert_eq!(trace.gaps.len(), 1); // 截至第14章盲读视角保留「抽屉 → 书里」缺口

    // 6. 插件升级失败原子回滚：版本号与数据保持 v1 不变
    let mut v2 = official_timeline_objects_plugin();
    v2.version = 2;
    let failed_upgrade = host_a.upgrade_plugin(&v2, "2026-12-29T00:05:00Z", |tx, _old, _new| {
        tx.execute(
            "UPDATE forge_records SET title = '半成品损坏名' WHERE id = 'rec_card'",
            [],
        )?;
        Err(zembla_storage::Error::DbState(
            "模拟 v2 迁移中途失败".into(),
        ))
    });
    assert!(failed_upgrade.is_err());
    assert_eq!(
        host_a
            .get_plugin(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID)
            .unwrap()
            .unwrap()
            .manifest
            .version,
        1
    );
    let recs = host_a
        .list_records(Some(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID))
        .unwrap();
    assert_eq!(
        recs.iter().find(|r| r.id == "rec_card").unwrap().title,
        "旧借书卡"
    );

    // 7. 停用插件：禁止一切新写入，但历史记录、事件与正文反查依然完整可读
    host_a
        .disable_plugin(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID, "2026-12-29T00:06:00Z")
        .unwrap();
    assert!(host_a.upsert_record(&card_rec).is_err());
    assert_eq!(
        host_a
            .list_records(Some(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID))
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        host_a
            .list_events(Some(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID))
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        host_a
            .reverse_lookup_by_path("正文/09-抽屉.md", None)
            .unwrap()
            .len(),
        1
    );
}
