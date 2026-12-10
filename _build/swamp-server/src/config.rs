//! 两层配置加载（站点 swamp.toml + 本机私有 privy/local.toml）与标记块 TOML 预校验原子写回。

use serde::Deserialize;
use std::fs;
use std::path::{Component, Path, PathBuf};

#[derive(Deserialize, Default, Debug)]
struct SwampToml {
    #[serde(default)]
    site: SiteToml,
    #[serde(default)]
    giscus: GiscusToml,
    #[serde(default)]
    server: ServerToml,
    #[serde(default)]
    build: BuildToml,
    #[serde(default)]
    media: MediaToml,
    #[serde(default)]
    tray: TrayToml,
    #[serde(default)]
    local: LocalToml,
    #[serde(default)]
    pack: PackToml,
    #[serde(default)]
    synonyms: SynonymsToml,
}

#[derive(Deserialize, Default, Debug)]
struct PackToml {
    skip_apply_doc_regex: Option<String>,
    presets_json: Option<String>,
}

#[derive(Deserialize, Default, Debug)]
struct SynonymsToml {
    custom_json: Option<String>,
}

#[derive(Deserialize, Default, Debug)]
struct SiteToml {
    title: Option<String>,
    github_page: Option<String>,
    update_interval_ms: Option<u64>,
    update_interval_local_ms: Option<u64>,
}

#[derive(Deserialize, Default, Debug)]
struct GiscusToml {
    repo: Option<String>,
    repo_id: Option<String>,
    category_id: Option<String>,
}

#[derive(Deserialize, Default, Debug)]
struct ServerToml {
    port: Option<u16>,
    sim_port: Option<u16>,
    log_level: Option<String>,
}

#[derive(Deserialize, Default, Debug)]
struct BuildToml {
    slice_size_kb: Option<usize>,
    exclude_html_regex: Option<Vec<String>>,
    prune_missing_images: Option<bool>,
    prune_max_lines: Option<usize>,
    private_prefix_check: Option<bool>,
    allow_empty_gitignore: Option<bool>,
    #[serde(default)]
    media_exclude: MediaExcludeToml,
    #[serde(default)]
    precache: PrecacheToml,
}

#[derive(Deserialize, Default, Debug)]
struct MediaExcludeToml {
    gallery: Option<Vec<String>>,
    video: Option<Vec<String>>,
    audio: Option<Vec<String>>,
    ebook: Option<Vec<String>>,
}

#[derive(Deserialize, Default, Debug)]
struct PrecacheToml {
    include: Option<Vec<String>>,
    exclude: Option<Vec<String>>,
}

#[derive(Deserialize, Default, Debug)]
struct MediaToml {
    webp_quality: Option<u8>,
    img_max_width: Option<u32>,
    webp_output_dir: Option<String>,
}

#[derive(Deserialize, Default, Debug)]
struct TrayToml {
    heartbeat_url: Option<String>,
    heartbeat_interval_sec: Option<u64>,
    tasks_poll_interval_sec: Option<u64>,
    due_within_days: Option<i64>,
}

#[derive(Deserialize, Default, Debug)]
struct LocalToml {
    vscode_path: Option<String>,
    img_input_dir: Option<String>,
    webp_output_dir2: Option<String>,
    keep_takeout_zip_folder: Option<String>,
    port: Option<u16>,
    sim_port: Option<u16>,
    log_level: Option<String>,
}

#[derive(Clone, Debug)]
pub struct ServerConfig {
    pub repo_root: PathBuf,
    pub build_dir: PathBuf,
    pub html_dir: PathBuf,
    pub gallery_dir: PathBuf,
    pub audio_dir: PathBuf,
    pub video_dir: PathBuf,
    pub ebook_dir: PathBuf,
    pub data_dir: PathBuf,
    pub js_dir: PathBuf,
    pub index_html: PathBuf,
    pub bookmark_html: PathBuf,
    pub template_html: PathBuf,
    pub swamp_toml_path: PathBuf,
    pub discussion_id_mapper: PathBuf,
    pub oov_report_file: PathBuf,
    pub synonyms_sha_file: PathBuf,
    pub cilin_file: PathBuf,
    pub gitignore_file: PathBuf,
    pub privy_dir: PathBuf,
    pub temp_dir: PathBuf,
    pub backup_dir: PathBuf,

