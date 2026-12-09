//! Git 安全提交与推送管线（公私隔离前置历史预检、暂存区扫描与 origin 推送）。

use ignore::gitignore::{Gitignore, GitignoreBuilder};
use std::path::Path;
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use crate::config::{strip_verbatim_prefix, ServerConfig};
use crate::services::log_bus::LogBus;
use crate::services::pack_apply;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub struct GitPushOptions<'a> {
    pub run_gen_first: bool,
    pub commit_msg: &'a str,
}

// --- 纯函数与路径解析辅助 ---

/// 根据上游分支与远端引用状态构造待推送历史扫描的 `git log` 参数（含 `--diff-filter=d` 放行清理删除、`-m` 合并展开与 `-z` NUL 分隔）
pub fn build_unpushed_log_args(has_upstream: bool, has_any_remote_ref: bool) -> Vec<&'static str> {
    if has_upstream {
        vec![
            "-c",
            "core.quotepath=false",
            "log",
            "@{u}..HEAD",
            "--name-only",
            "--diff-filter=d",
            "--pretty=format:",
            "-m",
            "-z",
        ]
    } else if has_any_remote_ref {
        vec![
            "-c",
            "core.quotepath=false",
            "log",
            "HEAD",
            "--not",
            "--remotes",
            "--name-only",
            "--diff-filter=d",
            "--pretty=format:",
            "-m",
            "-z",
        ]
    } else {
        vec![
            "-c",
            "core.quotepath=false",
            "log",
            "HEAD",
            "--name-only",
            "--diff-filter=d",
            "--pretty=format:",
            "-m",
            "-z",
        ]
    }
}

/// 解析 `git ... -z` 的 NUL 分隔路径输出并规范化为正斜杠相对路径
pub fn parse_nul_git_paths(stdout: &[u8]) -> Vec<String> {
    String::from_utf8_lossy(stdout)
        .split('\0')
        .map(|s| s.trim_matches(|c| c == '\n' || c == '\r'))
        .filter(|s| !s.is_empty())
        .map(|s| s.replace('\\', "/"))
        .collect()
}

/// 基于硬底线与 `.gitignore` 并集筛出所有禁止推送的私有路径（排序并去重）
pub fn find_private_push_violations(paths: &[String], gi: Option<&Gitignore>) -> Vec<String> {
    let mut violations: Vec<String> = paths
        .iter()
        .filter(|p| pack_apply::is_private_push_path_with_gitignore(p, gi))
        .cloned()
        .collect();
    violations.sort();
    violations.dedup();
    violations
}

// --- Git 进程执行与隐私门禁 ---

fn log_info(logs: Option<&LogBus>, msg: impl Into<String>) {
    let s = msg.into();
    if let Some(bus) = logs {
        bus.info(s);
    } else {
        println!("{}", s);
    }
}

