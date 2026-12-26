use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::{Row, Sqlite, SqlitePool, Transaction};
use tokio::sync::broadcast;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EventEnvelope {
    pub seq: i64,
    pub event_id: String,
    pub timestamp: String,
    pub event_type: String,
    pub category: String,
    pub source: String,
    pub correlation_id: String,
    pub task_id: Option<String>,
    pub attempt_id: Option<String>,
    pub agent_id: Option<String>,
    pub severity: String,
    pub summary: String,
    #[serde(default)]
    pub replayed: bool,
    pub payload: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewEvent {
    pub event_id: Option<String>,
    pub timestamp: Option<String>,
    pub event_type: String,
    pub category: String,
    pub source: String,
    pub correlation_id: String,
    pub task_id: Option<String>,
    pub attempt_id: Option<String>,
    pub agent_id: Option<String>,
    pub severity: String,
    pub summary: String,
    pub payload: Value,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct EventFilter {
    pub after_seq: Option<i64>,
    pub before_seq: Option<i64>,
    pub task_id: Option<String>,
    pub agent_id: Option<String>,
    pub category: Option<String>,
    pub event_type: Option<String>,
    pub correlation_id: Option<String>,
    pub limit: Option<i64>,
}

#[derive(Clone)]
pub struct EventHub {
    pool: SqlitePool,
    tx: broadcast::Sender<EventEnvelope>,
}

impl EventHub {
    pub fn new(pool: SqlitePool) -> Self {
        let (tx, _) = broadcast::channel(2048);
        Self { pool, tx }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<EventEnvelope> {
        self.tx.subscribe()
    }

    pub fn broadcast_committed(&self, event: EventEnvelope) {
        let _ = self.tx.send(event);
    }

    pub async fn record_in_tx(
        tx: &mut Transaction<'_, Sqlite>,
        input: NewEvent,
    ) -> Result<EventEnvelope, sqlx::Error> {
        let event_id = input
            .event_id
            .unwrap_or_else(|| format!("evt_{}", Uuid::new_v4()));
        let timestamp = input.timestamp.unwrap_or_else(|| Utc::now().to_rfc3339());
        let payload_json = serde_json::to_string(&input.payload).unwrap_or_else(|_| "{}".into());

        // Idempotent insert by event_id
        if let Some(existing) = sqlx::query(
            "SELECT seq, event_id, timestamp, event_type, category, source, correlation_id,
                    task_id, attempt_id, agent_id, severity, summary, payload_json
             FROM events WHERE event_id = ?1",
        )
        .bind(&event_id)
        .fetch_optional(&mut **tx)
        .await?
        {
            return Ok(Self::map_row(&existing, false));
        }

        let res = sqlx::query(
            "INSERT INTO events (
                event_id, timestamp, event_type, category, source, correlation_id,
                task_id, attempt_id, agent_id, severity, summary, payload_json
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        )
        .bind(&event_id)
        .bind(&timestamp)
        .bind(&input.event_type)
        .bind(&input.category)
        .bind(&input.source)
        .bind(&input.correlation_id)
        .bind(&input.task_id)
        .bind(&input.attempt_id)
        .bind(&input.agent_id)
        .bind(&input.severity)
        .bind(&input.summary)
        .bind(&payload_json)
        .execute(&mut **tx)
        .await?;

        Ok(EventEnvelope {
            seq: res.last_insert_rowid(),
            event_id,
            timestamp,
            event_type: input.event_type,
            category: input.category,
            source: input.source,
            correlation_id: input.correlation_id,
            task_id: input.task_id,
            attempt_id: input.attempt_id,
            agent_id: input.agent_id,
            severity: input.severity,
            summary: input.summary,
            replayed: false,
            payload: input.payload,
        })
    }

    pub async fn emit(&self, input: NewEvent) -> Result<EventEnvelope, sqlx::Error> {
        let mut tx = self.pool.begin().await?;
        let evt = Self::record_in_tx(&mut tx, input).await?;
        tx.commit().await?;
        self.broadcast_committed(evt.clone());
        Ok(evt)
    }

    pub async fn latest_seq(&self) -> Result<i64, sqlx::Error> {
        let seq: Option<i64> = sqlx::query_scalar("SELECT MAX(seq) FROM events")
            .fetch_one(&self.pool)
            .await?;
        Ok(seq.unwrap_or(0))
    }

    pub async fn replay_after(
        &self,
        after_seq: i64,
        limit: i64,
    ) -> Result<Vec<EventEnvelope>, sqlx::Error> {
        let rows = sqlx::query(
            "SELECT seq, event_id, timestamp, event_type, category, source, correlation_id,
                    task_id, attempt_id, agent_id, severity, summary, payload_json
             FROM events
             WHERE seq > ?1
             ORDER BY seq ASC
             LIMIT ?2",
        )
        .bind(after_seq)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;

        Ok(rows.iter().map(|r| Self::map_row(r, true)).collect())
    }

    pub async fn query_events(
        &self,
        filter: &EventFilter,
    ) -> Result<Vec<EventEnvelope>, sqlx::Error> {
        let limit = filter.limit.unwrap_or(100).clamp(1, 500);
        let rows = sqlx::query(
            "SELECT seq, event_id, timestamp, event_type, category, source, correlation_id,
                    task_id, attempt_id, agent_id, severity, summary, payload_json
             FROM events
             WHERE (?1 IS NULL OR seq > ?1)
               AND (?2 IS NULL OR seq < ?2)
               AND (?3 IS NULL OR task_id = ?3)
               AND (?4 IS NULL OR agent_id = ?4)
               AND (?5 IS NULL OR category = ?5)
               AND (?6 IS NULL OR event_type = ?6)
               AND (?7 IS NULL OR correlation_id = ?7)
             ORDER BY seq DESC
             LIMIT ?8",
        )
        .bind(filter.after_seq)
        .bind(filter.before_seq)
        .bind(&filter.task_id)
        .bind(&filter.agent_id)
        .bind(&filter.category)
        .bind(&filter.event_type)
        .bind(&filter.correlation_id)
        .bind(limit)
        .fetch_all(&self.pool)
        .await?;

        let mut events: Vec<EventEnvelope> = rows.iter().map(|r| Self::map_row(r, false)).collect();
        events.reverse();
        Ok(events)
    }

    fn map_row(row: &sqlx::sqlite::SqliteRow, replayed: bool) -> EventEnvelope {
        let payload_str: String = row.get("payload_json");
        let payload = serde_json::from_str(&payload_str).unwrap_or_else(|_| serde_json::json!({}));
        EventEnvelope {
            seq: row.get("seq"),
            event_id: row.get("event_id"),
            timestamp: row.get("timestamp"),
            event_type: row.get("event_type"),
            category: row.get("category"),
            source: row.get("source"),
            correlation_id: row.get("correlation_id"),
            task_id: row.get("task_id"),
            attempt_id: row.get("attempt_id"),
            agent_id: row.get("agent_id"),
            severity: row.get("severity"),
            summary: row.get("summary"),
            replayed,
            payload,
        }
    }
}
