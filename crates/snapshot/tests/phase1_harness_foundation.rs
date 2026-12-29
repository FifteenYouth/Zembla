//! 阶段 1（Harness 基底）离线端到端验收测试。
//!
//! 严格对应 `docs/redesign/development-plan.md` 阶段 1 五项验收门槛：
//! 1. 关闭窗口后可以恢复任务；
//! 2. 重试不会重复创建、审批或写入；
//! 3. 跨作品操作会被拒绝；
//! 4. 结果未知时进入核对状态，不自动重放；
//! 5. 旧区域不能作为新身份模型（同岗两位同名主笔独立任职，改派、取消传播与并发槽释放）。

use serde_json::json;
use tempfile::TempDir;
use zembla_core::{
    harness::{
        capability::{
            ApprovalMode, CapabilityAction, CapabilityResolutionInput, CapabilitySet,
            MaterialVisibility,
        },
        identity::{Assignment, Assistant, EntityLifecycleStatus, RoleKind, Studio, WorkRole},
        ids::{
            ApprovalDecisionId, AssignmentId, AssistantId, AttemptId, CapabilityId, ChangeSetId,
            IdempotencyKey, InstanceGeneration, OperationId, Revision, StepId, StudioId, WorkId,
            WorkInstanceId, WorkRoleId, WorkflowRunId,
        },
        runtime::{
            ApprovalDecision, ApprovalOutcome, AttemptStatus, ChangeSet, ChangeSetStatus,
            StepStatus, WaitReason, WorkflowAttempt, WorkflowBaseline, WorkflowRun,
            WorkflowRunStatus, WorkflowStep,
        },
        scheduler::{
            AutoReviewVerdict, ChangeSetReconcileVerdict, select_dispatchable_steps,
            validate_step_dependencies,
        },
    },
    path::WorkPath,
    work::Manifest,
};
use zembla_snapshot::{
    HarnessCommitContext, HarnessCommitOutcome, commit_change_set, list_snapshots,
    reconcile_change_set,
};
use zembla_storage::{
    agent,
    db::WorkDb,
    file_io::save_file,
    harness_store::{
        IdempotentCreate, StepTransition, cancel_workflow_run, create_approval_request,
        create_assignment, create_change_set, create_work_role, create_workflow_attempt,
        create_workflow_run, create_workflow_step, decide_approval, get_attempt,
        get_change_set_with_payload, get_workflow_run, list_workflow_steps, pause_workflow_run,
        reassign_step, reconcile_interrupted_runs, resume_workflow_run, transition_attempt_status,
        transition_step_status, update_change_set_status,
    },
    index::scan_work,
    studio_db::StudioDb,
    work::{create_work, read_manifest},
    work_fs::WorkRoot,
};

struct TestWork {
    _tmp: TempDir,
    work_id: WorkId,
    root: WorkRoot,
    db_path: std::path::PathBuf,
    manifest: Manifest,
}

fn setup_work(title: &str, chapter_path: &str, chapter_body: &str) -> TestWork {
    let tmp = tempfile::tempdir().unwrap();
    let dir = create_work(tmp.path(), title, vec![]).unwrap();
    let root = WorkRoot::new(&dir).unwrap();
    let manifest = read_manifest(&dir).unwrap();
    let work_id = WorkId::parse(&manifest.id).unwrap();
    let wp = WorkPath::new(chapter_path).unwrap();
    root.write(&wp, chapter_body.as_bytes()).unwrap();
    let db_path = dir.join(".zembla").join("project.db");
    let db = WorkDb::open(&db_path).unwrap();
    scan_work(&root, &db, &manifest).unwrap();
    TestWork {
        _tmp: tmp,
        work_id,
        root,
        db_path,
        manifest,
    }
}

fn full_write_cap_input(
    work_id: &WorkId,
    inst_id: &WorkInstanceId,
    gen_no: InstanceGeneration,
) -> CapabilityResolutionInput {
    CapabilityResolutionInput {
        expected_work_id: work_id.clone(),
        actual_work_id: work_id.clone(),
        expected_instance_id: inst_id.clone(),
        actual_instance_id: inst_id.clone(),
        expected_generation: gen_no,
        actual_generation: gen_no,
        expected_revision: Revision::INITIAL,
        actual_revision: Revision::INITIAL,
        host: CapabilitySet::all(),
        studio_enabled: CapabilitySet::all(),
        work_boundary: CapabilitySet::from_actions([
            CapabilityAction::Read,
            CapabilityAction::Propose,
            CapabilityAction::Write,
        ]),
        work_role_limit: CapabilitySet::all(),
        assignment_limit: CapabilitySet::all(),
        step_scope: CapabilitySet::from_actions([CapabilityAction::Read, CapabilityAction::Write]),
        material_visibility: CapabilitySet::all(),
        current_approval: CapabilitySet::all(),
        current_revision: CapabilitySet::all(),
    }
}