fn git_cmd(root: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.env("GIT_TERMINAL_PROMPT", "0").current_dir(root);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

fn git_reset_staging(root: &Path) {
    let _ = git_cmd(root).arg("reset").status();
}

fn git_has_head(root: &Path) -> bool {
    git_cmd(root)
        .args(["rev-parse", "--verify", "--quiet", "HEAD"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn load_push_gitignore(cfg: &ServerConfig) -> Result<Gitignore, String> {
    if !cfg.gitignore_file.is_file() {
        return Err("[git] 缺少 .gitignore，已取消推送".to_string());
    }
    let mut gi_builder = GitignoreBuilder::new(&cfg.repo_root);
    if let Some(err) = gi_builder.add(&cfg.gitignore_file) {
        return Err(format!("[git] 解析 .gitignore 失败，已取消推送: {}", err));
    }
    gi_builder
        .build()
        .map_err(|e| format!("[git] 构建 .gitignore 规则失败，已取消推送: {}", e))
}

fn check_unpushed_history_clean(
    root: &Path,
    push_gi: &Gitignore,
    logs: Option<&LogBus>,
    log_fallback_mode: bool,
) -> Result<(), String> {
    if !git_has_head(root) {
        return Ok(());
    }

    let has_upstream = git_cmd(root)
        .args(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);

    let has_any_remote_ref = if has_upstream {
        true
    } else {
        git_cmd(root)
            .args(["for-each-ref", "--format=%(refname)", "refs/remotes/"])
            .output()
            .map(|o| {
                o.status.success() && !String::from_utf8_lossy(&o.stdout).trim().is_empty()
            })
            .unwrap_or(false)
    };

    if !has_upstream && log_fallback_mode {
        if has_any_remote_ref {
            log_info(
                logs,
                "[git] 当前分支无上游分支，改为检查未推送提交 (HEAD --not --remotes)",
            );
        } else {
            log_info(logs, "[git] 未检测到远端分支引用，检查当前分支全部提交历史");
        }
    }

    let log_args = build_unpushed_log_args(has_upstream, has_any_remote_ref);
    let out = git_cmd(root)
        .args(&log_args)
        .output()
        .map_err(|e| format!("[git] 启动待推送提交检查失败，已取消推送: {}", e))?;
    if !out.status.success() {
        return Err(format!(
            "[git] 检查待推送提交历史失败，已取消推送: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }

    let paths = parse_nul_git_paths(&out.stdout);
    let violations = find_private_push_violations(&paths, Some(push_gi));
    if !violations.is_empty() {
        return Err(format!(
            "[git] 待推送提交历史包含私有文件，已取消推送:\n  {}",
            violations.join("\n  ")
        ));
    }
    Ok(())
}

// --- 核心提交推送编排 ---

pub fn execute_git_push<FGen>(
    cfg: &ServerConfig,
    opts: GitPushOptions<'_>,
    logs: Option<&LogBus>,
    mut on_gen_done: FGen,
) -> Result<(), String>
where
    FGen: FnMut(),
{
    if opts.run_gen_first {
        log_info(logs, "[gen+push] 步骤 1/2: 构建站点");
        crate::builder::run_gen_with_logger(cfg, logs)
            .map_err(|e| format!("[gen+push] 构建失败，已取消推送: {}", e))?;
        log_info(logs, "[gen+push] 步骤 2/2: 执行 Git 提交与推送");
        on_gen_done();
    } else {
        log_info(logs, "[push] 开始执行 Git 提交与推送");
        log_info(logs, "[push] 执行推送前隐私检查");
        crate::builder::generator::verify_public_outputs_clean(cfg, logs)
            .map_err(|e| format!("[push] {}", e))?;
    }

    let root = strip_verbatim_prefix(&cfg.repo_root);
    let push_gi = load_push_gitignore(cfg)?;

    // 触碰暂存区前先扫描现有待推提交历史，避免历史提交夹带私有文件
    check_unpushed_history_clean(&root, &push_gi, logs, true)?;

    let add_out = git_cmd(&root)
        .args(["add", "-A"])
        .output()
        .map_err(|e| format!("[git] 启动 git add 失败: {}", e))?;
    if !add_out.status.success() {
        return Err(format!(
            "[git] git add 失败: {}",
            String::from_utf8_lossy(&add_out.stderr).trim()
        ));
    }

    let staged_out = git_cmd(&root)
        .args([
            "-c",
            "core.quotepath=false",
            "diff",
            "--cached",
            "--name-only",
            "--diff-filter=d",
            "-z",
        ])
        .output()
        .map_err(|e| format!("[git] 启动暂存区隐私检查失败，已取消推送: {}", e))?;
    if !staged_out.status.success() {
        return Err(format!(
            "[git] 暂存区隐私检查失败，已取消推送: {}",
            String::from_utf8_lossy(&staged_out.stderr).trim()
        ));
    }

    let staged_paths = parse_nul_git_paths(&staged_out.stdout);
    let staged_violations = find_private_push_violations(&staged_paths, Some(&push_gi));
    if !staged_violations.is_empty() {
        git_reset_staging(&root);
        return Err(format!(
            "[git] 暂存区包含私有文件，已撤销暂存并取消推送:\n  {}",
            staged_violations.join("\n  ")
        ));
    }

    let diff_status = git_cmd(&root)
        .args(["diff", "--cached", "--quiet"])
        .status()
        .map_err(|e| format!("[git] 启动 git diff 失败: {}", e))?;

    match diff_status.code() {
        Some(0) => {
            log_info(logs, "[git] 暂存区无改动，跳过 commit，继续推送检查");
        }
        Some(1) => {
            let cmt_out = git_cmd(&root)
                .args(["commit", "-m", opts.commit_msg])
                .output()
                .map_err(|e| format!("[git] 启动 git commit 失败: {}", e))?;
            if !cmt_out.status.success() {
                let out_s = String::from_utf8_lossy(&cmt_out.stdout).trim().to_string();
                let err_s = String::from_utf8_lossy(&cmt_out.stderr).trim().to_string();
                return Err(format!("[git] git commit 失败: {} {}", out_s, err_s));
            }
        }
        code => {
            return Err(format!(
                "[git] git diff --cached 检查异常 (exit={:?})",
                code
            ));
        }
    }

    // 推送 origin 前终检待推提交历史（双保险覆盖刚生成的新提交）
    check_unpushed_history_clean(&root, &push_gi, logs, false)?;

    let push_out = git_cmd(&root)
        .arg("push")
        .output()
        .map_err(|e| format!("[git] 启动 git push 失败: {}", e))?;
    if !push_out.status.success() {
        return Err(format!(
            "[git] git push 失败: {}",
            String::from_utf8_lossy(&push_out.stderr).trim()
        ));
    }

    log_info(logs, format!("[git] 推送成功: {}", opts.commit_msg));
    Ok(())
}
