//! TreeView 三态复选框、打包/补丁/备份/下载目录树与异步加载任务。

use super::win_helpers::*;
use super::*;

// --- TreeView 三态复选框辅助 ---
unsafe fn tv_set_state_img(tv: HWND, hitem: isize, img_idx: usize) {
    let mut tvi: TVITEMW = std::mem::zeroed();
    tvi.mask = TVIF_STATE;
    tvi.hItem = hitem;
    tvi.stateMask = TVIS_STATEIMAGEMASK;
    tvi.state = (img_idx as u32) << 12;
    SendMessageW(tv, TVM_SETITEMW, 0, &tvi as *const _ as LPARAM);
}

unsafe fn tv_get_state_img(tv: HWND, hitem: isize) -> usize {
    let mut tvi: TVITEMW = std::mem::zeroed();
    tvi.mask = TVIF_STATE;
    tvi.hItem = hitem;
    tvi.stateMask = TVIS_STATEIMAGEMASK;
    SendMessageW(tv, TVM_GETITEMW, 0, &mut tvi as *mut _ as LPARAM);
    ((tvi.state & TVIS_STATEIMAGEMASK) >> 12) as usize
}

unsafe fn tv_insert_item(
    tv: HWND,
    parent: isize,
    text: &str,
    state_img: usize,
    expand: bool,
) -> isize {
    let mut w = to_wide(text);
    let mut tvis: TVINSERTSTRUCTW = std::mem::zeroed();
    tvis.hParent = parent;
    tvis.hInsertAfter = TVI_LAST;
    tvis.Anonymous.item.mask = TVIF_TEXT | TVIF_STATE | TVIF_PARAM;
    tvis.Anonymous.item.pszText = w.as_mut_ptr();
    tvis.Anonymous.item.stateMask = TVIS_STATEIMAGEMASK;
    tvis.Anonymous.item.state = (state_img as u32) << 12;
    let h = SendMessageW(tv, TVM_INSERTITEMW, 0, &tvis as *const _ as LPARAM);
    if expand && h != 0 {
        SendMessageW(tv, TVM_EXPAND, TVE_EXPAND as WPARAM, h);
    }
    h
}

unsafe fn sync_subtree_down(
    tv: HWND,
    hitem: isize,
    target_img: usize,
    nodes: &HashMap<isize, TreeNodeData>,
    checked_set: &mut HashSet<String>,
) {
    if let Some(info) = nodes.get(&hitem) {
        if info.blocked {
            return;
        }
        if info.is_file {
            tv_set_state_img(tv, hitem, target_img);
            if target_img == 2 {
                checked_set.insert(info.rel.clone());
            } else {
                checked_set.remove(&info.rel);
            }
            return;
        }
    }

    let mut child = SendMessageW(tv, TVM_GETNEXTITEM, TVGN_CHILD as WPARAM, hitem);
    while child != 0 {
        sync_subtree_down(tv, child, target_img, nodes, checked_set);
        child = SendMessageW(tv, TVM_GETNEXTITEM, TVGN_NEXT as WPARAM, child);
    }
    let agg = compute_folder_state(tv, hitem, nodes);
    tv_set_state_img(tv, hitem, agg);
}

unsafe fn compute_folder_state(
    tv: HWND,
    dir_item: isize,
    nodes: &HashMap<isize, TreeNodeData>,
) -> usize {
    let mut has_checked = false;
    let mut has_unchecked = false;
    let mut has_partial = false;

    let mut child = SendMessageW(tv, TVM_GETNEXTITEM, TVGN_CHILD as WPARAM, dir_item);
    while child != 0 {
        let blocked = nodes.get(&child).map(|n| n.blocked).unwrap_or(false);
        if !blocked {
            match tv_get_state_img(tv, child) {
                2 => has_checked = true,
                3 => has_partial = true,
                _ => has_unchecked = true,
            }
        }
        child = SendMessageW(tv, TVM_GETNEXTITEM, TVGN_NEXT as WPARAM, child);
    }

    if has_partial || (has_checked && has_unchecked) {
        3
    } else if has_checked {
        2
    } else {
        1
    }
}

