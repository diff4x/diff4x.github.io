//! AI 协作源码打包（ZIP + 分卷 Markdown）、补丁安全分级回填、快照回滚与 Downloads/backup 清理。

use chrono::Local;
use ignore::gitignore::GitignoreBuilder;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

static DIFF_PREVIEW_SEQ: AtomicU64 = AtomicU64::new(1);
use walkdir::WalkDir;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use crate::api_files::{write_atomic, write_bytes_atomic};
use crate::config::{strip_verbatim_prefix, ServerConfig};
use crate::security::{is_short_name_segment, is_windows_reserved_device_name};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub const MAX_APPLY_ZIP_BYTES: usize = 64 * 1024 * 1024;
const MAX_APPLY_ENTRY_BYTES: u64 = 64 * 1024 * 1024;
const MAX_APPLY_TOTAL_BYTES: u64 = 256 * 1024 * 1024;

pub fn diff_preview_base_dir() -> PathBuf {
    strip_verbatim_prefix(&std::env::temp_dir().join("swamp_diff_preview"))
}

pub fn is_safe_rollback_rel(rel: &str) -> bool {
    let norm = rel.replace('\\', "/").trim_start_matches('/').to_string();
    !norm.is_empty() && !is_hard_private_rel(&norm)
}

/// 校验待写入/删除目标的真实磁盘路径严格位于仓库根目录内，拒绝符号链接跳出或指向私密禁区
pub(crate) fn verify_target_within_repo(repo_root: &Path, target_full: &Path) -> Result<(), String> {
    if target_full
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("安全拦截：目标路径包含父目录穿越段".to_string());
    }
    let canon_root = fs::canonicalize(repo_root)
        .map_err(|e| format!("无法规范化仓库根目录: {}", e))?;

    let rel_under_root = target_full
        .strip_prefix(repo_root)
        .or_else(|_| target_full.strip_prefix(&canon_root))
        .ok();
    if let Some(rel_path) = rel_under_root {
        let mut walk = repo_root.to_path_buf();
        for comp in rel_path.components() {
            walk.push(comp);
            match fs::symlink_metadata(&walk) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err("安全拦截：目标路径包含符号链接，拒绝写入或删除".to_string());
                    }
                }
                Err(_) => break,
            }
        }
    }

    let mut cur = target_full;
    let existing = loop {
        if fs::symlink_metadata(cur).is_ok() {
            break cur;
        }
        match cur.parent() {
            Some(p) if !p.as_os_str().is_empty() => cur = p,
            _ => return Err("安全拦截：目标路径无有效祖先目录".to_string()),
        }
    };

    let canon_existing = fs::canonicalize(existing)
        .map_err(|e| format!("无法规范化目标路径: {}", e))?;
    if !canon_existing.starts_with(&canon_root) {
        return Err("安全拦截：目标真实路径越出仓库根目录".to_string());
    }
    if let Ok(rel_canon) = canon_existing.strip_prefix(&canon_root) {
        let rel_str = rel_canon.to_string_lossy().replace('\\', "/");
        if !rel_str.is_empty() && is_hard_private_rel(&rel_str) {
            return Err(format!("安全拦截：目标真实路径落入受保护目录 {}", rel_str));
        }
    }
    Ok(())
}

/// 原子抢占唯一的回滚备份目录名（`ai_apply_<stamp>`，同秒冲突自动递增 `_1`、`_2`...）
pub(crate) fn allocate_unique_backup_dir(
    backup_root: &Path,
    stamp: &str,
) -> Result<(String, PathBuf), String> {
    fs::create_dir_all(backup_root).map_err(|e| format!("创建回滚备份根目录失败: {}", e))?;
    for seq in 0u32..1000 {
        let name = if seq == 0 {
            format!("ai_apply_{}", stamp)
        } else {
            format!("ai_apply_{}_{}", stamp, seq)
        };
        let dir = backup_root.join(&name);
        match fs::create_dir(&dir) {
            Ok(()) => return Ok((name, dir)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("创建回滚备份目录失败: {}", e)),
        }
    }
    Err("创建唯一回滚备份目录失败：同秒目录名冲突过多".to_string())
}

const DEFAULT_HIDDEN_DIRS: &[&str] = &[
    "gallery",
    "video",
    "audio",
    "ebook",
    "html",
    "src/third",
    "src/wasm",
    "src/js/data",
    "_build/temp",
    "_build/woff2_split",
];

const ALWAYS_SHOW_FILES: &[&str] = &[
    "src/third/pdfjs/web/viewer.mjs",
    "src/third/bibi/presets/default.js",
    "_build/swamp.toml",
    "_build/swamp-server/build.bat",
];

const HARD_BLOCKED_PREFIXES: &[&str] = &[
    ".git/",
    ".vscode/",
    "_build/privy/",
    "_build/temp/",
    "_build/secrets/",
    "_build/backup/",
    "node_modules/",
    "_build/swamp-server/target/",
];

