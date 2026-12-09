/**
 * worker.js —— 后台检索工作线程（Web Worker）
 * 托管 Wasm 全文/评论索引、近义词展开、8 ms 自适应抢占式扫描与摘要提取。
 */
import init, * as wasm from '../wasm/compute_intensive_task_processor.min.js';

// Wasm 导出绑定
const {
    build_and_set_data, doc_count, bloom_might_match,
    prepare_search, scan_prepared_range,
    prepare_ads_search, scan_prepared_ads_range,
    set_comments, comment_doc_count, prepare_comment_search, scan_prepared_comments_range,
    get_snippets, get_snippets_ads
} = wasm;

// 抢占式时间片调度参数
const SLICE_MS = 8;        // 单时间片预算 (ms)
const MIN_SLICE = 16;      // 单片最少文档数
const MAX_SLICE = 4096;    // 单片最多文档数

// 引擎与索引运行态
let wasmReady = false;
let synReady = false;
let synMod = null;
let dataReady = false;
let dataGen = 0;
let commentGen = 0;

// 调度与消息队列状态
let messageQueue = [];
let pendingSearch = null;
let lastSavedKw = "";
let latestToken = 0;
let latestCommentSeq = 0;
let sliceDocs = 256;
let commentSliceDocs = 128;
const yieldWaiters = [];
const yieldChan = new MessageChannel();


// --- 协作让步与排序 ---

const yieldToQueue = () => new Promise(resolve => {
    yieldWaiters.push(resolve);
    yieldChan.port2.postMessage(0);
});

function bumpToken(t) {
    if (typeof t === 'number' && t > latestToken) latestToken = t;
}

function compareResults(a, b) {
    return (b.score - a.score)
        || (b.count - a.count)
        || (a.title < b.title ? -1 : a.title > b.title ? 1 : 0);
}

function compareCommentHits(a, b) {
    const sa = typeof a.score === 'number' ? a.score : 0;
    const sb = typeof b.score === 'number' ? b.score : 0;
    return (sb - sa)
        || (b.count - a.count)
        || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}


// --- 规范化与近义词展开 ---

function toHalfwidth(str) {
    let out = "";
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code === 0x3000) out += " ";
        else if (code >= 0xFF01 && code <= 0xFF5E) out += String.fromCharCode(code - 0xFEE0);
        else out += str.charAt(i);
    }
    return out;
}

function expandTermSpecs(rawText, useSyn, opts = {}) {
    const str = toHalfwidth(String(rawText || ""));
    const clean = str.replace(/\s+/g, "");
    if (!clean) return [];
    const specs = [{ text: clean, weight: 100, tier: 0 }];
    if (useSyn && synReady && synMod && typeof synMod.expandQuery === 'function') {
        const skipBloom = !!(opts && opts.skipCorpusFilter);
        const existsInCorpus = (!skipBloom && dataReady)
            ? (w) => !!bloom_might_match(w)
            : null;
        const res = synMod.expandQuery(str, {
            existsInCorpus,
            cacheTag: skipBloom ? 'raw' : ((dataReady ? dataGen : 0) + ':' + commentGen)
        });
        if (Array.isArray(res.items) && res.items.length > 0) {
            for (let i = 0; i < res.items.length; i++) specs.push(res.items[i]);
        } else if (Array.isArray(res.variants) && res.variants.length > 0) {
            for (let i = 0; i < res.variants.length; i++) {
                specs.push({ text: res.variants[i], weight: 65, maxNoise: 0, tier: 1 });
            }
        }
    }
    return specs;
}

function resolvePayloadTermSpecs(payload) {
    if (payload.synonymsEnabled !== undefined) {
        return expandTermSpecs(payload.keyword, !!payload.synonymsEnabled);
    }
    if (Array.isArray(payload.searchKeywords) && payload.searchKeywords.length > 0) {
        return payload.searchKeywords;
    }
    return expandTermSpecs(payload.keyword, false);
}