unsafe fn sync_ancestors_up(
    tv: HWND,
    mut item: isize,
    nodes: &HashMap<isize, TreeNodeData>,
) {
    // TVGN_PARENT = 3
    loop {
        let parent = SendMessageW(tv, TVM_GETNEXTITEM, 3, item);
        if parent == 0 {
            break;
        }
        let agg = compute_folder_state(tv, parent, nodes);
        tv_set_state_img(tv, parent, agg);
        item = parent;
    }
}

unsafe fn sync_all_folders_bottom_up(
    tv: HWND,
    parent: isize,
    nodes: &HashMap<isize, TreeNodeData>,
) -> usize {
    let mut child = SendMessageW(tv, TVM_GETNEXTITEM, TVGN_CHILD as WPARAM, parent);
    while child != 0 {
        let is_dir = nodes.get(&child).map(|n| !n.is_file).unwrap_or(false);
        if is_dir {
            let st = sync_all_folders_bottom_up(tv, child, nodes);
            tv_set_state_img(tv, child, st);
        }
        child = SendMessageW(tv, TVM_GETNEXTITEM, TVGN_NEXT as WPARAM, child);
    }
    if parent != TVI_ROOT {
        compute_folder_state(tv, parent, nodes)
    } else {
        1
    }
}

pub(super) unsafe fn rebuild_pack_tree(g: &mut GuiData) {
    SendMessageW(g.hwnd_tv_pack, TVM_DELETEITEM, 0, TVI_ROOT);
    g.pack_nodes.clear();

    let kw = get_window_text_string(g.hwnd_edit_pack_filter)
        .trim()
        .to_ascii_lowercase();
    let expand_all = !kw.is_empty();

    let mut dir_handles: BTreeMap<String, isize> = BTreeMap::new();
    for item in &g.pack_all_files {
        if !kw.is_empty() && !item.rel.to_ascii_lowercase().contains(&kw) {
            continue;
        }
        let parts: Vec<&str> = item.rel.split('/').collect();
        let mut parent_h = TVI_ROOT;
        let mut acc = String::new();

        for (depth, &seg) in parts[..parts.len() - 1].iter().enumerate() {
            if !acc.is_empty() {
                acc.push('/');
            }
            acc.push_str(seg);
            if let Some(&existing) = dir_handles.get(&acc) {
                parent_h = existing;
            } else {
                let h = tv_insert_item(
                    g.hwnd_tv_pack,
                    parent_h,
                    seg,
                    1,
                    expand_all || depth == 0,
                );
                dir_handles.insert(acc.clone(), h);
                g.pack_nodes.insert(
                    h,
                    TreeNodeData {
                        rel: acc.clone(),
                        is_file: false,
                        blocked: false,
                    },
                );
                parent_h = h;
            }
        }

        let fname = parts.last().copied().unwrap_or("");
        let label = format!("{}  ({})", fname, format_bytes(item.size));
        let checked = g.pack_checked.contains(&item.rel);
        let h = tv_insert_item(
            g.hwnd_tv_pack,
            parent_h,
            &label,
            if checked { 2 } else { 1 },
            false,
        );
        g.pack_nodes.insert(
            h,
            TreeNodeData {
                rel: item.rel.clone(),
                is_file: true,
                blocked: false,
            },
        );
    }

    sync_all_folders_bottom_up(g.hwnd_tv_pack, TVI_ROOT, &g.pack_nodes);
    update_pack_status_label(g);
}

unsafe fn update_pack_status_label(g: &GuiData) {
    let mut cnt = 0usize;
    let mut total = 0u64;
    for f in &g.pack_all_files {
        if g.pack_checked.contains(&f.rel) {
            cnt += 1;
            total += f.size;
        }
    }
    let msg = format!(
        "已选 {} 个文件 ({})  |  候选总数 {} 个",
        cnt,
        format_bytes(total),
        g.pack_all_files.len()
    );
    set_window_text(g.hwnd_lbl_pack_status, &msg);
}

