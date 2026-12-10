/**
 * index.js —— 主站外框引导核与模块协调器（运行于主线程）
 * 负责会话隔离 BUS、IDB/存储代理、Wasm/Worker 预热、SW 注册自愈与数据切片同步。
 */
if (window.top !== window.self) {
    window.top.location.href = location.origin;
}

window.data = [];
window.isDataSyncing = false;
window._searchToken = 0;
window.cachedFaviconImg = null;
window.faviconBlinkTimer = null;
window.commentCounts = {};
window._tpZoom = 1;

window.sharedWasm = {
    ready: false,
    failed: false,
    format_markdown: null,
    find_content_matches_multi: null,
    compute_lcs_diff: null
};

// 触控板虚拟光标占位：桌面端零加载，触屏加载 touchpad.js 后回放挂接
const isTouchDevice = window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
window.VirtualCursor = {
    _pending: new Set(),
    attach(win) {
        if (isTouchDevice && win) this._pending.add(win);
    }
};

const TAB_ID = window.__TAB_ID__ || (window.__TAB_ID__ = (
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : ('t_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2))
));
const ctxId = window.top === window.self ? 'index' : window.childId;
const bus = SiteCore.createBus(ctxId, window, { tabId: TAB_ID, crossTabTypes: ['SEARCH_CACHE_CLEARED'] });
const emitEvent = bus.emit;
const SITE_PARAM = (() => {
    try {
        const el = document.getElementById('site-param');
        if (el && el.textContent) return JSON.parse(el.textContent);
    } catch (_) { }
    return {};
})();
window.github_page = SITE_PARAM.github_page ?? (typeof github_page !== 'undefined' ? github_page : '');
window.data_repo = SITE_PARAM.data_repo ?? (typeof data_repo !== 'undefined' ? data_repo : '');
window.data_repo_id = SITE_PARAM.data_repo_id ?? (typeof data_repo_id !== 'undefined' ? data_repo_id : '');
window.data_category_id = SITE_PARAM.data_category_id ?? (typeof data_category_id !== 'undefined' ? data_category_id : '');
window.update_interval = Number(SITE_PARAM.update_interval ?? (typeof update_interval !== 'undefined' ? update_interval : 10000)) || 10000;
window.update_interval_local = Number(SITE_PARAM.update_interval_local ?? (typeof update_interval_local !== 'undefined' ? update_interval_local : 2000)) || 2000;
const simPortStr = String(SITE_PARAM.sim_port ?? (typeof sim_port !== 'undefined' ? sim_port : '9000')).trim() || '9000';
window.sim_port = simPortStr;
const isLocalEnv = (location.hostname === 'localhost' || location.hostname === '127.0.0.1' || location.protocol === 'file:') && location.port !== simPortStr;

// 本地模式持锁供 /__auth 探测已有主页（会话凭证由 HttpOnly Cookie 承载）
(function initLocalSessionLock() {
    if (!isLocalEnv) return;
    try {
        if (navigator.locks && typeof navigator.locks.request === 'function') {
            navigator.locks.request('swamp_main_tab', { mode: 'shared' }, () => new Promise(() => { })).catch(() => { });
        }
    } catch (_) { }
    // 同源端口隔离的每会话客户端密钥同步（供 Open Site 静默刷新与 txn_parser 等独立标签页秒级获取）
    try {
        if (typeof BroadcastChannel !== 'undefined') {
            const authBc = new BroadcastChannel('swamp_auth_sync');
            authBc.addEventListener('message', (ev) => {
                const msg = ev && ev.data;
                if (!msg || typeof msg !== 'object') return;
                if (msg.type === 'CLIENT_KEY' && typeof msg.key === 'string' && /^[0-9a-f]{64}$/i.test(msg.key)) {
                    try { sessionStorage.setItem('__swamp_client_key__', msg.key); } catch (_) { }
                } else if (msg.type === 'REQUEST_CLIENT_KEY') {
                    try {
                        const k = sessionStorage.getItem('__swamp_client_key__');
                        if (k && /^[0-9a-f]{64}$/i.test(k)) {
                            authBc.postMessage({ type: 'CLIENT_KEY', key: k });
                        }
                    } catch (_) { }
                }
            });
            window._swampAuthSyncBc = authBc;
        }
    } catch (_) { }
})();

window.callLocalApi = async (method, endpoint, body = null, options = {}) => {
    const m = await import('./shared-utils.js');
    return m.callLocalApi(method, endpoint, body, options);
};
const $ = (selector) => document.querySelector(selector);
const encodePathSegments = (p) => String(p ?? '').split('/').map(s => (s === '' || s === '.' || s === '..') ? s : encodeURIComponent(s)).join('/');
const idleRun = (fn) => window.requestIdleCallback ? requestIdleCallback(fn) : setTimeout(fn, 50);
const AsyncUtils = createAsyncUtils();
const dbProxy = createDBProxy('MainDB', 'chunks');
const doc_title = document.title;
const iframes = {
    content: $('#content'),
    side: $('#side')
};

let searchWorker = null;
let _pendingWorker = null;
let searchEngine = null;
let searchUI = null;
let commentsMod = null;
let commentsPromise = null;
let lightboxRenderSeq = 0;

const activateFontCss = () => {
    const link = document.getElementById('font-css');
    if (link && link.media !== 'all') link.media = 'all';
};
if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => activateFontCss());
} else {
    setTimeout(activateFontCss, 0);
}

if (iframes.content) {
    iframes.content.addEventListener('load', () => {
        try {
            const href = iframes.content.contentWindow && iframes.content.contentWindow.location.href;
            if (href && href !== 'about:blank') {
                lightboxRenderSeq++;
                if (!href.includes('/src/tpl/bookmark.html')) ensureSharedWasm();
            }
        } catch (_) {
            lightboxRenderSeq++;
        }
    });
}

SiteCore.cleanupLegacyTabKeys();
const store = SiteCore.createStore({
    resource_type: "",
    content_src: "",
    searchHistory: [],
    force_refresh_cache: "0"
}, {
    getters: {
        SearchCache: () => (searchEngine ? searchEngine.searchResultCache : null)
    },
    readonlyKeys: ['SearchCache']
});
store.github_page = window.github_page || "";
store.online_flag = isLocalEnv ? "0" : "1";
store.bookmarkhtml_modifing = "0";
store.lightbox_stauts = "0";
store.jump_from_search = "0";

// --- Wasm 按需预热、搜索栈延迟加载与文内搜索桥接 ---
let _sharedWasmPromise = null;
function ensureSharedWasm() {
    if (window.sharedWasm.ready || window.sharedWasm.failed) {
        return Promise.resolve(window.sharedWasm);
    }
    if (_sharedWasmPromise) return _sharedWasmPromise;
    _sharedWasmPromise = import('../wasm/compute_intensive_task_processor.min.js').then(async (wasmModule) => {
        await wasmModule.default();
        window.sharedWasm.format_markdown = wasmModule.format_markdown;
        window.sharedWasm.find_content_matches_multi = wasmModule.find_content_matches_multi;
        window.sharedWasm.compute_lcs_diff = wasmModule.compute_lcs_diff;
        window.sharedWasm.ready = true;
        return window.sharedWasm;
    }).catch(err => {
        console.error("[Main] Wasm 模块加载失败:", err);
        window.sharedWasm.failed = true;
        return window.sharedWasm;
    });
    return _sharedWasmPromise;
}
window.ensureSharedWasm = ensureSharedWasm;