#[test]
fn phase1_idempotent_approval_commit_with_snapshot_and_cross_work_denial() {
    let book_a = setup_work("灰塔钟声", "正文/01-开篇.md", "# 开篇\n\n原句。\n");
    let book_b = setup_work("雨停之前", "正文/01-开篇.md", "# 开篇\n\n乙书原句。\n");

    let db_a = WorkDb::open(&book_a.db_path).unwrap();
    let db_b = WorkDb::open(&book_b.db_path).unwrap();
    let inst_a = WorkInstanceId::generate();
    let inst_b = WorkInstanceId::generate();

    let run_id = WorkflowRunId::generate();
    let step_id = StepId::generate();
    let attempt_id = AttemptId::generate();

    let run = WorkflowRun {
        id: run_id.clone(),
        work_id: book_a.work_id.clone(),
        work_instance_id: inst_a.clone(),
        work_instance_generation: InstanceGeneration::INITIAL,
        workflow_definition_id: None,
        definition_revision: None,
        thread_id: None,
        goal_id: None,
        goal_revision: Revision::INITIAL,
        goal_text: "精修第一章开篇".into(),
        baseline: WorkflowBaseline {
            work_id: book_a.work_id.clone(),
            work_revision: Revision::INITIAL,
            branch: "main".into(),
            cutoff_chapter: None,
            captured_at: "2026-12-29T00:00:00Z".into(),
        },
        status: WorkflowRunStatus::Running,
        checkpoint_seq: 1,
        created_at: "2026-12-29T00:00:00Z".into(),
        updated_at: "2026-12-29T00:00:00Z".into(),
    };
    create_workflow_run(&db_a, &book_a.work_id, &run).unwrap();
    create_workflow_step(
        &db_a,
        &WorkflowStep {
            id: step_id.clone(),
            run_id: run_id.clone(),
            step_key: "polish-ch1".into(),
            title: "润色开篇".into(),
            work_role_id: None,
            assignment_id: None,
            depends_on: vec![],
            status: StepStatus::Running,
            wait_reason: None,
            active_attempt_id: Some(attempt_id.clone()),
            accepted_artifact_id: None,
            revision: Revision::INITIAL,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
    )
    .unwrap();
    create_workflow_attempt(
        &db_a,
        &WorkflowAttempt {
            id: attempt_id.clone(),
            run_id: run_id.clone(),
            step_id: step_id.clone(),
            work_instance_generation: InstanceGeneration::INITIAL,
            attempt_number: 1,
            assistant_id: None,
            assignment_id: None,
            context_snapshot_id: None,
            prompt_assembly_id: None,
            tool_grant_id: None,
            status: AttemptStatus::Delivering,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
    )
    .unwrap();

    let target_wp = WorkPath::new("正文/01-开篇.md").unwrap();
    let base_bytes = book_a.root.read(&target_wp).unwrap();
    let base_hash = blake3::hash(&base_bytes).to_hex().to_string();

    let cs_id = ChangeSetId::generate();
    let cs_key = IdempotencyKey::parse("cs:book_a:ch1:edit1").unwrap();
    let cs = ChangeSet {
        id: cs_id.clone(),
        work_id: book_a.work_id.clone(),
        work_instance_id: inst_a.clone(),
        work_instance_generation: InstanceGeneration::INITIAL,
        run_id: run_id.clone(),
        step_id: step_id.clone(),
        attempt_id: attempt_id.clone(),
        target_path: "正文/01-开篇.md".into(),
        operation_kind: "edit".into(),
        base_hash: base_hash.clone(),
        snapshot_id: None,
        idempotency_key: cs_key,
        status: ChangeSetStatus::Proposed,
        created_at: "2026-12-29T00:00:01Z".into(),
        updated_at: "2026-12-29T00:00:01Z".into(),
    };
    let payload = json!({ "next_content": "# 开篇\n\n改后新句。\n" });

    // 幂等创建 ChangeSet：重试不会生成第二条
    assert_eq!(
        create_change_set(&db_a, &book_a.work_id, &cs, &payload).unwrap(),
        IdempotentCreate::Inserted(cs_id.clone())
    );
    let duplicate_cs = ChangeSet {
        id: ChangeSetId::generate(),
        ..cs.clone()
    };
    assert_eq!(
        create_change_set(&db_a, &book_a.work_id, &duplicate_cs, &payload).unwrap(),
        IdempotentCreate::Duplicate(cs_id.clone())
    );

    // 幂等创建审批：重试不重复创建，重复裁决被拒绝
    let approval_id = ApprovalDecisionId::generate();
    let approval = ApprovalDecision {
        id: approval_id.clone(),
        work_id: book_a.work_id.clone(),
        work_instance_id: inst_a.clone(),
        work_instance_generation: InstanceGeneration::INITIAL,
        run_id: run_id.clone(),
        step_id: step_id.clone(),
        attempt_id: attempt_id.clone(),
        operation_id: OperationId::generate(),
        capability_id: CapabilityId::parse("cap_write_doc").unwrap(),
        target_summary: "修改 正文/01-开篇.md".into(),
        target_revision: base_hash.clone(),
        mode: ApprovalMode::Strict,
        outcome: ApprovalOutcome::Pending,
        decided_by: None,
        reason: None,
        idempotency_key: IdempotencyKey::parse("apr:book_a:ch1:edit1").unwrap(),
        created_at: "2026-12-29T00:00:01Z".into(),
        decided_at: None,
    };
    assert_eq!(
        create_approval_request(&db_a, &book_a.work_id, &approval).unwrap(),
        IdempotentCreate::Inserted(approval_id.clone())
    );
    assert_eq!(
        create_approval_request(
            &db_a,
            &book_a.work_id,
            &ApprovalDecision {
                id: ApprovalDecisionId::generate(),
                ..approval.clone()
            }
        )
        .unwrap(),
        IdempotentCreate::Duplicate(approval_id.clone())
    );

    let cap_input = full_write_cap_input(&book_a.work_id, &inst_a, InstanceGeneration::INITIAL);
    let vis_a = MaterialVisibility {
        work_id: book_a.work_id.clone(),
        work_instance_id: inst_a.clone(),
        allowed_prefixes: vec!["正文".into()],
        cutoff_chapter: None,
        blind_read: false,
    };

    // 严格模式未批准前必须拒绝写盘
    assert!(
        commit_change_set(HarnessCommitContext {
            root: &book_a.root,
            db: &db_a,
            manifest: &book_a.manifest,
            expected_work_id: &book_a.work_id,
            expected_instance_id: &inst_a,
            expected_generation: InstanceGeneration::INITIAL,
            change_set_id: &cs_id,
            capability_input: &cap_input,
            visibility: &vis_a,
            approval_mode: ApprovalMode::Strict,
            approval_decision_id: Some(&approval_id),
            auto_verdict: Some(AutoReviewVerdict::Approved),
            committed_at: "2026-12-29T00:00:02Z",
        })
        .is_err()
    );

    // 作者单次批准；第二次试图覆盖裁决为 Denied 必须被拒绝
    decide_approval(
        &db_a,
        &book_a.work_id,
        &approval_id,
        ApprovalOutcome::Approved,
        "author",
        None,
        "2026-12-29T00:00:03Z",
    )
    .unwrap();
    assert!(
        decide_approval(
            &db_a,
            &book_a.work_id,
            &approval_id,
            ApprovalOutcome::Denied,
            "author",
            None,
            "2026-12-29T00:00:04Z",
        )
        .is_err()
    );

    // 跨作品拒绝：把甲书变更集拿到乙书提交必须失败，且乙书原稿字节不变
    let cross_cap = CapabilityResolutionInput {
        actual_work_id: book_b.work_id.clone(),
        ..cap_input.clone()
    };
    assert!(
        commit_change_set(HarnessCommitContext {
            root: &book_b.root,
            db: &db_b,
            manifest: &book_b.manifest,
            expected_work_id: &book_b.work_id,
            expected_instance_id: &inst_b,
            expected_generation: InstanceGeneration::INITIAL,
            change_set_id: &cs_id,
            capability_input: &cross_cap,
            visibility: &vis_a,
            approval_mode: ApprovalMode::Full,
            approval_decision_id: None,
            auto_verdict: None,
            committed_at: "2026-12-29T00:00:05Z",
        })
        .is_err()
    );
    assert_eq!(
        book_b.root.read(&target_wp).unwrap(),
        "# 开篇\n\n乙书原句。\n".as_bytes()
    );

    // 正常提交：创建写前快照并经 atomic_write 写盘
    let committed = commit_change_set(HarnessCommitContext {
        root: &book_a.root,
        db: &db_a,
        manifest: &book_a.manifest,
        expected_work_id: &book_a.work_id,
        expected_instance_id: &inst_a,
        expected_generation: InstanceGeneration::INITIAL,
        change_set_id: &cs_id,
        capability_input: &cap_input,
        visibility: &vis_a,
        approval_mode: ApprovalMode::Strict,
        approval_decision_id: Some(&approval_id),
        auto_verdict: None,
        committed_at: "2026-12-29T00:00:05Z",
    })
    .unwrap();
    let snap_id = match committed {
        HarnessCommitOutcome::Applied {
            snapshot_id,
            ref path,
            ..
        } => {
            assert_eq!(path, "正文/01-开篇.md");
            assert!(snapshot_id.is_some());
            snapshot_id
        }
        other => panic!("expected Applied, got {other:?}"),
    };
    assert_eq!(
        book_a.root.read(&target_wp).unwrap(),
        "# 开篇\n\n改后新句。\n".as_bytes()
    );
    let file_id = agent::document_id(&book_a.root, &db_a, &book_a.manifest, &target_wp).unwrap();
    assert_eq!(list_snapshots(&db_a, &file_id).unwrap().len(), 1);

    // 重试提交同一个 ChangeSet：幂等返回 AlreadyApplied，不重复建快照也不二次写盘
    let retried = commit_change_set(HarnessCommitContext {
        root: &book_a.root,
        db: &db_a,
        manifest: &book_a.manifest,
        expected_work_id: &book_a.work_id,
        expected_instance_id: &inst_a,
        expected_generation: InstanceGeneration::INITIAL,
        change_set_id: &cs_id,
        capability_input: &cap_input,
        visibility: &vis_a,
        approval_mode: ApprovalMode::Strict,
        approval_decision_id: Some(&approval_id),
        auto_verdict: None,
        committed_at: "2026-12-29T00:00:06Z",
    })
    .unwrap();
    assert_eq!(
        retried,
        HarnessCommitOutcome::AlreadyApplied {
            path: "正文/01-开篇.md".into(),
            snapshot_id: snap_id,
        }
    );
    assert_eq!(list_snapshots(&db_a, &file_id).unwrap().len(), 1);
}

#[test]
fn phase1_crash_reconcile_stale_guard_reassign_and_cancel_propagation() {
    let book = setup_work("雨城余烬", "正文/14-还书.md", "# 还书\n\n林晚抽出卡。\n");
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

    // 同岗两位同名独立主笔（不依赖旧区域作为身份）
    let writer_1 = AssistantId::generate();
    let writer_2 = AssistantId::generate();
    for id in [&writer_1, &writer_2] {
        studio_db
            .create_assistant(&Assistant {
                persona_doc_path: Assistant::default_persona_doc_path(id),
                id: id.clone(),
                studio_id: studio_id.clone(),
                display_name: "主笔晴".into(),
                persona_revision: Revision::INITIAL,
                personal_instructions: String::new(),
                default_model_ref: None,
                status: EntityLifecycleStatus::Active,
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            })
            .unwrap();
    }

    let inst_1 = WorkInstanceId::generate();
    let inst_2 = WorkInstanceId::generate();
    let run_id = WorkflowRunId::generate();
    let step_edit_id = StepId::generate();
    let step_child_id = StepId::generate();
    let attempt_1_id = AttemptId::generate();
    let cs_crash_id = ChangeSetId::generate();
    let cs_stale_id = ChangeSetId::generate();

    let target_wp = WorkPath::new("正文/14-还书.md").unwrap();
    let base_hash = blake3::hash(&book.root.read(&target_wp).unwrap())
        .to_hex()
        .to_string();

    {
        let db = WorkDb::open(&book.db_path).unwrap();
        let role_id = WorkRoleId::generate();
        create_work_role(
            &db,
            &book.work_id,
            &WorkRole {
                id: role_id.clone(),
                work_id: book.work_id.clone(),
                role_template_id: None,
                template_revision: None,
                parent_work_role_id: None,
                name: "主笔".into(),
                kind: RoleKind::Standard,
                responsibilities: "执笔".into(),
                custom_prompt: String::new(),
                deliverable_spec: "正文".into(),
                handoff_summary: String::new(),
                status: EntityLifecycleStatus::Active,
                revision: Revision::INITIAL,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            },
        )
        .unwrap();

        let asg_1 = AssignmentId::generate();
        let asg_2 = AssignmentId::generate();
        create_assignment(
            &db,
            &book.work_id,
            &Assignment {
                id: asg_1.clone(),
                work_id: book.work_id.clone(),
                work_role_id: role_id.clone(),
                assistant_id: writer_1.clone(),
                slot_key: "main-arc".into(),
                display_alias: Some("正篇主笔".into()),
                custom_instructions: String::new(),
                status: EntityLifecycleStatus::Active,
                revision: Revision::INITIAL,
                started_at: "2026-12-29T00:00:00Z".into(),
                ended_at: None,
                updated_at: "2026-12-29T00:00:00Z".into(),
            },
        )
        .unwrap();
        create_assignment(
            &db,
            &book.work_id,
            &Assignment {
                id: asg_2.clone(),
                work_id: book.work_id.clone(),
                work_role_id: role_id.clone(),
                assistant_id: writer_2.clone(),
                slot_key: "backup-arc".into(),
                display_alias: Some("接替主笔".into()),
                custom_instructions: String::new(),
                status: EntityLifecycleStatus::Active,
                revision: Revision::INITIAL,
                started_at: "2026-12-29T00:00:00Z".into(),
                ended_at: None,
                updated_at: "2026-12-29T00:00:00Z".into(),
            },
        )
        .unwrap();

        create_workflow_run(
            &db,
            &book.work_id,
            &WorkflowRun {
                id: run_id.clone(),
                work_id: book.work_id.clone(),
                work_instance_id: inst_1.clone(),
                work_instance_generation: InstanceGeneration::INITIAL,
                workflow_definition_id: None,
                definition_revision: None,
                thread_id: None,
                goal_id: None,
                goal_revision: Revision::INITIAL,
                goal_text: "补写第十四章交接".into(),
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

        let step_edit = WorkflowStep {
            id: step_edit_id.clone(),
            run_id: run_id.clone(),
            step_key: "edit-14".into(),
            title: "补写交接段".into(),
            work_role_id: Some(role_id.clone()),
            assignment_id: Some(asg_1.clone()),
            depends_on: vec![],
            status: StepStatus::Running,
            wait_reason: None,
            active_attempt_id: Some(attempt_1_id.clone()),
            accepted_artifact_id: None,
            revision: Revision::INITIAL,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        };
        let step_child = WorkflowStep {
            id: step_child_id.clone(),
            run_id: run_id.clone(),
            step_key: "review-14".into(),
            title: "复核交接".into(),
            work_role_id: Some(role_id.clone()),
            assignment_id: Some(asg_2.clone()),
            depends_on: vec![step_edit_id.clone()],
            status: StepStatus::Pending,
            wait_reason: None,
            active_attempt_id: None,
            accepted_artifact_id: None,
            revision: Revision::INITIAL,
            created_at: "2026-12-29T00:00:01Z".into(),
            updated_at: "2026-12-29T00:00:01Z".into(),
        };
        validate_step_dependencies(&[step_edit.clone(), step_child.clone()]).unwrap();
        create_workflow_step(&db, &step_edit).unwrap();
        create_workflow_step(&db, &step_child).unwrap();

        create_workflow_attempt(
            &db,
            &WorkflowAttempt {
                id: attempt_1_id.clone(),
                run_id: run_id.clone(),
                step_id: step_edit_id.clone(),
                work_instance_generation: InstanceGeneration::INITIAL,
                attempt_number: 1,
                assistant_id: Some(writer_1.clone()),
                assignment_id: Some(asg_1),
                context_snapshot_id: None,
                prompt_assembly_id: None,
                tool_grant_id: None,
                status: AttemptStatus::Requesting,
                created_at: "2026-12-29T00:00:00Z".into(),
                updated_at: "2026-12-29T00:00:00Z".into(),
            },
        )
        .unwrap();

        // 构造一条模拟“已落盘但数据库还在 reconciling 就崩溃”的 ChangeSet
        create_change_set(
            &db,
            &book.work_id,
            &ChangeSet {
                id: cs_crash_id.clone(),
                work_id: book.work_id.clone(),
                work_instance_id: inst_1.clone(),
                work_instance_generation: InstanceGeneration::INITIAL,
                run_id: run_id.clone(),
                step_id: step_edit_id.clone(),
                attempt_id: attempt_1_id.clone(),
                target_path: "正文/14-还书.md".into(),
                operation_kind: "edit".into(),
                base_hash: base_hash.clone(),
                snapshot_id: None,
                idempotency_key: IdempotencyKey::parse("cs:crash:14").unwrap(),
                status: ChangeSetStatus::Reconciling,
                created_at: "2026-12-29T00:00:02Z".into(),
                updated_at: "2026-12-29T00:00:02Z".into(),
            },
            &json!({ "next_content": "# 还书\n\n林晚抽出夹回书页的借书卡。\n" }),
        )
        .unwrap();

        // 模拟写盘已经成功，但在写 Applied 回执前进程崩溃
        save_file(
            &book.root,
            &db,
            &book.manifest,
            &target_wp,
            "# 还书\n\n林晚抽出夹回书页的借书卡。\n",
            &base_hash,
        )
        .unwrap();

        // 再建一条用于测试改派和过期拦截的变更集（引用旧 base_hash）
        create_change_set(
            &db,
            &book.work_id,
            &ChangeSet {
                id: cs_stale_id.clone(),
                work_id: book.work_id.clone(),
                work_instance_id: inst_1.clone(),
                work_instance_generation: InstanceGeneration::INITIAL,
                run_id: run_id.clone(),
                step_id: step_edit_id.clone(),
                attempt_id: attempt_1_id.clone(),
                target_path: "正文/14-还书.md".into(),
                operation_kind: "edit".into(),
                base_hash: base_hash.clone(),
                snapshot_id: None,
                idempotency_key: IdempotencyKey::parse("cs:stale:14").unwrap(),
                status: ChangeSetStatus::Proposed,
                created_at: "2026-12-29T00:00:03Z".into(),
                updated_at: "2026-12-29T00:00:03Z".into(),
            },
            &json!({ "next_content": "# 还书\n\n另一个方案。\n" }),
        )
        .unwrap();

        // 演示改派：把 step_edit 改派给第二位同名主笔 asg_2，旧尝试自动变 expired
        reassign_step(
            &db,
            &book.work_id,
            &step_edit_id,
            &asg_2,
            "2026-12-29T00:00:04Z",
        )
        .unwrap();
        assert_eq!(
            get_attempt(&db, &book.work_id, &attempt_1_id)
                .unwrap()
                .unwrap()
                .status,
            AttemptStatus::Expired
        );
        // 重新推进一个在途 attempt_2 用于模拟重启中断
        let attempt_2_id = AttemptId::generate();
        create_workflow_attempt(
            &db,
            &WorkflowAttempt {
                id: attempt_2_id.clone(),
                run_id: run_id.clone(),
                step_id: step_edit_id.clone(),
                work_instance_generation: InstanceGeneration::INITIAL,
                attempt_number: 2,
                assistant_id: Some(writer_2.clone()),
                assignment_id: Some(asg_2),
                context_snapshot_id: None,
                prompt_assembly_id: None,
                tool_grant_id: None,
                status: AttemptStatus::Requesting,
                created_at: "2026-12-29T00:00:05Z".into(),
                updated_at: "2026-12-29T00:00:05Z".into(),
            },
        )
        .unwrap();
        transition_step_status(
            &db,
            &book.work_id,
            StepTransition {
                step_id: &step_edit_id,
                next: StepStatus::Running,
                wait_reason: None,
                active_attempt_id: Some(&attempt_2_id),
                accepted_artifact_id: None,
                updated_at: "2026-12-29T00:00:05Z",
            },
        )
        .unwrap();
    }

    // 模拟关闭窗口后重新打开作品（实例代次 2）
    let reopened = WorkDb::open(&book.db_path).unwrap();
    let gen2 = InstanceGeneration::INITIAL.next().unwrap();
    let rec = reconcile_interrupted_runs(&reopened, &book.work_id, &inst_2, "2026-12-29T01:00:00Z")
        .unwrap();
    assert_eq!(rec.runs_marked_reconcile, 1);
    assert_eq!(rec.attempts_marked_unknown, 1);

    // 核对崩溃前已落盘的 ChangeSet：识别为 AlreadyAppliedOnDisk，直接转 Applied，不二次写盘
    let verdict = reconcile_change_set(
        &book.root,
        &reopened,
        &book.work_id,
        &cs_crash_id,
        "2026-12-29T01:00:01Z",
    )
    .unwrap();
    assert_eq!(verdict, ChangeSetReconcileVerdict::AlreadyAppliedOnDisk);
    assert_eq!(
        get_change_set_with_payload(&reopened, &book.work_id, &cs_crash_id)
            .unwrap()
            .unwrap()
            .0
            .status,
        ChangeSetStatus::Applied
    );

    // 核对另一条引用旧 base_hash 的 ChangeSet：磁盘已变，识别为 StaleExternalModification
    let stale_verdict = reconcile_change_set(
        &book.root,
        &reopened,
        &book.work_id,
        &cs_stale_id,
        "2026-12-29T01:00:02Z",
    )
    .unwrap();
    assert_eq!(
        stale_verdict,
        ChangeSetReconcileVerdict::StaleExternalModification
    );

    // 恢复运行 → 暂停 → 再次恢复，检查点持续推进
    let resumed = resume_workflow_run(
        &reopened,
        &book.work_id,
        &run_id,
        &inst_2,
        gen2,
        "2026-12-29T01:00:03Z",
    )
    .unwrap();
    assert_eq!(resumed.status, WorkflowRunStatus::Running);
    assert_eq!(resumed.work_instance_id, inst_2);
    assert_eq!(resumed.work_instance_generation, gen2);

    pause_workflow_run(&reopened, &book.work_id, &run_id, "2026-12-29T01:00:04Z").unwrap();
    assert_eq!(
        get_workflow_run(&reopened, &book.work_id, &run_id)
            .unwrap()
            .unwrap()
            .status,
        WorkflowRunStatus::Paused
    );

    resume_workflow_run(
        &reopened,
        &book.work_id,
        &run_id,
        &inst_2,
        gen2,
        "2026-12-29T01:00:05Z",
    )
    .unwrap();

    // 验证等待态释放并发槽 + 取消传播（取消运行但保留已落盘的 cs_crash_id）
    let wait_reason = WaitReason::AuthorDecision {
        question_id: "q-1".into(),
        summary: "确认是否保留补写".into(),
    };
    transition_step_status(
        &reopened,
        &book.work_id,
        StepTransition {
            step_id: &step_edit_id,
            next: StepStatus::WaitingAuthor,
            wait_reason: Some(&wait_reason),
            active_attempt_id: None,
            accepted_artifact_id: None,
            updated_at: "2026-12-29T01:00:06Z",
        },
    )
    .unwrap();
    let steps = list_workflow_steps(&reopened, &run_id).unwrap();
    assert!(select_dispatchable_steps(&steps, 1).is_empty()); // child 仍依赖未完成 edit

    let cancelled =
        cancel_workflow_run(&reopened, &book.work_id, &run_id, "2026-12-29T01:00:07Z").unwrap();
    assert_eq!(cancelled.cancelled_steps, 2);

    // 已 Applied 的变更集与磁盘新稿在取消后绝不被撤销
    assert_eq!(
        get_change_set_with_payload(&reopened, &book.work_id, &cs_crash_id)
            .unwrap()
            .unwrap()
            .0
            .status,
        ChangeSetStatus::Applied
    );
    assert_eq!(
        book.root.read(&target_wp).unwrap(),
        "# 还书\n\n林晚抽出夹回书页的借书卡。\n".as_bytes()
    );

    // 验证已 Applied 的 ChangeSet 无法被非法回退
    assert!(
        update_change_set_status(
            &reopened,
            &book.work_id,
            &cs_crash_id,
            ChangeSetStatus::Proposed,
            None,
            "2026-12-29T01:00:08Z",
        )
        .is_err()
    );
    // 验证旧 Expired 尝试无法转为 Accepted
    assert!(
        transition_attempt_status(
            &reopened,
            &book.work_id,
            &attempt_1_id,
            AttemptStatus::Accepted,
            "2026-12-29T01:00:09Z",
        )
        .is_err()
    );
}

#[test]
fn r0_generation_binding_revoked_approval_and_crash_reconcile() {
    let book_a = setup_work("甲书同名", "正文/01-开篇.md", "# 开篇\n\n甲书原文。\n");
    let book_b = setup_work("乙书同名", "正文/01-开篇.md", "# 开篇\n\n乙书原文。\n");
    let db_a = WorkDb::open(&book_a.db_path).unwrap();
    let db_b = WorkDb::open(&book_b.db_path).unwrap();
    let inst_1 = WorkInstanceId::generate();
    let inst_2 = WorkInstanceId::generate();
    let gen_1 = InstanceGeneration::INITIAL;
    let gen_2 = gen_1.next().unwrap();

    let run_id = WorkflowRunId::generate();
    let step_id = StepId::generate();
    let attempt_id = AttemptId::generate();
    create_workflow_run(
        &db_a,
        &book_a.work_id,
        &WorkflowRun {
            id: run_id.clone(),
            work_id: book_a.work_id.clone(),
            work_instance_id: inst_1.clone(),
            work_instance_generation: gen_1,
            workflow_definition_id: None,
            definition_revision: None,
            thread_id: None,
            goal_id: None,
            goal_revision: Revision::INITIAL,
            goal_text: "R0 核验".into(),
            baseline: WorkflowBaseline {
                work_id: book_a.work_id.clone(),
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
    create_workflow_step(
        &db_a,
        &WorkflowStep {
            id: step_id.clone(),
            run_id: run_id.clone(),
            step_key: "r0-step".into(),
            title: "改开篇".into(),
            work_role_id: None,
            assignment_id: None,
            depends_on: vec![],
            status: StepStatus::Running,
            wait_reason: None,
            active_attempt_id: Some(attempt_id.clone()),
            accepted_artifact_id: None,
            revision: Revision::INITIAL,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
    )
    .unwrap();
    create_workflow_attempt(
        &db_a,
        &WorkflowAttempt {
            id: attempt_id.clone(),
            run_id: run_id.clone(),
            step_id: step_id.clone(),
            work_instance_generation: gen_1,
            attempt_number: 1,
            assistant_id: None,
            assignment_id: None,
            context_snapshot_id: None,
            prompt_assembly_id: None,
            tool_grant_id: None,
            status: AttemptStatus::Delivering,
            created_at: "2026-12-29T00:00:00Z".into(),
            updated_at: "2026-12-29T00:00:00Z".into(),
        },
    )
    .unwrap();

    // 代次不匹配的 ChangeSet 拒绝落库
    let wp = WorkPath::new("正文/01-开篇.md").unwrap();
    let base_bytes = book_a.root.read(&wp).unwrap();
    let base_hash = blake3::hash(&base_bytes).to_hex().to_string();
    let wrong_gen_cs = ChangeSet {
        id: ChangeSetId::generate(),
        work_id: book_a.work_id.clone(),
        work_instance_id: inst_1.clone(),
        work_instance_generation: gen_2,
        run_id: run_id.clone(),
        step_id: step_id.clone(),
        attempt_id: attempt_id.clone(),
        target_path: "正文/01-开篇.md".into(),
        operation_kind: "edit".into(),
        base_hash: base_hash.clone(),
        snapshot_id: None,
        idempotency_key: IdempotencyKey::parse("cs:r0:wrong-gen").unwrap(),
        status: ChangeSetStatus::Proposed,
        created_at: "2026-12-29T00:00:01Z".into(),
        updated_at: "2026-12-29T00:00:01Z".into(),
    };
    assert!(
        create_change_set(
            &db_a,
            &book_a.work_id,
            &wrong_gen_cs,
            &json!({ "next_content": "# 开篇\n\n错代次。\n" }),
        )
        .is_err()
    );

    // 正常登记一条已批准但待提交的 ChangeSet + 一条仍 pending 的旧审批
    let cs_id = ChangeSetId::generate();
    create_change_set(
        &db_a,
        &book_a.work_id,
        &ChangeSet {
            id: cs_id.clone(),
            work_instance_generation: gen_1,
            idempotency_key: IdempotencyKey::parse("cs:r0:crash-approved").unwrap(),
            status: ChangeSetStatus::Approved,
            ..wrong_gen_cs
        },
        &json!({ "next_content": "# 开篇\n\n甲书新稿。\n" }),
    )
    .unwrap();
    let apr_pending = ApprovalDecisionId::generate();
    create_approval_request(
        &db_a,
        &book_a.work_id,
        &ApprovalDecision {
            id: apr_pending.clone(),
            work_id: book_a.work_id.clone(),
            work_instance_id: inst_1.clone(),
            work_instance_generation: gen_1,
            run_id: run_id.clone(),
            step_id: step_id.clone(),
            attempt_id: attempt_id.clone(),
            operation_id: OperationId::generate(),
            capability_id: CapabilityId::parse("cap_write_doc").unwrap(),
            target_summary: "修改甲书开篇".into(),
            target_revision: base_hash.clone(),
            mode: ApprovalMode::Strict,
            outcome: ApprovalOutcome::Pending,
            decided_by: None,
            reason: None,
            idempotency_key: IdempotencyKey::parse("apr:r0:pending").unwrap(),
            created_at: "2026-12-29T00:00:01Z".into(),
            decided_at: None,
        },
    )
    .unwrap();
    let apr_revoked = ApprovalDecisionId::generate();
    create_approval_request(
        &db_a,
        &book_a.work_id,
        &ApprovalDecision {
            id: apr_revoked.clone(),
            work_id: book_a.work_id.clone(),
            work_instance_id: inst_1.clone(),
            work_instance_generation: gen_1,
            run_id: run_id.clone(),
            step_id: step_id.clone(),
            attempt_id: attempt_id.clone(),
            operation_id: OperationId::generate(),
            capability_id: CapabilityId::parse("cap_write_doc").unwrap(),
            target_summary: "撤权测试".into(),
            target_revision: base_hash.clone(),
            mode: ApprovalMode::Strict,
            outcome: ApprovalOutcome::Pending,
            decided_by: None,
            reason: None,
            idempotency_key: IdempotencyKey::parse("apr:r0:revoked").unwrap(),
            created_at: "2026-12-29T00:00:01Z".into(),
            decided_at: None,
        },
    )
    .unwrap();
    decide_approval(
        &db_a,
        &book_a.work_id,
        &apr_revoked,
        ApprovalOutcome::Approved,
        "author",
        None,
        "2026-12-29T00:00:02Z",
    )
    .unwrap();
    decide_approval(
        &db_a,
        &book_a.work_id,
        &apr_revoked,
        ApprovalOutcome::Revoked,
        "author",
        Some("撤销授权"),
        "2026-12-29T00:00:03Z",
    )
    .unwrap();

    // 撤权与切乙书都必须拒绝提交
    let cap_a = full_write_cap_input(&book_a.work_id, &inst_1, gen_1);
    let vis_a = MaterialVisibility {
        work_id: book_a.work_id.clone(),
        work_instance_id: inst_1.clone(),
        allowed_prefixes: vec!["正文".into()],
        cutoff_chapter: None,
        blind_read: false,
    };
    assert!(
        commit_change_set(HarnessCommitContext {
            root: &book_a.root,
            db: &db_a,
            manifest: &book_a.manifest,
            expected_work_id: &book_a.work_id,
            expected_instance_id: &inst_1,
            expected_generation: gen_1,
            change_set_id: &cs_id,
            capability_input: &cap_a,
            visibility: &vis_a,
            approval_mode: ApprovalMode::Strict,
            approval_decision_id: Some(&apr_revoked),
            auto_verdict: None,
            committed_at: "2026-12-29T00:00:04Z",
        })
        .is_err()
    );
    assert!(
        commit_change_set(HarnessCommitContext {
            root: &book_b.root,
            db: &db_b,
            manifest: &book_b.manifest,
            expected_work_id: &book_b.work_id,
            expected_instance_id: &inst_1,
            expected_generation: gen_1,
            change_set_id: &cs_id,
            capability_input: &full_write_cap_input(&book_b.work_id, &inst_1, gen_1),
            visibility: &vis_a,
            approval_mode: ApprovalMode::Full,
            approval_decision_id: None,
            auto_verdict: None,
            committed_at: "2026-12-29T00:00:04Z",
        })
        .is_err()
    );
    assert_eq!(
        book_b.root.read(&wp).unwrap(),
        "# 开篇\n\n乙书原文。\n".as_bytes()
    );

    // 模拟写后回执前崩溃：先写入磁盘与 1 次写前快照，数据库仍停在 Approved
    save_file(
        &book_a.root,
        &db_a,
        &book_a.manifest,
        &wp,
        "# 开篇\n\n甲书新稿。\n",
        &base_hash,
    )
    .unwrap();
    let rec = reconcile_interrupted_runs(&db_a, &book_a.work_id, &inst_2, "2026-12-29T01:00:00Z")
        .unwrap();
    assert_eq!(rec.approvals_expired, 1);
    assert_eq!(rec.change_sets_marked_reconciling, 1);

    let verdict = reconcile_change_set(
        &book_a.root,
        &db_a,
        &book_a.work_id,
        &cs_id,
        "2026-12-29T01:00:01Z",
    )
    .unwrap();
    assert_eq!(verdict, ChangeSetReconcileVerdict::AlreadyAppliedOnDisk);

    // 再次提交返回 AlreadyApplied，绝不二次写盘或增建快照
    let file_id = agent::document_id(&book_a.root, &db_a, &book_a.manifest, &wp).unwrap();
    let snaps_before = list_snapshots(&db_a, &file_id).unwrap().len();
    let second = commit_change_set(HarnessCommitContext {
        root: &book_a.root,
        db: &db_a,
        manifest: &book_a.manifest,
        expected_work_id: &book_a.work_id,
        expected_instance_id: &inst_2,
        expected_generation: gen_2,
        change_set_id: &cs_id,
        capability_input: &full_write_cap_input(&book_a.work_id, &inst_2, gen_2),
        visibility: &MaterialVisibility {
            work_instance_id: inst_2.clone(),
            ..vis_a
        },
        approval_mode: ApprovalMode::Strict,
        approval_decision_id: None,
        auto_verdict: None,
        committed_at: "2026-12-29T01:00:02Z",
    })
    .unwrap();
    assert!(matches!(
        second,
        HarnessCommitOutcome::AlreadyApplied { .. }
    ));
    assert_eq!(list_snapshots(&db_a, &file_id).unwrap().len(), snaps_before);
}