pub(super) unsafe fn rebuild_apply_tree(g: &mut GuiData) {
    SendMessageW(g.hwnd_tv_apply, TVM_DELETEITEM, 0, TVI_ROOT);
    g.apply_nodes.clear();

    let mut dir_handles: BTreeMap<String, isize> = BTreeMap::new();
    for entry in &g.apply_entries {
        let parts: Vec<&str> = entry.rel.split('/').collect();
        let mut parent_h = TVI_ROOT;
        let mut acc = String::new();

        for &seg in &parts[..parts.len() - 1] {
            if !acc.is_empty() {
                acc.push('/');
            }
            acc.push_str(seg);
            if let Some(&existing) = dir_handles.get(&acc) {
                parent_h = existing;
            } else {
                let h = tv_insert_item(g.hwnd_tv_apply, parent_h, seg, 1, true);
                dir_handles.insert(acc.clone(), h);
                g.apply_nodes.insert(
                    h,
                    TreeNodeData {
                        rel: acc.clone(),
                        is_file: false,
                        blocked: false,
                    },
                );
                parent_h = h;
            }
        }

        let label = format_apply_entry_label(entry, g.apply_diff_viewed.contains(&entry.rel));
        let state_img = if entry.blocked {
            0
        } else if g.apply_checked.contains(&entry.rel) {
            2
        } else {
            1
        };
        let h = tv_insert_item(g.hwnd_tv_apply, parent_h, &label, state_img, false);
        g.apply_nodes.insert(
            h,
            TreeNodeData {
                rel: entry.rel.clone(),
                is_file: true,
                blocked: entry.blocked,
            },
        );
    }

    sync_all_folders_bottom_up(g.hwnd_tv_apply, TVI_ROOT, &g.apply_nodes);
    update_apply_status_label(g);
}

pub(super) fn format_apply_entry_label(entry: &ApplyEntryInfo, diff_viewed: bool) -> String {
    let fname = entry.rel.rsplit('/').next().unwrap_or(entry.rel.as_str());
    let tag = match entry.status.as_str() {
        "overwrite" => "[覆盖] ",
        "new" => "[新增] ",
        "exec_risk" => {
            if diff_viewed {
                "[构建配置·已查看] "
            } else {
                "[构建配置·未查看] "
            }
        }
        "site_code" => {
            if diff_viewed {
                "[站点代码·已查看] "
            } else {
                "[站点代码·未查看] "
            }
        }
        "skip_doc" => "[说明文件] ",
        "secret" => "[敏感] ",
        "blocked" => "[禁止] ",
        _ => "",
    };
    format!("{}{}  ({})", tag, fname, format_bytes(entry.size))
}

pub(super) fn unviewed_dangerous_selected(g: &GuiData) -> Vec<String> {
    g.apply_entries
        .iter()
        .filter(|e| {
            !e.blocked
                && e.is_dangerous
                && g.apply_checked.contains(&e.rel)
                && !g.apply_diff_viewed.contains(&e.rel)
        })
        .map(|e| e.rel.clone())
        .collect()
}

pub(super) fn unviewed_site_code_selected(g: &GuiData) -> Vec<String> {
    g.apply_entries
        .iter()
        .filter(|e| {
            !e.blocked
                && e.is_site_code
                && g.apply_checked.contains(&e.rel)
                && !g.apply_diff_viewed.contains(&e.rel)
        })
        .map(|e| e.rel.clone())
        .collect()
}

unsafe fn sync_apply_build_checkbox(g: &GuiData) {
    let unviewed = unviewed_dangerous_selected(g);
    if !unviewed.is_empty() {
        if is_checked(g.hwnd_chk_apply_build) {
            set_checked(g.hwnd_chk_apply_build, false);
        }
        EnableWindow(g.hwnd_chk_apply_build, 0);
    } else {
        EnableWindow(g.hwnd_chk_apply_build, 1);
    }
}

