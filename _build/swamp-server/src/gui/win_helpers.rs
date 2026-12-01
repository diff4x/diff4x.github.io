//! Win32 DPI、字体、图标、原生文件对话框与控件创建辅助函数。

use super::*;

pub(super) fn to_wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(Some(0)).collect()
}

/// 调用原生 Win32 文件选择对话框（零 PowerShell 子进程开销，启用 OFN_NOCHANGEDIR 保护工作目录）
pub(super) unsafe fn open_file_dialog(
    owner: HWND,
    filter_desc: &str,
    filter_pattern: &str,
    initial_dir: Option<&Path>,
) -> Option<PathBuf> {
    let mut filter_w: Vec<u16> = OsStr::new(filter_desc).encode_wide().collect();
    filter_w.push(0);
    filter_w.extend(OsStr::new(filter_pattern).encode_wide());
    filter_w.push(0);
    filter_w.push(0);

    let init_dir_w: Option<Vec<u16>> = initial_dir
        .filter(|p| p.is_dir())
        .map(|p| {
            let clean = strip_verbatim_prefix(p);
            clean.as_os_str().encode_wide().chain(Some(0)).collect()
        });

    let mut file_buf = vec![0u16; 4096];
    let mut ofn: OPENFILENAMEW = std::mem::zeroed();
    ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    ofn.hwndOwner = owner;
    ofn.lpstrFilter = filter_w.as_ptr();
    ofn.nFilterIndex = 1;
    ofn.lpstrFile = file_buf.as_mut_ptr();
    ofn.nMaxFile = file_buf.len() as u32;
    if let Some(ref dir_w) = init_dir_w {
        ofn.lpstrInitialDir = dir_w.as_ptr();
    }
    ofn.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;

    if GetOpenFileNameW(&mut ofn) != 0 {
        let end = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
        if end > 0 {
            return Some(PathBuf::from(String::from_utf16_lossy(&file_buf[..end])));
        }
    }
    None
}

#[inline]
pub(super) fn sc(px: i32, dpi: u32) -> i32 {
    (px * dpi as i32 + 48) / 96
}

pub(super) unsafe fn enable_dpi_awareness() {
    let u32_w = to_wide("user32.dll");
    let hmod = GetModuleHandleW(u32_w.as_ptr());
    if hmod.is_null() {
        return;
    }
    // 优先启用 Per-Monitor Aware V2 (DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4)
    if let Some(p) = GetProcAddress(hmod, b"SetProcessDpiAwarenessContext\0".as_ptr()) {
        let f: unsafe extern "system" fn(isize) -> i32 = std::mem::transmute(p);
        if f(-4isize) != 0 {
            return;
        }
    }
    if let Some(p) = GetProcAddress(hmod, b"SetProcessDPIAware\0".as_ptr()) {
        let f: unsafe extern "system" fn() -> i32 = std::mem::transmute(p);
        f();
    }
}

pub(super) unsafe fn query_dpi(hwnd: HWND) -> u32 {
    let u32_w = to_wide("user32.dll");
    let hmod = GetModuleHandleW(u32_w.as_ptr());
    if !hmod.is_null() {
        if !hwnd.is_null() {
            if let Some(p) = GetProcAddress(hmod, b"GetDpiForWindow\0".as_ptr()) {
                let f: unsafe extern "system" fn(HWND) -> u32 = std::mem::transmute(p);
                let d = f(hwnd);
                if d >= 72 {
                    return d;
                }
            }
        }
        if let Some(p) = GetProcAddress(hmod, b"GetDpiForSystem\0".as_ptr()) {
            let f: unsafe extern "system" fn() -> u32 = std::mem::transmute(p);
            let d = f();
            if d >= 72 {
                return d;
            }
        }
    }
    96
}

pub(super) unsafe fn create_scaled_fonts(dpi: u32) -> (HFONT, HFONT) {
    let ui_h = -sc(13, dpi);
    let mono_h = -sc(13, dpi);
    let font_ui_name = to_wide("Microsoft YaHei UI");
    let font_ui = CreateFontW(
        ui_h,
        0,
        0,
        0,
        FW_NORMAL as i32,
        0,
        0,
        0,
        DEFAULT_CHARSET as u32,
        0,
        0,
        CLEARTYPE_QUALITY,
        0,
        font_ui_name.as_ptr(),
    );

    let font_mono_name = to_wide("Consolas");
    let font_mono = CreateFontW(
        mono_h,
        0,
        0,
        0,
        FW_NORMAL as i32,
        0,
        0,
        0,
        DEFAULT_CHARSET as u32,
        0,
        0,
        CLEARTYPE_QUALITY,
        0,
        font_mono_name.as_ptr(),
    );
    (font_ui, font_mono)
}

