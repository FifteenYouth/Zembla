//! 阶段 2（上下文与 Agent Runtime）Rust 端离线端到端验收测试。
//!
//! 覆盖 `docs/redesign/development-plan.md` 阶段 2 全部五项验收门槛及长程失效用例：
//! 1. 换书只改变作品材料，不带走另一部作品的事实；
//! 2. 换助手只改变人格和适用经验；
//! 3. 换岗位只改变职责、交付、工具和材料范围（同人兼岗权限不合并）；
//! 4. 盲读不泄露未来内容、谜底、历史判断、索引项、技能或工具描述；
//! 5. 索引失效与“第12章补写使第9–14章否定结论失效”传播，以及可恢复待答问题与遗忘不可复活。

use std::collections::BTreeSet;
use tempfile::TempDir;
use zembla_core::{
    harness::{
        capability::{CapabilityAction, CapabilitySet, CapabilitySpec, MaterialVisibility},
        compaction::ContextWindowSpec,
        context::{
            Evidence, IndexRecord, MemoryEntry, MemoryScopeKind, MemoryStatus, SkillBinding,
            SkillDefinition, SkillTriggerMode,
        },
        identity::{Assistant, EntityLifecycleStatus, RoleKind, ScopeRef, Studio},
        ids::{
            AssignmentId, AssistantId, CapabilityId, EvidenceId, IndexRecordId, MemoryEntryId,
            Revision, SkillBindingId, SkillId, StudioId, ToolGrantId, WorkId, WorkInstanceId,
            WorkRoleId, WorkflowRunId,
        },
        prompt_assembly::{
            AssignmentPromptInput, AssistantPromptInput, PromptAssemblyError,
            PromptAssemblyRequest, RolePromptInput, assemble_prompt,
        },
        runtime::{WorkflowBaseline, WorkflowRun, WorkflowRunStatus},
        skills_memory::{
            MemoryRecordInput, SkillCatalogEntry, StepExecutionScope, project_memories,
            resolve_step_skills,
        },
    },
    path::WorkPath,
};
use zembla_storage::{
    context_pool::{
        OpenQuestionRecord, answer_open_question, create_open_question, get_context_snapshot,
        invalidate_for_changed_path, is_evidence_stale, list_open_questions, list_work_memories,
        list_work_skill_bindings, query_scoped_index, read_verified_excerpt, save_context_snapshot,
        save_evidence, save_prompt_assembly, upsert_index_record, upsert_work_memory,
        upsert_work_skill_binding,
    },
    db::WorkDb,
    harness_store::create_workflow_run,
    index::scan_work,
    studio_db::StudioDb,
    work::{create_work, read_manifest},
    work_fs::WorkRoot,
};

struct BookFixture {
    _tmp: TempDir,
    work_id: WorkId,
    root: WorkRoot,
    db: WorkDb,
}

fn build_book(title: &str, files: &[(&str, &str)]) -> BookFixture {
    let tmp = tempfile::tempdir().unwrap();
    let dir = create_work(tmp.path(), title, vec![]).unwrap();
    let root = WorkRoot::new(&dir).unwrap();
    let manifest = read_manifest(&dir).unwrap();
    let work_id = WorkId::parse(&manifest.id).unwrap();
    for (rel, content) in files {
        let wp = WorkPath::new(*rel).unwrap();
        root.write(&wp, content.as_bytes()).unwrap();
    }
    let db = WorkDb::open(&dir.join(".zembla").join("project.db")).unwrap();
    scan_work(&root, &db, &manifest).unwrap();
    BookFixture {
        _tmp: tmp,
        work_id,
        root,
        db,
    }
}

fn default_window() -> ContextWindowSpec {
    ContextWindowSpec {
        window_tokens: 32_768,
        reserved_output_tokens: 4_096,
        safety_margin_tokens: 1_024,
        soft_threshold_percent: 82,
    }
}

