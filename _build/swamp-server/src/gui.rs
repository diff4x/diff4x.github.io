#![cfg(windows)]
//! Win32 Per-Monitor HiDPI 桌面管理窗口（常规构建/发布、打包协作、回填补丁、同义词与街景上传）。

mod commands;
mod layout;
mod treeview;
mod win_helpers;

use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    CreateBitmap, CreateFontW, CreateSolidBrush, FillRect, FrameRect, GetSysColorBrush,
    GetTextExtentPoint32W, RedrawWindow, SelectObject, SetBkColor, SetBkMode, SetTextColor,
    TextOutW, COLOR_3DFACE, DEFAULT_CHARSET, FW_NORMAL, HBRUSH, HDC, HFONT, RDW_ALLCHILDREN,
    RDW_ERASE, RDW_INVALIDATE, RDW_UPDATENOW,
};
use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
use windows_sys::Win32::UI::Controls::{
    InitCommonControlsEx, ImageList_Add, ImageList_Create, ImageList_Destroy, HIMAGELIST,
    ICC_TAB_CLASSES, ICC_TREEVIEW_CLASSES, ILC_COLOR32, ILC_MASK, INITCOMMONCONTROLSEX, NMHDR,
    NMTVKEYDOWN, NM_CLICK, NM_DBLCLK, TCIF_TEXT, TCITEMW, TCM_GETCURSEL, TCM_INSERTITEMW,
    TCN_SELCHANGE, TVE_EXPAND, TVGN_CHILD, TVGN_NEXT, TVHITTESTINFO, TVHT_ONITEMSTATEICON,
    TVIF_PARAM, TVIF_STATE, TVIF_TEXT, TVINSERTSTRUCTW, TVIS_STATEIMAGEMASK, TVITEMW, TVI_LAST,
    TVI_ROOT, TVM_DELETEITEM, TVM_EXPAND, TVM_GETITEMW, TVM_GETNEXTITEM, TVM_HITTEST,
    TVM_INSERTITEMW, TVM_SETIMAGELIST, TVM_SETITEMW, TVN_KEYDOWN, TVSIL_STATE,
};
use windows_sys::Win32::UI::Controls::Dialogs::{GetOpenFileNameW, OPENFILENAMEW};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
use windows_sys::Win32::UI::Shell::{
    DragAcceptFiles, DragFinish, DragQueryFileW, Shell_NotifyIconW, HDROP, NIF_ICON, NIF_MESSAGE,
    NIF_TIP, NIM_ADD, NIM_DELETE, NIM_MODIFY, NOTIFYICONDATAW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CallWindowProcW, CreateIconIndirect, CreatePopupMenu, CreateWindowExW,
    DefWindowProcW, DestroyIcon, DestroyMenu, DestroyWindow, DispatchMessageW, GetClientRect,
    GetCursorPos, GetMessageW, GetWindowLongPtrW, GetWindowTextLengthW,
    GetWindowTextW, IsIconic,
    KillTimer, LoadCursorW, MessageBoxW, MoveWindow, PostMessageW, PostQuitMessage, RegisterClassW,
    RegisterWindowMessageW, SendMessageW, SetForegroundWindow, SetTimer, SetWindowLongPtrW,
    SetWindowPos, SetWindowTextW, ShowWindow, TrackPopupMenu, TranslateMessage,
    BS_AUTOCHECKBOX as RAW_BS_AUTOCHECKBOX, BS_GROUPBOX as RAW_BS_GROUPBOX,
    BS_PUSHBUTTON as RAW_BS_PUSHBUTTON, CBS_DROPDOWNLIST as RAW_CBS_DROPDOWNLIST, CREATESTRUCTW,
    ES_AUTOHSCROLL as RAW_ES_AUTOHSCROLL, ES_AUTOVSCROLL as RAW_ES_AUTOVSCROLL,
    ES_MULTILINE as RAW_ES_MULTILINE, ES_READONLY as RAW_ES_READONLY, GWLP_USERDATA, GWLP_WNDPROC,
    HICON, HMENU, HWND_BOTTOM, ICONINFO, ICON_BIG, ICON_SMALL, IDC_ARROW, IDYES, MB_ICONINFORMATION,
    MB_ICONWARNING, MB_OK, MB_YESNO, MF_STRING, MINMAXINFO, MSG, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, SW_HIDE, SW_RESTORE, SW_SHOW, TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_APP, WM_CLOSE,
    WM_COMMAND, WM_CREATE, WM_CTLCOLORSTATIC, WM_DESTROY, WM_DROPFILES, WM_ENDSESSION,
    WM_ERASEBKGND, WM_GETMINMAXINFO, WM_LBUTTONDBLCLK, WM_LBUTTONUP, WM_NOTIFY, WM_NULL,
    WM_RBUTTONUP, WM_SETFONT, WM_SETICON, WM_SIZE, WM_TIMER, WNDCLASSW, WS_CHILD, WS_CLIPCHILDREN,
    WS_CLIPSIBLINGS, WS_EX_CLIENTEDGE, WS_HSCROLL, WS_OVERLAPPEDWINDOW, WS_TABSTOP, WS_VISIBLE,
    WS_VSCROLL,
};

// 统一将控件样式与标准消息常量对齐为 u32（windows-sys 0.59 中部分 BS_*/ES_*/CBS_* 定义为 i32）
const BS_AUTOCHECKBOX: u32 = RAW_BS_AUTOCHECKBOX as u32;
const BS_GROUPBOX: u32 = RAW_BS_GROUPBOX as u32;
const BS_PUSHBUTTON: u32 = RAW_BS_PUSHBUTTON as u32;
const CBS_DROPDOWNLIST: u32 = RAW_CBS_DROPDOWNLIST as u32;
const ES_AUTOHSCROLL: u32 = RAW_ES_AUTOHSCROLL as u32;
const ES_AUTOVSCROLL: u32 = RAW_ES_AUTOVSCROLL as u32;
const ES_MULTILINE: u32 = RAW_ES_MULTILINE as u32;
const ES_READONLY: u32 = RAW_ES_READONLY as u32;

const TVS_HASBUTTONS: u32 = 0x0001;
const TVS_HASLINES: u32 = 0x0002;
const TVS_LINESATROOT: u32 = 0x0004;
const TVS_SHOWSELALWAYS: u32 = 0x0020;
const TCM_SETCURSEL: u32 = 0x130C;
const ES_WANTRETURN: u32 = 0x1000;
const CBN_SELCHANGE: u16 = 1;
const EM_SETLIMITTEXT: u32 = 0x00C5;
const WM_DPICHANGED: u32 = 0x02E0;
const WM_DRAWITEM: u32 = 0x002B;
const BS_OWNERDRAW: u32 = 0x0000_000B;
const BM_SETSTYLE: u32 = 0x00F4;
const ODS_SELECTED: u32 = 0x0001;
const ODS_FOCUS: u32 = 0x0010;
const GDI_TRANSPARENT: i32 = 1;
const GDI_OPAQUE: i32 = 2;
const CLEARTYPE_QUALITY: u32 = 5;
const RO_EDIT_BG_RGB: u32 = 0x00FF_FFFF;
// Win32 COLORREF 为 0x00BBGGRR
const BTN_RED_BG_RGB: u32 = 0x0026_26DC;
const BTN_RED_PRESSED_RGB: u32 = 0x001C_1CB9;
const BTN_RED_BORDER_RGB: u32 = 0x001B_1B99;
const BTN_RED_TEXT_RGB: u32 = 0x00FF_FFFF;
const LOG_RED_THRESHOLD_KB: u64 = 100;
const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
const OFN_EXPLORER: u32 = 0x0008_0000;

#[repr(C)]
struct DrawItemStruct {
    ctl_type: u32,
    ctl_id: u32,
    item_id: u32,
    item_action: u32,
    item_state: u32,
    hwnd_item: HWND,
    hdc: HDC,
    rc_item: RECT,
    item_data: usize,
}

use crate::api_ops::spawn_vscode;
use crate::builder::html_utils::create_new_html;
use crate::config::{strip_verbatim_prefix, ServerConfig};
use crate::media::keep2html::{run_keep2html, KeepOptions};
use crate::media::webp::{run_webp_batch, WebpOptions};
use crate::security::{run_selftest_with_logger, AppState};
use crate::services::log_bus::LogBus;
use crate::services::pack_apply::{
    self, format_bytes, ApplyEntryInfo, BackupInfo, BackupTreeItem, DownloadTreeItem, PackFileItem,
};
use crate::services::street_view::{self, UpdatePhotoReq, UploadPhotoReq};

pub const WM_APP_LOG: u32 = WM_APP + 1;
pub const WM_APP_VPN: u32 = WM_APP + 2;
const WM_APP_PACK_TREE: u32 = WM_APP + 3;
const WM_APP_APPLY_TREE: u32 = WM_APP + 4;
const WM_APP_BACKUPS: u32 = WM_APP + 5;
const WM_APP_SYN_DATA: u32 = WM_APP + 6;
const WM_APP_CLEAR_NEW_TITLE: u32 = WM_APP + 7;
const WM_APP_EXIT_AND_BUILD: u32 = WM_APP + 8;
const WM_APP_BACKUP_TREE: u32 = WM_APP + 9;
const WM_APP_DOWNLOADS_TREE: u32 = WM_APP + 10;
const WM_APP_DIFF_VIEWED: u32 = WM_APP + 11;
const WM_APP_CLEAR_COMMIT: u32 = WM_APP + 12;
const WM_APP_SV_STATUS: u32 = WM_APP + 13;
const WM_APP_SV_PHOTO_ID: u32 = WM_APP + 14;
const WM_APP_TRAY: u32 = WM_APP + 16;
const TIMER_SAFE_CLOSE: usize = 1001;
const TRAY_ICON_ID: u32 = 1;
const IDM_TRAY_EXIT: u16 = 9001;

const BM_GETCHECK: u32 = 0x00F0;
const BM_SETCHECK: u32 = 0x00F1;
const BST_CHECKED: usize = 1;
const BST_UNCHECKED: usize = 0;

