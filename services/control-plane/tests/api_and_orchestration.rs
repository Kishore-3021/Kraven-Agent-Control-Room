use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use futures_util::StreamExt;
use serde_json::{json, Value};
use tempfile::TempDir;
use tokio::net::TcpListener;

use control_plane::api::{build_router, AppState};
use control_plane::config::AppConfig;
use control_plane::database::init_database;
use control_plane::memory::MemoryCreateInput;
use control_plane::orchestration::AttemptCompletionPayload;

fn make_test_config(tmp: &TempDir, runtime_url: String) -> AppConfig {
    let base = tmp.path().to_path_buf();
    let data_dir = base.join("data");
    let workspaces_dir = data_dir.join("workspaces");
    let artifacts_dir = data_dir.join("artifacts");
    let target_repo = base.join("sample_project");
    fs::create_dir_all(&target_repo).unwrap();
    fs::write(
        target_repo.join("lib.py"),
        "def add(a, b):\n    return a + b\n",
    )
    .unwrap();

    let db_file = data_dir
        .join("test.db")
        .to_string_lossy()
        .replace('\\', "/");
    AppConfig {
        host: "127.0.0.1".to_string(),
        port: 0,
        cors_origin: "http://127.0.0.1:5173".to_string(),
        agent_runtime_url: runtime_url,
        internal_token: "test-internal-secret-token-32-chars".to_string(),
        database_url: format!("sqlite://{db_file}?mode=rwc"),
        repo_root: target_repo,
        data_dir,
        workspaces_dir,
        artifacts_dir,
        gemini_api_key_configured: true,
        gemini_default_model: "gemini-2.5-pro".to_string(),
        gemini_fast_model: "gemini-2.5-flash".to_string(),
        ollama_base_url: "http://127.0.0.1:9".to_string(), // closed port for deterministic mock
        ollama_default_builder_model: "qwen2.5-coder:7b".to_string(),
        ollama_default_reviewer_model: "qwen3.5:4b".to_string(),
        ollama_max_concurrent_requests: 1,
        default_max_revisions: 2,
        absolute_max_revisions: 5,
        default_max_agent_turns: 10,
        default_task_timeout_seconds: 120,
        require_approval_for_merge: true,
    }
}

async fn spawn_server(app: Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    format!("http://{addr}")
}

#[tokio::test]
async fn migrations_seed_12_tables_and_enforce_memory_isolation() {
    let tmp = TempDir::new().unwrap();
    let cfg = make_test_config(&tmp, "http://127.0.0.1:9".to_string());
    let pool = init_database(&cfg).await.expect("migrations must succeed");
    let state = AppState::new(pool.clone(), cfg);

    // Verify all 12 required tables exist
    let expected_tables = [
        "agents",
        "tasks",
        "task_attempts",
        "events",
        "agent_messages",
        "model_requests",
        "tool_executions",
        "approvals",
        "artifacts",
        "memory_entries",
        "provider_configs",
        "system_settings",
    ];
    for tbl in expected_tables {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        )
        .bind(tbl)
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(count, 1, "Missing required normalized table: {tbl}");
    }

    // Verify private memory isolation & candidate lesson approval gate
    state
        .memory
        .create_entry(MemoryCreateInput {
            scope: "project_shared".into(),
            owner_agent_id: None,
            category: "architecture_decision".into(),
            title: "Approved Architecture Rule".into(),
            content: "Keep business logic out of HTTP handlers.".into(),
            tags: vec!["arch".into()],
            source_task_id: None,
            approved: Some(true),
        })
        .await
        .unwrap();

    state
        .memory
        .create_entry(MemoryCreateInput {
            scope: "project_shared".into(),
            owner_agent_id: None,
            category: "approved_lesson".into(),
            title: "Unapproved Candidate Lesson".into(),
            content: "Should NOT be injected until human approves.".into(),
            tags: vec![],
            source_task_id: None,
            approved: Some(false),
        })
        .await
        .unwrap();

    state
        .memory
        .create_entry(MemoryCreateInput {
            scope: "agent_private".into(),
            owner_agent_id: Some("reviewer".into()),
            category: "defect_pattern".into(),
            title: "Reviewer Private Heuristic".into(),
            content: "Secret reviewer checklist.".into(),
            tags: vec![],
            source_task_id: None,
            approved: Some(true),
        })
        .await
        .unwrap();

    let builder_ctx = state
        .memory
        .retrieve_context_for_agent("builder")
        .await
        .unwrap();
    assert_eq!(builder_ctx.len(), 1);
    assert_eq!(builder_ctx[0]["title"], "Approved Architecture Rule");

    let reviewer_ctx = state
        .memory
        .retrieve_context_for_agent("reviewer")
        .await
        .unwrap();
    assert_eq!(reviewer_ctx.len(), 2);
}