#[derive(Serialize, Clone, Debug)]
pub struct PackFileItem {
    pub rel: String,
    pub size: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PackMode {
    ZipOnly,
    MdOnly,
    ZipAndMd,
}

#[derive(Serialize, Clone, Debug)]
pub struct PackZipResult {
    pub zip_name: Option<String>,
    pub zip_path: Option<String>,
    pub packed_count: usize,
    pub skipped_count: usize,
    pub zip_size: u64,
    pub md_dir: Option<String>,
    pub md_files: Vec<String>,
    pub md_skipped_binary: usize,
}

#[derive(Serialize, Clone, Debug)]
pub struct ApplyEntryInfo {
    pub rel: String,
    pub size: u64,
    pub exists: bool,
    pub blocked: bool,
    pub is_secret: bool,
    pub is_dangerous: bool,
    pub is_site_code: bool,
    pub is_skip_doc: bool,
    pub default_checked: bool,
    pub status: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct ApplyResult {
    pub overwritten: usize,
    pub created: usize,
    pub backup_name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ApplyManifest {
    #[serde(rename = "appliedAt")]
    pub applied_at: String,
    #[serde(rename = "sourceZip")]
    pub source_zip: String,
    pub overwritten: Vec<String>,
    pub created: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct BackupInfo {
    pub name: String,
    pub applied_at: String,
    pub overwritten_count: usize,
    pub created_count: usize,
}

#[derive(Serialize, Clone, Debug)]
pub struct BackupTreeItem {
    pub rel: String,
    pub size: u64,
    pub is_dir: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct DownloadTreeItem {
    pub rel: String,
    pub size: u64,
    pub is_dir: bool,
    pub is_zip: bool,
    pub child_count: usize,
}

pub fn is_hard_private_rel(rel: &str) -> bool {
    let low = rel.to_ascii_lowercase();
    if low == ".git" || low == ".vscode" {
        return true;
    }
    for pfx in HARD_BLOCKED_PREFIXES {
        if low.starts_with(pfx) {
            return true;
        }
    }
    if low.starts_with("html/__") && low.ends_with(".html") {
        return true;
    }
    if low.starts_with("src/js/data/shadow") {
        return true;
    }
    if low.ends_with("/cilin.txt") || low == "cilin.txt" || low == "protocol.key"
        || low.ends_with("/protocol.key")
        || low == "credentials.json"
        || low.ends_with("/credentials.json")
        || low == "tokens.json"
        || low.ends_with("/tokens.json")
        || low == "streetview_credentials.json"
        || low.ends_with("/streetview_credentials.json")
        || low == "streetview_tokens.json"
        || low.ends_with("/streetview_tokens.json")
    {
        return true;
    }
    false
}

/// 判定路径是否属于推送前隐私防线的通用底线（个人自定义私密目录由 `.gitignore` 并集机制拦截）
pub fn is_private_push_path(rel: &str) -> bool {
    let norm = rel.replace('\\', "/");
    let low = norm.trim_start_matches('/').to_ascii_lowercase();
    // cilin.txt 为公开只读基础词林（仅禁止 AI 打包/补丁覆写，不属私密推送禁区）
    if low == "_build/swamp-server/assets/cilin.txt" {
        return false;
    }
    is_hard_private_rel(&low)
        || low.starts_with("html/__")
        || low.starts_with("src/js/data/shadow")
        || low.starts_with("_build/privy/")
        || low.starts_with("_build/temp/")
        || low == "gallery/diary"
        || low.starts_with("gallery/diary/")
}

/// 推送前隐私判定并集：硬编码底线 + 仓库 `.gitignore` 规则，避免后续新增忽略目录逃逸推送门禁
pub fn is_private_push_path_with_gitignore(
    rel: &str,
    gi: Option<&ignore::gitignore::Gitignore>,
) -> bool {
    if is_private_push_path(rel) {
        return true;
    }
    if let Some(g) = gi {
        let norm = rel.replace('\\', "/");
        let trimmed = norm.trim_start_matches('/');
        if !trimmed.is_empty()
            && g.matched_path_or_any_parents(Path::new(trimmed), false)
                .is_ignore()
        {
            return true;
        }
    }
    false
}

/// 判定补丁条目是否属于构建期/配置期会被执行或影响隐私防线的高危文件
pub fn is_build_or_exec_rel(rel: &str) -> bool {
    let low = rel.replace('\\', "/").to_ascii_lowercase();
    if low.split('/').any(|seg| seg == ".cargo") {
        return true;
    }
    let fname = low.rsplit('/').next().unwrap_or(low.as_str());
    if matches!(
        fname,
        ".gitignore"
            | ".gitattributes"
            | ".gitmodules"
            | "cargo.toml"
            | "cargo.lock"
            | "build.rs"
            | "build.bat"
            | "rust-toolchain"
            | "rust-toolchain.toml"
    ) {
        return true;
    }
    if low == "_build/swamp.toml" || low.starts_with(".github/") {
        return true;
    }
    let ext = Path::new(fname)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    matches!(
        ext,
        "rs"
            | "bat"
            | "cmd"
            | "ps1"
            | "exe"
            | "dll"
            | "msi"
            | "vbs"
            | "vbe"
            | "scr"
            | "lnk"
            | "hta"
            | "wsf"
            | "py"
            | "sh"
    )
}

/// 判定补丁条目是否属于与本地写接口同源的站点前端代码或页面（默认不勾选，需查看 Diff 后回填）
pub fn is_site_code_rel(rel: &str) -> bool {
    let low = rel.replace('\\', "/").trim_start_matches('/').to_ascii_lowercase();
    if is_build_or_exec_rel(&low) {
        return false;
    }
    if low == "index.html" || low == "sw.js" {
        return true;
    }
    if low.starts_with("src/tpl/") || low.starts_with("src/wasm/") || low.starts_with("html/") {
        return true;
    }
    let fname = low.rsplit('/').next().unwrap_or(low.as_str());
    let ext = Path::new(fname)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    matches!(ext, "js" | "mjs" | "cjs" | "wasm" | "html" | "htm")
}

/// 判定补丁条目是否需要 Diff 审阅门禁（构建配置或同源站点代码）
pub fn requires_diff_review_rel(rel: &str) -> bool {
    is_build_or_exec_rel(rel) || is_site_code_rel(rel)
}

pub(crate) fn is_default_excluded_pack_file(rel: &str) -> bool {
    static EX_RE: OnceLock<Regex> = OnceLock::new();
    let re = EX_RE.get_or_init(|| {
        Regex::new(r"(?i)^(src/js/(?:core-list|synonyms|pinyinData)\.js|src/js/data/shadow.*|html/__.*\.html|.*\.map|.*\.exe|.*\.dll|.*\.jar|.*\.wasm|.*\.zip|.*\.png|.*\.jpg|.*\.jpeg|.*\.webp|.*\.gif|.*\.mp3|.*\.mp4|.*\.mkv|.*\.pdf|.*\.epub|.*\.woff2?)$").unwrap()
    });
    re.is_match(rel)
}

pub fn resolve_safe_target(repo_root: &Path, raw_entry: &str) -> Option<(String, PathBuf)> {
    let clean = raw_entry.replace('\\', "/").trim().to_string();
    if clean.is_empty() || clean.starts_with('/') || clean.len() > 1024 {
        return None;
    }
    if clean.len() >= 2 && clean.as_bytes()[1] == b':' {
        return None;
    }
    if clean
        .chars()
        .any(|c| (c as u32) <= 0x1F || (c as u32) == 0x7F || ":*?\"<>|".contains(c))
    {
        return None;
    }
    let mut full = repo_root.to_path_buf();
    let mut segs = Vec::new();
    for seg in clean.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return None;
        }
        if seg.ends_with('.') || seg.ends_with(' ') {
            return None;
        }
        if is_short_name_segment(seg) || is_windows_reserved_device_name(seg) {
            return None;
        }
        full.push(seg);
        segs.push(seg);
    }
    if !full.starts_with(repo_root) {
        return None;
    }
    Some((segs.join("/"), full))
}

pub fn load_presets_json(cfg: &ServerConfig) -> Value {
    let (skip_re, presets) = crate::config::read_pack_presets(cfg);
    json!({
        "version": 1,
        "skipApplyDocRegex": skip_re,
        "presets": presets
    })
}

pub fn list_pack_files(cfg: &ServerConfig, include_more_dirs: bool) -> Result<Vec<PackFileItem>, String> {
    let gi = if cfg.gitignore_file.is_file() {
        let mut gi_builder = GitignoreBuilder::new(&cfg.repo_root);
        if let Some(err) = gi_builder.add(&cfg.gitignore_file) {
            return Err(format!("解析 .gitignore 失败，为防隐私泄露已拒绝列出打包文件: {}", err));
        }
        Some(
            gi_builder
                .build()
                .map_err(|e| format!("编译 .gitignore 规则失败，已拒绝列出打包文件: {}", e))?,
        )
    } else {
        None
    };

    let always_set: HashSet<&str> = ALWAYS_SHOW_FILES.iter().copied().collect();
    let mut items = Vec::new();

    let walker = WalkDir::new(&cfg.repo_root).into_iter().filter_entry(|e| {
        if e.path() == cfg.repo_root {
            return true;
        }
        let Ok(rel_p) = e.path().strip_prefix(&cfg.repo_root) else {
            return false;
        };
        let rel = rel_p.to_string_lossy().replace('\\', "/");
        if e.file_type().is_dir() {
            let rel_slash = format!("{}/", rel);
            if is_hard_private_rel(&rel_slash) {
                return false;
            }
            if !include_more_dirs {
                for hd in DEFAULT_HIDDEN_DIRS {
                    if rel.eq_ignore_ascii_case(hd) {
                        let has_white = ALWAYS_SHOW_FILES
                            .iter()
                            .any(|wf| wf.to_ascii_lowercase().starts_with(&rel_slash.to_ascii_lowercase()));
                        if !has_white {
                            return false;
                        }
                    }
                }
            }
        }
        true
    });

    for entry in walker.filter_map(|e| e.ok()) {
        if !entry.file_type().is_file() {
            continue;
        }
        let Ok(rel_p) = entry.path().strip_prefix(&cfg.repo_root) else {
            continue;
        };
        let rel = rel_p.to_string_lossy().replace('\\', "/");
        if is_hard_private_rel(&rel) {
            continue;
        }

        if let Some(ref g) = gi {
            if g.matched_path_or_any_parents(Path::new(&rel), false).is_ignore() {
                continue;
            }
        }

        let in_always = always_set.contains(rel.as_str());
        if !include_more_dirs && !in_always {
            let low = rel.to_ascii_lowercase();
            let in_hidden = DEFAULT_HIDDEN_DIRS
                .iter()
                .any(|hd| low.starts_with(&format!("{}/", hd)));
            if in_hidden || is_default_excluded_pack_file(&rel) {
                continue;
            }
        }

        let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
        items.push(PackFileItem { rel, size });
    }

    items.sort_by(|a, b| a.rel.cmp(&b.rel));
    Ok(items)
}

pub fn list_git_modified(cfg: &ServerConfig) -> Vec<String> {
    let repo_dir = strip_verbatim_prefix(&cfg.repo_root);
    let mut cmd = Command::new("git");
    cmd.args(["-c", "core.quotepath=false", "status", "--porcelain", "-uall"])
        .env("GIT_TERMINAL_PROMPT", "0")
        .current_dir(&repo_dir);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let Ok(out) = cmd.output() else {
        return Vec::new();
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let mut list = Vec::new();
    for line in text.lines() {
        if line.len() < 4 {
            continue;
        }
        let status = &line[..2];
        if status.contains('D') {
            continue;
        }
        let mut p = line[3..].trim();
        if let Some((_, rhs)) = p.split_once(" -> ") {
            p = rhs.trim();
        }
        let clean = p.trim_matches('"').replace('\\', "/");
        if clean.is_empty() || is_hard_private_rel(&clean) {
            continue;
        }
        if let Some((rel, full)) = resolve_safe_target(&cfg.repo_root, &clean) {
            if full.is_file() {
                list.push(rel);
            }
        }
    }
    list.sort();
    list.dedup();
    list
}

pub fn format_bytes(b: u64) -> String {
    if b < 1024 {
        format!("{} B", b)
    } else if b < 1024 * 1024 {
        format!("{:.1} KB", b as f64 / 1024.0)
    } else {
        format!("{:.2} MB", b as f64 / (1024.0 * 1024.0))
    }
}

fn markdown_lang_for_rel(rel: &str) -> &'static str {
    let fname = rel.rsplit('/').next().unwrap_or(rel);
    if fname.eq_ignore_ascii_case(".gitignore") {
        return "gitignore";
    }
    let ext = Path::new(fname)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "rs" => "rust",
        "js" | "mjs" | "cjs" => "javascript",
        "ts" | "tsx" => "typescript",
        "jsx" => "jsx",
        "html" | "htm" => "html",
        "css" => "css",
        "json" => "json",
        "toml" => "toml",
        "md" | "markdown" => "markdown",
        "bat" | "cmd" => "bat",
        "ps1" => "powershell",
        "sh" => "bash",
        "py" => "python",
        "yml" | "yaml" => "yaml",
        "xml" | "svg" => "xml",
        "sql" => "sql",
        "c" | "h" => "c",
        "cpp" | "cc" | "hpp" => "cpp",
        "java" => "java",
        "txt" | "properties" | "ini" | "cfg" | "ftl" | "lock" => "text",
        _ => "",
    }
}

pub fn safe_markdown_fence(content: &str) -> String {
    let mut max_run = 0usize;
    let mut cur = 0usize;
    for b in content.bytes() {
        if b == b'`' {
            cur += 1;
            if cur > max_run {
                max_run = cur;
            }
        } else {
            cur = 0;
        }
    }
    "`".repeat(max_run.max(2) + 1)
}

struct MdChunkUnit {
    index_line: String,
    body_block: String,
}

fn format_md_file_block(
    archive_name: &str,
    rel: &str,
    orig_size: u64,
    total_lines: usize,
    chunk_label: Option<(usize, usize, usize, usize)>,
    text: &str,
) -> MdChunkUnit {
    let lang = markdown_lang_for_rel(rel);
    let fence = safe_markdown_fence(text);
    let needs_nl = !text.is_empty() && !text.ends_with('\n');

    let (title_suffix, index_suffix, line_desc) = match chunk_label {
        Some((ci, ct, start_ln, end_ln)) => (
            format!(" (Chunk {}/{}, Lines {}-{})", ci, ct, start_ln, end_ln),
            format!(", Chunk {}/{}, Lines {}-{}", ci, ct, start_ln, end_ln),
            format!("{} (showing lines {}-{})", total_lines, start_ln, end_ln),
        ),
        None => (String::new(), String::new(), total_lines.to_string()),
    };

    let index_line = format!(
        "- `{}` :: `{}` ({}, {} lines{})\n",
        archive_name,
        rel,
        format_bytes(orig_size),
        total_lines,
        index_suffix
    );

    let mut body = String::with_capacity(text.len() + 256);
    body.push_str("\n---\n\n## File: `");
    body.push_str(rel);
    body.push('`');
    body.push_str(&title_suffix);
    body.push_str("\n\n- **Archive:** `");
    body.push_str(archive_name);
    body.push_str("`\n- **Relative Path:** `");
    body.push_str(rel);
    body.push_str("`\n- **Size:** ");
    body.push_str(&orig_size.to_string());
    body.push_str(" bytes (");
    body.push_str(&format_bytes(orig_size));
    body.push_str(") | **Lines:** ");
    body.push_str(&line_desc);
    body.push_str("\n\n");
    body.push_str(&fence);
    body.push_str(lang);
    body.push('\n');
    body.push_str(text);
    if needs_nl {
        body.push('\n');
    }
    body.push_str(&fence);
    body.push('\n');

    MdChunkUnit {
        index_line,
        body_block: body,
    }
}

/// 将已打包条目按单文件字节上限拼接为多份 AI 友好的 Markdown 上下文分卷（纯函数，便于自检）
pub fn render_markdown_bundle_parts(
    archive_name: &str,
    entries: &[(String, Vec<u8>)],
    max_md_bytes: usize,
) -> (Vec<String>, usize) {
    let limit = max_md_bytes.max(10 * 1024);
    let generated_at = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

    let mut units: Vec<MdChunkUnit> = Vec::new();
    let mut skipped_binary: Vec<(String, u64)> = Vec::new();
    let mut text_file_count = 0usize;

    let part_header_reserve: usize = 900;
    let max_chunk_body = limit.saturating_sub(part_header_reserve + 512).max(4096);

    for (rel, bytes) in entries {
        let size = bytes.len() as u64;
        if bytes.contains(&0) {
            skipped_binary.push((rel.clone(), size));
            continue;
        }
        let Ok(raw_str) = std::str::from_utf8(bytes) else {
            skipped_binary.push((rel.clone(), size));
            continue;
        };
        text_file_count += 1;
        let clean = raw_str.strip_prefix('\u{FEFF}').unwrap_or(raw_str);
        let total_lines = clean.lines().count();

        let single = format_md_file_block(archive_name, rel, size, total_lines, None, clean);
        if single.index_line.len() + single.body_block.len() + part_header_reserve <= limit {
            units.push(single);
            continue;
        }

        // 单文件自身超过单 MD 上限时，按行边界切分为多个完整合法代码块，严格遵守体积上限
        let mut raw_chunks: Vec<(usize, usize, String)> = Vec::new();
        let mut cur_buf = String::new();
        let mut start_ln = 1usize;
        let mut cur_ln = 0usize;

        for line in clean.split_inclusive('\n') {
            cur_ln += 1;
            if !cur_buf.is_empty() && cur_buf.len() + line.len() > max_chunk_body {
                raw_chunks.push((start_ln, cur_ln - 1, std::mem::take(&mut cur_buf)));
                start_ln = cur_ln;
            }
            cur_buf.push_str(line);
        }
        if !cur_buf.is_empty() || raw_chunks.is_empty() {
            raw_chunks.push((start_ln, cur_ln.max(start_ln), cur_buf));
        }

        let ct = raw_chunks.len();
        for (idx, (sln, eln, chunk_text)) in raw_chunks.into_iter().enumerate() {
            units.push(format_md_file_block(
                archive_name,
                rel,
                size,
                total_lines,
                Some((idx + 1, ct, sln, eln)),
                &chunk_text,
            ));
        }
    }

    let skipped_section = if skipped_binary.is_empty() {
        String::new()
    } else {
        let mut s = format!("\n## Skipped / Binary Files ({})\n\n", skipped_binary.len());
        for (rel, sz) in &skipped_binary {
            s.push_str(&format!(
                "- `{}` :: `{}` ({}, Binary / Non-UTF8)\n",
                archive_name,
                rel,
                format_bytes(*sz)
            ));
        }
        s
    };

    let mut grouped: Vec<Vec<MdChunkUnit>> = Vec::new();
    let mut cur_group: Vec<MdChunkUnit> = Vec::new();
    let mut cur_est = part_header_reserve + skipped_section.len();

    for u in units {
        let add_len = u.index_line.len() + u.body_block.len();
        if !cur_group.is_empty() && cur_est + add_len > limit {
            grouped.push(std::mem::take(&mut cur_group));
            cur_est = part_header_reserve;
        }
        cur_est += add_len;
        cur_group.push(u);
    }
    if !cur_group.is_empty() || grouped.is_empty() {
        grouped.push(cur_group);
    }

    let total_parts = grouped.len();
    let mut out_parts = Vec::with_capacity(total_parts);

    for (idx, group) in grouped.into_iter().enumerate() {
        let part_no = idx + 1;
        let mut doc = String::new();
        doc.push_str(&format!(
            "# Codebase Context Bundle (Part {} of {})\n\n",
            part_no, total_parts
        ));
        doc.push_str("> Structured source bundle for AI code audit and analysis.\n");
        doc.push_str("> Relative paths are normalized with forward slashes (/) and scoped by archive name.\n\n");
        doc.push_str(&format!("- **Generated:** {}\n", generated_at));
        doc.push_str(&format!("- **Part:** {} / {}\n", part_no, total_parts));
        doc.push_str(&format!("- **Source Archives:** `{}`\n", archive_name));
        doc.push_str(&format!(
            "- **Entries in This Part:** {} (Total text files: {})\n\n",
            group.len(),
            text_file_count
        ));
        doc.push_str("## File Index (This Part)\n\n");
        for u in &group {
            doc.push_str(&u.index_line);
        }
        if part_no == 1 && !skipped_section.is_empty() {
            doc.push_str(&skipped_section);
        }
        for u in &group {
            doc.push_str(&u.body_block);
        }
        out_parts.push(doc);
    }

    (out_parts, skipped_binary.len())
}

/// 收集待打包条目：强制复核硬私密禁区、仓库内真实路径边界（防符号链接越界）及 .gitignore 忽略规则
pub(crate) fn collect_pack_entries(
    cfg: &ServerConfig,
    rel_paths: &[String],
) -> Result<(Vec<(String, Vec<u8>)>, usize), String> {
    let gi = if cfg.gitignore_file.is_file() {
        let mut gi_builder = GitignoreBuilder::new(&cfg.repo_root);
        if let Some(err) = gi_builder.add(&cfg.gitignore_file) {
            return Err(format!("解析 .gitignore 失败，为防隐私泄露已拒绝打包: {}", err));
        }
        Some(
            gi_builder
                .build()
                .map_err(|e| format!("编译 .gitignore 规则失败，已拒绝打包: {}", e))?,
        )
    } else {
        None
    };

    let mut sorted: Vec<String> = rel_paths.to_vec();
    sorted.sort();
    sorted.dedup();

    let mut skipped_count = 0usize;
    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    for rel in &sorted {
        let Some((clean_rel, full)) = resolve_safe_target(&cfg.repo_root, rel) else {
            skipped_count += 1;
            continue;
        };
        if is_hard_private_rel(&clean_rel) || !full.is_file() {
            skipped_count += 1;
            continue;
        }
        if verify_target_within_repo(&cfg.repo_root, &full).is_err() {
            skipped_count += 1;
            continue;
        }
        if let Some(ref g) = gi {
            if g.matched_path_or_any_parents(Path::new(&clean_rel), false)
                .is_ignore()
            {
                skipped_count += 1;
                continue;
            }
        }
        let bytes = fs::read(&full).map_err(|e| format!("读取 {} 失败: {}", clean_rel, e))?;
        entries.push((clean_rel, bytes));
    }

    Ok((entries, skipped_count))
}

pub fn create_pack_zip_with_options(
    cfg: &ServerConfig,
    rel_paths: &[String],
    mode: PackMode,
    max_md_kb: usize,
) -> Result<PackZipResult, String> {
    if rel_paths.is_empty() {
        return Err("请至少勾选一个文件".to_string());
    }
    let out_dir = resolve_downloads_dir()
        .ok_or_else(|| "未找到系统下载目录 (Downloads)，无法输出打包文件".to_string())?;

    let (entries, skipped_count) = collect_pack_entries(cfg, rel_paths)?;

    let packed_count = entries.len();
    if packed_count == 0 {
        return Err("没有可打包的有效文件".to_string());
    }

    let stamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
    let write_zip = matches!(mode, PackMode::ZipOnly | PackMode::ZipAndMd);
    let write_md = matches!(mode, PackMode::MdOnly | PackMode::ZipAndMd);

    let mut zip_name_out: Option<String> = None;
    let mut zip_path_out: Option<String> = None;
    let mut zip_size = 0u64;

    if write_zip {
        let file_name = format!("ai_pack_{}.zip", stamp);
        let zip_path = out_dir.join(&file_name);
        {
            let file = File::create(&zip_path).map_err(|e| format!("创建 ZIP 失败: {}", e))?;
            let mut writer = ZipWriter::new(file);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
            for (clean_rel, bytes) in &entries {
                writer
                    .start_file(clean_rel, opts)
                    .map_err(|e| format!("写入 ZIP 条目失败: {}", e))?;
                writer
                    .write_all(bytes)
                    .map_err(|e| format!("写出 ZIP 数据失败: {}", e))?;
            }
            writer.finish().map_err(|e| format!("关闭 ZIP 失败: {}", e))?;
        }
        zip_size = fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);
        zip_path_out = Some(strip_verbatim_prefix(&zip_path).to_string_lossy().into_owned());
        zip_name_out = Some(file_name);
    }

