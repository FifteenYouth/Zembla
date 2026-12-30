//! R4 全链路无损迁移演练测试。
//!
//! 严格覆盖 `docs/redesign/rebuild-plan.md` R4 验收门槛：
//! 预览 → 迁移前快照备份 → 故障注入自动回滚 → 正式执行（含六助手、user.md/soul.md 动态记忆待审、
//! 旧私有技能作品作用域、Papyrus 历史、work_decisions 单书记忆、既有 Forge 记录保留）→
//! 逐字节 BLAKE3 哈希核对 → 二次幂等执行 → 手动回滚。

use serde_json::json;
use zembla_core::{
    agent_profile::{AgentMemoryMode, AgentProfilesBundle, AgentSouls},
    harness::{
        context::MemoryStatus,
        forge_engine::{
            ConfirmationStatus, ForgeEvent, ForgeRecord, OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID,
        },
        identity::{ScopeRef, Studio},
        ids::{Revision, StudioId, WorkId},
    },
    path::WorkPath,
};
use zembla_snapshot::create_work_checkpoint;
use zembla_storage::{
    agent::{
        conversations::{self, Area, Effort, Preferences},
        papyrus,
    },
    db::WorkDb,
    forge_engine::ForgePluginHost,
    index::scan_work,
    migration::{
        ExecuteMigrationParams, execute_legacy_migration, preview_legacy_migration,
        rollback_legacy_migration, snapshot_all_markdown_hashes,
    },
    studio_db::StudioDb,
    work::{create_work, read_manifest},
    work_fs::WorkRoot,
};