    pub site_title: String,
    pub github_page: String,
    pub data_repo: String,
    pub data_repo_id: String,
    pub data_category_id: String,
    pub update_interval_ms: u64,
    pub update_interval_local_ms: u64,

    pub slice_size_bytes: usize,
    pub exclude_html_regex: Vec<String>,
    pub prune_missing_images: bool,
    pub prune_max_lines: usize,
    pub private_prefix_check: bool,
    pub allow_empty_gitignore: bool,
    pub gallery_exclude_dirs: Vec<String>,
    pub video_exclude_dirs: Vec<String>,
    pub audio_exclude_dirs: Vec<String>,
    pub ebook_exclude_dirs: Vec<String>,
    pub precache_include: Vec<String>,
    pub precache_exclude: Vec<String>,

    pub webp_quality: u8,
    pub img_max_width: u32,
    pub webp_output_dir: PathBuf,
    pub img_input_dir: Option<PathBuf>,
    pub webp_output_dir2: Option<PathBuf>,
    pub keep_takeout_zip_folder: Option<PathBuf>,

    pub heartbeat_url: String,
    pub heartbeat_interval_sec: u64,
    pub tasks_poll_interval_sec: u64,
    pub due_within_days: i64,

    pub port: u16,
    pub sim_port: u16,
    pub log_level: String,
    pub vscode_path: String,
}