    let mut md_dir_out: Option<String> = None;
    let mut md_files: Vec<String> = Vec::new();
    let mut md_skipped_binary = 0usize;

    if write_md {
        let source_label = zip_name_out
            .clone()
            .unwrap_or_else(|| format!("ai_pack_{}_md", stamp));
        let max_bytes = max_md_kb.clamp(10, 51200) * 1024;
        let (parts, bin_cnt) = render_markdown_bundle_parts(&source_label, &entries, max_bytes);
        md_skipped_binary = bin_cnt;

        let md_dir = out_dir.join(format!("ai_pack_{}_md", stamp));
        fs::create_dir_all(&md_dir).map_err(|e| format!("创建 MD 拼接输出目录失败: {}", e))?;
        for (idx, part_content) in parts.iter().enumerate() {
            let md_name = format!("markdown_part{}.md", idx + 1);
            write_atomic(&md_dir.join(&md_name), part_content, false)?;
            md_files.push(md_name);
        }
        md_dir_out = Some(strip_verbatim_prefix(&md_dir).to_string_lossy().into_owned());
    }

    Ok(PackZipResult {
        zip_name: zip_name_out,
        zip_path: zip_path_out,
        packed_count,
        skipped_count,
        zip_size,
        md_dir: md_dir_out,
        md_files,
        md_skipped_binary,
    })
}

/// 检测补丁 ZIP 中是否存在重复或仅大小写不同的条目，防止 Windows 覆盖歧义与绕过 Diff 审阅
pub(crate) fn find_zip_case_collision(
    repo_root: &Path,
    zip_bytes: &[u8],
) -> Result<Option<String>, String> {
    let mut archive =
        ZipArchive::new(Cursor::new(zip_bytes)).map_err(|e| format!("无效的 ZIP 文件: {}", e))?;
    let mut seen_lower: HashSet<String> = HashSet::new();
    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 ZIP 条目失败: {}", e))?;
        let raw_name = entry.name();
        if raw_name.is_empty() || raw_name.ends_with('/') || raw_name.ends_with('\\') {
            continue;
        }
        let key = match resolve_safe_target(repo_root, raw_name) {
            Some((rel, _)) => rel,
            None => raw_name.replace('\\', "/").trim().to_string(),
        };
        if !seen_lower.insert(key.to_ascii_lowercase()) {
            return Ok(Some(key));
        }
    }
    Ok(None)
}

