/**
 * site-core.js —— 全站单一事实源（兼容 Window / iframe / Service Worker）
 * 维护 MainDB Schema、标签页隔离存储路由、createStore 代理、createBus 通信总线及音频/壁纸路径校验。
 */
(function (root) {
    'use strict';

    // IndexedDB 契约
    const MAINDB_NAME = 'MainDB';
    const MAINDB_VERSION = 1;

    // 每标签页隔离键（路由至 sessionStorage，其余键走 localStorage）
    const TAB_SCOPED_KEYS = new Set([
        'resource_type',
        'content_src',
        'pdf_path',
        'epub_path',
        'txt_path',
        'image_path',
        'video_path',
        'song_path',
        'imagelist',
        'videolist',
        'playlist',
        'last_html',
        'lightbox_stauts',
        'jump_from_search',
        'jump_from_search_ex',
        'giscus_jump',
        'keyword',
        'bookmarkhtml_modifing',
        'bookmarkhtml_linksHash',
        'force_refresh_cache'
    ]);

    // --- 音频路径校验 ---

    function sanitizeAudioPath(raw) {
        if (typeof raw !== 'string') return '';
        let s = raw.trim().replace(/\\/g, '/');
        if (!s || s.length > 512) return '';
        if (/[\x00-\x1F\x7F<>"'`]/.test(s)) return '';
        if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return '';
        s = s.replace(/^(?:\.\.\/|\.\/|\/)+/, '');
        if (!s.startsWith('audio/')) return '';
        if (s.split('/').some(seg => seg === '' || seg === '.' || seg === '..')) return '';
        if (!/\.(?:mp3|wav|flac|m4a|ogg|aac)$/i.test(s)) return '';
        return s;
    }

    function sanitizeAudioList(list) {
        if (!Array.isArray(list)) return [];
        const out = [];
        const seen = new Set();
        for (const item of list) {
            const clean = sanitizeAudioPath(item);
            if (clean && !seen.has(clean)) {
                seen.add(clean);
                out.push(clean);
            }
        }
        return out;
    }

    function sanitizeGalleryPath(raw) {
        if (typeof raw !== 'string') return '';
        let s = raw.trim().replace(/\\/g, '/');
        if (!s || s.length > 512) return '';
        if (/[\x00-\x1F\x7F<>"'`]/.test(s)) return '';
        if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return '';
        s = s.replace(/^(?:\.\.\/|\.\/|\/)+/, '');
        if (!s.startsWith('gallery/')) return '';
        if (s.split('/').some(seg => seg === '' || seg === '.' || seg === '..')) return '';
        if (!/\.(?:jpg|jpeg|png|webp|gif|bmp)$/i.test(s)) return '';
        return s;
    }

    function sanitizeWallpaperConfig(cfg) {
        if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
        const rawList = Array.isArray(cfg.list) ? cfg.list : [];
        const list = [];
        const seen = new Set();
        for (const item of rawList) {
            const clean = sanitizeGalleryPath(item);
            if (clean && !seen.has(clean)) {
                seen.add(clean);
                list.push(clean);
            }
        }
        if (list.length === 0) return null;
        const mode = ['fixed', 'sequential', 'random'].includes(cfg.mode) ? cfg.mode : 'fixed';
        const layout = ['contain', 'cover', 'repeat', 'auto'].includes(cfg.layout) ? cfg.layout : 'contain';
        const intervalNum = Number(cfg.interval);
        const interval = (Number.isFinite(intervalNum) && intervalNum >= 1000) ? intervalNum : 3600000;
        const idxNum = Number(cfg.currentIndex);
        const currentIndex = (Number.isInteger(idxNum) && idxNum >= 0 && idxNum < list.length) ? idxNum : 0;
        return { list, currentIndex, mode, interval, layout };
    }


    // --- MainDB 生命周期 ---

    function ensureMainDBSchema(db) {
        if (!db.objectStoreNames.contains('chunks')) db.createObjectStore('chunks');
        if (!db.objectStoreNames.contains('update_logs')) db.createObjectStore('update_logs', { autoIncrement: true });
        if (!db.objectStoreNames.contains('search_cache')) db.createObjectStore('search_cache');
        if (!db.objectStoreNames.contains('sys_state')) db.createObjectStore('sys_state');
        if (!db.objectStoreNames.contains('html_snapshots')) db.createObjectStore('html_snapshots');
    }

    function openMainDB(onBlocked, _retried) {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(MAINDB_NAME, MAINDB_VERSION);
            req.onupgradeneeded = (e) => ensureMainDBSchema(e.target.result);
            req.onsuccess = (e) => resolve(e.target.result);
            req.onerror = (e) => {
                const err = (e && e.target && e.target.error) || req.error;
                // 若浏览器中残留更高历史版本的 MainDB，自动重建为 v1（MainDB 仅存可重建缓存与日志）
                if (!_retried && err && err.name === 'VersionError') {
                    const delReq = indexedDB.deleteDatabase(MAINDB_NAME);
                    delReq.onsuccess = delReq.onerror = () => {
                        openMainDB(onBlocked, true).then(resolve, reject);
                    };
                    if (typeof onBlocked === 'function') delReq.onblocked = onBlocked;
                    return;
                }
                reject(err);
            };
            if (typeof onBlocked === 'function') req.onblocked = onBlocked;
        });
    }


    // --- 存储路由与代理 ---

    function getStorageForKey(key) {
        return TAB_SCOPED_KEYS.has(key) ? root.sessionStorage : root.localStorage;
    }

    function cleanupLegacyTabKeys() {
        try {
            if (!root.localStorage) return;
            for (const k of TAB_SCOPED_KEYS) {
                if (root.localStorage.getItem(k) !== null) {
                    root.localStorage.removeItem(k);
                }
            }
        } catch (_) { }
    }

    function createStore(defaults = {}, opts = {}) {
        const getters = (opts && opts.getters) || null;
        const readonlyKeys = new Set((opts && opts.readonlyKeys) || []);
        const fallback = (opts && typeof opts.fallback === 'function') ? opts.fallback : null;

        return new Proxy({}, {
            get(_, prop) {
                if (typeof prop === 'symbol') return undefined;
                if (getters && Object.prototype.hasOwnProperty.call(getters, prop)) {
                    return getters[prop]();
                }
                if (prop === 'pinyinData') {
                    try { return (root.top && root.top.pinyinData) || {}; } catch (_) { return {}; }
                }
                const st = getStorageForKey(prop);
                const val = st ? st.getItem(prop) : null;
                if (val === null) {
                    if (Object.prototype.hasOwnProperty.call(defaults, prop)) return defaults[prop];
                    return fallback ? fallback(prop) : undefined;
                }
                try { return JSON.parse(val); } catch { return val; }
            },
            set(_, prop, value) {
                if (typeof prop === 'symbol') return false;
                if (readonlyKeys.has(prop)) {
                    console.warn(`store.${prop} 是只读内置对象，禁止覆盖！`);
                    return false;
                }
                if (prop === 'pinyinData') return true;
                const st = getStorageForKey(prop);
                if (st) {
                    if (value === undefined) st.removeItem(prop);
                    else st.setItem(prop, JSON.stringify(value));
                }
                return true;
            },
            deleteProperty(_, prop) {
                if (typeof prop === 'symbol') return false;
                if (readonlyKeys.has(prop)) return false;
                if (prop === 'pinyinData') return true;
                const st = getStorageForKey(prop);
                if (st) st.removeItem(prop);
                return true;
            }
        });
    }


    // --- 同源多上下文 BUS 封装 ---

    function createBus(ctxId, targetWin, opts = {}) {
        const win = targetWin || root;
        const crossTab = opts.crossTabTypes ? new Set(opts.crossTabTypes) : null;
        const getTabId = () => {
            if (typeof opts.tabId === 'string' && opts.tabId) return opts.tabId;
            try { return (win.top && win.top.__TAB_ID__) || (root.top && root.top.__TAB_ID__) || ''; } catch (_) { return ''; }
        };

        if (win.__LITE_BUS__) {
            try { win.__LITE_BUS__.close(); } catch (_) { }
        }
        let ch = null;
        try {
            const Ctor = (typeof BroadcastChannel === 'function')
                ? BroadcastChannel
                : (win && typeof win.BroadcastChannel === 'function' ? win.BroadcastChannel : null);
            if (Ctor) {
                ch = new Ctor('bus');
                win.__LITE_BUS__ = ch;
            }
        } catch (_) { }

        const emit = (type, payload, target = '*') => {
            if (!ch) return;
            try {
                ch.postMessage({ type, payload, from: ctxId, target, tabId: getTabId() });
            } catch (_) { }
        };

        const on = (handler) => {
            if (!ch || typeof handler !== 'function') return;
            ch.addEventListener('message', (e) => {
                const msg = e.data || {};
                const myTab = getTabId();
                if (msg.tabId && myTab && msg.tabId !== myTab && !(crossTab && crossTab.has(msg.type))) return;
                if (msg.target !== '*' && msg.target !== ctxId) return;
                handler(msg, e);
            });
        };

        const close = () => {
            if (!ch) return;
            try { ch.close(); } catch (_) { }
            if (win.__LITE_BUS__ === ch) win.__LITE_BUS__ = null;
            ch = null;
        };

        if (opts.autoClose !== false && win && typeof win.addEventListener === 'function') {
            win.addEventListener('pagehide', (e) => {
                if (e.persisted) return;
                if (typeof opts.onBeforeClose === 'function') {
                    try { opts.onBeforeClose(emit); } catch (_) { }
                }
                close();
            });
        }

        return { channel: ch, emit, on, close };
    }


    // --- 导出 ---

    root.SiteCore = Object.freeze({
        MAINDB_NAME,
        MAINDB_VERSION,
        TAB_SCOPED_KEYS,
        ensureMainDBSchema,
        openMainDB,
        createStore,
        createBus,
        cleanupLegacyTabKeys,
        sanitizeAudioPath,
        sanitizeAudioList,
        sanitizeGalleryPath,
        sanitizeWallpaperConfig
    });
})(typeof globalThis !== 'undefined' ? globalThis : self);