const CB_ADDSTRING: u32 = 0x0143;
const CB_RESETCONTENT: u32 = 0x014B;
const CB_SETCURSEL: u32 = 0x014E;
const CB_GETCURSEL: u32 = 0x0147;

const EM_SETSEL: u32 = 0x00B1;
const EM_SCROLLCARET: u32 = 0x00B7;
const EM_REPLACESEL: u32 = 0x00C2;

// 控件 ID
const IDC_TAB: u16 = 100;
const IDC_LBL_LOG: u16 = 101;
const IDC_BTN_CLEAR_LOG: u16 = 102;
const IDC_EDIT_LOG: u16 = 103;

// Tab 0 控件 ID：常规
const IDC_GRP_OPS: u16 = 200;
const IDC_BTN_OPEN_SITE: u16 = 201;
const IDC_BTN_GEN: u16 = 202;
const IDC_BTN_GEN_PUSH: u16 = 203;
const IDC_BTN_PUSH: u16 = 204;
const IDC_BTN_SIM: u16 = 205;
const IDC_BTN_SELFCHECK: u16 = 206;
const IDC_BTN_ROOT: u16 = 207;
const IDC_LBL_COMMIT: u16 = 208;
const IDC_EDIT_COMMIT: u16 = 209;
const IDC_BTN_REAUTH: u16 = 210;
const IDC_LBL_PORT: u16 = 212;
const IDC_EDIT_PORT: u16 = 213;
const IDC_LBL_SIM_PORT: u16 = 214;
const IDC_EDIT_SIM_PORT: u16 = 215;
const IDC_BTN_SAVE_PORTS: u16 = 216;

const IDC_GRP_NEW: u16 = 220;
const IDC_LBL_NEW_TITLE: u16 = 221;
const IDC_EDIT_NEW_TITLE: u16 = 222;
const IDC_LBL_NEW_CAT: u16 = 223;
const IDC_EDIT_NEW_CAT: u16 = 224;
const IDC_CHK_NEW_OPEN: u16 = 225;
const IDC_BTN_NEW: u16 = 226;

const IDC_GRP_WEBP: u16 = 230;
const IDC_LBL_WEBP_W: u16 = 231;
const IDC_EDIT_WEBP_W: u16 = 232;
const IDC_LBL_WEBP_Q: u16 = 233;
const IDC_EDIT_WEBP_Q: u16 = 234;
const IDC_CHK_WEBP_ALT: u16 = 235;
const IDC_CHK_WEBP_MAP: u16 = 236;
const IDC_BTN_WEBP: u16 = 237;

const IDC_GRP_KEEP: u16 = 240;
const IDC_LBL_KEEP_MODE: u16 = 241;
const IDC_CMB_KEEP_MODE: u16 = 242;
const IDC_LBL_KEEP_TAG: u16 = 243;
const IDC_EDIT_KEEP_TAG: u16 = 244;
const IDC_LBL_KEEP_CAT: u16 = 245;
const IDC_EDIT_KEEP_CAT: u16 = 246;
const IDC_BTN_KEEP: u16 = 247;

// Tab 1 控件 ID：打包协作
const IDC_LBL_PACK_PRESET: u16 = 301;
const IDC_CMB_PACK_PRESET: u16 = 302;
const IDC_BTN_PRESET_ONLY: u16 = 303;
const IDC_BTN_PRESET_ADD: u16 = 304;
const IDC_BTN_GIT_MOD: u16 = 305;
const IDC_CHK_PACK_MORE: u16 = 306;
const IDC_LBL_PACK_FILTER: u16 = 307;
const IDC_EDIT_PACK_FILTER: u16 = 308;
const IDC_BTN_PACK_CLEAR: u16 = 309;
const IDC_BTN_PACK_REFRESH: u16 = 310;
const IDC_BTN_PACK_ZIP: u16 = 311;
const IDC_TV_PACK: u16 = 312;
const IDC_LBL_PACK_STATUS: u16 = 313;
const IDC_LBL_PRESET_NAME: u16 = 314;
const IDC_EDIT_PRESET_NAME: u16 = 315;
const IDC_BTN_PRESET_SAVE: u16 = 316;
const IDC_BTN_PRESET_DEL: u16 = 317;
const IDC_CMB_PACK_MODE: u16 = 318;
const IDC_LBL_PACK_MD_MAX: u16 = 319;
const IDC_EDIT_PACK_MD_MAX: u16 = 320;
const IDC_LBL_PACK_MD_UNIT: u16 = 321;
const IDC_LBL_PACK_MODE: u16 = 322;

// Tab 2 控件 ID：回填补丁
const IDC_BTN_APPLY_BROWSE: u16 = 401;
const IDC_CHK_APPLY_BAK: u16 = 402;
const IDC_CHK_APPLY_ENC: u16 = 403;
const IDC_BTN_APPLY_EXEC: u16 = 404;
const IDC_LBL_ROLLBACK: u16 = 405;
const IDC_CMB_ROLLBACK: u16 = 406;
const IDC_BTN_ROLLBACK: u16 = 407;
const IDC_BTN_BAK_REFRESH: u16 = 408;
const IDC_TV_APPLY: u16 = 409;
const IDC_LBL_APPLY_STATUS: u16 = 410;
const IDC_CHK_APPLY_BUILD: u16 = 411;
const IDC_LBL_APPLY_TREE: u16 = 412;
const IDC_LBL_BACKUP_TREE: u16 = 413;
const IDC_TV_BACKUP: u16 = 414;
const IDC_LBL_BACKUP_STATUS: u16 = 415;
const IDC_BTN_BACKUP_OPEN: u16 = 416;
const IDC_BTN_BACKUP_DEL: u16 = 417;
const IDC_LBL_DL_TREE: u16 = 418;
const IDC_TV_DOWNLOADS: u16 = 419;
const IDC_LBL_DL_STATUS: u16 = 420;
const IDC_BTN_DL_OPEN: u16 = 421;
const IDC_BTN_DL_DEL: u16 = 422;

// Tab 3 控件 ID：同义词
const IDC_BTN_SYN_SAVE: u16 = 501;
const IDC_BTN_SYN_REBUILD: u16 = 502;
const IDC_BTN_SYN_IMPORT: u16 = 503;
const IDC_BTN_OOV_REFRESH: u16 = 504;
const IDC_LBL_SYN_CUSTOM: u16 = 505;
const IDC_EDIT_SYN_CUSTOM: u16 = 506;
const IDC_LBL_OOV_REPORT: u16 = 507;
const IDC_EDIT_OOV_REPORT: u16 = 508;

// Tab 4 控件 ID：街景上传
const IDC_LBL_SV_AUTH: u16 = 601;
const IDC_BTN_SV_AUTH: u16 = 602;
const IDC_BTN_SV_CLEAR_TOK: u16 = 603;

const IDC_GRP_SV_UPLOAD: u16 = 610;
const IDC_LBL_SV_FILE: u16 = 611;
const IDC_EDIT_SV_FILE: u16 = 612;
const IDC_BTN_SV_BROWSE: u16 = 613;
const IDC_LBL_SV_LAT: u16 = 614;
const IDC_EDIT_SV_LAT: u16 = 615;
const IDC_LBL_SV_LNG: u16 = 616;
const IDC_EDIT_SV_LNG: u16 = 617;
const IDC_LBL_SV_HEADING: u16 = 618;
const IDC_EDIT_SV_HEADING: u16 = 619;
const IDC_LBL_SV_PLACE: u16 = 620;
const IDC_EDIT_SV_PLACE: u16 = 621;
const IDC_LBL_SV_TIME: u16 = 622;
const IDC_EDIT_SV_TIME: u16 = 623;
const IDC_LBL_SV_TZ: u16 = 624;
const IDC_CMB_SV_TZ: u16 = 625;
const IDC_BTN_SV_UPLOAD: u16 = 626;

const IDC_GRP_SV_UPDATE: u16 = 630;
const IDC_LBL_SV_PID: u16 = 631;
const IDC_EDIT_SV_PID: u16 = 632;
const IDC_BTN_SV_UPDATE: u16 = 633;
const IDC_LBL_SV_ULAT: u16 = 634;
const IDC_EDIT_SV_ULAT: u16 = 635;
const IDC_LBL_SV_ULNG: u16 = 636;
const IDC_EDIT_SV_ULNG: u16 = 637;
const IDC_LBL_SV_UHEADING: u16 = 638;
const IDC_EDIT_SV_UHEADING: u16 = 639;
const IDC_LBL_SV_UPLACE: u16 = 640;
const IDC_EDIT_SV_UPLACE: u16 = 641;
const IDC_LBL_SV_UTIME: u16 = 642;
const IDC_EDIT_SV_UTIME: u16 = 643;
const IDC_LBL_SV_UTZ: u16 = 644;
const IDC_CMB_SV_UTZ: u16 = 645;


#[derive(Clone, Copy, PartialEq, Eq)]
enum TreeKind {
    Pack,
    Apply,
    Backup,
    Downloads,
}

struct TreeNodeData {
    rel: String,
    is_file: bool,
    blocked: bool,
}

#[derive(Clone, Copy)]
enum BusySlot {
    Push,
    Webp,
    Keep,
    StreetView,
    ApplyRollback,
    DownloadsCleanup,
}

struct SingleFlightGuard {
    mailbox: Arc<GuiMailbox>,
    slot: BusySlot,
}

impl Drop for SingleFlightGuard {
    fn drop(&mut self) {
        self.mailbox.slot_flag(self.slot).store(false, Ordering::SeqCst);
    }
}