function resolveAdsTerms(rawTerms) {
    if (!Array.isArray(rawTerms)) return [];
    return rawTerms.map(t => {
        if (!t) return null;
        const noise = t.noise !== undefined ? t.noise : 5;
        if (typeof t.text === 'string' && (!Array.isArray(t.keywords) || t.keywords.length === 0)) {
            return {
                text: t.text,
                like: !!t.like,
                noise,
                keywords: expandTermSpecs(t.text, !!t.like)
            };
        }
        return {
            text: typeof t.text === 'string' ? t.text : '',
            like: !!t.like,
            noise,
            keywords: Array.isArray(t.keywords) ? t.keywords : []
        };
    }).filter(t => t && t.keywords.length > 0);
}


// --- 组合搜索摘要提取 ---

function getAdsSnippets(payload) {
    const maxBody = payload.maxBody !== undefined ? payload.maxBody : 40;
    const maxComments = payload.maxComments !== undefined ? payload.maxComments : 30;
    const resolved = resolveAdsTerms(payload.adsTerms);
    const terms = resolved.map(t => ({ noise: t.noise, keywords: t.keywords }));
    if (terms.length === 0) return null;
    try {
        return get_snippets_ads(payload.path, terms, maxBody, maxComments);
    } catch (err) {
        console.error("[Worker] get_snippets_ads 调用失败:", err);
        return null;
    }
}


// --- 抢占式检索执行 ---

async function scanAll(token, prepare, scan, getGen = () => dataGen) {
    for (; ;) {
        const gen = getGen();
        if (token !== latestToken) return null;
        if (typeof prepare === 'function' && !prepare()) {
            return [];
        }
        const total = doc_count();
        const results = [];
        let restart = false;

        for (let from = 0; from < total;) {
            if (token !== latestToken) return null;
            if (gen !== getGen()) {
                restart = true;
                break;
            }

            const to = Math.min(total, from + sliceDocs);
            const t0 = performance.now();
            const part = scan(from, to);
            const dt = performance.now() - t0;
            for (let i = 0; i < part.length; i++) results.push(part[i]);
            from = to;

            const ratio = Math.min(2, Math.max(0.5, SLICE_MS / Math.max(dt, 0.5)));
            sliceDocs = Math.min(MAX_SLICE, Math.max(MIN_SLICE, Math.round(sliceDocs * ratio)));

            if (from < total) await yieldToQueue();
        }
        if (restart || gen !== getGen()) continue;
        if (token !== latestToken) return null;

        results.sort(compareResults);
        return results;
    }
}

async function runCommentSearch(token, searchKeywords, noise) {
    if (token !== undefined && token !== latestToken) return { status: 'aborted' };
    const mySeq = ++latestCommentSeq;

    for (; ;) {
        const gen = commentGen;
        if (token !== undefined && token !== latestToken) return { status: 'aborted' };
        if (mySeq !== latestCommentSeq) return { status: 'preempted' };
        if (!prepare_comment_search(searchKeywords, noise)) {
            return { status: 'ok', hits: [] };
        }
        const total = comment_doc_count();
        const hits = [];
        let restart = false;

        for (let from = 0; from < total;) {
            if (token !== undefined && token !== latestToken) return { status: 'aborted' };
            if (mySeq !== latestCommentSeq) return { status: 'preempted' };
            if (gen !== commentGen) {
                restart = true;
                break;
            }

            const to = Math.min(total, from + commentSliceDocs);
            const t0 = performance.now();
            const part = scan_prepared_comments_range(from, to);
            const dt = performance.now() - t0;
            for (let i = 0; i < part.length; i++) hits.push(part[i]);
            from = to;

            const ratio = Math.min(2, Math.max(0.5, SLICE_MS / Math.max(dt, 0.5)));
            commentSliceDocs = Math.min(MAX_SLICE, Math.max(MIN_SLICE, Math.round(commentSliceDocs * ratio)));

            if (from < total) await yieldToQueue();
        }
        if (token !== undefined && token !== latestToken) return { status: 'aborted' };
        if (mySeq !== latestCommentSeq) return { status: 'preempted' };
        if (restart || gen !== commentGen) continue;

        hits.sort(compareCommentHits);
        return { status: 'ok', hits };
    }
}

