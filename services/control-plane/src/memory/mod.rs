use chrono::{Duration, Utc};
use serde::{Deserialize, Serialize};
use sqlx::{Row, SqlitePool};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MemoryEntry {
    pub id: String,
    pub scope: String,
    pub owner_agent_id: Option<String>,
    pub category: String,
    pub title: String,
    pub content: String,
    pub tags: Vec<String>,
    pub source_task_id: Option<String>,
    pub approved: bool,
    pub expires_at: Option<String>,
    pub last_accessed_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MemoryCreateInput {
    pub scope: String,
    pub owner_agent_id: Option<String>,
    pub category: String,
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub tags: Vec<String>,
    pub source_task_id: Option<String>,
    pub approved: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct MemoryUpdateInput {
    pub title: Option<String>,
    pub content: Option<String>,
    pub tags: Option<Vec<String>>,
    pub approved: Option<bool>,
    pub category: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct MemoryQuery {
    pub scope: Option<String>,
    pub owner_agent_id: Option<String>,
    pub category: Option<String>,
    pub approved_only: Option<bool>,
    pub query: Option<String>,
}

#[derive(Clone)]
pub struct MemoryService {
    pool: SqlitePool,
}

impl MemoryService {
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    pub async fn list_entries(
        &self,
        filter: &MemoryQuery,
    ) -> Result<Vec<MemoryEntry>, sqlx::Error> {
        let now = Utc::now().to_rfc3339();
        let rows = sqlx::query(
            "SELECT id, scope, owner_agent_id, category, title, content, tags_json,
                    source_task_id, approved, expires_at, last_accessed_at, created_at, updated_at
             FROM memory_entries
             WHERE (expires_at IS NULL OR expires_at > ?1)
               AND (?2 IS NULL OR scope = ?2)
               AND (?3 IS NULL OR owner_agent_id = ?3)
               AND (?4 IS NULL OR category = ?4)
               AND (?5 IS NULL OR approved = ?5)
             ORDER BY updated_at DESC
             LIMIT 200",
        )
        .bind(&now)
        .bind(&filter.scope)
        .bind(&filter.owner_agent_id)
        .bind(&filter.category)
        .bind(filter.approved_only.map(|b| if b { 1_i64 } else { 0_i64 }))
        .fetch_all(&self.pool)
        .await?;

        let mut items: Vec<MemoryEntry> = rows.iter().map(Self::map_row).collect();
        if let Some(q) = filter.query.as_ref().map(|s| s.trim().to_lowercase()) {
            if !q.is_empty() {
                items.retain(|m| {
                    m.title.to_lowercase().contains(&q)
                        || m.content.to_lowercase().contains(&q)
                        || m.tags.iter().any(|t| t.to_lowercase().contains(&q))
                });
            }
        }
        Ok(items)
    }

    pub async fn create_entry(&self, input: MemoryCreateInput) -> Result<MemoryEntry, String> {
        if input.scope != "project_shared" && input.scope != "agent_private" {
            return Err("scope must be 'project_shared' or 'agent_private'".to_string());
        }
        let owner = if input.scope == "project_shared" {
            None
        } else {
            let Some(agent) = input.owner_agent_id else {
                return Err("owner_agent_id is required for agent_private memory".to_string());
            };
            Some(agent)
        };

        let id = format!("mem_{}", Uuid::new_v4());
        let now = Utc::now();
        let now_str = now.to_rfc3339();
        let approved = input.approved.unwrap_or(input.scope == "project_shared");
        let expires_at = if !approved {
            Some((now + Duration::days(14)).to_rfc3339())
        } else if input.category == "working_note" {
            Some((now + Duration::days(30)).to_rfc3339())
        } else {
            None
        };
        let tags_json = serde_json::to_string(&input.tags).unwrap_or_else(|_| "[]".to_string());

        sqlx::query(
            "INSERT INTO memory_entries (
                id, scope, owner_agent_id, category, title, content, tags_json,
                source_task_id, approved, expires_at, created_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
        )
        .bind(&id)
        .bind(&input.scope)
        .bind(&owner)
        .bind(&input.category)
        .bind(input.title.trim())
        .bind(input.content.trim())
        .bind(&tags_json)
        .bind(&input.source_task_id)
        .bind(if approved { 1_i64 } else { 0_i64 })
        .bind(&expires_at)
        .bind(&now_str)
        .bind(&now_str)
        .execute(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        Ok(MemoryEntry {
            id,
            scope: input.scope,
            owner_agent_id: owner,
            category: input.category,
            title: input.title,
            content: input.content,
            tags: input.tags,
            source_task_id: input.source_task_id,
            approved,
            expires_at,
            last_accessed_at: None,
            created_at: now_str.clone(),
            updated_at: now_str,
        })
    }

    pub async fn update_entry(
        &self,
        id: &str,
        input: MemoryUpdateInput,
    ) -> Result<Option<MemoryEntry>, String> {
        let row = sqlx::query(
            "SELECT id, scope, owner_agent_id, category, title, content, tags_json,
                    source_task_id, approved, expires_at, last_accessed_at, created_at, updated_at
             FROM memory_entries WHERE id = ?1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        let Some(existing_row) = row else {
            return Ok(None);
        };
        let mut entry = Self::map_row(&existing_row);
        if let Some(t) = input.title {
            entry.title = t;
        }
        if let Some(c) = input.content {
            entry.content = c;
        }
        if let Some(tags) = input.tags {
            entry.tags = tags;
        }
        if let Some(cat) = input.category {
            entry.category = cat;
        }
        if let Some(app) = input.approved {
            entry.approved = app;
            if app {
                entry.expires_at = None;
            }
        }
        entry.updated_at = Utc::now().to_rfc3339();
        let tags_json = serde_json::to_string(&entry.tags).unwrap_or_else(|_| "[]".to_string());

        sqlx::query(
            "UPDATE memory_entries
             SET title = ?2, content = ?3, tags_json = ?4, category = ?5,
                 approved = ?6, expires_at = ?7, updated_at = ?8
             WHERE id = ?1",
        )
        .bind(id)
        .bind(&entry.title)
        .bind(&entry.content)
        .bind(&tags_json)
        .bind(&entry.category)
        .bind(if entry.approved { 1_i64 } else { 0_i64 })
        .bind(&entry.expires_at)
        .bind(&entry.updated_at)
        .execute(&self.pool)
        .await
        .map_err(|e| e.to_string())?;

        Ok(Some(entry))
    }

    pub async fn delete_entry(&self, id: &str) -> Result<bool, sqlx::Error> {
        let res = sqlx::query("DELETE FROM memory_entries WHERE id = ?1")
            .bind(id)
            .execute(&self.pool)
            .await?;
        Ok(res.rows_affected() > 0)
    }

    /// Controlled context retrieval for an agent attempt:
    /// - Only approved project_shared memories
    /// - Only private memories owned strictly by `agent_id`
    /// - Capped at 10 shared + 5 private and 8,000 characters (~2,000 tokens)
    pub async fn retrieve_context_for_agent(
        &self,
        agent_id: &str,
    ) -> Result<Vec<serde_json::Value>, sqlx::Error> {
        let now = Utc::now().to_rfc3339();
        let shared_rows = sqlx::query(
            "SELECT id, scope, category, title, content
             FROM memory_entries
             WHERE scope = 'project_shared'
               AND approved = 1
               AND (expires_at IS NULL OR expires_at > ?1)
             ORDER BY updated_at DESC
             LIMIT 10",
        )
        .bind(&now)
        .fetch_all(&self.pool)
        .await?;

        let private_rows = sqlx::query(
            "SELECT id, scope, category, title, content
             FROM memory_entries
             WHERE scope = 'agent_private'
               AND owner_agent_id = ?1
               AND (expires_at IS NULL OR expires_at > ?2)
             ORDER BY updated_at DESC
             LIMIT 5",
        )
        .bind(agent_id)
        .bind(&now)
        .fetch_all(&self.pool)
        .await?;

        let mut context = Vec::new();
        let mut total_chars = 0usize;
        let mut accessed_ids: Vec<String> = Vec::new();

        for row in shared_rows.iter().chain(private_rows.iter()) {
            let id: String = row.get("id");
            let title: String = row.get("title");
            let content: String = row.get("content");
            if total_chars + title.len() + content.len() > 8000 {
                break;
            }
            total_chars += title.len() + content.len();
            accessed_ids.push(id.clone());
            context.push(serde_json::json!({
                "id": id,
                "scope": row.get::<String, _>("scope"),
                "category": row.get::<String, _>("category"),
                "title": title,
                "content": content,
            }));
        }

        for id in accessed_ids {
            let _ = sqlx::query("UPDATE memory_entries SET last_accessed_at = ?2 WHERE id = ?1")
                .bind(id)
                .bind(&now)
                .execute(&self.pool)
                .await;
        }

        Ok(context)
    }

    fn map_row(r: &sqlx::sqlite::SqliteRow) -> MemoryEntry {
        let tags_str: String = r.get("tags_json");
        MemoryEntry {
            id: r.get("id"),
            scope: r.get("scope"),
            owner_agent_id: r.get("owner_agent_id"),
            category: r.get("category"),
            title: r.get("title"),
            content: r.get("content"),
            tags: serde_json::from_str(&tags_str).unwrap_or_default(),
            source_task_id: r.get("source_task_id"),
            approved: r.get::<i64, _>("approved") != 0,
            expires_at: r.get("expires_at"),
            last_accessed_at: r.get("last_accessed_at"),
            created_at: r.get("created_at"),
            updated_at: r.get("updated_at"),
        }
    }
}