#[tokio::test]
async fn api_idempotency_privacy_auth_and_websocket_replay_work() {
    let tmp = TempDir::new().unwrap();
    let cfg = make_test_config(&tmp, "http://127.0.0.1:9".to_string());
    let pool = init_database(&cfg).await.unwrap();
    let state = AppState::new(pool, cfg.clone());
    let base_url = spawn_server(build_router(state.clone())).await;
    let client = reqwest::Client::new();

    // 1. Privacy gate blocks restricted_local + gemini override
    let blocked_resp = client
        .post(format!("{base_url}/api/v1/tasks"))
        .json(&json!({
            "title": "Analyze private payroll logic",
            "description": "Inspect strictly confidential local files.",
            "acceptance_criteria": ["Zero cloud calls"],
            "target_workspace_path": cfg.repo_root.to_string_lossy(),
            "privacy_level": "restricted_local",
            "preferred_provider": "gemini"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(blocked_resp.status(), StatusCode::BAD_REQUEST);
    let blocked_body: Value = blocked_resp.json().await.unwrap();
    assert_eq!(
        blocked_body["error"]["code"],
        "PRIVACY_POLICY_CLOUD_BLOCKED"
    );

    // 2. Idempotent task creation
    let payload = json!({
        "title": "Implement feature X",
        "description": "Implement feature X with unit tests.",
        "acceptance_criteria": ["Feature X passes unit tests"],
        "target_workspace_path": cfg.repo_root.to_string_lossy(),
        "privacy_level": "internal"
    });
    let r1 = client
        .post(format!("{base_url}/api/v1/tasks"))
        .header("Idempotency-Key", "idem-key-001")
        .json(&payload)
        .send()
        .await
        .unwrap();
    assert_eq!(r1.status(), StatusCode::CREATED);
    let t1: Value = r1.json().await.unwrap();

    let r2 = client
        .post(format!("{base_url}/api/v1/tasks"))
        .header("Idempotency-Key", "idem-key-001")
        .json(&payload)
        .send()
        .await
        .unwrap();
    assert_eq!(r2.status(), StatusCode::OK);
    let t2: Value = r2.json().await.unwrap();
    assert_eq!(t1["id"], t2["id"]);

    // 3. Internal callback authentication
    let unauth = client
        .post(format!("{base_url}/internal/v1/events"))
        .json(&json!({
            "event_type": "tool.called",
            "category": "tool",
            "source": "test",
            "correlation_id": "cor_12345678",
            "severity": "info",
            "summary": "Unauthorized attempt"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    let auth = client
        .post(format!("{base_url}/internal/v1/events"))
        .header("X-Internal-Token", &cfg.internal_token)
        .json(&json!({
            "event_type": "tool.called",
            "category": "tool",
            "source": "agent_runtime.builder",
            "correlation_id": "cor_12345678",
            "task_id": t1["id"],
            "agent_id": "builder",
            "severity": "info",
            "summary": "Read lib.py in worktree",
            "payload": { "path": "lib.py" }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(auth.status(), StatusCode::ACCEPTED);

    // 4. WebSocket connection with ?after_seq=0 replays persisted events gaplessly
    let ws_url = format!(
        "{}/api/v1/ws?after_seq=0",
        base_url.replace("http://", "ws://")
    );
    let (mut ws_stream, _) = tokio_tungstenite::connect_async(&ws_url).await.unwrap();

    let hello_msg = ws_stream
        .next()
        .await
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    let hello_json: Value = serde_json::from_str(&hello_msg).unwrap();
    assert_eq!(hello_json["frame_type"], "stream.hello");
    assert!(hello_json["current_max_seq"].as_i64().unwrap() >= 2);

    let replay_1 = ws_stream
        .next()
        .await
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    let first_replay_json: Value = serde_json::from_str(&replay_1).unwrap();
    assert_eq!(first_replay_json["seq"], 1);
    assert_eq!(first_replay_json["replayed"], true);

    // 5. Dynamic specialist agent registration enforces least-privilege read-only rules
    let bad_agent = client
        .post(format!("{base_url}/api/v1/agents"))
        .json(&json!({
            "id": "security-auditor",
            "role": "SECURITY_AUDITOR",
            "display_name": "Security Auditor",
            "description": "Audits diffs for vulnerabilities.",
            "allowed_tools": ["read_file", "write_file"]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_agent.status(), StatusCode::BAD_REQUEST);

    let ok_agent = client
        .post(format!("{base_url}/api/v1/agents"))
        .json(&json!({
            "id": "security-auditor",
            "role": "SECURITY_AUDITOR",
            "display_name": "Security Auditor",
            "description": "Audits diffs for vulnerabilities and dependency risks.",
            "allowed_tools": ["list_directory", "read_file", "search_workspace", "run_tests"]
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_agent.status(), StatusCode::CREATED);
    let agents_list: Value = client
        .get(format!("{base_url}/api/v1/agents"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(agents_list["agents"].as_array().unwrap().len(), 3);

    // 6. Specialist agent task assignment enforces role separation (SECURITY_AUDITOR cannot be builder)
    let bad_assign = client
        .post(format!("{base_url}/api/v1/tasks"))
        .json(&json!({
            "title": "Invalid role assignment check",
            "description": "Attempt assigning read-only security-auditor as builder.",
            "acceptance_criteria": ["Must reject"],
            "target_workspace_path": cfg.repo_root.to_string_lossy(),
            "builder_agent_id": "security-auditor"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_assign.status(), StatusCode::BAD_REQUEST);

    let ok_assign = client
        .post(format!("{base_url}/api/v1/tasks"))
        .json(&json!({
            "title": "Audit auth token parser",
            "description": "Build and audit auth token validation helper.",
            "acceptance_criteria": ["Passes security audit"],
            "target_workspace_path": cfg.repo_root.to_string_lossy(),
            "builder_agent_id": "builder",
            "reviewer_agent_id": "security-auditor"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_assign.status(), StatusCode::CREATED);
    let assigned_task: Value = ok_assign.json().await.unwrap();
    assert_eq!(assigned_task["reviewer_agent_id"], "security-auditor");
    let assigned_id = assigned_task["id"].as_str().unwrap();

    // 7. Cancelled/failed tasks can be cleanly retried back to queued state
    let cancel_res = client
        .post(format!("{base_url}/api/v1/tasks/{assigned_id}/cancel"))
        .send()
        .await
        .unwrap();
    assert_eq!(cancel_res.status(), StatusCode::OK);
    let retry_res = client
        .post(format!("{base_url}/api/v1/tasks/{assigned_id}/retry"))
        .send()
        .await
        .unwrap();
    assert_eq!(retry_res.status(), StatusCode::OK);
    let retried_json: Value = retry_res.json().await.unwrap();
    assert_eq!(retried_json["status"], "queued");
    assert!(retried_json["failure_code"].is_null());
}

#[tokio::test]
async fn bounded_builder_reviewer_revision_and_merge_approval_workflow() {
    // Mock Python Agent Runtime capturing dispatched executions
    let dispatched: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let dispatched_clone = dispatched.clone();
    let mock_runtime = Router::new()
        .route(
            "/internal/v1/health",
            get(|| async {
                Json(json!({
                    "status": "healthy",
                    "active_attempts": 0,
                    "python_version": "3.13.17",
                    "win32_job_objects_supported": true
                }))
            }),
        )
        .route(
            "/internal/v1/executions",
            post(
                |State(store): State<Arc<Mutex<Vec<Value>>>>, Json(req): Json<Value>| async move {
                    store.lock().unwrap().push(req);
                    (StatusCode::ACCEPTED, Json(json!({ "accepted": true })))
                },
            ),
        )
        .with_state(dispatched_clone);

    let runtime_url = spawn_server(mock_runtime).await;
    let tmp = TempDir::new().unwrap();
    let cfg = make_test_config(&tmp, runtime_url);
    let pool = init_database(&cfg).await.unwrap();
    let state = AppState::new(pool, cfg.clone());

    // Create task with preferred_provider="gemini" (configured=true in test config)
    let (task, _) = state
        .tasks
        .create_task(
            control_plane::tasks::TaskCreateInput {
                title: "Add multiply helper".into(),
                description: "Add multiply(a, b) to lib.py with input validation.".into(),
                acceptance_criteria: vec!["multiply(3, 4) returns 12".into()],
                target_workspace_path: cfg.repo_root.to_string_lossy().to_string(),
                privacy_level: "public".into(),
                complexity_hint: "complex".into(),
                preferred_provider: "gemini".into(),
                preferred_model: None,
                builder_agent_id: None,
                reviewer_agent_id: None,
                task_mode: None,
                assignment_mode: None,
                required_capabilities: None,
                max_revisions: Some(2),
                max_turns_per_attempt: Some(8),
                timeout_seconds: Some(60),
                budget_usd: Some(1.0),
            },
            None,
        )
        .await
        .unwrap();

    // Step 1: Scheduler dispatches BUILDER (Rev 0)
    state.orchestrator.tick_scheduler().await.unwrap();
    let build_req_0 = dispatched
        .lock()
        .unwrap()
        .pop()
        .expect("Builder rev 0 dispatched");
    assert_eq!(build_req_0["role"], "BUILDER");
    assert_eq!(build_req_0["revision_number"], 0);
    let build_att_0 = build_req_0["attempt_id"].as_str().unwrap().to_string();
    let worktree_root = PathBuf::from(build_req_0["workspace_root"].as_str().unwrap());

    // Simulate Builder writing initial code in isolated worktree (target repo untouched!)
    fs::write(
        worktree_root.join("lib.py"),
        "def add(a, b):\n    return a + b\n\ndef multiply(a, b):\n    return a + b  # bug\n",
    )
    .unwrap();
    let orig_target = fs::read_to_string(cfg.repo_root.join("lib.py")).unwrap();
    assert!(
        !orig_target.contains("multiply"),
        "Primary repo must remain isolated"
    );

    state
        .orchestrator
        .handle_attempt_completion(
            &build_att_0,
            AttemptCompletionPayload {
                status: "succeeded".into(),
                turn_count: 3,
                decision_summary: "Added initial multiply function".into(),
                builder_report: Some(json!({
                    "attempt_id": build_att_0,
                    "task_id": task.id,
                    "summary": "Added multiply function to lib.py",
                    "files_changed": [{"path": "lib.py", "change_type": "modified"}],
                    "tests_executed": [],
                    "criteria_coverage": [{"criterion_index": 0, "satisfied": true, "evidence": "Added function"}],
                    "self_assessment": "ready_for_review"
                })),
                reviewer_report: None,
                error_code: None,
                error_message: None,
            },
        )
        .await
        .unwrap();

    // Step 2: Scheduler dispatches REVIEWER (Rev 0) with authoritative git diff!
    state.orchestrator.tick_scheduler().await.unwrap();
    let rev_req_0 = dispatched
        .lock()
        .unwrap()
        .pop()
        .expect("Reviewer rev 0 dispatched");
    assert_eq!(rev_req_0["role"], "REVIEWER");
    let diff_injected = rev_req_0["authoritative_git_diff"].as_str().unwrap();
    assert!(diff_injected.contains("+def multiply(a, b):"));
    let rev_att_0 = rev_req_0["attempt_id"].as_str().unwrap().to_string();

    // Simulate Reviewer catching a MAJOR defect (even if LLM mistakenly returned verdict="pass", Rust must override!)
    state
        .orchestrator
        .handle_attempt_completion(
            &rev_att_0,
            AttemptCompletionPayload {
                status: "succeeded".into(),
                turn_count: 2,
                decision_summary: "Found arithmetic defect in multiply".into(),
                builder_report: None,
                reviewer_report: Some(json!({
                    "attempt_id": rev_att_0,
                    "task_id": task.id,
                    "verdict": "pass",
                    "summary": "multiply uses + instead of *",
                    "findings": [{
                        "id": "FND-001",
                        "severity": "major",
                        "category": "correctness",
                        "title": "multiply uses addition operator",
                        "description": "return a + b computes sum instead of product.",
                        "evidence": { "file_path": "lib.py", "line_start": 5, "line_end": 5, "snippet_or_output": "return a + b" },
                        "impact": "multiply(3, 4) returns 7 instead of 12.",
                        "recommended_correction": "Change operator to `a * b`.",
                        "verification_method": "Assert multiply(3, 4) == 12"
                    }],
                    "criteria_verification": [{"criterion_index": 0, "verified": false, "evidence": "Returns 7"}]
                })),
                error_code: None,
                error_message: None,
            },
        )
        .await
        .unwrap();

    let after_rev0 = state.tasks.get_task(&task.id).await.unwrap().unwrap();
    assert_eq!(after_rev0.status, "revision_requested");
    assert_eq!(after_rev0.current_revision, 1);

    // Step 3: Scheduler dispatches BUILDER (Rev 1) with Reviewer's prior_findings
    state.orchestrator.tick_scheduler().await.unwrap();
    let build_req_1 = dispatched
        .lock()
        .unwrap()
        .pop()
        .expect("Builder rev 1 dispatched");
    assert_eq!(build_req_1["role"], "BUILDER");
    assert_eq!(build_req_1["revision_number"], 1);
    assert_eq!(build_req_1["prior_findings"].as_array().unwrap().len(), 1);
    let build_att_1 = build_req_1["attempt_id"].as_str().unwrap().to_string();

    // Builder fixes the bug in isolated worktree
    fs::write(
        worktree_root.join("lib.py"),
        "def add(a, b):\n    return a + b\n\ndef multiply(a, b):\n    return a * b\n",
    )
    .unwrap();

    state
        .orchestrator
        .handle_attempt_completion(
            &build_att_1,
            AttemptCompletionPayload {
                status: "succeeded".into(),
                turn_count: 2,
                decision_summary: "Fixed multiply operator per FND-001".into(),
                builder_report: Some(json!({
                    "attempt_id": build_att_1,
                    "task_id": task.id,
                    "summary": "Fixed multiply to return a * b",
                    "files_changed": [{"path": "lib.py", "change_type": "modified"}],
                    "tests_executed": [],
                    "criteria_coverage": [{"criterion_index": 0, "satisfied": true, "evidence": "multiply(3, 4) == 12"}],
                    "finding_resolutions": [{"finding_id": "FND-001", "status": "addressed", "resolution_detail": "Replaced + with *"}],
                    "self_assessment": "ready_for_review"
                })),
                reviewer_report: None,
                error_code: None,
                error_message: None,
            },
        )
        .await
        .unwrap();

    // Step 4: Scheduler dispatches REVIEWER (Rev 1) -> verifies PASS
    state.orchestrator.tick_scheduler().await.unwrap();
    let rev_req_1 = dispatched
        .lock()
        .unwrap()
        .pop()
        .expect("Reviewer rev 1 dispatched");
    let rev_att_1 = rev_req_1["attempt_id"].as_str().unwrap().to_string();

    state
        .orchestrator
        .handle_attempt_completion(
            &rev_att_1,
            AttemptCompletionPayload {
                status: "succeeded".into(),
                turn_count: 2,
                decision_summary: "Verified FND-001 resolved and criterion satisfied".into(),
                builder_report: None,
                reviewer_report: Some(json!({
                    "attempt_id": rev_att_1,
                    "task_id": task.id,
                    "verdict": "pass",
                    "summary": "All defects resolved; multiply(3, 4) == 12 verified.",
                    "findings": [],
                    "criteria_verification": [{"criterion_index": 0, "verified": true, "evidence": "Verified return a * b"}]
                })),
                error_code: None,
                error_message: None,
            },
        )
        .await
        .unwrap();

    // Step 5: Task enters awaiting_approval for merge_worktree
    let awaiting = state.tasks.get_task(&task.id).await.unwrap().unwrap();
    assert_eq!(awaiting.status, "awaiting_approval");
    let pending = state
        .approvals
        .list_approvals(Some("pending"))
        .await
        .unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].action_type, "merge_worktree");

    // Step 6: Operator approves merge -> changes applied to target workspace & task completed!
    let decided = state
        .approvals
        .decide_approval(
            &pending[0].id,
            control_plane::approvals::ApprovalDecisionInput {
                decision: "approved".into(),
                note: Some("Reviewed diff, looks good.".into()),
            },
        )
        .await
        .unwrap();
    state
        .orchestrator
        .forward_approval_decision(&decided)
        .await
        .unwrap();

    let completed = state.tasks.get_task(&task.id).await.unwrap().unwrap();
    assert_eq!(completed.status, "completed");
    let merged_target = fs::read_to_string(cfg.repo_root.join("lib.py")).unwrap();
    assert!(merged_target.contains("return a * b"));
}

#[tokio::test]
async fn specialist_catalogue_capability_matching_and_deliverable_mode_work() {
    let dispatched: Arc<Mutex<Vec<Value>>> = Arc::new(Mutex::new(Vec::new()));
    let dispatched_clone = dispatched.clone();
    let mock_runtime = Router::new()
        .route(
            "/internal/v1/health",
            get(|| async {
                Json(json!({
                    "status": "healthy",
                    "active_attempts": 0,
                    "python_version": "3.13.17",
                    "win32_job_objects_supported": true
                }))
            }),
        )
        .route(
            "/internal/v1/executions",
            post(
                |State(store): State<Arc<Mutex<Vec<Value>>>>, Json(req): Json<Value>| async move {
                    store.lock().unwrap().push(req);
                    (StatusCode::ACCEPTED, Json(json!({ "accepted": true })))
                },
            ),
        )
        .with_state(dispatched_clone);

    let runtime_url = spawn_server(mock_runtime).await;
    let tmp = TempDir::new().unwrap();
    let cfg = make_test_config(&tmp, runtime_url);
    let pool = init_database(&cfg).await.unwrap();
    let state = AppState::new(pool, cfg.clone());
    let base_url = spawn_server(build_router(state.clone())).await;
    let client = reqwest::Client::new();

    // 1. Catalogue lists all 22 specialists across 9 domains
    let cat_resp: Value = client
        .get(format!("{base_url}/api/v1/agents/catalogue"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(cat_resp["domains"].as_array().unwrap().len(), 9);
    assert_eq!(cat_resp["specialists"].as_array().unwrap().len(), 22);

    // 2. Activate flagship specialists across all 9 domains
    let act_resp = client
        .post(format!(
            "{base_url}/api/v1/agents/catalogue/activate-flagships"
        ))
        .send()
        .await
        .unwrap();
    assert_eq!(act_resp.status(), StatusCode::OK);

    // 3. Create a deliverable_artifact task with capability_auto assignment
    let task_resp = client
        .post(format!("{base_url}/api/v1/tasks"))
        .json(&json!({
            "title": "Profile telemetry dataset statistics",
            "description": "Compute CSV dataset row counts, nulls, and latency quantiles.",
            "acceptance_criteria": ["Includes exact row count and median latency"],
            "target_workspace_path": cfg.repo_root.to_string_lossy(),
            "privacy_level": "public",
            "preferred_provider": "gemini",
            "task_mode": "deliverable_artifact",
            "assignment_mode": "capability_auto",
            "max_revisions": 1
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(task_resp.status(), StatusCode::CREATED);
    let created_task: Value = task_resp.json().await.unwrap();
    assert_eq!(created_task["builder_agent_id"], "data-analyst");
    assert_eq!(created_task["task_mode"], "deliverable_artifact");
    assert!(created_task["matched_score_summary"].is_string());
    let tid = created_task["id"].as_str().unwrap().to_string();

    // 4. Scheduler dispatches primary specialist WITHOUT creating an isolated git worktree
    state.orchestrator.tick_scheduler().await.unwrap();
    let primary_req = dispatched
        .lock()
        .unwrap()
        .pop()
        .expect("data-analyst dispatched");
    assert_eq!(primary_req["agent_id"], "data-analyst");
    assert_eq!(primary_req["engine_class"], "data_analytics");
    assert_eq!(primary_req["execution_mode"], "deliverable_artifact");
    let after_dispatch = state.tasks.get_task(&tid).await.unwrap().unwrap();
    assert!(
        after_dispatch.isolated_worktree_path.is_none(),
        "deliverable_artifact mode must not allocate an isolated Git worktree"
    );

    let att_primary = primary_req["attempt_id"].as_str().unwrap().to_string();
    state
        .orchestrator
        .handle_attempt_completion(
            &att_primary,
            AttemptCompletionPayload {
                status: "succeeded".into(),
                turn_count: 2,
                decision_summary: "Profiled dataset and emitted markdown report".into(),
                builder_report: Some(json!({
                    "attempt_id": att_primary,
                    "task_id": tid,
                    "summary": "Dataset has 120 rows and median latency 48ms.",
                    "deliverable_name": "dataset-profile.md",
                    "deliverable_markdown": "# Dataset Profile\n\n- Rows: 120\n- Median Latency: 48ms\n",
                    "files_changed": [],
                    "tests_executed": [],
                    "criteria_coverage": [{"criterion_index": 0, "satisfied": true, "evidence": "profile_dataset output"}],
                    "self_assessment": "ready_for_review"
                })),
                reviewer_report: None,
                error_code: None,
                error_message: None,
            },
        )
        .await
        .unwrap();

    // 5. Scheduler dispatches independent auditor with the deliverable markdown injected!
    state.orchestrator.tick_scheduler().await.unwrap();
    let audit_req = dispatched
        .lock()
        .unwrap()
        .pop()
        .expect("verifier dispatched");
    assert_eq!(audit_req["engine_class"], "independent_auditor");
    assert!(audit_req["authoritative_git_diff"]
        .as_str()
        .unwrap()
        .contains("Median Latency: 48ms"));

    let att_audit = audit_req["attempt_id"].as_str().unwrap().to_string();
    state
        .orchestrator
        .handle_attempt_completion(
            &att_audit,
            AttemptCompletionPayload {
                status: "succeeded".into(),
                turn_count: 1,
                decision_summary: "Verified dataset profile deliverable".into(),
                builder_report: None,
                reviewer_report: Some(json!({
                    "attempt_id": att_audit,
                    "task_id": tid,
                    "verdict": "pass",
                    "summary": "Deliverable verified against acceptance criteria.",
                    "findings": [],
                    "criteria_verification": [{"criterion_index": 0, "verified": true, "evidence": "Rows=120, Median=48ms"}]
                })),
                error_code: None,
                error_message: None,
            },
        )
        .await
        .unwrap();

    // 6. Task completes directly (no bogus merge_worktree approval needed!) and deliverable artifact exists
    let done_task = state.tasks.get_task(&tid).await.unwrap().unwrap();
    assert_eq!(done_task.status, "completed");
    let arts = state.tasks.list_task_artifacts(&tid).await.unwrap();
    assert!(arts.iter().any(|a| a.mime_type == "text/markdown"));
}