pub(super) unsafe fn tv_set_item_text(tv: HWND, hitem: isize, text: &str) {
    let mut w = to_wide(text);
    let mut tvi: TVITEMW = std::mem::zeroed();
    tvi.mask = TVIF_TEXT;
    tvi.hItem = hitem;
    tvi.pszText = w.as_mut_ptr();
    SendMessageW(tv, TVM_SETITEMW, 0, &tvi as *const _ as LPARAM);
}

pub(super) unsafe fn update_apply_status_label(g: &GuiData) {
    if g.apply_entries.is_empty() {
        set_window_text(
            g.hwnd_lbl_apply_status,
            "点击选择补丁 ZIP，或将 .zip 文件拖入窗口",
        );
        EnableWindow(g.hwnd_btn_apply_exec, 0);
        sync_apply_build_checkbox(g);
        return;
    }
    let mut ov = 0usize;
    let mut nw = 0usize;
    let mut danger = 0usize;
    let mut unviewed_danger = 0usize;
    let mut site_code = 0usize;
    let mut unviewed_site = 0usize;
    for e in &g.apply_entries {
        if e.blocked || !g.apply_checked.contains(&e.rel) {
            continue;
        }
        if e.is_dangerous {
            danger += 1;
            if !g.apply_diff_viewed.contains(&e.rel) {
                unviewed_danger += 1;
            }
        } else if e.is_site_code {
            site_code += 1;
            if !g.apply_diff_viewed.contains(&e.rel) {
                unviewed_site += 1;
            }
        }
        if e.exists {
            ov += 1;
        } else {
            nw += 1;
        }
    }
    let sel = ov + nw;
    let mut notes = Vec::new();
    if danger > 0 {
        if unviewed_danger > 0 {
            notes.push(format!("构建配置 {} 项（{} 未看差异）", danger, unviewed_danger));
        } else {
            notes.push(format!("构建配置 {} 项（已看差异）", danger));
        }
    }
    if site_code > 0 {
        if unviewed_site > 0 {
            notes.push(format!("站点代码 {} 项（{} 未看差异）", site_code, unviewed_site));
        } else {
            notes.push(format!("站点代码 {} 项（已看差异）", site_code));
        }
    }
    let danger_note = if notes.is_empty() {
        String::new()
    } else {
        format!("，含{}", notes.join("、"))
    };
    let msg = format!(
        "[{}] 共 {} 项 | 已选 {} 项（覆盖 {}，新增 {}{}）",
        g.apply_zip_name,
        g.apply_entries.len(),
        sel,
        ov,
        nw,
        danger_note
    );
    set_window_text(g.hwnd_lbl_apply_status, &msg);
    EnableWindow(g.hwnd_btn_apply_exec, if sel > 0 { 1 } else { 0 });
    sync_apply_build_checkbox(g);
}