async function runSearch(payload) {
    if (payload.ads) return runAdsSearch(payload);

    const kw = payload.keyword;
    const token = payload.token;
    const noise = payload.noise !== undefined ? payload.noise : 5;
    const useSyn = payload.synonymsEnabled !== undefined ? !!payload.synonymsEnabled : false;
    const termSpecs = resolvePayloadTermSpecs(payload);
    const searchKeywords = termSpecs;
    const synApplied = !useSyn || synReady;

    const results = await scanAll(
        token,
        () => !!prepare_search(searchKeywords, noise),
        (from, to) => scan_prepared_range(from, to)
    );
    if (results === null) return;

    let commentHits;
    try {
        const ch = await runCommentSearch(token, searchKeywords, noise);
        if (ch.status === 'aborted') return;
        if (ch.status === 'ok') commentHits = ch.hits;
    } catch (err) {
        console.error("[Worker] 评论搜索失败:", err);
    }
    if (token !== latestToken) return;

    self.postMessage({
        type: 'SEARCH_RESULTS',
        results,
        keyword: kw,
        token,
        ns: payload.ns || '',
        commentHits,
        termSpecs,
        synApplied
    });
}

async function runAdsSearch(payload) {
    const kw = payload.keyword;
    const token = payload.token;
    const rawPlan = payload.plan || { terms: [], expr: null };
    const resolvedTerms = resolveAdsTerms(rawPlan.terms);
    const synApplied = resolvedTerms.every(t => !t.like) || synReady;
    const wasmPlan = {
        terms: resolvedTerms.map(t => ({ noise: t.noise, keywords: t.keywords })),
        expr: rawPlan.expr
    };

    const results = await scanAll(
        token,
        () => !!prepare_ads_search(wasmPlan),
        (from, to) => scan_prepared_ads_range(from, to),
        () => dataGen + ':' + commentGen
    );
    if (results === null) return;

    self.postMessage({
        type: 'SEARCH_RESULTS',
        results,
        keyword: kw,
        token,
        ns: payload.ns || '',
        adsTermSpecs: resolvedTerms,
        synApplied
    });
}

function startSearch(payload) {
    runSearch(payload).catch(err => console.error("[Worker] 搜索失败:", err));
}

function flushPendingSearch() {
    if (!pendingSearch) return;
    const p = pendingSearch;
    pendingSearch = null;
    startSearch(p);
}


// --- 词库加载与消息路由 ---

async function loadSynonymsInWorker() {
    try {
        const mod = await import('./synonyms.js');
        synMod = mod;
        synReady = true;
        const idx = mod.synonymIndex || {};
        self.postMessage({
            type: 'SYNONYMS_READY',
            payload: {
                version: idx.version || '',
                sig: idx.sig || '',
                groups: Array.isArray(idx.groups) ? idx.groups : [],
                stats: idx.stats || null
            }
        });
    } catch (err) {
        console.error("[Worker] synonyms.js 加载失败，近义搜索将保持停用状态:", err);
    }
}

async function initWorker() {
    loadSynonymsInWorker();
    try {
        await init();
        wasmReady = true;

        const queue = messageQueue;
        messageQueue = [];
        for (const msg of queue) {
            processMessage(msg);
        }
    } catch (err) {
        console.error("[Worker] 初始化 Wasm 失败:", err);
        self.postMessage({
            type: 'ENGINE_ERROR',
            error: '搜索引擎 Wasm 初始化失败: ' + (err && err.message ? err.message : String(err))
        });
    }
}

