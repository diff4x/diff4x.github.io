/**
 * shared-utils.js —— 主站与阅读器 ES 模块共享基础工具集（运行于主线程 / iframe）
 * 涵盖 DOM/文本工具、音视频进度持久化、CSS Custom Highlight 及本地 API 客户端。
 */

// 音视频播控进度参数
const MEDIA_POS_KEY = 'media_positions';
const MEDIA_POS_MAX = 500;           // 最多记忆条数
const MEDIA_POS_MIN = 1;             // 低于此秒数不记录 (s)
const MEDIA_POS_END_GAP = 2;         // 距片尾小于此值视为已播完 (s)

// CSS Custom Highlight 样式梯度（按 noise 0–5 递减透明度）
export const SYN_HL_BIT = 0x100;
export const SEARCH_HL_STYLE = [[0.80, '#000'], [0.65, '#111'], [0.52, '#111'], [0.42, '#333'], [0.34, '#333'], [0.28, '#333']];
export const SEARCH_SYN_HL_STYLE = [[0.55, '#000'], [0.45, '#111'], [0.38, '#111'], [0.32, '#333'], [0.26, '#333'], [0.22, '#333']];
export const SEARCH_SYN2_HL_STYLE = [[0.38, '#000'], [0.32, '#111'], [0.27, '#111'], [0.23, '#333'], [0.19, '#333'], [0.16, '#333']];

// 模块运行态
const searchHl = [];
const CLIENT_KEY_STORAGE = '__swamp_client_key__';
const AUTH_SYNC_CHANNEL = 'swamp_auth_sync';
let _clientKey = '';
let _tokenRefreshPromise = null;
let _authSyncChannel = null;


// --- DOM、文本与存储代理 ---

export const $ = (selector) => document.querySelector(selector);
export const $$ = (selector) => document.querySelectorAll(selector);

function getSiteCore() {
    try {
        if (window.top && window.top.SiteCore) return window.top.SiteCore;
    } catch (_) { }
    return (typeof globalThis !== 'undefined' && globalThis.SiteCore) ? globalThis.SiteCore : null;
}

export function sanitizeAudioList(list) {
    const sc = getSiteCore();
    if (sc && typeof sc.sanitizeAudioList === 'function') return sc.sanitizeAudioList(list);
    return Array.isArray(list) ? list.filter(x => typeof x === 'string') : [];
}

export function createLocalStoreProxy(defaults = {}, opts = {}) {
    const sc = getSiteCore();
    if (sc && typeof sc.createStore === 'function') return sc.createStore(defaults, opts);
    return new Proxy({}, {
        get(_, key) {
            const raw = localStorage.getItem(key);
            if (raw === null) return defaults[key];
            try { return JSON.parse(raw); } catch { return raw; }
        },
        set(_, key, value) {
            localStorage.setItem(key, JSON.stringify(value));
            return true;
        },
        deleteProperty(_, key) {
            localStorage.removeItem(key);
            return true;
        }
    });
}

export function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, ch => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
}

export function encodePathSegments(path) {
    return String(path ?? '').split('/').map(seg => (
        (seg === '' || seg === '.' || seg === '..') ? seg : encodeURIComponent(seg)
    )).join('/');
}

export function toHalfwidth(str) {
    let out = '';
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        out += code === 12288 ? ' ' : (code >= 65281 && code <= 65374 ? String.fromCharCode(code - 65248) : str[i]);
    }
    return out;
}

export function hashText(str) {
    let h1 = 0x811c9dc5, h2 = 0x1b873593;
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 16777619);
        h2 = Math.imul(h2 ^ c, 0x85ebca6b) ^ (h2 >>> 15);
    }
    return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

