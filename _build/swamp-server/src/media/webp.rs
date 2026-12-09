//! 截图批量缩放转 WebP（静态链接 libwebp）、原图归档、HTML 引用替换与剪贴板输出。

use chrono::Local;
use image::imageops::FilterType;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Instant;

use crate::api_files::{write_atomic, write_bytes_atomic};
use crate::config::{strip_verbatim_prefix, ServerConfig};

#[derive(Deserialize, Default, Debug, Clone)]
pub struct WebpOptions {
    pub max_width: Option<u32>,
    pub quality: Option<u8>,
    #[serde(default)]
    pub use_alt_output: bool,
    #[serde(default)]
    pub update_img_mapping: bool,
}

#[derive(Serialize, Debug, Clone)]
pub struct WebpSummary {
    pub total_images: usize,
    pub success_count: usize,
    pub fail_count: usize,
    pub original_bytes: u64,
    pub webp_bytes: u64,
    pub updated_html_count: usize,
    pub html_backup_dir: Option<String>,
    pub elapsed_ms: u128,
    pub generated_files: Vec<String>,
    pub clipboard_copied: bool,
    pub output_dir: String,
}

/// 为原图归档分配不覆盖旧文件的目标路径（若 `history/<orig_name>` 已存在则自动追加时间戳/序号）
pub fn resolve_unique_history_path(history_dir: &Path, orig_name: &str, stamp: &str) -> PathBuf {
    let direct = history_dir.join(orig_name);
    if !direct.exists() {
        return direct;
    }
    let p = Path::new(orig_name);
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(orig_name);
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");

    let make_candidate = |suffix: &str| -> PathBuf {
        if ext.is_empty() {
            history_dir.join(format!("{}_{}", stem, suffix))
        } else {
            history_dir.join(format!("{}_{}.{}", stem, suffix, ext))
        }
    };

    let first = make_candidate(stamp);
    if !first.exists() {
        return first;
    }
    for idx in 1..10000usize {
        let cand = make_candidate(&format!("{}_{}", stamp, idx));
        if !cand.exists() {
            return cand;
        }
    }
    first
}

/// 将单张静态图（JPG/PNG/静态GIF/WebP）按最大宽度缩放并静态链接 libwebp 有损编码
pub fn encode_image_to_webp(
    src_path: &Path,
    dst_path: &Path,
    max_width: u32,
    quality: u8,
) -> Result<u64, String> {
    let img = image::open(src_path)
        .map_err(|e| format!("读取图片失败 ({}): {}", src_path.display(), e))?;

    let resized = if max_width > 0 && img.width() > max_width {
        let new_h = ((img.height() as u64 * max_width as u64) / img.width().max(1) as u64).max(1) as u32;
        img.resize_exact(max_width, new_h, FilterType::Triangle)
    } else {
        img
    };

    let rgba = resized.to_rgba8();
    let encoder = ::webp::Encoder::from_rgba(rgba.as_raw(), rgba.width(), rgba.height());
    let encoded = encoder.encode(quality.clamp(1, 100) as f32);
    let bytes: &[u8] = &encoded;

    if let Some(parent) = dst_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建输出目录失败: {}", e))?;
    }
    write_bytes_atomic(dst_path, bytes)
        .map_err(|e| format!("写入 WebP 失败 ({}): {}", dst_path.display(), e))?;
    Ok(bytes.len() as u64)
}

