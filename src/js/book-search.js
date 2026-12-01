/**
 * book-search.js —— 电子书（TXT / PDF / EPUB）共享 Wasm 书内检索、ADS 分节扫描、摘要生成与命中脉冲引擎
 */
import { searchHlTier } from './shared-utils.js';

const COMPACT_BEFORE = 10;      // 列表紧凑预览前文字符数
const COMPACT_AFTER = 18;       // 列表紧凑预览后文字符数
const PULSE_DURATION_MS = 1100; // 定位命中脉冲动画时长 (ms)


// --- Wasm 就绪与底层匹配 ---

export async function waitForSharedWasm(timeoutMs = 5000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const sw = window.top && window.top.sharedWasm;
        if (sw && sw.ready && typeof sw.find_content_matches_multi === 'function') return sw;
        if (sw && sw.failed) return null;
        await new Promise(r => setTimeout(r, 40));
    }
    return null;
}

export function collectAdsPositiveIndices(expr) {
    const pos = new Set();
    const walk = (n) => {
        if (!n) return;
        if (n.op === 'term') {
            if (!n.neg) pos.add(n.term);
        } else if (Array.isArray(n.args)) {
            n.args.forEach(walk);
        }
    };
    walk(expr);
    return [...pos].sort((a, b) => a - b);
}

export function evalAdsExpr(node, hasTermFn) {
    if (!node) return false;
    if (node.op === 'term') {
        const hit = !!hasTermFn(node.term);
        return node.neg ? !hit : hit;
    }
    if (node.op === 'and') {
        for (let i = 0; i < node.args.length; i++) {
            if (!evalAdsExpr(node.args[i], hasTermFn)) return false;
        }
        return true;
    }
    if (node.op === 'or') {
        for (let i = 0; i < node.args.length; i++) {
            if (evalAdsExpr(node.args[i], hasTermFn)) return true;
        }
        return false;
    }
    return false;
}

export function mergeWasmMatchSpans(rawMatches) {
    if (!Array.isArray(rawMatches) || rawMatches.length <= 1) {
        return Array.isArray(rawMatches) ? rawMatches.slice() : [];
    }
    const sorted = rawMatches.slice().sort((a, b) => a.start - b.start || b.end - a.end);
    const merged = [];
    for (const m of sorted) {
        const last = merged[merged.length - 1];
        if (last && m.start < last.end) {
            const lastTier = searchHlTier(last.noise);
            const curTier = searchHlTier(m.noise);
            const lastNoise = last.noise & 0xff;
            const curNoise = m.noise & 0xff;
            const lastWeight = (last.noise >>> 16) & 0xff;
            const curWeight = (m.noise >>> 16) & 0xff;
            const lastLen = last.end - last.start;
            const curLen = m.end - m.start;
            if (
                curTier < lastTier ||
                (curTier === lastTier && curNoise < lastNoise) ||
                (curTier === lastTier && curNoise === lastNoise && curWeight > lastWeight) ||
                (curTier === lastTier && curNoise === lastNoise && curWeight === lastWeight && curLen > lastLen)
            ) {
                merged[merged.length - 1] = m;
            }
            continue;
        }
        merged.push(m);
    }
    return merged;
}

export function collectWasmMatches(sw, text, wasmKeywords, noise, termIdx = 0, offsetShift = 0) {
    if (!text || !Array.isArray(wasmKeywords) || wasmKeywords.length === 0) return [];
    const res = sw.find_content_matches_multi(text, wasmKeywords, noise);
    const arr = res && res.matches;
    if (!arr || arr.length < 3) return [];
    const out = [];
    for (let i = 0; i < arr.length; i += 3) {
        out.push({
            start: arr[i] + offsetShift,
            end: arr[i + 1] + offsetShift,
            noise: arr[i + 2],
            termIdx
        });
    }
    return out;
}