export function makeDraggable(popupSelector, headerSelector) {
    const popup = $(popupSelector);
    const header = $(headerSelector);
    if (!popup || !header) return;

    let isDragging = false;
    let startX = 0, startY = 0, initialLeft = 0, initialTop = 0;

    const toStagePoint = (clientX, clientY) => {
        const scale = window._tpZoom || 1;
        const stage = document.getElementById('stage');
        if (stage && stage.contains(popup)) {
            const r = stage.getBoundingClientRect();
            return { x: (clientX - r.left) / scale, y: (clientY - r.top) / scale };
        }
        return { x: clientX / scale, y: clientY / scale };
    };

    header.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        isDragging = true;
        const pt = toStagePoint(e.clientX, e.clientY);
        startX = pt.x;
        startY = pt.y;
        initialLeft = popup.offsetLeft;
        initialTop = popup.offsetTop;
        popup.style.position = 'absolute';
        popup.style.margin = '0';
        popup.style.transform = 'translateX(0)';
        header.style.cursor = 'grabbing';
        e.preventDefault();
    });

    const onMove = (e) => {
        if (!isDragging) return;
        if (!document.body.contains(popup)) {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            return;
        }
        const pt = toStagePoint(e.clientX, e.clientY);
        popup.style.left = (initialLeft + (pt.x - startX)) + 'px';
        popup.style.top = (initialTop + (pt.y - startY)) + 'px';
    };

    const onUp = () => {
        if (isDragging) {
            isDragging = false;
            header.style.cursor = 'move';
        }
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
}

export function copyTextFallback(text) {
    const legacyCopy = () => {
        const active = document.activeElement;
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.readOnly = true;
        ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, text.length);
        let ok = false;
        try { ok = document.execCommand('copy'); } catch (e) { }
        document.body.removeChild(ta);
        if (active && active.focus) active.focus({ preventScroll: true });
        return ok;
    };
    if (legacyCopy()) return Promise.resolve(true);
    if (navigator.clipboard && window.isSecureContext) {
        return navigator.clipboard.writeText(text).then(() => true, () => false);
    }
    return Promise.resolve(false);
}


// --- 音视频播控进度持久化 ---

export function mediaPosKey(src) {
    let s = String(src || '').split('#')[0].split('?')[0];
    try { s = decodeURIComponent(s); } catch (e) { }
    const m = s.match(/(?:^|\/)((?:video|audio)\/.+)$/);
    return m ? m[1] : s.replace(/^(?:\.{1,2}\/|\/)+/, '');
}

export function readMediaPositions() {
    try {
        const obj = JSON.parse(localStorage.getItem(MEDIA_POS_KEY));
        return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
    } catch (e) { return {}; }
}

export function getMediaPosition(src) {
    const t = readMediaPositions()[mediaPosKey(src)];
    return (typeof t === 'number' && Number.isFinite(t) && t > 0) ? t : 0;
}

export function saveMediaPosition(el) {
    try {
        if (!el) return;
        const dur = el.duration;
        if (!Number.isFinite(dur) || dur <= 0) return;
        const key = mediaPosKey((el.dataset && el.dataset.path) || el.getAttribute('src'));
        if (!key) return;
        const t = el.currentTime;
        const map = readMediaPositions();
        delete map[key];
        if (Number.isFinite(t) && t >= MEDIA_POS_MIN && dur - t > MEDIA_POS_END_GAP) {
            map[key] = Math.round(t * 10) / 10;
        }
        const keys = Object.keys(map);
        if (keys.length > MEDIA_POS_MAX) keys.slice(0, keys.length - MEDIA_POS_MAX).forEach(k => delete map[k]);
        localStorage.setItem(MEDIA_POS_KEY, JSON.stringify(map));
    } catch (e) { }
}

export function saveMediaPositionsIn(root) {
    if (root) root.querySelectorAll('video, audio').forEach(el => saveMediaPosition(el));
}

export function resumeMediaPosition(el, src) {
    if (!el) return;
    if (el._resumePosHandler) {
        el.removeEventListener('loadedmetadata', el._resumePosHandler);
        el._resumePosHandler = null;
    }
    const saved = getMediaPosition(src);
    if (!saved) return;
    const applyPos = () => {
        try {
            if (Number.isFinite(el.duration) && el.duration > 0) {
                el.currentTime = saved > el.duration - MEDIA_POS_END_GAP ? 0 : saved;
            } else {
                el.currentTime = saved;
            }
        } catch (e) { }
    };
    if (el.readyState >= 1) {
        applyPos();
    } else {
        applyPos();
        const onMeta = () => {
            if (el._resumePosHandler === onMeta) el._resumePosHandler = null;
            applyPos();
        };
        el._resumePosHandler = onMeta;
        el.addEventListener('loadedmetadata', onMeta, { once: true });
    }
}


// --- CSS Custom Highlight 管理 ---