impl ServerConfig {
    pub fn load(
        explicit_root: Option<PathBuf>,
        port_override: Option<u16>,
        log_level_override: Option<String>,
        is_sim: bool,
    ) -> Result<Self, String> {
        let repo_root = discover_repo_root(explicit_root)?;
        let build_dir = fs::canonicalize(repo_root.join("_build"))
            .map_err(|e| format!("无法定位 _build 目录: {}", e))?;

        let main_toml_path = build_dir.join("swamp.toml");
        let main_toml: SwampToml = if main_toml_path.is_file() {
            let raw = fs::read_to_string(&main_toml_path)
                .map_err(|e| format!("读取 swamp.toml 失败: {}", e))?;
            let clean = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
            toml::from_str(clean).map_err(|e| format!("解析 swamp.toml 失败: {}", e))?
        } else {
            SwampToml::default()
        };

        let privy_dir = build_dir.join("privy");
        let local_toml_path = privy_dir.join("local.toml");
        let local_toml: SwampToml = if local_toml_path.is_file() {
            let raw = fs::read_to_string(&local_toml_path)
                .map_err(|e| format!("读取 {} 失败: {}", local_toml_path.display(), e))?;
            let clean = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
            toml::from_str(clean)
                .map_err(|e| format!("解析 {} 失败: {}", local_toml_path.display(), e))?
        } else {
            SwampToml::default()
        };

        let trim_non_empty = |opt: Option<String>| -> Option<String> {
            opt.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
        };

        let resolve_dir = |raw: Option<String>| -> Option<PathBuf> {
            raw.map(|s| {
                let p = PathBuf::from(s);
                if p.is_absolute() {
                    normalize_path(&p)
                } else {
                    normalize_path(&build_dir.join(p))
                }
            })
        };

        let valid_port = |opt: Option<u16>| opt.filter(|&p| p > 0);
        let base_port = valid_port(local_toml.local.port)
            .or_else(|| valid_port(local_toml.server.port))
            .or_else(|| valid_port(main_toml.server.port))
            .unwrap_or(8000);

        let sim_port = valid_port(local_toml.local.sim_port)
            .or_else(|| valid_port(local_toml.server.sim_port))
            .or_else(|| valid_port(main_toml.server.sim_port))
            .unwrap_or(9000);

        let port = port_override.unwrap_or(if is_sim { sim_port } else { base_port });

        let default_log = if is_sim {
            "info".to_string()
        } else {
            trim_non_empty(local_toml.local.log_level)
                .or_else(|| trim_non_empty(local_toml.server.log_level))
                .or_else(|| trim_non_empty(main_toml.server.log_level))
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_else(|| "error".to_string())
        };
        let log_level = trim_non_empty(log_level_override)
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or(default_log);

        // 可执行路径与外部进程目录仅信任本机私有的 _build/privy/local.toml（不信任入库的 swamp.toml）
        let vscode_path =
            trim_non_empty(local_toml.local.vscode_path).unwrap_or_else(|| "code".to_string());
        let img_input_dir = resolve_dir(trim_non_empty(local_toml.local.img_input_dir));

        let default_webp_dir = repo_root.join("gallery").join("img");
        let webp_output_dir = if let Some(local_dir) = resolve_dir(local_toml.media.webp_output_dir) {
            local_dir
        } else if let Some(main_dir) = resolve_dir(main_toml.media.webp_output_dir) {
            // 来自入库配置的输出目录必须约束在仓库根目录内
            if main_dir.starts_with(&repo_root) {
                main_dir
            } else {
                default_webp_dir
            }
        } else {
            default_webp_dir
        };

        let webp_output_dir2 = resolve_dir(trim_non_empty(local_toml.local.webp_output_dir2));
        let keep_takeout_zip_folder =
            resolve_dir(trim_non_empty(local_toml.local.keep_takeout_zip_folder));

        let webp_quality = local_toml
            .media
            .webp_quality
            .or(main_toml.media.webp_quality)
            .unwrap_or(80)
            .clamp(1, 100);

        let img_max_width = local_toml
            .media
            .img_max_width
            .or(main_toml.media.img_max_width)
            .unwrap_or(800);

        let raw_heartbeat_url = local_toml
            .tray
            .heartbeat_url
            .or(main_toml.tray.heartbeat_url)
            .unwrap_or_else(|| "https://www.google.com".to_string());
        let heartbeat_url = if raw_heartbeat_url.starts_with("https://")
            || raw_heartbeat_url.starts_with("http://")
        {
            raw_heartbeat_url
        } else {
            "https://www.google.com".to_string()
        };

        let heartbeat_interval_sec = local_toml
            .tray
            .heartbeat_interval_sec
            .or(main_toml.tray.heartbeat_interval_sec)
            .unwrap_or(10)
            .max(3);

        let tasks_poll_interval_sec = local_toml
            .tray
            .tasks_poll_interval_sec
            .or(main_toml.tray.tasks_poll_interval_sec)
            .unwrap_or(300)
            .max(30);

        let due_within_days = local_toml
            .tray
            .due_within_days
            .or(main_toml.tray.due_within_days)
            .unwrap_or(7)
            .max(1);

        let site_title = trim_non_empty(main_toml.site.title)
            .unwrap_or_else(|| "Digital Swamp".to_string());

        let github_page = trim_non_empty(main_toml.site.github_page).unwrap_or_default();

        let data_repo = main_toml.giscus.repo.unwrap_or_default();
        let data_repo_id = main_toml.giscus.repo_id.unwrap_or_default();
        let data_category_id = main_toml.giscus.category_id.unwrap_or_default();

        let update_interval_ms = main_toml.site.update_interval_ms.unwrap_or(10000);
        let update_interval_local_ms = main_toml.site.update_interval_local_ms.unwrap_or(2000);

        let slice_size_kb = main_toml.build.slice_size_kb.unwrap_or(300);

        let exclude_html_regex = main_toml
            .build
            .exclude_html_regex
            .unwrap_or_else(|| vec!["^_[^_].*".to_string()]);

        let prune_missing_images = main_toml.build.prune_missing_images.unwrap_or(false);
        let prune_max_lines = main_toml.build.prune_max_lines.unwrap_or(30);
        let private_prefix_check = main_toml.build.private_prefix_check.unwrap_or(true);
        let allow_empty_gitignore = main_toml.build.allow_empty_gitignore.unwrap_or(false);

        let gallery_exclude_dirs = main_toml
            .build
            .media_exclude
            .gallery
            .unwrap_or_else(|| vec!["img".to_string(), "xx".to_string()]);
        let video_exclude_dirs = main_toml.build.media_exclude.video.unwrap_or_default();
        let audio_exclude_dirs = main_toml.build.media_exclude.audio.unwrap_or_default();
        let ebook_exclude_dirs = main_toml.build.media_exclude.ebook.unwrap_or_default();

        let precache_include = main_toml.build.precache.include.unwrap_or_default();
        let precache_exclude = main_toml.build.precache.exclude.unwrap_or_default();

        let html_candidate = normalize_path(&repo_root.join("html"));
        let html_dir = fs::canonicalize(&html_candidate).unwrap_or(html_candidate);
        let temp_dir = build_dir.join("temp");
        let backup_dir = temp_dir.join("backup");

        Ok(Self {
            gallery_dir: repo_root.join("gallery"),
            audio_dir: repo_root.join("audio"),
            video_dir: repo_root.join("video"),
            ebook_dir: repo_root.join("ebook"),
            data_dir: repo_root.join("src").join("js").join("data"),
            js_dir: repo_root.join("src").join("js"),
            index_html: repo_root.join("index.html"),
            bookmark_html: repo_root.join("src").join("tpl").join("bookmark.html"),
            template_html: repo_root.join("src").join("tpl").join("new.html"),
            swamp_toml_path: main_toml_path,
            discussion_id_mapper: repo_root.join("src").join("discussion_id_mapper.json"),
            oov_report_file: temp_dir.join("oov_report.txt"),
            synonyms_sha_file: temp_dir.join("synonyms.sha256"),
            cilin_file: build_dir
                .join("swamp-server")
                .join("assets")
                .join("cilin.txt"),
            gitignore_file: repo_root.join(".gitignore"),
            privy_dir,
            temp_dir,
            backup_dir,
            repo_root,
            build_dir,
            html_dir,
            site_title,
            github_page,
            data_repo,
            data_repo_id,
            data_category_id,
            update_interval_ms,
            update_interval_local_ms,
            slice_size_bytes: slice_size_kb * 1024,
            exclude_html_regex,
            prune_missing_images,
            prune_max_lines,
            private_prefix_check,
            allow_empty_gitignore,
            gallery_exclude_dirs,
            video_exclude_dirs,
            audio_exclude_dirs,
            ebook_exclude_dirs,
            precache_include,
            precache_exclude,
            webp_quality,
            img_max_width,
            webp_output_dir,
            img_input_dir,
            webp_output_dir2,
            keep_takeout_zip_folder,
            heartbeat_url,
            heartbeat_interval_sec,
            tasks_poll_interval_sec,
            due_within_days,
            port,
            sim_port,
            log_level,
            vscode_path,
        })
    }
}