export async function runSectionAdsScan({
    sw,
    adsPlan,
    sections,
    getUnits,
    isCancelled,
    onUnitMatches,
    sliceMs = 10
}) {
    const terms = adsPlan.terms.map((t, idx) => ({
        termIdx: idx,
        noise: t.noise,
        wasmKeywords: Array.isArray(t.specs) ? t.specs : []
    }));
    const posIndices = collectAdsPositiveIndices(adsPlan.expr);
    const posSet = new Set(posIndices);
    const positiveTerms = posIndices.map(idx => terms[idx]).filter(Boolean);

    let sliceStart = performance.now();
    for (const sec of sections) {
        if (isCancelled()) return { aborted: true, positiveTerms };
        const units = getUnits(sec);
        if (!units || units.length === 0) continue;

        const termHitCache = new Map();
        const termMatchesByUnit = new Map();

        const hasTermInSection = (tIdx) => {
            if (termHitCache.has(tIdx)) return termHitCache.get(tIdx);
            const term = terms[tIdx];
            if (!term || term.wasmKeywords.length === 0) {
                termHitCache.set(tIdx, false);
                return false;
            }
            const keepAll = posSet.has(tIdx);
            let found = false;
            let byUnit = null;
            for (let ui = 0; ui < units.length; ui++) {
                const u = units[ui];
                if (!u || !u.text) continue;
                const matches = collectWasmMatches(sw, u.text, term.wasmKeywords, term.noise, tIdx, u.offsetShift || 0);
                if (matches.length > 0) {
                    found = true;
                    if (!keepAll) break;
                    if (!byUnit) { byUnit = new Map(); termMatchesByUnit.set(tIdx, byUnit); }
                    byUnit.set(ui, matches);
                }
            }
            termHitCache.set(tIdx, found);
            return found;
        };

        if (evalAdsExpr(adsPlan.expr, hasTermInSection)) {
            for (const pIdx of posIndices) hasTermInSection(pIdx);
            for (let ui = 0; ui < units.length; ui++) {
                const raw = [];
                for (const pIdx of posIndices) {
                    const byUnit = termMatchesByUnit.get(pIdx);
                    const m = byUnit && byUnit.get(ui);
                    if (m && m.length > 0) raw.push(...m);
                }
                if (raw.length > 0) onUnitMatches(units[ui], sec, mergeWasmMatchSpans(raw));
            }
        }

        if (performance.now() - sliceStart >= sliceMs) {
            await new Promise(r => setTimeout(r, 0));
            sliceStart = performance.now();
        }
    }
    return { aborted: false, positiveTerms };
}


// --- 预览、摘要生成与缓存组重建 ---

export function u16ToCodePointIdx(str, u16Idx) {
    const clamped = Math.max(0, Math.min(str.length, u16Idx));
    let cp = 0;
    for (let i = 0; i < clamped; i++) {
        const c = str.charCodeAt(i);
        if (c >= 0xD800 && c <= 0xDBFF && i + 1 < clamped) {
            const n = str.charCodeAt(i + 1);
            if (n >= 0xDC00 && n <= 0xDFFF) i++;
        }
        cp++;
    }
    return cp;
}

export function buildCompactPreview(text, localStart, localEnd, noise, allUnitHits = null, { snapToNewline = true } = {}) {
    let s = Math.max(0, localStart - COMPACT_BEFORE);
    let e = Math.min(text.length, localEnd + COMPACT_AFTER);
    if (snapToNewline) {
        const prevNl = text.lastIndexOf('\n', localStart - 1);
        if (prevNl >= s) s = prevNl + 1;
        const nextNl = text.indexOf('\n', localEnd);
        if (nextNl !== -1 && nextNl < e) e = nextNl;
    }

    const pre = s > 0 && (!snapToNewline || text[s - 1] !== '\n') ? '…' : '';
    const suf = e < text.length && (!snapToNewline || text[e] !== '\n') ? '…' : '';
    const cleanSlice = text.slice(s, e).replace(/[\t\r\n]/g, ' ');
    const preview = pre + cleanSlice + suf;
    const shift = pre.length;

    if (Array.isArray(allUnitHits) && allUnitHits.length > 0) {
        const highlights = [];
        for (const m of allUnitHits) {
            if (m.end <= s) continue;
            if (m.start >= e) break;
            const rs = shift + (Math.max(s, m.start) - s);
            const re = shift + (Math.min(e, m.end) - s);
            if (re > rs) {
                highlights.push([u16ToCodePointIdx(preview, rs), u16ToCodePointIdx(preview, re), m.noise]);
            }
        }
        if (highlights.length > 0) return { preview, highlights };
    }
    const hs = u16ToCodePointIdx(preview, shift + (localStart - s));
    const he = u16ToCodePointIdx(preview, shift + (localEnd - s));
    return { preview, highlights: [[hs, he, noise]] };
}