let _searchStackPromise = null;
function ensureSearchStack() {
    if (_searchStackPromise) return _searchStackPromise;
    _searchStackPromise = Promise.all([
        import('./search-engine.js'),
        import('./search-ui.js')
    ]).then(([engineMod, uiMod]) => {
        searchEngine = engineMod.createSearchEngine({
            store,
            dbProxy,
            iframes,
            emitEvent,
            getWorker: () => searchWorker || _pendingWorker,
            getActiveWorker: () => searchWorker,
            getCommentModel: () => (commentsMod ? commentsMod.model : null)
        });
        searchUI = uiMod.createSearchUI({
            store,
            iframes,
            emitEvent,
            engine: searchEngine,
            getActiveWorker: () => searchWorker,
            exitLightbox: exitLightboxMode,
            runActionCommand: (cmd) => {
                const actionCtx = { iframes, dbProxy, takeSnapshot: captureSnapshotLazy };
                if (cmd === "@bomb") import('./deferred-features.js').then(m => m.bomb(actionCtx));
                else if (cmd === "@rebirth") import('./deferred-features.js').then(m => m.rebirth(actionCtx));
            }
        });
        searchUI.init();
        return { engine: searchEngine, ui: searchUI };
    }).catch(err => {
        console.error("[Main] 搜索模块加载失败:", err);
        return null;
    });
    return _searchStackPromise;
}

// 供 TXT / PDF / EPUB 阅读器接入主站搜索框（__DOC_SEARCH_BRIDGE__ 为别名）
let _pendingTxtProvider = null;
window.__TXT_SEARCH_BRIDGE__ = {
    register(provider) {
        _pendingTxtProvider = provider || null;
        ensureSharedWasm();
        ensureSearchStack().then((stack) => {
            if (stack && stack.engine && _pendingTxtProvider === provider) {
                stack.engine.registerTxtProvider(provider);
            }
        });
    },
    unregister(provider) {
        if (!provider || _pendingTxtProvider === provider) _pendingTxtProvider = null;
        if (!_searchStackPromise) return;
        _searchStackPromise.then((stack) => {
            if (stack && stack.engine) stack.engine.unregisterTxtProvider(provider);
        });
    },
    getScope() {
        return searchEngine ? searchEngine.getSearchScope() : 'global';
    },
    setScope(scope, opts = { rerun: true }) {
        ensureSearchStack().then((stack) => {
            if (stack && stack.engine) stack.engine.setSearchScope(scope, opts);
        });
    }
};
window.__DOC_SEARCH_BRIDGE__ = window.__TXT_SEARCH_BRIDGE__;

// --- 自愈内核与数据看门狗 ---

// 自愈逻辑内联保留，确保外部模块损坏时 ?repair=1 仍可执行
const executeSelfHealing = async (reason) => {
    console.warn(`🚧  触发站点自愈程序: ${reason}`);
    window._isBombing = true;
    try {
        dbProxy.close();
        try {
            const bookMod = await import('./book-db.js');
            if (bookMod && bookMod.BookDB && typeof bookMod.BookDB.close === 'function') {
                bookMod.BookDB.close();
            }
        } catch (_) { }
        try {
            if (iframes.content) iframes.content.src = 'about:blank';
            if (iframes.side) iframes.side.src = 'about:blank';
        } catch (_) { }
        await new Promise(resolve => setTimeout(resolve, 120));

        const tasks = [];
        if ('serviceWorker' in navigator) {
            tasks.push(
                navigator.serviceWorker.getRegistrations()
                    .then(regs => Promise.all(regs.map(r => r.unregister())))
                    .catch(() => { })
            );
        }
        if ('caches' in window) {
            tasks.push(
                caches.keys()
                    .then(keys => Promise.all(keys.map(k => caches.delete(k))))
                    .catch(() => { })
            );
        }
        if (window.indexedDB) {
            const deleteIdb = (name) => new Promise(resolve => {
                const timer = setTimeout(resolve, 2500);
                const done = () => { clearTimeout(timer); resolve(); };
                try {
                    const req = indexedDB.deleteDatabase(name);
                    req.onsuccess = done;
                    req.onerror = done;
                    req.onblocked = done;
                } catch (_) {
                    done();
                }
            });
            tasks.push(Promise.all(['MainDB', 'BookDB'].map(deleteIdb)));
        }
        await Promise.all(tasks);

        sessionStorage.removeItem("sw_reload_guard");
        sessionStorage.removeItem("ss_restore_strict");
    } catch (e) {
        console.error("自愈过程发生异常", e);
    }
    alert(`🚧 需要进行站点修复。\n[${reason}]`);
    window.location.href = window.location.origin;
};

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
        if (event.data && event.data.type === 'SW_UPDATE_STATUS') {
            sessionStorage.setItem("isUpdate", event.data.isUpdate ? "1" : "0");
        }
    });
}

function clearDataWatchdog() {
    if (window._globalWatchdog) {
        clearTimeout(window._globalWatchdog);
        window._globalWatchdog = null;
    }
}

function armDataWatchdog(ms, reason) {
    clearDataWatchdog();
    window._globalWatchdog = setTimeout(() => {
        window._globalWatchdog = null;
        if (window._dataReady) return;
        console.warn("⚠️ " + reason);
        window._engineError = reason + "（可尝试刷新或访问 ?repair=1 修复）";
        if (searchUI) {
            searchUI.sfPaintStatus(window._currentRenderedKeyword || ($("#searchInput") && $("#searchInput").value) || '');
        }
        if (navigator.onLine && confirm(`⚠️ ${reason}\n\n是否清理浏览器缓存并尝试修复站点？\n（注意：重置将清空本地缓存及快照历史，点“取消”可继续等待）`)) {
            executeSelfHealing(reason);
        }
    }, ms);
}

// --- 懒加载子模块桥接 ---
function getAudioCtx() {
    return { store, emitEvent, adjSearchRight: adj_search_right };
}

function getSnapshotCtx() {
    return {
        store,
        iframes,
        AsyncUtils,
        emitEvent,
        adjSearchRight: adj_search_right,
        openAudio: async (fileName, dir) => {
            const m = await import('./audio-player.js');
            m.openAudioPlayer(fileName, dir, getAudioCtx());
        },
        runSearch: async (kw) => {
            await ensureSearchStack();
            if (searchUI) searchUI.init();
            if (searchEngine) searchEngine.search(kw);
        }
    };
}

async function captureSnapshotLazy(reload = false) {
    const m = await import('./snapshot.js');
    m.takeSnapshot(getSnapshotCtx(), reload);
}
window.takeSnapshot = captureSnapshotLazy;

function getCommentsModule() {
    if (!commentsPromise) {
        commentsPromise = import('./comments.js').then(({ createCommentsModule }) => {
            commentsMod = createCommentsModule({
                store,
                dbProxy,
                AsyncUtils,
                emitEvent,
                safeInterval,
                idleRun,
                getWorker: () => searchWorker || _pendingWorker,
                onCommentsUpdated: () => {
                    if (searchEngine) {
                        searchEngine.clearTransientCaches();
                        searchEngine.refreshCommentOverlayForCurrentKeyword();
                    }
                },
                captureSnapshot: (reload) => captureSnapshotLazy(reload)
            });
            commentsMod.start();
            return commentsMod;
        });
    }
    return commentsPromise;
}