pub fn inspect_apply_zip(cfg: &ServerConfig, zip_bytes: &[u8]) -> Result<Vec<ApplyEntryInfo>, String> {
    if zip_bytes.len() > MAX_APPLY_ZIP_BYTES {
        return Err(format!(
            "补丁 ZIP 体积超过 {} MB 上限，已拒绝加载",
            MAX_APPLY_ZIP_BYTES / (1024 * 1024)
        ));
    }
    if let Some(dup) = find_zip_case_collision(&cfg.repo_root, zip_bytes)? {
        return Err(format!("补丁包包含重复或大小写冲突的条目，已拒绝加载: {}", dup));
    }
    let presets = load_presets_json(cfg);
    let skip_re_str = presets
        .get("skipApplyDocRegex")
        .and_then(|v| v.as_str())
        .unwrap_or(r"^(APPLY_AND_VERIFY|UPGRADE_.*|PATCH_NOTES|README_PATCH)\.md$");
    let skip_re = Regex::new(&format!("(?i){}", skip_re_str)).ok();

    let mut archive =
        ZipArchive::new(Cursor::new(zip_bytes)).map_err(|e| format!("无效的 ZIP 文件: {}", e))?;
    let mut entries = Vec::new();

    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 ZIP 条目失败: {}", e))?;
        let raw_name = entry.name().to_string();
        if raw_name.is_empty() || raw_name.ends_with('/') || raw_name.ends_with('\\') {
            continue;
        }

        let Some((rel, full)) = resolve_safe_target(&cfg.repo_root, &raw_name) else {
            entries.push(ApplyEntryInfo {
                rel: raw_name,
                size: entry.size(),
                exists: false,
                blocked: true,
                is_secret: false,
                is_dangerous: false,
                is_site_code: false,
                is_skip_doc: false,
                default_checked: false,
                status: "blocked".to_string(),
            });
            continue;
        };

        let is_hard_priv = is_hard_private_rel(&rel);
        if is_hard_priv || entry.size() > MAX_APPLY_ENTRY_BYTES {
            entries.push(ApplyEntryInfo {
                rel,
                size: entry.size(),
                exists: false,
                blocked: true,
                is_secret: is_hard_priv,
                is_dangerous: false,
                is_site_code: false,
                is_skip_doc: false,
                default_checked: false,
                status: "blocked".to_string(),
            });
            continue;
        }

        let exists = full.is_file();
        let is_dangerous = is_build_or_exec_rel(&rel);
        let is_site_code = !is_dangerous && is_site_code_rel(&rel);
        let is_skip_doc = !rel.contains('/')
            && skip_re.as_ref().map(|r| r.is_match(&rel)).unwrap_or(false);
        let default_checked = !is_dangerous && !is_site_code && !is_skip_doc;
        let status = if is_dangerous {
            "exec_risk"
        } else if is_site_code {
            "site_code"
        } else if is_skip_doc {
            "skip_doc"
        } else if exists {
            "overwrite"
        } else {
            "new"
        };

        entries.push(ApplyEntryInfo {
            rel,
            size: entry.size(),
            exists,
            blocked: false,
            is_secret: false,
            is_dangerous,
            is_site_code,
            is_skip_doc,
            default_checked,
            status: status.to_string(),
        });
    }

    entries.sort_by(|a, b| a.rel.cmp(&b.rel));
    Ok(entries)
}

