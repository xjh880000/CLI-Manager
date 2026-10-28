use log::debug;
use rayon::prelude::*;
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::env;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Clone)]
struct SessionFileRef {
    source: String,
    project_key: String,
    path: PathBuf,
}

#[derive(Clone, Default)]
struct SessionStatsScan {
    input_tokens: u64,
    output_tokens: u64,
    dominant_model: Option<String>,
}

#[derive(Clone)]
struct CachedSessionComputation {
    created_at: i64,
    updated_at: i64,
    session_id: String,
    title: String,
    message_count: usize,
    branch: Option<String>,
    cwd: Option<String>,
    stats: SessionStatsScan,
}

#[derive(Default)]
struct SessionStatsCache {
    entries: HashMap<String, CachedSessionComputation>,
}

const HOUR_MS: i64 = 60 * 60 * 1000;
const DAY_MS: i64 = 24 * HOUR_MS;
static SESSION_STATS_CACHE: OnceLock<Mutex<SessionStatsCache>> = OnceLock::new();

/// 持久化缓存：SQLite `session_stats_cache` 表（web/桌面共用同一 cli-manager.db）。
/// 冷启动时先查此表，file_mtime+file_size 未变则跳过文件扫描 → 48s 秒开。
struct SessionCacheStore {
    conn: Option<rusqlite::Connection>,
}

static SESSION_CACHE_STORE: OnceLock<Mutex<SessionCacheStore>> = OnceLock::new();

/// 初始化持久化缓存连接（lib.rs setup 调用，Tauri/web 共用同一 db）。幂等。
/// 建表 + 常见 PRAGMA（并发安全，tauri-plugin-sql 与 rusqlite 同库共存）。
pub fn init_session_cache_store(db_path: &str) {
    let mut store = SESSION_CACHE_STORE
        .get_or_init(|| Mutex::new(SessionCacheStore { conn: None }))
        .lock()
        .unwrap();
    if store.conn.is_some() {
        return;
    }
    let conn = match rusqlite::Connection::open(db_path) {
        Ok(conn) => conn,
        Err(e) => {
            log::error!("session cache db open failed: {}", e);
            return;
        }
    };
    let _ = conn.busy_timeout(Duration::from_millis(3000));
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS session_stats_cache (
            file_path       TEXT PRIMARY KEY,
            file_mtime      INTEGER NOT NULL,
            file_size       INTEGER NOT NULL,
            title           TEXT,
            message_count   INTEGER,
            branch          TEXT,
            cwd             TEXT,
            input_tokens    INTEGER,
            output_tokens   INTEGER,
            dominant_model  TEXT
        );
        PRAGMA journal_mode=WAL;",
    );
    store.conn = Some(conn);
}

/// 文件指纹：(created_at, updated_at, size)。size 配合 mtime 双校验防同秒修改漏判。
fn file_fingerprint(path: &Path) -> (i64, i64, u64) {
    let metadata = fs::metadata(path).ok();
    let updated_at = metadata
        .as_ref()
        .and_then(|m| m.modified().ok())
        .map(system_time_to_millis)
        .unwrap_or(0);
    let created_at = metadata
        .as_ref()
        .and_then(|m| m.created().ok())
        .map(system_time_to_millis)
        .unwrap_or(updated_at);
    let size = metadata.map(|m| m.len()).unwrap_or(0);
    (created_at, updated_at, size)
}

/// 从持久化缓存读计算值。file_mtime+file_size 与指纹一致 → Some(computed)；否则 None。
fn cached_computation_from_db(key: &str, updated_at: i64, size: u64) -> Option<CachedSessionComputation> {
    let store = SESSION_CACHE_STORE.get_or_init(|| Mutex::new(SessionCacheStore { conn: None }));
    let store = store.lock().unwrap();
    let conn = store.conn.as_ref()?;
    let mut stmt = conn
        .prepare_cached(
            "SELECT file_mtime, file_size, title, message_count, branch, cwd,
                    input_tokens, output_tokens, dominant_model
             FROM session_stats_cache WHERE file_path = ?1",
        )
        .ok()?;
    let mut rows = stmt
        .query_map([key], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<i64>>(6)?,
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, Option<String>>(8)?,
            ))
        })
        .ok()?;
    let row = rows.next()?.ok()?;
    let (db_mtime, db_size, title, message_count, branch, cwd, input_tokens, output_tokens, dominant_model) = row;
    // 双校验：mtime + size 都一致才算命中（文件未变）
    if db_mtime != updated_at || db_size as u64 != size {
        return None;
    }
    let stats = SessionStatsScan {
        input_tokens: input_tokens.unwrap_or(0) as u64,
        output_tokens: output_tokens.unwrap_or(0) as u64,
        dominant_model,
    };
    Some(CachedSessionComputation {
        created_at: 0, // created_at 由调用方 file_fingerprint 覆盖，DB 不存（无需）
        updated_at,
        session_id: String::new(), // 由调用方 file_stem 派生，DB 不存
        title: title.unwrap_or_default(),
        message_count: message_count.unwrap_or(0) as usize,
        branch,
        cwd,
        stats,
    })
}