#[test]
fn r4_full_legacy_migration_rehearsal_is_lossless_idempotent_and_reversible() {
    let tmp = tempfile::tempdir().unwrap();
    let ch1_bytes = "\u{feff}# 第一章 借书卡\r\n\r\n林晚在雨夜推开旧书店木门。\r\n".as_bytes();
    let outline_bytes = "# 总纲\r\n\r\n三幕结构：相遇 → 失窃 → 真相。\r\n".as_bytes();
    let entry_bytes = "# 林晚\r\n\r\n旧书店学徒，习惯把钥匙串藏在内袋。\r\n".as_bytes();
    let skill_always_bytes =
        "---\nname: 雨城腔调\ndescription: 保持克制叙事\ntrigger: always\nenabled: true\n---\n\n多用具体动作代替心理总结。\n"
            .as_bytes();
    let skill_manual_bytes =
        "---\nname: 对白压缩\ndescription: 按需删去解释性对白\ntrigger: manual\nenabled: false\n---\n\n保留停顿与言外之意。\n"
            .as_bytes();

    let dir = create_work(tmp.path(), "雨城旧书店全样本", vec![]).unwrap();
    let root = WorkRoot::new(&dir).unwrap();
    let manifest = read_manifest(&dir).unwrap();
    let work_id = WorkId::parse(&manifest.id).unwrap();

    for (rel, bytes) in [
        ("正文/01-借书卡.md", ch1_bytes),
        ("大纲/总纲.md", outline_bytes),
        ("设定/林晚.md", entry_bytes),
        ("指南/正文/雨城腔调/SKILL.md", skill_always_bytes),
        ("指南/正文/对白压缩/SKILL.md", skill_manual_bytes),
    ] {
        let wp = WorkPath::new(rel).unwrap();
        if let Some((parent, _)) = rel.rsplit_once('/') {
            root.create_dir_all(&WorkPath::new(parent).unwrap())
                .unwrap();
        }
        root.write(&wp, bytes).unwrap();
    }

    let db = WorkDb::open(&dir.join(".zembla").join("project.db")).unwrap();
    scan_work(&root, &db, &manifest).unwrap();

    // 旧会话与历史消息
    let conv = conversations::create(
        &db,
        Area::Manuscript,
        Preferences {
            endpoint: "https://example.com/v1/chat/completions".into(),
            provider_id: None,
            model: "legacy-model".into(),
            effort: Effort::Default,
            native_effort: true,
        },
    )
    .unwrap();
    let msg1_json = serde_json::to_string(&json!({
        "role": "user",
        "content": "请检查第一章的节奏。"
    }))
    .unwrap();
    let msg2_json = serde_json::to_string(&json!({
        "role": "assistant",
        "content": "开篇留白充足，建议压紧第二段过渡。"
    }))
    .unwrap();
    db.with_conn(|conn| {
        conn.execute(
            "INSERT INTO conversation_messages (conversation_id, seq, role, payload, created_at)
             VALUES (?1, 1, 'user', ?2, '2026-12-20T10:00:00Z')",
            rusqlite::params![conv.summary.id, &msg1_json],
        )?;
        conn.execute(
            "INSERT INTO conversation_messages (conversation_id, seq, role, payload, created_at)
             VALUES (?1, 2, 'assistant', ?2, '2026-12-20T10:00:05Z')",
            rusqlite::params![conv.summary.id, &msg2_json],
        )?;
        conn.execute(
            "INSERT INTO work_decisions (id, content, source_conversation_id, updated_at)
             VALUES ('dec_1', '第三章前不揭晓掌柜真实姓氏', ?1, '2026-12-21T08:00:00Z')",
            [conv.summary.id.as_str()],
        )?;
        conn.execute(
            "INSERT INTO work_decisions (id, content, source_conversation_id, updated_at)
             VALUES ('dec_2', '本书采用第一人称有限视角', ?1, '2026-12-22T09:00:00Z')",
            [conv.summary.id.as_str()],
        )?;
        Ok(())
    })
    .unwrap();

    // 旧 Papyrus 委派记录
    let roster: papyrus::Roster = serde_json::from_value(json!({
        "area": "manuscript",
        "session": conv.summary.id,
        "nodes": [{ "name": "节奏校对官", "parent": null }]
    }))
    .unwrap();
    papyrus::manage(&db, Some(roster)).unwrap();

    // 既有官方 Forge 记录与事件（迁移与回滚均不得破坏）
    let host = ForgePluginHost::new(&db, &work_id);
    host.install_official_timeline_objects("2026-12-20T00:00:00Z")
        .unwrap();
    host.upsert_record(&ForgeRecord {
        id: "rec_key".into(),
        work_id: work_id.clone(),
        plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
        record_type: "object_item".into(),
        title: "黄铜钥匙".into(),
        aliases: vec!["钥匙".into()],
        branch: "main".into(),
        fields: json!({}),
        story_order: Some(10),
        narrative_chapter_order: Some(1),
        confirmation_status: ConfirmationStatus::Confirmed,
        manual_override: false,
        revision: Revision::INITIAL,
        created_at: "2026-12-20T00:00:01Z".into(),
        updated_at: "2026-12-20T00:00:01Z".into(),
    })
    .unwrap();
    host.upsert_event(&ForgeEvent {
        id: "evt_1".into(),
        work_id: work_id.clone(),
        plugin_id: OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID.into(),
        event_kind: "object_transfer".into(),
        title: "林晚藏起钥匙".into(),
        branch: "main".into(),
        story_order: Some(10),
        narrative_chapter_order: Some(1),
        participants: json!(["林晚"]),
        state_changes: json!({}),
        confirmation_status: ConfirmationStatus::Confirmed,
        source_run_id: None,
        revision: Revision::INITIAL,
        created_at: "2026-12-20T00:00:02Z".into(),
        updated_at: "2026-12-20T00:00:02Z".into(),
    })
    .unwrap();

    // 全部 6 份旧助手档案 + user.md（含动态记忆与归属不明条目）
    let profiles = AgentProfilesBundle {
        memory_mode: AgentMemoryMode::Proactive,
        user_profile: "偏好短句与克制留白。\n\n## 动态记忆\n- 少用抽象心理形容词\n".into(),
        souls: AgentSouls {
            preference: "# 总控\n统筹全书结构。\n".into(),
            manuscript: "# 执笔\n重感官细节。\n\n## 动态记忆\n- 归属不明：雨夜常出现蓝灯笼\n"
                .into(),
            outline: "# 大纲\n重视伏笔回收。\n".into(),
            entry: "# 设定\n维持世界观一致性。\n".into(),
            board: "# 工作台\n擅长结构化整理。\n".into(),
            guide: "# 指南\n提炼可复用规范。\n".into(),
        },
    };

    let studio_db = StudioDb::open_in_memory().unwrap();
    let studio_id = StudioId::generate();
    studio_db
        .upsert_studio(&Studio {
            id: studio_id.clone(),
            name: "R4 演练编辑室".into(),
            revision: Revision::INITIAL,
            created_at: "2026-12-30T00:00:00Z".into(),
            updated_at: "2026-12-30T00:00:00Z".into(),
        })
        .unwrap();

    let before_hashes = snapshot_all_markdown_hashes(&root).unwrap();
    assert_eq!(before_hashes.len(), 5);

    // 1. 只读预览
    let preview = preview_legacy_migration(&root, &db, &manifest, &profiles).unwrap();
    assert_eq!(preview.parsed_profiles.len(), 6);
    assert_eq!(preview.area_role_mappings.len(), 6);
    assert_eq!(preview.legacy_skill_count, 2);
    assert_eq!(preview.legacy_conversation_count, 1);
    assert_eq!(preview.legacy_papyrus_roster_count, 1);
    assert_eq!(preview.legacy_decision_count, 2);
    // user 正文 + user 动态记忆 + manuscript 动态记忆
    assert_eq!(preview.review_queue.len(), 3);
    assert_eq!(snapshot_all_markdown_hashes(&root).unwrap(), before_hashes);

    // 2. 迁移前自动快照备份
    let checkpoint = create_work_checkpoint(&root, &db, &manifest, "旧数据迁移前自动快照").unwrap();
    assert!(checkpoint.file_count >= 3);
    assert_eq!(snapshot_all_markdown_hashes(&root).unwrap(), before_hashes);

    // 3. 故障注入：双库自动回滚，零残留
    let err = execute_legacy_migration(ExecuteMigrationParams {
        root: &root,
        work_db: &db,
        studio_db: &studio_db,
        studio_id: &studio_id,
        manifest: &manifest,
        profiles: &profiles,
        migrated_at: "2026-12-30T01:00:00Z",
        simulate_work_db_failure: true,
    });
    assert!(err.is_err());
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
    db.with_conn(|c| {
        for table in [
            "work_roles",
            "work_skill_bindings",
            "work_memory_entries",
            "workflow_runs",
            "legacy_migration_runs",
        ] {
            let count: i64 =
                c.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
            assert_eq!(count, 0, "故障回滚后 {table} 应为空");
        }
        Ok(())
    })
    .unwrap();
    assert_eq!(snapshot_all_markdown_hashes(&root).unwrap(), before_hashes);

    // 4. 正式执行迁移
    let report = execute_legacy_migration(ExecuteMigrationParams {
        root: &root,
        work_db: &db,
        studio_db: &studio_db,
        studio_id: &studio_id,
        manifest: &manifest,
        profiles: &profiles,
        migrated_at: "2026-12-30T01:01:00Z",
        simulate_work_db_failure: false,
    })
    .unwrap();
    assert!(!report.deduplicated);
    assert_eq!(report.markdown_files_verified, 5);
    assert_eq!(report.assistants_migrated, 6);
    assert_eq!(report.roles_migrated, 6);
    assert_eq!(report.skills_migrated, 2);
    assert_eq!(report.historical_papyrus_runs_migrated, 1);
    assert_eq!(report.decisions_migrated, 2);
    assert_eq!(report.review_queue.len(), 3);

    // 待审条目一律 Candidate（绝不自动升为跨书 Active）
    let studio_mems = studio_db.list_studio_memories(&studio_id).unwrap();
    assert_eq!(studio_mems.len(), 3);
    assert!(
        studio_mems
            .iter()
            .all(|m| m.entry.status == MemoryStatus::Candidate)
    );

    // 旧技能保持作品作用域，绝不放大为全局
    let skills = studio_db.list_skill_definitions(&studio_id).unwrap();
    assert_eq!(skills.len(), 2);
    assert!(
        skills
            .iter()
            .all(|s| s.definition.owner_scope == ScopeRef::work(&work_id))
    );

    // 旧 work_decisions 严格落入单书作用域 work_memory_entries
    db.with_conn(|c| {
        let mut stmt = c.prepare(
            "SELECT scope_kind, owner_id, topic, statement, source_kind, source_version
             FROM work_memory_entries ORDER BY topic ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, "work");
        assert_eq!(rows[0].1, work_id.as_str());
        assert_eq!(rows[0].2, "legacy_work_decision.dec_1");
        assert_eq!(rows[0].3, "第三章前不揭晓掌柜真实姓氏");
        assert_eq!(rows[0].4, "legacy_work_decision");
        assert_eq!(rows[0].5.as_deref(), Some(conv.summary.id.as_str()));
        assert_eq!(rows[1].2, "legacy_work_decision.dec_2");
        assert_eq!(rows[1].5.as_deref(), Some(conv.summary.id.as_str()));
        Ok(())
    })
    .unwrap();

    // 逐字节比对所有 Markdown 哈希与原始字节（含 BOM + CRLF）
    assert_eq!(snapshot_all_markdown_hashes(&root).unwrap(), before_hashes);
    assert_eq!(
        root.read(&WorkPath::new("正文/01-借书卡.md").unwrap())
            .unwrap(),
        ch1_bytes
    );
    assert_eq!(
        root.read(&WorkPath::new("大纲/总纲.md").unwrap()).unwrap(),
        outline_bytes
    );
    assert_eq!(
        root.read(&WorkPath::new("设定/林晚.md").unwrap()).unwrap(),
        entry_bytes
    );

    // 旧历史、决策、Papyrus、快照与 Forge 记录完整可读
    assert_eq!(
        conversations::load(&db, Area::Manuscript, &conv.summary.id)
            .unwrap()
            .summary
            .id,
        conv.summary.id
    );
    assert!(papyrus::manage(&db, None).unwrap().contains("节奏校对官"));
    assert_eq!(
        host.list_records(Some(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID))
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        host.list_events(Some(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID))
            .unwrap()
            .len(),
        1
    );

    // 5. 二次幂等执行：返回 deduplicated=true 且不产生任何重复行
    let repeat = execute_legacy_migration(ExecuteMigrationParams {
        root: &root,
        work_db: &db,
        studio_db: &studio_db,
        studio_id: &studio_id,
        manifest: &manifest,
        profiles: &profiles,
        migrated_at: "2026-12-30T01:02:00Z",
        simulate_work_db_failure: false,
    })
    .unwrap();
    assert!(repeat.deduplicated);
    assert_eq!(repeat.migration_id, report.migration_id);
    assert_eq!(repeat.decisions_migrated, 2);
    assert_eq!(studio_db.list_assistants(&studio_id).unwrap().len(), 6);
    assert_eq!(studio_db.list_studio_memories(&studio_id).unwrap().len(), 3);
    assert_eq!(
        studio_db.list_skill_definitions(&studio_id).unwrap().len(),
        2
    );
    db.with_conn(|c| {
        let dec_mem: i64 =
            c.query_row("SELECT COUNT(*) FROM work_memory_entries", [], |r| r.get(0))?;
        let roles: i64 = c.query_row("SELECT COUNT(*) FROM work_roles", [], |r| r.get(0))?;
        assert_eq!(dec_mem, 2);
        assert_eq!(roles, 6);
        Ok(())
    })
    .unwrap();
    assert_eq!(snapshot_all_markdown_hashes(&root).unwrap(), before_hashes);

    // 6. 手动回滚：清理全部新写入对象，保留旧表、快照、Forge 与 Markdown
    rollback_legacy_migration(
        &db,
        &studio_db,
        &report.migration_id,
        &report.rollback_ledger,
        "2026-12-30T01:05:00Z",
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
    db.with_conn(|c| {
        for table in [
            "work_roles",
            "work_skill_bindings",
            "work_memory_entries",
            "workflow_runs",
        ] {
            let count: i64 =
                c.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))?;
            assert_eq!(count, 0, "回滚后 {table} 应为空");
        }
        let status: String = c.query_row(
            "SELECT status FROM legacy_migration_runs WHERE id = ?1",
            [&report.migration_id],
            |r| r.get(0),
        )?;
        assert_eq!(status, "rolled_back");
        let old_dec: i64 = c.query_row("SELECT COUNT(*) FROM work_decisions", [], |r| r.get(0))?;
        assert_eq!(old_dec, 2);
        let snap_count: i64 =
            c.query_row("SELECT COUNT(*) FROM work_snapshots", [], |r| r.get(0))?;
        assert_eq!(snap_count, 1);
        Ok(())
    })
    .unwrap();
    assert_eq!(
        host.list_records(Some(OFFICIAL_TIMELINE_OBJECTS_PLUGIN_ID))
            .unwrap()
            .len(),
        1
    );
    assert_eq!(snapshot_all_markdown_hashes(&root).unwrap(), before_hashes);
}
