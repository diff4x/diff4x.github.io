//! 站点构建编排入口与单飞构建锁（GEN_LOCK）。

pub mod generator;
pub mod html_utils;
pub mod synonyms;

use sha2::{Digest, Sha256};
use std::sync::{Mutex, TryLockError};
use std::time::Instant;

use crate::config::ServerConfig;
use crate::services::log_bus::LogBus;

static GEN_LOCK: Mutex<()> = Mutex::new(());

pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut s = String::with_capacity(64);
    for b in digest {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

pub(crate) fn log_info(logs: Option<&LogBus>, msg: impl Into<String>) {
    let s = msg.into();
    if let Some(bus) = logs {
        bus.info(s);
    } else {
        println!("{}", s);
    }
}

pub(crate) fn log_warn(logs: Option<&LogBus>, msg: impl Into<String>) {
    let s = msg.into();
    if let Some(bus) = logs {
        bus.warn(s);
    } else {
        println!("{}", s);
    }
}

/// 全量构建管线：`swamp gen`
pub fn run_gen(cfg: &ServerConfig) -> Result<(), String> {
    run_gen_with_options(cfg, None, false)
}

/// 带日志总线的单飞全量构建管线（GUI / HTTP API 调用）
pub fn run_gen_with_logger(cfg: &ServerConfig, logs: Option<&LogBus>) -> Result<(), String> {
    run_gen_with_options(cfg, logs, false)
}

/// 支持强制重建同义词的单飞全量构建管线（避免先单独扫描再 gen 的双重全库扫描）
pub fn run_gen_with_options(
    cfg: &ServerConfig,
    logs: Option<&LogBus>,
    force_synonyms: bool,
) -> Result<(), String> {
    let _lock = match GEN_LOCK.try_lock() {
        Ok(g) => g,
        Err(TryLockError::Poisoned(p)) => p.into_inner(),
        Err(TryLockError::WouldBlock) => {
            return Err("构建任务正在运行，请等待完成后重试".to_string());
        }
    };

    let t0 = Instant::now();
    log_info(logs, "[gen] 开始构建站点");

    generator::run_with_options(cfg, logs, force_synonyms)?;

    log_info(
        logs,
        format!(
            "[gen] 构建完成，耗时 {:.2}s",
            t0.elapsed().as_secs_f64()
        ),
    );
    Ok(())
}
