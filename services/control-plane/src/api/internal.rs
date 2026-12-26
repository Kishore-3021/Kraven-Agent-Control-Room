use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::middleware::Next;
use axum::response::Response;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::api::error::ApiError;
use crate::api::AppState;
use crate::approvals::CreateApprovalInput;
use crate::events::NewEvent;
use crate::orchestration::{AttemptCompletionPayload, RuntimeTelemetryItem};
use crate::security::verify_internal_token;

pub async fn internal_auth_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let provided = req
        .headers()
        .get("X-Internal-Token")
        .and_then(|h| h.to_str().ok());

    if !verify_internal_token(&state.config.internal_token, provided) {
        let _ = state
            .events
            .emit(NewEvent {
                event_id: None,
                timestamp: None,
                event_type: "security.policy_blocked".to_string(),
                category: "system".to_string(),
                source: "control_plane.security".to_string(),
                correlation_id: "cor_internal_auth".to_string(),
                task_id: None,
                attempt_id: None,
                agent_id: None,
                severity: "warn".to_string(),
                summary: "Rejected unauthenticated request to /internal/v1/*".to_string(),
                payload: json!({ "path": req.uri().path() }),
            })
            .await;
        return Err(ApiError::unauthorized(
            "Missing or invalid X-Internal-Token",
        ));
    }

    Ok(next.run(req).await)
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum TelemetryBatchOrSingle {
    Batch { events: Vec<RuntimeTelemetryItem> },
    Single(Box<RuntimeTelemetryItem>),
}

pub async fn ingest_events(
    State(state): State<AppState>,
    Json(payload): Json<TelemetryBatchOrSingle>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let items = match payload {
        TelemetryBatchOrSingle::Batch { events } => events,
        TelemetryBatchOrSingle::Single(item) => vec![*item],
    };
    let count = state
        .orchestrator
        .ingest_runtime_telemetry(items)
        .await
        .map_err(ApiError::internal)?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "accepted": count }))))
}

pub async fn create_internal_approval(
    State(state): State<AppState>,
    Json(input): Json<CreateApprovalInput>,
) -> Result<(StatusCode, Json<Value>), ApiError> {
    let approval = state
        .approvals
        .request_approval(input)
        .await
        .map_err(|m| ApiError::bad_request("APPROVAL_CREATE_ERROR", m))?;
    Ok((
        StatusCode::CREATED,
        Json(serde_json::to_value(approval).unwrap()),
    ))
}

pub async fn complete_attempt(
    Path(attempt_id): Path<String>,
    State(state): State<AppState>,
    Json(payload): Json<AttemptCompletionPayload>,
) -> Result<Json<Value>, ApiError> {
    state
        .orchestrator
        .handle_attempt_completion(&attempt_id, payload)
        .await
        .map_err(|m| ApiError::bad_request("COMPLETION_ERROR", m))?;
    Ok(Json(
        json!({ "status": "finalized", "attempt_id": attempt_id }),
    ))
}