pub fn normalize_web_path(p: &str) -> String {
    let s = p.trim().replace('\\', "/");
    if s.is_empty() {
        return String::new();
    }
    if s.starts_with('/') {
        s
    } else {
        format!("/{}", s)
    }
}

pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let s = path.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{}", rest));
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

pub fn discover_repo_root(explicit: Option<PathBuf>) -> Result<PathBuf, String> {
    if let Some(p) = explicit {
        return fs::canonicalize(&p)
            .map_err(|e| format!("指定的仓库根目录无效 ({}): {}", p.display(), e));
    }

    let mut seeds = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            seeds.push(dir.to_path_buf());
        }
    }
    if let Ok(cwd) = std::env::current_dir() {
        seeds.push(cwd);
    }

    for seed in seeds {
        let mut cur: Option<&Path> = Some(seed.as_path());
        while let Some(dir) = cur {
            if dir.join("index.html").is_file() && dir.join("_build").join("swamp.toml").is_file() {
                return fs::canonicalize(dir)
                    .map_err(|e| format!("无法规范化仓库根目录: {}", e));
            }
            cur = dir.parent();
        }
    }

    Err("未自动定位到仓库根目录（需包含 index.html 与 _build/swamp.toml），请通过 --root 指定".to_string())
}

pub fn normalize_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub const DEFAULT_SKIP_APPLY_REGEX: &str =
    r"^(APPLY_AND_VERIFY|UPGRADE_.*|PATCH_NOTES|README_PATCH)\.md$";

const PACK_BEGIN: &str = "# === PACK-PRESETS-BEGIN ===";
const PACK_END: &str = "# === PACK-PRESETS-END ===";
const SYN_BEGIN: &str = "# === SYNONYMS-CUSTOM-BEGIN ===";
const SYN_END: &str = "# === SYNONYMS-CUSTOM-END ===";

fn load_swamp_toml_struct(path: &Path) -> SwampToml {
    let Ok(raw) = fs::read_to_string(path) else {
        return SwampToml::default();
    };
    let clean = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
    toml::from_str(clean).unwrap_or_default()
}