// --- BUS 路由、快捷键与冷启动入口 ---

bus.on(async ({ type, payload, from }) => {

    switch (type) {
        case 'REQUEST_CATALOG':
            if (window.lite_data) emitEvent('RENDER_CATALOG', window.lite_data, 'side');
            break;

        case "LOCAL_SEARCH_RESULT":
            await ensureSearchStack();
            if (searchEngine) searchEngine.handleLocalSearchResult(payload);
            break;

        case "LOCAL_SEARCH_SNIPPETS_RESULT":
            await ensureSearchStack();
            if (searchEngine) searchEngine.handleLocalSearchSnippets(payload);
            break;

        case "SEARCH_CACHE_CLEARED":
            await ensureSearchStack();
            if (searchEngine) searchEngine.searchResultCache.clearMemory();
            break;

        case "reload_bookmark": {
            lightboxRenderSeq++;
            if ('caches' in window) {
                try {
                    const keys = await caches.keys();
                    for (const key of keys) {
                        if (key.startsWith('core-cache-')) {
                            const cache = await caches.open(key);
                            await cache.delete('/src/tpl/bookmark.html');
                        }
                    }
                } catch (err) { console.warn("清理书签缓存失败", err); }
            }
            const ifr = document.getElementById(from) || iframes.content;
            if (ifr && ifr.contentWindow) ifr.contentWindow.location.reload();
            break;
        }

        case "image": {
            window.__TXT_SEARCH_BRIDGE__.unregister();
            const seq = ++lightboxRenderSeq;
            const targetPath = store.image_path;
            store.resource_type = "image";
            iframes.content.src = "about:blank";
            setTimeout(async () => {
                if (seq !== lightboxRenderSeq || store.resource_type !== "image" || store.image_path !== targetPath) return;
                const { renderLightboxFrame } = await import('./lightbox-logic.js');
                if (seq !== lightboxRenderSeq || store.resource_type !== "image" || store.image_path !== targetPath) return;
                renderLightboxFrame(iframes.content, 'image', { imageUrl: '../' + encodePathSegments(targetPath) });
            }, 20);
            break;
        }

        case "video": {
            window.__TXT_SEARCH_BRIDGE__.unregister();
            const seq = ++lightboxRenderSeq;
            const targetPath = store.video_path;
            store.resource_type = "video";
            iframes.content.src = "about:blank";
            setTimeout(async () => {
                if (seq !== lightboxRenderSeq || store.resource_type !== "video" || store.video_path !== targetPath) return;
                const { renderLightboxFrame } = await import('./lightbox-logic.js');
                if (seq !== lightboxRenderSeq || store.resource_type !== "video" || store.video_path !== targetPath) return;
                renderLightboxFrame(iframes.content, 'video', { videoUrl: '../' + encodePathSegments(targetPath) });
            }, 20);
            break;
        }

        case "pdf":
            ensureSharedWasm();
            lightboxRenderSeq++;
            window.__TXT_SEARCH_BRIDGE__.unregister();
            await AsyncUtils.wait(50);
            $("#content").src = "src/tpl/pdf.html?file=" + encodeURIComponent("../../" + encodePathSegments(store.pdf_path));
            $("#content").focus();
            break;

        case "epub":
            ensureSharedWasm();
            lightboxRenderSeq++;
            window.__TXT_SEARCH_BRIDGE__.unregister();
            await AsyncUtils.wait(50);
            $("#content").src = "src/tpl/epub.html?book=" + encodeURIComponent("../../" + encodePathSegments(store.epub_path));
            $("#content").focus();
            break;

        case "txt":
            ensureSharedWasm();
            lightboxRenderSeq++;
            window.__TXT_SEARCH_BRIDGE__.unregister();
            await AsyncUtils.wait(50);
            $("#content").src = "src/tpl/txt.html?file=" + encodeURIComponent("../../" + encodePathSegments(store.txt_path));
            $("#content").focus();
            break;

        case "audio": {
            await AsyncUtils.wait(50);
            const parts = store.song_path.split("/");
            const song = parts[parts.length - 1];
            const dir = store.song_path.split(song)[0];
            const m = await import('./audio-player.js');
            m.openAudioPlayer(song, dir, getAudioCtx());
            break;
        }

        case "play_fav_list": {
            const m = await import('./audio-player.js');
            m.playFavList(getAudioCtx());
            break;
        }

        case "PLAY_PRESET_AUDIO": {
            const m = await import('./audio-player.js');
            m.playPresetAudio(payload, getAudioCtx());
            break;
        }

        case "mask":
            if (payload && payload.op == "add") ensureSharedWasm();
            payload.op == "add" ? $("#content").classList.add("mask") : $("#content").classList.remove("mask");
            break;

        case "adj_side_width":
            adj_side_width(payload.op);
            break;

        case "lightbox": {
            setLightboxState(payload && payload.status == "1");
            break;
        }

        case "quick_search": {
            focusSearchInputReady();
            break;
        }

        case "CLEAR_SEARCH": {
            const clearBtn = $("#clear");
            if (clearBtn) clearBtn.click();
            break;
        }

        case "load_comments": {
            const cm = await getCommentsModule();
            cm.loadComments(payload);
            break;
        }

        case "sh_comments": {
            const cm = await getCommentsModule();
            cm.toggleCommentsPopup(payload);
            break;
        }

        case "show_changelog":
            import('./deferred-features.js').then(m => m.showChangelog({ dbProxy, emitEvent }));
            break;

        case "OPEN_MD_POPUP":
            import('./md-viewer.js').then(m => m.openMdPopup(payload || {}));
            break;

        case "OPEN_EXCERPTS_NOTEBOOK":
            import('./excerpts.js').then(m => m.ExcerptsUIManager.openAndRefresh());
            break;

        case "SAVE_EXCERPT": {
            const excerptText = typeof payload === 'string' ? payload : (payload && payload.text);
            if (!excerptText) break;
            let bookName = (payload && typeof payload === 'object' && payload.bookName) || "";
            if (!bookName) {
                bookName = "html";
                if (store.resource_type === 'txt' && store.txt_path) bookName = store.txt_path.split('/').pop();
                else if (store.resource_type === 'pdf' && store.pdf_path) bookName = store.pdf_path.split('/').pop();
                else if (store.resource_type === 'epub' && store.epub_path) bookName = store.epub_path.split('/').pop();
            }

            import('./excerpts.js').then(({ ExcerptsSys, ExcerptsUIManager }) => {
                ExcerptsSys.save(bookName, excerptText).then(() => {
                    if (document.getElementById('excerpts-popup') && document.getElementById('excerpts-popup').style.display !== 'none') {
                        ExcerptsUIManager.openAndRefresh();
                    }
                }).catch(e => console.error("摘抄失败", e));
            });
            break;
        }

        case 'SHOW_GLOBAL_BOOKMARKS':
            import('./deferred-features.js').then(m => m.showGlobalBookmarkMenu(payload.x, payload.y, payload.source));
            break;

        case 'CLOSE_GLOBAL_BOOKMARKS':
            if (window._closeGlobalMenu) window._closeGlobalMenu();
            break;

        default:
            break;
    }
});

