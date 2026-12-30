pub mod error;
pub mod internal;
pub mod public;
pub mod ws;

use axum::http::{HeaderValue, Method};
use axum::middleware;
use axum::routing::{get, patch, post};
use axum::Router;
use sqlx::SqlitePool;
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;

use crate::agents::AgentService;
use crate::approvals::ApprovalService;
use crate::config::AppConfig;
use crate::events::EventHub;
use crate::memory::MemoryService;
use crate::models::ModelService;
use crate::monitoring::MonitoringService;
use crate::orchestration::Orchestrator;
use crate::tasks::TaskService;

#[derive(Clone)]
pub struct AppState {
    pub pool: SqlitePool,
    pub config: AppConfig,
    pub events: EventHub,
    pub agents: AgentService,
    pub tasks: TaskService,
    pub models: ModelService,
    pub memory: MemoryService,
    pub approvals: ApprovalService,
    pub monitoring: MonitoringService,
    pub orchestrator: Orchestrator,
}

impl AppState {
    pub fn new(pool: SqlitePool, config: AppConfig) -> Self {
        let events = EventHub::new(pool.clone());
        let agents = AgentService::new(pool.clone());
        let tasks = TaskService::new(pool.clone(), config.clone(), events.clone());
        let models = ModelService::new(pool.clone(), config.gemini_api_key_configured);
        let memory = MemoryService::new(pool.clone());
        let approvals = ApprovalService::new(pool.clone(), events.clone());
        let monitoring = MonitoringService::new(pool.clone(), config.clone(), models.clone());
        let orchestrator = Orchestrator::new(
            pool.clone(),
            config.clone(),
            events.clone(),
            tasks.clone(),
            models.clone(),
            memory.clone(),
            approvals.clone(),
            monitoring.clone(),
        );

        Self {
            pool,
            config,
            events,
            agents,
            tasks,
            models,
            memory,
            approvals,
            monitoring,
            orchestrator,
        }
    }
}

pub fn build_router(state: AppState) -> Router {
    let cors = if let Ok(origin) = state.config.cors_origin.parse::<HeaderValue>() {
        CorsLayer::new()
            .allow_origin([
                origin,
                HeaderValue::from_static("http://localhost:5173"),
                HeaderValue::from_static("http://127.0.0.1:5173"),
            ])
            .allow_methods([
                Method::GET,
                Method::POST,
                Method::PUT,
                Method::PATCH,
                Method::DELETE,
            ])
            .allow_headers(Any)
    } else {
        CorsLayer::permissive()
    };

    let public_routes = Router::new()
        .route("/health", get(public::get_health))
        .route("/overview", get(public::get_overview))
        .route("/system/emergency-stop", post(public::emergency_stop))
        .route(
            "/agents",
            get(public::list_agents).post(public::register_agent),
        )
        .route("/agents/catalogue", get(public::list_specialist_catalogue))
        .route(
            "/agents/catalogue/activate-flagships",
            post(public::activate_flagship_specialists),
        )
        .route(
            "/agents/catalogue/{agent_id}/activate",
            post(public::activate_catalogue_specialist),
        )
        .route("/agents/match", post(public::preview_capability_match))
        .route(
            "/agents/{agent_id}",
            get(public::get_agent).patch(public::update_agent),
        )
        .route("/tasks", get(public::list_tasks).post(public::create_task))
        .route("/tasks/{task_id}", get(public::get_task))
        .route("/tasks/{task_id}/pause", post(public::pause_task))
        .route("/tasks/{task_id}/resume", post(public::resume_task))
        .route("/tasks/{task_id}/cancel", post(public::cancel_task))
        .route("/tasks/{task_id}/retry", post(public::retry_task))
        .route("/tasks/{task_id}/rollback", post(public::rollback_task))
        .route(
            "/tasks/{task_id}/artifacts",
            get(public::list_task_artifacts),
        )
        .route(
            "/artifacts/{artifact_id}/content",
            get(public::get_artifact_content),
        )
        .route("/events", get(public::list_events))
        .route("/ws", get(ws::ws_handler))
        .route("/models/status", get(public::get_models_status))
        .route(
            "/models/routing-policy",
            get(public::get_routing_policy).put(public::update_routing_policy),
        )
        .route(
            "/models/providers/{provider}/config",
            post(public::update_provider_config),
        )
        .route(
            "/models/providers/{provider}/health-check",
            post(public::trigger_provider_health_check),
        )
        .route("/approvals", get(public::list_approvals))
        .route("/approvals/{approval_id}", get(public::get_approval))
        .route(
            "/approvals/{approval_id}/decide",
            post(public::decide_approval),
        )
        .route(
            "/memory",
            get(public::list_memory).post(public::create_memory),
        )
        .route(
            "/memory/{memory_id}",
            patch(public::update_memory).delete(public::delete_memory),
        )
        .route("/analytics/usage", get(public::get_analytics_usage))
        .route(
            "/analytics/evaluations",
            get(public::list_evaluations).post(public::run_evaluations),
        )
        .route(
            "/settings",
            get(public::get_settings).patch(public::patch_settings),
        );

    let internal_routes = Router::new()
        .route("/events", post(internal::ingest_events))
        .route("/approvals", post(internal::create_internal_approval))
        .route(
            "/executions/{attempt_id}/complete",
            post(internal::complete_attempt),
        )
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            internal::internal_auth_middleware,
        ));

    Router::new()
        .nest("/api/v1", public_routes)
        .nest("/internal/v1", internal_routes)
        .layer(cors)
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}