fn write_bytes_with_encoding_guard(
    target_full: &Path,
    raw_bytes: &[u8],
    fix_win_encoding: bool,
) -> Result<(), String> {
    if let Some(parent) = target_full.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建目标目录失败: {}", e))?;
    }

    let ext = target_full
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    let mut owned: Vec<u8> = Vec::new();
    let final_bytes: &[u8] = if fix_win_encoding && matches!(ext.as_str(), "bat" | "cmd" | "ps1") {
        let stripped = if raw_bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            &raw_bytes[3..]
        } else {
            raw_bytes
        };
        let text = String::from_utf8_lossy(stripped)
            .replace("\r\n", "\n")
            .replace('\r', "\n")
            .replace('\n', "\r\n");
        if ext == "ps1" {
            owned.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
        }
        owned.extend_from_slice(text.as_bytes());
        &owned
    } else {
        raw_bytes
    };

    write_bytes_atomic(target_full, final_bytes)
}

struct ManifestGuard {
    backup_dir: Option<PathBuf>,
    source_zip: String,
    overwritten: Vec<String>,
    created: Vec<String>,
    written: bool,
}

impl ManifestGuard {
    fn flush(&mut self) -> Result<(), String> {
        if self.written {
            return Ok(());
        }
        let Some(ref bdir) = self.backup_dir else {
            self.written = true;
            return Ok(());
        };
        if self.overwritten.is_empty() && self.created.is_empty() {
            self.written = true;
            return Ok(());
        }
        let manifest = ApplyManifest {
            applied_at: Local::now().format("%Y-%m-%d %H:%M:%S").to_string(),
            source_zip: self.source_zip.clone(),
            overwritten: self.overwritten.clone(),
            created: self.created.clone(),
        };
        let mf_json = serde_json::to_string_pretty(&manifest)
            .map_err(|e| format!("序列化回滚清单失败: {}", e))?;
        write_atomic(&bdir.join("_manifest.json"), &mf_json, false)?;
        self.written = true;
        Ok(())
    }
}

impl Drop for ManifestGuard {
    fn drop(&mut self) {
        if !self.written {
            let _ = self.flush();
        }
    }
}

/// 回填补丁 ZIP 至仓库；当 `reviewed_rels` 为 `Some(set)` 时，服务层强制校验全部构建配置与站点代码均已完成 Diff 审阅
pub fn execute_apply_zip(
    cfg: &ServerConfig,
    source_name: &str,
    zip_bytes: &[u8],
    selected_rels: &[String],
    auto_backup: bool,
    fix_win_encoding: bool,
    reviewed_rels: Option<&HashSet<String>>,
) -> Result<ApplyResult, String> {
    let selected: HashSet<String> = selected_rels
        .iter()
        .map(|s| s.replace('\\', "/").trim().to_string())
        .collect();
    if selected.is_empty() {
        return Err("未选中任何回填条目".to_string());
    }
    if zip_bytes.len() > MAX_APPLY_ZIP_BYTES {
        return Err(format!(
            "补丁 ZIP 体积超过 {} MB 上限，已中止回填",
            MAX_APPLY_ZIP_BYTES / (1024 * 1024)
        ));
    }
    if let Some(dup) = find_zip_case_collision(&cfg.repo_root, zip_bytes)? {
        return Err(format!("补丁包包含重复或大小写冲突的条目，已中止回填: {}", dup));
    }

    // 服务层复核：严格模式下，构建配置与同源站点代码必须出现在已审阅清单中
    if let Some(reviewed) = reviewed_rels {
        let mut unreviewed: Vec<String> = selected
            .iter()
            .filter(|rel| requires_diff_review_rel(rel) && !reviewed.contains(*rel))
            .cloned()
            .collect();
        if !unreviewed.is_empty() {
            unreviewed.sort();
            return Err(format!(
                "安全拦截：以下 {} 个构建配置/站点代码条目尚未审阅 Diff，拒绝写入:\n  {}",
                unreviewed.len(),
                unreviewed.join("\n  ")
            ));
        }
    }

    let mut archive =
        ZipArchive::new(Cursor::new(zip_bytes)).map_err(|e| format!("解析 ZIP 失败: {}", e))?;

    // 第一遍：先全量解压校验（私密禁区 / 单文件上限 / 总解压上限），全部通过前绝不改动磁盘
    let mut staged_items: Vec<(String, PathBuf, Vec<u8>)> = Vec::new();
    let mut seen_lower: HashSet<String> = HashSet::new();
    let mut total_extracted: u64 = 0;

    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 ZIP 条目失败: {}", e))?;
        let raw_name = entry.name().to_string();
        if raw_name.is_empty() || raw_name.ends_with('/') || raw_name.ends_with('\\') {
            continue;
        }
        let Some((rel, full)) = resolve_safe_target(&cfg.repo_root, &raw_name) else {
            continue;
        };
        if !selected.contains(&rel) {
            continue;
        }
        if is_hard_private_rel(&rel) {
            return Err(format!("安全策略禁止补丁写入私密或受保护路径: {}", rel));
        }
        verify_target_within_repo(&cfg.repo_root, &full)?;
        let low = rel.to_ascii_lowercase();
        if !seen_lower.insert(low) {
            continue;
        }

        let mut buf = Vec::new();
        entry
            .take(MAX_APPLY_ENTRY_BYTES + 1)
            .read_to_end(&mut buf)
            .map_err(|e| format!("解压 {} 失败: {}", rel, e))?;
        if buf.len() as u64 > MAX_APPLY_ENTRY_BYTES {
            return Err(format!(
                "条目 {} 解压后超过单文件安全上限 ({} MB)，已中止回填（未改动任何文件）",
                rel,
                MAX_APPLY_ENTRY_BYTES / (1024 * 1024)
            ));
        }
        total_extracted = total_extracted.saturating_add(buf.len() as u64);
        if total_extracted > MAX_APPLY_TOTAL_BYTES {
            return Err(format!(
                "本次回填累计解压体积超过安全上限 ({} MB)，已中止回填（未改动任何文件）",
                MAX_APPLY_TOTAL_BYTES / (1024 * 1024)
            ));
        }
        staged_items.push((rel, full, buf));
    }

    if staged_items.is_empty() {
        return Err("补丁包中未匹配到任何可回填的有效条目".to_string());
    }

    let mut backup_name = String::new();
    let mut backup_dir: Option<PathBuf> = None;
    if auto_backup {
        let stamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
        let (unique_name, dir) = allocate_unique_backup_dir(&cfg.backup_dir, &stamp)?;
        backup_name = unique_name;
        backup_dir = Some(dir);
    }

    // 第二遍：受 ManifestGuard 保护逐个备份与原子落盘，即使中途出错也会自动写出 _manifest.json 保证可回滚
    let mut guard = ManifestGuard {
        backup_dir: backup_dir.clone(),
        source_zip: source_name.to_string(),
        overwritten: Vec::new(),
        created: Vec::new(),
        written: false,
    };

    for (rel, full, buf) in &staged_items {
        let exists = full.is_file();
        if exists {
            if let Some(ref bdir) = backup_dir {
                let mut bak_path = bdir.clone();
                for seg in rel.split('/') {
                    bak_path.push(seg);
                }
                if let Some(bp) = bak_path.parent() {
                    fs::create_dir_all(bp).map_err(|e| format!("创建备份父目录失败: {}", e))?;
                }
                fs::copy(full, &bak_path).map_err(|e| format!("备份 {} 失败: {}", rel, e))?;
            }
            write_bytes_with_encoding_guard(full, buf, fix_win_encoding)?;
            guard.overwritten.push(rel.clone());
        } else {
            write_bytes_with_encoding_guard(full, buf, fix_win_encoding)?;
            guard.created.push(rel.clone());
        }
    }

    guard.flush()?;

    Ok(ApplyResult {
        overwritten: guard.overwritten.len(),
        created: guard.created.len(),
        backup_name,
    })
}