function focusSearchInputReady() {
    const searchEl = $("#search");
    const revealAndFocus = () => {
        if (searchEl) {
            searchEl.style.display = "block";
            if (searchEl.classList.contains("hide")) {
                searchEl.classList.remove("hide");
                searchEl.dataset.fsTemp = "1";
            }
        }
        const inp = $("#searchInput");
        if (inp) inp.focus();
    };
    ensureSharedWasm();
    if (searchUI) {
        revealAndFocus();
    } else {
        ensureSearchStack().then(revealAndFocus);
    }
}

document.addEventListener('keydown', (e) => {
    if (e.key === '\\') {
        if (document.activeElement !== $("#searchInput")) {
            e.preventDefault();
            focusSearchInputReady();
        }
    }
});

let _siteBooted = false;
async function bootSite() {
    if (_siteBooted) return;
    _siteBooted = true;

    const initParams = new URLSearchParams(window.location.search);
    if (initParams.get('repair') === '1') {
        if (confirm("检测到站点修复参数 (?repair=1)。\n\n确认清理离线缓存、历史快照与电子书提取缓存并重新加载？\n（不会删除摘抄本、已阅标记与个人收藏）")) {
            executeSelfHealing("URL手动指令");
            return;
        }
        initParams.delete('repair');
        const nextQuery = initParams.toString();
        const nextUrl = window.location.pathname + (nextQuery ? '?' + nextQuery : '') + window.location.hash;
        try { history.replaceState(null, '', nextUrl); } catch (_) { }
    }

    if (store.layout_content_flex && store.layout_side_flex) {
        $("#content").style.flex = store.layout_content_flex;
        $("#side").style.flex = store.layout_side_flex;
        requestAnimationFrame(() => adj_search_right());
    }

    const hasStrictRestore = !!sessionStorage.getItem("ss_restore_strict");
    const isColdSw = ('serviceWorker' in navigator) && !navigator.serviceWorker.controller;

    // 首屏零等待并发挂载侧栏与主屏（常规冷启无需等待搜索栈、core-list 或 lite_data）
    iframes.side.src = "src/tpl/side.html";

    let contentFirstLoadPromise = Promise.resolve();
    if (!hasStrictRestore) {
        window._snapRestored = true;
        window.restoreSnapPromise = Promise.resolve();
        contentFirstLoadPromise = new Promise(resolve => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                resolve();
            };
            iframes.content.addEventListener('load', finish, { once: true });
            setTimeout(finish, 1200);
        });
        iframes.content.src = "src/tpl/bookmark.html";
    } else {
        ensureSharedWasm();
        ensureSearchStack();
    }

    snap();

    let _swRegistered = false;
    const registerSwOnce = () => {
        if (_swRegistered) return;
        _swRegistered = true;
        sw();
    };
    if (!isColdSw) {
        registerSwOnce();
    } else {
        // 真冷启推迟 SW 首次安装，避免数 MB 的 core-bundle.json 抢占首屏带宽
        setTimeout(registerSwOnce, 1500);
    }

    loadScripts(6, {
        hasStrictRestore,
        isColdSw,
        contentFirstLoadPromise,
        scheduleDeferredSw: () => {
            if (!isColdSw || _swRegistered) return;
            contentFirstLoadPromise.then(() => idleRun(registerSwOnce));
        }
    });

    idleRun(() => {
        getCommentsModule().catch(err => console.warn("[Comments] 初始化失败:", err));
        import('./deferred-features.js').then(m => {
            m.initIdleUtilities({ iframes, safeInterval, idleRun, docTitle: doc_title });
            m.initBackupReminder({ iframes, safeInterval });
            if (store.online_flag === "0") {
                m.initDueTasksPingPong({ safeInterval });
            }
        });
    });

    if (isTouchDevice) {
        import('./touchpad.js')
            .then(m => m.initTouchpad({ emitEvent }))
            .catch(err => console.error('[Touchpad] 加载失败:', err));
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootSite, { once: true });
} else {
    bootSite();
}


// --- MainDB 代理 ---

function createDBProxy(dbName, storeName) {
    let dbInstance = null;
    let initPromise = null;

    const init = async () => {
        if (dbInstance) return dbInstance;
        if (initPromise) return initPromise;

        initPromise = SiteCore.openMainDB().then((db) => {
            dbInstance = db;
            initPromise = null;
            dbInstance.onclose = () => { dbInstance = null; };
            dbInstance.onversionchange = () => { dbInstance.close(); dbInstance = null; };
            return dbInstance;
        }).catch((err) => {
            initPromise = null;
            throw err;
        });

        return initPromise;
    };

    return {
        async save(id, payload) {
            const db = await init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(storeName, 'readwrite');
                tx.oncomplete = () => resolve();
                tx.onerror = (e) => reject(tx.error || e.target.error);
                try { tx.objectStore(storeName).put(payload, id); } catch (err) { reject(err); }
            });
        },
        async getAll() {
            const db = await init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(storeName, 'readonly');
                const request = tx.objectStore(storeName).getAll();
                request.onsuccess = () => resolve(request.result || []);
                request.onerror = (e) => reject(request.error);
            });
        },
        async addLog(msg) {
            const db = await init();
            return new Promise((resolve) => {
                const tx = db.transaction('update_logs', 'readwrite');
                tx.objectStore('update_logs').add({ msg, ts: Date.now() });
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            });
        },
        async getLogs() {
            const db = await init();
            return new Promise((resolve) => {
                const tx = db.transaction('update_logs', 'readonly');
                const req = tx.objectStore('update_logs').getAll();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = () => resolve([]);
            });
        },
        async clearLogs() {
            const db = await init();
            return new Promise((resolve) => {
                const tx = db.transaction('update_logs', 'readwrite');
                tx.objectStore('update_logs').clear();
                tx.oncomplete = () => resolve();
            });
        },
        async delete(idOrStore, key) {
            const db = await init();
            const targetStore = key !== undefined ? idOrStore : storeName;
            const targetKey = key !== undefined ? key : idOrStore;
            return new Promise((resolve, reject) => {
                const tx = db.transaction(targetStore, 'readwrite');
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error);
                tx.objectStore(targetStore).delete(targetKey);
            });
        },
        async get(targetStore, key) {
            const db = await init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(targetStore, 'readonly');
                const req = tx.objectStore(targetStore).get(key);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => reject(req.error);
            });
        },
        async saveBatch(entries) {
            const db = await init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(storeName, 'readwrite');
                tx.oncomplete = () => resolve();
                tx.onerror = (e) => reject(tx.error || (e && e.target && e.target.error));
                try {
                    const os = tx.objectStore(storeName);
                    for (const { id, payload } of entries) os.put(payload, id);
                } catch (err) { reject(err); }
            });
        },
        async put(targetStore, key, value) {
            const db = await init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(targetStore, 'readwrite');
                tx.oncomplete = () => resolve();
                tx.onerror = (e) => reject(tx.error || (e && e.target && e.target.error));
                try { tx.objectStore(targetStore).put(value, key); } catch (err) { reject(err); }
            });
        },
        async clear(targetStore) {
            const db = await init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(targetStore, 'readwrite');
                tx.oncomplete = () => resolve();
                tx.onerror = (e) => reject(e.target.error);
                tx.objectStore(targetStore).clear();
            });
        },
        async getAllKeys(targetStore) {
            const db = await init();
            return new Promise((resolve, reject) => {
                const tx = db.transaction(targetStore, 'readonly');
                const req = tx.objectStore(targetStore).getAllKeys();
                req.onsuccess = () => resolve(req.result || []);
                req.onerror = () => reject(req.error);
            });
        },
        close() {
            if (dbInstance) {
                try { dbInstance.close(); } catch (_) { }
                dbInstance = null;
            }
            initPromise = null;
        }
    };
}