pub(super) unsafe fn get_window_text_string(hwnd: HWND) -> String {
    let len = GetWindowTextLengthW(hwnd);
    if len <= 0 {
        return String::new();
    }
    let mut buf = vec![0u16; (len + 1) as usize];
    let copied = GetWindowTextW(hwnd, buf.as_mut_ptr(), len + 1);
    if copied <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..copied as usize])
}

pub(super) unsafe fn set_window_text(hwnd: HWND, text: &str) {
    let w = to_wide(text);
    SetWindowTextW(hwnd, w.as_ptr());
}

pub(super) unsafe fn is_checked(hwnd: HWND) -> bool {
    SendMessageW(hwnd, BM_GETCHECK, 0, 0) as usize == BST_CHECKED
}

pub(super) unsafe fn set_checked(hwnd: HWND, checked: bool) {
    SendMessageW(
        hwnd,
        BM_SETCHECK,
        if checked { BST_CHECKED } else { BST_UNCHECKED },
        0,
    );
}

pub(super) unsafe fn build_orb_hicon(size: i32, green: bool) -> HICON {
    let s = size as usize;
    let mut bgra = vec![0u8; s * s * 4];
    let mask_stride = ((s + 15) / 16) * 2;
    let mut mask = vec![0xFFu8; mask_stride * s];

    let center = (size as f32 - 1.0) / 2.0;
    let radius = center - 0.8;
    let (r0, g0, b0) = if green { (130.0, 255.0, 140.0) } else { (255.0, 130.0, 130.0) };
    let (r1, g1, b1) = if green { (16.0, 150.0, 55.0) } else { (185.0, 24.0, 24.0) };

    for y in 0..s {
        for x in 0..s {
            let dx = x as f32 - center;
            let dy = y as f32 - center;
            let dist = (dx * dx + dy * dy).sqrt();
            if dist <= radius {
                let t = ((x + y) as f32 / (2.0 * size as f32)).clamp(0.0, 1.0);
                let mut r = r0 + (r1 - r0) * t;
                let mut g = g0 + (g1 - g0) * t;
                let mut b = b0 + (b1 - b0) * t;
                if dist > radius - 1.2 {
                    r *= 0.45;
                    g *= 0.45;
                    b *= 0.45;
                }
                let idx = (y * s + x) * 4;
                bgra[idx] = b as u8;
                bgra[idx + 1] = g as u8;
                bgra[idx + 2] = r as u8;
                bgra[idx + 3] = 255;

                let byte_idx = y * mask_stride + (x / 8);
                let bit_mask = !(1u8 << (7 - (x % 8)));
                mask[byte_idx] &= bit_mask;
            }
        }
    }

    let hbm_color = CreateBitmap(size, size, 1, 32, bgra.as_ptr() as *const _);
    let hbm_mask = CreateBitmap(size, size, 1, 1, mask.as_ptr() as *const _);
    let ii = ICONINFO {
        fIcon: 1,
        xHotspot: 0,
        yHotspot: 0,
        hbmMask: hbm_mask,
        hbmColor: hbm_color,
    };
    let hicon = CreateIconIndirect(&ii);
    if !hbm_color.is_null() {
        windows_sys::Win32::Graphics::Gdi::DeleteObject(hbm_color);
    }
    if !hbm_mask.is_null() {
        windows_sys::Win32::Graphics::Gdi::DeleteObject(hbm_mask);
    }
    hicon
}