/// 跨线程安全邮箱：后台线程仅持有 Arc<GuiMailbox> 并经 PostMessageW 投递结果，不直接访问 GuiData 裸指针（GuiData 仅在主线程 WndProc 生命周期内解引用）；同时托管 sim 子进程与各长任务单飞锁
struct GuiMailbox {
    hwnd: AtomicIsize,
    pack_result: Mutex<Option<(Vec<PackFileItem>, Value)>>,
    apply_result: Mutex<Option<(String, Vec<u8>, Vec<ApplyEntryInfo>)>>,
    backups: Mutex<Option<Vec<BackupInfo>>>,
    backup_tree: Mutex<Option<Vec<BackupTreeItem>>>,
    downloads_tree: Mutex<Option<(Option<PathBuf>, Vec<DownloadTreeItem>)>>,
    syn_data: Mutex<Option<(Option<String>, String)>>,
    sim_child: Mutex<Option<Child>>,
    pending_build_handoff: Mutex<Option<(PathBuf, PathBuf)>>,
    diff_viewed_rels: Mutex<Vec<String>>,
    sv_photo_id: Mutex<Option<String>>,
    push_busy: AtomicBool,
    webp_busy: AtomicBool,
    keep_busy: AtomicBool,
    sv_busy: AtomicBool,
    apply_rollback_busy: AtomicBool,
    downloads_cleanup_busy: AtomicBool,
}

impl GuiMailbox {
    fn new() -> Self {
        Self {
            hwnd: AtomicIsize::new(0),
            pack_result: Mutex::new(None),
            apply_result: Mutex::new(None),
            backups: Mutex::new(None),
            backup_tree: Mutex::new(None),
            downloads_tree: Mutex::new(None),
            syn_data: Mutex::new(None),
            sim_child: Mutex::new(None),
            pending_build_handoff: Mutex::new(None),
            diff_viewed_rels: Mutex::new(Vec::new()),
            sv_photo_id: Mutex::new(None),
            push_busy: AtomicBool::new(false),
            webp_busy: AtomicBool::new(false),
            keep_busy: AtomicBool::new(false),
            sv_busy: AtomicBool::new(false),
            apply_rollback_busy: AtomicBool::new(false),
            downloads_cleanup_busy: AtomicBool::new(false),
        }
    }

    fn slot_flag(&self, slot: BusySlot) -> &AtomicBool {
        match slot {
            BusySlot::Push => &self.push_busy,
            BusySlot::Webp => &self.webp_busy,
            BusySlot::Keep => &self.keep_busy,
            BusySlot::StreetView => &self.sv_busy,
            BusySlot::ApplyRollback => &self.apply_rollback_busy,
            BusySlot::DownloadsCleanup => &self.downloads_cleanup_busy,
        }
    }

