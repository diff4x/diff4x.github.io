/**
 * book-db.js —— 只读电子书专用 IndexedDB 缓存层（BookDB v2，运行于主线程 / 阅读器 iframe）
 * 持久化电子书提取文本与书内检索结果；通过轻量 cache_meta 索引与内存热表实现零载荷扫描 LRU 淘汰。
 */

// 库名与 Schema 版本
export const BOOK_DB_NAME = 'BookDB';
export const BOOK_DB_VERSION = 2;
export const BOOK_EXTRACT_STORE = 'book_extracts';
export const BOOK_SEARCH_STORE = 'search_cache';
export const BOOK_META_STORE = 'cache_meta';
export const BOOK_SCHEMA_VER = 1;

// 存储上限与压缩阈值
export const BOOK_DB_LIMITS = {
    MAX_EXTRACT_BOOKS: 30,                       // 最多缓存提取书本数
    MAX_EXTRACT_BYTES: 32 * 1024 * 1024,         // 提取总字节上限 (压缩后, B)
    MAX_SINGLE_EXTRACT_BYTES: 12 * 1024 * 1024,  // 单本提取上限 (B)
    MAX_SEARCH_ENTRIES: 600,                     // 书内搜索总条数上限
    MAX_SEARCH_PER_BOOK: 80,                     // 单本搜索条数上限
    MAX_SEARCH_BYTES: 16 * 1024 * 1024,          // 书内搜索总字节上限 (B)
    MAX_SINGLE_SEARCH_BYTES: 512 * 1024,         // 单条搜索结果上限 (B)
    COMPRESS_THRESHOLD: 4096,                    // 启用 deflate-raw 压缩阈值 (B)
    TOUCH_THROTTLE_MS: 60 * 1000                 // 重复命中更新 lastAccess 节流 (ms)
};
const MEM_SEARCH_MAX = 48;                       // 内存热缓存条数上限
const BOOK_SYNC_CHANNEL = 'swamp_bookdb_sync';

// 内存热缓存运行态
const memSearchLRU = new Map();


// --- 内存热缓存与元数据键辅助 ---

function memGet(key) {
    if (!memSearchLRU.has(key)) return undefined;
    const val = memSearchLRU.get(key);
    memSearchLRU.delete(key);
    memSearchLRU.set(key, val);
    return val;
}

function memSet(key, val) {
    memSearchLRU.delete(key);
    memSearchLRU.set(key, val);
    if (memSearchLRU.size > MEM_SEARCH_MAX) {
        memSearchLRU.delete(memSearchLRU.keys().next().value);
    }
}

function memDeleteByBook(bookKey) {
    const prefix = bookKey + '\0';
    for (const k of Array.from(memSearchLRU.keys())) {
        if (k.startsWith(prefix)) memSearchLRU.delete(k);
    }
}

function makeExtractMetaKey(bookKey) {
    return 'e\0' + bookKey;
}

function makeSearchMetaKey(entryKey) {
    return 's\0' + entryKey;
}


// --- 键名规范化与缓存键构造 ---

function toHalfwidthLocal(str) {
    let out = '';
    const s = String(str ?? '');
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        out += c === 12288 ? ' ' : (c >= 65281 && c <= 65374 ? String.fromCharCode(c - 65248) : s[i]);
    }
    return out;
}

export function normalizeBookKey(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return '';
    let s = rawPath.split('#')[0].split('?')[0].trim();
    if (!s || /^(?:blob:|data:|javascript:)/i.test(s)) return '';
    if (/^https?:\/\//i.test(s)) {
        try {
            const u = new URL(s);
            if (typeof location !== 'undefined' && u.origin !== location.origin) return '';
            s = u.pathname;
        } catch (_) {
            return '';
        }
    }
    if (/%[0-9A-Fa-f]{2}/.test(s)) {
        try { s = decodeURIComponent(s); } catch (_) {
            try { s = decodeURI(s); } catch (__) { }
        }
    }
    s = s.replace(/\\/g, '/').replace(/^(?:\.\.\/|\.\/|\/)+/, '');
    return s;
}