pub fn resolve_downloads_dir() -> Option<PathBuf> {
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let p = PathBuf::from(profile).join("Downloads");
        if p.is_dir() {
            return Some(p);
        }
    }
    if let Some(home) = std::env::var_os("HOME") {
        let p = PathBuf::from(home).join("Downloads");
        if p.is_dir() {
            return Some(p);
        }
    }
    None
}

/// 扫描用户 Downloads 目录顶层条目：.zip 置顶且按修改时间倒序排列，便于直接挑选最新补丁或勾选清理
pub fn list_downloads_items() -> (Option<PathBuf>, Vec<DownloadTreeItem>) {
    let Some(dl_dir) = resolve_downloads_dir() else {
        return (None, Vec::new());
    };
    let Ok(rd) = fs::read_dir(&dl_dir) else {
        return (Some(dl_dir), Vec::new());
    };

    let mut rows: Vec<(bool, std::time::SystemTime, DownloadTreeItem)> = Vec::new();
    for ent in rd.filter_map(|e| e.ok()) {
        let name = ent.file_name().to_string_lossy().to_string();
        if name.is_empty() || name.eq_ignore_ascii_case("desktop.ini") {
            continue;
        }
        let path = ent.path();
        let Ok(meta) = ent.metadata() else {
            continue;
        };
        let is_dir = meta.is_dir();
        let is_zip = !is_dir
            && path
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.eq_ignore_ascii_case("zip"))
                .unwrap_or(false);
        let size = if is_dir { 0 } else { meta.len() };
        let child_count = if is_dir {
            fs::read_dir(&path).map(|r| r.count()).unwrap_or(0)
        } else {
            0
        };
        let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        rows.push((
            is_zip,
            mtime,
            DownloadTreeItem {
                rel: name,
                size,
                is_dir,
                is_zip,
                child_count,
            },
        ));
    }

    rows.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| a.2.rel.cmp(&b.2.rel))
    });

    let items = rows.into_iter().map(|(_, _, it)| it).collect();
    (Some(dl_dir), items)
}

/// 安全清理 Downloads 目录中勾选的顶层文件或文件夹（拒绝路径穿越与符号链接越界）
pub fn delete_downloads_items(rel_names: &[String]) -> Result<(usize, usize, u64), String> {
    if rel_names.is_empty() {
        return Err("未勾选任何待清理条目".to_string());
    }
    let dl_dir = resolve_downloads_dir().ok_or_else(|| "未找到用户 Downloads 目录".to_string())?;
    let canon_dl = fs::canonicalize(&dl_dir)
        .map_err(|e| format!("无法规范化 Downloads 目录: {}", e))?;

    let mut unique: Vec<String> = rel_names
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    unique.sort();
    unique.dedup();

    let mut deleted_files = 0usize;
    let mut deleted_dirs = 0usize;
    let mut freed_bytes = 0u64;

    for name in &unique {
        if name.contains('/') || name.contains('\\') || name == "." || name == ".." {
            continue;
        }
        let Some((_, full)) = resolve_safe_target(&dl_dir, name) else {
            continue;
        };
        let Ok(sym_meta) = fs::symlink_metadata(&full) else {
            continue;
        };
        if sym_meta.file_type().is_symlink() {
            if fs::remove_file(&full).is_ok() {
                deleted_files += 1;
            } else if fs::remove_dir(&full).is_ok() {
                deleted_dirs += 1;
            }
            continue;
        }
        let Ok(canon_target) = fs::canonicalize(&full) else {
            continue;
        };
        if !canon_target.starts_with(&canon_dl) || canon_target == canon_dl {
            continue;
        }
        if canon_target.is_file() {
            let sz = fs::metadata(&canon_target).map(|m| m.len()).unwrap_or(0);
            fs::remove_file(&canon_target)
                .map_err(|e| format!("删除文件 {} 失败: {}", name, e))?;
            deleted_files += 1;
            freed_bytes = freed_bytes.saturating_add(sz);
        } else if canon_target.is_dir() {
            fs::remove_dir_all(&canon_target)
                .map_err(|e| format!("删除目录 {} 失败: {}", name, e))?;
            deleted_dirs += 1;
        }
    }

    Ok((deleted_files, deleted_dirs, freed_bytes))
}

pub fn list_backup_tree_items(cfg: &ServerConfig) -> Vec<BackupTreeItem> {
    let mut items = Vec::new();
    if !cfg.backup_dir.is_dir() {
        return items;
    }

    for entry in WalkDir::new(&cfg.backup_dir)
        .into_iter()
        .filter_map(|e| e.ok())
    {
        if entry.path() == cfg.backup_dir {
            continue;
        }
        let Ok(rel_p) = entry.path().strip_prefix(&cfg.backup_dir) else {
            continue;
        };
        let rel = rel_p.to_string_lossy().replace('\\', "/");
        if rel.is_empty() {
            continue;
        }
        if entry.file_type().is_file() {
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            items.push(BackupTreeItem {
                rel,
                size,
                is_dir: false,
            });
        } else if entry.file_type().is_dir() {
            let is_empty = fs::read_dir(entry.path())
                .map(|mut rd| rd.next().is_none())
                .unwrap_or(false);
            if is_empty {
                items.push(BackupTreeItem {
                    rel,
                    size: 0,
                    is_dir: true,
                });
            }
        }
    }

    items.sort_by(|a, b| a.rel.cmp(&b.rel));
    items
}

/// 安全清理 _build/temp/backup/ 下勾选的文件与空目录，并自动回收因此变空的父目录
pub fn delete_backup_items(
    cfg: &ServerConfig,
    rel_paths: &[String],
) -> Result<(usize, usize, u64), String> {
    if rel_paths.is_empty() {
        return Err("未勾选任何待清理条目".to_string());
    }
    if !cfg.backup_dir.is_dir() {
        return Ok((0, 0, 0));
    }
    let canon_backup = fs::canonicalize(&cfg.backup_dir)
        .map_err(|e| format!("无法规范化 backup 目录: {}", e))?;

    let mut unique: Vec<String> = rel_paths
        .iter()
        .map(|s| s.replace('\\', "/").trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    unique.sort();
    unique.dedup();

    let mut deleted_files = 0usize;
    let mut deleted_dirs = 0usize;
    let mut freed_bytes = 0u64;

    for rel in &unique {
        let Some((_, full)) = resolve_safe_target(&cfg.backup_dir, rel) else {
            continue;
        };
        let Ok(sym_meta) = fs::symlink_metadata(&full) else {
            continue;
        };
        if sym_meta.file_type().is_symlink() {
            if let Some(parent) = full.parent() {
                if let Ok(canon_parent) = fs::canonicalize(parent) {
                    if canon_parent.starts_with(&canon_backup) {
                        if fs::remove_file(&full).is_ok() {
                            deleted_files += 1;
                        } else if fs::remove_dir(&full).is_ok() {
                            deleted_dirs += 1;
                        }
                    }
                }
            }
            continue;
        }
        let Ok(canon_target) = fs::canonicalize(&full) else {
            continue;
        };
        if !canon_target.starts_with(&canon_backup) || canon_target == canon_backup {
            continue;
        }
        if canon_target.is_file() {
            let sz = fs::metadata(&canon_target).map(|m| m.len()).unwrap_or(0);
            fs::remove_file(&canon_target)
                .map_err(|e| format!("删除备份文件 {} 失败: {}", rel, e))?;
            deleted_files += 1;
            freed_bytes = freed_bytes.saturating_add(sz);
        } else if canon_target.is_dir() {
            if fs::remove_dir(&canon_target).is_ok() {
                deleted_dirs += 1;
            }
        }
    }

    // 自底向上清理因删除文件而变空的子目录（绝不删除 backup 根目录本身）
    let mut subdirs: Vec<PathBuf> = WalkDir::new(&canon_backup)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_dir() && e.path() != canon_backup)
        .map(|e| e.path().to_path_buf())
        .collect();
    subdirs.sort_by(|a, b| b.components().count().cmp(&a.components().count()));
    for dir in subdirs {
        let is_empty = fs::read_dir(&dir)
            .map(|mut rd| rd.next().is_none())
            .unwrap_or(false);
        if is_empty && fs::remove_dir(&dir).is_ok() {
            deleted_dirs += 1;
        }
    }

    Ok((deleted_files, deleted_dirs, freed_bytes))
}

