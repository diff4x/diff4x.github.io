//! 管理窗口 5 标签页控件构建、DPI 自适应布局与日志区渲染。

use super::win_helpers::*;
use super::*;

pub(super) unsafe fn build_all_controls(g: &mut GuiData, hwnd: HWND) {
    let hinst = GetModuleHandleW(std::ptr::null());
    let f = g.font_ui;
    let fm = g.font_mono;

    g.hwnd_tab = create_ctrl(
        "SysTabControl32",
        "",
        WS_VISIBLE | WS_TABSTOP,
        0,
        IDC_TAB,
        hwnd,
        hinst,
        f,
    );
    for (idx, label) in [
        " 常规 ",
        " 打包协作 ",
        " 回填补丁 ",
        " 同义词 ",
        " 街景上传 ",
    ]
    .iter()
    .enumerate()
    {
        let mut w = to_wide(label);
        let item = TCITEMW {
            mask: TCIF_TEXT,
            dwState: 0,
            dwStateMask: 0,
            pszText: w.as_mut_ptr(),
            cchTextMax: 0,
            iImage: -1,
            lParam: 0,
        };
        SendMessageW(
            g.hwnd_tab,
            TCM_INSERTITEMW,
            idx,
            &item as *const _ as LPARAM,
        );
    }

    // --- 底部运行日志 ---
    g.hwnd_lbl_log = create_ctrl(
        "STATIC",
        "运行日志 (0 KB)",
        WS_VISIBLE,
        0,
        IDC_LBL_LOG,
        hwnd,
        hinst,
        f,
    );
    g.hwnd_btn_clear_log = create_ctrl(
        "BUTTON",
        "清空日志",
        WS_VISIBLE | WS_TABSTOP | BS_PUSHBUTTON,
        0,
        IDC_BTN_CLEAR_LOG,
        hwnd,
        hinst,
        f,
    );
    g.hwnd_edit_log = create_ctrl(
        "EDIT",
        "",
        WS_VISIBLE | WS_VSCROLL | ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL,
        WS_EX_CLIENTEDGE,
        IDC_EDIT_LOG,
        hwnd,
        hinst,
        fm,
    );
    SendMessageW(g.hwnd_edit_log, EM_SETLIMITTEXT, 512 * 1024, 0);

    // --- Tab 0：常规 ---
    g.hwnd_grp_ops = create_ctrl("BUTTON", "站点构建与发布", BS_GROUPBOX, 0, IDC_GRP_OPS, hwnd, hinst, f);
    g.hwnd_btn_gen_push = create_ctrl("BUTTON", "gen + push", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_GEN_PUSH, hwnd, hinst, f);
    g.hwnd_btn_push = create_ctrl("BUTTON", "push", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_PUSH, hwnd, hinst, f);
    g.hwnd_btn_gen = create_ctrl("BUTTON", "gen", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_GEN, hwnd, hinst, f);
    g.hwnd_btn_root = create_ctrl("BUTTON", "root/", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_ROOT, hwnd, hinst, f);
    g.hwnd_btn_selfcheck = create_ctrl("BUTTON", "selfcheck", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SELFCHECK, hwnd, hinst, f);
    let sim_btn_label = format!("sim ({})", g.state.current_sim_port());
    g.hwnd_btn_sim = create_ctrl("BUTTON", &sim_btn_label, WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SIM, hwnd, hinst, f);
    let open_site_label = format!("Open Site ({})", g.state.config.port);
    g.hwnd_btn_open_site = create_ctrl("BUTTON", &open_site_label, WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_OPEN_SITE, hwnd, hinst, f);
    g.hwnd_lbl_commit = create_ctrl("STATIC", "Commit:", 0, 0, IDC_LBL_COMMIT, hwnd, hinst, f);
    g.hwnd_edit_commit = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_COMMIT, hwnd, hinst, f);
    g.hwnd_btn_reauth = create_ctrl("BUTTON", "重新授权 Tasks", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_REAUTH, hwnd, hinst, f);
    g.hwnd_lbl_port = create_ctrl("STATIC", "本地端口:", 0, 0, IDC_LBL_PORT, hwnd, hinst, f);
    g.hwnd_edit_port = create_ctrl(
        "EDIT",
        &g.state.config.port.to_string(),
        WS_TABSTOP | ES_AUTOHSCROLL,
        WS_EX_CLIENTEDGE,
        IDC_EDIT_PORT,
        hwnd,
        hinst,
        f,
    );
    g.hwnd_lbl_sim_port = create_ctrl("STATIC", "仿真端口:", 0, 0, IDC_LBL_SIM_PORT, hwnd, hinst, f);
    g.hwnd_edit_sim_port = create_ctrl(
        "EDIT",
        &g.state.current_sim_port().to_string(),
        WS_TABSTOP | ES_AUTOHSCROLL,
        WS_EX_CLIENTEDGE,
        IDC_EDIT_SIM_PORT,
        hwnd,
        hinst,
        f,
    );
    g.hwnd_btn_save_ports = create_ctrl("BUTTON", "保存端口", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SAVE_PORTS, hwnd, hinst, f);

    g.hwnd_grp_new = create_ctrl("BUTTON", "新建 HTML 页面", BS_GROUPBOX, 0, IDC_GRP_NEW, hwnd, hinst, f);
    g.hwnd_lbl_new_title = create_ctrl("STATIC", "标题:", 0, 0, IDC_LBL_NEW_TITLE, hwnd, hinst, f);
    g.hwnd_edit_new_title = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_NEW_TITLE, hwnd, hinst, f);
    g.hwnd_lbl_new_cat_h = create_ctrl("STATIC", "分类链:", 0, 0, IDC_LBL_NEW_CAT, hwnd, hinst, f);
    g.hwnd_edit_new_cat = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_NEW_CAT, hwnd, hinst, f);
    g.hwnd_chk_new_open = create_ctrl("BUTTON", "创建后用 VS Code 打开", WS_TABSTOP | BS_AUTOCHECKBOX, 0, IDC_CHK_NEW_OPEN, hwnd, hinst, f);
    set_checked(g.hwnd_chk_new_open, true);
    g.hwnd_btn_new = create_ctrl("BUTTON", "新建页面", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_NEW, hwnd, hinst, f);

    g.hwnd_grp_webp = create_ctrl("BUTTON", "批量转 WebP", BS_GROUPBOX, 0, IDC_GRP_WEBP, hwnd, hinst, f);
    g.hwnd_lbl_webp_w = create_ctrl("STATIC", "最大宽度:", 0, 0, IDC_LBL_WEBP_W, hwnd, hinst, f);
    g.hwnd_edit_webp_w = create_ctrl(
        "EDIT",
        &g.state.config.img_max_width.to_string(),
        WS_TABSTOP | ES_AUTOHSCROLL,
        WS_EX_CLIENTEDGE,
        IDC_EDIT_WEBP_W,
        hwnd,
        hinst,
        f,
    );
    g.hwnd_lbl_webp_q = create_ctrl("STATIC", "质量(1-100):", 0, 0, IDC_LBL_WEBP_Q, hwnd, hinst, f);
    g.hwnd_edit_webp_q = create_ctrl(
        "EDIT",
        &g.state.config.webp_quality.to_string(),
        WS_TABSTOP | ES_AUTOHSCROLL,
        WS_EX_CLIENTEDGE,
        IDC_EDIT_WEBP_Q,
        hwnd,
        hinst,
        f,
    );
    g.hwnd_chk_webp_alt = create_ctrl("BUTTON", "备用输出目录", WS_TABSTOP | BS_AUTOCHECKBOX, 0, IDC_CHK_WEBP_ALT, hwnd, hinst, f);
    g.hwnd_chk_webp_map = create_ctrl("BUTTON", "替换 HTML 引用", WS_TABSTOP | BS_AUTOCHECKBOX, 0, IDC_CHK_WEBP_MAP, hwnd, hinst, f);
    g.hwnd_btn_webp = create_ctrl("BUTTON", "转换 WebP", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_WEBP, hwnd, hinst, f);

    g.hwnd_grp_keep = create_ctrl("BUTTON", "导入 Keep 笔记", BS_GROUPBOX, 0, IDC_GRP_KEEP, hwnd, hinst, f);
    g.hwnd_lbl_keep_mode = create_ctrl("STATIC", "模式:", 0, 0, IDC_LBL_KEEP_MODE, hwnd, hinst, f);
    g.hwnd_cmb_keep_mode = create_ctrl("COMBOBOX", "", WS_TABSTOP | CBS_DROPDOWNLIST, 0, IDC_CMB_KEEP_MODE, hwnd, hinst, f);
    for m in ["单篇导出 (single)", "按标签合并 (merge)"] {
        let w = to_wide(m);
        SendMessageW(g.hwnd_cmb_keep_mode, CB_ADDSTRING, 0, w.as_ptr() as LPARAM);
    }
    SendMessageW(g.hwnd_cmb_keep_mode, CB_SETCURSEL, 0, 0);
    g.hwnd_lbl_keep_tag = create_ctrl("STATIC", "合并标签:", 0, 0, IDC_LBL_KEEP_TAG, hwnd, hinst, f);
    g.hwnd_edit_keep_tag = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_KEEP_TAG, hwnd, hinst, f);
    g.hwnd_lbl_keep_cat = create_ctrl("STATIC", "合并分类:", 0, 0, IDC_LBL_KEEP_CAT, hwnd, hinst, f);
    g.hwnd_edit_keep_cat = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_KEEP_CAT, hwnd, hinst, f);
    g.hwnd_btn_keep = create_ctrl("BUTTON", "导入 Keep 笔记", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_KEEP, hwnd, hinst, f);

    g.tab0_ctrls = vec![
        g.hwnd_grp_ops,
        g.hwnd_btn_gen_push,
        g.hwnd_btn_push,
        g.hwnd_btn_gen,
        g.hwnd_btn_root,
        g.hwnd_btn_selfcheck,
        g.hwnd_btn_sim,
        g.hwnd_btn_open_site,
        g.hwnd_lbl_commit,
        g.hwnd_edit_commit,
        g.hwnd_btn_reauth,
        g.hwnd_lbl_port,
        g.hwnd_edit_port,
        g.hwnd_lbl_sim_port,
        g.hwnd_edit_sim_port,
        g.hwnd_btn_save_ports,
        g.hwnd_grp_new,
        g.hwnd_lbl_new_title,
        g.hwnd_edit_new_title,
        g.hwnd_lbl_new_cat_h,
        g.hwnd_edit_new_cat,
        g.hwnd_chk_new_open,
        g.hwnd_btn_new,
        g.hwnd_grp_webp,
        g.hwnd_lbl_webp_w,
        g.hwnd_edit_webp_w,
        g.hwnd_lbl_webp_q,
        g.hwnd_edit_webp_q,
        g.hwnd_chk_webp_alt,
        g.hwnd_chk_webp_map,
        g.hwnd_btn_webp,
        g.hwnd_grp_keep,
        g.hwnd_lbl_keep_mode,
        g.hwnd_cmb_keep_mode,
        g.hwnd_lbl_keep_tag,
        g.hwnd_edit_keep_tag,
        g.hwnd_lbl_keep_cat,
        g.hwnd_edit_keep_cat,
        g.hwnd_btn_keep,
    ];

    // --- Tab 1：打包协作 ---
    g.hwnd_lbl_pack_preset = create_ctrl("STATIC", "预设:", 0, 0, IDC_LBL_PACK_PRESET, hwnd, hinst, f);
    g.hwnd_cmb_pack_preset = create_ctrl("COMBOBOX", "", WS_TABSTOP | CBS_DROPDOWNLIST, 0, IDC_CMB_PACK_PRESET, hwnd, hinst, f);
    g.hwnd_btn_preset_only = create_ctrl("BUTTON", "仅选预设", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_PRESET_ONLY, hwnd, hinst, f);
    g.hwnd_btn_preset_add = create_ctrl("BUTTON", "累加预设", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_PRESET_ADD, hwnd, hinst, f);
    g.hwnd_btn_git_mod = create_ctrl("BUTTON", "选中 Git 改动", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_GIT_MOD, hwnd, hinst, f);
    g.hwnd_chk_pack_more = create_ctrl("BUTTON", "更多目录", WS_TABSTOP | BS_AUTOCHECKBOX, 0, IDC_CHK_PACK_MORE, hwnd, hinst, f);
    g.hwnd_lbl_pack_filter = create_ctrl("STATIC", "筛选:", 0, 0, IDC_LBL_PACK_FILTER, hwnd, hinst, f);
    g.hwnd_edit_pack_filter = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_PACK_FILTER, hwnd, hinst, f);
    g.hwnd_btn_pack_clear = create_ctrl("BUTTON", "清空已选", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_PACK_CLEAR, hwnd, hinst, f);
    g.hwnd_btn_pack_refresh = create_ctrl("BUTTON", "刷新", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_PACK_REFRESH, hwnd, hinst, f);
    g.hwnd_btn_pack_zip = create_ctrl("BUTTON", "打包 ZIP", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_PACK_ZIP, hwnd, hinst, f);
    g.hwnd_tv_pack = create_ctrl(
        "SysTreeView32",
        "",
        WS_TABSTOP | TVS_HASBUTTONS | TVS_HASLINES | TVS_LINESATROOT | TVS_SHOWSELALWAYS,
        WS_EX_CLIENTEDGE,
        IDC_TV_PACK,
        hwnd,
        hinst,
        fm,
    );
    SendMessageW(g.hwnd_tv_pack, TVM_SETIMAGELIST, TVSIL_STATE as WPARAM, g.himl_pack as LPARAM);
    g.hwnd_lbl_preset_name = create_ctrl("STATIC", "预设名:", 0, 0, IDC_LBL_PRESET_NAME, hwnd, hinst, f);
    g.hwnd_edit_preset_name = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_PRESET_NAME, hwnd, hinst, f);
    g.hwnd_btn_preset_save = create_ctrl("BUTTON", "保存当前为预设", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_PRESET_SAVE, hwnd, hinst, f);
    g.hwnd_btn_preset_del = create_ctrl("BUTTON", "删除预设", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_PRESET_DEL, hwnd, hinst, f);
    g.hwnd_lbl_pack_mode = create_ctrl("STATIC", "输出:", 0, 0, IDC_LBL_PACK_MODE, hwnd, hinst, f);
    g.hwnd_cmb_pack_mode = create_ctrl("COMBOBOX", "", WS_TABSTOP | CBS_DROPDOWNLIST, 0, IDC_CMB_PACK_MODE, hwnd, hinst, f);
    for item in ["仅 ZIP", "仅 MD", "ZIP + MD"] {
        let w = to_wide(item);
        SendMessageW(g.hwnd_cmb_pack_mode, CB_ADDSTRING, 0, w.as_ptr() as LPARAM);
    }
    SendMessageW(g.hwnd_cmb_pack_mode, CB_SETCURSEL, 0, 0);
    g.hwnd_lbl_pack_md_max = create_ctrl("STATIC", "单文件上限:", 0, 0, IDC_LBL_PACK_MD_MAX, hwnd, hinst, f);
    g.hwnd_edit_pack_md_max = create_ctrl("EDIT", "200", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_PACK_MD_MAX, hwnd, hinst, f);
    EnableWindow(g.hwnd_edit_pack_md_max, 0);
    g.hwnd_lbl_pack_md_unit = create_ctrl("STATIC", "KB", 0, 0, IDC_LBL_PACK_MD_UNIT, hwnd, hinst, f);
    g.hwnd_lbl_pack_status = create_ctrl("STATIC", "已选 0 个文件 (0 B)", 0, 0, IDC_LBL_PACK_STATUS, hwnd, hinst, f);

    g.tab1_ctrls = vec![
        g.hwnd_lbl_pack_preset,
        g.hwnd_cmb_pack_preset,
        g.hwnd_btn_preset_only,
        g.hwnd_btn_preset_add,
        g.hwnd_btn_git_mod,
        g.hwnd_chk_pack_more,
        g.hwnd_lbl_preset_name,
        g.hwnd_edit_preset_name,
        g.hwnd_btn_preset_save,
        g.hwnd_btn_preset_del,
        g.hwnd_lbl_pack_mode,
        g.hwnd_cmb_pack_mode,
        g.hwnd_lbl_pack_md_max,
        g.hwnd_edit_pack_md_max,
        g.hwnd_lbl_pack_md_unit,
        g.hwnd_lbl_pack_filter,
        g.hwnd_edit_pack_filter,
        g.hwnd_btn_pack_clear,
        g.hwnd_btn_pack_refresh,
        g.hwnd_btn_pack_zip,
        g.hwnd_tv_pack,
        g.hwnd_lbl_pack_status,
    ];

    // --- Tab 2：回填补丁 ---
    g.hwnd_btn_apply_browse = create_ctrl("BUTTON", "选择补丁 ZIP...", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_APPLY_BROWSE, hwnd, hinst, f);
    g.hwnd_chk_apply_bak = create_ctrl("BUTTON", "覆盖前备份", WS_TABSTOP | BS_AUTOCHECKBOX, 0, IDC_CHK_APPLY_BAK, hwnd, hinst, f);
    set_checked(g.hwnd_chk_apply_bak, true);
    g.hwnd_chk_apply_enc = create_ctrl("BUTTON", "规范 bat/ps1 编码", WS_TABSTOP | BS_AUTOCHECKBOX, 0, IDC_CHK_APPLY_ENC, hwnd, hinst, f);
    set_checked(g.hwnd_chk_apply_enc, true);
    g.hwnd_chk_apply_build = create_ctrl("BUTTON", "回填后退出并运行 build.bat", WS_TABSTOP | BS_AUTOCHECKBOX, 0, IDC_CHK_APPLY_BUILD, hwnd, hinst, f);
    g.hwnd_btn_apply_exec = create_ctrl("BUTTON", "回填选中文件", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_APPLY_EXEC, hwnd, hinst, f);
    EnableWindow(g.hwnd_btn_apply_exec, 0);

    g.hwnd_lbl_rollback = create_ctrl("STATIC", "回滚快照:", 0, 0, IDC_LBL_ROLLBACK, hwnd, hinst, f);
    g.hwnd_cmb_rollback = create_ctrl("COMBOBOX", "", WS_TABSTOP | CBS_DROPDOWNLIST, 0, IDC_CMB_ROLLBACK, hwnd, hinst, f);
    g.hwnd_btn_rollback = create_ctrl("BUTTON", "回滚此快照", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_ROLLBACK, hwnd, hinst, f);
    g.hwnd_btn_bak_refresh = create_ctrl("BUTTON", "刷新全部", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_BAK_REFRESH, hwnd, hinst, f);

    g.hwnd_lbl_dl_tree = create_ctrl("STATIC", "下载目录 (双击 .zip 加载):", 0, 0, IDC_LBL_DL_TREE, hwnd, hinst, f);
    g.hwnd_btn_dl_open = create_ctrl("BUTTON", "打开", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_DL_OPEN, hwnd, hinst, f);
    g.hwnd_btn_dl_del = create_ctrl("BUTTON", "清理", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_DL_DEL, hwnd, hinst, f);
    EnableWindow(g.hwnd_btn_dl_del, 0);

    g.hwnd_lbl_apply_tree = create_ctrl("STATIC", "补丁内容 (双击查看差异):", 0, 0, IDC_LBL_APPLY_TREE, hwnd, hinst, f);

    g.hwnd_lbl_backup_tree = create_ctrl("STATIC", "备份目录 (backup):", 0, 0, IDC_LBL_BACKUP_TREE, hwnd, hinst, f);
    g.hwnd_btn_backup_open = create_ctrl("BUTTON", "打开", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_BACKUP_OPEN, hwnd, hinst, f);
    g.hwnd_btn_backup_del = create_ctrl("BUTTON", "清理", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_BACKUP_DEL, hwnd, hinst, f);
    EnableWindow(g.hwnd_btn_backup_del, 0);

    g.hwnd_tv_downloads = create_ctrl(
        "SysTreeView32",
        "",
        WS_TABSTOP | TVS_HASBUTTONS | TVS_HASLINES | TVS_LINESATROOT | TVS_SHOWSELALWAYS,
        WS_EX_CLIENTEDGE,
        IDC_TV_DOWNLOADS,
        hwnd,
        hinst,
        fm,
    );
    SendMessageW(g.hwnd_tv_downloads, TVM_SETIMAGELIST, TVSIL_STATE as WPARAM, g.himl_downloads as LPARAM);

    g.hwnd_tv_apply = create_ctrl(
        "SysTreeView32",
        "",
        WS_TABSTOP | TVS_HASBUTTONS | TVS_HASLINES | TVS_LINESATROOT | TVS_SHOWSELALWAYS,
        WS_EX_CLIENTEDGE,
        IDC_TV_APPLY,
        hwnd,
        hinst,
        fm,
    );
    SendMessageW(g.hwnd_tv_apply, TVM_SETIMAGELIST, TVSIL_STATE as WPARAM, g.himl_apply as LPARAM);

    g.hwnd_tv_backup = create_ctrl(
        "SysTreeView32",
        "",
        WS_TABSTOP | TVS_HASBUTTONS | TVS_HASLINES | TVS_LINESATROOT | TVS_SHOWSELALWAYS,
        WS_EX_CLIENTEDGE,
        IDC_TV_BACKUP,
        hwnd,
        hinst,
        fm,
    );
    SendMessageW(g.hwnd_tv_backup, TVM_SETIMAGELIST, TVSIL_STATE as WPARAM, g.himl_backup as LPARAM);

    g.hwnd_lbl_dl_status = create_ctrl(
        "STATIC",
        "正在读取下载目录...",
        0,
        0,
        IDC_LBL_DL_STATUS,
        hwnd,
        hinst,
        f,
    );
    g.hwnd_lbl_apply_status = create_ctrl(
        "STATIC",
        "双击左侧 .zip 或拖入 .zip 到窗口",
        0,
        0,
        IDC_LBL_APPLY_STATUS,
        hwnd,
        hinst,
        f,
    );
    g.hwnd_lbl_backup_status = create_ctrl(
        "STATIC",
        "正在读取备份目录...",
        0,
        0,
        IDC_LBL_BACKUP_STATUS,
        hwnd,
        hinst,
        f,
    );

    g.tab2_ctrls = vec![
        g.hwnd_btn_apply_browse,
        g.hwnd_chk_apply_bak,
        g.hwnd_chk_apply_enc,
        g.hwnd_chk_apply_build,
        g.hwnd_btn_apply_exec,
        g.hwnd_lbl_rollback,
        g.hwnd_cmb_rollback,
        g.hwnd_btn_rollback,
        g.hwnd_btn_bak_refresh,
        g.hwnd_lbl_dl_tree,
        g.hwnd_btn_dl_open,
        g.hwnd_btn_dl_del,
        g.hwnd_lbl_apply_tree,
        g.hwnd_lbl_backup_tree,
        g.hwnd_btn_backup_open,
        g.hwnd_btn_backup_del,
        g.hwnd_tv_downloads,
        g.hwnd_tv_apply,
        g.hwnd_tv_backup,
        g.hwnd_lbl_dl_status,
        g.hwnd_lbl_apply_status,
        g.hwnd_lbl_backup_status,
    ];

    // --- Tab 3：同义词 ---
    g.hwnd_btn_syn_save = create_ctrl("BUTTON", "保存到 swamp.toml", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SYN_SAVE, hwnd, hinst, f);
    g.hwnd_btn_syn_rebuild = create_ctrl("BUTTON", "保存并重建构建", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SYN_REBUILD, hwnd, hinst, f);
    g.hwnd_btn_syn_import = create_ctrl("BUTTON", "导入 JSON...", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SYN_IMPORT, hwnd, hinst, f);
    g.hwnd_btn_oov_refresh = create_ctrl("BUTTON", "刷新未收录词", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_OOV_REFRESH, hwnd, hinst, f);
    g.hwnd_lbl_syn_custom = create_ctrl("STATIC", "自定义同义词 (存入 swamp.toml):", 0, 0, IDC_LBL_SYN_CUSTOM, hwnd, hinst, f);
    g.hwnd_edit_syn_custom = create_ctrl(
        "EDIT",
        "",
        WS_TABSTOP | WS_VSCROLL | WS_HSCROLL | ES_MULTILINE | ES_AUTOVSCROLL | ES_AUTOHSCROLL | ES_WANTRETURN,
        WS_EX_CLIENTEDGE,
        IDC_EDIT_SYN_CUSTOM,
        hwnd,
        hinst,
        fm,
    );
    SendMessageW(g.hwnd_edit_syn_custom, EM_SETLIMITTEXT, 2 * 1024 * 1024, 0);
    g.hwnd_lbl_oov_report = create_ctrl("STATIC", "未收录高频词 (oov_report.txt，构建后更新):", 0, 0, IDC_LBL_OOV_REPORT, hwnd, hinst, f);
    g.hwnd_edit_oov_report = create_ctrl(
        "EDIT",
        "",
        WS_VSCROLL | WS_HSCROLL | ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL | ES_AUTOHSCROLL,
        WS_EX_CLIENTEDGE,
        IDC_EDIT_OOV_REPORT,
        hwnd,
        hinst,
        fm,
    );
    SendMessageW(g.hwnd_edit_oov_report, EM_SETLIMITTEXT, 2 * 1024 * 1024, 0);

    g.tab3_ctrls = vec![
        g.hwnd_btn_syn_save,
        g.hwnd_btn_syn_rebuild,
        g.hwnd_btn_syn_import,
        g.hwnd_btn_oov_refresh,
        g.hwnd_lbl_syn_custom,
        g.hwnd_edit_syn_custom,
        g.hwnd_lbl_oov_report,
        g.hwnd_edit_oov_report,
    ];

    // --- Tab 4：街景上传 ---
    g.hwnd_lbl_sv_auth = create_ctrl("STATIC", "授权状态: 检测中", 0, 0, IDC_LBL_SV_AUTH, hwnd, hinst, f);
    g.hwnd_btn_sv_auth = create_ctrl("BUTTON", "登录授权", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SV_AUTH, hwnd, hinst, f);
    g.hwnd_btn_sv_clear_tok = create_ctrl("BUTTON", "清除令牌", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SV_CLEAR_TOK, hwnd, hinst, f);

    g.hwnd_grp_sv_upload = create_ctrl("BUTTON", "上传全景图 (支持拖入 .jpg/.jpeg 到窗口)", BS_GROUPBOX, 0, IDC_GRP_SV_UPLOAD, hwnd, hinst, f);
    g.hwnd_lbl_sv_file = create_ctrl("STATIC", "JPEG 文件:", 0, 0, IDC_LBL_SV_FILE, hwnd, hinst, f);
    g.hwnd_edit_sv_file = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_FILE, hwnd, hinst, f);
    g.hwnd_btn_sv_browse = create_ctrl("BUTTON", "选择 JPEG...", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SV_BROWSE, hwnd, hinst, f);
    g.hwnd_lbl_sv_lat = create_ctrl("STATIC", "纬度:", 0, 0, IDC_LBL_SV_LAT, hwnd, hinst, f);
    g.hwnd_edit_sv_lat = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_LAT, hwnd, hinst, f);
    g.hwnd_lbl_sv_lng = create_ctrl("STATIC", "经度:", 0, 0, IDC_LBL_SV_LNG, hwnd, hinst, f);
    g.hwnd_edit_sv_lng = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_LNG, hwnd, hinst, f);
    g.hwnd_lbl_sv_heading = create_ctrl("STATIC", "朝向(0-360):", 0, 0, IDC_LBL_SV_HEADING, hwnd, hinst, f);
    g.hwnd_edit_sv_heading = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_HEADING, hwnd, hinst, f);
    g.hwnd_lbl_sv_place = create_ctrl("STATIC", "Place ID:", 0, 0, IDC_LBL_SV_PLACE, hwnd, hinst, f);
    g.hwnd_edit_sv_place = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_PLACE, hwnd, hinst, f);
    let now_dt = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
    g.hwnd_lbl_sv_time = create_ctrl("STATIC", "拍摄时间:", 0, 0, IDC_LBL_SV_TIME, hwnd, hinst, f);
    g.hwnd_edit_sv_time = create_ctrl("EDIT", &now_dt, WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_TIME, hwnd, hinst, f);
    g.hwnd_lbl_sv_tz = create_ctrl("STATIC", "时区:", 0, 0, IDC_LBL_SV_TZ, hwnd, hinst, f);
    g.hwnd_cmb_sv_tz = create_ctrl("COMBOBOX", "", WS_TABSTOP | CBS_DROPDOWNLIST | WS_VSCROLL, 0, IDC_CMB_SV_TZ, hwnd, hinst, f);
    g.hwnd_btn_sv_upload = create_ctrl("BUTTON", "执行完整上传", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SV_UPLOAD, hwnd, hinst, f);

    g.hwnd_grp_sv_update = create_ctrl("BUTTON", "更新已有全景图元数据 (留空字段不修改)", BS_GROUPBOX, 0, IDC_GRP_SV_UPDATE, hwnd, hinst, f);
    g.hwnd_lbl_sv_pid = create_ctrl("STATIC", "Photo ID:", 0, 0, IDC_LBL_SV_PID, hwnd, hinst, f);
    g.hwnd_edit_sv_pid = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_PID, hwnd, hinst, fm);
    g.hwnd_btn_sv_update = create_ctrl("BUTTON", "发送元数据更新", WS_TABSTOP | BS_PUSHBUTTON, 0, IDC_BTN_SV_UPDATE, hwnd, hinst, f);
    g.hwnd_lbl_sv_ulat = create_ctrl("STATIC", "新纬度:", 0, 0, IDC_LBL_SV_ULAT, hwnd, hinst, f);
    g.hwnd_edit_sv_ulat = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_ULAT, hwnd, hinst, f);
    g.hwnd_lbl_sv_ulng = create_ctrl("STATIC", "新经度:", 0, 0, IDC_LBL_SV_ULNG, hwnd, hinst, f);
    g.hwnd_edit_sv_ulng = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_ULNG, hwnd, hinst, f);
    g.hwnd_lbl_sv_uheading = create_ctrl("STATIC", "新朝向:", 0, 0, IDC_LBL_SV_UHEADING, hwnd, hinst, f);
    g.hwnd_edit_sv_uheading = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_UHEADING, hwnd, hinst, f);
    g.hwnd_lbl_sv_uplace = create_ctrl("STATIC", "新PlaceID:", 0, 0, IDC_LBL_SV_UPLACE, hwnd, hinst, f);
    g.hwnd_edit_sv_uplace = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_UPLACE, hwnd, hinst, f);
    g.hwnd_lbl_sv_utime = create_ctrl("STATIC", "新拍摄时间:", 0, 0, IDC_LBL_SV_UTIME, hwnd, hinst, f);
    g.hwnd_edit_sv_utime = create_ctrl("EDIT", "", WS_TABSTOP | ES_AUTOHSCROLL, WS_EX_CLIENTEDGE, IDC_EDIT_SV_UTIME, hwnd, hinst, f);
    g.hwnd_lbl_sv_utz = create_ctrl("STATIC", "时区:", 0, 0, IDC_LBL_SV_UTZ, hwnd, hinst, f);
    g.hwnd_cmb_sv_utz = create_ctrl("COMBOBOX", "", WS_TABSTOP | CBS_DROPDOWNLIST | WS_VSCROLL, 0, IDC_CMB_SV_UTZ, hwnd, hinst, f);

    const TZ_LABELS: [&str; 25] = [
        "UTC-12:00",
        "UTC-11:00",
        "UTC-10:00 夏威夷",
        "UTC-09:00 阿拉斯加",
        "UTC-08:00 太平洋",
        "UTC-07:00 山地",
        "UTC-06:00 中部",
        "UTC-05:00 东部",
        "UTC-04:00 大西洋",
        "UTC-03:00 巴西利亚",
        "UTC-02:00 中大西洋",
        "UTC-01:00 亚速尔",
        "UTC+00:00 伦敦",
        "UTC+01:00 巴黎/柏林",
        "UTC+02:00 雅典",
        "UTC+03:00 莫斯科",
        "UTC+04:00 迪拜",
        "UTC+05:00 孟买",
        "UTC+06:00 达卡",
        "UTC+07:00 曼谷",
        "UTC+08:00 北京/台北",
        "UTC+09:00 东京/首尔",
        "UTC+10:00 悉尼",
        "UTC+11:00 索罗门",
        "UTC+12:00 奥克兰",
    ];
    for cmb in [g.hwnd_cmb_sv_tz, g.hwnd_cmb_sv_utz] {
        for lbl in TZ_LABELS {
            let w = to_wide(lbl);
            SendMessageW(cmb, CB_ADDSTRING, 0, w.as_ptr() as LPARAM);
        }
        SendMessageW(cmb, CB_SETCURSEL, 20, 0); // 默认 UTC+08:00
    }

    g.tab4_ctrls = vec![
        g.hwnd_lbl_sv_auth,
        g.hwnd_btn_sv_auth,
        g.hwnd_btn_sv_clear_tok,
        g.hwnd_grp_sv_upload,
        g.hwnd_lbl_sv_file,
        g.hwnd_edit_sv_file,
        g.hwnd_btn_sv_browse,
        g.hwnd_lbl_sv_lat,
        g.hwnd_edit_sv_lat,
        g.hwnd_lbl_sv_lng,
        g.hwnd_edit_sv_lng,
        g.hwnd_lbl_sv_heading,
        g.hwnd_edit_sv_heading,
        g.hwnd_lbl_sv_place,
        g.hwnd_edit_sv_place,
        g.hwnd_lbl_sv_time,
        g.hwnd_edit_sv_time,
        g.hwnd_lbl_sv_tz,
        g.hwnd_cmb_sv_tz,
        g.hwnd_btn_sv_upload,
        g.hwnd_grp_sv_update,
        g.hwnd_lbl_sv_pid,
        g.hwnd_edit_sv_pid,
        g.hwnd_btn_sv_update,
        g.hwnd_lbl_sv_ulat,
        g.hwnd_edit_sv_ulat,
        g.hwnd_lbl_sv_ulng,
        g.hwnd_edit_sv_ulng,
        g.hwnd_lbl_sv_uheading,
        g.hwnd_edit_sv_uheading,
        g.hwnd_lbl_sv_uplace,
        g.hwnd_edit_sv_uplace,
        g.hwnd_lbl_sv_utime,
        g.hwnd_edit_sv_utime,
        g.hwnd_lbl_sv_utz,
        g.hwnd_cmb_sv_utz,
    ];

    update_sv_auth_label(g);

    // GroupBox 挂载擦底并与 Tab 依次沉底，确保绘制顺序严格为 Tab -> GroupBox -> 交互控件
    for grp in [
        g.hwnd_grp_ops,
        g.hwnd_grp_new,
        g.hwnd_grp_webp,
        g.hwnd_grp_keep,
        g.hwnd_grp_sv_upload,
        g.hwnd_grp_sv_update,
    ] {
        subclass_groupbox(grp);
        SetWindowPos(
            grp,
            HWND_BOTTOM,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
    SetWindowPos(
        g.hwnd_tab,
        HWND_BOTTOM,
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
    );

    switch_tab(g, 0);
}

pub(super) unsafe fn update_sv_auth_label(g: &GuiData) {
    let has_tok = street_view::has_stored_token(&g.state.config);
    let cred_note = match street_view::resolve_credentials_path(&g.state.config) {
        Some(p) => {
            let fname = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("credentials.json");
            format!("凭据: privy/{}", fname)
        }
        None => "缺少 privy/streetview_credentials.json 或 credentials.json".to_string(),
    };
    let text = if has_tok {
        format!("Street View OAuth: 已授权 ({})", cred_note)
    } else {
        format!("Street View OAuth: 未授权 ({})", cred_note)
    };
    set_window_text(g.hwnd_lbl_sv_auth, &text);
    set_window_text(
        g.hwnd_btn_sv_auth,
        if has_tok { "重新授权" } else { "登录授权" },
    );
    EnableWindow(g.hwnd_btn_sv_clear_tok, if has_tok { 1 } else { 0 });
}

pub(super) unsafe fn switch_tab(g: &GuiData, idx: i32) {
    let tabs: [(i32, &[HWND]); 5] = [
        (0, &g.tab0_ctrls),
        (1, &g.tab1_ctrls),
        (2, &g.tab2_ctrls),
        (3, &g.tab3_ctrls),
        (4, &g.tab4_ctrls),
    ];
    // 先隐藏非目标标签页，再显示目标标签页，避免切页瞬间两页控件同时可见
    for (ti, ctrls) in tabs {
        if ti != idx {
            for &h in ctrls {
                ShowWindow(h, SW_HIDE);
            }
        }
    }
    for (ti, ctrls) in tabs {
        if ti == idx {
            for &h in ctrls {
                ShowWindow(h, SW_SHOW);
            }
        }
    }
    if !g.hwnd_main.is_null() {
        RedrawWindow(
            g.hwnd_main,
            std::ptr::null(),
            std::ptr::null_mut(),
            RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW,
        );
    }
}

pub(super) unsafe fn apply_fonts_to_all_controls(g: &GuiData) {
    let f = g.font_ui as usize;
    let fm = g.font_mono as usize;
    for h in [g.hwnd_tab, g.hwnd_lbl_log, g.hwnd_btn_clear_log] {
        if !h.is_null() {
            SendMessageW(h, WM_SETFONT, f, 1);
        }
    }
    if !g.hwnd_edit_log.is_null() {
        SendMessageW(g.hwnd_edit_log, WM_SETFONT, fm, 1);
    }
    for &h in g
        .tab0_ctrls
        .iter()
        .chain(g.tab1_ctrls.iter())
        .chain(g.tab2_ctrls.iter())
        .chain(g.tab3_ctrls.iter())
        .chain(g.tab4_ctrls.iter())
    {
        if h.is_null() {
            continue;
        }
        let use_mono = h == g.hwnd_tv_pack
            || h == g.hwnd_tv_downloads
            || h == g.hwnd_tv_apply
            || h == g.hwnd_tv_backup
            || h == g.hwnd_edit_syn_custom
            || h == g.hwnd_edit_oov_report
            || h == g.hwnd_edit_sv_pid;
        SendMessageW(h, WM_SETFONT, if use_mono { fm } else { f }, 1);
    }
}

pub(super) unsafe fn layout_controls(g: &GuiData, hwnd: HWND) {
    let d = g.dpi;
    let s = |v: i32| sc(v, d);

    let mut rc: RECT = std::mem::zeroed();
    GetClientRect(hwnd, &mut rc);
    let w = (rc.right - rc.left).max(s(780));
    let h = (rc.bottom - rc.top).max(s(570));

    let pad = s(10);
    let log_h = s(185);
    let log_top = h - pad - log_h;
    let log_hdr_y = log_top - s(25);

    MoveWindow(g.hwnd_lbl_log, pad, log_hdr_y + s(3), (w - pad * 2 - s(90)).max(s(220)), s(20), 1);
    MoveWindow(g.hwnd_btn_clear_log, w - pad - s(78), log_hdr_y, s(78), s(22), 1);
    MoveWindow(g.hwnd_edit_log, pad, log_top, w - pad * 2, log_h, 1);

    let tab_h = (log_hdr_y - pad - s(6)).max(s(300));
    MoveWindow(g.hwnd_tab, pad, pad, w - pad * 2, tab_h, 1);

    let inner_x = pad + s(10);
    let inner_y = pad + s(32);
    let inner_w = w - (pad + s(10)) * 2;
    let inner_h = tab_h - s(40);

    // --- Tab 0 布局 ---
    let mut y = inner_y;
    MoveWindow(g.hwnd_grp_ops, inner_x, y, inner_w, s(114), 1);
    let mut bx = inner_x + s(12);
    let by1 = y + s(22);
    let ops_btn_width = |h: HWND| -> Option<i32> {
        if h == g.hwnd_btn_open_site {
            Some(124)
        } else if h == g.hwnd_btn_gen {
            Some(64)
        } else if h == g.hwnd_btn_gen_push {
            Some(94)
        } else if h == g.hwnd_btn_push {
            Some(64)
        } else if h == g.hwnd_btn_sim {
            Some(96)
        } else if h == g.hwnd_btn_selfcheck {
            Some(80)
        } else if h == g.hwnd_btn_root {
            Some(64)
        } else {
            None
        }
    };
    for &btn in &g.tab0_ctrls {
        if let Some(bw) = ops_btn_width(btn) {
            let sbw = s(bw);
            MoveWindow(btn, bx, by1, sbw, s(25), 1);
            bx += sbw + s(6);
        }
    }
    let by2 = y + s(53);
    MoveWindow(g.hwnd_lbl_commit, inner_x + s(12), by2 + s(3), s(94), s(20), 1);
    let reauth_w = s(138);
    let commit_w = (inner_w - s(12) - s(96) - s(10) - reauth_w - s(12)).max(s(160));
    MoveWindow(g.hwnd_edit_commit, inner_x + s(108), by2, commit_w, s(23), 1);
    MoveWindow(g.hwnd_btn_reauth, inner_x + inner_w - s(12) - reauth_w, by2 - s(1), reauth_w, s(24), 1);

    let by3 = y + s(83);
    MoveWindow(g.hwnd_lbl_port, inner_x + s(12), by3 + s(3), s(60), s(20), 1);
    MoveWindow(g.hwnd_edit_port, inner_x + s(74), by3, s(54), s(23), 1);
    MoveWindow(g.hwnd_lbl_sim_port, inner_x + s(138), by3 + s(3), s(60), s(20), 1);
    MoveWindow(g.hwnd_edit_sim_port, inner_x + s(200), by3, s(54), s(23), 1);
    MoveWindow(g.hwnd_btn_save_ports, inner_x + s(260), by3 - s(1), s(72), s(24), 1);


    y += s(120);
    MoveWindow(g.hwnd_grp_new, inner_x, y, inner_w, s(56), 1);
    let ny = y + s(22);
    MoveWindow(g.hwnd_lbl_new_title, inner_x + s(12), ny + s(3), s(38), s(20), 1);
    MoveWindow(g.hwnd_edit_new_title, inner_x + s(52), ny, s(210), s(23), 1);
    MoveWindow(g.hwnd_lbl_new_cat_h, inner_x + s(272), ny + s(3), s(48), s(20), 1);
    MoveWindow(g.hwnd_edit_new_cat, inner_x + s(322), ny, s(190), s(23), 1);
    MoveWindow(g.hwnd_chk_new_open, inner_x + s(522), ny + s(2), s(166), s(20), 1);
    MoveWindow(g.hwnd_btn_new, inner_x + inner_w - s(124), ny - s(1), s(112), s(25), 1);

    y += s(62);
    MoveWindow(g.hwnd_grp_webp, inner_x, y, inner_w, s(56), 1);
    let wy = y + s(22);
    MoveWindow(g.hwnd_lbl_webp_w, inner_x + s(12), wy + s(3), s(64), s(20), 1);
    MoveWindow(g.hwnd_edit_webp_w, inner_x + s(78), wy, s(58), s(23), 1);
    MoveWindow(g.hwnd_lbl_webp_q, inner_x + s(146), wy + s(3), s(74), s(20), 1);
    MoveWindow(g.hwnd_edit_webp_q, inner_x + s(222), wy, s(48), s(23), 1);
    MoveWindow(g.hwnd_chk_webp_alt, inner_x + s(282), wy + s(2), s(116), s(20), 1);
    MoveWindow(g.hwnd_chk_webp_map, inner_x + s(404), wy + s(2), s(130), s(20), 1);
    MoveWindow(g.hwnd_btn_webp, inner_x + inner_w - s(124), wy - s(1), s(112), s(25), 1);

    y += s(62);
    MoveWindow(g.hwnd_grp_keep, inner_x, y, inner_w, s(56), 1);
    let ky = y + s(22);
    MoveWindow(g.hwnd_lbl_keep_mode, inner_x + s(12), ky + s(3), s(38), s(20), 1);
    MoveWindow(g.hwnd_cmb_keep_mode, inner_x + s(52), ky - s(1), s(152), s(120), 1);
    MoveWindow(g.hwnd_lbl_keep_tag, inner_x + s(214), ky + s(3), s(60), s(20), 1);
    MoveWindow(g.hwnd_edit_keep_tag, inner_x + s(276), ky, s(140), s(23), 1);
    MoveWindow(g.hwnd_lbl_keep_cat, inner_x + s(426), ky + s(3), s(60), s(20), 1);
    MoveWindow(g.hwnd_edit_keep_cat, inner_x + s(488), ky, s(140), s(23), 1);
    MoveWindow(g.hwnd_btn_keep, inner_x + inner_w - s(124), ky - s(1), s(112), s(25), 1);

    // --- Tab 1 布局 ---
    MoveWindow(g.hwnd_lbl_pack_preset, inner_x, inner_y + s(4), s(38), s(20), 1);
    MoveWindow(g.hwnd_cmb_pack_preset, inner_x + s(40), inner_y, s(260), s(200), 1);
    MoveWindow(g.hwnd_btn_preset_only, inner_x + s(306), inner_y, s(74), s(24), 1);
    MoveWindow(g.hwnd_btn_preset_add, inner_x + s(386), inner_y, s(74), s(24), 1);
    MoveWindow(g.hwnd_btn_git_mod, inner_x + s(466), inner_y, s(98), s(24), 1);
    MoveWindow(g.hwnd_chk_pack_more, inner_x + s(572), inner_y + s(2), s(96), s(20), 1);

    let p_row2 = inner_y + s(30);
    MoveWindow(g.hwnd_lbl_preset_name, inner_x, p_row2 + s(4), s(52), s(20), 1);
    let psave_w = s(112);
    let pdel_w = s(68);
    let mode_lbl_w = s(36);
    let mode_cmb_w = s(86);
    let md_lbl_w = s(74);
    let md_edit_w = s(52);
    let md_unit_w = s(24);
    let md_group_w = mode_lbl_w + mode_cmb_w + md_lbl_w + md_edit_w + md_unit_w + s(20);
    let pname_w = (inner_w - s(54) - psave_w - pdel_w - md_group_w - s(24))
        .max(s(120))
        .min(s(300));
    MoveWindow(g.hwnd_edit_preset_name, inner_x + s(54), p_row2, pname_w, s(23), 1);
    MoveWindow(g.hwnd_btn_preset_save, inner_x + s(54) + pname_w + s(6), p_row2 - s(1), psave_w, s(24), 1);
    MoveWindow(g.hwnd_btn_preset_del, inner_x + s(54) + pname_w + psave_w + s(12), p_row2 - s(1), pdel_w, s(24), 1);

    let md_x = inner_x + inner_w - md_group_w;
    MoveWindow(g.hwnd_lbl_pack_mode, md_x, p_row2 + s(4), mode_lbl_w, s(20), 1);
    MoveWindow(g.hwnd_cmb_pack_mode, md_x + mode_lbl_w + s(2), p_row2 - s(1), mode_cmb_w, s(120), 1);
    MoveWindow(g.hwnd_lbl_pack_md_max, md_x + mode_lbl_w + mode_cmb_w + s(8), p_row2 + s(4), md_lbl_w, s(20), 1);
    MoveWindow(g.hwnd_edit_pack_md_max, md_x + mode_lbl_w + mode_cmb_w + md_lbl_w + s(10), p_row2, md_edit_w, s(23), 1);
    MoveWindow(g.hwnd_lbl_pack_md_unit, md_x + mode_lbl_w + mode_cmb_w + md_lbl_w + md_edit_w + s(14), p_row2 + s(4), md_unit_w, s(20), 1);

    let p_row3 = p_row2 + s(30);
    MoveWindow(g.hwnd_lbl_pack_filter, inner_x, p_row3 + s(4), s(38), s(20), 1);
    let zip_btn_w = s(148);
    let clr_w = s(72);
    let ref_w = s(56);
    let flt_w = (inner_w - s(40) - clr_w - ref_w - zip_btn_w - s(24)).max(s(140));
    MoveWindow(g.hwnd_edit_pack_filter, inner_x + s(40), p_row3, flt_w, s(23), 1);
    MoveWindow(g.hwnd_btn_pack_clear, inner_x + s(40) + flt_w + s(6), p_row3 - s(1), clr_w, s(24), 1);
    MoveWindow(g.hwnd_btn_pack_refresh, inner_x + s(40) + flt_w + clr_w + s(12), p_row3 - s(1), ref_w, s(24), 1);
    MoveWindow(g.hwnd_btn_pack_zip, inner_x + inner_w - zip_btn_w, p_row3 - s(1), zip_btn_w, s(24), 1);

    let tv1_top = p_row3 + s(29);
    let tv1_h = (inner_h - s(89) - s(22)).max(s(90));
    MoveWindow(g.hwnd_tv_pack, inner_x, tv1_top, inner_w, tv1_h, 1);
    MoveWindow(g.hwnd_lbl_pack_status, inner_x, tv1_top + tv1_h + s(4), inner_w, s(19), 1);

    // --- Tab 2 布局 ---
    MoveWindow(g.hwnd_btn_apply_browse, inner_x, inner_y, s(118), s(25), 1);
    MoveWindow(g.hwnd_chk_apply_bak, inner_x + s(124), inner_y + s(3), s(92), s(20), 1);
    MoveWindow(g.hwnd_chk_apply_enc, inner_x + s(220), inner_y + s(3), s(136), s(20), 1);
    MoveWindow(g.hwnd_chk_apply_build, inner_x + s(360), inner_y + s(3), s(202), s(20), 1);
    MoveWindow(g.hwnd_btn_apply_exec, inner_x + inner_w - s(126), inner_y, s(126), s(25), 1);

    let a_row2 = inner_y + s(30);
    let rb_btn_w = s(86);
    let rb_ref_w = s(78);
    let cmb_w = (inner_w - s(68) - rb_btn_w - rb_ref_w - s(20))
        .max(s(180))
        .min(s(420));
    MoveWindow(g.hwnd_lbl_rollback, inner_x, a_row2 + s(4), s(64), s(20), 1);
    MoveWindow(g.hwnd_cmb_rollback, inner_x + s(68), a_row2, cmb_w, s(180), 1);
    MoveWindow(g.hwnd_btn_rollback, inner_x + s(68) + cmb_w + s(6), a_row2 - s(1), rb_btn_w, s(24), 1);
    MoveWindow(g.hwnd_btn_bak_refresh, inner_x + s(68) + cmb_w + rb_btn_w + s(12), a_row2 - s(1), rb_ref_w, s(24), 1);

    let a_hdr_y = a_row2 + s(29);
    let tv2_top = a_hdr_y + s(23);
    let tv2_h = (inner_h - s(83) - s(22)).max(s(90));
    let a_gap = s(8);
    let avail_w = (inner_w - a_gap * 2).max(s(300));
    let col1_w = (avail_w * 32) / 100;
    let col2_w = (avail_w * 36) / 100;
    let col3_w = avail_w - col1_w - col2_w;
    let col1_x = inner_x;
    let col2_x = col1_x + col1_w + a_gap;
    let col3_x = col2_x + col2_w + a_gap;
    let mini_btn_w = s(44);
    let mini_gap = s(4);

    let dl_lbl_w = (col1_w - mini_btn_w * 2 - mini_gap * 2).max(s(60));
    MoveWindow(g.hwnd_lbl_dl_tree, col1_x, a_hdr_y + s(3), dl_lbl_w, s(18), 1);
    MoveWindow(g.hwnd_btn_dl_open, col1_x + col1_w - mini_btn_w * 2 - mini_gap, a_hdr_y, mini_btn_w, s(21), 1);
    MoveWindow(g.hwnd_btn_dl_del, col1_x + col1_w - mini_btn_w, a_hdr_y, mini_btn_w, s(21), 1);
    MoveWindow(g.hwnd_tv_downloads, col1_x, tv2_top, col1_w, tv2_h, 1);
    MoveWindow(g.hwnd_lbl_dl_status, col1_x, tv2_top + tv2_h + s(4), col1_w, s(19), 1);

    MoveWindow(g.hwnd_lbl_apply_tree, col2_x, a_hdr_y + s(3), col2_w, s(18), 1);
    MoveWindow(g.hwnd_tv_apply, col2_x, tv2_top, col2_w, tv2_h, 1);
    MoveWindow(g.hwnd_lbl_apply_status, col2_x, tv2_top + tv2_h + s(4), col2_w, s(19), 1);

    let bak_lbl_w = (col3_w - mini_btn_w * 2 - mini_gap * 2).max(s(60));
    MoveWindow(g.hwnd_lbl_backup_tree, col3_x, a_hdr_y + s(3), bak_lbl_w, s(18), 1);
    MoveWindow(g.hwnd_btn_backup_open, col3_x + col3_w - mini_btn_w * 2 - mini_gap, a_hdr_y, mini_btn_w, s(21), 1);
    MoveWindow(g.hwnd_btn_backup_del, col3_x + col3_w - mini_btn_w, a_hdr_y, mini_btn_w, s(21), 1);
    MoveWindow(g.hwnd_tv_backup, col3_x, tv2_top, col3_w, tv2_h, 1);
    MoveWindow(g.hwnd_lbl_backup_status, col3_x, tv2_top + tv2_h + s(4), col3_w, s(19), 1);

    // --- Tab 3 布局 ---
    MoveWindow(g.hwnd_btn_syn_save, inner_x, inner_y, s(134), s(25), 1);
    MoveWindow(g.hwnd_btn_syn_rebuild, inner_x + s(140), inner_y, s(162), s(25), 1);
    MoveWindow(g.hwnd_btn_syn_import, inner_x + s(308), inner_y, s(114), s(25), 1);
    MoveWindow(g.hwnd_btn_oov_refresh, inner_x + inner_w - s(116), inner_y, s(116), s(25), 1);

    let syn_lbl_y = inner_y + s(31);
    let syn_edit_y = syn_lbl_y + s(20);
    let syn_edit_h = (inner_h - s(53)).max(s(120));
    let half_gap = s(10);
    let left_w = (inner_w - half_gap) / 2;
    let right_x = inner_x + left_w + half_gap;
    let right_w = inner_w - left_w - half_gap;

    MoveWindow(g.hwnd_lbl_syn_custom, inner_x, syn_lbl_y, left_w, s(19), 1);
    MoveWindow(g.hwnd_edit_syn_custom, inner_x, syn_edit_y, left_w, syn_edit_h, 1);
    MoveWindow(g.hwnd_lbl_oov_report, right_x, syn_lbl_y, right_w, s(19), 1);
    MoveWindow(g.hwnd_edit_oov_report, right_x, syn_edit_y, right_w, syn_edit_h, 1);

    // --- Tab 4 布局：街景上传 ---
    let sv_clr_w = s(86);
    let sv_auth_w = s(92);
    let sv_auth_lbl_w = (inner_w - sv_auth_w - sv_clr_w - s(16)).max(s(220));
    MoveWindow(g.hwnd_lbl_sv_auth, inner_x, inner_y + s(4), sv_auth_lbl_w, s(20), 1);
    MoveWindow(g.hwnd_btn_sv_auth, inner_x + inner_w - sv_auth_w - sv_clr_w - s(6), inner_y, sv_auth_w, s(25), 1);
    MoveWindow(g.hwnd_btn_sv_clear_tok, inner_x + inner_w - sv_clr_w, inner_y, sv_clr_w, s(25), 1);

    let sv_g1_y = inner_y + s(32);
    let sv_g1_h = s(118);
    MoveWindow(g.hwnd_grp_sv_upload, inner_x, sv_g1_y, inner_w, sv_g1_h, 1);

    let sv_pad = s(12);
    let sv_in_x = inner_x + sv_pad;
    let sv_in_w = (inner_w - sv_pad * 2).max(s(500));

    let sv_r1 = sv_g1_y + s(22);
    let sv_browse_w = s(106);
    let sv_file_lbl_w = s(68);
    let sv_file_w = (sv_in_w - sv_file_lbl_w - sv_browse_w - s(12)).max(s(160));
    MoveWindow(g.hwnd_lbl_sv_file, sv_in_x, sv_r1 + s(3), sv_file_lbl_w, s(20), 1);
    MoveWindow(g.hwnd_edit_sv_file, sv_in_x + sv_file_lbl_w + s(4), sv_r1, sv_file_w, s(23), 1);
    MoveWindow(g.hwnd_btn_sv_browse, sv_in_x + sv_in_w - sv_browse_w, sv_r1 - s(1), sv_browse_w, s(24), 1);

    let sv_r2 = sv_r1 + s(30);
    let sv_col_gap = s(8);
    let sv_col_w = ((sv_in_w - sv_col_gap * 3) / 4).max(s(110));
    let sv_c1 = sv_in_x;
    let sv_c2 = sv_c1 + sv_col_w + sv_col_gap;
    let sv_c3 = sv_c2 + sv_col_w + sv_col_gap;
    let sv_c4 = sv_c3 + sv_col_w + sv_col_gap;
    let sv_c4_w = (sv_in_x + sv_in_w - sv_c4).max(s(110));

    MoveWindow(g.hwnd_lbl_sv_lat, sv_c1, sv_r2 + s(3), s(40), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_lat, sv_c1 + s(42), sv_r2, (sv_col_w - s(42)).max(s(60)), s(23), 1);
    MoveWindow(g.hwnd_lbl_sv_lng, sv_c2, sv_r2 + s(3), s(40), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_lng, sv_c2 + s(42), sv_r2, (sv_col_w - s(42)).max(s(60)), s(23), 1);
    MoveWindow(g.hwnd_lbl_sv_heading, sv_c3, sv_r2 + s(3), s(74), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_heading, sv_c3 + s(76), sv_r2, (sv_col_w - s(76)).max(s(40)), s(23), 1);
    MoveWindow(g.hwnd_lbl_sv_place, sv_c4, sv_r2 + s(3), s(58), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_place, sv_c4 + s(60), sv_r2, (sv_c4_w - s(60)).max(s(50)), s(23), 1);

    let sv_r3 = sv_r2 + s(30);
    let sv_up_btn_w = s(126);
    MoveWindow(g.hwnd_lbl_sv_time, sv_in_x, sv_r3 + s(3), s(64), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_time, sv_in_x + s(66), sv_r3, s(148), s(23), 1);
    MoveWindow(g.hwnd_lbl_sv_tz, sv_in_x + s(224), sv_r3 + s(3), s(38), s(20), 1);
    MoveWindow(g.hwnd_cmb_sv_tz, sv_in_x + s(264), sv_r3 - s(1), s(180), s(240), 1);
    MoveWindow(g.hwnd_btn_sv_upload, sv_in_x + sv_in_w - sv_up_btn_w, sv_r3 - s(1), sv_up_btn_w, s(25), 1);

    let sv_g2_y = sv_g1_y + sv_g1_h + s(10);
    let sv_g2_h = s(118);
    MoveWindow(g.hwnd_grp_sv_update, inner_x, sv_g2_y, inner_w, sv_g2_h, 1);

    let sv_u1 = sv_g2_y + s(22);
    let sv_upd_btn_w = s(126);
    let sv_pid_lbl_w = s(68);
    let sv_pid_w = (sv_in_w - sv_pid_lbl_w - sv_upd_btn_w - s(12)).max(s(160));
    MoveWindow(g.hwnd_lbl_sv_pid, sv_in_x, sv_u1 + s(3), sv_pid_lbl_w, s(20), 1);
    MoveWindow(g.hwnd_edit_sv_pid, sv_in_x + sv_pid_lbl_w + s(4), sv_u1, sv_pid_w, s(23), 1);
    MoveWindow(g.hwnd_btn_sv_update, sv_in_x + sv_in_w - sv_upd_btn_w, sv_u1 - s(1), sv_upd_btn_w, s(25), 1);

    let sv_u2 = sv_u1 + s(30);
    MoveWindow(g.hwnd_lbl_sv_ulat, sv_c1, sv_u2 + s(3), s(48), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_ulat, sv_c1 + s(50), sv_u2, (sv_col_w - s(50)).max(s(50)), s(23), 1);
    MoveWindow(g.hwnd_lbl_sv_ulng, sv_c2, sv_u2 + s(3), s(48), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_ulng, sv_c2 + s(50), sv_u2, (sv_col_w - s(50)).max(s(50)), s(23), 1);
    MoveWindow(g.hwnd_lbl_sv_uheading, sv_c3, sv_u2 + s(3), s(48), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_uheading, sv_c3 + s(50), sv_u2, (sv_col_w - s(50)).max(s(50)), s(23), 1);
    MoveWindow(g.hwnd_lbl_sv_uplace, sv_c4, sv_u2 + s(3), s(64), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_uplace, sv_c4 + s(66), sv_u2, (sv_c4_w - s(66)).max(s(50)), s(23), 1);

    let sv_u3 = sv_u2 + s(30);
    MoveWindow(g.hwnd_lbl_sv_utime, sv_in_x, sv_u3 + s(3), s(74), s(20), 1);
    MoveWindow(g.hwnd_edit_sv_utime, sv_in_x + s(76), sv_u3, s(148), s(23), 1);
    MoveWindow(g.hwnd_lbl_sv_utz, sv_in_x + s(234), sv_u3 + s(3), s(38), s(20), 1);
    MoveWindow(g.hwnd_cmb_sv_utz, sv_in_x + s(274), sv_u3 - s(1), s(180), s(240), 1);

    // 缩放后原子触发全窗口及子控件重绘，确保 Tab 背景不会覆盖内容区
    RedrawWindow(
        hwnd,
        std::ptr::null(),
        std::ptr::null_mut(),
        RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN,
    );
}

pub(super) unsafe fn update_log_header_and_button(g: &mut GuiData) {
    let kb = g.state.logs.size_bytes() / 1024;
    if g.log_size_kb != Some(kb) {
        g.log_size_kb = Some(kb);
        let label = format!(
            "运行日志 ({} KB)",
            kb
        );
        set_window_text(g.hwnd_lbl_log, &label);
    }
    let should_red = kb > LOG_RED_THRESHOLD_KB;
    if g.log_btn_red != should_red {
        g.log_btn_red = should_red;
        let style = if should_red {
            BS_OWNERDRAW
        } else {
            BS_PUSHBUTTON
        };
        SendMessageW(g.hwnd_btn_clear_log, BM_SETSTYLE, style as WPARAM, 1);
        RedrawWindow(
            g.hwnd_btn_clear_log,
            std::ptr::null(),
            std::ptr::null_mut(),
            RDW_INVALIDATE | RDW_ERASE,
        );
    }
}

pub(super) unsafe fn draw_red_clear_log_button(g: &GuiData, dis: &DrawItemStruct) {
    let hdc = dis.hdc;
    let rc = dis.rc_item;
    let pressed = (dis.item_state & ODS_SELECTED) != 0;
    let focused = (dis.item_state & ODS_FOCUS) != 0;

    let bg = if pressed {
        g.btn_red_pressed_brush
    } else {
        g.btn_red_brush
    };
    FillRect(hdc, &rc, bg);
    FrameRect(hdc, &rc, g.btn_red_border_brush);

    if focused {
        let focus_rc = RECT {
            left: rc.left + 2,
            top: rc.top + 2,
            right: rc.right - 2,
            bottom: rc.bottom - 2,
        };
        FrameRect(hdc, &focus_rc, g.edit_ro_brush);
    }

    let old_font = SelectObject(hdc, g.font_ui as _);
    SetBkMode(hdc, GDI_TRANSPARENT);
    SetTextColor(hdc, BTN_RED_TEXT_RGB);

    let label_w = to_wide("清空日志");
    let text_len = (label_w.len().saturating_sub(1)) as i32;
    let mut sz: SIZE = std::mem::zeroed();
    GetTextExtentPoint32W(hdc, label_w.as_ptr(), text_len, &mut sz);
    let shift = if pressed { 1 } else { 0 };
    let tx = rc.left + ((rc.right - rc.left) - sz.cx) / 2 + shift;
    let ty = rc.top + ((rc.bottom - rc.top) - sz.cy) / 2 + shift;
    TextOutW(hdc, tx, ty, label_w.as_ptr(), text_len);

    SelectObject(hdc, old_font);
}

pub(super) unsafe fn drain_logs_to_edit(g: &mut GuiData) {
    let (new_max_id, chunk) = g.state.logs.since_newest_first(g.last_log_id);
    if !chunk.is_empty() {
        let is_initial = g.last_log_id == 0;
        g.last_log_id = g.last_log_id.max(new_max_id);

        let cur_len = GetWindowTextLengthW(g.hwnd_edit_log);
        if is_initial || cur_len == 0 {
            set_window_text(g.hwnd_edit_log, &chunk);
        } else if cur_len > 160_000 {
            // 超长时直接按内存环形缓冲重绘（新来居上），防界面卡顿
            let (all_id, full_text) = g.state.logs.all_newest_first();
            g.last_log_id = g.last_log_id.max(all_id);
            set_window_text(g.hwnd_edit_log, &full_text);
        } else {
            // 新来居上：插到第 0 偏移处
            let w = to_wide(&chunk);
            SendMessageW(g.hwnd_edit_log, EM_SETSEL, 0, 0);
            SendMessageW(g.hwnd_edit_log, EM_REPLACESEL, 0, w.as_ptr() as LPARAM);
        }
        SendMessageW(g.hwnd_edit_log, EM_SETSEL, 0, 0);
        SendMessageW(g.hwnd_edit_log, EM_SCROLLCARET, 0, 0);
    }
    update_log_header_and_button(g);
}