export function buildBookSearchCacheKey({
    bookSig = '',
    algoVer = 1,
    synVer = '',
    keyword = '',
    noise = 5,
    useSyn = false,
    adsPlan = null
} = {}) {
    const norm = (s) => toHalfwidthLocal(s).trim().toLowerCase().replace(/\s+/g, ' ');
    if (adsPlan && Array.isArray(adsPlan.terms) && adsPlan.terms.length > 0 && adsPlan.expr) {
        const anyLike = adsPlan.terms.some(t => t && t.like);
        const synTag = anyLike ? (synVer || '1') : '0';
        const canonTerms = adsPlan.terms.map(t => [norm(t.text), Number(t.noise ?? 5), t.like ? 1 : 0]);
        return `v${algoVer}|${bookSig}|ads|s:${synTag}|p:${JSON.stringify({ t: canonTerms, e: adsPlan.expr })}`;
    }
    const normKw = norm(keyword);
    const synTag = useSyn ? (synVer || '1') : '0';
    return `v${algoVer}|${bookSig}|n:${Number(noise ?? 5)}|s:${synTag}|q:${normKw}`;
}


// --- 压缩编解码与配额判断 ---

async function encodePayload(obj, forceCompress = false) {
    const json = JSON.stringify(obj);
    const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
    const rawBytes = encoder ? encoder.encode(json) : null;
    const rawLen = rawBytes ? rawBytes.byteLength : json.length * 2;

    if (
        typeof CompressionStream === 'function' &&
        (forceCompress || rawLen >= BOOK_DB_LIMITS.COMPRESS_THRESHOLD)
    ) {
        try {
            const stream = new Blob([rawBytes || json]).stream().pipeThrough(new CompressionStream('deflate-raw'));
            const buf = await new Response(stream).arrayBuffer();
            const compressed = new Uint8Array(buf);
            if (compressed.byteLength < rawLen) {
                return { compressed: true, payload: compressed, byteSize: compressed.byteLength };
            }
        } catch (_) { }
    }
    return { compressed: false, payload: obj, byteSize: rawLen };
}

async function decodePayload(record) {
    if (!record) return null;
    if (!record.compressed) return record.payload ?? null;
    if (typeof DecompressionStream !== 'function') return null;
    try {
        const bytes = record.payload instanceof Uint8Array
            ? record.payload
            : new Uint8Array(record.payload);
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        const text = await new Response(stream).text();
        return JSON.parse(text);
    } catch (_) {
        return null;
    }
}

function isQuotaError(err) {
    if (!err) return false;
    return err.name === 'QuotaExceededError' || err.code === 22 || err.code === 1014;
}


// --- BookDB 主接口 ---