/// 写回持久化缓存（未命中扫描后）。失败静默（缓存仅是优化，不影响功能）。
fn write_computation_to_db(key: &str, updated_at: i64, size: u64, computed: &CachedSessionComputation) {
    let store = SESSION_CACHE_STORE.get_or_init(|| Mutex::new(SessionCacheStore { conn: None }));
    let Ok(mut store) = store.lock() else {
        return;
    };
    let Some(conn) = store.conn.as_mut() else {
        return;
    };
    let result = conn.execute(
        "INSERT INTO session_stats_cache
            (file_path, file_mtime, file_size, title, message_count, branch, cwd,
             input_tokens, output_tokens, dominant_model)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(file_path) DO UPDATE SET
            file_mtime=excluded.file_mtime, file_size=excluded.file_size,
            title=excluded.title, message_count=excluded.message_count,
            branch=excluded.branch, cwd=excluded.cwd,
            input_tokens=excluded.input_tokens, output_tokens=excluded.output_tokens,
            dominant_model=excluded.dominant_model",
        rusqlite::params![
            key,
            updated_at,
            size as i64,
            &computed.title,
            computed.message_count as i64,
            &computed.branch,
            &computed.cwd,
            computed.stats.input_tokens as i64,
            computed.stats.output_tokens as i64,
            &computed.stats.dominant_model,
        ],
    );
    if let Err(e) = result {
        log::debug!("session cache write failed: key={}, err={}", key, e);
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryMessage {
    pub role: String,
    pub content: String,
    pub timestamp: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySessionSummary {
    pub session_id: String,
    pub source: String,
    pub project_key: String,
    pub title: String,
    pub file_path: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub message_count: usize,
    pub branch: Option<String>,
    pub cwd: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySessionDetail {
    pub session_id: String,
    pub source: String,
    pub project_key: String,
    pub title: String,
    pub file_path: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub message_count: usize,
    pub branch: Option<String>,
    pub cwd: Option<String>,
    pub messages: Vec<HistoryMessage>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySearchResult {
    pub session_id: String,
    pub source: String,
    pub project_key: String,
    pub title: String,
    pub file_path: String,
    pub role: String,
    pub snippet: String,
    pub timestamp: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPromptItem {
    pub session_id: String,
    pub source: String,
    pub project_key: String,
    pub file_path: String,
    pub session_title: String,
    pub updated_at: i64,
    pub message_index: usize,
    pub prompt: String,
    pub timestamp: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatsProjectItem {
    pub project_key: String,
    pub sessions: usize,
    pub messages: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatsModelItem {
    pub model: String,
    pub sessions: usize,
    pub ratio: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatsHeatmapDay {
    pub day_start_utc: i64,
    pub sessions: usize,
    pub messages: usize,
    pub level: u8,
    pub session_refs: Vec<HistorySessionSummary>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatsDailySeriesItem {
    pub day_start_utc: i64,
    pub sessions: usize,
    pub messages: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatsSourceItem {
    pub source: String,
    pub sessions: usize,
    pub messages: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatsProjectEfficiencyItem {
    pub project_key: String,
    pub sessions: usize,
    pub messages: usize,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub avg_messages_per_session: f64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatsHourlyActivityItem {
    pub hour: u8,
    pub sessions: usize,
    pub messages: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryStatsResponse {
    pub range_days: usize,
    pub total_sessions: usize,
    pub total_messages: usize,
    pub total_input_tokens: u64,
    pub total_output_tokens: u64,
    pub project_ranking: Vec<HistoryStatsProjectItem>,
    pub model_distribution: Vec<HistoryStatsModelItem>,
    pub heatmap: Vec<HistoryStatsHeatmapDay>,
    pub daily_series: Vec<HistoryStatsDailySeriesItem>,
    pub source_distribution: Vec<HistoryStatsSourceItem>,
    pub project_efficiency: Vec<HistoryStatsProjectEfficiencyItem>,
    pub hourly_activity: Vec<HistoryStatsHourlyActivityItem>,
}

#[derive(Default)]
struct DayStatsAggregate {
    sessions: usize,
    messages: usize,
    input_tokens: u64,
    output_tokens: u64,
    session_refs: Vec<HistorySessionSummary>,
}

#[derive(Clone, Default)]
struct HourStatsAggregate {
    sessions: usize,
    messages: usize,
}

#[tauri::command]
pub async fn history_list_sessions(
    source: Option<String>,
    query: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<HistorySessionSummary>, String> {
    tokio::task::spawn_blocking(move || {
        let files = collect_session_files(source.as_deref());
        let query_lower = query
            .map(|q| q.trim().to_lowercase())
            .filter(|q| !q.is_empty());

        // rayon 并行扫描（359 文件 → 多核并行；缓存命中时锁竞争小，命中即返回）
        let sessions: Vec<HistorySessionSummary> = files
            .par_iter()
            .filter_map(|file_ref| {
                let summary = build_session_summary(file_ref);
                if let Some(q) = &query_lower {
                    let title = summary.title.to_lowercase();
                    let session_id = summary.session_id.to_lowercase();
                    let project = summary.project_key.to_lowercase();
                    let source_name = summary.source.to_lowercase();
                    let branch = summary
                        .branch
                        .as_ref()
                        .map(|v| v.to_lowercase())
                        .unwrap_or_default();
                    if !title.contains(q)
                        && !session_id.contains(q)
                        && !project.contains(q)
                        && !source_name.contains(q)
                        && !branch.contains(q)
                    {
                        return None;
                    }
                }
                Some(summary)
            })
            .collect();

        let mut sessions = sessions;
        sessions.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
        if let Some(max) = limit {
            sessions.truncate(max);
        }
        Ok(sessions)
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn history_get_session(
    file_path: String,
    source: String,
    project_key: String,
) -> Result<HistorySessionDetail, String> {
    tokio::task::spawn_blocking(move || {
        let path = PathBuf::from(&file_path);
        if !path.exists() {
            return Err(format!("Session file not found: {}", path.to_string_lossy()));
        }
        let file_ref = SessionFileRef {
            source,
            project_key,
            path,
        };
        build_session_detail(&file_ref)
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn history_search(
    query: String,
    source: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<HistorySearchResult>, String> {
    tokio::task::spawn_blocking(move || {
        let normalized_query = query.trim().to_lowercase();
        if normalized_query.is_empty() {
            return Ok(Vec::new());
        }

        let max_hits = limit.unwrap_or(100).max(1);
        let files = collect_session_files(source.as_deref());
        let mut hits = Vec::new();

        for file_ref in files {
            let detail = match build_session_detail(&file_ref) {
                Ok(detail) => detail,
                Err(err) => {
                    debug!(
                        "history_search skip unreadable file: path={}, err={}",
                        file_ref.path.to_string_lossy(),
                        err
                    );
                    continue;
                }
            };

            for msg in detail.messages {
                if !msg.content.to_lowercase().contains(&normalized_query) {
                    continue;
                }
                hits.push(HistorySearchResult {
                    session_id: detail.session_id.clone(),
                    source: detail.source.clone(),
                    project_key: detail.project_key.clone(),
                    title: detail.title.clone(),
                    file_path: detail.file_path.clone(),
                    role: msg.role,
                    snippet: excerpt(&msg.content, 180),
                    timestamp: msg.timestamp,
                });
                if hits.len() >= max_hits {
                    return Ok(hits);
                }
            }
        }

        Ok(hits)
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn history_list_prompts(
    scope: Option<String>,
    source: Option<String>,
    project_key: Option<String>,
    file_path: Option<String>,
    query: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<HistoryPromptItem>, String> {
    tokio::task::spawn_blocking(move || {
        let scope = scope
            .as_deref()
            .map(|v| v.trim().to_lowercase())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "global".to_string());
        let target_project = project_key
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let target_file = file_path
            .map(|v| v.trim().replace('\\', "/").to_lowercase())
            .filter(|v| !v.is_empty());
        let normalized_query = query
            .map(|q| q.trim().to_lowercase())
            .filter(|q| !q.is_empty());
        let max_items = limit.unwrap_or(200).clamp(1, 2000);
        let files = collect_session_files(source.as_deref());
        let mut prompts = Vec::new();

        for file_ref in files {
            if let Some(project) = &target_project {
                if &file_ref.project_key != project {
                    continue;
                }
            }

            if scope == "session" {
                let Some(target) = target_file.as_ref() else {
                    continue;
                };
                let current = path_to_key(&file_ref.path).to_lowercase();
                if current != *target {
                    continue;
                }
            }

            let detail = match build_session_detail(&file_ref) {
                Ok(detail) => detail,
                Err(err) => {
                    debug!(
                        "history_list_prompts skip unreadable file: path={}, err={}",
                        file_ref.path.to_string_lossy(),
                        err
                    );
                    continue;
                }
            };
            let session_id = detail.session_id;
            let source = detail.source;
            let project_key = detail.project_key;
            let file_path = detail.file_path;
            let session_title = detail.title;
            let updated_at = detail.updated_at;

            for (message_index, msg) in detail.messages.into_iter().enumerate() {
                if msg.role != "user" {
                    continue;
                }
                let prompt = normalize_text(&msg.content);
                if prompt.is_empty() {
                    continue;
                }
                if let Some(q) = &normalized_query {
                    let prompt_lower = prompt.to_lowercase();
                    let title_lower = session_title.to_lowercase();
                    if !prompt_lower.contains(q) && !title_lower.contains(q) {
                        continue;
                    }
                }
                prompts.push(HistoryPromptItem {
                    session_id: session_id.clone(),
                    source: source.clone(),
                    project_key: project_key.clone(),
                    file_path: file_path.clone(),
                    session_title: session_title.clone(),
                    updated_at,
                    message_index,
                    prompt,
                    timestamp: msg.timestamp,
                });
                if prompts.len() >= max_items {
                    break;
                }
            }

            if prompts.len() >= max_items {
                break;
            }
        }

        prompts.sort_by(|a, b| {
            b.updated_at
                .cmp(&a.updated_at)
                .then(b.message_index.cmp(&a.message_index))
        });
        Ok(prompts)
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

#[tauri::command]
pub async fn history_get_stats(
    source: Option<String>,
    project_key: Option<String>,
    range_days: Option<usize>,
) -> Result<HistoryStatsResponse, String> {
    tokio::task::spawn_blocking(move || {
        let range_days = range_days.unwrap_or(30).clamp(1, 180);
        let target_project = project_key
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let files = collect_session_files(source.as_deref());
        let end_day = day_start_utc(now_millis());
        let start_day = end_day - (range_days as i64 - 1) * DAY_MS;

        let mut total_sessions = 0usize;
        let mut total_messages = 0usize;
        let mut total_input_tokens = 0u64;
        let mut total_output_tokens = 0u64;
        let mut project_map: HashMap<String, HistoryStatsProjectItem> = HashMap::new();
        let mut model_map: HashMap<String, usize> = HashMap::new();
        let mut source_map: HashMap<String, HistoryStatsSourceItem> = HashMap::new();
        let mut day_map: BTreeMap<i64, DayStatsAggregate> = BTreeMap::new();
        let mut hourly_map: Vec<HourStatsAggregate> = vec![HourStatsAggregate::default(); 24];

        for file_ref in files {
            if let Some(project) = &target_project {
                if file_ref.project_key != *project {
                    continue;
                }
            }

            let computed = get_or_scan_session_computation(&file_ref);
            let summary = summary_from_computation(&file_ref, &computed);
            let day_start = day_start_utc(summary.updated_at);
            if day_start < start_day || day_start > end_day {
                continue;
            }

            total_sessions += 1;
            total_messages += summary.message_count;
            total_input_tokens = total_input_tokens.saturating_add(computed.stats.input_tokens);
            total_output_tokens = total_output_tokens.saturating_add(computed.stats.output_tokens);
            let hour = hour_of_day_utc(summary.updated_at);
            hourly_map[hour].sessions += 1;
            hourly_map[hour].messages += summary.message_count;

            let project_entry =
                project_map
                    .entry(summary.project_key.clone())
                    .or_insert(HistoryStatsProjectItem {
                        project_key: summary.project_key.clone(),
                        sessions: 0,
                        messages: 0,
                        input_tokens: 0,
                        output_tokens: 0,
                    });
            project_entry.sessions += 1;
            project_entry.messages += summary.message_count;
            project_entry.input_tokens = project_entry
                .input_tokens
                .saturating_add(computed.stats.input_tokens);
            project_entry.output_tokens = project_entry
                .output_tokens
                .saturating_add(computed.stats.output_tokens);

            let source_entry = source_map.entry(summary.source.clone()).or_insert(HistoryStatsSourceItem {
                source: summary.source.clone(),
                sessions: 0,
                messages: 0,
                input_tokens: 0,
                output_tokens: 0,
            });
            source_entry.sessions += 1;
            source_entry.messages += summary.message_count;
            source_entry.input_tokens = source_entry
                .input_tokens
                .saturating_add(computed.stats.input_tokens);
            source_entry.output_tokens = source_entry
                .output_tokens
                .saturating_add(computed.stats.output_tokens);

            let model_name = computed
                .stats
                .dominant_model
                .unwrap_or_else(|| "unknown".to_string());
            *model_map.entry(model_name).or_insert(0) += 1;

            let day_entry = day_map.entry(day_start).or_insert(DayStatsAggregate {
                sessions: 0,
                messages: 0,
                input_tokens: 0,
                output_tokens: 0,
                session_refs: Vec::new(),
            });
            day_entry.sessions += 1;
            day_entry.messages += summary.message_count;
            day_entry.input_tokens = day_entry
                .input_tokens
                .saturating_add(computed.stats.input_tokens);
            day_entry.output_tokens = day_entry
                .output_tokens
                .saturating_add(computed.stats.output_tokens);
            day_entry.session_refs.push(summary);
        }

        let mut project_ranking: Vec<HistoryStatsProjectItem> = project_map.into_values().collect();
        project_ranking.sort_by(|a, b| {
            b.sessions
                .cmp(&a.sessions)
                .then(b.messages.cmp(&a.messages))
                .then(a.project_key.cmp(&b.project_key))
        });

        let mut model_distribution: Vec<HistoryStatsModelItem> = model_map
            .into_iter()
            .map(|(model, sessions)| HistoryStatsModelItem {
                model,
                sessions,
                ratio: if total_sessions == 0 {
                    0.0
                } else {
                    sessions as f64 / total_sessions as f64
                },
            })
            .collect();
        model_distribution.sort_by(|a, b| b.sessions.cmp(&a.sessions).then(a.model.cmp(&b.model)));

        let mut source_distribution: Vec<HistoryStatsSourceItem> = source_map.into_values().collect();
        source_distribution.sort_by(|a, b| {
            b.sessions
                .cmp(&a.sessions)
                .then(b.messages.cmp(&a.messages))
                .then(a.source.cmp(&b.source))
        });

        let mut project_efficiency: Vec<HistoryStatsProjectEfficiencyItem> = project_ranking
            .iter()
            .map(|item| HistoryStatsProjectEfficiencyItem {
                project_key: item.project_key.clone(),
                sessions: item.sessions,
                messages: item.messages,
                input_tokens: item.input_tokens,
                output_tokens: item.output_tokens,
                avg_messages_per_session: if item.sessions == 0 {
                    0.0
                } else {
                    item.messages as f64 / item.sessions as f64
                },
            })
            .collect();
        project_efficiency.sort_by(|a, b| {
            b.sessions
                .cmp(&a.sessions)
                .then_with(|| b.avg_messages_per_session.total_cmp(&a.avg_messages_per_session))
                .then(a.project_key.cmp(&b.project_key))
        });

        let hourly_activity: Vec<HistoryStatsHourlyActivityItem> = hourly_map
            .iter()
            .enumerate()
            .map(|(hour, agg)| HistoryStatsHourlyActivityItem {
                hour: hour as u8,
                sessions: agg.sessions,
                messages: agg.messages,
            })
            .collect();

        let max_day_sessions = day_map.values().map(|item| item.sessions).max().unwrap_or(0);
        let mut heatmap = Vec::with_capacity(range_days);
        let mut daily_series = Vec::with_capacity(range_days);
        for day_idx in 0..range_days {
            let day_start = start_day + day_idx as i64 * DAY_MS;
            if let Some(mut day) = day_map.remove(&day_start) {
                day.session_refs.sort_by(|a, b| {
                    b.updated_at
                        .cmp(&a.updated_at)
                        .then(a.session_id.cmp(&b.session_id))
                });
                let level = calc_heat_level(day.sessions, max_day_sessions);
                heatmap.push(HistoryStatsHeatmapDay {
                    day_start_utc: day_start,
                    sessions: day.sessions,
                    messages: day.messages,
                    level,
                    session_refs: day.session_refs,
                });
                daily_series.push(HistoryStatsDailySeriesItem {
                    day_start_utc: day_start,
                    sessions: day.sessions,
                    messages: day.messages,
                    input_tokens: day.input_tokens,
                    output_tokens: day.output_tokens,
                });
            } else {
                heatmap.push(HistoryStatsHeatmapDay {
                    day_start_utc: day_start,
                    sessions: 0,
                    messages: 0,
                    level: 0,
                    session_refs: Vec::new(),
                });
                daily_series.push(HistoryStatsDailySeriesItem {
                    day_start_utc: day_start,
                    sessions: 0,
                    messages: 0,
                    input_tokens: 0,
                    output_tokens: 0,
                });
            }
        }

        Ok(HistoryStatsResponse {
            range_days,
            total_sessions,
            total_messages,
            total_input_tokens,
            total_output_tokens,
            project_ranking,
            model_distribution,
            heatmap,
            daily_series,
            source_distribution,
            project_efficiency,
            hourly_activity,
        })
    })
    .await
    .map_err(|e| format!("Task failed: {}", e))?
}

fn get_stats_cache() -> &'static Mutex<SessionStatsCache> {
    SESSION_STATS_CACHE.get_or_init(|| Mutex::new(SessionStatsCache::default()))
}

fn summary_from_computation(
    file_ref: &SessionFileRef,
    computed: &CachedSessionComputation,
) -> HistorySessionSummary {
    HistorySessionSummary {
        session_id: computed.session_id.clone(),
        source: file_ref.source.clone(),
        project_key: file_ref.project_key.clone(),
        title: computed.title.clone(),
        file_path: file_ref.path.to_string_lossy().to_string(),
        created_at: computed.created_at,
        updated_at: computed.updated_at,
        message_count: computed.message_count,
        branch: computed.branch.clone(),
        cwd: computed.cwd.clone(),
    }
}

/// 单次扫描：一次遍历同时提取 summary 字段 + token 统计（原 scan_session_summary +
/// scan_session_stats 分两次读文件，这里合并为一次，I/O 减半）。
fn scan_session_once(path: &Path, created_at: i64, updated_at: i64) -> CachedSessionComputation {
    let mut message_count = 0usize;
    let mut first_user_message: Option<String> = None;
    let mut first_message: Option<String> = None;
    let mut branch: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut input_tokens = 0u64;
    let mut output_tokens = 0u64;
    let mut model_hits: HashMap<String, usize> = HashMap::new();

    if let Ok(file) = File::open(path) {
        for line in BufReader::new(file).lines().map_while(Result::ok) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };

            if branch.is_none() {
                branch = extract_branch(&value);
            }
            if cwd.is_none() {
                cwd = extract_cwd(&value);
            }
            if let Some(msg) = parse_message(&value) {
                message_count += 1;
                if first_message.is_none() {
                    first_message = Some(msg.content.clone());
                }
                if first_user_message.is_none() && msg.role == "user" {
                    first_user_message = Some(msg.content);
                }
            }

            let (input, output) = extract_usage_tokens(&value);
            input_tokens = input_tokens.saturating_add(input);
            output_tokens = output_tokens.saturating_add(output);
            if let Some(model) = extract_model(&value) {
                *model_hits.entry(model).or_insert(0) += 1;
            }
        }
    }

    let dominant_model = model_hits
        .into_iter()
        .max_by(|(left_model, left_hits), (right_model, right_hits)| {
            left_hits
                .cmp(right_hits)
                .then_with(|| right_model.cmp(left_model))
        })
        .map(|(model, _)| model);

    let session_id = path
        .file_stem()
        .map(|v| v.to_string_lossy().to_string())
        .unwrap_or_else(|| "unknown-session".to_string());
    let title = first_user_message
        .or(first_message)
        .map(|text| excerpt(&text, 80))
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| session_id.clone());

    CachedSessionComputation {
        created_at,
        updated_at,
        session_id,
        title,
        message_count,
        branch,
        cwd,
        stats: SessionStatsScan {
            input_tokens,
            output_tokens,
            dominant_model,
        },
    }
}

fn get_or_scan_session_computation(file_ref: &SessionFileRef) -> CachedSessionComputation {
    let (created_at, updated_at, size) = file_fingerprint(&file_ref.path);
    let key = path_to_key(&file_ref.path);

    // 1) 内存缓存（本进程内热数据）
    if let Ok(cache) = get_stats_cache().lock() {
        if let Some(existing) = cache.entries.get(&key) {
            if existing.updated_at == updated_at {
                return existing.clone();
            }
        }
    }

    // 2) 持久化缓存（SQLite，跨进程/跨启动）：mtime+size 双校验命中则直接返回
    if let Some(db_computed) = cached_computation_from_db(&key, updated_at, size) {
        let computed = CachedSessionComputation {
            created_at,
            updated_at,
            session_id: file_ref
                .path
                .file_stem()
                .map(|v| v.to_string_lossy().to_string())
                .unwrap_or_else(|| "unknown-session".to_string()),
            ..db_computed
        };
        if let Ok(mut cache) = get_stats_cache().lock() {
            cache.entries.insert(key.clone(), computed.clone());
        }
        return computed;
    }

    // 3) 全量扫描（单次遍历），写回内存 + 持久化缓存
    let computed = scan_session_once(&file_ref.path, created_at, updated_at);
    if let Ok(mut cache) = get_stats_cache().lock() {
        cache.entries.insert(key.clone(), computed.clone());
    }
    write_computation_to_db(&key, updated_at, size, &computed);
    computed
}

fn build_session_summary(file_ref: &SessionFileRef) -> HistorySessionSummary {
    let computed = get_or_scan_session_computation(file_ref);
    summary_from_computation(file_ref, &computed)
}

fn build_session_detail(file_ref: &SessionFileRef) -> Result<HistorySessionDetail, String> {
    let (created_at, updated_at) = file_timestamps(&file_ref.path);
    let messages = read_session_messages(&file_ref.path)?;
    let message_count = messages.len();
    let mut first_user = None;
    let mut first_any = None;

    for msg in &messages {
        if first_any.is_none() && !msg.content.trim().is_empty() {
            first_any = Some(msg.content.clone());
        }
        if first_user.is_none() && msg.role == "user" && !msg.content.trim().is_empty() {
            first_user = Some(msg.content.clone());
        }
        if first_any.is_some() && first_user.is_some() {
            break;
        }
    }

    let branch = read_branch_hint(&file_ref.path);
    let cwd = read_cwd_hint(&file_ref.path);
    let session_id = file_ref
        .path
        .file_stem()
        .map(|v| v.to_string_lossy().to_string())
        .unwrap_or_else(|| "unknown-session".to_string());
    let title = first_user
        .or(first_any)
        .map(|text| excerpt(&text, 80))
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| session_id.clone());

    Ok(HistorySessionDetail {
        session_id,
        source: file_ref.source.clone(),
        project_key: file_ref.project_key.clone(),
        title,
        file_path: file_ref.path.to_string_lossy().to_string(),
        created_at,
        updated_at,
        message_count,
        branch,
        cwd,
        messages,
    })
}

fn collect_session_files(source_filter: Option<&str>) -> Vec<SessionFileRef> {
    let Some(home) = detect_home_dir() else {
        return Vec::new();
    };
    let mut files = Vec::new();
    let source_filter = source_filter.map(|v| v.to_lowercase());

    if source_filter
        .as_ref()
        .map(|v| v == "claude")
        .unwrap_or(true)
    {
        files.extend(collect_claude_session_files(&home));
    }
    if source_filter.as_ref().map(|v| v == "codex").unwrap_or(true) {
        files.extend(collect_codex_session_files(&home));
    }

    files
}

fn collect_claude_session_files(home: &Path) -> Vec<SessionFileRef> {
    let root = home.join(".claude").join("projects");
    if !root.exists() {
        return Vec::new();
    }

    let mut results = Vec::new();
    for entry in read_dir_entries(&root) {
        let path = entry.path();
        if path.is_dir() {
            let project_key = entry.file_name().to_string_lossy().to_string();
            let mut files = Vec::new();
            collect_files_recursive(&path, &mut files, &|file_path| is_jsonl(file_path));
            for file_path in files {
                // 跳过子代理转录（.../<session-id>/subagents/agent-*.jsonl）：
                // 它们不是可 resume 的会话，列进「近期对话」既点不开（claude --resume 找不到），
                // 又会在按更新时间排序时挤掉真实会话（2026-10-28）。
                if file_path
                    .components()
                    .any(|component| component.as_os_str() == "subagents")
                {
                    continue;
                }
                results.push(SessionFileRef {
                    source: "claude".to_string(),
                    project_key: project_key.clone(),
                    path: file_path,
                });
            }
        } else if is_jsonl(&path) {
            results.push(SessionFileRef {
                source: "claude".to_string(),
                project_key: "default".to_string(),
                path,
            });
        }
    }

    results
}

fn collect_codex_session_files(home: &Path) -> Vec<SessionFileRef> {
    let root = home.join(".codex").join("sessions");
    if !root.exists() {
        return Vec::new();
    }

    let mut files = Vec::new();
    collect_files_recursive(&root, &mut files, &|file_path| {
        if !is_jsonl(file_path) {
            return false;
        }
        let name = file_path
            .file_name()
            .map(|v| v.to_string_lossy().to_string())
            .unwrap_or_default();
        name.starts_with("rollout-")
    });

    files
        .into_iter()
        .map(|path| {
            let project_key = path
                .parent()
                .and_then(|parent| parent.strip_prefix(&root).ok())
                .map(path_to_key)
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| "sessions".to_string());
            SessionFileRef {
                source: "codex".to_string(),
                project_key,
                path,
            }
        })
        .collect()
}

fn collect_files_recursive(
    dir: &Path,
    output: &mut Vec<PathBuf>,
    predicate: &dyn Fn(&Path) -> bool,
) {
    for entry in read_dir_entries(dir) {
        let path = entry.path();
        if path.is_dir() {
            collect_files_recursive(&path, output, predicate);
        } else if predicate(&path) {
            output.push(path);
        }
    }
}

fn read_dir_entries(dir: &Path) -> Vec<fs::DirEntry> {
    match fs::read_dir(dir) {
        Ok(iter) => iter.filter_map(Result::ok).collect(),
        Err(_) => Vec::new(),
    }
}

fn is_jsonl(path: &Path) -> bool {
    path.extension()
        .map(|v| v.to_string_lossy().eq_ignore_ascii_case("jsonl"))
        .unwrap_or(false)
}

fn detect_home_dir() -> Option<PathBuf> {
    env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(PathBuf::from))
}

fn path_to_key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn read_branch_hint(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    for line in BufReader::new(file).lines().map_while(Result::ok).take(200) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(branch) = extract_branch(&value) {
            return Some(branch);
        }
    }
    None
}

fn read_cwd_hint(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    for line in BufReader::new(file).lines().map_while(Result::ok).take(200) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(cwd) = extract_cwd(&value) {
            return Some(cwd);
        }
    }
    None
}

fn read_session_messages(path: &Path) -> Result<Vec<HistoryMessage>, String> {
    let file = File::open(path).map_err(|err| err.to_string())?;
    let mut messages = Vec::new();

    for line in BufReader::new(file).lines().map_while(Result::ok) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(msg) = parse_message(&value) {
            messages.push(msg);
        }
    }

    Ok(messages)
}

fn extract_usage_tokens(value: &Value) -> (u64, u64) {
    let candidates = [
        Some(value),
        value.get("usage"),
        value.get("token_usage"),
        value.get("payload").and_then(|v| v.get("usage")),
        value.get("message").and_then(|v| v.get("usage")),
        value.get("response").and_then(|v| v.get("usage")),
    ];

    for candidate in candidates.into_iter().flatten() {
        let (input, output) = extract_usage_tokens_from_value(candidate);
        if input > 0 || output > 0 {
            return (input, output);
        }
    }
    (0, 0)
}

fn extract_usage_tokens_from_value(value: &Value) -> (u64, u64) {
    let Value::Object(map) = value else {
        return (0, 0);
    };

    let mut input = extract_u64_by_keys(
        map,
        &[
            "input_tokens",
            "inputTokens",
            "prompt_tokens",
            "promptTokens",
            "input_token_count",
            "inputTokenCount",
        ],
    )
    .unwrap_or(0);
    let output = extract_u64_by_keys(
        map,
        &[
            "output_tokens",
            "outputTokens",
            "completion_tokens",
            "completionTokens",
            "output_token_count",
            "outputTokenCount",
        ],
    )
    .unwrap_or(0);

    if input == 0 && output == 0 {
        if let Some(total) =
            extract_u64_by_keys(map, &["total_tokens", "totalTokens", "token_count"])
        {
            input = total;
        }
    }

    (input, output)
}

fn extract_u64_by_keys(
    map: &serde_json::Map<String, Value>,
    keys: &[&str],
) -> Option<u64> {
    keys.iter()
        .filter_map(|key| map.get(*key))
        .find_map(extract_positive_u64)
}

fn extract_positive_u64(value: &Value) -> Option<u64> {
    match value {
        Value::Null => None,
        Value::Bool(v) => Some(u64::from(*v)),
        Value::Number(v) => {
            if let Some(n) = v.as_u64() {
                return Some(n);
            }
            if let Some(n) = v.as_i64() {
                return (n >= 0).then_some(n as u64);
            }
            v.as_f64()
                .and_then(|n| (n.is_finite() && n >= 0.0).then_some(n as u64))
        }
        Value::String(v) => v.trim().parse::<u64>().ok(),
        _ => None,
    }
}

fn extract_model(value: &Value) -> Option<String> {
    let direct_candidates = [
        value.get("model").and_then(Value::as_str),
        value.get("model_name").and_then(Value::as_str),
        value.get("modelName").and_then(Value::as_str),
        value.get("model_slug").and_then(Value::as_str),
    ];
    for model in direct_candidates.into_iter().flatten() {
        let normalized = model.trim();
        if !normalized.is_empty() {
            return Some(normalized.to_string());
        }
    }

    let nested_candidates = [
        value.get("payload"),
        value.get("message"),
        value.get("response"),
        value.get("metadata"),
    ];
    for candidate in nested_candidates.into_iter().flatten() {
        let Some(model) = extract_model(candidate) else {
            continue;
        };
        if !model.trim().is_empty() {
            return Some(model);
        }
    }

    None
}

fn now_millis() -> i64 {
    system_time_to_millis(SystemTime::now())
}

fn day_start_utc(ts: i64) -> i64 {
    if ts <= 0 {
        return 0;
    }
    ts - (ts % DAY_MS)
}

fn hour_of_day_utc(ts: i64) -> usize {
    if ts <= 0 {
        return 0;
    }
    let normalized = ((ts % DAY_MS) + DAY_MS) % DAY_MS;
    (normalized / HOUR_MS) as usize
}

fn calc_heat_level(value: usize, max_value: usize) -> u8 {
    if value == 0 || max_value == 0 {
        return 0;
    }
    let ratio = value as f64 / max_value as f64;
    if ratio < 0.25 {
        1
    } else if ratio < 0.5 {
        2
    } else if ratio < 0.75 {
        3
    } else {
        4
    }
}

fn parse_message(value: &Value) -> Option<HistoryMessage> {
    if let Some(root_type) = value.get("type").and_then(Value::as_str) {
        if root_type == "response_item" {
            let payload = value.get("payload");
            let payload_type = payload
                .and_then(|v| v.get("type"))
                .and_then(Value::as_str)
                .unwrap_or_default();
            if payload_type == "message" {
                if let Some(payload_value) = payload {
                    return parse_message(payload_value);
                }
                return None;
            }

            if matches!(payload_type, "custom_tool_call" | "tool_call" | "function_call") {
                if let Some(payload_value) = payload {
                    if let Some(message) = parse_message(payload_value) {
                        if looks_like_patch(&message.content) {
                            return Some(message);
                        }
                    }
                }
            }
            return None;
        } else if root_type == "file-history-snapshot" {
            let content = extract_content(value)?;
            if !looks_like_patch(&content) {
                return None;
            }
            return Some(HistoryMessage {
                role: "tool".to_string(),
                content,
                timestamp: extract_timestamp(value),
            });
        } else if matches!(
            root_type,
            "event_msg"
                | "turn_context"
                | "session_meta"
                | "system"
                | "summary"
        ) {
            return None;
        }
    }

    if let Some(payload) = value.get("payload") {
        if let Some(message) = parse_message(payload) {
            return Some(message);
        }
    }

    let role = extract_role(value).unwrap_or_else(|| "assistant".to_string());
    let content = extract_content(value)?;
    if content.trim().is_empty() {
        return None;
    }
    let timestamp = extract_timestamp(value);

    Some(HistoryMessage {
        role,
        content,
        timestamp,
    })
}

fn extract_role(value: &Value) -> Option<String> {
    let candidates = [
        value.get("role").and_then(Value::as_str),
        value.get("type").and_then(Value::as_str),
        value
            .get("message")
            .and_then(|v| v.get("role"))
            .and_then(Value::as_str),
        value
            .get("author")
            .and_then(|v| v.get("role"))
            .and_then(Value::as_str),
    ];

    for role in candidates.into_iter().flatten() {
        let lower = role.to_lowercase();
        if lower.contains("user") {
            return Some("user".to_string());
        }
        if lower.contains("assistant") || lower == "model" {
            return Some("assistant".to_string());
        }
        if lower.contains("system") {
            return Some("system".to_string());
        }
        if lower.contains("tool") {
            return Some("tool".to_string());
        }
    }
    None
}

fn extract_content(value: &Value) -> Option<String> {
    let candidates = [
        value.get("content"),
        value.get("text"),
        value.get("prompt"),
        value.get("input"),
        value.get("output"),
        value.get("arguments"),
        value.get("message"),
    ];

    for candidate in candidates.into_iter().flatten() {
        if let Some(text) = extract_text_from_value(candidate) {
            let normalized = normalize_text(&text);
            if !normalized.is_empty() {
                return Some(normalized);
            }
        }
    }
    None
}

fn extract_text_from_value(value: &Value) -> Option<String> {
    match value {
        Value::Null => None,
        Value::Bool(v) => Some(v.to_string()),
        Value::Number(v) => Some(v.to_string()),
        Value::String(v) => Some(v.clone()),
        Value::Array(items) => {
            let parts: Vec<String> = items
                .iter()
                .filter_map(extract_text_from_value)
                .map(|v| normalize_text(&v))
                .filter(|v| !v.is_empty())
                .collect();
            if parts.is_empty() {
                None
            } else {
                Some(parts.join("\n"))
            }
        }
        Value::Object(map) => {
            let preferred_keys = [
                "text",
                "content",
                "prompt",
                "input_text",
                "output_text",
                "input",
                "output",
                "message",
                "arguments",
                "reasoning",
            ];
            for key in preferred_keys {
                if let Some(v) = map.get(key) {
                    if let Some(text) = extract_text_from_value(v) {
                        let normalized = normalize_text(&text);
                        if !normalized.is_empty() {
                            return Some(normalized);
                        }
                    }
                }
            }
            None
        }
    }
}

fn extract_timestamp(value: &Value) -> Option<String> {
    let candidates = [
        value.get("timestamp").and_then(Value::as_str),
        value.get("time").and_then(Value::as_str),
        value.get("created_at").and_then(Value::as_str),
        value.get("createdAt").and_then(Value::as_str),
        value
            .get("message")
            .and_then(|v| v.get("timestamp"))
            .and_then(Value::as_str),
    ];
    candidates
        .into_iter()
        .flatten()
        .next()
        .map(ToString::to_string)
}

fn extract_branch(value: &Value) -> Option<String> {
    let candidates = [
        value.get("branch").and_then(Value::as_str),
        value.get("git_branch").and_then(Value::as_str),
        value.get("gitBranch").and_then(Value::as_str),
        value
            .get("context")
            .and_then(|v| v.get("branch"))
            .and_then(Value::as_str),
    ];
    candidates
        .into_iter()
        .flatten()
        .find(|v| !v.trim().is_empty())
        .map(ToString::to_string)
}

/// 提取会话的工作目录 cwd。
/// - Codex：`session_meta` 类型的 payload.cwd
/// - Claude：顶层 `cwd` 字段，或 `context` 下的 `cwd`
fn extract_cwd(value: &Value) -> Option<String> {
    let candidates = [
        // Codex: {"type":"session_meta","payload":{"cwd":"..."}}
        value
            .get("payload")
            .and_then(|v| v.get("cwd"))
            .and_then(Value::as_str),
        // 顶层 cwd
        value.get("cwd").and_then(Value::as_str),
        // context.cwd
        value
            .get("context")
            .and_then(|v| v.get("cwd"))
            .and_then(Value::as_str),
    ];
    candidates
        .into_iter()
        .flatten()
        .find(|v| !v.trim().is_empty())
        .map(ToString::to_string)
}

fn normalize_text(text: &str) -> String {
    text.replace('\u{0000}', "").trim().to_string()
}

fn looks_like_patch(text: &str) -> bool {
    text.contains("*** Begin Patch")
        || text.contains("diff --git ")
        || (text.contains("@@") && (text.contains("+++ ") || text.contains("--- ")))
}

fn excerpt(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    let mut out = String::new();
    for (idx, ch) in trimmed.chars().enumerate() {
        if idx >= max_chars {
            out.push_str("...");
            return out;
        }
        out.push(ch);
    }
    out
}

fn file_timestamps(path: &Path) -> (i64, i64) {
    let metadata = fs::metadata(path).ok();
    let updated_at = metadata
        .as_ref()
        .and_then(|m| m.modified().ok())
        .map(system_time_to_millis)
        .unwrap_or(0);
    let created_at = metadata
        .as_ref()
        .and_then(|m| m.created().ok())
        .map(system_time_to_millis)
        .unwrap_or(updated_at);
    (created_at, updated_at)
}

fn system_time_to_millis(time: SystemTime) -> i64 {
    time.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}