function processMessage(data) {
    const { type, payload } = data;

    switch (type) {
        case 'BUILD_DATA': {
            const { liteData, fatData, shadowData, isOffline } = payload;
            try {
                const { data: slim, fp } = build_and_set_data(liteData, fatData, shadowData, isOffline);

                dataGen++;
                dataReady = true;
                if (synMod && typeof synMod.clearSynonymCache === 'function') {
                    synMod.clearSynonymCache();
                }

                self.postMessage({ type: 'DATA_READY', payload: { data: slim, fp } });
                flushPendingSearch();
            } catch (err) {
                console.error("[Worker] 数据编译打包失败:", err);
                self.postMessage({
                    type: 'ENGINE_ERROR',
                    error: '搜索索引构建失败: ' + (err && err.message ? err.message : String(err))
                });
            }
            break;
        }

        case 'SEARCH':
        case 'SEARCH_ADS': {
            const job = type === 'SEARCH_ADS'
                ? Object.assign({}, payload, { ads: true })
                : payload;
            if (!dataReady) {
                pendingSearch = job;
                break;
            }
            startSearch(job);
            break;
        }

        case 'CANCEL':
            break;

        case 'SET_COMMENTS': {
            const docs = Array.isArray(payload) ? payload : [];
            set_comments(docs.map(d => ({
                path: d.path,
                texts: (d.texts || []).map(t => (typeof t === 'string' ? t : ''))
            })));
            commentGen++;
            if (synMod && typeof synMod.clearSynonymCache === 'function') {
                synMod.clearSynonymCache();
            }
            break;
        }

        case 'SEARCH_COMMENTS': {
            const token = payload.token;
            const noise = payload.noise !== undefined ? payload.noise : 5;
            const searchKeywords = resolvePayloadTermSpecs(payload);
            runCommentSearch(token, searchKeywords, noise).then(res => {
                if (!res || res.status !== 'ok') return;
                if (token !== undefined && token !== latestToken) return;
                self.postMessage({
                    type: 'COMMENT_HITS',
                    keyword: payload.keyword,
                    token,
                    commentHits: res.hits
                });
            }).catch(err => {
                console.error("[Worker] 评论搜索失败:", err);
            });
            break;
        }

        case 'EXPAND_QUERY': {
            const reqId = payload && payload.reqId;
            const items = Array.isArray(payload && payload.items) ? payload.items : [];
            const results = items.map(it => ({
                text: it && typeof it.text === 'string' ? it.text : '',
                like: !!(it && it.like),
                skipCorpusFilter: !!(it && it.skipCorpusFilter),
                specs: expandTermSpecs(it && it.text, !!(it && it.like), { skipCorpusFilter: !!(it && it.skipCorpusFilter) })
            }));
            self.postMessage({
                type: 'EXPAND_RESULT',
                reqId,
                synReady,
                results
            });
            break;
        }

        case 'SNIPPETS': {
            let snippets = null;
            try {
                if (Array.isArray(payload.adsTerms) && payload.adsTerms.length > 0) {
                    snippets = getAdsSnippets(payload);
                } else {
                    const searchKeywords = resolvePayloadTermSpecs(payload);
                    snippets = get_snippets(
                        payload.path,
                        searchKeywords,
                        payload.noise !== undefined ? payload.noise : 5,
                        payload.maxBody !== undefined ? payload.maxBody : 40,
                        payload.maxComments !== undefined ? payload.maxComments : 30
                    );
                }
            } catch (err) {
                console.error("[Worker] snippet 生成失败:", err);
            }
            self.postMessage({
                type: 'SNIPPETS_RESULT',
                reqId: payload.reqId,
                path: payload.path,
                snippets
            });
            break;
        }

        case 'COMMIT_CURSOR': {
            const newKw = payload.keyword;
            let deleteOld = null;
            if (lastSavedKw && newKw.startsWith(lastSavedKw) && newKw.length > lastSavedKw.length) {
                deleteOld = lastSavedKw;
            }
            lastSavedKw = newKw;

            if (deleteOld) {
                self.postMessage({ type: 'DELETE_CACHE', keyword: deleteOld });
            }
            break;
        }

        case 'CLEAR_CURSOR':
            lastSavedKw = "";
            break;
    }
}


// --- 线程启动与事件绑定 ---

yieldChan.port1.onmessage = () => {
    const resolve = yieldWaiters.shift();
    if (resolve) resolve();
};

self.onmessage = function (e) {
    const data = e.data;
    if (data && data.payload && (data.type === 'SEARCH' || data.type === 'SEARCH_ADS' || data.type === 'CANCEL' || data.type === 'SEARCH_COMMENTS')) {
        bumpToken(data.payload.token);
    }

    if (!wasmReady) {
        if (data.type === 'SEARCH' || data.type === 'SEARCH_ADS') {
            messageQueue = messageQueue.filter(
                m => m.type !== 'SEARCH' && m.type !== 'SEARCH_ADS'
            );
        }
        messageQueue.push(data);
        return;
    }
    processMessage(data);
};

initWorker();