// --- Worker 托管与数据切片同步 ---

function createSearchWorker() {
    const worker = new Worker('src/js/worker.js', { type: 'module' });
    worker.onmessage = async (e) => {
        const data = e.data || {};
        await ensureSearchStack();

        if (data.type === 'DATA_READY') {
            clearDataWatchdog();
            window._engineError = '';
            if (searchEngine) searchEngine.invalidateSearch();
            const slim = Array.isArray(data.payload) ? data.payload : ((data.payload && data.payload.data) || []);
            window.data = slim;
            window._dataReady = true;
            window._dataFp = (data.payload && !Array.isArray(data.payload) && data.payload.fp) || ('len' + slim.length);
            if (searchEngine) searchEngine.clearTransientCaches();
            const nsPromise = searchEngine ? searchEngine.bindCoreNamespace() : Promise.resolve(false);
            await finalizeDataLoad();
            if (await nsPromise && searchEngine) {
                searchEngine.invalidateSearch();
                searchEngine.rerunActiveSearch();
            }
            return;
        }

        if (searchEngine) searchEngine.handleWorkerMessage(data);
    };
    worker.onerror = (err) => {
        console.error('[Worker] 运行时错误:', err);
        window._engineError = '搜索引擎线程崩溃，请刷新或修复站点';
        if (searchEngine && typeof searchEngine.handleWorkerError === 'function') searchEngine.handleWorkerError();
        if (searchUI) searchUI.sfPaintStatus(window._currentRenderedKeyword || ($("#searchInput") && $("#searchInput").value) || '');
    };
    worker.onmessageerror = (err) => {
        console.error('[Worker] 消息反序列化失败:', err);
        window._engineError = '搜索引擎通信异常';
        if (searchEngine && typeof searchEngine.handleWorkerError === 'function') searchEngine.handleWorkerError();
        if (searchUI) searchUI.sfPaintStatus(window._currentRenderedKeyword || ($("#searchInput") && $("#searchInput").value) || '');
    };
    if (commentsMod && commentsMod.model && commentsMod.model.index) {
        worker.postMessage({ type: 'SET_COMMENTS', payload: commentsMod.model.index });
    }
    return worker;
}

function prewarmSearchWorker() {
    if (searchWorker || _pendingWorker) return;
    try {
        _pendingWorker = createSearchWorker();
    } catch (e) {
        console.warn("[Worker] 预热失败，将在数据加载阶段重试:", e);
    }
}

async function loadScripts(concurrency, opts = {}) {
    const {
        hasStrictRestore = !!sessionStorage.getItem("ss_restore_strict"),
        isColdSw = false,
        contentFirstLoadPromise = Promise.resolve(),
        scheduleDeferredSw = null
    } = opts;
    console.time("⏱️ loadScripts 总耗时");
    armDataWatchdog(90000, "核心数据同步与索引构建超时");

    window.isDataSyncing = true;
    window._chunksPrefetch = dbProxy.getAll();
    window._chunksPrefetch.catch(() => { });

    const injectScript = (src) => new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = src; script.type = "text/javascript"; script.charset = "UTF-8";
        script.onload = () => { script.remove(); resolve(); };
        script.onerror = () => reject(new Error(`加载失败: ${src}`));
        document.body.appendChild(script);
    });
    const now = Date.now();

    try {
        try {
            await injectScript(`src/js/core-list.js?t=${now}`);
        } catch (e) {
            window.FILE_MANIFEST = window.FILE_MANIFEST || {};
            window.dataIndex = [];
            window._isOfflineDataFallback = true;
        }

        window.shadowIndex = [];
        if (store.online_flag === "0") {
            try {
                await injectScript(`src/js/data/shadowIndex.js?t=${now}`);
            } catch (e) {
                console.warn("未探测到私有影子数据");
            }
        }

        try {
            const litePath = "/src/js/data/lite_data.js";
            const liteHash = FILE_MANIFEST[litePath] ? FILE_MANIFEST[litePath].hash : now;
            await injectScript(`src/js/data/lite_data.js?v=${liteHash}`);
            if (!window.LITE_DATA) throw new Error(`lite_data.js 内无有效数据`);
            window.lite_data = window.LITE_DATA;
        } catch (e) {
            console.error("❌ 致命错误：侧边栏数据彻底崩溃", e);
            window.lite_data = { html: {}, image: {}, video: {}, audio: {}, ebook: {} };
        }

        // 非阻塞派发侧栏目录：side.js 就绪后也会自行读取 window.top.lite_data 或发 REQUEST_CATALOG
        if (iframes?.side?.contentDocument?.readyState === 'complete') {
            emitEvent('RENDER_CATALOG', window.lite_data, 'side');
        } else if (iframes?.side) {
            iframes.side.addEventListener('load', () => {
                emitEvent('RENDER_CATALOG', window.lite_data, 'side');
            }, { once: true });
        }

        if (hasStrictRestore) {
            window.restoreSnapPromise = import('./snapshot.js')
                .then(m => m.restoreSnap(getSnapshotCtx()));
        } else if (!window.restoreSnapPromise) {
            window._snapRestored = true;
            window.restoreSnapPromise = Promise.resolve();
        }

        // 目录已就绪后并发拉起搜索栈，待 UI 与快照均就绪后再显式展示 #search 防原生 select 闪屏
        const stackPromise = ensureSearchStack();
        Promise.all([
            stackPromise.catch(() => null),
            window.restoreSnapPromise.catch(err => console.warn("⚠️ 快照恢复中止或超时:", err))
        ]).finally(() => {
            const searchEl = $("#search");
            if (searchEl) searchEl.style.display = "block";
        });

        // 首屏呈现后静默预热主线程 Wasm（350ms 兜底防空闲回调延后）
        idleRun(() => ensureSharedWasm());
        setTimeout(() => ensureSharedWasm(), 350);

        if (typeof scheduleDeferredSw === 'function') {
            scheduleDeferredSw();
        }

        // 真冷启让首屏书签页优先拿到带宽，最多让步 600ms 再启动 Worker 与 fat_data 批量同步
        if (isColdSw) {
            await Promise.race([contentFirstLoadPromise, AsyncUtils.wait(600)]);
        }

        prewarmSearchWorker();

        const rawIndex = Array.isArray(window.dataIndex) ? window.dataIndex : [];
        const fatFiles = rawIndex.filter(f => typeof f === 'string' && f.startsWith('fat_data_'));

        await loadDataInBatches(fatFiles, now, concurrency);
    } catch (err) {
        console.error("❌ 核心流程中断，降级处理:", err);
        consumeRefreshCelebration();
    } finally {
        window.isDataSyncing = false;
    }

    console.timeEnd("⏱️ loadScripts 总耗时");
}