pub fn list_apply_backups(cfg: &ServerConfig) -> Vec<BackupInfo> {
    let mut list = Vec::new();
    if !cfg.backup_dir.is_dir() {
        return list;
    }
    let Ok(rd) = fs::read_dir(&cfg.backup_dir) else {
        return list;
    };
    for ent in rd.filter_map(|e| e.ok()) {
        let p = ent.path();
        if !p.is_dir() {
            continue;
        }
        let name = ent.file_name().to_string_lossy().to_string();
        if !name.starts_with("ai_apply_") {
            continue;
        }
        let mf_path = p.join("_manifest.json");
        if let Ok(raw) = fs::read_to_string(&mf_path) {
            if let Ok(mf) = serde_json::from_str::<ApplyManifest>(&raw) {
                list.push(BackupInfo {
                    name,
                    applied_at: mf.applied_at,
                    overwritten_count: mf.overwritten.len(),
                    created_count: mf.created.len(),
                });
            }
        }
    }
    list.sort_by(|a, b| b.name.cmp(&a.name));
    list
}

pub fn rollback_apply_backup(cfg: &ServerConfig, backup_name: &str) -> Result<(usize, usize), String> {
    if !backup_name.starts_with("ai_apply_")
        || backup_name.contains('/')
        || backup_name.contains('\\')
        || backup_name.contains("..")
    {
        return Err("非法备份目录名".to_string());
    }
    let canon_backup_root = fs::canonicalize(&cfg.backup_dir)
        .map_err(|e| format!("无法访问备份根目录: {}", e))?;
    let chosen_dir = cfg.backup_dir.join(backup_name);
    let chosen_sym = fs::symlink_metadata(&chosen_dir)
        .map_err(|_| "备份目录不存在，无法回滚".to_string())?;
    if chosen_sym.file_type().is_symlink() || !chosen_sym.is_dir() {
        return Err("安全拦截：非法回滚备份目录".to_string());
    }
    let canon_chosen = fs::canonicalize(&chosen_dir)
        .map_err(|e| format!("无法规范化备份目录: {}", e))?;
    if !canon_chosen.starts_with(&canon_backup_root) {
        return Err("安全拦截：备份目录越出备份根目录".to_string());
    }

    let mf_path = canon_chosen.join("_manifest.json");
    if !mf_path.is_file() {
        return Err("备份目录缺少 _manifest.json，无法回滚".to_string());
    }
    let raw = fs::read_to_string(&mf_path).map_err(|e| format!("读取 _manifest.json 失败: {}", e))?;
    let mf: ApplyManifest =
        serde_json::from_str(&raw).map_err(|e| format!("解析 _manifest.json 失败: {}", e))?;

    let mut restored = 0usize;
    let mut removed = 0usize;

    for rel in &mf.overwritten {
        let Some((clean, full)) = resolve_safe_target(&cfg.repo_root, rel) else {
            continue;
        };
        if !is_safe_rollback_rel(&clean) {
            return Err(format!("安全拦截：回滚清单包含私密禁区路径 {}", clean));
        }
        verify_target_within_repo(&cfg.repo_root, &full)?;
        let mut src_bak = canon_chosen.clone();
        for seg in clean.split('/') {
            src_bak.push(seg);
        }
        let Ok(src_meta) = fs::symlink_metadata(&src_bak) else {
            continue;
        };
        if src_meta.file_type().is_symlink() || !src_meta.is_file() {
            return Err(format!("安全拦截：备份条目非法 {}", clean));
        }
        let canon_src = fs::canonicalize(&src_bak)
            .map_err(|e| format!("无法规范化备份条目 {}: {}", clean, e))?;
        if !canon_src.starts_with(&canon_chosen) {
            return Err(format!("安全拦截：备份条目越界 {}", clean));
        }
        if let Some(p) = full.parent() {
            fs::create_dir_all(p).map_err(|e| format!("创建还原目录失败 {}: {}", clean, e))?;
        }
        let bak_bytes =
            fs::read(&canon_src).map_err(|e| format!("读取备份 {} 失败: {}", clean, e))?;
        write_bytes_atomic(&full, &bak_bytes)
            .map_err(|e| format!("原子还原 {} 失败: {}", clean, e))?;
        restored += 1;
    }

    for rel in &mf.created {
        let Some((clean, full)) = resolve_safe_target(&cfg.repo_root, rel) else {
            continue;
        };
        if !is_safe_rollback_rel(&clean) {
            return Err(format!("安全拦截：回滚删除清单包含私密禁区路径 {}", clean));
        }
        verify_target_within_repo(&cfg.repo_root, &full)?;
        if full.is_file() {
            fs::remove_file(&full).map_err(|e| format!("删除新建文件 {} 失败: {}", clean, e))?;
            removed += 1;
        }
    }

    Ok((restored, removed))
}

/// 提取补丁中的单个条目至系统临时目录 %TEMP%/swamp_diff_preview/<pid>_<seq>/<filename> 供 VS Code --diff 预览
pub fn extract_zip_entry_for_diff(
    cfg: &ServerConfig,
    zip_bytes: &[u8],
    target_rel: &str,
) -> Result<(PathBuf, Option<PathBuf>), String> {
    if zip_bytes.len() > MAX_APPLY_ZIP_BYTES {
        return Err(format!(
            "补丁 ZIP 体积超过 {} MB 上限，拒绝预览",
            MAX_APPLY_ZIP_BYTES / (1024 * 1024)
        ));
    }
    let Some((clean_target, repo_full)) = resolve_safe_target(&cfg.repo_root, target_rel) else {
        return Err(format!("非法补丁路径，拒绝预览: {}", target_rel));
    };
    if is_hard_private_rel(&clean_target) {
        return Err(format!("安全策略禁止预览私密路径: {}", clean_target));
    }
    if let Some(dup) = find_zip_case_collision(&cfg.repo_root, zip_bytes)? {
        return Err(format!("补丁包包含重复或大小写冲突的条目，拒绝预览: {}", dup));
    }

    let mut archive =
        ZipArchive::new(Cursor::new(zip_bytes)).map_err(|e| format!("解析 ZIP 失败: {}", e))?;
    let mut found_bytes: Option<Vec<u8>> = None;

    for i in 0..archive.len() {
        let entry = archive
            .by_index(i)
            .map_err(|e| format!("读取 ZIP 条目失败: {}", e))?;
        let raw_name = entry.name().to_string();
        if raw_name.is_empty() || raw_name.ends_with('/') || raw_name.ends_with('\\') {
            continue;
        }
        let Some((rel, _)) = resolve_safe_target(&cfg.repo_root, &raw_name) else {
            continue;
        };
        if rel == clean_target {
            let mut buf = Vec::new();
            entry
                .take(MAX_APPLY_ENTRY_BYTES + 1)
                .read_to_end(&mut buf)
                .map_err(|e| format!("解压 {} 失败: {}", rel, e))?;
            if buf.len() as u64 > MAX_APPLY_ENTRY_BYTES {
                return Err(format!("条目 {} 超过预览体积上限", rel));
            }
            found_bytes = Some(buf);
            break;
        }
    }

    let bytes = found_bytes.ok_or_else(|| format!("补丁包中未找到条目: {}", clean_target))?;
    let raw_fname = Path::new(&clean_target)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("patch_entry.txt");
    let safe_fname = safe_diff_preview_filename(raw_fname);
    let seq = DIFF_PREVIEW_SEQ.fetch_add(1, Ordering::Relaxed);
    let preview_base = diff_preview_base_dir();
    prune_old_diff_previews(&preview_base, 10);
    let temp_root = preview_base.join(format!("{}_{}", std::process::id(), seq));
    fs::create_dir_all(&temp_root).map_err(|e| format!("创建 Diff 临时目录失败: {}", e))?;
    let temp_file = temp_root.join(safe_fname);
    write_bytes_atomic(&temp_file, &bytes)?;

    let existing = if repo_full.is_file() {
        Some(repo_full)
    } else {
        None
    };
    Ok((temp_file, existing))
}