pub(super) unsafe fn build_tristate_imagelist(dpi: u32) -> HIMAGELIST {
    let sz = sc(16, dpi).clamp(16, 32) as usize;
    let mask_stride = ((sz + 15) / 16) * 2;
    let pad = (sz / 8).max(2);
    let inner_end = sz - pad;
    let stroke = (sz / 16).max(1);

    let himl = ImageList_Create(sz as i32, sz as i32, ILC_COLOR32 | ILC_MASK, 4, 0);
    // 0: 占位透明, 1: 未选 (经典白底灰框), 2: 全选 (蓝底白勾), 3: 部分选中 (浅蓝底蓝横杠)
    for mode in 0..4 {
        let mut bgra = vec![0u8; sz * sz * 4];
        let mut mask = vec![0xFFu8; mask_stride * sz];
        if mode >= 1 {
            for y in pad..inner_end {
                for x in pad..inner_end {
                    let is_border = x < pad + stroke
                        || x >= inner_end - stroke
                        || y < pad + stroke
                        || y >= inner_end - stroke;
                    let (r, g, b) = if is_border {
                        match mode {
                            1 => (105, 105, 105),
                            _ => (0, 102, 204),
                        }
                    } else {
                        match mode {
                            1 => (255, 255, 255),
                            2 => (0, 120, 215),
                            _ => (224, 240, 255),
                        }
                    };
                    let idx = (y * sz + x) * 4;
                    bgra[idx] = b;
                    bgra[idx + 1] = g;
                    bgra[idx + 2] = r;
                    bgra[idx + 3] = 255;

                    let byte_idx = y * mask_stride + (x / 8);
                    mask[byte_idx] &= !(1u8 << (7 - (x % 8)));
                }
            }
            if mode == 2 {
                let pts = [(4, 8), (5, 9), (6, 10), (7, 9), (8, 8), (9, 7), (10, 6), (11, 5)];
                for (ux, uy) in pts {
                    let px0 = (ux * sz) / 16;
                    let py0 = (uy * sz) / 16;
                    for dx in 0..stroke {
                        for dy in 0..=(stroke) {
                            let px = (px0 + dx).min(inner_end - 1);
                            let py = (py0 + dy).min(inner_end - 1);
                            let idx = (py * sz + px) * 4;
                            bgra[idx] = 255;
                            bgra[idx + 1] = 255;
                            bgra[idx + 2] = 255;
                        }
                    }
                }
            } else if mode == 3 {
                let x0 = (5 * sz) / 16;
                let x1 = (11 * sz) / 16;
                let y0 = (7 * sz) / 16;
                let y1 = ((9 * sz) / 16).max(y0 + stroke + 1);
                for x in x0..x1 {
                    for y in y0..y1 {
                        let idx = (y * sz + x) * 4;
                        bgra[idx] = 215;
                        bgra[idx + 1] = 120;
                        bgra[idx + 2] = 0;
                    }
                }
            }
        }
        let hbm_c = CreateBitmap(sz as i32, sz as i32, 1, 32, bgra.as_ptr() as *const _);
        let hbm_m = CreateBitmap(sz as i32, sz as i32, 1, 1, mask.as_ptr() as *const _);
        ImageList_Add(himl, hbm_c, hbm_m);
        if !hbm_c.is_null() {
            windows_sys::Win32::Graphics::Gdi::DeleteObject(hbm_c);
        }
        if !hbm_m.is_null() {
            windows_sys::Win32::Graphics::Gdi::DeleteObject(hbm_m);
        }
    }
    himl
}

pub(super) unsafe fn create_ctrl(
    class_name: &str,
    text: &str,
    style: u32,
    ex_style: u32,
    id: u16,
    parent: HWND,
    hinst: windows_sys::Win32::Foundation::HINSTANCE,
    font: HFONT,
) -> HWND {
    let cls_w = to_wide(class_name);
    let txt_w = to_wide(text);
    let h = CreateWindowExW(
        ex_style,
        cls_w.as_ptr(),
        txt_w.as_ptr(),
        WS_CHILD | WS_CLIPSIBLINGS | style,
        0,
        0,
        10,
        10,
        parent,
        id as usize as HMENU,
        hinst,
        std::ptr::null(),
    );
    if !h.is_null() && !font.is_null() {
        SendMessageW(h, WM_SETFONT, font as usize, 1);
    }
    h
}

static ORIG_GROUPBOX_PROC: AtomicIsize = AtomicIsize::new(0);

/// Win32 BS_GROUPBOX 默认不擦除内部背景，在父窗启用 WS_CLIPCHILDREN 且 Tab 沉底时会残留其它标签页画面；
/// 配合 WS_CLIPSIBLINGS（自动裁掉上层交互控件）在 WM_ERASEBKGND 中主动填充 COLOR_3DFACE，彻底消除残影。
unsafe extern "system" fn groupbox_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if msg == WM_ERASEBKGND {
        let hdc = wparam as HDC;
        let mut rc: RECT = std::mem::zeroed();
        GetClientRect(hwnd, &mut rc);
        FillRect(hdc, &rc, GetSysColorBrush(COLOR_3DFACE));
        return 1;
    }
    let orig = ORIG_GROUPBOX_PROC.load(Ordering::Relaxed);
    if orig != 0 {
        let f: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT =
            std::mem::transmute(orig as usize);
        CallWindowProcW(Some(f), hwnd, msg, wparam, lparam)
    } else {
        DefWindowProcW(hwnd, msg, wparam, lparam)
    }
}

pub(super) unsafe fn subclass_groupbox(hwnd: HWND) {
    if hwnd.is_null() {
        return;
    }
    let prev = SetWindowLongPtrW(hwnd, GWLP_WNDPROC, groupbox_proc as *const () as usize as isize);
    if prev != 0 {
        let _ = ORIG_GROUPBOX_PROC.compare_exchange(
            0,
            prev,
            Ordering::SeqCst,
            Ordering::Relaxed,
        );
    }
}

pub(super) fn fill_utf16_buf(dst: &mut [u16], text: &str) {
    dst.fill(0);
    let max_len = dst.len().saturating_sub(1);
    for (i, u) in OsStr::new(text).encode_wide().take(max_len).enumerate() {
        dst[i] = u;
    }
}