async function loadDataInBatches(files, now, concurrency) {
    const cachedChunks = await (window._chunksPrefetch || dbProxy.getAll());
    window._chunksPrefetch = null;
    const cachedMap = new Map(cachedChunks.map(c => [c.id, c.fingerprint]));
    const chunkDataMap = new Map(cachedChunks.map(c => [c.id, c.data]));

    if (window._isOfflineDataFallback || (files.length === 0 && cachedChunks.length > 0)) {
        window._isOfflineDataFallback = true;
        files = cachedChunks.map(c => c.id);
    }
    const validFatFiles = new Set(files);

    if (!window._isOfflineDataFallback) {
        for (const cached of cachedChunks) {
            if (!validFatFiles.has(cached.id)) {
                await dbProxy.delete(cached.id);
                await dbProxy.addLog(`🧹 [IDB] 清理过期废弃切片: ${cached.id}`);
                console.log(`🧹 [IDB] 清理废弃切片: ${cached.id}`);
            }
        }
    }

    const filesToFetch = [];
    if (!window._isOfflineDataFallback && navigator.onLine !== false) {
        files.forEach(src => {
            const webPath = "/src/js/data/" + src;
            const newHash = FILE_MANIFEST[webPath] ? FILE_MANIFEST[webPath].hash : null;
            if (cachedMap.get(src) !== newHash) filesToFetch.push(src);
        });
    }

    if (!searchWorker) {
        searchWorker = _pendingWorker || createSearchWorker();
        _pendingWorker = null;
    }

    const buildAndPushData = async () => {
        let fat_data_merged = {};
        files.forEach(src => {
            const chunkData = chunkDataMap.get(src);
            if (chunkData) Object.assign(fat_data_merged, chunkData);
        });

        let shadow_data_merged = {};
        const shadowDataChunks = new Map();
        if (store.online_flag === "0" && window.shadowIndex.length > 0) {
            await Promise.allSettled(window.shadowIndex.map(async (src) => {
                try {
                    const res = await fetch(`src/js/data/${src}?t=${now}`, { cache: 'no-store' });
                    if (res.ok) shadowDataChunks.set(src, await res.json());
                } catch (e) { console.warn(`影子数据拉取失败`, e); }
            }));
        }
        shadowDataChunks.forEach(chunk => Object.assign(shadow_data_merged, chunk));

        try {
            const isOffline = store.online_flag === "0";
            armDataWatchdog(45000, "搜索引擎 Wasm 索引构建超时");
            searchWorker.postMessage({
                type: 'BUILD_DATA',
                payload: {
                    liteData: window.lite_data || {},
                    fatData: fat_data_merged,
                    shadowData: shadow_data_merged,
                    isOffline
                }
            });
        } catch (e) {
            console.error("❌ 数据推送 Worker 异常，降级处理:", e);
            window.data = [];
            await finalizeDataLoad();
        }

        fat_data_merged = null;
        chunkDataMap.clear();
    };

    if (filesToFetch.length === 0) {
        await buildAndPushData();
        return;
    }

    const fetchedEntries = [];
    let failedCount = 0;

    for (let i = 0; i < filesToFetch.length; i += concurrency) {
        const batch = filesToFetch.slice(i, i + concurrency);
        const results = await Promise.allSettled(
            batch.map(async src => {
                const webPath = "/src/js/data/" + src;
                const newHash = FILE_MANIFEST[webPath]?.hash ?? now;
                const controller = new AbortController();
                const timeoutTimer = setTimeout(() => controller.abort(), 60000);
                try {
                    const response = await fetch(`src/js/data/${src}?v=${newHash}`, { cache: 'no-store', signal: controller.signal });
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    const chunkData = await response.json();
                    if (!chunkData || typeof chunkData !== 'object') throw new Error(`结构无效`);
                    fetchedEntries.push({
                        src,
                        isExisted: cachedMap.has(src),
                        payload: { id: src, fingerprint: newHash, data: chunkData }
                    });
                } finally {
                    clearTimeout(timeoutTimer);
                }
            })
        );
        results.forEach((res, index) => {
            if (res.status === 'rejected') {
                failedCount++;
                console.error(`❌ 切片 ${batch[index]} 拉取失败:`, res.reason);
            }
        });
    }

    if (fetchedEntries.length > 0) {
        if (failedCount === 0) {
            for (const entry of fetchedEntries) chunkDataMap.set(entry.src, entry.payload.data);
            await dbProxy.saveBatch(fetchedEntries.map(e => ({ id: e.src, payload: e.payload })));
            await ensureSearchStack();
            if (searchEngine) await searchEngine.searchResultCache.clear();
            if (cachedMap.size > 0) {
                for (const entry of fetchedEntries) {
                    await dbProxy.addLog(entry.isExisted ? `🔄 更新: ${entry.src}` : `✅ 新增: ${entry.src}`);
                }
            }
        } else {
            console.warn(`⚠️ 本轮 ${failedCount}/${filesToFetch.length} 个切片拉取失败，跳过落盘以避免切片版本不一致`);
        }
    }

    await buildAndPushData();
}

function calcCrc32Hex(buf) {
    const bytes = new Uint8Array(buf);
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) {
        crc ^= bytes[i];
        for (let k = 0; k < 8; k++) {
            crc = (crc & 1) ? (0xEDB88320 ^ (crc >>> 1)) : (crc >>> 1);
        }
    }
    return ((crc ^ 0xFFFFFFFF) >>> 0).toString(16);
}

async function compressSnapshotBytes(buf) {
    if (typeof CompressionStream === 'function') {
        try {
            const stream = new Blob([buf]).stream().pipeThrough(new CompressionStream('deflate-raw'));
            return { data: new Uint8Array(await new Response(stream).arrayBuffer()), compressed: true };
        } catch (_) { }
    }
    return { data: new TextDecoder('utf-8').decode(buf), compressed: false };
}

async function appendLocalMdSnapshot(urlKey, entryData, compressed, snapTs) {
    if (!entryData) return;
    const MAX_SNAP = 10;
    let existing = null;
    try { existing = await dbProxy.get('html_snapshots', urlKey); } catch (_) { }
    let history = [];
    if (existing) {
        if (Array.isArray(existing.history)) history = existing.history.slice();
        else if (typeof existing.text === 'string' || existing.text instanceof Uint8Array) {
            history = [{ text: existing.text, ts: existing.ts || Date.now(), compressed: !!existing.compressed }];
        }
    }
    const lastSnap = history.length > 0 ? history[history.length - 1] : null;
    let isDup = false;
    if (lastSnap) {
        if (entryData instanceof Uint8Array && lastSnap.text instanceof Uint8Array && lastSnap.text.length === entryData.length) {
            isDup = true;
            for (let i = 0; i < entryData.length; i++) {
                if (lastSnap.text[i] !== entryData[i]) { isDup = false; break; }
            }
        } else if (typeof entryData === 'string' && lastSnap.text === entryData) {
            isDup = true;
        }
    }
    if (isDup) return;
    let finalTs = Number.isFinite(snapTs) && snapTs > 0 ? snapTs : Date.now();
    while (history.some(item => item && item.ts === finalTs)) finalTs++;
    history.push({ text: entryData, ts: finalTs, compressed: !!compressed });
    if (history.length > MAX_SNAP) history = history.slice(history.length - MAX_SNAP);
    await dbProxy.put('html_snapshots', urlKey, { history });
}