/// 防止 .code-workspace 被 VS Code 当作工作区打开（触发 Workspace Trust 提示）
pub fn safe_diff_preview_filename(raw_fname: &str) -> String {
    if raw_fname.to_ascii_lowercase().ends_with(".code-workspace") {
        format!("{}.txt", raw_fname)
    } else {
        raw_fname.to_string()
    }
}

fn prune_old_diff_previews(preview_base: &Path, keep_latest: usize) {
    let Ok(rd) = fs::read_dir(preview_base) else {
        return;
    };
    let mut dirs: Vec<(std::time::SystemTime, PathBuf)> = rd
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            if !p.is_dir() {
                return None;
            }
            let mtime = e
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            Some((mtime, p))
        })
        .collect();
    if dirs.len() < keep_latest {
        return;
    }
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, old_dir) in dirs.into_iter().skip(keep_latest.saturating_sub(1)) {
        let _ = fs::remove_dir_all(old_dir);
    }
}

pub(crate) fn selftest_manifest_guard_drop() -> bool {
    let dir = std::env::temp_dir().join(format!(
        "swamp_selftest_mf_{}_{}",
        std::process::id(),
        DIFF_PREVIEW_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    if fs::create_dir_all(&dir).is_err() {
        return false;
    }
    {
        let mut guard = ManifestGuard {
            backup_dir: Some(dir.clone()),
            source_zip: "test.zip".to_string(),
            overwritten: vec!["a.txt".to_string()],
            created: vec!["b.txt".to_string()],
            written: false,
        };
        // 模拟中途出错返回：不显式调用 flush()，直接离开作用域触发 Drop
        let _ = &mut guard;
    }
    let mf = dir.join("_manifest.json");
    let ok = fs::read_to_string(&mf)
        .map(|raw| raw.contains("\"a.txt\"") && raw.contains("\"b.txt\""))
        .unwrap_or(false);
    let _ = fs::remove_dir_all(&dir);
    ok
}

pub(crate) fn selftest_zip_reject_case_collision() -> bool {
    let build_zip = |names: &[&str]| -> Option<Vec<u8>> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut w = ZipWriter::new(&mut cursor);
            let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
            for name in names {
                w.start_file(*name, opts).ok()?;
                w.write_all(b"test").ok()?;
            }
            w.finish().ok()?;
        }
        Some(cursor.into_inner())
    };
    let Some(bad_zip) = build_zip(&["src/a.js", "src/A.js"]) else {
        return false;
    };
    let Some(ok_zip) = build_zip(&["src/a.js", "src/b.js"]) else {
        return false;
    };
    let root = Path::new(".");
    matches!(find_zip_case_collision(root, &bad_zip), Ok(Some(_)))
        && matches!(find_zip_case_collision(root, &ok_zip), Ok(None))
}

pub(crate) fn selftest_apply_review_gate_and_rollback() -> bool {
    let base = std::env::temp_dir().join(format!(
        "swamp_selftest_apply_{}_{}",
        std::process::id(),
        DIFF_PREVIEW_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let cleanup = |p: &Path| {
        let _ = fs::remove_dir_all(p);
    };
    let build_dir = base.join("_build");
    let backup_dir = build_dir.join("temp").join("backup");
    let existing_js = base.join("src").join("js").join("demo.js");
    if fs::create_dir_all(&backup_dir).is_err()
        || fs::create_dir_all(existing_js.parent().unwrap()).is_err()
        || fs::write(&existing_js, "console.log('old');\n").is_err()
    {
        cleanup(&base);
        return false;
    }

    let Ok(cfg) = ServerConfig::load(Some(base.clone()), Some(18000), None, false) else {
        cleanup(&base);
        return false;
    };

    let mut cursor = Cursor::new(Vec::new());
    {
        let mut w = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        if w.start_file("src/js/demo.js", opts).is_err()
            || w.write_all(b"console.log('new');\n").is_err()
            || w.start_file("docs/added.txt", opts).is_err()
            || w.write_all(b"hello\n").is_err()
            || w.finish().is_err()
        {
            cleanup(&base);
            return false;
        }
    }
    let zip_bytes = cursor.into_inner();
    let sel = vec![
        "src/js/demo.js".to_string(),
        "docs/added.txt".to_string(),
    ];

    // 1. 未审阅站点代码时服务层必须拒绝且零落盘
    let empty_reviewed: HashSet<String> = HashSet::new();
    let denied = execute_apply_zip(&cfg, "test.zip", &zip_bytes, &sel, true, false, Some(&empty_reviewed)).is_err();
    let untouched = fs::read_to_string(&existing_js).ok().as_deref() == Some("console.log('old');\n")
        && !base.join("docs").join("added.txt").exists();

    // 2. 审阅后允许写入并生成回滚快照
    let mut reviewed: HashSet<String> = HashSet::new();
    reviewed.insert("src/js/demo.js".to_string());
    let applied = execute_apply_zip(&cfg, "test.zip", &zip_bytes, &sel, true, false, Some(&reviewed));
    let ok = match applied {
        Ok(res) if denied && untouched && res.overwritten == 1 && res.created == 1 && !res.backup_name.is_empty() => {
            let written_ok = fs::read_to_string(&existing_js).ok().as_deref() == Some("console.log('new');\n")
                && base.join("docs").join("added.txt").is_file();
            let rb = rollback_apply_backup(&cfg, &res.backup_name);
            let restored_ok = matches!(rb, Ok((1, 1)))
                && fs::read_to_string(&existing_js).ok().as_deref() == Some("console.log('old');\n")
                && !base.join("docs").join("added.txt").exists();
            written_ok && restored_ok
        }
        _ => false,
    };

    cleanup(&base);
    ok
}

pub(crate) fn selftest_pack_excludes_gitignore() -> bool {
    let base = std::env::temp_dir().join(format!(
        "swamp_selftest_pack_gi_{}_{}",
        std::process::id(),
        DIFF_PREVIEW_SEQ.fetch_add(1, Ordering::Relaxed)
    ));
    let cleanup = |p: &Path| {
        let _ = fs::remove_dir_all(p);
    };
    let build_dir = base.join("_build");
    let ok_file = base.join("src").join("ok.js");
    let priv_file = base.join("secret_pack_dir").join("priv.txt");
    if fs::create_dir_all(&build_dir).is_err()
        || fs::create_dir_all(ok_file.parent().unwrap()).is_err()
        || fs::create_dir_all(priv_file.parent().unwrap()).is_err()
        || fs::write(base.join(".gitignore"), "secret_pack_dir/\n").is_err()
        || fs::write(&ok_file, "export const x = 1;\n").is_err()
        || fs::write(&priv_file, "top secret\n").is_err()
    {
        cleanup(&base);
        return false;
    }

    let ok = match ServerConfig::load(Some(base.clone()), Some(18001), None, false) {
        Ok(cfg) => match collect_pack_entries(
            &cfg,
            &[
                "src/ok.js".to_string(),
                "secret_pack_dir/priv.txt".to_string(),
            ],
        ) {
            Ok((entries, skipped)) => {
                entries.len() == 1 && entries[0].0 == "src/ok.js" && skipped == 1
            }
            Err(_) => false,
        },
        Err(_) => false,
    };

    cleanup(&base);
    ok
}