// 解包 Wasm packed_meta 位域：bits 0..7=noise，bits 8..9=tier
export const searchHlTier = (noise) => Math.min(((noise | 0) >> 8) & 3, 2);
export const searchHlIsSyn = (noise) => searchHlTier(noise) > 0;
export const searchHlBucket = (noise) => Math.min(Math.max((noise | 0) & 0xff, 0), SEARCH_HL_STYLE.length - 1);
export const searchHlSlot = (noise) => searchHlTier(noise) * SEARCH_HL_STYLE.length + searchHlBucket(noise);
export const searchHlNameBySlot = (slot) => {
    const tierSize = SEARCH_HL_STYLE.length;
    if (slot < tierSize) return (slot <= 0 ? 'search-exact' : `search-noise-${slot}`);
    if (slot < tierSize * 2) return `search-syn-${slot - tierSize}`;
    return `search-syn2-${slot - tierSize * 2}`;
};

export function searchHighlightSupported() {
    if (!(window.CSS && CSS.highlights && typeof Highlight !== 'undefined')) return false;
    if (!document.getElementById('search-hl-static')) {
        const st = document.createElement('style');
        const tierSize = SEARCH_HL_STYLE.length;
        st.id = 'search-hl-static';
        st.textContent = [
            ...SEARCH_HL_STYLE.map(([a, c], b) => `::highlight(${searchHlNameBySlot(b)}) { background-color: rgba(255, 235, 0, ${a}); color: ${c}; }`),
            ...SEARCH_SYN_HL_STYLE.map(([a, c], b) => `::highlight(${searchHlNameBySlot(tierSize + b)}) { background-color: rgba(56, 189, 248, ${a}); color: ${c}; }`),
            ...SEARCH_SYN2_HL_STYLE.map(([a, c], b) => `::highlight(${searchHlNameBySlot(tierSize * 2 + b)}) { background-color: rgba(56, 189, 248, ${a}); color: ${c}; }`)
        ].join('\n');
        document.head.appendChild(st);
    }
    return true;
}

export function getSearchHighlight(noise) {
    const slot = searchHlSlot(noise);
    const tier = searchHlTier(noise);
    const bucket = searchHlBucket(noise);
    if (!searchHl[slot]) {
        const h = new Highlight();
        h.priority = tier === 0 ? (100 - bucket * 10) : (tier === 1 ? (40 - bucket * 5) : (20 - bucket * 3));
        searchHl[slot] = h;
    }
    return searchHl[slot];
}

export function resetSearchHighlights() {
    searchHl.forEach(h => { if (h) h.clear(); });
}

export function publishSearchHighlights() {
    if (!(window.CSS && CSS.highlights)) return;
    searchHl.forEach((h, slot) => {
        if (h && h.size > 0) CSS.highlights.set(searchHlNameBySlot(slot), h);
        else CSS.highlights.delete(searchHlNameBySlot(slot));
    });
}


// --- 本地伴生服务 API 客户端（HttpOnly Cookie + 每会话随机 X-Swamp-Client 密钥） ---

function isValidClientKey(k) {
    return typeof k === 'string' && /^[0-9a-f]{64}$/i.test(k);
}

function readCachedClientKey() {
    if (isValidClientKey(_clientKey)) return _clientKey;
    try {
        const own = sessionStorage.getItem(CLIENT_KEY_STORAGE);
        if (isValidClientKey(own)) {
            _clientKey = own;
            return own;
        }
    } catch (_) { }
    try {
        if (window.top && window.top !== window && window.top.sessionStorage) {
            const topKey = window.top.sessionStorage.getItem(CLIENT_KEY_STORAGE);
            if (isValidClientKey(topKey)) {
                _clientKey = topKey;
                return topKey;
            }
        }
    } catch (_) { }
    return '';
}

function storeClientKey(key, broadcast = false) {
    if (!isValidClientKey(key)) return;
    _clientKey = key;
    try { sessionStorage.setItem(CLIENT_KEY_STORAGE, key); } catch (_) { }
    try {
        if (window.top && window.top !== window && window.top.sessionStorage) {
            window.top.sessionStorage.setItem(CLIENT_KEY_STORAGE, key);
        }
    } catch (_) { }
    if (broadcast && typeof BroadcastChannel !== 'undefined') {
        try {
            const bc = new BroadcastChannel(AUTH_SYNC_CHANNEL);
            bc.postMessage({ type: 'CLIENT_KEY', key });
            bc.close();
        } catch (_) { }
    }
}