pub(super) unsafe fn rebuild_backup_tree(g: &mut GuiData) {
    SendMessageW(g.hwnd_tv_backup, TVM_DELETEITEM, 0, TVI_ROOT);
    g.backup_nodes.clear();

    let valid_rels: HashSet<&str> = g.backup_items.iter().map(|it| it.rel.as_str()).collect();
    g.backup_checked.retain(|r| valid_rels.contains(r.as_str()));

    let mut dir_sizes: HashMap<String, u64> = HashMap::new();
    for item in &g.backup_items {
        if item.is_dir {
            continue;
        }
        let parts: Vec<&str> = item.rel.split('/').collect();
        let mut acc = String::new();
        for &seg in &parts[..parts.len().saturating_sub(1)] {
            if !acc.is_empty() {
                acc.push('/');
            }
            acc.push_str(seg);
            *dir_sizes.entry(acc.clone()).or_insert(0) += item.size;
        }
    }

    let mut dir_handles: BTreeMap<String, isize> = BTreeMap::new();
    for item in &g.backup_items {
        let parts: Vec<&str> = item.rel.split('/').collect();
        let mut parent_h = TVI_ROOT;
        let mut acc = String::new();

        for &seg in &parts[..parts.len().saturating_sub(1)] {
            if !acc.is_empty() {
                acc.push('/');
            }
            acc.push_str(seg);
            if let Some(&existing) = dir_handles.get(&acc) {
                parent_h = existing;
            } else {
                let dsz = dir_sizes.get(&acc).copied().unwrap_or(0);
                let dlabel = format!("{}  ({})", seg, format_bytes(dsz));
                let h = tv_insert_item(g.hwnd_tv_backup, parent_h, &dlabel, 1, false);
                dir_handles.insert(acc.clone(), h);
                g.backup_nodes.insert(
                    h,
                    TreeNodeData {
                        rel: acc.clone(),
                        is_file: false,
                        blocked: false,
                    },
                );
                parent_h = h;
            }
        }

        let fname = parts.last().copied().unwrap_or("");
        let label = if item.is_dir {
            format!("[空目录] {}", fname)
        } else {
            let tag = match item.rel.as_str() {
                "swamp_panic.log" => "[崩溃日志] ",
                _ => "",
            };
            format!("{}{}  ({})", tag, fname, format_bytes(item.size))
        };
        let checked = g.backup_checked.contains(&item.rel);
        let h = tv_insert_item(
            g.hwnd_tv_backup,
            parent_h,
            &label,
            if checked { 2 } else { 1 },
            false,
        );
        g.backup_nodes.insert(
            h,
            TreeNodeData {
                rel: item.rel.clone(),
                is_file: true,
                blocked: false,
            },
        );
    }

    sync_all_folders_bottom_up(g.hwnd_tv_backup, TVI_ROOT, &g.backup_nodes);
    update_backup_status_label(g);
}

unsafe fn update_backup_status_label(g: &GuiData) {
    if g.backup_items.is_empty() {
        set_window_text(g.hwnd_lbl_backup_status, "备份目录为空");
        EnableWindow(g.hwnd_btn_backup_del, 0);
        return;
    }
    let mut sel_cnt = 0usize;
    let mut sel_bytes = 0u64;
    let mut total_bytes = 0u64;
    for item in &g.backup_items {
        total_bytes = total_bytes.saturating_add(item.size);
        if g.backup_checked.contains(&item.rel) {
            sel_cnt += 1;
            sel_bytes = sel_bytes.saturating_add(item.size);
        }
    }
    let msg = format!(
        "已选 {} 项 ({}) | 共 {} 项 ({})",
        sel_cnt,
        format_bytes(sel_bytes),
        g.backup_items.len(),
        format_bytes(total_bytes)
    );
    set_window_text(g.hwnd_lbl_backup_status, &msg);
    EnableWindow(g.hwnd_btn_backup_del, if sel_cnt > 0 { 1 } else { 0 });
}

pub(super) unsafe fn rebuild_downloads_tree(g: &mut GuiData) {
    SendMessageW(g.hwnd_tv_downloads, TVM_DELETEITEM, 0, TVI_ROOT);
    g.downloads_nodes.clear();

    let valid_rels: HashSet<&str> = g.downloads_items.iter().map(|it| it.rel.as_str()).collect();
    g.downloads_checked
        .retain(|r| valid_rels.contains(r.as_str()));

    for item in &g.downloads_items {
        let label = if item.is_dir {
            format!("[目录] {}  ({} 项)", item.rel, item.child_count)
        } else if item.is_zip {
            format!("[ZIP] {}  ({})", item.rel, format_bytes(item.size))
        } else {
            format!("{}  ({})", item.rel, format_bytes(item.size))
        };
        let checked = g.downloads_checked.contains(&item.rel);
        let h = tv_insert_item(
            g.hwnd_tv_downloads,
            TVI_ROOT,
            &label,
            if checked { 2 } else { 1 },
            false,
        );
        g.downloads_nodes.insert(
            h,
            TreeNodeData {
                rel: item.rel.clone(),
                is_file: true,
                blocked: false,
            },
        );
    }

    update_downloads_status_label(g);
}