export function buildSingleHitSnippet(text, hit, {
    radius = 64,
    snapToNewline = true,
    getPrefix = null,
    candidates = null,
    getUnitKey = null
} = {}) {
    if (!text) return null;
    let s = Math.max(0, hit.localStart - radius);
    let e = Math.min(text.length, hit.localEnd + radius);
    if (snapToNewline) {
        if (s > 0) {
            const nl = text.lastIndexOf('\n', hit.localStart - 1);
            if (nl !== -1 && hit.localStart - nl <= radius) s = nl + 1;
        }
        if (e < text.length) {
            const nl = text.indexOf('\n', hit.localEnd);
            if (nl !== -1 && nl - hit.localEnd <= radius) e = nl;
        }
    }
    const pre = typeof getPrefix === 'function'
        ? getPrefix(hit, s, text)
        : (s > 0 && (!snapToNewline || text[s - 1] !== '\n') ? '…' : '');
    const suf = e < text.length && (!snapToNewline || text[e] !== '\n') ? '…' : '';
    const body = text.slice(s, e).replace(snapToNewline ? /[\t\r]/g : /[\t\r\n]/g, ' ');
    const t = pre + body + suf;
    const shift = pre.length;

    const h = [];
    const hitKey = getUnitKey ? getUnitKey(hit) : null;
    for (const item of (candidates || [hit])) {
        if (getUnitKey && getUnitKey(item) !== hitKey) continue;
        if (item.localEnd <= s || item.localStart >= e) continue;
        const rs = Math.max(s, item.localStart) - s + shift;
        const re = Math.min(e, item.localEnd) - s + shift;
        if (re > rs) h.push([rs, re, item.noise]);
    }
    return { t, h };
}

export function buildMergedGroupSnippets(groupHits, opts) {
    const {
        maxItems = 40,
        radius = 58,
        maxWindowChars = 180,
        snapToNewline = true,
        getUnitKey,
        getUnitText,
        getPrefix
    } = opts || {};

    if (!Array.isArray(groupHits) || groupHits.length === 0) {
        return { items: [], more: 0 };
    }

    const windows = [];
    const byUnit = new Map();

    for (const hit of groupHits) {
        const unitKey = getUnitKey(hit);
        const text = getUnitText(hit);
        if (!text) continue;

        let arr = byUnit.get(unitKey);
        if (!arr) { arr = []; byUnit.set(unitKey, arr); }
        arr.push(hit);

        let s = Math.max(0, hit.localStart - radius);
        let e = Math.min(text.length, hit.localEnd + radius);
        if (snapToNewline) {
            if (s > 0) {
                const nl = text.lastIndexOf('\n', hit.localStart - 1);
                if (nl !== -1 && hit.localStart - nl <= radius) s = nl + 1;
            }
            if (e < text.length) {
                const nl = text.indexOf('\n', hit.localEnd);
                if (nl !== -1 && nl - hit.localEnd <= radius) e = nl;
            }
        }

        const prev = windows[windows.length - 1];
        const tIdx = typeof hit.termIdx === 'number' ? hit.termIdx : 0;
        if (prev && prev.unitKey === unitKey && s <= prev.e && (Math.max(prev.e, e) - prev.s) <= maxWindowChars) {
            if (e > prev.e) prev.e = e;
            prev.termSet.add(tIdx);
        } else {
            windows.push({
                idx: windows.length,
                unitKey,
                hit,
                text,
                s,
                e,
                termSet: new Set([tIdx])
            });
        }
    }

    let selected = windows;
    if (windows.length > maxItems) {
        const allTerms = new Set();
        for (const w of windows) w.termSet.forEach(t => allTerms.add(t));

        selected = windows.slice(0, maxItems);
        if (allTerms.size > 1) {
            const covered = new Set();
            for (const w of selected) w.termSet.forEach(t => covered.add(t));

            const extras = [];
            for (const t of allTerms) {
                if (covered.has(t)) continue;
                const firstWin = windows.find(w => w.termSet.has(t));
                if (firstWin && !extras.includes(firstWin)) {
                    extras.push(firstWin);
                    firstWin.termSet.forEach(x => covered.add(x));
                }
            }
            if (extras.length > 0) {
                const keepCount = Math.max(0, maxItems - extras.length);
                selected = selected.slice(0, keepCount).concat(extras);
                selected.sort((a, b) => a.idx - b.idx);
            }
        }
    }

    const items = [];
    for (const win of selected) {
        const { text, s, e, unitKey, hit } = win;
        const pre = typeof getPrefix === 'function'
            ? getPrefix(hit, s, text)
            : (s > 0 && (!snapToNewline || text[s - 1] !== '\n') ? '…' : '');
        const suf = e < text.length && (!snapToNewline || text[e] !== '\n') ? '…' : '';
        const body = text.slice(s, e).replace(snapToNewline ? /[\t\r]/g : /[\t\r\n]/g, ' ');
        const t = pre + body + suf;
        const shift = pre.length;

        const h = [];
        const unitHits = byUnit.get(unitKey) || [hit];
        for (const item of unitHits) {
            if (item.localEnd <= s) continue;
            if (item.localStart >= e) break;
            const rs = Math.max(s, item.localStart) - s + shift;
            const re = Math.min(e, item.localEnd) - s + shift;
            if (re > rs) h.push([rs, re, item.noise]);
        }
        items.push({ t, h });
    }

    return { items, more: Math.max(0, windows.length - items.length) };
}