    fn try_acquire_flag(self: &Arc<Self>, slot: BusySlot) -> Option<SingleFlightGuard> {
        let flag = self.slot_flag(slot);
        if flag
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            Some(SingleFlightGuard {
                mailbox: Arc::clone(self),
                slot,
            })
        } else {
            None
        }
    }

    fn set_hwnd(&self, hwnd: HWND) {
        self.hwnd.store(hwnd as isize, Ordering::SeqCst);
    }

    fn clear_hwnd(&self) {
        self.hwnd.store(0, Ordering::SeqCst);
    }

    fn post(&self, msg: u32, wparam: WPARAM, lparam: LPARAM) {
        let h = self.hwnd.load(Ordering::SeqCst);
        if h != 0 {
            unsafe {
                PostMessageW(h as HWND, msg, wparam, lparam);
            }
        }
    }

    fn kill_sim_child(&self) {
        if let Ok(mut slot) = self.sim_child.lock() {
            if let Some(mut child) = slot.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

pub enum WindowExitAction {
    Close,
    RunBuildBat {
        crate_dir: PathBuf,
        build_bat: PathBuf,
    },
    RestartSelf,
}

struct GuiData {
    state: Arc<AppState>,
    shutdown_notify: Arc<Notify>,
    dpi: u32,
    font_ui: HFONT,
    font_mono: HFONT,
    edit_ro_brush: HBRUSH,
    btn_red_brush: HBRUSH,
    btn_red_pressed_brush: HBRUSH,
    btn_red_border_brush: HBRUSH,
    icon_green_big: HICON,
    icon_green_small: HICON,
    icon_red_big: HICON,
    icon_red_small: HICON,
    himl_pack: HIMAGELIST,
    himl_apply: HIMAGELIST,
    himl_backup: HIMAGELIST,
    himl_downloads: HIMAGELIST,

    hwnd_main: HWND,
    hwnd_tab: HWND,
    hwnd_lbl_log: HWND,
    hwnd_btn_clear_log: HWND,
    hwnd_edit_log: HWND,

    tab0_ctrls: Vec<HWND>,
    hwnd_grp_ops: HWND,
    hwnd_btn_open_site: HWND,
    hwnd_btn_gen: HWND,
    hwnd_btn_gen_push: HWND,
    hwnd_btn_push: HWND,
    hwnd_btn_sim: HWND,
    hwnd_btn_selfcheck: HWND,
    hwnd_btn_root: HWND,
    hwnd_lbl_commit: HWND,
    hwnd_edit_commit: HWND,
    hwnd_btn_reauth: HWND,
    hwnd_lbl_port: HWND,
    hwnd_edit_port: HWND,
    hwnd_lbl_sim_port: HWND,
    hwnd_edit_sim_port: HWND,
    hwnd_btn_save_ports: HWND,

    hwnd_grp_new: HWND,
    hwnd_lbl_new_title: HWND,
    hwnd_edit_new_title: HWND,
    hwnd_lbl_new_cat_h: HWND,
    hwnd_edit_new_cat: HWND,
    hwnd_chk_new_open: HWND,
    hwnd_btn_new: HWND,

    hwnd_grp_webp: HWND,
    hwnd_lbl_webp_w: HWND,
    hwnd_edit_webp_w: HWND,
    hwnd_lbl_webp_q: HWND,
    hwnd_edit_webp_q: HWND,
    hwnd_chk_webp_alt: HWND,
    hwnd_chk_webp_map: HWND,
    hwnd_btn_webp: HWND,

    hwnd_grp_keep: HWND,
    hwnd_lbl_keep_mode: HWND,
    hwnd_cmb_keep_mode: HWND,
    hwnd_lbl_keep_tag: HWND,
    hwnd_edit_keep_tag: HWND,
    hwnd_lbl_keep_cat: HWND,
    hwnd_edit_keep_cat: HWND,
    hwnd_btn_keep: HWND,

    tab1_ctrls: Vec<HWND>,
    hwnd_lbl_pack_preset: HWND,
    hwnd_cmb_pack_preset: HWND,
    hwnd_btn_preset_only: HWND,
    hwnd_btn_preset_add: HWND,
    hwnd_btn_git_mod: HWND,
    hwnd_chk_pack_more: HWND,
    hwnd_lbl_pack_filter: HWND,
    hwnd_edit_pack_filter: HWND,
    hwnd_btn_pack_clear: HWND,
    hwnd_btn_pack_refresh: HWND,
    hwnd_btn_pack_zip: HWND,
    hwnd_lbl_preset_name: HWND,
    hwnd_edit_preset_name: HWND,
    hwnd_btn_preset_save: HWND,
    hwnd_btn_preset_del: HWND,
    hwnd_lbl_pack_mode: HWND,
    hwnd_cmb_pack_mode: HWND,
    hwnd_lbl_pack_md_max: HWND,
    hwnd_edit_pack_md_max: HWND,
    hwnd_lbl_pack_md_unit: HWND,
    hwnd_tv_pack: HWND,
    hwnd_lbl_pack_status: HWND,

    tab2_ctrls: Vec<HWND>,
    hwnd_btn_apply_browse: HWND,
    hwnd_chk_apply_bak: HWND,
    hwnd_chk_apply_enc: HWND,
    hwnd_chk_apply_build: HWND,
    hwnd_btn_apply_exec: HWND,
    hwnd_lbl_rollback: HWND,
    hwnd_cmb_rollback: HWND,
    hwnd_btn_rollback: HWND,
    hwnd_btn_bak_refresh: HWND,
    hwnd_btn_dl_open: HWND,
    hwnd_btn_dl_del: HWND,
    hwnd_btn_backup_open: HWND,
    hwnd_btn_backup_del: HWND,
    hwnd_lbl_dl_tree: HWND,
    hwnd_lbl_apply_tree: HWND,
    hwnd_lbl_backup_tree: HWND,
    hwnd_tv_downloads: HWND,
    hwnd_tv_apply: HWND,
    hwnd_tv_backup: HWND,
    hwnd_lbl_dl_status: HWND,
    hwnd_lbl_apply_status: HWND,
    hwnd_lbl_backup_status: HWND,

    tab3_ctrls: Vec<HWND>,
    hwnd_btn_syn_save: HWND,
    hwnd_btn_syn_rebuild: HWND,
    hwnd_btn_syn_import: HWND,
    hwnd_btn_oov_refresh: HWND,
    hwnd_lbl_syn_custom: HWND,
    hwnd_edit_syn_custom: HWND,
    hwnd_lbl_oov_report: HWND,
    hwnd_edit_oov_report: HWND,

    tab4_ctrls: Vec<HWND>,
    hwnd_lbl_sv_auth: HWND,
    hwnd_btn_sv_auth: HWND,
    hwnd_btn_sv_clear_tok: HWND,
    hwnd_grp_sv_upload: HWND,
    hwnd_lbl_sv_file: HWND,
    hwnd_edit_sv_file: HWND,
    hwnd_btn_sv_browse: HWND,
    hwnd_lbl_sv_lat: HWND,
    hwnd_edit_sv_lat: HWND,
    hwnd_lbl_sv_lng: HWND,
    hwnd_edit_sv_lng: HWND,
    hwnd_lbl_sv_heading: HWND,
    hwnd_edit_sv_heading: HWND,
    hwnd_lbl_sv_place: HWND,
    hwnd_edit_sv_place: HWND,
    hwnd_lbl_sv_time: HWND,
    hwnd_edit_sv_time: HWND,
    hwnd_lbl_sv_tz: HWND,
    hwnd_cmb_sv_tz: HWND,
    hwnd_btn_sv_upload: HWND,
    hwnd_grp_sv_update: HWND,
    hwnd_lbl_sv_pid: HWND,
    hwnd_edit_sv_pid: HWND,
    hwnd_btn_sv_update: HWND,
    hwnd_lbl_sv_ulat: HWND,
    hwnd_edit_sv_ulat: HWND,
    hwnd_lbl_sv_ulng: HWND,
    hwnd_edit_sv_ulng: HWND,
    hwnd_lbl_sv_uheading: HWND,
    hwnd_edit_sv_uheading: HWND,
    hwnd_lbl_sv_uplace: HWND,
    hwnd_edit_sv_uplace: HWND,
    hwnd_lbl_sv_utime: HWND,
    hwnd_edit_sv_utime: HWND,
    hwnd_lbl_sv_utz: HWND,
    hwnd_cmb_sv_utz: HWND,

    last_log_id: u64,
    log_size_kb: Option<u64>,
    log_btn_red: bool,
    last_vpn_online: Option<bool>,
    pack_all_files: Vec<PackFileItem>,
    pack_checked: HashSet<String>,
    pack_skip_regex: String,
    pack_presets: Vec<Value>,
    pack_nodes: HashMap<isize, TreeNodeData>,

    apply_zip_name: String,
    apply_zip_bytes: Vec<u8>,
    apply_entries: Vec<ApplyEntryInfo>,
    apply_checked: HashSet<String>,
    apply_diff_viewed: HashSet<String>,
    apply_nodes: HashMap<isize, TreeNodeData>,
    backups: Vec<BackupInfo>,
    backup_items: Vec<BackupTreeItem>,
    backup_checked: HashSet<String>,
    backup_nodes: HashMap<isize, TreeNodeData>,
    downloads_dir: Option<PathBuf>,
    downloads_items: Vec<DownloadTreeItem>,
    downloads_checked: HashSet<String>,
    downloads_nodes: HashMap<isize, TreeNodeData>,

    mailbox: Arc<GuiMailbox>,
    exit_action: WindowExitAction,
    closing: bool,
    close_started_at: Option<Instant>,
    close_pending_action: WindowExitAction,
    msg_taskbar_created: u32,
}

pub fn run_management_window(
    state: Arc<AppState>,
    shutdown_notify: Arc<Notify>,
) -> WindowExitAction {
    unsafe {
        win_helpers::enable_dpi_awareness();
        let dpi = win_helpers::query_dpi(std::ptr::null_mut());

        let icc = INITCOMMONCONTROLSEX {
            dwSize: std::mem::size_of::<INITCOMMONCONTROLSEX>() as u32,
            dwICC: ICC_TAB_CLASSES | ICC_TREEVIEW_CLASSES,
        };
        InitCommonControlsEx(&icc);

        let hinst = GetModuleHandleW(std::ptr::null());
        let class_name = win_helpers::to_wide("SwampClassicAdminWnd");

        let icon_green_big = win_helpers::build_orb_hicon(win_helpers::sc(32, dpi), true);
        let icon_green_small = win_helpers::build_orb_hicon(win_helpers::sc(16, dpi), true);
        let icon_red_big = win_helpers::build_orb_hicon(win_helpers::sc(32, dpi), false);
        let icon_red_small = win_helpers::build_orb_hicon(win_helpers::sc(16, dpi), false);
        let bg_brush = GetSysColorBrush(COLOR_3DFACE);
        let edit_ro_brush = CreateSolidBrush(RO_EDIT_BG_RGB);
        let btn_red_brush = CreateSolidBrush(BTN_RED_BG_RGB);
        let btn_red_pressed_brush = CreateSolidBrush(BTN_RED_PRESSED_RGB);
        let btn_red_border_brush = CreateSolidBrush(BTN_RED_BORDER_RGB);

        let wc = WNDCLASSW {
            style: 0,
            lpfnWndProc: Some(wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinst,
            hIcon: icon_red_big,
            hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
            hbrBackground: bg_brush,
            lpszMenuName: std::ptr::null(),
            lpszClassName: class_name.as_ptr(),
        };
        RegisterClassW(&wc);

        let (font_ui, font_mono) = win_helpers::create_scaled_fonts(dpi);

        let gui = Box::new(GuiData {
            state: state.clone(),
            shutdown_notify,
            dpi,
            font_ui,
            font_mono,
            edit_ro_brush,
            btn_red_brush,
            btn_red_pressed_brush,
            btn_red_border_brush,
            icon_green_big,
            icon_green_small,
            icon_red_big,
            icon_red_small,
            himl_pack: win_helpers::build_tristate_imagelist(dpi),
            himl_apply: win_helpers::build_tristate_imagelist(dpi),
            himl_backup: win_helpers::build_tristate_imagelist(dpi),
            himl_downloads: win_helpers::build_tristate_imagelist(dpi),
            hwnd_main: std::ptr::null_mut(),
            hwnd_tab: std::ptr::null_mut(),
            hwnd_lbl_log: std::ptr::null_mut(),
            hwnd_btn_clear_log: std::ptr::null_mut(),
            hwnd_edit_log: std::ptr::null_mut(),
            tab0_ctrls: Vec::new(),
            hwnd_grp_ops: std::ptr::null_mut(),
            hwnd_btn_open_site: std::ptr::null_mut(),
            hwnd_btn_gen: std::ptr::null_mut(),
            hwnd_btn_gen_push: std::ptr::null_mut(),
            hwnd_btn_push: std::ptr::null_mut(),
            hwnd_btn_sim: std::ptr::null_mut(),
            hwnd_btn_selfcheck: std::ptr::null_mut(),
            hwnd_btn_root: std::ptr::null_mut(),
            hwnd_lbl_commit: std::ptr::null_mut(),
            hwnd_edit_commit: std::ptr::null_mut(),
            hwnd_btn_reauth: std::ptr::null_mut(),
            hwnd_lbl_port: std::ptr::null_mut(),
            hwnd_edit_port: std::ptr::null_mut(),
            hwnd_lbl_sim_port: std::ptr::null_mut(),
            hwnd_edit_sim_port: std::ptr::null_mut(),
            hwnd_btn_save_ports: std::ptr::null_mut(),
            hwnd_grp_new: std::ptr::null_mut(),
            hwnd_lbl_new_title: std::ptr::null_mut(),
            hwnd_edit_new_title: std::ptr::null_mut(),
            hwnd_lbl_new_cat_h: std::ptr::null_mut(),
            hwnd_edit_new_cat: std::ptr::null_mut(),
            hwnd_chk_new_open: std::ptr::null_mut(),
            hwnd_btn_new: std::ptr::null_mut(),
            hwnd_grp_webp: std::ptr::null_mut(),
            hwnd_lbl_webp_w: std::ptr::null_mut(),
            hwnd_edit_webp_w: std::ptr::null_mut(),
            hwnd_lbl_webp_q: std::ptr::null_mut(),
            hwnd_edit_webp_q: std::ptr::null_mut(),
            hwnd_chk_webp_alt: std::ptr::null_mut(),
            hwnd_chk_webp_map: std::ptr::null_mut(),
            hwnd_btn_webp: std::ptr::null_mut(),
            hwnd_grp_keep: std::ptr::null_mut(),
            hwnd_lbl_keep_mode: std::ptr::null_mut(),
            hwnd_cmb_keep_mode: std::ptr::null_mut(),
            hwnd_lbl_keep_tag: std::ptr::null_mut(),
            hwnd_edit_keep_tag: std::ptr::null_mut(),
            hwnd_lbl_keep_cat: std::ptr::null_mut(),
            hwnd_edit_keep_cat: std::ptr::null_mut(),
            hwnd_btn_keep: std::ptr::null_mut(),
            tab1_ctrls: Vec::new(),
            hwnd_lbl_pack_preset: std::ptr::null_mut(),
            hwnd_cmb_pack_preset: std::ptr::null_mut(),
            hwnd_btn_preset_only: std::ptr::null_mut(),
            hwnd_btn_preset_add: std::ptr::null_mut(),
            hwnd_btn_git_mod: std::ptr::null_mut(),
            hwnd_chk_pack_more: std::ptr::null_mut(),
            hwnd_lbl_pack_filter: std::ptr::null_mut(),
            hwnd_edit_pack_filter: std::ptr::null_mut(),
            hwnd_btn_pack_clear: std::ptr::null_mut(),
            hwnd_btn_pack_refresh: std::ptr::null_mut(),
            hwnd_btn_pack_zip: std::ptr::null_mut(),
            hwnd_lbl_preset_name: std::ptr::null_mut(),
            hwnd_edit_preset_name: std::ptr::null_mut(),
            hwnd_btn_preset_save: std::ptr::null_mut(),
            hwnd_btn_preset_del: std::ptr::null_mut(),
            hwnd_lbl_pack_mode: std::ptr::null_mut(),
            hwnd_cmb_pack_mode: std::ptr::null_mut(),
            hwnd_lbl_pack_md_max: std::ptr::null_mut(),
            hwnd_edit_pack_md_max: std::ptr::null_mut(),
            hwnd_lbl_pack_md_unit: std::ptr::null_mut(),
            hwnd_tv_pack: std::ptr::null_mut(),
            hwnd_lbl_pack_status: std::ptr::null_mut(),
            tab2_ctrls: Vec::new(),
            hwnd_btn_apply_browse: std::ptr::null_mut(),
            hwnd_chk_apply_bak: std::ptr::null_mut(),
            hwnd_chk_apply_enc: std::ptr::null_mut(),
            hwnd_chk_apply_build: std::ptr::null_mut(),
            hwnd_btn_apply_exec: std::ptr::null_mut(),
            hwnd_lbl_rollback: std::ptr::null_mut(),
            hwnd_cmb_rollback: std::ptr::null_mut(),
            hwnd_btn_rollback: std::ptr::null_mut(),
            hwnd_btn_bak_refresh: std::ptr::null_mut(),
            hwnd_btn_dl_open: std::ptr::null_mut(),
            hwnd_btn_dl_del: std::ptr::null_mut(),
            hwnd_btn_backup_open: std::ptr::null_mut(),
            hwnd_btn_backup_del: std::ptr::null_mut(),
            hwnd_lbl_dl_tree: std::ptr::null_mut(),
            hwnd_lbl_apply_tree: std::ptr::null_mut(),
            hwnd_lbl_backup_tree: std::ptr::null_mut(),
            hwnd_tv_downloads: std::ptr::null_mut(),
            hwnd_tv_apply: std::ptr::null_mut(),
            hwnd_tv_backup: std::ptr::null_mut(),
            hwnd_lbl_dl_status: std::ptr::null_mut(),
            hwnd_lbl_apply_status: std::ptr::null_mut(),
            hwnd_lbl_backup_status: std::ptr::null_mut(),
            tab3_ctrls: Vec::new(),
            hwnd_btn_syn_save: std::ptr::null_mut(),
            hwnd_btn_syn_rebuild: std::ptr::null_mut(),
            hwnd_btn_syn_import: std::ptr::null_mut(),
            hwnd_btn_oov_refresh: std::ptr::null_mut(),
            hwnd_lbl_syn_custom: std::ptr::null_mut(),
            hwnd_edit_syn_custom: std::ptr::null_mut(),
            hwnd_lbl_oov_report: std::ptr::null_mut(),
            hwnd_edit_oov_report: std::ptr::null_mut(),
            tab4_ctrls: Vec::new(),
            hwnd_lbl_sv_auth: std::ptr::null_mut(),
            hwnd_btn_sv_auth: std::ptr::null_mut(),
            hwnd_btn_sv_clear_tok: std::ptr::null_mut(),
            hwnd_grp_sv_upload: std::ptr::null_mut(),
            hwnd_lbl_sv_file: std::ptr::null_mut(),
            hwnd_edit_sv_file: std::ptr::null_mut(),
            hwnd_btn_sv_browse: std::ptr::null_mut(),
            hwnd_lbl_sv_lat: std::ptr::null_mut(),
            hwnd_edit_sv_lat: std::ptr::null_mut(),
            hwnd_lbl_sv_lng: std::ptr::null_mut(),
            hwnd_edit_sv_lng: std::ptr::null_mut(),
            hwnd_lbl_sv_heading: std::ptr::null_mut(),
            hwnd_edit_sv_heading: std::ptr::null_mut(),
            hwnd_lbl_sv_place: std::ptr::null_mut(),
            hwnd_edit_sv_place: std::ptr::null_mut(),
            hwnd_lbl_sv_time: std::ptr::null_mut(),
            hwnd_edit_sv_time: std::ptr::null_mut(),
            hwnd_lbl_sv_tz: std::ptr::null_mut(),
            hwnd_cmb_sv_tz: std::ptr::null_mut(),
            hwnd_btn_sv_upload: std::ptr::null_mut(),
            hwnd_grp_sv_update: std::ptr::null_mut(),
            hwnd_lbl_sv_pid: std::ptr::null_mut(),
            hwnd_edit_sv_pid: std::ptr::null_mut(),
            hwnd_btn_sv_update: std::ptr::null_mut(),
            hwnd_lbl_sv_ulat: std::ptr::null_mut(),
            hwnd_edit_sv_ulat: std::ptr::null_mut(),
            hwnd_lbl_sv_ulng: std::ptr::null_mut(),
            hwnd_edit_sv_ulng: std::ptr::null_mut(),
            hwnd_lbl_sv_uheading: std::ptr::null_mut(),
            hwnd_edit_sv_uheading: std::ptr::null_mut(),
            hwnd_lbl_sv_uplace: std::ptr::null_mut(),
            hwnd_edit_sv_uplace: std::ptr::null_mut(),
            hwnd_lbl_sv_utime: std::ptr::null_mut(),
            hwnd_edit_sv_utime: std::ptr::null_mut(),
            hwnd_lbl_sv_utz: std::ptr::null_mut(),
            hwnd_cmb_sv_utz: std::ptr::null_mut(),
            last_log_id: 0,
            log_size_kb: None,
            log_btn_red: false,
            last_vpn_online: None,
            pack_all_files: Vec::new(),
            pack_checked: HashSet::new(),
            pack_skip_regex: crate::config::DEFAULT_SKIP_APPLY_REGEX.to_string(),
            pack_presets: Vec::new(),
            pack_nodes: HashMap::new(),
            apply_zip_name: String::new(),
            apply_zip_bytes: Vec::new(),
            apply_entries: Vec::new(),
            apply_checked: HashSet::new(),
            apply_diff_viewed: HashSet::new(),
            apply_nodes: HashMap::new(),
            backups: Vec::new(),
            backup_items: Vec::new(),
            backup_checked: HashSet::new(),
            backup_nodes: HashMap::new(),
            downloads_dir: None,
            downloads_items: Vec::new(),
            downloads_checked: HashSet::new(),
            downloads_nodes: HashMap::new(),
            mailbox: Arc::new(GuiMailbox::new()),
            exit_action: WindowExitAction::Close,
            closing: false,
            close_started_at: None,
            close_pending_action: WindowExitAction::Close,
            msg_taskbar_created: 0,
        });

        let title_w = win_helpers::to_wide(&format!(
            "Swamp v{} | 网络: 检测中",
            env!("CARGO_PKG_VERSION")
        ));

        let gui_ptr = Box::into_raw(gui);
        let hwnd = CreateWindowExW(
            0,
            class_name.as_ptr(),
            title_w.as_ptr(),
            WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
            win_helpers::sc(120, dpi),
            win_helpers::sc(80, dpi),
            win_helpers::sc(960, dpi),
            win_helpers::sc(730, dpi),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            hinst,
            gui_ptr as *const _,
        );

        if hwnd.is_null() {
            drop(Box::from_raw(gui_ptr));
            return WindowExitAction::Close;
        }

        state.logs.set_notify_hwnd(hwnd as isize);
        state.runtime.set_ui_hwnd(hwnd as isize);

        ShowWindow(hwnd, SW_SHOW);
        PostMessageW(hwnd, WM_APP_LOG, 0, 0);
        if state.runtime.vpn_has_result.load(Ordering::Relaxed) {
            let online = state.runtime.vpn_online.load(Ordering::Relaxed);
            PostMessageW(hwnd, WM_APP_VPN, if online { 1 } else { 0 }, 0);
        }

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        state.logs.set_notify_hwnd(0);
        state.runtime.set_ui_hwnd(0);

        let mut box_gui = Box::from_raw(gui_ptr);
        let exit_action = std::mem::replace(&mut box_gui.exit_action, WindowExitAction::Close);
        if !box_gui.font_ui.is_null() {
            windows_sys::Win32::Graphics::Gdi::DeleteObject(box_gui.font_ui);
        }
        if !box_gui.font_mono.is_null() {
            windows_sys::Win32::Graphics::Gdi::DeleteObject(box_gui.font_mono);
        }
        if !box_gui.edit_ro_brush.is_null() {
            windows_sys::Win32::Graphics::Gdi::DeleteObject(box_gui.edit_ro_brush);
        }
        if !box_gui.btn_red_brush.is_null() {
            windows_sys::Win32::Graphics::Gdi::DeleteObject(box_gui.btn_red_brush);
        }
        if !box_gui.btn_red_pressed_brush.is_null() {
            windows_sys::Win32::Graphics::Gdi::DeleteObject(box_gui.btn_red_pressed_brush);
        }
        if !box_gui.btn_red_border_brush.is_null() {
            windows_sys::Win32::Graphics::Gdi::DeleteObject(box_gui.btn_red_border_brush);
        }
        if !box_gui.icon_green_big.is_null() {
            DestroyIcon(box_gui.icon_green_big);
        }
        if !box_gui.icon_green_small.is_null() {
            DestroyIcon(box_gui.icon_green_small);
        }
        if !box_gui.icon_red_big.is_null() {
            DestroyIcon(box_gui.icon_red_big);
        }
        if !box_gui.icon_red_small.is_null() {
            DestroyIcon(box_gui.icon_red_small);
        }
        if box_gui.himl_pack != 0 {
            ImageList_Destroy(box_gui.himl_pack);
        }
        if box_gui.himl_apply != 0 {
            ImageList_Destroy(box_gui.himl_apply);
        }
        if box_gui.himl_backup != 0 {
            ImageList_Destroy(box_gui.himl_backup);
        }
        if box_gui.himl_downloads != 0 {
            ImageList_Destroy(box_gui.himl_downloads);
        }
        exit_action
    }
}

unsafe fn build_tray_nid(g: &GuiData, hwnd: HWND) -> NOTIFYICONDATAW {
    let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
    nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    nid.hWnd = hwnd;
    nid.uID = TRAY_ICON_ID;
    nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP;
    nid.uCallbackMessage = WM_APP_TRAY;
    let (icon, label) = match g.last_vpn_online {
        Some(true) => (g.icon_green_small, "正常"),
        Some(false) => (g.icon_red_small, "离线"),
        None => (g.icon_red_small, "检测中"),
    };
    nid.hIcon = icon;
    let tip = format!(
        "Swamp v{} | 网络: {}",
        env!("CARGO_PKG_VERSION"),
        label
    );
    win_helpers::fill_utf16_buf(&mut nid.szTip, &tip);
    nid
}

unsafe fn add_tray_icon(g: &GuiData, hwnd: HWND) {
    let nid = build_tray_nid(g, hwnd);
    Shell_NotifyIconW(NIM_ADD, &nid);
}

unsafe fn modify_tray_icon(g: &GuiData, hwnd: HWND) {
    let nid = build_tray_nid(g, hwnd);
    Shell_NotifyIconW(NIM_MODIFY, &nid);
}

unsafe fn remove_tray_icon(hwnd: HWND) {
    let mut nid: NOTIFYICONDATAW = std::mem::zeroed();
    nid.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
    nid.hWnd = hwnd;
    nid.uID = TRAY_ICON_ID;
    Shell_NotifyIconW(NIM_DELETE, &nid);
}

unsafe fn restore_from_tray(hwnd: HWND) {
    ShowWindow(hwnd, SW_SHOW);
    if IsIconic(hwnd) != 0 {
        ShowWindow(hwnd, SW_RESTORE);
    }
    SetForegroundWindow(hwnd);
}

unsafe fn show_tray_menu(g: &mut GuiData, hwnd: HWND) {
    let hmenu = CreatePopupMenu();
    if hmenu.is_null() {
        return;
    }
    let exit_w = win_helpers::to_wide("Exit");
    AppendMenuW(hmenu, MF_STRING, IDM_TRAY_EXIT as usize, exit_w.as_ptr());

    let mut pt: POINT = std::mem::zeroed();
    GetCursorPos(&mut pt);
    SetForegroundWindow(hwnd);
    let cmd = TrackPopupMenu(
        hmenu,
        TPM_RETURNCMD | TPM_RIGHTBUTTON,
        pt.x,
        pt.y,
        0,
        hwnd,
        std::ptr::null(),
    );
    DestroyMenu(hmenu);
    PostMessageW(hwnd, WM_NULL, 0, 0);

    if cmd as u32 == IDM_TRAY_EXIT as u32 {
        if g.state.runtime.active_ops() > 0 {
            restore_from_tray(hwnd);
        }
        begin_safe_close(g, hwnd, WindowExitAction::Close);
    }
}

unsafe fn update_vpn_indicator(g: &mut GuiData, hwnd: HWND, online: bool) {
    if g.last_vpn_online == Some(online) {
        return;
    }
    g.last_vpn_online = Some(online);
    let (big, small, label) = if online {
        (g.icon_green_big, g.icon_green_small, "正常")
    } else {
        (g.icon_red_big, g.icon_red_small, "离线")
    };
    SendMessageW(hwnd, WM_SETICON, ICON_BIG as WPARAM, big as LPARAM);
    SendMessageW(hwnd, WM_SETICON, ICON_SMALL as WPARAM, small as LPARAM);
    let title = format!(
        "Swamp v{} | 网络: {}",
        env!("CARGO_PKG_VERSION"),
        label
    );
    win_helpers::set_window_text(hwnd, &title);
    modify_tray_icon(g, hwnd);
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_CREATE {
        let cs = &*(lparam as *const CREATESTRUCTW);
        let g = &mut *(cs.lpCreateParams as *mut GuiData);
        g.hwnd_main = hwnd;
        g.mailbox.set_hwnd(hwnd);
        let real_dpi = win_helpers::query_dpi(hwnd);
        if real_dpi != g.dpi {
            g.dpi = real_dpi;
            let (new_ui, new_mono) = win_helpers::create_scaled_fonts(real_dpi);
            if !g.font_ui.is_null() {
                windows_sys::Win32::Graphics::Gdi::DeleteObject(g.font_ui);
            }
            if !g.font_mono.is_null() {
                windows_sys::Win32::Graphics::Gdi::DeleteObject(g.font_mono);
            }
            g.font_ui = new_ui;
            g.font_mono = new_mono;
        }
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, cs.lpCreateParams as isize);
        let tb_msg_w = win_helpers::to_wide("TaskbarCreated");
        g.msg_taskbar_created = RegisterWindowMessageW(tb_msg_w.as_ptr());
        DragAcceptFiles(hwnd, 1);
        layout::build_all_controls(g, hwnd);
        layout::layout_controls(g, hwnd);
        layout::update_log_header_and_button(g);
        add_tray_icon(g, hwnd);
        treeview::spawn_load_pack_tree(
            g.state.config.clone(),
            g.state.logs.clone(),
            g.mailbox.clone(),
            false,
        );
        treeview::spawn_load_backups(g.state.config.clone(), g.mailbox.clone());
        treeview::spawn_load_backup_tree(g.state.config.clone(), g.mailbox.clone());
        treeview::spawn_load_downloads_tree(g.mailbox.clone());
        treeview::spawn_load_synonyms_data(g.state.config.clone(), g.mailbox.clone(), true);
        return 0;
    }

    let ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut GuiData;
    if ptr.is_null() {
        return DefWindowProcW(hwnd, msg, wparam, lparam);
    }
    let g = &mut *ptr;

    match msg {
        WM_GETMINMAXINFO => {
            let mmi = &mut *(lparam as *mut MINMAXINFO);
            mmi.ptMinTrackSize.x = win_helpers::sc(860, g.dpi);
            mmi.ptMinTrackSize.y = win_helpers::sc(610, g.dpi);
            0
        }
        WM_DPICHANGED => {
            let new_dpi = (wparam & 0xFFFF) as u32;
            if new_dpi >= 72 && new_dpi != g.dpi {
                g.dpi = new_dpi;
                let (new_ui, new_mono) = win_helpers::create_scaled_fonts(new_dpi);
                let old_ui = g.font_ui;
                let old_mono = g.font_mono;
                g.font_ui = new_ui;
                g.font_mono = new_mono;
                layout::apply_fonts_to_all_controls(g);
                if !old_ui.is_null() {
                    windows_sys::Win32::Graphics::Gdi::DeleteObject(old_ui);
                }
                if !old_mono.is_null() {
                    windows_sys::Win32::Graphics::Gdi::DeleteObject(old_mono);
                }

                let new_gb = win_helpers::build_orb_hicon(win_helpers::sc(32, new_dpi), true);
                let new_gs = win_helpers::build_orb_hicon(win_helpers::sc(16, new_dpi), true);
                let new_rb = win_helpers::build_orb_hicon(win_helpers::sc(32, new_dpi), false);
                let new_rs = win_helpers::build_orb_hicon(win_helpers::sc(16, new_dpi), false);
                let old_gb = std::mem::replace(&mut g.icon_green_big, new_gb);
                let old_gs = std::mem::replace(&mut g.icon_green_small, new_gs);
                let old_rb = std::mem::replace(&mut g.icon_red_big, new_rb);
                let old_rs = std::mem::replace(&mut g.icon_red_small, new_rs);
                let (cur_big, cur_small) = if g.last_vpn_online == Some(true) {
                    (g.icon_green_big, g.icon_green_small)
                } else {
                    (g.icon_red_big, g.icon_red_small)
                };
                SendMessageW(hwnd, WM_SETICON, ICON_BIG as WPARAM, cur_big as LPARAM);
                SendMessageW(hwnd, WM_SETICON, ICON_SMALL as WPARAM, cur_small as LPARAM);
                modify_tray_icon(g, hwnd);
                for old_ic in [old_gb, old_gs, old_rb, old_rs] {
                    if !old_ic.is_null() {
                        DestroyIcon(old_ic);
                    }
                }

                for (tv, slot) in [
                    (g.hwnd_tv_pack, &mut g.himl_pack),
                    (g.hwnd_tv_apply, &mut g.himl_apply),
                    (g.hwnd_tv_backup, &mut g.himl_backup),
                    (g.hwnd_tv_downloads, &mut g.himl_downloads),
                ] {
                    let new_himl = win_helpers::build_tristate_imagelist(new_dpi);
                    if !tv.is_null() {
                        SendMessageW(
                            tv,
                            TVM_SETIMAGELIST,
                            TVSIL_STATE as WPARAM,
                            new_himl as LPARAM,
                        );
                    }
                    let old_himl = std::mem::replace(slot, new_himl);
                    if old_himl != 0 {
                        ImageList_Destroy(old_himl);
                    }
                }
            }
            if lparam != 0 {
                let suggested = &*(lparam as *const RECT);
                MoveWindow(
                    hwnd,
                    suggested.left,
                    suggested.top,
                    suggested.right - suggested.left,
                    suggested.bottom - suggested.top,
                    1,
                );
            }
            layout::layout_controls(g, hwnd);
            0
        }
        WM_SIZE => {
            // 忽略 SIZE_MINIMIZED (1)，避免最小化时按 0x0 客户区重排
            if wparam != 1 {
                layout::layout_controls(g, hwnd);
            }
            0
        }
        WM_DRAWITEM => {
            if lparam != 0 {
                let dis = &*(lparam as *const DrawItemStruct);
                if dis.ctl_id == IDC_BTN_CLEAR_LOG as u32 && g.log_btn_red {
                    layout::draw_red_clear_log_button(g, dis);
                    return 1;
                }
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_CTLCOLORSTATIC => {
            let ctrl = lparam as HWND;
            if ctrl == g.hwnd_edit_oov_report || ctrl == g.hwnd_edit_log {
                // 只读 EDIT 控件必须使用 OPAQUE 背景，否则滚动时旧文字不被擦除会导致文字重叠
                SetBkMode(wparam as _, GDI_OPAQUE);
                SetBkColor(wparam as _, RO_EDIT_BG_RGB);
                g.edit_ro_brush as LRESULT
            } else {
                // 普通静态标签交由系统默认 OPAQUE 灰色绘制，更新文本无残影
                DefWindowProcW(hwnd, msg, wparam, lparam)
            }
        }
        WM_APP_LOG => {
            layout::drain_logs_to_edit(g);
            0
        }
        WM_APP_VPN => {
            update_vpn_indicator(g, hwnd, wparam != 0);
            0
        }
        WM_APP_PACK_TREE => {
            let taken = g.mailbox.pack_result.lock().ok().and_then(|mut s| s.take());
            if let Some((files, presets_val)) = taken {
                g.pack_all_files = files;
                let valid_rels: HashSet<&str> =
                    g.pack_all_files.iter().map(|f| f.rel.as_str()).collect();
                g.pack_checked.retain(|r| valid_rels.contains(r.as_str()));
                if let Some(sr) = presets_val.get("skipApplyDocRegex").and_then(|v| v.as_str()) {
                    g.pack_skip_regex = sr.to_string();
                }
                g.pack_presets = presets_val
                    .get("presets")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let prev_sel = SendMessageW(g.hwnd_cmb_pack_preset, CB_GETCURSEL, 0, 0) as i32;
                SendMessageW(g.hwnd_cmb_pack_preset, CB_RESETCONTENT, 0, 0);
                for pr in &g.pack_presets {
                    let name = pr.get("name").and_then(|v| v.as_str()).unwrap_or("预设");
                    let w = win_helpers::to_wide(name);
                    SendMessageW(g.hwnd_cmb_pack_preset, CB_ADDSTRING, 0, w.as_ptr() as LPARAM);
                }
                if !g.pack_presets.is_empty() {
                    let idx = if prev_sel >= 0 && (prev_sel as usize) < g.pack_presets.len() {
                        prev_sel as usize
                    } else {
                        0
                    };
                    SendMessageW(g.hwnd_cmb_pack_preset, CB_SETCURSEL, idx, 0);
                    if let Some(nm) = g.pack_presets[idx].get("name").and_then(|v| v.as_str()) {
                        win_helpers::set_window_text(g.hwnd_edit_preset_name, nm);
                    }
                }
                treeview::rebuild_pack_tree(g);
            }
            0
        }
        WM_APP_SYN_DATA => {
            let taken = g.mailbox.syn_data.lock().ok().and_then(|mut s| s.take());
            if let Some((custom_opt, oov_text)) = taken {
                if let Some(c) = custom_opt {
                    let crlf = c.replace("\r\n", "\n").replace('\n', "\r\n");
                    win_helpers::set_window_text(g.hwnd_edit_syn_custom, &crlf);
                }
                let oov_crlf = oov_text.replace("\r\n", "\n").replace('\n', "\r\n");
                win_helpers::set_window_text(g.hwnd_edit_oov_report, &oov_crlf);
            }
            0
        }
        WM_APP_APPLY_TREE => {
            let taken = g.mailbox.apply_result.lock().ok().and_then(|mut s| s.take());
            if let Some((fname, bytes, entries)) = taken {
                g.apply_zip_name = fname;
                g.apply_zip_bytes = bytes;
                g.apply_entries = entries;
                g.apply_checked.clear();
                g.apply_diff_viewed.clear();
                for e in &g.apply_entries {
                    if e.default_checked && !e.blocked {
                        g.apply_checked.insert(e.rel.clone());
                    }
                }
                treeview::rebuild_apply_tree(g);
            }
            0
        }
        WM_APP_DIFF_VIEWED => {
            let viewed: Vec<String> = g
                .mailbox
                .diff_viewed_rels
                .lock()
                .map(|mut v| std::mem::take(&mut *v))
                .unwrap_or_default();
            if !viewed.is_empty() {
                for rel in viewed {
                    g.apply_diff_viewed.insert(rel.clone());
                    if let Some(entry) = g.apply_entries.iter().find(|e| e.rel == rel) {
                        let new_label = treeview::format_apply_entry_label(entry, true);
                        for (&hitem, nd) in &g.apply_nodes {
                            if nd.is_file && nd.rel == rel {
                                treeview::tv_set_item_text(g.hwnd_tv_apply, hitem, &new_label);
                                break;
                            }
                        }
                    }
                }
                treeview::update_apply_status_label(g);
            }
            0
        }
        WM_APP_BACKUPS => {
            let taken = g.mailbox.backups.lock().ok().and_then(|mut s| s.take());
            if let Some(list) = taken {
                g.backups = list;
                SendMessageW(g.hwnd_cmb_rollback, CB_RESETCONTENT, 0, 0);
                for b in &g.backups {
                    let lbl = format!(
                        "{}  (覆盖 {}, 新增 {})",
                        b.name, b.overwritten_count, b.created_count
                    );
                    let w = win_helpers::to_wide(&lbl);
                    SendMessageW(g.hwnd_cmb_rollback, CB_ADDSTRING, 0, w.as_ptr() as LPARAM);
                }
                if !g.backups.is_empty() {
                    SendMessageW(g.hwnd_cmb_rollback, CB_SETCURSEL, 0, 0);
                }
            }
            0
        }
        WM_APP_CLEAR_NEW_TITLE => {
            win_helpers::set_window_text(g.hwnd_edit_new_title, "");
            0
        }
        WM_APP_CLEAR_COMMIT => {
            win_helpers::set_window_text(g.hwnd_edit_commit, "");
            0
        }
        WM_APP_SV_STATUS => {
            layout::update_sv_auth_label(g);
            0
        }
        WM_APP_SV_PHOTO_ID => {
            let taken = g.mailbox.sv_photo_id.lock().ok().and_then(|mut s| s.take());
            if let Some(pid) = taken {
                win_helpers::set_window_text(g.hwnd_edit_sv_pid, &pid);
            }
            0
        }
        WM_APP_BACKUP_TREE => {
            let taken = g.mailbox.backup_tree.lock().ok().and_then(|mut s| s.take());
            if let Some(items) = taken {
                g.backup_items = items;
                treeview::rebuild_backup_tree(g);
            }
            0
        }
        WM_APP_DOWNLOADS_TREE => {
            let taken = g.mailbox.downloads_tree.lock().ok().and_then(|mut s| s.take());
            if let Some((dir_opt, items)) = taken {
                g.downloads_dir = dir_opt;
                g.downloads_items = items;
                treeview::rebuild_downloads_tree(g);
            }
            0
        }
        WM_APP_EXIT_AND_BUILD => {
            let handoff = g
                .mailbox
                .pending_build_handoff
                .lock()
                .ok()
                .and_then(|mut s| s.take());
            if let Some((crate_dir, build_bat)) = handoff {
                begin_safe_close(
                    g,
                    hwnd,
                    WindowExitAction::RunBuildBat {
                        crate_dir,
                        build_bat,
                    },
                );
            }
            0
        }
        WM_APP_TRAY => {
            let ev = (lparam & 0xFFFF) as u32;
            match ev {
                WM_LBUTTONUP | WM_LBUTTONDBLCLK => {
                    restore_from_tray(hwnd);
                }
                WM_RBUTTONUP => {
                    show_tray_menu(g, hwnd);
                }
                _ => {}
            }
            0
        }
        WM_DROPFILES => {
            let hdrop = wparam as HDROP;
            let count = DragQueryFileW(hdrop, 0xFFFF_FFFF, std::ptr::null_mut(), 0);
            if count > 0 {
                let len = DragQueryFileW(hdrop, 0, std::ptr::null_mut(), 0);
                let mut buf = vec![0u16; (len + 1) as usize];
                DragQueryFileW(hdrop, 0, buf.as_mut_ptr(), len + 1);
                let path_str = String::from_utf16_lossy(&buf[..len as usize]);
                let p = PathBuf::from(&path_str);
                let ext_lower = p
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if ext_lower == "zip" {
                    SendMessageW(g.hwnd_tab, TCM_SETCURSEL, 2, 0);
                    layout::switch_tab(g, 2);
                    treeview::spawn_load_zip_file(
                        g.state.config.clone(),
                        g.state.logs.clone(),
                        g.mailbox.clone(),
                        p,
                    );
                } else if ext_lower == "jpg" || ext_lower == "jpeg" {
                    SendMessageW(g.hwnd_tab, TCM_SETCURSEL, 4, 0);
                    layout::switch_tab(g, 4);
                    layout::update_sv_auth_label(g);
                    win_helpers::set_window_text(g.hwnd_edit_sv_file, &path_str);
                    g.state
                        .logs
                        .info(format!("[streetview] 已选择全景图: {}", path_str));
                } else {
                    g.state
                        .logs
                        .warn("[drop] 仅支持拖入 .zip 补丁包或 .jpg/.jpeg 全景图");
                }
            }
            DragFinish(hdrop);
            0
        }
        WM_NOTIFY => {
            let nmhdr = &*(lparam as *const NMHDR);
            let id = nmhdr.idFrom as u16;
            if id == IDC_TAB && nmhdr.code == TCN_SELCHANGE {
                let cur = SendMessageW(g.hwnd_tab, TCM_GETCURSEL, 0, 0) as i32;
                layout::switch_tab(g, cur);
                if cur == 2 {
                    treeview::spawn_load_downloads_tree(g.mailbox.clone());
                    treeview::spawn_load_backup_tree(g.state.config.clone(), g.mailbox.clone());
                    treeview::spawn_load_backups(g.state.config.clone(), g.mailbox.clone());
                } else if cur == 4 {
                    layout::update_sv_auth_label(g);
                }
                return 0;
            }
            let tree_kind = match id {
                IDC_TV_PACK => Some((TreeKind::Pack, g.hwnd_tv_pack)),
                IDC_TV_APPLY => Some((TreeKind::Apply, g.hwnd_tv_apply)),
                IDC_TV_BACKUP => Some((TreeKind::Backup, g.hwnd_tv_backup)),
                IDC_TV_DOWNLOADS => Some((TreeKind::Downloads, g.hwnd_tv_downloads)),
                _ => None,
            };
            if let Some((kind, tv)) = tree_kind {
                if nmhdr.code == NM_CLICK {
                    let mut pt: POINT = std::mem::zeroed();
                    GetCursorPos(&mut pt);
                    windows_sys::Win32::Graphics::Gdi::ScreenToClient(tv, &mut pt);
                    let mut hti: TVHITTESTINFO = std::mem::zeroed();
                    hti.pt = pt;
                    SendMessageW(tv, TVM_HITTEST, 0, &mut hti as *mut _ as LPARAM);
                    if hti.hItem != 0 && (hti.flags & TVHT_ONITEMSTATEICON) != 0 {
                        treeview::toggle_tree_item(g, kind, hti.hItem);
                    }
                    return 0;
                }
                if kind == TreeKind::Downloads && nmhdr.code == NM_DBLCLK {
                    let mut pt: POINT = std::mem::zeroed();
                    GetCursorPos(&mut pt);
                    windows_sys::Win32::Graphics::Gdi::ScreenToClient(tv, &mut pt);
                    let mut hti: TVHITTESTINFO = std::mem::zeroed();
                    hti.pt = pt;
                    SendMessageW(tv, TVM_HITTEST, 0, &mut hti as *mut _ as LPARAM);
                    if hti.hItem != 0 && (hti.flags & TVHT_ONITEMSTATEICON) == 0 {
                        if let Some(node) = g.downloads_nodes.get(&hti.hItem) {
                            if let Some(ref dl_dir) = g.downloads_dir {
                                let full = dl_dir.join(&node.rel);
                                let is_zip = full.is_file()
                                    && full
                                        .extension()
                                        .and_then(|s| s.to_str())
                                        .map(|s| s.eq_ignore_ascii_case("zip"))
                                        .unwrap_or(false);
                                if is_zip {
                                    treeview::spawn_load_zip_file(
                                        g.state.config.clone(),
                                        g.state.logs.clone(),
                                        g.mailbox.clone(),
                                        full,
                                    );
                                    return 1;
                                }
                            }
                        }
                    }
                    return 0;
                }
                if kind == TreeKind::Apply && nmhdr.code == NM_DBLCLK {
                    let mut pt: POINT = std::mem::zeroed();
                    GetCursorPos(&mut pt);
                    windows_sys::Win32::Graphics::Gdi::ScreenToClient(tv, &mut pt);
                    let mut hti: TVHITTESTINFO = std::mem::zeroed();
                    hti.pt = pt;
                    SendMessageW(tv, TVM_HITTEST, 0, &mut hti as *mut _ as LPARAM);
                    if hti.hItem != 0 && (hti.flags & TVHT_ONITEMSTATEICON) == 0 {
                        if let Some(node) = g.apply_nodes.get(&hti.hItem) {
                            if node.is_file && !node.blocked && !g.apply_zip_bytes.is_empty() {
                                treeview::spawn_diff_apply_entry(
                                    g.state.config.clone(),
                                    g.state.logs.clone(),
                                    g.mailbox.clone(),
                                    g.apply_zip_bytes.clone(),
                                    node.rel.clone(),
                                );
                                return 1;
                            }
                        }
                    }
                    return 0;
                }
                if nmhdr.code == TVN_KEYDOWN {
                    let tvkd = &*(lparam as *const NMTVKEYDOWN);
                    if tvkd.wVKey == 0x20 {
                        // TVGN_CARET = 9
                        let sel = SendMessageW(tv, TVM_GETNEXTITEM, 9, 0);
                        if sel != 0 {
                            treeview::toggle_tree_item(g, kind, sel);
                        }
                    } else if kind == TreeKind::Apply && tvkd.wVKey == 0x0D {
                        let sel = SendMessageW(tv, TVM_GETNEXTITEM, 9, 0);
                        if sel != 0 {
                            if let Some(node) = g.apply_nodes.get(&sel) {
                                if node.is_file && !node.blocked && !g.apply_zip_bytes.is_empty() {
                                    treeview::spawn_diff_apply_entry(
                                    g.state.config.clone(),
                                    g.state.logs.clone(),
                                    g.mailbox.clone(),
                                    g.apply_zip_bytes.clone(),
                                    node.rel.clone(),
                                );
                                }
                            }
                        }
                    } else if kind == TreeKind::Downloads && tvkd.wVKey == 0x0D {
                        let sel = SendMessageW(tv, TVM_GETNEXTITEM, 9, 0);
                        if sel != 0 {
                            if let Some(node) = g.downloads_nodes.get(&sel) {
                                if let Some(ref dl_dir) = g.downloads_dir {
                                    let full = dl_dir.join(&node.rel);
                                    if full.is_file()
                                        && full
                                            .extension()
                                            .and_then(|s| s.to_str())
                                            .map(|s| s.eq_ignore_ascii_case("zip"))
                                            .unwrap_or(false)
                                    {
                                        treeview::spawn_load_zip_file(
                                            g.state.config.clone(),
                                            g.state.logs.clone(),
                                            g.mailbox.clone(),
                                            full,
                                        );
                                    }
                                }
                            }
                        }
                    }
                    return 0;
                }
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_COMMAND => {
            let id = (wparam & 0xFFFF) as u16;
            let code = ((wparam >> 16) & 0xFFFF) as u16;
            commands::handle_command(g, hwnd, id, code);
            0
        }
        WM_TIMER => {
            if wparam == TIMER_SAFE_CLOSE && g.closing {
                poll_safe_close(g, hwnd);
                return 0;
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
        WM_CLOSE => {
            if !g.closing {
                ShowWindow(hwnd, SW_HIDE);
            }
            0
        }
        WM_ENDSESSION => {
            if wparam != 0 {
                remove_tray_icon(hwnd);
                g.mailbox.kill_sim_child();
            }
            0
        }
        WM_DESTROY => {
            KillTimer(hwnd, TIMER_SAFE_CLOSE);
            remove_tray_icon(hwnd);
            let _ = std::fs::remove_dir_all(pack_apply::diff_preview_base_dir());
            g.mailbox.clear_hwnd();
            g.mailbox.kill_sim_child();
            PostQuitMessage(0);
            0
        }
        _ => {
            if g.msg_taskbar_created != 0 && msg == g.msg_taskbar_created {
                add_tray_icon(g, hwnd);
                return 0;
            }
            DefWindowProcW(hwnd, msg, wparam, lparam)
        }
    }
}



unsafe fn finalize_safe_close(g: &mut GuiData, hwnd: HWND) {
    KillTimer(hwnd, TIMER_SAFE_CLOSE);
    g.close_started_at = None;
    g.exit_action = std::mem::replace(&mut g.close_pending_action, WindowExitAction::Close);
    g.mailbox.kill_sim_child();
    g.state.shutting_down.store(true, Ordering::SeqCst);
    g.shutdown_notify.notify_waiters();
    DestroyWindow(hwnd);
}

unsafe fn poll_safe_close(g: &mut GuiData, hwnd: HWND) {
    if g.state.runtime.active_ops() == 0 {
        finalize_safe_close(g, hwnd);
        return;
    }
    let timed_out = g
        .close_started_at
        .map(|t| t.elapsed() >= Duration::from_secs(15))
        .unwrap_or(true);
    if !timed_out {
        return;
    }

    KillTimer(hwnd, TIMER_SAFE_CLOSE);
    g.close_started_at = None;

    if !matches!(g.close_pending_action, WindowExitAction::Close) {
        let was_restart = matches!(g.close_pending_action, WindowExitAction::RestartSelf);
        g.close_pending_action = WindowExitAction::Close;
        g.closing = false;
        EnableWindow(hwnd, 1);
        let vpn_lbl = match g.last_vpn_online {
            Some(true) => "正常",
            Some(false) => "离线",
            None => "检测中",
        };
        win_helpers::set_window_text(
            hwnd,
            &format!(
                "Swamp v{} | 网络: {}",
                env!("CARGO_PKG_VERSION"),
                vpn_lbl
            ),
        );
        if was_restart {
            g.state
                .logs
                .error("[shutdown] 等待任务超时，已取消自动重启，请稍后手动重启");
            let mw = win_helpers::to_wide("仍有任务未结束，已取消自动重启，请稍后重试。");
            let tw = win_helpers::to_wide("未重启 swamp.exe");
            MessageBoxW(hwnd, mw.as_ptr(), tw.as_ptr(), MB_OK | MB_ICONWARNING);
        } else {
            g.state
                .logs
                .error("[shutdown] 等待任务超时，已取消退出，未启动 build.bat");
            let mw = win_helpers::to_wide("仍有任务未结束，已取消退出且未启动 build.bat，请稍后重试。");
            let tw = win_helpers::to_wide("未启动 build.bat");
            MessageBoxW(hwnd, mw.as_ptr(), tw.as_ptr(), MB_OK | MB_ICONWARNING);
        }
        return;
    }

    g.state
        .logs
        .warn("[shutdown] 等待后台任务超时，直接执行关闭");
    finalize_safe_close(g, hwnd);
}

unsafe fn begin_safe_close(
    g: &mut GuiData,
    hwnd: HWND,
    action: WindowExitAction,
) -> bool {
    if g.closing {
        return false;
    }
    let active = g.state.runtime.active_ops();
    if active > 0 {
        let prompt = match action {
            WindowExitAction::RunBuildBat { .. } => format!(
                "仍有 {} 个任务正在运行。\n\n选择“是”等待任务完成后退出并启动 build.bat；\n选择“否”取消退出。",
                active
            ),
            WindowExitAction::RestartSelf => format!(
                "仍有 {} 个任务正在运行。\n\n选择“是”等待任务完成后重启 swamp.exe；\n选择“否”取消重启。",
                active
            ),
            WindowExitAction::Close => format!(
                "仍有 {} 个任务正在运行。\n\n选择“是”等待任务完成后退出；\n选择“否”取消关闭。",
                active
            ),
        };
        let msg_w = win_helpers::to_wide(&prompt);
        let title_w = win_helpers::to_wide("退出确认");
        let ans = MessageBoxW(
            hwnd,
            msg_w.as_ptr(),
            title_w.as_ptr(),
            MB_YESNO | MB_ICONWARNING,
        );
        if ans != IDYES {
            match action {
                WindowExitAction::RunBuildBat { .. } => {
                    g.state.logs.warn("[apply] 已取消退出，未启动 build.bat");
                }
                WindowExitAction::RestartSelf => {
                    g.state.logs.warn("[config] 已取消自动重启");
                }
                WindowExitAction::Close => {}
            }
            return false;
        }
    }

    g.closing = true;
    g.close_pending_action = action;
    EnableWindow(hwnd, 0);
    win_helpers::set_window_text(hwnd, &format!("Swamp v{} - 正在等待任务结束...", env!("CARGO_PKG_VERSION")));
    g.state
        .logs
        .info("[shutdown] 正在等待运行中的任务结束并关闭服务");

    if g.state.runtime.active_ops() == 0 {
        finalize_safe_close(g, hwnd);
        return true;
    }

    // 通过 WM_TIMER 每 50ms 非阻塞轮询（最多 15s），避免冻结 Win32 消息循环触发系统“未响应”
    g.close_started_at = Some(Instant::now());
    SetTimer(hwnd, TIMER_SAFE_CLOSE, 50, None);
    true
}
