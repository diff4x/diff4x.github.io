//! 本地文件监听器：监控 html/ 目录并在 VS Code 保存后广播重载当前页。

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use std::sync::mpsc;
use std::sync::Arc;
use tokio::sync::broadcast;

use crate::config::ServerConfig;
use crate::services::log_bus::LogBus;

/// 启动文件监听器：监控 html/ 目录，VS Code 落盘保存后实时广播文件名，驱动浏览器自动重载当前页。
pub fn spawn_asset_watcher(
    cfg: ServerConfig,
    logs: Arc<LogBus>,
    html_change_tx: broadcast::Sender<String>,
) {
    std::thread::Builder::new()
        .name("swamp-watcher".to_string())
        .spawn(move || {
            if !cfg.html_dir.is_dir() {
                return;
            }
            let (tx, rx) = mpsc::channel::<notify::Result<Event>>();
            let mut watcher = match RecommendedWatcher::new(tx, Config::default()) {
                Ok(w) => w,
                Err(e) => {
                    logs.warn(format!("[watcher] 初始化文件监听失败: {}", e));
                    return;
                }
            };
            if let Err(e) = watcher.watch(&cfg.html_dir, RecursiveMode::NonRecursive) {
                logs.warn(format!("[watcher] 监听 html 目录失败: {}", e));
                return;
            }
            logs.info("[watcher] 已启动文件监听: html 自动刷新");

            let canonical_html_dir =
                std::fs::canonicalize(&cfg.html_dir).unwrap_or_else(|_| cfg.html_dir.clone());

            while let Ok(ev) = rx.recv() {
                match ev {
                    Ok(event) => {
                        if !matches!(event.kind, EventKind::Modify(_) | EventKind::Create(_)) {
                            continue;
                        }
                        for p in event.paths {
                            if !p.is_file() {
                                continue;
                            }
                            let is_html = p
                                .extension()
                                .and_then(|e| e.to_str())
                                .map(|s| s.eq_ignore_ascii_case("html"))
                                .unwrap_or(false);
                            if !is_html {
                                continue;
                            }
                            let canon_p = std::fs::canonicalize(&p).unwrap_or_else(|_| p.clone());
                            if canon_p.starts_with(&canonical_html_dir) {
                                if let Some(stem) = canon_p.file_stem().and_then(|s| s.to_str()) {
                                    let _ = html_change_tx.send(stem.to_lowercase());
                                }
                            }
                        }
                    }
                    Err(e) => {
                        logs.warn(format!("[watcher] 监听事件异常: {}", e));
                    }
                }
            }
        })
        .ok();
}