fn replace_marked_block(
    toml_path: &Path,
    begin_marker: &str,
    end_marker: &str,
    new_inner: &str,
) -> Result<(), String> {
    if new_inner.contains(begin_marker) || new_inner.contains(end_marker) {
        return Err("配置内容不能包含内部区块边界标记".to_string());
    }
    let fname = toml_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("toml");
    let raw = fs::read_to_string(toml_path)
        .map_err(|e| format!("读取 {} 失败: {}", fname, e))?;
    let use_crlf = raw.contains("\r\n");
    let norm = raw.replace("\r\n", "\n");
    let block = format!("{}\n{}\n{}", begin_marker, new_inner.trim(), end_marker);

    let updated = match (norm.find(begin_marker), norm.find(end_marker)) {
        (Some(s), Some(e)) if e > s => {
            format!("{}{}{}", &norm[..s], block, &norm[e + end_marker.len()..])
        }
        (None, None) => format!("{}\n\n{}\n", norm.trim_end(), block),
        _ => {
            return Err(format!(
                "{} 中的配置区块标记 ({} / {}) 缺失或乱序，已拒绝写回以防损坏配置",
                fname, begin_marker, end_marker
            ));
        }
    };

    // 写盘前先用 TOML 解析器完整校验，确保不会写出语法损坏或重复段头的配置
    let check_clean = updated.strip_prefix('\u{FEFF}').unwrap_or(&updated);
    toml::from_str::<SwampToml>(check_clean)
        .map_err(|e| format!("写回前 TOML 校验失败，已中止保存: {}", e))?;

    let final_text = if use_crlf {
        updated.replace('\n', "\r\n")
    } else {
        updated
    };
    crate::api_files::write_atomic(toml_path, &final_text, false)
}

pub fn read_pack_presets(cfg: &ServerConfig) -> (String, Vec<serde_json::Value>) {
    let parsed = load_swamp_toml_struct(&cfg.swamp_toml_path);
    let skip_re = parsed
        .pack
        .skip_apply_doc_regex
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| DEFAULT_SKIP_APPLY_REGEX.to_string());

    if let Some(ref pj) = parsed.pack.presets_json {
        if let Ok(serde_json::Value::Array(arr)) = serde_json::from_str::<serde_json::Value>(pj.trim()) {
            return (skip_re, arr);
        }
    }

    (skip_re, Vec::new())
}

pub fn save_pack_presets(
    cfg: &ServerConfig,
    skip_regex: &str,
    presets: &[serde_json::Value],
) -> Result<(), String> {
    let pretty = serde_json::to_string_pretty(presets)
        .map_err(|e| format!("序列化预设 JSON 失败: {}", e))?;
    if pretty.contains("'''") {
        return Err("预设名称或路径不能包含连续三个单引号 '''".to_string());
    }
    let skip_escaped = serde_json::to_string(skip_regex)
        .map_err(|e| format!("序列化正则失败: {}", e))?;
    let inner = format!(
        "[pack]\nskip_apply_doc_regex = {}\npresets_json = '''\n{}\n'''",
        skip_escaped, pretty
    );
    replace_marked_block(&cfg.swamp_toml_path, PACK_BEGIN, PACK_END, &inner)
}

