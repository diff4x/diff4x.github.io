//! 本地写盘 API：原子覆写已有双语 HTML 页面与书签增删改。

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

static TMP_SEQ: AtomicU64 = AtomicU64::new(1);

use crate::builder::html_utils::update_bookmark;
use crate::security::{validate_title, AppState};

#[derive(Deserialize)]
pub struct PutHtmlReq {
    pub title: String,
    pub html: String,
}

#[derive(Deserialize)]
pub struct BookmarkReq {
    pub block: String,
    #[serde(default)]
    pub title: String,
    pub href: String,
}

pub fn write_bytes_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = target
        .parent()
        .ok_or_else(|| "目标路径缺少父目录".to_string())?;
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "非法文件名".to_string())?;

    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!("{}.{}.{}.swamp.tmp", file_name, std::process::id(), seq);
    let tmp_path = parent.join(tmp_name);

    std::fs::write(&tmp_path, bytes).map_err(|e| format!("写入临时文件失败: {}", e))?;

    let mut last_err = None;
    for delay_ms in [0u64, 25, 60, 120, 200] {
        if delay_ms > 0 {
            std::thread::sleep(Duration::from_millis(delay_ms));
        }
        match std::fs::rename(&tmp_path, target) {
            Ok(()) => return Ok(()),
            Err(e) => {
                let retryable = e.kind() == std::io::ErrorKind::PermissionDenied
                    || matches!(e.raw_os_error(), Some(5) | Some(32));
                last_err = Some(e);
                if !retryable {
                    break;
                }
            }
        }
    }
    let _ = std::fs::remove_file(&tmp_path);
    Err(format!(
        "原子替换目标文件失败: {}",
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

pub fn write_atomic(target: &Path, content: &str, with_bom: bool) -> Result<(), String> {
    if !with_bom {
        return write_bytes_atomic(target, content.as_bytes());
    }
    let mut bytes = Vec::with_capacity(content.len() + 3);
    bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    bytes.extend_from_slice(content.as_bytes());
    write_bytes_atomic(target, &bytes)
}

fn err_resp(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "ok": false, "error": msg.into() }))).into_response()
}

/// 判定 HTML 文档是否为双语对照页（缩小 PUT /__api/files/html 写接口影响面）
pub(crate) fn is_bilingual_html_doc(html: &str) -> bool {
    let lower = html.to_ascii_lowercase();
    lower.contains("bilingual.js")
        && (lower.contains("id=\"zhtext\"") || lower.contains("id='zhtext'"))
}

pub async fn put_html(
    State(state): State<Arc<AppState>>,
    Json(req): Json<PutHtmlReq>,
) -> Response {
    let _busy = state.runtime.begin_op();
    let title = req.title.trim().to_string();
    if !validate_title(&title) {
        return err_resp(StatusCode::BAD_REQUEST, "非法页面标题");
    }
    if req.html.trim().is_empty() {
        return err_resp(StatusCode::BAD_REQUEST, "HTML 内容为空，已拒绝写入");
    }
    if !is_bilingual_html_doc(&req.html) {
        return err_resp(StatusCode::BAD_REQUEST, "仅允许通过此接口保存双语对照页");
    }

    let html_dir = state.config.html_dir.clone();
    let title_bg = title.clone();
    let html = req.html;
    let res = tokio::task::spawn_blocking(move || -> Result<(), (StatusCode, String)> {
        let candidate = html_dir.join(format!("{}.html", title_bg));
        let target = match std::fs::canonicalize(&candidate) {
            Ok(p) if p.is_file() && p.starts_with(&html_dir) => p,
            _ => return Err((StatusCode::NOT_FOUND, "目标 HTML 页面不存在".to_string())),
        };
        let existing_raw = std::fs::read_to_string(&target).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("读取原页面失败: {}", e),
            )
        })?;
        if !is_bilingual_html_doc(&existing_raw) {
            return Err((
                StatusCode::FORBIDDEN,
                "目标文件不是双语对照页，已拒绝覆写".to_string(),
            ));
        }
        write_atomic(&target, &html, true).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))
    })
    .await;

    match res {
        Ok(Ok(())) => {
            state.logs.info(format!("[api] 已保存双语页: {}.html", title));
            Json(json!({ "ok": true })).into_response()
        }
        Ok(Err((code, msg))) => err_resp(code, msg),
        Err(e) => err_resp(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("保存任务异常中止: {}", e),
        ),
    }
}

pub async fn post_bookmark(
    State(state): State<Arc<AppState>>,
    Json(req): Json<BookmarkReq>,
) -> Response {
    let _busy = state.runtime.begin_op();
    let cfg = state.config.clone();
    let block = req.block;
    let title = req.title;
    let href = req.href;
    let block_log = block.clone();
    let href_log = href.clone();
    let res =
        tokio::task::spawn_blocking(move || update_bookmark(&cfg, &block, &title, &href)).await;

    match res {
        Ok(Ok(())) => {
            state
                .logs
                .info(format!("[api] 已更新书签: block={} href={}", block_log, href_log));
            Json(json!({ "ok": true })).into_response()
        }
        Ok(Err(e)) => err_resp(StatusCode::BAD_REQUEST, e),
        Err(e) => err_resp(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("书签更新任务异常中止: {}", e),
        ),
    }
}