export const BookDB = {
    _db: null,
    _openPromise: null,
    _extractMeta: new Map(),
    _searchMeta: new Map(),
    _metaLoaded: false,
    _metaLoadPromise: null,
    _syncChannel: null,

    _ensureSyncChannel() {
        if (this._syncChannel || typeof BroadcastChannel === 'undefined') return;
        try {
            this._syncChannel = new BroadcastChannel(BOOK_SYNC_CHANNEL);
            this._syncChannel.addEventListener('message', (ev) => {
                const msg = ev && ev.data;
                if (!msg || typeof msg !== 'object') return;
                this._invalidateMeta();
                if (msg.type === 'DELETE_BOOK' && typeof msg.bookKey === 'string') {
                    memDeleteByBook(msg.bookKey);
                } else if (msg.type === 'CLEAR') {
                    memSearchLRU.clear();
                }
            });
        } catch (_) { }
    },

    _broadcastSync(msg) {
        this._ensureSyncChannel();
        if (!this._syncChannel) return;
        try { this._syncChannel.postMessage(msg); } catch (_) { }
    },

    _invalidateMeta() {
        this._metaLoaded = false;
        this._metaLoadPromise = null;
        this._extractMeta.clear();
        this._searchMeta.clear();
    },

    async init() {
        if (typeof indexedDB === 'undefined') return null;
        this._ensureSyncChannel();
        if (this._db) return this._db;
        if (this._openPromise) return this._openPromise;

        this._openPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(BOOK_DB_NAME, BOOK_DB_VERSION);
            req.onupgradeneeded = (e) => {
                const db = e.target.result;
                const tx = e.target.transaction;
                if (!db.objectStoreNames.contains(BOOK_EXTRACT_STORE)) {
                    const s1 = db.createObjectStore(BOOK_EXTRACT_STORE, { keyPath: 'bookKey' });
                    s1.createIndex('by_lastAccess', 'lastAccess', { unique: false });
                }
                if (!db.objectStoreNames.contains(BOOK_SEARCH_STORE)) {
                    const s2 = db.createObjectStore(BOOK_SEARCH_STORE, { keyPath: 'entryKey' });
                    s2.createIndex('by_book', 'bookKey', { unique: false });
                    s2.createIndex('by_lastAccess', 'lastAccess', { unique: false });
                }
                let metaStore;
                if (!db.objectStoreNames.contains(BOOK_META_STORE)) {
                    metaStore = db.createObjectStore(BOOK_META_STORE, { keyPath: 'metaKey' });
                    metaStore.createIndex('by_scope', 'scope', { unique: false });
                    metaStore.createIndex('by_book', 'bookKey', { unique: false });
                } else {
                    metaStore = tx.objectStore(BOOK_META_STORE);
                }

                // v1 -> v2 无损迁移既有主表记录的轻量元数据至 cache_meta
                if (e.oldVersion > 0 && e.oldVersion < 2 && tx) {
                    const extCur = tx.objectStore(BOOK_EXTRACT_STORE).openCursor();
                    extCur.onsuccess = () => {
                        const cur = extCur.result;
                        if (cur) {
                            const v = cur.value;
                            if (v && typeof v.bookKey === 'string') {
                                metaStore.put({
                                    metaKey: makeExtractMetaKey(v.bookKey),
                                    scope: 'extract',
                                    itemKey: v.bookKey,
                                    bookKey: v.bookKey,
                                    byteSize: v.byteSize || 0,
                                    lastAccess: v.lastAccess || 0
                                });
                            }
                            cur.continue();
                        }
                    };
                    const schCur = tx.objectStore(BOOK_SEARCH_STORE).openCursor();
                    schCur.onsuccess = () => {
                        const cur = schCur.result;
                        if (cur) {
                            const v = cur.value;
                            if (v && typeof v.entryKey === 'string' && typeof v.bookKey === 'string') {
                                metaStore.put({
                                    metaKey: makeSearchMetaKey(v.entryKey),
                                    scope: 'search',
                                    itemKey: v.entryKey,
                                    bookKey: v.bookKey,
                                    byteSize: v.byteSize || 0,
                                    lastAccess: v.lastAccess || 0
                                });
                            }
                            cur.continue();
                        }
                    };
                }
            };
            req.onsuccess = (e) => {
                const db = e.target.result;
                this._db = db;
                this._openPromise = null;
                this._invalidateMeta();
                db.onversionchange = () => {
                    try { db.close(); } catch (_) { }
                    if (this._db === db) {
                        this._db = null;
                        this._invalidateMeta();
                    }
                };
                db.onclose = () => {
                    if (this._db === db) {
                        this._db = null;
                        this._invalidateMeta();
                    }
                };
                resolve(db);
            };
            req.onerror = () => {
                this._openPromise = null;
                reject(req.error);
            };
        });

        try {
            return await this._openPromise;
        } catch (err) {
            console.warn('[BookDB] 打开失败，降级为纯内存模式:', err);
            return null;
        }
    },

    close() {
        if (this._db) {
            try { this._db.close(); } catch (_) { }
            this._db = null;
        }
        this._openPromise = null;
        this._invalidateMeta();
        memSearchLRU.clear();
        if (this._syncChannel) {
            try { this._syncChannel.close(); } catch (_) { }
            this._syncChannel = null;
        }
    },

    async _ensureMetaLoaded(db) {
        if (!db) return false;
        if (this._metaLoaded) return true;
        if (this._metaLoadPromise) return this._metaLoadPromise;

        this._metaLoadPromise = (async () => {
            const rows = await new Promise((resolve) => {
                const tx = db.transaction(BOOK_META_STORE, 'readonly');
                const req = tx.objectStore(BOOK_META_STORE).getAll();
                req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                req.onerror = () => resolve([]);
            });

            if (rows.length === 0) {
                const mainCount = await new Promise((resolve) => {
                    const tx = db.transaction([BOOK_EXTRACT_STORE, BOOK_SEARCH_STORE], 'readonly');
                    let c1 = 0, c2 = 0;
                    const r1 = tx.objectStore(BOOK_EXTRACT_STORE).count();
                    r1.onsuccess = () => { c1 = r1.result || 0; };
                    const r2 = tx.objectStore(BOOK_SEARCH_STORE).count();
                    r2.onsuccess = () => { c2 = r2.result || 0; };
                    tx.oncomplete = () => resolve(c1 + c2);
                    tx.onerror = tx.onabort = () => resolve(0);
                });
                if (mainCount > 0) {
                    await this._rebuildMetaFromMainStores(db);
                    return this._metaLoaded;
                }
            }

            this._extractMeta.clear();
            this._searchMeta.clear();
            for (const row of rows) {
                if (!row || typeof row.itemKey !== 'string') continue;
                if (row.scope === 'extract') {
                    this._extractMeta.set(row.itemKey, {
                        bookKey: row.bookKey || row.itemKey,
                        byteSize: row.byteSize || 0,
                        lastAccess: row.lastAccess || 0
                    });
                } else if (row.scope === 'search') {
                    this._searchMeta.set(row.itemKey, {
                        entryKey: row.itemKey,
                        bookKey: row.bookKey || '',
                        byteSize: row.byteSize || 0,
                        lastAccess: row.lastAccess || 0
                    });
                }
            }
            this._metaLoaded = true;
            return true;
        })().finally(() => {
            this._metaLoadPromise = null;
        });

        return this._metaLoadPromise;
    },

    async _rebuildMetaFromMainStores(db) {
        const extRows = [];
        const schRows = [];
        await new Promise((resolve) => {
            const tx = db.transaction([BOOK_EXTRACT_STORE, BOOK_SEARCH_STORE], 'readonly');
            const c1 = tx.objectStore(BOOK_EXTRACT_STORE).openCursor();
            c1.onsuccess = () => {
                const cur = c1.result;
                if (cur) {
                    const v = cur.value;
                    if (v && typeof v.bookKey === 'string') {
                        extRows.push({
                            bookKey: v.bookKey,
                            byteSize: v.byteSize || 0,
                            lastAccess: v.lastAccess || 0
                        });
                    }
                    cur.continue();
                }
            };
            const c2 = tx.objectStore(BOOK_SEARCH_STORE).openCursor();
            c2.onsuccess = () => {
                const cur = c2.result;
                if (cur) {
                    const v = cur.value;
                    if (v && typeof v.entryKey === 'string' && typeof v.bookKey === 'string') {
                        schRows.push({
                            entryKey: v.entryKey,
                            bookKey: v.bookKey,
                            byteSize: v.byteSize || 0,
                            lastAccess: v.lastAccess || 0
                        });
                    }
                    cur.continue();
                }
            };
            tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
        });

        await new Promise((resolve) => {
            const tx = db.transaction(BOOK_META_STORE, 'readwrite');
            const ms = tx.objectStore(BOOK_META_STORE);
            ms.clear();
            for (const r of extRows) {
                ms.put({
                    metaKey: makeExtractMetaKey(r.bookKey),
                    scope: 'extract',
                    itemKey: r.bookKey,
                    bookKey: r.bookKey,
                    byteSize: r.byteSize,
                    lastAccess: r.lastAccess
                });
            }
            for (const r of schRows) {
                ms.put({
                    metaKey: makeSearchMetaKey(r.entryKey),
                    scope: 'search',
                    itemKey: r.entryKey,
                    bookKey: r.bookKey,
                    byteSize: r.byteSize,
                    lastAccess: r.lastAccess
                });
            }
            tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
        });

        this._extractMeta.clear();
        for (const r of extRows) this._extractMeta.set(r.bookKey, r);
        this._searchMeta.clear();
        for (const r of schRows) this._searchMeta.set(r.entryKey, r);
        this._metaLoaded = true;
    },

    // --- 书籍提取缓存 ---
    async getExtract(rawBookKey) {
        const bookKey = normalizeBookKey(rawBookKey);
        if (!bookKey) return null;
        try {
            const db = await this.init();
            if (!db) return null;
            const rec = await new Promise((resolve) => {
                const tx = db.transaction(BOOK_EXTRACT_STORE, 'readonly');
                const req = tx.objectStore(BOOK_EXTRACT_STORE).get(bookKey);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            });
            if (!rec || rec.v !== BOOK_SCHEMA_VER) return null;
            const data = await decodePayload(rec);
            if (!data) return null;

            const now = Date.now();
            const metaEntry = this._extractMeta.get(bookKey);
            const lastAccess = (metaEntry ? metaEntry.lastAccess : rec.lastAccess) || 0;
            if (now - lastAccess >= BOOK_DB_LIMITS.TOUCH_THROTTLE_MS) {
                this._touchMeta('extract', bookKey, bookKey, rec.byteSize || 0, now);
            }
            return data;
        } catch (_) {
            return null;
        }
    },

    async putExtract(rawBookKey, kind, dataObj, meta = {}) {
        const bookKey = normalizeBookKey(rawBookKey);
        if (!bookKey || !dataObj) return false;
        try {
            const db = await this.init();
            if (!db) return false;
            const encoded = await encodePayload(dataObj, true);
            if (encoded.byteSize > BOOK_DB_LIMITS.MAX_SINGLE_EXTRACT_BYTES) {
                console.warn(`[BookDB] 跳过超大提取缓存 (${(encoded.byteSize / 1048576).toFixed(1)}MB): ${bookKey}`);
                return false;
            }
            const now = Date.now();
            const record = {
                bookKey,
                kind: kind || 'pdf',
                v: BOOK_SCHEMA_VER,
                meta,
                compressed: encoded.compressed,
                payload: encoded.payload,
                byteSize: encoded.byteSize,
                createdAt: now,
                lastAccess: now
            };
            const metaRecord = {
                metaKey: makeExtractMetaKey(bookKey),
                scope: 'extract',
                itemKey: bookKey,
                bookKey,
                byteSize: encoded.byteSize,
                lastAccess: now
            };

            const writeOnce = () => new Promise((resolve, reject) => {
                const tx = db.transaction([BOOK_EXTRACT_STORE, BOOK_META_STORE], 'readwrite');
                tx.objectStore(BOOK_EXTRACT_STORE).put(record);
                tx.objectStore(BOOK_META_STORE).put(metaRecord);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => reject(tx.error);
                tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
            });

            try {
                await writeOnce();
            } catch (err) {
                if (isQuotaError(err)) {
                    await this._emergencyEvict();
                    await writeOnce();
                } else {
                    throw err;
                }
            }
            if (this._metaLoaded) {
                this._extractMeta.set(bookKey, { bookKey, byteSize: encoded.byteSize, lastAccess: now });
            }
            this._broadcastSync({ type: 'MUTATE' });
            await this.evictExtracts(bookKey);
            return true;
        } catch (err) {
            console.warn('[BookDB] 写入提取缓存失败:', err);
            return false;
        }
    },

    async evictExtracts(protectBookKey = '') {
        try {
            const db = await this.init();
            if (!db) return 0;
            await this._ensureMetaLoaded(db);

            let totalCount = this._extractMeta.size;
            let totalBytes = 0;
            for (const r of this._extractMeta.values()) totalBytes += r.byteSize;
            if (totalCount <= BOOK_DB_LIMITS.MAX_EXTRACT_BOOKS && totalBytes <= BOOK_DB_LIMITS.MAX_EXTRACT_BYTES) {
                return 0;
            }

            const rows = Array.from(this._extractMeta.values()).sort((a, b) => a.lastAccess - b.lastAccess);
            const victims = [];
            for (const row of rows) {
                if (totalCount <= BOOK_DB_LIMITS.MAX_EXTRACT_BOOKS && totalBytes <= BOOK_DB_LIMITS.MAX_EXTRACT_BYTES) {
                    break;
                }
                if (row.bookKey === protectBookKey) continue;
                victims.push(row.bookKey);
                totalCount--;
                totalBytes -= row.byteSize;
            }
            if (victims.length === 0) return 0;

            await new Promise((resolve) => {
                const tx = db.transaction([BOOK_EXTRACT_STORE, BOOK_META_STORE], 'readwrite');
                const extStore = tx.objectStore(BOOK_EXTRACT_STORE);
                const metaStore = tx.objectStore(BOOK_META_STORE);
                for (const k of victims) {
                    extStore.delete(k);
                    metaStore.delete(makeExtractMetaKey(k));
                    this._extractMeta.delete(k);
                }
                tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
            });
            this._broadcastSync({ type: 'MUTATE' });
            return victims.length;
        } catch (_) {
            return 0;
        }
    },

    // --- 书内搜索缓存 ---
    async getSearch(rawBookKey, queryKey) {
        const bookKey = normalizeBookKey(rawBookKey);
        if (!bookKey || !queryKey) return null;
        const entryKey = `${bookKey}\0${queryKey}`;

        const memHit = memGet(entryKey);
        if (memHit !== undefined) return memHit;

        try {
            const db = await this.init();
            if (!db) return null;
            const rec = await new Promise((resolve) => {
                const tx = db.transaction(BOOK_SEARCH_STORE, 'readonly');
                const req = tx.objectStore(BOOK_SEARCH_STORE).get(entryKey);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            });
            if (!rec || rec.v !== BOOK_SCHEMA_VER) return null;
            const data = await decodePayload(rec);
            if (!data) return null;

            memSet(entryKey, data);
            const now = Date.now();
            const metaEntry = this._searchMeta.get(entryKey);
            const lastAccess = (metaEntry ? metaEntry.lastAccess : rec.lastAccess) || 0;
            if (now - lastAccess >= BOOK_DB_LIMITS.TOUCH_THROTTLE_MS) {
                this._touchMeta('search', entryKey, bookKey, rec.byteSize || 0, now);
            }
            return data;
        } catch (_) {
            return null;
        }
    },

    async putSearch(rawBookKey, queryKey, kind, dataObj) {
        const bookKey = normalizeBookKey(rawBookKey);
        if (!bookKey || !queryKey || !dataObj) return false;
        const entryKey = `${bookKey}\0${queryKey}`;
        memSet(entryKey, dataObj);

        try {
            const db = await this.init();
            if (!db) return false;
            const encoded = await encodePayload(dataObj, false);
            if (encoded.byteSize > BOOK_DB_LIMITS.MAX_SINGLE_SEARCH_BYTES) return false;

            const now = Date.now();
            const record = {
                entryKey,
                bookKey,
                kind: kind || 'txt',
                v: BOOK_SCHEMA_VER,
                compressed: encoded.compressed,
                payload: encoded.payload,
                byteSize: encoded.byteSize,
                createdAt: now,
                lastAccess: now
            };
            const metaRecord = {
                metaKey: makeSearchMetaKey(entryKey),
                scope: 'search',
                itemKey: entryKey,
                bookKey,
                byteSize: encoded.byteSize,
                lastAccess: now
            };

            const writeOnce = () => new Promise((resolve, reject) => {
                const tx = db.transaction([BOOK_SEARCH_STORE, BOOK_META_STORE], 'readwrite');
                tx.objectStore(BOOK_SEARCH_STORE).put(record);
                tx.objectStore(BOOK_META_STORE).put(metaRecord);
                tx.oncomplete = () => resolve(true);
                tx.onerror = () => reject(tx.error);
                tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
            });

            try {
                await writeOnce();
            } catch (err) {
                if (isQuotaError(err)) {
                    await this._emergencyEvict();
                    await writeOnce();
                } else {
                    throw err;
                }
            }
            if (this._metaLoaded) {
                this._searchMeta.set(entryKey, { entryKey, bookKey, byteSize: encoded.byteSize, lastAccess: now });
            }
            this._broadcastSync({ type: 'MUTATE' });
            await this.evictSearchCache(bookKey, entryKey);
            return true;
        } catch (err) {
            console.warn('[BookDB] 写入搜索缓存失败:', err);
            return false;
        }
    },

    async evictSearchCache(bookKey = '', protectEntryKey = '') {
        try {
            const db = await this.init();
            if (!db) return 0;
            await this._ensureMetaLoaded(db);

            let totalCount = this._searchMeta.size;
            let totalBytes = 0;
            let bookCount = 0;
            for (const r of this._searchMeta.values()) {
                totalBytes += r.byteSize;
                if (bookKey && r.bookKey === bookKey) bookCount++;
            }
            if (
                totalCount <= BOOK_DB_LIMITS.MAX_SEARCH_ENTRIES &&
                totalBytes <= BOOK_DB_LIMITS.MAX_SEARCH_BYTES &&
                (!bookKey || bookCount <= BOOK_DB_LIMITS.MAX_SEARCH_PER_BOOK)
            ) {
                return 0;
            }

            const rows = Array.from(this._searchMeta.values()).sort((a, b) => a.lastAccess - b.lastAccess);
            const victims = new Set();

            if (bookKey && bookCount > BOOK_DB_LIMITS.MAX_SEARCH_PER_BOOK) {
                for (const row of rows) {
                    if (bookCount <= BOOK_DB_LIMITS.MAX_SEARCH_PER_BOOK) break;
                    if (row.bookKey !== bookKey || row.entryKey === protectEntryKey) continue;
                    victims.add(row.entryKey);
                    bookCount--;
                    totalCount--;
                    totalBytes -= row.byteSize;
                }
            }

            for (const row of rows) {
                if (totalCount <= BOOK_DB_LIMITS.MAX_SEARCH_ENTRIES && totalBytes <= BOOK_DB_LIMITS.MAX_SEARCH_BYTES) {
                    break;
                }
                if (victims.has(row.entryKey) || row.entryKey === protectEntryKey) continue;
                victims.add(row.entryKey);
                totalCount--;
                totalBytes -= row.byteSize;
            }

            if (victims.size === 0) return 0;

            await new Promise((resolve) => {
                const tx = db.transaction([BOOK_SEARCH_STORE, BOOK_META_STORE], 'readwrite');
                const schStore = tx.objectStore(BOOK_SEARCH_STORE);
                const metaStore = tx.objectStore(BOOK_META_STORE);
                for (const k of victims) {
                    schStore.delete(k);
                    metaStore.delete(makeSearchMetaKey(k));
                    this._searchMeta.delete(k);
                    memSearchLRU.delete(k);
                }
                tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
            });
            this._broadcastSync({ type: 'MUTATE' });
            return victims.size;
        } catch (_) {
            return 0;
        }
    },

    // --- 删除书籍清理与内部维护 ---
    async deleteBook(rawBookKey) {
        const bookKey = normalizeBookKey(rawBookKey);
        if (!bookKey) return { deletedExtract: false, deletedSearches: 0 };
        memDeleteByBook(bookKey);

        try {
            const db = await this.init();
            if (!db) return { deletedExtract: false, deletedSearches: 0 };

            let deletedExtract = false;
            let deletedSearches = 0;

            await new Promise((resolve) => {
                const tx = db.transaction([BOOK_EXTRACT_STORE, BOOK_SEARCH_STORE, BOOK_META_STORE], 'readwrite');
                const extStore = tx.objectStore(BOOK_EXTRACT_STORE);
                const schStore = tx.objectStore(BOOK_SEARCH_STORE);
                const metaStore = tx.objectStore(BOOK_META_STORE);

                const checkExt = extStore.getKey(bookKey);
                checkExt.onsuccess = () => {
                    if (checkExt.result !== undefined) {
                        deletedExtract = true;
                        extStore.delete(bookKey);
                    }
                };

                const idx = schStore.index('by_book');
                const range = IDBKeyRange.only(bookKey);
                const curReq = idx.openKeyCursor(range);
                curReq.onsuccess = () => {
                    const cur = curReq.result;
                    if (cur) {
                        schStore.delete(cur.primaryKey);
                        deletedSearches++;
                        cur.continue();
                    }
                };

                const metaIdx = metaStore.index('by_book');
                const metaCurReq = metaIdx.openKeyCursor(range);
                metaCurReq.onsuccess = () => {
                    const cur = metaCurReq.result;
                    if (cur) {
                        metaStore.delete(cur.primaryKey);
                        cur.continue();
                    }
                };

                tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
            });

            if (this._metaLoaded) {
                this._extractMeta.delete(bookKey);
                for (const [ek, v] of Array.from(this._searchMeta.entries())) {
                    if (v.bookKey === bookKey) this._searchMeta.delete(ek);
                }
            }
            this._broadcastSync({ type: 'DELETE_BOOK', bookKey });
            return { deletedExtract, deletedSearches };
        } catch (_) {
            return { deletedExtract: false, deletedSearches: 0 };
        }
    },

    async getAllBookKeys() {
        try {
            const db = await this.init();
            if (!db) return [];
            await this._ensureMetaLoaded(db);
            const keys = new Set();
            for (const k of this._extractMeta.keys()) keys.add(k);
            for (const v of this._searchMeta.values()) {
                if (v.bookKey) keys.add(v.bookKey);
            }
            return Array.from(keys);
        } catch (_) {
            return [];
        }
    },

    async pruneDeletedBooks(validBookKeysSet) {
        if (!(validBookKeysSet instanceof Set)) return [];
        const storedKeys = await this.getAllBookKeys();
        if (storedKeys.length === 0) return [];
        const removed = [];
        for (const key of storedKeys) {
            if (!validBookKeysSet.has(key)) {
                const res = await this.deleteBook(key);
                if (res.deletedExtract || res.deletedSearches > 0) {
                    removed.push({ bookKey: key, ...res });
                }
            }
        }
        return removed;
    },

    _touchMeta(scope, itemKey, bookKey, byteSize, now) {
        if (this._metaLoaded) {
            if (scope === 'extract') {
                this._extractMeta.set(itemKey, { bookKey, byteSize, lastAccess: now });
            } else {
                this._searchMeta.set(itemKey, { entryKey: itemKey, bookKey, byteSize, lastAccess: now });
            }
        }
        const metaKey = scope === 'extract' ? makeExtractMetaKey(itemKey) : makeSearchMetaKey(itemKey);
        this.init().then((db) => {
            if (!db) return;
            const tx = db.transaction(BOOK_META_STORE, 'readwrite');
            tx.objectStore(BOOK_META_STORE).put({
                metaKey,
                scope,
                itemKey,
                bookKey,
                byteSize,
                lastAccess: now
            });
        }).catch(() => { });
    },

    async _emergencyEvict() {
        try {
            const db = await this.init();
            if (!db) return;
            await this._ensureMetaLoaded(db);

            const trimByMeta = async (storeName, scope, metaMap) => {
                if (metaMap && metaMap.size > 0) {
                    const rows = Array.from(metaMap.entries()).sort(
                        (a, b) => (a[1].lastAccess || 0) - (b[1].lastAccess || 0)
                    );
                    const cut = Math.ceil(rows.length / 2);
                    const victims = rows.slice(0, cut).map(([k]) => k);
                    await new Promise((resolve) => {
                        const tx = db.transaction([storeName, BOOK_META_STORE], 'readwrite');
                        const os = tx.objectStore(storeName);
                        const ms = tx.objectStore(BOOK_META_STORE);
                        for (const k of victims) {
                            os.delete(k);
                            ms.delete(scope === 'extract' ? makeExtractMetaKey(k) : makeSearchMetaKey(k));
                        }
                        tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
                    });
                    return;
                }
                await new Promise((resolve) => {
                    const tx = db.transaction([storeName, BOOK_META_STORE], 'readwrite');
                    const os = tx.objectStore(storeName);
                    const ms = tx.objectStore(BOOK_META_STORE);
                    const idx = os.index('by_lastAccess');
                    const keys = [];
                    const req = idx.openKeyCursor(null, 'next');
                    req.onsuccess = () => {
                        const cur = req.result;
                        if (cur) {
                            keys.push(cur.primaryKey);
                            cur.continue();
                        } else {
                            const cut = Math.ceil(keys.length / 2);
                            for (let i = 0; i < cut; i++) {
                                os.delete(keys[i]);
                                ms.delete(scope === 'extract' ? makeExtractMetaKey(keys[i]) : makeSearchMetaKey(keys[i]));
                            }
                        }
                    };
                    tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
                });
            };

            await trimByMeta(BOOK_SEARCH_STORE, 'search', this._searchMeta);
            await trimByMeta(BOOK_EXTRACT_STORE, 'extract', this._extractMeta);
            this._invalidateMeta();
            memSearchLRU.clear();
            this._broadcastSync({ type: 'CLEAR' });
        } catch (_) { }
    }
};