unsafe fn update_downloads_status_label(g: &GuiData) {
    if g.downloads_dir.is_none() {
        set_window_text(g.hwnd_lbl_dl_status, "未找到下载目录");
        EnableWindow(g.hwnd_btn_dl_del, 0);
        return;
    }
    if g.downloads_items.is_empty() {
        set_window_text(g.hwnd_lbl_dl_status, "下载目录为空");
        EnableWindow(g.hwnd_btn_dl_del, 0);
        return;
    }
    let mut sel_cnt = 0usize;
    let mut sel_bytes = 0u64;
    let mut zip_cnt = 0usize;
    for item in &g.downloads_items {
        if item.is_zip {
            zip_cnt += 1;
        }
        if g.downloads_checked.contains(&item.rel) {
            sel_cnt += 1;
            sel_bytes = sel_bytes.saturating_add(item.size);
        }
    }
    let msg = format!(
        "已选 {} 项 ({}) | 共 {} 项 ({} ZIP)",
        sel_cnt,
        format_bytes(sel_bytes),
        g.downloads_items.len(),
        zip_cnt
    );
    set_window_text(g.hwnd_lbl_dl_status, &msg);
    EnableWindow(g.hwnd_btn_dl_del, if sel_cnt > 0 { 1 } else { 0 });
}

pub(super) fn spawn_load_downloads_tree(mailbox: Arc<GuiMailbox>) {
    std::thread::spawn(move || {
        let res = pack_apply::list_downloads_items();
        if let Ok(mut slot) = mailbox.downloads_tree.lock() {
            *slot = Some(res);
        }
        mailbox.post(WM_APP_DOWNLOADS_TREE, 0, 0);
    });
}

pub(super) fn spawn_load_backup_tree(cfg: ServerConfig, mailbox: Arc<GuiMailbox>) {
    std::thread::spawn(move || {
        let items = pack_apply::list_backup_tree_items(&cfg);
        if let Ok(mut slot) = mailbox.backup_tree.lock() {
            *slot = Some(items);
        }
        mailbox.post(WM_APP_BACKUP_TREE, 0, 0);
    });
}

pub(super) fn spawn_load_pack_tree(
    cfg: ServerConfig,
    logs: Arc<LogBus>,
    mailbox: Arc<GuiMailbox>,
    more: bool,
) {
    std::thread::spawn(move || {
        match pack_apply::list_pack_files(&cfg, more) {
            Ok(files) => {
                let presets = pack_apply::load_presets_json(&cfg);
                if let Ok(mut slot) = mailbox.pack_result.lock() {
                    *slot = Some((files, presets));
                }
                mailbox.post(WM_APP_PACK_TREE, 0, 0);
            }
            Err(e) => logs.error(format!("[pack] 扫描目录树失败: {}", e)),
        }
    });
}

pub(super) fn spawn_load_zip_file(
    cfg: ServerConfig,
    logs: Arc<LogBus>,
    mailbox: Arc<GuiMailbox>,
    zip_path: PathBuf,
) {
    std::thread::spawn(move || {
        let bytes = match std::fs::read(&zip_path) {
            Ok(b) => b,
            Err(e) => {
                logs.error(format!("[apply] 读取 ZIP 失败: {}", e));
                return;
            }
        };
        let fname = zip_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("patch.zip")
            .to_string();
        match pack_apply::inspect_apply_zip(&cfg, &bytes) {
            Ok(entries) => {
                logs.info(format!("[apply] 已加载补丁包 {} ({} 个条目)", fname, entries.len()));
                if let Ok(mut slot) = mailbox.apply_result.lock() {
                    *slot = Some((fname, bytes, entries));
                }
                mailbox.post(WM_APP_APPLY_TREE, 0, 0);
            }
            Err(e) => logs.error(format!("[apply] 解析 ZIP 失败: {}", e)),
        }
    });
}