let _readmeCheckPromise = null;
async function checkReadmeUpdate() {
    if (_readmeCheckPromise) return _readmeCheckPromise;
    _readmeCheckPromise = (async () => {
        try {
            const isLocal = store.online_flag === "0";
            const manifestObj = (!isLocal && window.FILE_MANIFEST && typeof window.FILE_MANIFEST === 'object')
                ? window.FILE_MANIFEST
                : null;
            const manifestKey = manifestObj
                ? Object.keys(manifestObj).find(k => k.toLowerCase() === '/readme.md')
                : null;
            let curCrc = manifestKey && manifestObj[manifestKey] && manifestObj[manifestKey].hash
                ? String(manifestObj[manifestKey].hash)
                : '';
            let fetchedBuf = null;

            if (!curCrc) {
                if (!isLocal && navigator.onLine === false) return;
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 3000);
                try {
                    const res = await fetch('/README.md', {
                        cache: isLocal ? 'no-store' : 'no-cache',
                        credentials: 'same-origin',
                        signal: ctrl.signal
                    });
                    if (!res.ok) return;
                    fetchedBuf = await res.arrayBuffer();
                    curCrc = calcCrc32Hex(fetchedBuf);
                } finally {
                    clearTimeout(timer);
                }
            }
            if (!curCrc) return;

            const savedCrc = await dbProxy.get('sys_state', 'readme_crc32');
            const lastSnap = isLocal ? await dbProxy.get('sys_state', 'readme_last_snapshot') : null;

            if (!savedCrc) {
                await dbProxy.put('sys_state', 'readme_crc32', curCrc);
                if (isLocal && fetchedBuf) {
                    const packed = await compressSnapshotBytes(fetchedBuf);
                    await dbProxy.put('sys_state', 'readme_last_snapshot', {
                        crc: curCrc, data: packed.data, compressed: packed.compressed, ts: Date.now()
                    });
                }
            } else if (String(savedCrc) !== curCrc) {
                if (isLocal && fetchedBuf) {
                    if (lastSnap && lastSnap.data && String(lastSnap.crc || '') !== curCrc) {
                        await appendLocalMdSnapshot('/README.md', lastSnap.data, lastSnap.compressed, lastSnap.ts);
                    }
                    const packed = await compressSnapshotBytes(fetchedBuf);
                    await dbProxy.put('sys_state', 'readme_last_snapshot', {
                        crc: curCrc, data: packed.data, compressed: packed.compressed, ts: Date.now()
                    });
                }
                await dbProxy.addLog('🔄 更新文件: /README.md');
                await dbProxy.put('sys_state', 'readme_crc32', curCrc);
            } else if (isLocal && fetchedBuf && (!lastSnap || String(lastSnap.crc || '') !== curCrc)) {
                const packed = await compressSnapshotBytes(fetchedBuf);
                await dbProxy.put('sys_state', 'readme_last_snapshot', {
                    crc: curCrc, data: packed.data, compressed: packed.compressed, ts: Date.now()
                });
            }
        } catch (err) {
            if (!err || err.name !== 'AbortError') {
                console.warn("[README] 更新检测失败:", err);
            }
        } finally {
            _readmeCheckPromise = null;
        }
    })();
    return _readmeCheckPromise;
}
window.checkReadmeUpdate = checkReadmeUpdate;

function consumeRefreshCelebration() {
    if (store.force_refresh_cache !== "1") return;
    store.force_refresh_cache = "0";
    const runCelebration = () => {
        import('./deferred-features.js').then(m => {
            idleRun(m.playConfetti);
            if (store.auto_show_changelog !== "0") {
                setTimeout(() => m.showChangelog({ dbProxy, emitEvent }), 800);
            }
        });
    };
    if (window.restoreSnapPromise) {
        window.restoreSnapPromise.then(() => {
            runCelebration();
            window.restoreSnapPromise = null;
        });
    } else {
        runCelebration();
    }
}

async function finalizeDataLoad() {
    clearDataWatchdog();
    try {
        if (!window._isOfflineDataFallback && Array.isArray(window.data) && window.data.length > 0) {
            const currentMediaPaths = new Set();
            const currentEbookPaths = new Set();
            for (let i = 0; i < window.data.length; i += 4) {
                const p = window.data[i + 2];
                const type = window.data[i + 3];
                const isBook = type === 'ebook' || type === 'pdf' || type === 'epub' || type === 'txt'
                    || (typeof p === 'string' && p.startsWith('ebook/'));
                if (isBook || type === 'image' || type === 'video' || type === 'audio') {
                    currentMediaPaths.add(p);
                }
                if (isBook && typeof p === 'string') {
                    currentEbookPaths.add(p);
                }
            }

            const deletedBookPaths = [];
            const oldMediaListRaw = await dbProxy.get('sys_state', 'media_paths_snapshot');
            if (!oldMediaListRaw) {
                await dbProxy.put('sys_state', 'media_paths_snapshot', Array.from(currentMediaPaths));
            } else {
                const oldMediaPaths = new Set(oldMediaListRaw);
                let hasMediaUpdates = false;
                const deletedPaths = [];

                for (const path of currentMediaPaths) {
                    if (!oldMediaPaths.has(path)) {
                        await dbProxy.addLog(`✅ 新增媒体: /${path}`);
                        hasMediaUpdates = true;
                    }
                }
                for (const path of oldMediaPaths) {
                    if (!currentMediaPaths.has(path)) {
                        await dbProxy.addLog(`⛔ 删除媒体: /${path}`);
                        deletedPaths.push(path);
                        if (typeof path === 'string' && (path.startsWith('ebook/') || /\.(?:pdf|epub|txt)$/i.test(path))) {
                            deletedBookPaths.push(path);
                        }
                        hasMediaUpdates = true;
                    }
                }
                if (deletedPaths.length > 0 && 'caches' in window) {
                    try {
                        const mediaCache = await caches.open('media-cache');
                        await Promise.all(deletedPaths.map(async (p) => {
                            await mediaCache.delete('/' + p, { ignoreSearch: true });
                            const enc = encodeURI('/' + p);
                            if (enc !== '/' + p) await mediaCache.delete(enc, { ignoreSearch: true });
                        }));
                    } catch (e) { }
                }
                if (hasMediaUpdates) {
                    await dbProxy.put('sys_state', 'media_paths_snapshot', Array.from(currentMediaPaths));
                }
            }

            try {
                const { BookDB, normalizeBookKey } = await import('./book-db.js');
                const validKeys = new Set();
                for (const p of currentEbookPaths) {
                    const k = normalizeBookKey(p);
                    if (k) validKeys.add(k);
                }
                const cleaned = new Set();
                for (const dp of deletedBookPaths) {
                    const k = normalizeBookKey(dp);
                    if (!k || cleaned.has(k)) continue;
                    const res = await BookDB.deleteBook(k);
                    if (res.deletedExtract || res.deletedSearches > 0) {
                        cleaned.add(k);
                        await dbProxy.addLog(`🧹 [BookDB] 清理已删除书籍缓存: /${k}`);
                    }
                }
                const pruned = await BookDB.pruneDeletedBooks(validKeys);
                for (const item of pruned) {
                    if (!cleaned.has(item.bookKey)) {
                        await dbProxy.addLog(`🧹 [BookDB] 清理已删除书籍缓存: /${item.bookKey}`);
                    }
                }
            } catch (bookErr) {
                console.warn("[BookDB] 已删除书籍清理检查失败:", bookErr);
            }
        }
    } catch (err) {
        console.warn("媒体资源 Diff 侦测失败", err);
    }

    await checkReadmeUpdate();
    consumeRefreshCelebration();
    idleRun(prewarmBaseFont);
}

