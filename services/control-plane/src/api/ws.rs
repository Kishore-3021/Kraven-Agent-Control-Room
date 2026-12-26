use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::response::IntoResponse;
use chrono::Utc;
use serde::Deserialize;
use serde_json::json;
use tokio::sync::broadcast::error::RecvError;

use crate::api::AppState;

#[derive(Debug, Default, Deserialize)]
pub struct WsQuery {
    pub after_seq: Option<i64>,
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(query): Query<WsQuery>,
    State(state): State<AppState>,
) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state, query.after_seq))
}

async fn handle_socket(mut socket: WebSocket, state: AppState, after_seq: Option<i64>) {
    // Subscribe BEFORE querying SQLite replay so zero events fall between query and subscription!
    let mut rx = state.events.subscribe();
    let current_max_seq = state.events.latest_seq().await.unwrap_or(0);

    let hello = json!({
        "frame_type": "stream.hello",
        "server_time": Utc::now().to_rfc3339(),
        "current_max_seq": current_max_seq,
    });
    if socket
        .send(Message::Text(hello.to_string().into()))
        .await
        .is_err()
    {
        return;
    }

    let mut last_sent_seq = after_seq.unwrap_or(current_max_seq);

    if let Some(anchor) = after_seq {
        if current_max_seq - anchor > 1000 {
            let resync = json!({
                "frame_type": "stream.resync_required",
                "reason": "gap_exceeds_replay_window",
                "current_max_seq": current_max_seq,
            });
            let _ = socket.send(Message::Text(resync.to_string().into())).await;
            last_sent_seq = current_max_seq;
        } else if let Ok(replayed) = state.events.replay_after(anchor, 1000).await {
            for evt in replayed {
                last_sent_seq = last_sent_seq.max(evt.seq);
                let Ok(txt) = serde_json::to_string(&evt) else {
                    continue;
                };
                if socket.send(Message::Text(txt.into())).await.is_err() {
                    return;
                }
            }
        }
    }

    let mut heartbeat = tokio::time::interval(Duration::from_secs(25));
    heartbeat.tick().await;

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                let hb = json!({
                    "frame_type": "stream.heartbeat",
                    "server_time": Utc::now().to_rfc3339(),
                    "last_seq": last_sent_seq,
                });
                if socket.send(Message::Text(hb.to_string().into())).await.is_err() {
                    break;
                }
            }
            recv_res = rx.recv() => {
                match recv_res {
                    Ok(evt) => {
                        if evt.seq <= last_sent_seq {
                            continue;
                        }
                        last_sent_seq = evt.seq;
                        if let Ok(txt) = serde_json::to_string(&evt) {
                            if socket.send(Message::Text(txt.into())).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(RecvError::Lagged(skipped)) => {
                        let resync = json!({
                            "frame_type": "stream.resync_required",
                            "reason": "subscriber_lagged",
                            "skipped": skipped,
                        });
                        if socket.send(Message::Text(resync.to_string().into())).await.is_err() {
                            break;
                        }
                    }
                    Err(RecvError::Closed) => break,
                }
            }
            client_msg = socket.recv() => {
                match client_msg {
                    Some(Ok(Message::Ping(p))) => {
                        if socket.send(Message::Pong(p)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
}