#[test]
fn phase2_book_swap_assistant_swap_role_swap_and_forgetting() {
    let book_a = build_book(
        "夏日末班车",
        &[("正文/01-站台.md", "# 站台\n\n凛把信折好放进口袋。\n")],
    );
    let book_b = build_book(
        "冬夜渡轮",
        &[("正文/01-站台.md", "# 站台\n\n阿青盯着海面上的浮标。\n")],
    );

    let studio_db = StudioDb::open_in_memory().unwrap();
    let studio_id = StudioId::generate();
    studio_db
        .upsert_studio(&Studio {
            id: studio_id.clone(),
            name: "微火编辑室".into(),
            revision: Revision::INITIAL,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        })
        .unwrap();

    let qing = AssistantId::generate();
    let mio = AssistantId::generate();
    for (id, name, inst) in [
        (&qing, "晴", "批注先摘最小原句"),
        (&mio, "澪", "先列三个结构选项"),
    ] {
        studio_db
            .create_assistant(&Assistant {
                persona_doc_path: Assistant::default_persona_doc_path(id),
                id: id.clone(),
                studio_id: studio_id.clone(),
                display_name: name.into(),
                persona_revision: Revision::INITIAL,
                personal_instructions: inst.into(),
                default_model_ref: None,
                status: EntityLifecycleStatus::Active,
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            })
            .unwrap();
    }

    // 1. 编辑室保存晴的跨书通用对白习惯；若误把带 work_id 的作品记忆塞进 studio.db 必须被拒绝
    let qing_mem_id = MemoryEntryId::generate();
    let qing_mem = MemoryRecordInput {
        entry: MemoryEntry {
            id: qing_mem_id.clone(),
            scope_kind: MemoryScopeKind::Assistant,
            owner_id: qing.as_str().into(),
            topic: "dialogue.explanation".into(),
            statement: "写对白时少在后面解释人物感受".into(),
            source_kind: "author_explicit".into(),
            source_version: None,
            evidence_ids: vec![],
            status: MemoryStatus::Active,
            revision: Revision::INITIAL,
            superseded_by: None,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
        work_id: None,
        applicable_task_types: vec!["dialogue_draft".into()],
        condition_key: None,
        disclosure_chapter_order: None,
        spoiler_sensitive: false,
        excluded_in_current_scope: false,
    };
    studio_db
        .upsert_studio_memory(&studio_id, &qing_mem)
        .unwrap();

    // 2. 甲书保存“凛的信允许解释”作品约定与甲书专用技能
    let rin_mem = MemoryRecordInput {
        entry: MemoryEntry {
            id: MemoryEntryId::generate(),
            scope_kind: MemoryScopeKind::Work,
            owner_id: book_a.work_id.as_str().into(),
            topic: "dialogue.explanation".into(),
            statement: "凛的信允许解释内心".into(),
            source_kind: "author_explicit".into(),
            source_version: None,
            evidence_ids: vec![],
            status: MemoryStatus::Active,
            revision: Revision::INITIAL,
            superseded_by: None,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
        work_id: Some(book_a.work_id.clone()),
        applicable_task_types: vec!["dialogue_draft".into()],
        condition_key: Some("rin_letter".into()),
        disclosure_chapter_order: None,
        spoiler_sensitive: false,
        excluded_in_current_scope: false,
    };
    assert!(
        studio_db
            .upsert_studio_memory(&studio_id, &rin_mem)
            .is_err()
    );
    upsert_work_memory(&book_a.db, &book_a.work_id, &rin_mem).unwrap();

    let role_writer_a = WorkRoleId::generate();
    let role_arch_b = WorkRoleId::generate();
    let skill_a_only = SkillId::generate();
    studio_db
        .upsert_skill_definition(
            &studio_id,
            &SkillCatalogEntry {
                definition: SkillDefinition {
                    id: skill_a_only.clone(),
                    owner_scope: ScopeRef::work(&book_a.work_id),
                    source_kind: "work".into(),
                    name: "夏日末班车称谓表".into(),
                    description: "仅甲书有效".into(),
                    command_slug: None,
                    revision: Revision::INITIAL,
                    content_hash: "h-a".into(),
                },
                body: "凛只称呼站长为老陈".into(),
                applicable_task_types: vec!["dialogue_draft".into()],
                anti_examples: vec![],
                required_capabilities: vec![],
                source_enabled: true,
                disclosure_chapter_order: None,
                contains_spoiler_context: false,
            },
            "2026-12-29T00:00:00Z",
            "2026-12-29T00:00:00Z",
        )
        .unwrap();
    upsert_work_skill_binding(
        &book_a.db,
        &book_a.work_id,
        &SkillBinding {
            id: SkillBindingId::generate(),
            skill_id: skill_a_only,
            skill_revision: Revision::INITIAL,
            target_scope: ScopeRef::work_role(&role_writer_a),
            trigger_mode: SkillTriggerMode::Always,
            enabled: true,
            required: false,
            priority: 10,
            revision: Revision::INITIAL,
        },
        "2026-12-29T00:00:00Z",
        "2026-12-29T00:00:00Z",
    )
    .unwrap();

    let catalog = studio_db.list_skill_definitions(&studio_id).unwrap();
    let studio_mems = studio_db.list_studio_memories(&studio_id).unwrap();
    let work_a_mems = list_work_memories(&book_a.db, &book_a.work_id).unwrap();
    let work_b_mems = list_work_memories(&book_b.db, &book_b.work_id).unwrap();
    let bindings_a = list_work_skill_bindings(&book_a.db, &book_a.work_id).unwrap();
    let bindings_b = list_work_skill_bindings(&book_b.db, &book_b.work_id).unwrap();

    let mut all_mems_a = studio_mems.clone();
    all_mems_a.extend(work_a_mems);
    let mut all_mems_b = studio_mems;
    all_mems_b.extend(work_b_mems);

    let inst_a = WorkInstanceId::generate();
    let inst_b = WorkInstanceId::generate();
    let vis_a = MaterialVisibility {
        work_id: book_a.work_id.clone(),
        work_instance_id: inst_a,
        allowed_prefixes: vec!["正文".into()],
        cutoff_chapter: None,
        blind_read: false,
    };
    let vis_b = MaterialVisibility {
        work_id: book_b.work_id.clone(),
        work_instance_id: inst_b,
        allowed_prefixes: vec!["正文".into()],
        cutoff_chapter: None,
        blind_read: false,
    };

    let mat_a = read_verified_excerpt(
        &book_a.root,
        &vis_a,
        &book_a.work_id,
        "正文/01-站台.md",
        Some(1),
        None,
        true,
    )
    .unwrap();
    let mat_b = read_verified_excerpt(
        &book_b.root,
        &vis_b,
        &book_b.work_id,
        "正文/01-站台.md",
        Some(1),
        None,
        true,
    )
    .unwrap();

    // 场景 A：晴在甲书任主笔（写对白）
    let exec_qing_a = StepExecutionScope {
        studio_id: studio_id.clone(),
        work_id: Some(book_a.work_id.clone()),
        work_role_id: Some(role_writer_a.clone()),
        role_template_id: None,
        assistant_id: Some(qing.clone()),
        assignment_id: Some(AssignmentId::generate()),
        run_id: None,
        step_id: None,
        goal_id: None,
        thread_id: None,
        task_type: "dialogue_draft".into(),
        visibility: Some(vis_a.clone()),
        explicit_skill_refs: BTreeSet::new(),
        cutoff_chapter_order: None,
    };
    let skills_qing_a =
        resolve_step_skills(&exec_qing_a, &catalog, &bindings_a, &BTreeSet::new(), 5);
    let mems_qing_a = project_memories(
        &exec_qing_a,
        ScopeRef::work(&book_a.work_id),
        &all_mems_a,
        false,
        "2026-12-29T00:01:00Z",
    );
    let prompt_qing_a = assemble_prompt(&PromptAssemblyRequest {
        work_id: Some(book_a.work_id.clone()),
        work_revision: Revision::INITIAL,
        role: RolePromptInput {
            work_role_id: role_writer_a.clone(),
            kind: RoleKind::Standard,
            name: "主笔".into(),
            template_revision: Revision::INITIAL,
            professional_prompt: "执笔写出可直接阅读的正文".into(),
            custom_prompt: "每场从物件动作切入".into(),
            responsibilities: "正文创作".into(),
            deliverable_spec: "候选正文".into(),
            handoff_summary: "上一场在旧站台结束".into(),
            revision: Revision::INITIAL,
        },
        assistant: Some(AssistantPromptInput {
            assistant_id: qing.clone(),
            display_name: "晴".into(),
            persona_revision: Revision::INITIAL,
            persona_markdown: "晴习惯克制对白".into(),
            personal_instructions: "批注先摘最小原句".into(),
            blind_read_clean: true,
        }),
        assignment: Some(AssignmentPromptInput {
            assignment_id: AssignmentId::generate(),
            slot_key: "main".into(),
            custom_instructions: "先给两版衔接".into(),
            revision: Revision::INITIAL,
        }),
        goal_text: "续写站台对白".into(),
        goal_revision: Revision::INITIAL,
        immutable_author_constraints: vec!["保留站台原句".into()],
        visibility: Some(vis_a.clone()),
        cutoff_chapter_order: None,
        tool_grant_id: ToolGrantId::generate(),
        effective_capabilities: CapabilitySet::from_actions([
            CapabilityAction::Read,
            CapabilityAction::Propose,
        ]),
        registered_tools: vec![
            CapabilitySpec {
                id: CapabilityId::parse("cap_read").unwrap(),
                name: "read_excerpt".into(),
                revision: Revision::INITIAL,
                source: "host".into(),
                actions: BTreeSet::from([CapabilityAction::Read]),
                side_effecting: false,
                retryable: true,
            },
            CapabilitySpec {
                id: CapabilityId::parse("cap_propose").unwrap(),
                name: "propose_draft".into(),
                revision: Revision::INITIAL,
                source: "host".into(),
                actions: BTreeSet::from([CapabilityAction::Propose]),
                side_effecting: false,
                retryable: true,
            },
        ],
        skills: skills_qing_a.selected,
        memories: mems_qing_a.items,
        materials: vec![mat_a.clone()],
        handoff: None,
        window: default_window(),
        assembled_at: "2026-12-29T00:01:00Z".into(),
    })
    .unwrap();
    let txt_qing_a: String = prompt_qing_a
        .segments
        .iter()
        .map(|s| s.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(txt_qing_a.contains("晴习惯克制对白"));
    assert!(txt_qing_a.contains("写对白时少在后面解释人物感受"));
    assert!(txt_qing_a.contains("凛的信允许解释内心"));
    assert!(txt_qing_a.contains("夏日末班车称谓表"));
    assert!(txt_qing_a.contains("凛把信折好"));

    // 持久化 ContextSnapshot 与 PromptAssemblyManifest
    let snap = prompt_qing_a.context_snapshot.as_ref().unwrap();
    save_context_snapshot(&book_a.db, snap).unwrap();
    save_prompt_assembly(
        &book_a.db,
        &book_a.work_id,
        None,
        None,
        None,
        &prompt_qing_a.manifest,
        "2026-12-29T00:01:00Z",
    )
    .unwrap();
    assert!(
        get_context_snapshot(&book_a.db, &book_a.work_id, &snap.id)
            .unwrap()
            .is_some()
    );

    // 场景 B：换助手（同书同岗，晴换澪）：岗位专用技能、岗位交接与凛的信保留，晴的人格与晴的对白习惯消失
    let exec_mio_a = StepExecutionScope {
        assistant_id: Some(mio.clone()),
        ..exec_qing_a.clone()
    };
    let skills_mio_a = resolve_step_skills(&exec_mio_a, &catalog, &bindings_a, &BTreeSet::new(), 5);
    let mems_mio_a = project_memories(
        &exec_mio_a,
        ScopeRef::work(&book_a.work_id),
        &all_mems_a,
        false,
        "2026-12-29T00:02:00Z",
    );
    assert_eq!(skills_mio_a.selected.len(), 1); // 岗位专用技能换人保留
    assert_eq!(mems_mio_a.items.len(), 1); // 只剩甲书“凛的信”，晴的助手经验彻底消失
    assert_eq!(mems_mio_a.items[0].statement, "凛的信允许解释内心");

    // 场景 C：换书 + 换岗位（晴在乙书任架构师）：只保留晴的人格，绝不带走甲书的“凛”、甲书技能或主笔工具
    let exec_qing_b = StepExecutionScope {
        studio_id: studio_id.clone(),
        work_id: Some(book_b.work_id.clone()),
        work_role_id: Some(role_arch_b.clone()),
        role_template_id: None,
        assistant_id: Some(qing.clone()),
        assignment_id: None,
        run_id: None,
        step_id: None,
        goal_id: None,
        thread_id: None,
        task_type: "architecture_review".into(),
        visibility: Some(vis_b.clone()),
        explicit_skill_refs: BTreeSet::new(),
        cutoff_chapter_order: None,
    };
    let skills_qing_b =
        resolve_step_skills(&exec_qing_b, &catalog, &bindings_b, &BTreeSet::new(), 5);
    let mems_qing_b = project_memories(
        &exec_qing_b,
        ScopeRef::work(&book_b.work_id),
        &all_mems_b,
        false,
        "2026-12-29T00:03:00Z",
    );
    assert!(skills_qing_b.selected.is_empty());
    assert!(mems_qing_b.items.is_empty()); // 架构审查不装对白习惯，也不带甲书约定

    // 跨书材料注入拦截：把甲书材料 mat_a 塞进乙书请求必须被装配器拒绝
    let cross_book_err = assemble_prompt(&PromptAssemblyRequest {
        work_id: Some(book_b.work_id.clone()),
        work_revision: Revision::INITIAL,
        role: RolePromptInput {
            work_role_id: role_arch_b,
            kind: RoleKind::Standard,
            name: "架构师".into(),
            template_revision: Revision::INITIAL,
            professional_prompt: "检查因果与结构".into(),
            custom_prompt: String::new(),
            responsibilities: "结构审校".into(),
            deliverable_spec: "架构报告".into(),
            handoff_summary: String::new(),
            revision: Revision::INITIAL,
        },
        assistant: None,
        assignment: None,
        goal_text: "审查冬夜渡轮因果".into(),
        goal_revision: Revision::INITIAL,
        immutable_author_constraints: vec![],
        visibility: Some(vis_b),
        cutoff_chapter_order: None,
        tool_grant_id: ToolGrantId::generate(),
        effective_capabilities: CapabilitySet::from_actions([CapabilityAction::Read]),
        registered_tools: vec![],
        skills: vec![],
        memories: vec![],
        materials: vec![mat_a, mat_b],
        handoff: None,
        window: default_window(),
        assembled_at: "2026-12-29T00:03:00Z".into(),
    });
    assert!(matches!(
        cross_book_err,
        Err(PromptAssemblyError::CrossWorkMaterialRejected { .. })
    ));

    // 遗忘后永不复活
    studio_db
        .forget_studio_memory(&studio_id, &qing_mem_id, "2026-12-29T00:04:00Z")
        .unwrap();
    let after_forget = studio_db.list_studio_memories(&studio_id).unwrap();
    let proj_after = project_memories(
        &exec_qing_a,
        ScopeRef::work(&book_a.work_id),
        &after_forget,
        false,
        "2026-12-29T00:04:00Z",
    );
    assert!(proj_after.items.is_empty());
}

#[test]
fn phase2_blind_read_index_invalidation_and_recoverable_open_questions() {
    let book = build_book(
        "旧书店借书卡",
        &[
            ("正文/09-抽屉.md", "# 抽屉\n\n掌柜把借书卡锁进抽屉。\n"),
            ("正文/12-补写.md", "# 补写\n\n掌柜把借书卡夹回书里。\n"),
            ("正文/14-还书.md", "# 还书\n\n林晚从书里抽出借书卡。\n"),
            (
                "正文/18-真相.md",
                "# 真相\n\n第18章揭示神秘寄信人是周伯。\n",
            ),
        ],
    );
    let inst = WorkInstanceId::generate();

    // 写入索引：第 9 章抽屉、第 14 章借书卡、第 18 章寄信人真相
    for (name, aliases, path, ch) in [
        ("借书卡-锁抽屉", vec!["借书卡", "卡"], "正文/09-抽屉.md", 9),
        ("借书卡-抽出", vec!["借书卡"], "正文/14-还书.md", 14),
        (
            "寄信人真相-借书卡",
            vec!["借书卡", "周伯"],
            "正文/18-真相.md",
            18,
        ),
    ] {
        upsert_index_record(
            &book.db,
            &book.work_id,
            &IndexRecord {
                id: IndexRecordId::generate(),
                work_id: book.work_id.clone(),
                record_kind: "clue".into(),
                canonical_name: name.into(),
                aliases: aliases.into_iter().map(ToOwned::to_owned).collect(),
                source_version: Revision::INITIAL,
                stale: false,
                updated_at: "2026-12-29T00:00:00Z".into(),
            },
            path,
            Some(ch),
        )
        .unwrap();
    }

    // 1. 盲读截止第 14 章查询“借书卡”：绝不能命中第 18 章索引，也不能核读第 18 章原文
    let blind_vis = MaterialVisibility {
        work_id: book.work_id.clone(),
        work_instance_id: inst.clone(),
        allowed_prefixes: vec!["正文".into()],
        cutoff_chapter: Some("第14章".into()),
        blind_read: true,
    };
    let blind_hits = query_scoped_index(&book.db, &blind_vis, Some(14), "借书卡").unwrap();
    assert_eq!(blind_hits.len(), 2);
    assert!(
        blind_hits
            .iter()
            .all(|h| h.source_path != "正文/18-真相.md")
    );
    assert!(
        read_verified_excerpt(
            &book.root,
            &blind_vis,
            &book.work_id,
            "正文/18-真相.md",
            Some(18),
            Some(14),
            true,
        )
        .is_err()
    );

    // 2. 第 9–14 章否定结论证据（未命中第12章，但 search_scope_paths 覆盖第12章）：
    //    当第 12 章保存修改后，该否定结论立即标为 stale！
    let neg_ev_id = EvidenceId::generate();
    save_evidence(
        &book.db,
        &book.work_id,
        &Evidence {
            id: neg_ev_id.clone(),
            work_id: book.work_id.clone(),
            source_path: Some("正文/09-抽屉.md".into()),
            source_version: "v1".into(),
            excerpt_hash: "h9".into(),
            byte_range: None,
            recorded_at: "2026-12-29T00:00:00Z".into(),
        },
        Some(14),
        false,
        &[
            "正文/09-抽屉.md".into(),
            "正文/12-补写.md".into(),
            "正文/14-还书.md".into(),
        ],
    )
    .unwrap();
    assert_eq!(
        is_evidence_stale(&book.db, &book.work_id, &neg_ev_id).unwrap(),
        Some(false)
    );
    let (_idx_stale, ev_stale) = invalidate_for_changed_path(
        &book.db,
        &book.work_id,
        "正文/12-补写.md",
        "第12章正文已更新",
        "2026-12-29T00:10:00Z",
    )
    .unwrap();
    assert_eq!(ev_stale, 1);
    assert_eq!(
        is_evidence_stale(&book.db, &book.work_id, &neg_ev_id).unwrap(),
        Some(true)
    );

    // 3. 可恢复的待答问题：按 (run_id, goal_revision, topic_key) 幂等去重，空回答被拒绝，单次作答持久化
    let run_id = WorkflowRunId::generate();
    create_workflow_run(
        &book.db,
        &book.work_id,
        &WorkflowRun {
            id: run_id.clone(),
            work_id: book.work_id.clone(),
            work_instance_id: inst,
            work_instance_generation: zembla_core::harness::ids::InstanceGeneration::INITIAL,
            workflow_definition_id: None,
            definition_revision: None,
            thread_id: None,
            goal_id: None,
            goal_revision: Revision::INITIAL,
            goal_text: "理清借书卡交接".into(),
            baseline: WorkflowBaseline {
                work_id: book.work_id.clone(),
                work_revision: Revision::INITIAL,
                branch: "main".into(),
                cutoff_chapter: None,
                captured_at: "2026-12-29T00:00:00Z".into(),
            },
            status: WorkflowRunStatus::Running,
            checkpoint_seq: 1,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
    )
    .unwrap();

    let q1 = OpenQuestionRecord {
        id: "q-card-1".into(),
        work_id: book.work_id.clone(),
        run_id: run_id.clone(),
        step_id: None,
        goal_revision: Revision::INITIAL,
        topic_key: "card_handoff_choice".into(),
        prompt: "是否保留第12章夹回借书卡的设定？".into(),
        options: vec!["保留".into(), "改为插叙".into()],
        recommended_option: Some("保留".into()),
        blocking: true,
        status: "open".into(),
        answer_text: None,
        answered_at: None,
        created_at: "2026-12-29T00:11:00Z".into(),
    };
    assert!(create_open_question(&book.db, &q1).unwrap());
    // 重复提问同主题同目标版本自动去重
    assert!(
        !create_open_question(
            &book.db,
            &OpenQuestionRecord {
                id: "q-card-dup".into(),
                ..q1
            }
        )
        .unwrap()
    );
    // 空回答不能当作同意
    assert!(
        answer_open_question(
            &book.db,
            &book.work_id,
            "q-card-1",
            "   ",
            "2026-12-29T00:12:00Z"
        )
        .is_err()
    );
    answer_open_question(
        &book.db,
        &book.work_id,
        "q-card-1",
        "保留第12章夹回动作",
        "2026-12-29T00:12:00Z",
    )
    .unwrap();
    // 同一待答问题禁止二次覆盖作答
    assert!(
        answer_open_question(
            &book.db,
            &book.work_id,
            "q-card-1",
            "反悔改插叙",
            "2026-12-29T00:13:00Z"
        )
        .is_err()
    );
    let questions = list_open_questions(&book.db, &book.work_id, &run_id).unwrap();
    assert_eq!(questions.len(), 1);
    assert_eq!(questions[0].status, "answered");
    assert_eq!(
        questions[0].answer_text.as_deref(),
        Some("保留第12章夹回动作")
    );
}

#[test]
fn r0_goal_thread_isolation_forgotten_no_resurrect_and_cutoff_without_blind_read() {
    use zembla_core::harness::ids::{GoalId, ThreadId};
    use zembla_storage::context_pool::forget_work_memory;

    let book = build_book(
        "互斥分支测试",
        &[
            ("正文/14-交接.md", "# 十四章\n\n停在码头。\n"),
            ("正文/18-结局.md", "# 十八章\n\n灯塔熄灭，真相揭晓。\n"),
        ],
    );
    let studio_db = StudioDb::open_in_memory().unwrap();
    let studio_id = StudioId::generate();
    studio_db
        .upsert_studio(&Studio {
            id: studio_id.clone(),
            name: "测试编辑室".into(),
            revision: Revision::INITIAL,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        })
        .unwrap();

    let goal_a = GoalId::generate();
    let goal_b = GoalId::generate();
    let thread_a = ThreadId::generate();
    let thread_b = ThreadId::generate();

    let mem_goal_a = MemoryRecordInput {
        entry: MemoryEntry {
            id: MemoryEntryId::generate(),
            scope_kind: MemoryScopeKind::Goal,
            owner_id: goal_a.as_str().into(),
            topic: "ending".into(),
            statement: "分支A结局：主角留在岛上".into(),
            source_kind: "author_explicit".into(),
            source_version: None,
            evidence_ids: vec![],
            status: MemoryStatus::Active,
            revision: Revision::INITIAL,
            superseded_by: None,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
        work_id: Some(book.work_id.clone()),
        applicable_task_types: vec![],
        condition_key: None,
        disclosure_chapter_order: None,
        spoiler_sensitive: false,
        excluded_in_current_scope: false,
    };
    let mem_goal_b = MemoryRecordInput {
        entry: MemoryEntry {
            id: MemoryEntryId::generate(),
            owner_id: goal_b.as_str().into(),
            statement: "分支B结局：主角登船离开".into(),
            ..mem_goal_a.entry.clone()
        },
        ..mem_goal_a.clone()
    };
    let mem_thread_a = MemoryRecordInput {
        entry: MemoryEntry {
            id: MemoryEntryId::generate(),
            scope_kind: MemoryScopeKind::Thread,
            owner_id: thread_a.as_str().into(),
            topic: "draft.note".into(),
            statement: "话题A草稿：保留雨声".into(),
            ..mem_goal_a.entry.clone()
        },
        ..mem_goal_a.clone()
    };
    let mem_thread_b = MemoryRecordInput {
        entry: MemoryEntry {
            id: MemoryEntryId::generate(),
            scope_kind: MemoryScopeKind::Thread,
            owner_id: thread_b.as_str().into(),
            topic: "draft.note".into(),
            statement: "话题B草稿：改用大雾".into(),
            ..mem_goal_a.entry.clone()
        },
        ..mem_goal_a.clone()
    };
    upsert_work_memory(&book.db, &book.work_id, &mem_goal_a).unwrap();
    upsert_work_memory(&book.db, &book.work_id, &mem_goal_b).unwrap();
    upsert_work_memory(&book.db, &book.work_id, &mem_thread_a).unwrap();
    upsert_work_memory(&book.db, &book.work_id, &mem_thread_b).unwrap();

    let records = list_work_memories(&book.db, &book.work_id).unwrap();
    let exec_a = StepExecutionScope {
        studio_id: studio_id.clone(),
        work_id: Some(book.work_id.clone()),
        work_role_id: None,
        role_template_id: None,
        assistant_id: None,
        assignment_id: None,
        run_id: None,
        step_id: None,
        goal_id: Some(goal_a),
        thread_id: Some(thread_a),
        task_type: "draft".into(),
        visibility: None,
        explicit_skill_refs: BTreeSet::new(),
        cutoff_chapter_order: None,
    };
    let out_a = project_memories(
        &exec_a,
        ScopeRef::work(&book.work_id),
        &records,
        false,
        "2026-12-29T00:01:00Z",
    );
    let texts_a: Vec<&str> = out_a.items.iter().map(|i| i.statement.as_str()).collect();
    assert!(texts_a.contains(&"分支A结局：主角留在岛上"));
    assert!(texts_a.contains(&"话题A草稿：保留雨声"));
    assert!(!texts_a.contains(&"分支B结局：主角登船离开"));
    assert!(!texts_a.contains(&"话题B草稿：改用大雾"));

    // 遗忘后禁止通过 upsert 复活
    forget_work_memory(
        &book.db,
        &book.work_id,
        &mem_goal_a.entry.id,
        "2026-12-29T00:02:00Z",
    )
    .unwrap();
    assert!(upsert_work_memory(&book.db, &book.work_id, &mem_goal_a).is_err());

    let studio_mem = MemoryRecordInput {
        entry: MemoryEntry {
            id: MemoryEntryId::generate(),
            scope_kind: MemoryScopeKind::Author,
            owner_id: studio_id.as_str().into(),
            topic: "pref".into(),
            statement: "旧偏好".into(),
            source_kind: "author_explicit".into(),
            source_version: None,
            evidence_ids: vec![],
            status: MemoryStatus::Active,
            revision: Revision::INITIAL,
            superseded_by: None,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
        work_id: None,
        applicable_task_types: vec![],
        condition_key: None,
        disclosure_chapter_order: None,
        spoiler_sensitive: false,
        excluded_in_current_scope: false,
    };
    studio_db
        .upsert_studio_memory(&studio_id, &studio_mem)
        .unwrap();
    studio_db
        .forget_studio_memory(&studio_id, &studio_mem.entry.id, "2026-12-29T00:02:00Z")
        .unwrap();
    assert!(
        studio_db
            .upsert_studio_memory(&studio_id, &studio_mem)
            .is_err()
    );

    // storyCutoff 独立于 blind_read：即便 blind_read = false，截止第 14 章仍拦截第 18 章索引与原文核读
    upsert_index_record(
        &book.db,
        &book.work_id,
        &IndexRecord {
            id: IndexRecordId::generate(),
            work_id: book.work_id.clone(),
            record_kind: "event".into(),
            canonical_name: "灯塔熄灭".into(),
            aliases: vec![],
            source_version: Revision::INITIAL,
            stale: false,
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
        "正文/18-结局.md",
        Some(18),
    )
    .unwrap();
    let vis_non_blind = MaterialVisibility {
        work_id: book.work_id.clone(),
        work_instance_id: WorkInstanceId::generate(),
        allowed_prefixes: vec!["正文".into()],
        cutoff_chapter: Some("第 14 章".into()),
        blind_read: false,
    };
    let hits = query_scoped_index(&book.db, &vis_non_blind, Some(14), "灯塔").unwrap();
    assert!(hits.is_empty());
    assert!(
        read_verified_excerpt(
            &book.root,
            &vis_non_blind,
            &book.work_id,
            "正文/18-结局.md",
            Some(18),
            Some(14),
            false,
        )
        .is_err()
    );
    assert!(
        read_verified_excerpt(
            &book.root,
            &vis_non_blind,
            &book.work_id,
            "正文/14-交接.md",
            Some(14),
            Some(14),
            false,
        )
        .is_ok()
    );
}