/// 安全替换 HTML 笔记中的站内图片引用：跳过 `<code>...</code>` 块，且不改写 `http(s)://` 等外链 URL
pub(crate) fn replace_html_image_refs(
    text: &str,
    records: &HashMap<String, String>,
) -> (String, bool) {
    if records.is_empty() || text.is_empty() {
        return (text.to_string(), false);
    }
    static CODE_OPEN_RE: OnceLock<Regex> = OnceLock::new();
    static CODE_CLOSE_RE: OnceLock<Regex> = OnceLock::new();
    static IMG_TOKEN_RE: OnceLock<Regex> = OnceLock::new();

    let code_open_re = CODE_OPEN_RE.get_or_init(|| Regex::new(r"(?i)<code\b").unwrap());
    let code_close_re = CODE_CLOSE_RE.get_or_init(|| Regex::new(r"(?i)</code\s*>").unwrap());
    let img_re = IMG_TOKEN_RE.get_or_init(|| {
        Regex::new(r#"(?i)([^\s"'<>]+\.(?:jpg|jpeg|png|webp|gif))"#).unwrap()
    });

    let lower_records: HashMap<String, &str> = records
        .iter()
        .map(|(k, v)| (k.to_ascii_lowercase(), v.as_str()))
        .collect();

    let mut out = String::with_capacity(text.len());
    let mut changed = false;
    let mut in_code_block = false;

    for raw_line in text.split_inclusive('\n') {
        let opens_code = code_open_re.is_match(raw_line);
        let closes_code = code_close_re.is_match(raw_line);
        let skip_line = in_code_block || opens_code;
        if opens_code && !closes_code {
            in_code_block = true;
        } else if closes_code {
            in_code_block = false;
        }

        if skip_line {
            out.push_str(raw_line);
            continue;
        }

        let mut last = 0usize;
        for m in img_re.find_iter(raw_line) {
            let tok = m.as_str();
            if tok.contains(':') {
                continue;
            }
            let slash = tok.replace('\\', "/");
            let (prefix, fname) = match slash.rfind('/') {
                Some(idx) => {
                    let dir = &slash[..=idx];
                    let valid_rel = dir.starts_with("../gallery/")
                        || dir.starts_with("/gallery/")
                        || dir.starts_with("gallery/");
                    if !valid_rel {
                        continue;
                    }
                    (&tok[..=idx], &tok[idx + 1..])
                }
                None => ("", tok),
            };
            if let Some(&new_name) = lower_records.get(&fname.to_ascii_lowercase()) {
                out.push_str(&raw_line[last..m.start()]);
                out.push_str(prefix);
                out.push_str(new_name);
                last = m.end();
                changed = true;
            }
        }
        out.push_str(&raw_line[last..]);
    }

    (out, changed)
}

pub fn run_webp_batch(cfg: &ServerConfig, opts: WebpOptions) -> Result<WebpSummary, String> {
    let t0 = Instant::now();
    let max_width = opts.max_width.unwrap_or(cfg.img_max_width);
    let quality = opts.quality.unwrap_or(cfg.webp_quality).clamp(1, 100);

    let input_dir = cfg.img_input_dir.clone().ok_or_else(|| {
        "未配置 img_input_dir（请在 _build/privy/local.toml 配置截图输入目录）"
            .to_string()
    })?;
    if !input_dir.is_dir() {
        return Err(format!("截图输入目录不存在: {}", input_dir.display()));
    }

    let output_dir = if opts.use_alt_output {
        cfg.webp_output_dir2.clone().ok_or_else(|| {
            "已选择备用输出目录，但未配置 webp_output_dir2".to_string()
        })?
    } else {
        cfg.webp_output_dir.clone()
    };

    let history_dir = input_dir.join("history");
    fs::create_dir_all(&history_dir).map_err(|e| format!("创建 history 目录失败: {}", e))?;
    fs::create_dir_all(&output_dir).map_err(|e| format!("创建输出目录失败: {}", e))?;

    let mut no: u64 = Local::now()
        .format("%Y%m%d%H%M%S")
        .to_string()
        .parse()
        .unwrap_or(20260101000000);

    let mut entries: Vec<PathBuf> = fs::read_dir(&input_dir)
        .map_err(|e| format!("遍历输入目录失败: {}", e))?
        .filter_map(|e| e.ok().map(|x| x.path()))
        .filter(|p| {
            p.is_file()
                && p.extension()
                    .and_then(|e| e.to_str())
                    .map(|s| matches!(s.to_ascii_lowercase().as_str(), "jpg" | "jpeg" | "png"))
                    .unwrap_or(false)
        })
        .collect();
    entries.sort();

    let mut records: HashMap<String, String> = HashMap::new();
    let mut generated_files: Vec<String> = Vec::new();
    let mut total_images = 0usize;
    let mut success_count = 0usize;
    let mut fail_count = 0usize;
    let mut original_bytes = 0u64;
    let mut webp_bytes = 0u64;

    for path in entries {
        total_images += 1;
        let orig_name = path.file_name().unwrap().to_string_lossy().to_string();
        if let Ok(m) = fs::metadata(&path) {
            original_bytes += m.len();
        }

        while output_dir.join(format!("{}.webp", no)).exists() {
            no += 1;
        }
        let webp_name = format!("{}.webp", no);
        no += 1;
        let dst_path = output_dir.join(&webp_name);

        match encode_image_to_webp(&path, &dst_path, max_width, quality) {
            Ok(out_sz) => {
                webp_bytes += out_sz;
                records.insert(orig_name.to_ascii_lowercase(), webp_name.clone());
                generated_files.push(webp_name);

                let hist_stamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
                let hist_target = resolve_unique_history_path(&history_dir, &orig_name, &hist_stamp);
                if fs::rename(&path, &hist_target).is_err() {
                    // 跨盘符回退 copy + remove
                    if fs::copy(&path, &hist_target).is_ok() {
                        let _ = fs::remove_file(&path);
                    }
                }
                success_count += 1;
            }
            Err(e) => {
                eprintln!("[webp] 转换失败 ({}): {}", orig_name, e);
                fail_count += 1;
            }
        }
    }

    let mut updated_html_count = 0usize;
    let mut html_backup_dir: Option<String> = None;
    if opts.update_img_mapping && !records.is_empty() && cfg.html_dir.is_dir() {
        let exclude_res: Vec<Regex> = cfg
            .exclude_html_regex
            .iter()
            .filter_map(|p| Regex::new(p).ok())
            .collect();

        let mut pending_rewrites: Vec<(PathBuf, String, String, bool)> = Vec::new();
        if let Ok(rd) = fs::read_dir(&cfg.html_dir) {
            let mut html_paths: Vec<PathBuf> = rd
                .filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|p| p.is_file())
                .collect();
            html_paths.sort();

            for hp in html_paths {
                let fname = hp.file_name().unwrap().to_string_lossy().to_string();
                if !fname.to_ascii_lowercase().ends_with(".html") {
                    continue;
                }
                let stem = fname.strip_suffix(".html").unwrap_or(&fname);
                if exclude_res.iter().any(|re| re.is_match(stem)) {
                    continue;
                }
                if let Ok(raw) = fs::read_to_string(&hp) {
                    let has_bom = raw.starts_with('\u{FEFF}');
                    let clean = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
                    let (text, changed) = replace_html_image_refs(clean, &records);
                    if changed {
                        pending_rewrites.push((hp, fname, text, has_bom));
                    }
                }
            }
        }

        if !pending_rewrites.is_empty() {
            let stamp = Local::now().format("%Y%m%d_%H%M%S").to_string();
            let bdir = cfg.backup_dir.join(format!("webp_{}", stamp));
            fs::create_dir_all(&bdir)
                .map_err(|e| format!("创建 HTML 备份目录失败，已中止引用替换: {}", e))?;
            for (hp, fname, text, has_bom) in pending_rewrites {
                fs::copy(&hp, bdir.join(&fname))
                    .map_err(|e| format!("备份 {} 失败，已中止改写: {}", fname, e))?;
                write_atomic(&hp, &text, has_bom)
                    .map_err(|e| format!("写回 {} 失败: {}", fname, e))?;
                updated_html_count += 1;
            }
            html_backup_dir = Some(strip_verbatim_prefix(&bdir).to_string_lossy().into_owned());
        }
    }

    let mut clipboard_copied = false;
    if !generated_files.is_empty() {
        let clip_text = generated_files.join("\n") + "\n";
        if let Ok(mut cb) = arboard::Clipboard::new() {
            if cb.set_text(clip_text).is_ok() {
                clipboard_copied = true;
            }
        }
    }

    Ok(WebpSummary {
        total_images,
        success_count,
        fail_count,
        original_bytes,
        webp_bytes,
        updated_html_count,
        html_backup_dir,
        elapsed_ms: t0.elapsed().as_millis(),
        generated_files,
        clipboard_copied,
        output_dir: output_dir.to_string_lossy().into_owned(),
    })
}