export function resolveBookSnippets(last, path, {
    groupRadius = 58,
    groupMaxWindowChars = 180,
    hitRadius = 150,
    snapToNewline = true,
    getGroupIdx,
    getUnitKey,
    getUnitText,
    getPrefix = null
}) {
    if (!last || typeof path !== 'string') return null;

    if (path.startsWith('txt-group:')) {
        const gIdx = Number(path.slice('txt-group:'.length));
        const g = last.groupMap.get(gIdx);
        if (!g) return null;
        const { items, more } = buildMergedGroupSnippets(g.hits, {
            maxItems: 40,
            radius: groupRadius,
            maxWindowChars: groupMaxWindowChars,
            snapToNewline,
            getUnitKey,
            getUnitText,
            getPrefix
        });
        return {
            body: { hits: g.count, more: more + Math.max(0, g.count - g.hits.length), items },
            comments: { hits: 0, docs: 0, more: 0, items: [] }
        };
    }

    if (path.startsWith('txt-hit:')) {
        const hIdx = Number(path.slice('txt-hit:'.length));
        const h = last.hits[hIdx];
        if (!h) return null;
        const g = last.groupMap.get(getGroupIdx(h));
        const it = buildSingleHitSnippet(getUnitText(h), h, {
            radius: hitRadius,
            snapToNewline,
            getPrefix,
            candidates: g ? g.hits : [h],
            getUnitKey
        });
        return {
            body: { hits: 1, more: 0, items: it ? [it] : [] },
            comments: { hits: 0, docs: 0, more: 0, items: [] }
        };
    }
    return null;
}

export function restoreCachedGroups(cached, { getGroupIdx, onHit }) {
    const groupMap = new Map();
    for (const gm of cached.groupMeta) {
        groupMap.set(gm.groupIndex, {
            type: 'txt-group',
            path: `txt-group:${gm.groupIndex}`,
            groupIndex: gm.groupIndex,
            title: gm.title,
            percent: gm.percent,
            count: gm.count,
            hits: []
        });
    }
    for (const h of cached.hits) {
        const g = groupMap.get(getGroupIdx(h));
        if (g) g.hits.push(h);
        if (onHit) onHit(h);
    }
    const groups = Array.from(groupMap.values()).sort((a, b) => a.groupIndex - b.groupIndex);
    return { groups, groupMap };
}

export function packGroupMeta(groups) {
    return groups.map(g => ({
        groupIndex: g.groupIndex,
        title: g.title,
        percent: g.percent,
        count: g.count
    }));
}

export function flashHitPulse(rect, className, { minHeight = 18 } = {}) {
    if (!rect || (rect.width === 0 && rect.height === 0)) return;
    const el = document.createElement('div');
    el.className = className;
    el.style.left = (rect.left - 4) + 'px';
    el.style.top = (rect.top - 3) + 'px';
    el.style.width = Math.max(18, rect.width + 8) + 'px';
    el.style.height = Math.max(minHeight, rect.height + 6) + 'px';
    document.body.appendChild(el);
    setTimeout(() => el.remove(), PULSE_DURATION_MS);
}
