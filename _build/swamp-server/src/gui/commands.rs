//! 管理窗口 WM_COMMAND 交互命令分发。

use super::layout::*;
use super::treeview::*;
use super::win_helpers::*;
use super::*;

pub(super) unsafe fn handle_command(g: &mut GuiData, hwnd: HWND, id: u16, code: u16) {
    const EN_CHANGE: u16 = 0x0300;
    if id == IDC_EDIT_PACK_FILTER && code == EN_CHANGE {
        rebuild_pack_tree(g);
        return;
    }
    if id == IDC_CMB_PACK_PRESET && code == CBN_SELCHANGE {
        let idx = SendMessageW(g.hwnd_cmb_pack_preset, CB_GETCURSEL, 0, 0) as isize;
        if idx >= 0 && (idx as usize) < g.pack_presets.len() {
            if let Some(nm) = g.pack_presets[idx as usize].get("name").and_then(|v| v.as_str()) {
                set_window_text(g.hwnd_edit_preset_name, nm);
            }
        }
        return;
    }
    if id == IDC_CMB_PACK_MODE && code == CBN_SELCHANGE {
        let sel = SendMessageW(g.hwnd_cmb_pack_mode, CB_GETCURSEL, 0, 0) as i32;
        let need_md = sel == 1 || sel == 2;
        EnableWindow(g.hwnd_edit_pack_md_max, if need_md { 1 } else { 0 });
        let btn_lbl = match sel {
            1 => "生成 MD",
            2 => "打包 ZIP + MD",
            _ => "打包 ZIP",
        };
        set_window_text(g.hwnd_btn_pack_zip, btn_lbl);
        return;
    }

    match id {
        IDC_BTN_CLEAR_LOG => {
            g.state.logs.clear();
            set_window_text(g.hwnd_edit_log, "");
            update_log_header_and_button(g);
        }
        IDC_BTN_OPEN_SITE => {
            match g.state.issue_auth_code() {
                Ok(code) => {
                    let url = format!(
                        "http://localhost:{}/__auth?code={}",
                        g.state.config.port, code
                    );
                    crate::open_url_in_browser(&url, false);
                }
                Err(e) => g.state.logs.error(format!("[auth] 生成一次性授权码失败: {}", e)),
            }
        }
        IDC_BTN_GEN => {
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            std::thread::spawn(move || {
                let _busy = st.runtime.begin_op();
                let eff_cfg = st.effective_config();
                match crate::builder::run_gen_with_logger(&eff_cfg, Some(&st.logs)) {
                    Ok(()) => {
                        spawn_load_synonyms_data(st.config.clone(), mailbox.clone(), false);
                        spawn_load_backup_tree(st.config.clone(), mailbox);
                    }
                    Err(e) => st.logs.error(format!("[gen] 构建失败: {}", e)),
                }
            });
        }
        IDC_BTN_GEN_PUSH | IDC_BTN_PUSH => {
            let run_gen_first = id == IDC_BTN_GEN_PUSH;
            let commit_msg = get_window_text_string(g.hwnd_edit_commit).trim().to_string();
            if commit_msg.is_empty() {
                let m = to_wide("请先输入 Commit 说明。");
                let t = to_wide("提示");
                MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                return;
            }
            let Some(_push_guard) = g.mailbox.try_acquire_flag(BusySlot::Push) else {
                g.state.logs.warn("[git] 已有提交推送任务正在运行，请等待完成后重试");
                return;
            };
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            std::thread::spawn(move || {
                let _push_guard = _push_guard;
                let _busy = st.runtime.begin_op();
                let eff_cfg = st.effective_config();
                let res = crate::services::git_push::execute_git_push(
                    &eff_cfg,
                    crate::services::git_push::GitPushOptions {
                        run_gen_first,
                        commit_msg: &commit_msg,
                    },
                    Some(&st.logs),
                    || {
                        spawn_load_synonyms_data(st.config.clone(), mailbox.clone(), false);
                        spawn_load_backup_tree(st.config.clone(), mailbox.clone());
                    },
                );
                match res {
                    Ok(()) => {
                        mailbox.post(WM_APP_CLEAR_COMMIT, 0, 0);
                    }
                    Err(e) => st.logs.error(e),
                }
            });
        }
        IDC_BTN_SAVE_PORTS => {
            let raw_port = get_window_text_string(g.hwnd_edit_port).trim().to_string();
            let raw_sim = get_window_text_string(g.hwnd_edit_sim_port).trim().to_string();
            let new_port = raw_port.parse::<u16>().ok().filter(|&p| p > 0);
            let new_sim = raw_sim.parse::<u16>().ok().filter(|&p| p > 0);
            let (Some(np), Some(ns)) = (new_port, new_sim) else {
                let m = to_wide("请输入有效的端口号（1–65535）。");
                let t = to_wide("端口校验失败");
                MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                return;
            };
            if np == ns {
                let m = to_wide(&format!("本地端口与仿真端口不能相同 ({})。", np));
                let t = to_wide("端口校验失败");
                MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                return;
            }
            match crate::config::save_server_ports(&g.state.config, np, ns) {
                Ok(saved_to) => {
                    let prev_sim = g.state.current_sim_port();
                    let local_changed = np != g.state.config.port;
                    let sim_changed = ns != prev_sim;
                    g.state.set_live_sim_port(ns);
                    set_window_text(g.hwnd_btn_sim, &format!("sim ({})", ns));
                    let mut note = format!("[config] 端口已保存至 {} (本地={}, 仿真={})", saved_to, np, ns);
                    if sim_changed {
                        note.push_str("；sim 按钮已更新，请执行一次 gen 同步前端仿真端口识别");
                    }
                    if local_changed {
                        note.push_str("；本地端口将在重启 swamp.exe 后生效");
                    }
                    g.state.logs.info(note);

                    let prompt = match (local_changed, sim_changed) {
                        (true, true) => format!(
                            "端口已保存至 {} (本地={}, 仿真={})。\n\n本地端口需重启生效；仿真端口还需执行一次 gen 同步前端。\n\n是否立即重启 swamp.exe？",
                            saved_to, np, ns
                        ),
                        (true, false) => format!(
                            "端口已保存至 {} (本地={}, 仿真={})。\n\n本地端口变更需重启 swamp.exe 生效。\n\n是否立即重启 swamp.exe？",
                            saved_to, np, ns
                        ),
                        (false, true) => format!(
                            "端口已保存至 {} (本地={}, 仿真={})。\n\nsim 按钮已更新（提示：需执行一次 gen 同步前端仿真端口）。\n\n是否立即重启 swamp.exe？",
                            saved_to, np, ns
                        ),
                        (false, false) => format!(
                            "端口已保存至 {} (本地={}, 仿真={})。\n\n是否立即重启 swamp.exe？",
                            saved_to, np, ns
                        ),
                    };
                    let msg_w = to_wide(&prompt);
                    let title_w = to_wide("端口已保存");
                    if MessageBoxW(
                        hwnd,
                        msg_w.as_ptr(),
                        title_w.as_ptr(),
                        MB_YESNO | MB_ICONQUESTION_OR_INFO,
                    ) == IDYES
                    {
                        g.state.logs.info("[config] 正在重启 swamp.exe 以应用端口配置...");
                        begin_safe_close(g, hwnd, WindowExitAction::RestartSelf);
                    }
                }
                Err(e) => {
                    g.state.logs.error(format!("[config] 保存端口失败: {}", e));
                    let m = to_wide(&format!("保存端口失败：\n{}", e));
                    let t = to_wide("保存失败");
                    MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                }
            }
        }
        IDC_BTN_SIM => {
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            std::thread::spawn(move || {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                let Ok(exe) = std::env::current_exe() else {
                    st.logs.error("[sim] 无法定位 swamp.exe");
                    return;
                };
                mailbox.kill_sim_child();
                let sim_port = st.current_sim_port();
                if sim_port == st.config.port {
                    st.logs.error(format!(
                        "[sim] 仿真端口 sim_port={} 与主服务端口冲突，请修改 _build/swamp.toml 后重试",
                        sim_port
                    ));
                    return;
                }
                let kill_cmd = format!(
                    "Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort {} -State Listen -ErrorAction SilentlyContinue | ForEach-Object {{ Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue | Where-Object {{ $_.ProcessName -eq 'swamp' }} | Stop-Process -Force -ErrorAction SilentlyContinue }}",
                    sim_port
                );
                let _ = Command::new("powershell")
                    .args(["-NoProfile", "-Command", &kill_cmd])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status();

                match Command::new(&exe)
                    .args([
                        "sim",
                        "--port",
                        &sim_port.to_string(),
                        "--log-level",
                        "info",
                        "--open",
                    ])
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                {
                    Ok(child) => {
                        if let Ok(mut slot) = mailbox.sim_child.lock() {
                            *slot = Some(child);
                        }
                        st.logs.info(format!(
                            "[sim] 已启动线上仿真 http://localhost:{}（隐身窗口，关闭本窗口时自动停止）",
                            sim_port
                        ));
                    }
                    Err(e) => st.logs.error(format!("[sim] 启动仿真失败: {}", e)),
                }
            });
        }
        IDC_BTN_SELFCHECK => {
            let st = g.state.clone();
            std::thread::spawn(move || {
                st.logs.info("[selfcheck] 开始运行自检");
                let _ = run_selftest_with_logger(Some(&st.logs));
            });
        }
        IDC_BTN_ROOT => {
            let root = strip_verbatim_prefix(&g.state.config.repo_root);
            let _ = Command::new("explorer.exe").arg(&root).spawn();
        }
        IDC_BTN_REAUTH => {
            g.state.runtime.reauth_notify.notify_one();
            g.state
                .logs
                .info("[tasks] 已发起 Google Tasks 重新授权，请在浏览器中完成");
        }
        IDC_BTN_NEW => {
            let title = get_window_text_string(g.hwnd_edit_new_title).trim().to_string();
            let category = get_window_text_string(g.hwnd_edit_new_cat).trim().to_string();
            let open_ed = is_checked(g.hwnd_chk_new_open);
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            std::thread::spawn(move || {
                let _busy = st.runtime.begin_op();
                match create_new_html(&st.config, &title, &category) {
                    Ok(created) => {
                        let clean = strip_verbatim_prefix(&created);
                        let path_s = clean.to_string_lossy().into_owned();
                        st.logs.info(format!("[new] 已新建页面: {}", path_s));
                        mailbox.post(WM_APP_CLEAR_NEW_TITLE, 0, 0);
                        if open_ed {
                            if let Err(e) = spawn_vscode(&st.config.vscode_path, &[path_s]) {
                                st.logs.warn(format!("[new] 打开 VS Code 失败: {}", e));
                            }
                        }
                    }
                    Err(e) => st.logs.error(format!("[new] 创建失败: {}", e)),
                }
            });
        }
        IDC_BTN_WEBP => {
            let Some(_webp_guard) = g.mailbox.try_acquire_flag(BusySlot::Webp) else {
                g.state.logs.warn("[webp] 已有批量转换任务正在运行，请等待完成后重试");
                return;
            };
            let max_w: Option<u32> = get_window_text_string(g.hwnd_edit_webp_w).trim().parse().ok();
            let quality: Option<u8> = get_window_text_string(g.hwnd_edit_webp_q).trim().parse().ok();
            let use_alt = is_checked(g.hwnd_chk_webp_alt);
            let update_map = is_checked(g.hwnd_chk_webp_map);
            let st = g.state.clone();
            std::thread::spawn(move || {
                let _webp_guard = _webp_guard;
                let _busy = st.runtime.begin_op();
                st.logs.info("[webp] 开始批量转换 WebP");
                match run_webp_batch(
                    &st.config,
                    WebpOptions {
                        max_width: max_w,
                        quality,
                        use_alt_output: use_alt,
                        update_img_mapping: update_map,
                    },
                ) {
                    Ok(s) => {
                        st.logs.info(format!(
                            "[webp] 转换完成: 成功 {}/{} | {} -> {} | 更新 HTML: {} | 剪贴板: {} | {}ms",
                            s.success_count,
                            s.total_images,
                            format_bytes(s.original_bytes),
                            format_bytes(s.webp_bytes),
                            s.updated_html_count,
                            if s.clipboard_copied { "已复制" } else { "未复制" },
                            s.elapsed_ms
                        ));
                        if let Some(ref bdir) = s.html_backup_dir {
                            st.logs.info(format!("[webp] 已在改写前备份受影响 HTML 至: {}", bdir));
                        }
                    }
                    Err(e) => st.logs.error(format!("[webp] 转换失败: {}", e)),
                }
            });
        }
        IDC_BTN_KEEP => {
            let Some(_keep_guard) = g.mailbox.try_acquire_flag(BusySlot::Keep) else {
                g.state.logs.warn("[keep] 已有 Keep 导入任务正在运行，请等待完成后重试");
                return;
            };
            let sel = SendMessageW(g.hwnd_cmb_keep_mode, CB_GETCURSEL, 0, 0) as i32;
            let mode = if sel == 1 { "merge" } else { "single" }.to_string();
            let tag_name = get_window_text_string(g.hwnd_edit_keep_tag).trim().to_string();
            let category = get_window_text_string(g.hwnd_edit_keep_cat).trim().to_string();
            let st = g.state.clone();
            std::thread::spawn(move || {
                let _keep_guard = _keep_guard;
                let _busy = st.runtime.begin_op();
                st.logs.info(format!("[keep] 开始导入 Keep 笔记 ({})", mode));
                match run_keep2html(
                    &st.config,
                    KeepOptions {
                        mode,
                        tag_name,
                        category,
                    },
                ) {
                    Ok(s) => st.logs.info(format!(
                        "[keep] 导入完成 ({}): 生成 {} 篇，图片 {} 张",
                        s.zip_file,
                        s.generated_pages.len(),
                        s.processed_images
                    )),
                    Err(e) => st.logs.error(format!("[keep] 导入失败: {}", e)),
                }
            });
        }
        // --- Tab 1 命令 ---
        IDC_CHK_PACK_MORE | IDC_BTN_PACK_REFRESH => {
            let more = is_checked(g.hwnd_chk_pack_more);
            spawn_load_pack_tree(
                g.state.config.clone(),
                g.state.logs.clone(),
                g.mailbox.clone(),
                more,
            );
        }
        IDC_BTN_PACK_CLEAR => {
            g.pack_checked.clear();
            rebuild_pack_tree(g);
        }
        IDC_BTN_PRESET_ONLY | IDC_BTN_PRESET_ADD => {
            let idx = SendMessageW(g.hwnd_cmb_pack_preset, CB_GETCURSEL, 0, 0) as isize;
            if idx >= 0 && (idx as usize) < g.pack_presets.len() {
                if id == IDC_BTN_PRESET_ONLY {
                    g.pack_checked.clear();
                }
                let preset = &g.pack_presets[idx as usize];
                let existing: HashSet<&str> =
                    g.pack_all_files.iter().map(|f| f.rel.as_str()).collect();
                if let Some(paths) = preset.get("paths").and_then(|v| v.as_array()) {
                    for p in paths {
                        if let Some(s) = p.as_str() {
                            if existing.contains(s) {
                                g.pack_checked.insert(s.to_string());
                            }
                        }
                    }
                }
                if let Some(globs) = preset.get("globs").and_then(|v| v.as_array()) {
                    for gl in globs {
                        if let Some(gs) = gl.as_str() {
                            if let Ok(gobj) = globset::GlobBuilder::new(gs)
                                .literal_separator(true)
                                .build()
                            {
                                let m = gobj.compile_matcher();
                                for f in &g.pack_all_files {
                                    if m.is_match(&f.rel) {
                                        g.pack_checked.insert(f.rel.clone());
                                    }
                                }
                            }
                        }
                    }
                }
                rebuild_pack_tree(g);
            }
        }
        IDC_BTN_GIT_MOD => {
            let mods = pack_apply::list_git_modified(&g.state.config);
            let existing: HashSet<&str> =
                g.pack_all_files.iter().map(|f| f.rel.as_str()).collect();
            let mut matched = 0usize;
            let mut skipped = 0usize;
            for m in mods {
                if existing.contains(m.as_str()) {
                    g.pack_checked.insert(m);
                    matched += 1;
                } else {
                    skipped += 1;
                }
            }
            if matched == 0 {
                if skipped > 0 {
                    g.state.logs.info(format!(
                        "[pack] Git 改动中的 {} 个文件均不在当前可见源码树内（可勾选「更多目录」后重试）",
                        skipped
                    ));
                } else {
                    g.state
                        .logs
                        .info("[pack] 当前 Git 工作区没有可选的改动文件");
                }
            } else {
                if skipped > 0 {
                    g.state.logs.info(format!(
                        "[pack] 已选中 {} 个 Git 改动源码文件（跳过 {} 个隐藏或生成产物）",
                        matched, skipped
                    ));
                }
                rebuild_pack_tree(g);
            }
        }
        IDC_BTN_PACK_ZIP => {
            let existing: HashSet<&str> =
                g.pack_all_files.iter().map(|f| f.rel.as_str()).collect();
            let paths: Vec<String> = g
                .pack_checked
                .iter()
                .filter(|p| existing.contains(p.as_str()))
                .cloned()
                .collect();
            if paths.is_empty() {
                let m = to_wide("请先在目录树中勾选至少一个文件。");
                let t = to_wide("提示");
                MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONINFORMATION);
                return;
            }
            let mode_sel = SendMessageW(g.hwnd_cmb_pack_mode, CB_GETCURSEL, 0, 0) as i32;
            let mode = match mode_sel {
                1 => pack_apply::PackMode::MdOnly,
                2 => pack_apply::PackMode::ZipAndMd,
                _ => pack_apply::PackMode::ZipOnly,
            };
            let need_md = matches!(mode, pack_apply::PackMode::MdOnly | pack_apply::PackMode::ZipAndMd);
            let max_md_kb: usize = if need_md {
                let raw_kb = get_window_text_string(g.hwnd_edit_pack_md_max)
                    .trim()
                    .to_string();
                match raw_kb.parse::<usize>() {
                    Ok(v) if (10..=51200).contains(&v) => v,
                    _ => {
                        let m = to_wide("单文件上限请输入 10 到 51200 之间的整数（单位 KB，建议 150-300）。");
                        let t = to_wide("参数无效");
                        MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                        return;
                    }
                }
            } else {
                200
            };
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            std::thread::spawn(move || {
                let _busy = st.runtime.begin_op();
                match pack_apply::create_pack_zip_with_options(
                    &st.config, &paths, mode, max_md_kb,
                ) {
                    Ok(res) => {
                        if let (Some(ref zname), Some(ref zpath)) = (&res.zip_name, &res.zip_path) {
                            st.logs.info(format!(
                                "[pack] 打包完成: {} ({} 个文件, {}) -> {}",
                                zname,
                                res.packed_count,
                                format_bytes(res.zip_size),
                                zpath
                            ));
                        }
                        if let Some(ref md_dir) = res.md_dir {
                            let bin_note = if res.md_skipped_binary > 0 {
                                format!("，跳过二进制 {} 个", res.md_skipped_binary)
                            } else {
                                String::new()
                            };
                            st.logs.info(format!(
                                "[pack] 已生成 {} 份 Markdown（{} 个文件，上限 {} KB{}）-> {}",
                                res.md_files.len(),
                                res.packed_count,
                                max_md_kb,
                                bin_note,
                                md_dir
                            ));
                        }
                        spawn_load_downloads_tree(mailbox);
                    }
                    Err(e) => st.logs.error(format!("[pack] 打包失败: {}", e)),
                }
            });
        }
        // --- Tab 2 命令 ---
        IDC_BTN_APPLY_BROWSE => {
            let dl_dir = pack_apply::resolve_downloads_dir();
            if let Some(chosen) = open_file_dialog(
                hwnd,
                "ZIP 补丁包 (*.zip)",
                "*.zip",
                dl_dir.as_deref(),
            ) {
                spawn_load_zip_file(
                    g.state.config.clone(),
                    g.state.logs.clone(),
                    g.mailbox.clone(),
                    chosen,
                );
            }
        }
        IDC_CHK_APPLY_BUILD => {
            if is_checked(g.hwnd_chk_apply_build) {
                let unviewed = unviewed_dangerous_selected(g);
                if !unviewed.is_empty() {
                    set_checked(g.hwnd_chk_apply_build, false);
                    EnableWindow(g.hwnd_chk_apply_build, 0);
                    g.state.logs.warn(format!(
                        "[apply] 请先双击查看以下 {} 个构建配置类文件的差异，再勾选自动编译:\n  {}",
                        unviewed.len(),
                        unviewed.join("\n  ")
                    ));
                }
            }
        }
        IDC_BTN_APPLY_EXEC => {
            if g.apply_zip_bytes.is_empty() || g.apply_checked.is_empty() {
                return;
            }
            if g.mailbox.slot_flag(BusySlot::ApplyRollback).load(Ordering::SeqCst) {
                g.state.logs.warn("[apply] 已有回填、回滚或备份清理任务正在运行，请等待完成后重试");
                return;
            }
            let selected: Vec<String> = g.apply_checked.iter().cloned().collect();
            let auto_bak = is_checked(g.hwnd_chk_apply_bak);
            let fix_enc = is_checked(g.hwnd_chk_apply_enc);
            let unviewed_danger = unviewed_dangerous_selected(g);
            let unviewed_site = unviewed_site_code_selected(g);
            let build_and_exit =
                is_checked(g.hwnd_chk_apply_build) && unviewed_danger.is_empty();

            let dangerous_selected: Vec<String> = g
                .apply_entries
                .iter()
                .filter(|e| !e.blocked && e.is_dangerous && g.apply_checked.contains(&e.rel))
                .map(|e| e.rel.clone())
                .collect();
            let site_code_selected: Vec<String> = g
                .apply_entries
                .iter()
                .filter(|e| !e.blocked && e.is_site_code && g.apply_checked.contains(&e.rel))
                .map(|e| e.rel.clone())
                .collect();

            let mut unviewed_all: Vec<String> = Vec::new();
            unviewed_all.extend(unviewed_danger.iter().cloned());
            unviewed_all.extend(unviewed_site.iter().cloned());

            let reviewed_for_service: Option<HashSet<String>> = if !unviewed_all.is_empty() {
                let warn_msg = format!(
                    "以下 {} 个构建配置或同源站点代码尚未双击查看 Diff：\n\n  - {}\n\n这些文件拥有本地写接口或编译执行权限，强烈建议先双击核对差异。\n如本机未安装 VS Code 或确认来源可信，选“是”强制跳过审阅直接写入；选“否”取消。",
                    unviewed_all.len(),
                    unviewed_all.join("\n  - ")
                );
                let warn_w = to_wide(&warn_msg);
                let warn_t = to_wide("未审阅高危/站点代码确认");
                if MessageBoxW(hwnd, warn_w.as_ptr(), warn_t.as_ptr(), MB_YESNO | MB_ICONWARNING)
                    != IDYES
                {
                    return;
                }
                None
            } else {
                if !dangerous_selected.is_empty() || !site_code_selected.is_empty() {
                    let mut list = Vec::new();
                    list.extend(dangerous_selected.iter().cloned());
                    list.extend(site_code_selected.iter().cloned());
                    let action_note = if build_and_exit {
                        "\n\n已勾选回填后退出并运行 build.bat。\n选择“是”写入选中文件后退出并启动 build.bat；选择“否”取消。"
                    } else {
                        "\n\n选择“是”写入选中文件；选择“否”取消。"
                    };
                    let warn_msg = format!(
                        "已选 {} 个文件，其中以下 {} 个构建配置/站点代码均已查看差异：\n\n  - {}{}",
                        selected.len(),
                        list.len(),
                        list.join("\n  - "),
                        action_note
                    );
                    let warn_w = to_wide(&warn_msg);
                    let warn_t = to_wide("高危/站点代码回填确认");
                    if MessageBoxW(hwnd, warn_w.as_ptr(), warn_t.as_ptr(), MB_YESNO | MB_ICONWARNING)
                        != IDYES
                    {
                        return;
                    }
                } else {
                    let confirm_msg = if build_and_exit {
                        format!(
                            "将按仓库路径写入选中的 {} 个文件，完成后退出 swamp.exe 并启动 build.bat。确认继续？",
                            selected.len()
                        )
                    } else {
                        format!("将按仓库路径写入选中的 {} 个文件。确认继续？", selected.len())
                    };
                    let confirm_w = to_wide(&confirm_msg);
                    let title_w = to_wide("确认回填");
                    if MessageBoxW(
                        hwnd,
                        confirm_w.as_ptr(),
                        title_w.as_ptr(),
                        MB_YESNO | MB_ICONQUESTION_OR_INFO,
                    ) != IDYES
                    {
                        return;
                    }
                }
                Some(g.apply_diff_viewed.clone())
            };

            let Some(_apply_guard) = g.mailbox.try_acquire_flag(BusySlot::ApplyRollback) else {
                g.state.logs.warn("[apply] 已有回填、回滚或备份清理任务正在运行，请等待完成后重试");
                return;
            };
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            let zname = g.apply_zip_name.clone();
            let zbytes = g.apply_zip_bytes.clone();
            let more = is_checked(g.hwnd_chk_pack_more);

            std::thread::spawn(move || {
                let _apply_guard = _apply_guard;
                let apply_res = {
                    let _busy = st.runtime.begin_op();
                    pack_apply::execute_apply_zip(
                        &st.config,
                        &zname,
                        &zbytes,
                        &selected,
                        auto_bak,
                        fix_enc,
                        reviewed_for_service.as_ref(),
                    )
                };
                match apply_res {
                    Ok(res) => {
                        st.logs.info(format!(
                            "[apply] 回填成功: 覆盖 {} 个, 新增 {} 个 (备份: {})",
                            res.overwritten, res.created, res.backup_name
                        ));
                        if build_and_exit {
                            let crate_dir = strip_verbatim_prefix(&st.config.build_dir.join("swamp-server"));
                            let build_bat = crate_dir.join("build.bat");
                            if !build_bat.is_file() {
                                st.logs.error(format!(
                                    "[apply] 未找到 {}，已取消自动退出",
                                    build_bat.display()
                                ));
                                return;
                            }
                            if let Ok(mut slot) = mailbox.pending_build_handoff.lock() {
                                *slot = Some((crate_dir, build_bat));
                            }
                            st.logs.info("[apply] 回填完成，正在关闭服务并启动 build.bat");
                            mailbox.post(WM_APP_EXIT_AND_BUILD, 0, 0);
                        } else {
                            spawn_load_backups(st.config.clone(), mailbox.clone());
                            spawn_load_backup_tree(st.config.clone(), mailbox.clone());
                            spawn_load_pack_tree(st.config.clone(), st.logs.clone(), mailbox, more);
                        }
                    }
                    Err(e) => st.logs.error(format!("[apply] 回填失败: {}", e)),
                }
            });
        }
        IDC_BTN_BAK_REFRESH => {
            spawn_load_backups(g.state.config.clone(), g.mailbox.clone());
            spawn_load_backup_tree(g.state.config.clone(), g.mailbox.clone());
            spawn_load_downloads_tree(g.mailbox.clone());
        }
        IDC_BTN_DL_OPEN => {
            if let Some(dl_dir) = g
                .downloads_dir
                .clone()
                .or_else(pack_apply::resolve_downloads_dir)
            {
                let clean = strip_verbatim_prefix(&dl_dir);
                let _ = Command::new("explorer.exe").arg(&clean).spawn();
            } else {
                g.state.logs.warn("[downloads] 未找到系统下载目录");
            }
        }
        IDC_BTN_DL_DEL => {
            if g.downloads_checked.is_empty() {
                return;
            }
            if g.mailbox.slot_flag(BusySlot::DownloadsCleanup).load(Ordering::SeqCst) {
                g.state.logs.warn("[downloads] 已有下载目录清理任务正在运行，请等待完成后重试");
                return;
            }
            let selected: Vec<String> = g.downloads_checked.iter().cloned().collect();
            let mut file_bytes = 0u64;
            let mut dir_cnt = 0usize;
            for it in &g.downloads_items {
                if g.downloads_checked.contains(&it.rel) {
                    if it.is_dir {
                        dir_cnt += 1;
                    } else {
                        file_bytes = file_bytes.saturating_add(it.size);
                    }
                }
            }
            let extra_dir = if dir_cnt > 0 {
                format!("，含 {} 个整个文件夹", dir_cnt)
            } else {
                String::new()
            };
            let msg_w = to_wide(&format!(
                "将永久删除下载目录中选中的 {} 项（文件共 {}{}），不经过回收站且无法恢复。确认继续？",
                selected.len(),
                format_bytes(file_bytes),
                extra_dir
            ));
            let title_w = to_wide("确认清理下载目录");
            if MessageBoxW(
                hwnd,
                msg_w.as_ptr(),
                title_w.as_ptr(),
                MB_YESNO | MB_ICONWARNING,
            ) != IDYES
            {
                return;
            }
            let Some(_dl_guard) = g.mailbox.try_acquire_flag(BusySlot::DownloadsCleanup) else {
                g.state.logs.warn("[downloads] 已有下载目录清理任务正在运行，请等待完成后重试");
                return;
            };
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            std::thread::spawn(move || {
                let _dl_guard = _dl_guard;
                let _busy = st.runtime.begin_op();
                match pack_apply::delete_downloads_items(&selected) {
                    Ok((files, dirs, freed)) => {
                        st.logs.info(format!(
                            "[downloads] 已清理 {} 个文件、{} 个目录，释放 {}",
                            files,
                            dirs,
                            format_bytes(freed)
                        ));
                        spawn_load_downloads_tree(mailbox);
                    }
                    Err(e) => st.logs.error(format!("[downloads] 清理失败: {}", e)),
                }
            });
        }
        IDC_BTN_BACKUP_OPEN => {
            let dir = strip_verbatim_prefix(&g.state.config.backup_dir);
            let _ = std::fs::create_dir_all(&dir);
            let _ = Command::new("explorer.exe").arg(&dir).spawn();
        }
        IDC_BTN_BACKUP_DEL => {
            if g.backup_checked.is_empty() {
                return;
            }
            if g.mailbox.slot_flag(BusySlot::ApplyRollback).load(Ordering::SeqCst) {
                g.state.logs.warn("[backup] 已有回填、回滚或备份清理任务正在运行，请等待完成后重试");
                return;
            }
            let selected: Vec<String> = g.backup_checked.iter().cloned().collect();
            let sel_bytes: u64 = g
                .backup_items
                .iter()
                .filter(|it| g.backup_checked.contains(&it.rel))
                .map(|it| it.size)
                .sum();
            let msg_w = to_wide(&format!(
                "将永久删除备份目录中选中的 {} 项（共 {}），无法恢复。删除 ai_apply_* 会同时移除对应回滚快照。确认继续？",
                selected.len(),
                format_bytes(sel_bytes)
            ));
            let title_w = to_wide("确认清理备份目录");
            if MessageBoxW(
                hwnd,
                msg_w.as_ptr(),
                title_w.as_ptr(),
                MB_YESNO | MB_ICONWARNING,
            ) != IDYES
            {
                return;
            }
            let Some(_bak_guard) = g.mailbox.try_acquire_flag(BusySlot::ApplyRollback) else {
                g.state.logs.warn("[backup] 已有回填、回滚或备份清理任务正在运行，请等待完成后重试");
                return;
            };
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            std::thread::spawn(move || {
                let _bak_guard = _bak_guard;
                let _busy = st.runtime.begin_op();
                match pack_apply::delete_backup_items(&st.config, &selected) {
                    Ok((files, dirs, freed)) => {
                        st.logs.info(format!(
                            "[backup] 已清理 {} 个文件、{} 个空目录，释放 {}",
                            files,
                            dirs,
                            format_bytes(freed)
                        ));
                        spawn_load_backups(st.config.clone(), mailbox.clone());
                        spawn_load_backup_tree(st.config.clone(), mailbox);
                    }
                    Err(e) => st.logs.error(format!("[backup] 清理失败: {}", e)),
                }
            });
        }
        IDC_BTN_ROLLBACK => {
            let idx = SendMessageW(g.hwnd_cmb_rollback, CB_GETCURSEL, 0, 0) as isize;
            if idx < 0 || (idx as usize) >= g.backups.len() {
                return;
            }
            if g.mailbox.slot_flag(BusySlot::ApplyRollback).load(Ordering::SeqCst) {
                g.state.logs.warn("[rollback] 已有回填、回滚或备份清理任务正在运行，请等待完成后重试");
                return;
            }
            let b = g.backups[idx as usize].clone();
            let msg_w = to_wide(&format!(
                "将回滚到快照 {}：还原 {} 个已覆盖文件，并删除 {} 个新增文件。确认继续？",
                b.name, b.overwritten_count, b.created_count
            ));
            let title_w = to_wide("确认回滚");
            if MessageBoxW(
                hwnd,
                msg_w.as_ptr(),
                title_w.as_ptr(),
                MB_YESNO | MB_ICONWARNING,
            ) != IDYES
            {
                return;
            }
            let Some(_rb_guard) = g.mailbox.try_acquire_flag(BusySlot::ApplyRollback) else {
                g.state.logs.warn("[rollback] 已有回填、回滚或备份清理任务正在运行，请等待完成后重试");
                return;
            };
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            let more = is_checked(g.hwnd_chk_pack_more);
            std::thread::spawn(move || {
                let _rb_guard = _rb_guard;
                let _busy = st.runtime.begin_op();
                match pack_apply::rollback_apply_backup(&st.config, &b.name) {
                    Ok((restored, removed)) => {
                        st.logs.info(format!(
                            "[rollback] 已回滚 {}: 还原 {} 个，清理新增 {} 个",
                            b.name, restored, removed
                        ));
                        spawn_load_pack_tree(st.config.clone(), st.logs.clone(), mailbox, more);
                    }
                    Err(e) => st.logs.error(format!("[rollback] 回滚失败: {}", e)),
                }
            });
        }
        IDC_BTN_PRESET_SAVE => {
            let name = get_window_text_string(g.hwnd_edit_preset_name).trim().to_string();
            if name.is_empty() {
                let m = to_wide("请先输入预设名称。");
                let t = to_wide("提示");
                MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                return;
            }
            let mut paths: Vec<String> = g.pack_checked.iter().cloned().collect();
            paths.sort();
            if paths.is_empty() {
                let m = to_wide("请先勾选至少一个文件再保存预设。");
                let t = to_wide("提示");
                MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                return;
            }
            let new_obj = serde_json::json!({ "name": name, "paths": paths });
            if let Some(pos) = g
                .pack_presets
                .iter()
                .position(|p| p.get("name").and_then(|v| v.as_str()) == Some(name.as_str()))
            {
                g.pack_presets[pos] = new_obj;
            } else {
                g.pack_presets.push(new_obj);
            }
            match crate::config::save_pack_presets(&g.state.config, &g.pack_skip_regex, &g.pack_presets) {
                Ok(()) => {
                    g.state.logs.info(format!("[pack] 已保存预设「{}」至 swamp.toml", name));
                    let more = is_checked(g.hwnd_chk_pack_more);
                    spawn_load_pack_tree(
                        g.state.config.clone(),
                        g.state.logs.clone(),
                        g.mailbox.clone(),
                        more,
                    );
                }
                Err(e) => g.state.logs.error(format!("[pack] 保存预设失败: {}", e)),
            }
        }
        IDC_BTN_PRESET_DEL => {
            let idx = SendMessageW(g.hwnd_cmb_pack_preset, CB_GETCURSEL, 0, 0) as isize;
            if idx < 0 || (idx as usize) >= g.pack_presets.len() {
                return;
            }
            let pname = g.pack_presets[idx as usize]
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let msg_w = to_wide(&format!("确定删除预设「{}」吗？", pname));
            let ttl_w = to_wide("确认删除预设");
            if MessageBoxW(hwnd, msg_w.as_ptr(), ttl_w.as_ptr(), MB_YESNO | MB_ICONWARNING) != IDYES {
                return;
            }
            g.pack_presets.remove(idx as usize);
            match crate::config::save_pack_presets(&g.state.config, &g.pack_skip_regex, &g.pack_presets) {
                Ok(()) => {
                    g.state.logs.info(format!("[pack] 已删除预设「{}」", pname));
                    let more = is_checked(g.hwnd_chk_pack_more);
                    spawn_load_pack_tree(
                        g.state.config.clone(),
                        g.state.logs.clone(),
                        g.mailbox.clone(),
                        more,
                    );
                }
                Err(e) => g.state.logs.error(format!("[pack] 删除预设失败: {}", e)),
            }
        }
        IDC_BTN_SYN_SAVE => {
            let raw = get_window_text_string(g.hwnd_edit_syn_custom).replace("\r\n", "\n");
            match crate::config::save_synonyms_custom_json(&g.state.config, &raw) {
                Ok(pretty) => {
                    let crlf = pretty.replace('\n', "\r\n");
                    set_window_text(g.hwnd_edit_syn_custom, &crlf);
                    g.state.logs.info("[synonyms] 自定义同义词已校验并保存至 _build/swamp.toml");
                }
                Err(e) => {
                    g.state.logs.error(format!("[synonyms] 保存失败: {}", e));
                    let mw = to_wide(&format!("保存失败：\n{}", e));
                    let tw = to_wide("JSON 校验错误");
                    MessageBoxW(hwnd, mw.as_ptr(), tw.as_ptr(), MB_OK | MB_ICONWARNING);
                }
            }
        }
        IDC_BTN_SYN_REBUILD => {
            let raw = get_window_text_string(g.hwnd_edit_syn_custom).replace("\r\n", "\n");
            if let Err(e) = crate::config::save_synonyms_custom_json(&g.state.config, &raw) {
                g.state.logs.error(format!("[synonyms] 保存失败，已中止重建: {}", e));
                let mw = to_wide(&format!("自定义同义词 JSON 校验失败：\n{}", e));
                let tw = to_wide("JSON 校验错误");
                MessageBoxW(hwnd, mw.as_ptr(), tw.as_ptr(), MB_OK | MB_ICONWARNING);
                return;
            }
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            std::thread::spawn(move || {
                let _busy = st.runtime.begin_op();
                st.logs.info("[synonyms] 开始重建 synonyms.js 与未收录词报告并执行构建");
                let eff_cfg = st.effective_config();
                match crate::builder::run_gen_with_options(&eff_cfg, Some(&st.logs), true) {
                    Ok(()) => {
                        st.logs.info("[synonyms] 重建与构建完成");
                        spawn_load_synonyms_data(st.config.clone(), mailbox.clone(), false);
                        spawn_load_backup_tree(st.config.clone(), mailbox);
                    }
                    Err(e) => st.logs.error(format!("[synonyms] 重建与构建失败: {}", e)),
                }
            });
        }
        IDC_BTN_SYN_IMPORT => {
            if let Some(chosen) = open_file_dialog(hwnd, "JSON 文件 (*.json)", "*.json", None) {
                let st = g.state.clone();
                let mailbox = g.mailbox.clone();
                std::thread::spawn(move || {
                    match std::fs::read_to_string(&chosen) {
                        Ok(raw) => {
                            let clean = raw.strip_prefix('\u{FEFF}').unwrap_or(&raw);
                            match crate::config::save_synonyms_custom_json(&st.config, clean) {
                                Ok(_) => {
                                    st.logs.info(format!(
                                        "[synonyms] 已从 {} 导入并保存至 swamp.toml",
                                        chosen.display()
                                    ));
                                    spawn_load_synonyms_data(st.config.clone(), mailbox, true);
                                }
                                Err(e) => st.logs.error(format!("[synonyms] 导入 JSON 校验失败: {}", e)),
                            }
                        }
                        Err(e) => st.logs.error(format!(
                            "[synonyms] 读取 {} 失败: {}",
                            chosen.display(),
                            e
                        )),
                    }
                });
            }
        }
        IDC_BTN_OOV_REFRESH => {
            spawn_load_synonyms_data(g.state.config.clone(), g.mailbox.clone(), false);
            g.state.logs.info("[synonyms] 已刷新未收录词报告");
        }
        // --- Tab 4 命令：街景上传 ---
        IDC_BTN_SV_AUTH => {
            let Some(_sv_guard) = g.mailbox.try_acquire_flag(BusySlot::StreetView) else {
                g.state.logs.warn("[streetview] 已有街景授权或上传任务正在运行，请等待完成");
                return;
            };
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            g.state.rt_handle.spawn(async move {
                let _sv_guard = _sv_guard;
                let _busy = st.runtime.begin_op();
                match street_view::authorize_interactive(&st.config, &st.runtime, &st.logs).await {
                    Ok(()) => mailbox.post(WM_APP_SV_STATUS, 0, 0),
                    Err(e) => {
                        st.logs.error(format!("[streetview] 授权失败: {}", e));
                        mailbox.post(WM_APP_SV_STATUS, 0, 0);
                    }
                }
            });
        }
        IDC_BTN_SV_CLEAR_TOK => {
            street_view::clear_token(&g.state.config);
            update_sv_auth_label(g);
            g.state.logs.info("[streetview] 已清除本地街景授权令牌");
        }
        IDC_BTN_SV_BROWSE => {
            if let Some(chosen) =
                open_file_dialog(hwnd, "JPEG 全景图 (*.jpg;*.jpeg)", "*.jpg;*.jpeg", None)
            {
                let path_str = chosen.to_string_lossy().into_owned();
                g.state
                    .logs
                    .info(format!("[streetview] 已选择全景图: {}", path_str));
                set_window_text(g.hwnd_edit_sv_file, &path_str);
            }
        }
        IDC_BTN_SV_UPLOAD => {
            let file_str = get_window_text_string(g.hwnd_edit_sv_file).trim().to_string();
            if file_str.is_empty() {
                let m = to_wide("请先选择或拖入要上传的 JPEG 全景图。");
                let t = to_wide("提示");
                MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                return;
            }
            let lat_s = get_window_text_string(g.hwnd_edit_sv_lat).trim().to_string();
            let lng_s = get_window_text_string(g.hwnd_edit_sv_lng).trim().to_string();
            let (lat, lng) = match (lat_s.parse::<f64>(), lng_s.parse::<f64>()) {
                (Ok(la), Ok(ln)) => (la, ln),
                _ => {
                    let m = to_wide("请填写合法的纬度与经度数字。");
                    let t = to_wide("参数无效");
                    MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                    return;
                }
            };
            let heading_s = get_window_text_string(g.hwnd_edit_sv_heading).trim().to_string();
            let heading = if heading_s.is_empty() {
                None
            } else {
                match heading_s.parse::<f64>() {
                    Ok(h) => Some(h),
                    Err(_) => {
                        let m = to_wide("相机朝向 (Heading) 需为 0-360 之间的数字。");
                        let t = to_wide("参数无效");
                        MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                        return;
                    }
                }
            };
            let place_id = get_window_text_string(g.hwnd_edit_sv_place).trim().to_string();
            let date_time = get_window_text_string(g.hwnd_edit_sv_time).trim().to_string();
            let tz_idx = SendMessageW(g.hwnd_cmb_sv_tz, CB_GETCURSEL, 0, 0) as i32;
            let tz_hours = if (0..=24).contains(&tz_idx) { tz_idx - 12 } else { 8 };

            let req = UploadPhotoReq {
                image_path: PathBuf::from(file_str),
                lat,
                lng,
                heading,
                place_id,
                date_time,
                tz_hours,
            };
            let Some(_sv_guard) = g.mailbox.try_acquire_flag(BusySlot::StreetView) else {
                g.state.logs.warn("[streetview] 已有街景上传或更新任务正在运行，请等待完成");
                return;
            };
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            g.state.rt_handle.spawn(async move {
                let _sv_guard = _sv_guard;
                let _busy = st.runtime.begin_op();
                match street_view::upload_photo(&st.config, &st.logs, req).await {
                    Ok(photo_id) => {
                        if !photo_id.is_empty() {
                            if let Ok(mut slot) = mailbox.sv_photo_id.lock() {
                                *slot = Some(photo_id);
                            }
                            mailbox.post(WM_APP_SV_PHOTO_ID, 0, 0);
                        }
                        mailbox.post(WM_APP_SV_STATUS, 0, 0);
                    }
                    Err(e) => {
                        st.logs.error(format!("[streetview] {}", e));
                        mailbox.post(WM_APP_SV_STATUS, 0, 0);
                    }
                }
            });
        }
        IDC_BTN_SV_UPDATE => {
            let photo_id = get_window_text_string(g.hwnd_edit_sv_pid).trim().to_string();
            if photo_id.is_empty() {
                let m = to_wide("请先填写目标 Photo ID。");
                let t = to_wide("提示");
                MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                return;
            }
            let parse_opt_f64 = |h: HWND, label: &str| -> Result<Option<f64>, ()> {
                let raw = get_window_text_string(h).trim().to_string();
                if raw.is_empty() {
                    Ok(None)
                } else {
                    match raw.parse::<f64>() {
                        Ok(v) => Ok(Some(v)),
                        Err(_) => {
                            let m = to_wide(&format!("{} 必须为合法数字。", label));
                            let t = to_wide("参数无效");
                            MessageBoxW(hwnd, m.as_ptr(), t.as_ptr(), MB_OK | MB_ICONWARNING);
                            Err(())
                        }
                    }
                }
            };
            let Ok(lat) = parse_opt_f64(g.hwnd_edit_sv_ulat, "新纬度") else { return; };
            let Ok(lng) = parse_opt_f64(g.hwnd_edit_sv_ulng, "新经度") else { return; };
            let Ok(heading) = parse_opt_f64(g.hwnd_edit_sv_uheading, "新朝向") else { return; };
            let place_id = get_window_text_string(g.hwnd_edit_sv_uplace).trim().to_string();
            let date_time = get_window_text_string(g.hwnd_edit_sv_utime).trim().to_string();
            let tz_idx = SendMessageW(g.hwnd_cmb_sv_utz, CB_GETCURSEL, 0, 0) as i32;
            let tz_hours = if (0..=24).contains(&tz_idx) { tz_idx - 12 } else { 8 };

            let req = UpdatePhotoReq {
                photo_id,
                lat,
                lng,
                heading,
                place_id,
                date_time,
                tz_hours,
            };
            let Some(_sv_guard) = g.mailbox.try_acquire_flag(BusySlot::StreetView) else {
                g.state.logs.warn("[streetview] 已有街景上传或更新任务正在运行，请等待完成");
                return;
            };
            let st = g.state.clone();
            let mailbox = g.mailbox.clone();
            g.state.rt_handle.spawn(async move {
                let _sv_guard = _sv_guard;
                let _busy = st.runtime.begin_op();
                if let Err(e) = street_view::update_photo_metadata(&st.config, &st.logs, req).await {
                    st.logs.error(format!("[streetview] {}", e));
                }
                mailbox.post(WM_APP_SV_STATUS, 0, 0);
            });
        }
        _ => {}
    }
}

const MB_ICONQUESTION_OR_INFO: u32 = MB_ICONINFORMATION;