function prewarmBaseFont() {
    if (store.online_flag === "0" || window._baseFontWarmed) return;
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn && (conn.saveData || conn.effectiveType === 'slow-2g' || conn.effectiveType === '2g')) return;
    window._baseFontWarmed = true;

    (async () => {
        try {
            const cssUrl = new URL('/src/css/font.css', window.location.origin).href;
            let cssRes = ('caches' in window) ? await caches.match(cssUrl, { ignoreSearch: true }) : null;
            if (!cssRes || !cssRes.ok) {
                cssRes = await fetch(cssUrl, { cache: 'no-cache' });
            }
            if (!cssRes || !cssRes.ok) return;
            const cssText = await cssRes.text();
            const m = /url\(\s*['"]?([^'")\s]*common\.woff2(?:\?[^'")\s]*)?)['"]?\s*\)/i.exec(cssText);
            if (!m) return;
            const fontUrl = new URL(m[1], cssUrl).href;
            if ('caches' in window) {
                const mediaCache = await caches.open('media-cache');
                const hit = await mediaCache.match(fontUrl);
                if (hit) return;
            }
            await fetch(fontUrl, { credentials: 'same-origin' });
        } catch (_) { }
    })();
}


// --- SW 注册、灯箱与布局工具 ---

function snap() {
    if ('serviceWorker' in navigator) {
        let isRefreshing = false;
        let currentController = navigator.serviceWorker.controller;

        navigator.serviceWorker.addEventListener('controllerchange', async () => {
            if (window._isBombing || isRefreshing) return;
            if (navigator.serviceWorker.controller === currentController) return;
            if (!currentController) {
                currentController = navigator.serviceWorker.controller;
                return;
            }
            await Promise.resolve();
            isRefreshing = true;
            store.force_refresh_cache = "1";
            await captureSnapshotLazy(true);
        });
    }
}

function sw() {
    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(reg => {
            if (reg.waiting && navigator.serviceWorker.controller) {
                promptUpdate(reg.waiting);
            }

            let isUpdating = false;
            const checkUpdate = async () => {
                if (store.online_flag === "0" && reg.waiting && navigator.serviceWorker.controller) {
                    reg.waiting.postMessage({ type: 'SKIP_WAITING' });
                    return;
                }
                if (isUpdating || !navigator.onLine) return;
                isUpdating = true;
                try {
                    if (reg.active) await reg.update();
                } catch (e) {
                    console.warn("SW update 触发中止:", e);
                } finally {
                    isUpdating = false;
                }
            };

            checkUpdate();
            document.addEventListener('visibilitychange', () => {
                if (document.visibilityState === 'visible') checkUpdate();
            });

            if (window.updateTimer) clearInterval(window.updateTimer);
            window.updateTimer = safeInterval(checkUpdate, store.online_flag === "0" ? window.update_interval_local : window.update_interval);

            function promptUpdate(swObj) {
                if (store.online_flag === "0") {
                    swObj.postMessage({ type: 'SKIP_WAITING' });
                } else {
                    AsyncUtils.waitFor(() => {
                        try {
                            const win = iframes.side.contentWindow;
                            return win && typeof win.buildCatalogFromLiteData === 'function';
                        } catch (e) {
                            return false;
                        }
                    }, 10000, 150).then(() => {
                        emitEvent('show_update_banner', null, 'side');
                    }).catch(() => {
                        emitEvent('show_update_banner', null, 'side');
                    });
                }
            }

            reg.addEventListener('updatefound', () => {
                const newSW = reg.installing;
                newSW.addEventListener('statechange', () => {
                    if (newSW.state === 'installed' && navigator.serviceWorker.controller) {
                        promptUpdate(newSW);
                    }
                });
            });

            if (!window._swMsgBound) {
                window._swMsgBound = true;
                bus.on(({ type }) => {
                    if (type === 'execute_update') {
                        const latestWaitingWorker = reg.waiting;
                        if (latestWaitingWorker) latestWaitingWorker.postMessage({ type: 'SKIP_WAITING' });
                    }
                });
            }
        }).catch(err => console.error('SW 注册失败:', err));
    }
}

function setLightboxState(active) {
    const b = !!active;
    store.lightbox_stauts = b ? "1" : "0";
    const sideEl = $("#side");
    if (sideEl) sideEl.classList.toggle("hide", b);
    const searchEl = $("#search");
    if (searchEl) {
        delete searchEl.dataset.fsTemp;
        searchEl.classList.toggle("hide", b);
    }
    const contentEl = $("#content");
    if (contentEl) contentEl.classList.toggle("mask2", b);
    const audioEl = $("#audio");
    if (audioEl && (!b || audioEl.style.display !== "none")) audioEl.classList.toggle("hide", b);
    const audioBtn = $("#audio_btn");
    if (audioBtn && (!b || audioBtn.style.display !== "none")) audioBtn.classList.toggle("hide", b);
    if (!b) {
        try {
            const sc = iframes.content?.contentDocument?.querySelector('.span-container');
            if (sc) sc.classList.remove('hide');
        } catch (_) { }
        requestAnimationFrame(() => adj_search_right());
    }
}

function exitLightboxMode() {
    const isActive = store.lightbox_stauts === "1"
        || !!$("#side")?.classList.contains("hide")
        || !!$("#content")?.classList.contains("mask2")
        || !!document.fullscreenElement;
    if (!isActive) return;
    setLightboxState(false);
    if (document.fullscreenElement && typeof document.exitFullscreen === 'function') {
        document.exitFullscreen().catch(() => { });
    }
}

document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) {
        const stuckHidden = store.lightbox_stauts === "1"
            || !!$("#side")?.classList.contains("hide")
            || !!$("#content")?.classList.contains("mask2");
        if (stuckHidden) setLightboxState(false);
    }
});

function adj_search_right() {
    const audio = document.getElementById("audio");
    const search = document.getElementById("search");
    const side = document.getElementById("side");
    let w = 0;
    if (audio && window.getComputedStyle(audio).display !== "none") w = audio.offsetWidth;
    if (search && side) search.style.right = (side.offsetWidth + 4 + w) + "px";
}

function adj_side_width(op) {
    const contentFlex = parseInt(window.getComputedStyle($("#content")).flexGrow) || 85;
    const sideFlex = parseInt(window.getComputedStyle($("#side")).flexGrow) || 15;
    const d = 5, max = 85, min = 15;
    if (op === "+") {
        $("#content").style.flex = ((contentFlex - d) < min ? contentFlex : contentFlex - d).toString();
        $("#side").style.flex = ((sideFlex + d) > max ? sideFlex : sideFlex + d).toString();
    } else if (op === "-") {
        $("#content").style.flex = ((contentFlex + d) > max ? contentFlex : contentFlex + d).toString();
        $("#side").style.flex = ((sideFlex - d) < min ? sideFlex : sideFlex - d).toString();
    }
    store.layout_content_flex = $("#content").style.flex;
    store.layout_side_flex = $("#side").style.flex;
    adj_search_right();
}

function createAsyncUtils() {
    const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const waitFor = async (condition, timeout = 10000, interval = 50) => {
        const startTime = Date.now();
        while (!condition()) {
            if (Date.now() - startTime > timeout) throw new Error("等待超时");
            await wait(interval);
        }
    };
    return { wait, waitFor };
}

function safeInterval(fn, interval, maxDrift = interval * 2) {
    let last = Date.now();
    return setInterval(() => {
        const now = Date.now();
        if (now - last > maxDrift) { last = now; return; }
        last = now;
        fn();
    }, interval);
}