function ensureAuthSyncListener() {
    if (_authSyncChannel || typeof BroadcastChannel === 'undefined') return;
    try {
        _authSyncChannel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
        _authSyncChannel.addEventListener('message', (ev) => {
            const msg = ev && ev.data;
            if (!msg || typeof msg !== 'object') return;
            if (msg.type === 'CLIENT_KEY' && isValidClientKey(msg.key)) {
                storeClientKey(msg.key, false);
            } else if (msg.type === 'REQUEST_CLIENT_KEY') {
                const k = readCachedClientKey();
                if (k) {
                    try { _authSyncChannel.postMessage({ type: 'CLIENT_KEY', key: k }); } catch (_) { }
                }
            }
        });
    } catch (_) { }
}

function requestClientKeyFromTabs(timeoutMs = 150) {
    const cached = readCachedClientKey();
    if (cached) return Promise.resolve(cached);
    if (typeof BroadcastChannel === 'undefined') return Promise.resolve('');
    ensureAuthSyncListener();
    return new Promise((resolve) => {
        let done = false;
        let bc = null;
        const finish = (k) => {
            if (done) return;
            done = true;
            clearTimeout(tid);
            if (bc) {
                try { bc.close(); } catch (_) { }
            }
            resolve(k);
        };
        const tid = setTimeout(() => finish(readCachedClientKey()), timeoutMs);
        try {
            bc = new BroadcastChannel(AUTH_SYNC_CHANNEL);
            bc.addEventListener('message', (ev) => {
                const msg = ev && ev.data;
                if (msg && msg.type === 'CLIENT_KEY' && isValidClientKey(msg.key)) {
                    storeClientKey(msg.key, false);
                    finish(msg.key);
                }
            });
            bc.postMessage({ type: 'REQUEST_CLIENT_KEY' });
        } catch (_) {
            finish('');
        }
    });
}

async function requestInteractiveSessionRefresh() {
    if (_tokenRefreshPromise) return _tokenRefreshPromise;
    _tokenRefreshPromise = (async () => {
        try {
            const res = await fetch('/__auth/refresh', {
                method: 'POST',
                credentials: 'same-origin',
                cache: 'no-store',
                headers: {
                    'Content-Type': 'application/json',
                    'X-Swamp-Client': '1'
                },
                body: '{}'
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.ok && isValidClientKey(data.clientKey)) {
                storeClientKey(data.clientKey, true);
                return data.clientKey;
            }
            return '';
        } catch (_) {
            return '';
        } finally {
            _tokenRefreshPromise = null;
        }
    })();
    return _tokenRefreshPromise;
}

export async function callLocalApi(method, endpoint, body = null, options = {}) {
    ensureAuthSyncListener();
    const upperMethod = String(method || 'GET').toUpperCase();
    const canInteractiveRefresh = (options && options.interactive !== undefined)
        ? !!options.interactive
        : (upperMethod !== 'GET' && upperMethod !== 'HEAD');

    let clientKey = readCachedClientKey();
    if (!clientKey) {
        clientKey = await requestClientKeyFromTabs();
    }
    if (!clientKey && canInteractiveRefresh) {
        clientKey = await requestInteractiveSessionRefresh();
    }
    if (!clientKey) {
        const err = new Error('本地会话已失效（服务可能已重启），请通过 Swamp 管理窗口点击 Open Site 或允许桌面续签弹窗');
        err.status = 401;
        throw err;
    }

    const doFetch = async (ck) => {
        const opts = {
            method: upperMethod,
            credentials: 'same-origin',
            cache: 'no-store',
            headers: {
                'X-Swamp-Client': ck
            }
        };
        if (options && options.signal) {
            opts.signal = options.signal;
        }
        if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body ?? {});
        }
        const res = await fetch(endpoint, opts);
        const data = await res.json().catch(() => ({}));
        return { res, data };
    };

    let { res, data } = await doFetch(clientKey);
    if (res.status === 401 && canInteractiveRefresh) {
        const refreshedKey = await requestInteractiveSessionRefresh();
        if (refreshedKey) {
            ({ res, data } = await doFetch(refreshedKey));
        }
    }

    if (!res.ok || data.ok === false) {
        const msg = res.status === 401
            ? '本地会话已失效（服务可能已重启），请通过 Swamp 管理窗口点击 Open Site 或允许桌面续签弹窗'
            : (data.error || `HTTP ${res.status}`);
        const err = new Error(msg);
        err.status = res.status;
        throw err;
    }
    return data;
}