pub fn read_synonyms_custom_json(cfg: &ServerConfig) -> String {
    let parsed = load_swamp_toml_struct(&cfg.swamp_toml_path);
    if let Some(cj) = parsed.synonyms.custom_json {
        let trimmed = cj.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    "{\n  \"dropEqCodes\": [],\n  \"pruneWords\": {},\n  \"splitFixes\": {},\n  \"stopExpand\": [],\n  \"groups\": [],\n  \"aliases\": {}\n}".to_string()
}

pub fn save_synonyms_custom_json(cfg: &ServerConfig, raw_json: &str) -> Result<String, String> {
    let val: serde_json::Value = serde_json::from_str(raw_json.trim())
        .map_err(|e| format!("JSON 语法错误: {}", e))?;
    if !val.is_object() {
        return Err("自定义同义词根节点必须是 JSON 对象 { ... }".to_string());
    }
    let pretty = serde_json::to_string_pretty(&val)
        .map_err(|e| format!("格式化 JSON 失败: {}", e))?;
    if pretty.contains("'''") {
        return Err("JSON 中不能包含连续三个单引号 '''".to_string());
    }
    let inner = format!("[synonyms]\ncustom_json = '''\n{}\n'''", pretty);
    replace_marked_block(&cfg.swamp_toml_path, SYN_BEGIN, SYN_END, &inner)?;
    Ok(pretty)
}

/// 跟踪 TOML 多行字符串（三单引号 / 三双引号）状态；返回 true 表示当前行起始时位于多行字符串内部（应跳过段名与键值匹配）
fn advance_toml_multiline_state(line: &str, in_ml_literal: &mut bool, in_ml_basic: &mut bool) -> bool {
    let started_inside = *in_ml_literal || *in_ml_basic;
    let bytes = line.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;
    let mut in_single_literal = false;
    let mut in_single_basic = false;

    while i < len {
        if *in_ml_literal {
            if i + 2 < len && bytes[i] == b'\'' && bytes[i + 1] == b'\'' && bytes[i + 2] == b'\'' {
                *in_ml_literal = false;
                i += 3;
            } else {
                i += 1;
            }
            continue;
        }
        if *in_ml_basic {
            if bytes[i] == b'\\' {
                i += 2;
            } else if i + 2 < len && bytes[i] == b'"' && bytes[i + 1] == b'"' && bytes[i + 2] == b'"' {
                *in_ml_basic = false;
                i += 3;
            } else {
                i += 1;
            }
            continue;
        }
        if in_single_literal {
            if bytes[i] == b'\'' {
                in_single_literal = false;
            }
            i += 1;
            continue;
        }
        if in_single_basic {
            if bytes[i] == b'\\' {
                i += 2;
            } else if bytes[i] == b'"' {
                in_single_basic = false;
                i += 1;
            } else {
                i += 1;
            }
            continue;
        }
        match bytes[i] {
            b'#' => break,
            b'\'' => {
                if i + 2 < len && bytes[i + 1] == b'\'' && bytes[i + 2] == b'\'' {
                    *in_ml_literal = true;
                    i += 3;
                } else {
                    in_single_literal = true;
                    i += 1;
                }
            }
            b'"' => {
                if i + 2 < len && bytes[i + 1] == b'"' && bytes[i + 2] == b'"' {
                    *in_ml_basic = true;
                    i += 3;
                } else {
                    in_single_basic = true;
                    i += 1;
                }
            }
            _ => i += 1,
        }
    }
    started_inside
}

/// 在指定 TOML 文本中更新或插入 `[server]` 段的 `port` 与 `sim_port`，保留原有注释与换行风格，并做 TOML 语法预校验
pub fn update_toml_server_ports_text(raw: &str, port: u16, sim_port: u16) -> Result<String, String> {
    if port == 0 || sim_port == 0 {
        return Err("端口号必须在 1–65535 之间".to_string());
    }
    if port == sim_port {
        return Err(format!("本地端口与仿真端口不能相同 ({})", port));
    }
    let use_crlf = raw.contains("\r\n");
    let clean = raw.strip_prefix('\u{FEFF}').unwrap_or(raw).replace("\r\n", "\n");
    let mut lines: Vec<String> = clean.lines().map(|l| l.to_string()).collect();

    let mut in_server = false;
    let mut saw_server = false;
    let mut updated_port = false;
    let mut updated_sim = false;
    let mut server_end_idx: Option<usize> = None;
    let mut in_ml_literal = false;
    let mut in_ml_basic = false;

    for (idx, line) in lines.iter_mut().enumerate() {
        if advance_toml_multiline_state(line, &mut in_ml_literal, &mut in_ml_basic) {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.starts_with('[') && !trimmed.starts_with("[[") {
            if in_server {
                server_end_idx = Some(idx);
                in_server = false;
            }
            let sec = trimmed.split('#').next().unwrap_or("").trim();
            if sec == "[server]" {
                in_server = true;
                saw_server = true;
            }
            continue;
        }
        if !in_server || trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, _)) = trimmed.split_once('=') {
            match k.trim() {
                "port" => {
                    *line = format!("port = {}", port);
                    updated_port = true;
                }
                "sim_port" => {
                    *line = format!("sim_port = {}", sim_port);
                    updated_sim = true;
                }
                _ => {}
            }
        }
    }

    if saw_server {
        let mut insert_at = server_end_idx.unwrap_or(lines.len());
        while insert_at > 0 && lines[insert_at - 1].trim().is_empty() {
            insert_at -= 1;
        }
        let mut extra = Vec::new();
        if !updated_port {
            extra.push(format!("port = {}", port));
        }
        if !updated_sim {
            extra.push(format!("sim_port = {}", sim_port));
        }
        for (offset, item) in extra.into_iter().enumerate() {
            lines.insert(insert_at + offset, item);
        }
    } else {
        let syn_idx = lines.iter().position(|l| l.trim() == SYN_BEGIN);
        let block = vec![
            "[server]".to_string(),
            format!("port = {}", port),
            format!("sim_port = {}", sim_port),
            String::new(),
        ];
        if let Some(pos) = syn_idx {
            for (offset, item) in block.into_iter().enumerate() {
                lines.insert(pos + offset, item);
            }
        } else {
            if !lines.is_empty() && !lines.last().unwrap().trim().is_empty() {
                lines.push(String::new());
            }
            lines.extend(block);
        }
    }

    let mut out = lines.join("\n");
    if !out.ends_with('\n') {
        out.push('\n');
    }
    toml::from_str::<SwampToml>(&out)
        .map_err(|e| format!("写回端口前 TOML 校验失败，已中止保存: {}", e))?;

    if use_crlf {
        Ok(out.replace('\n', "\r\n"))
    } else {
        Ok(out)
    }
}