pub(super) fn spawn_diff_apply_entry(
    cfg: ServerConfig,
    logs: Arc<LogBus>,
    mailbox: Arc<GuiMailbox>,
    zip_bytes: Vec<u8>,
    rel: String,
) {
    std::thread::spawn(move || {
        let mark_viewed = |mb: &GuiMailbox, r: String| {
            if let Ok(mut list) = mb.diff_viewed_rels.lock() {
                list.push(r);
            }
            mb.post(WM_APP_DIFF_VIEWED, 0, 0);
        };
        match pack_apply::extract_zip_entry_for_diff(&cfg, &zip_bytes, &rel) {
            Ok((temp_file, Some(existing_file))) => {
                let clean_old = strip_verbatim_prefix(&existing_file)
                    .to_string_lossy()
                    .into_owned();
                let clean_new = strip_verbatim_prefix(&temp_file)
                    .to_string_lossy()
                    .into_owned();
                let args = vec!["--diff".to_string(), clean_old, clean_new];
                match spawn_vscode(&cfg.vscode_path, &args) {
                    Ok(()) => {
                        logs.info(format!("[apply] 已在 VS Code 打开差异对比: {}", rel));
                        mark_viewed(&mailbox, rel);
                    }
                    Err(e) => logs.error(format!("[apply] 打开 VS Code 差异对比失败: {}", e)),
                }
            }
            Ok((temp_file, None)) => {
                let clean_new = strip_verbatim_prefix(&temp_file)
                    .to_string_lossy()
                    .into_owned();
                let args = vec![clean_new];
                match spawn_vscode(&cfg.vscode_path, &args) {
                    Ok(()) => {
                        logs.info(format!("[apply] 已在 VS Code 打开新增文件预览: {}", rel));
                        mark_viewed(&mailbox, rel);
                    }
                    Err(e) => logs.error(format!("[apply] 打开 VS Code 预览失败: {}", e)),
                }
            }
            Err(e) => logs.error(format!("[apply] 准备 Diff 预览失败: {}", e)),
        }
    });
}

pub(super) fn spawn_load_backups(cfg: ServerConfig, mailbox: Arc<GuiMailbox>) {
    std::thread::spawn(move || {
        let list = pack_apply::list_apply_backups(&cfg);
        if let Ok(mut slot) = mailbox.backups.lock() {
            *slot = Some(list);
        }
        mailbox.post(WM_APP_BACKUPS, 0, 0);
    });
}

pub(super) fn spawn_load_synonyms_data(cfg: ServerConfig, mailbox: Arc<GuiMailbox>, include_custom: bool) {
    std::thread::spawn(move || {
        let custom_opt = if include_custom {
            Some(crate::config::read_synonyms_custom_json(&cfg))
        } else {
            None
        };
        let oov = crate::builder::synonyms::read_oov_report(&cfg);
        if let Ok(mut slot) = mailbox.syn_data.lock() {
            *slot = Some((custom_opt, oov));
        }
        mailbox.post(WM_APP_SYN_DATA, 0, 0);
    });
}

pub(super) unsafe fn toggle_tree_item(g: &mut GuiData, kind: TreeKind, hitem: isize) {
    let (tv, nodes, checked_set) = match kind {
        TreeKind::Pack => (g.hwnd_tv_pack, &g.pack_nodes, &mut g.pack_checked),
        TreeKind::Apply => (g.hwnd_tv_apply, &g.apply_nodes, &mut g.apply_checked),
        TreeKind::Backup => (g.hwnd_tv_backup, &g.backup_nodes, &mut g.backup_checked),
        TreeKind::Downloads => (
            g.hwnd_tv_downloads,
            &g.downloads_nodes,
            &mut g.downloads_checked,
        ),
    };
    if let Some(info) = nodes.get(&hitem) {
        if info.blocked {
            return;
        }
    }
    let cur = tv_get_state_img(tv, hitem);
    let next = if cur == 2 { 1 } else { 2 };
    sync_subtree_down(tv, hitem, next, nodes, checked_set);
    sync_ancestors_up(tv, hitem, nodes);
    match kind {
        TreeKind::Pack => update_pack_status_label(g),
        TreeKind::Apply => update_apply_status_label(g),
        TreeKind::Backup => update_backup_status_label(g),
        TreeKind::Downloads => update_downloads_status_label(g),
    }
}