fn update_local_toml_ports_if_overridden(local_path: &Path, port: u16, sim_port: u16) -> Result<bool, String> {
    if !local_path.is_file() {
        return Ok(false);
    }
    let raw = fs::read_to_string(local_path)
        .map_err(|e| format!("读取 {} 失败: {}", local_path.display(), e))?;
    let clean = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
    let parsed: SwampToml = toml::from_str(clean)
        .map_err(|e| format!("解析 {} 失败: {}", local_path.display(), e))?;
    let has_override = parsed.local.port.is_some()
        || parsed.local.sim_port.is_some()
        || parsed.server.port.is_some()
        || parsed.server.sim_port.is_some();
    if !has_override {
        return Ok(false);
    }
    let use_crlf = raw.contains("\r\n");
    let norm = clean.replace("\r\n", "\n");
    let mut lines: Vec<String> = norm.lines().map(|l| l.to_string()).collect();
    let mut cur_sec = String::new();
    let mut in_ml_literal = false;
    let mut in_ml_basic = false;
    for line in &mut lines {
        if advance_toml_multiline_state(line, &mut in_ml_literal, &mut in_ml_basic) {
            continue;
        }
        let trimmed = line.trim();
        if trimmed.starts_with('[') && !trimmed.starts_with("[[") {
            cur_sec = trimmed.split('#').next().unwrap_or("").trim().to_string();
            continue;
        }
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if cur_sec == "[local]" || cur_sec == "[server]" {
            if let Some((k, _)) = trimmed.split_once('=') {
                match k.trim() {
                    "port" => *line = format!("port = {}", port),
                    "sim_port" => *line = format!("sim_port = {}", sim_port),
                    _ => {}
                }
            }
        }
    }
    let mut out = lines.join("\n");
    if !out.ends_with('\n') {
        out.push('\n');
    }
    toml::from_str::<SwampToml>(&out)
        .map_err(|e| format!("写回 privy/local.toml 前 TOML 校验失败: {}", e))?;
    let final_txt = if use_crlf {
        out.replace('\n', "\r\n")
    } else {
        out
    };
    crate::api_files::write_atomic(local_path, &final_txt, false)?;
    Ok(true)
}

/// 持久化本地端口与仿真端口至 `_build/swamp.toml`（若 `_build/privy/local.toml` 存在显式端口覆盖，同步更新避免遮蔽）
pub fn save_server_ports(cfg: &ServerConfig, port: u16, sim_port: u16) -> Result<String, String> {
    if port == 0 || sim_port == 0 {
        return Err("端口号必须在 1–65535 之间".to_string());
    }
    if port == sim_port {
        return Err(format!("本地端口与仿真端口不能相同 ({})", port));
    }

    let mut targets = Vec::new();
    let swamp_path = &cfg.swamp_toml_path;
    let raw = if swamp_path.is_file() {
        fs::read_to_string(swamp_path)
            .map_err(|e| format!("读取 swamp.toml 失败: {}", e))?
    } else {
        String::new()
    };
    let updated = update_toml_server_ports_text(&raw, port, sim_port)?;
    crate::api_files::write_atomic(swamp_path, &updated, false)?;
    targets.push("_build/swamp.toml");

    let local_path = cfg.privy_dir.join("local.toml");
    if update_local_toml_ports_if_overridden(&local_path, port, sim_port)? {
        targets.push("_build/privy/local.toml");
    }

    Ok(targets.join(" 与 "))
}
