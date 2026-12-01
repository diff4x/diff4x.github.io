/**
 * txt-viewer.js —— TXT 横向多栏阅读器 —— 横向多栏滚屏、多编码识别、书签持久化与 Wasm 书内检索
 */
import {
    searchHighlightSupported,
    getSearchHighlight,
    resetSearchHighlights,
    publishSearchHighlights
} from './shared-utils.js';
import {
    waitForSharedWasm,
    collectWasmMatches,
    runSectionAdsScan,
    buildCompactPreview,
    resolveBookSnippets,
    restoreCachedGroups,
    packGroupMeta,
    flashHitPulse
} from './book-search.js';
import { BookDB, normalizeBookKey, buildBookSearchCacheKey } from './book-db.js';
import { attachSelectionTools } from './selection-tools.js';

if (window.top && window.top.VirtualCursor) {
    try { window.top.VirtualCursor.attach(window); } catch (_) { }
}

// --- BUS 通信与标签页隔离 ---
const childId = 'content';
window.childId = childId;
const ctxId = window.top === window.self ? 'index' : childId;
const bus = (window.top && window.top.SiteCore && typeof window.top.SiteCore.createBus === 'function')
    ? window.top.SiteCore.createBus(ctxId, window)
    : null;
const emitEvent = (type, payload, target = '*') => { if (bus) bus.emit(type, payload, target); };

if (bus) {
    bus.on(({ type, payload }) => {
        if (type === 'SIM_POINTER' && typeof window.handleSimPointer === 'function') {
            window.handleSimPointer(payload);
        } else if (type === 'DESTROY_HIGHLIGHT') {
            clearAllSearchHighlights();
        }
    });
}

// --- 存储配置、常量与运行态 ---
const PREFS_KEY = 'txt.history__prefs';
const THEMES = {
    light: { bg: '#f7f5f0', fg: '#2c2a27' },
    dark:  { bg: '#1b1d21', fg: '#c8cdd5' }
};
const DEFAULT_PREFS = {
    fontSize: 18,
    lineHeight: 1.85,
    columnWidth: 440,
    color: THEMES.light.fg,
    backgroundColor: THEMES.light.bg,
    theme: 'light'
};

const readJSON = (k) => {
    try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; }
    catch { return null; }
};
const writeJSON = (k, v) => {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) { }
};

const $ = (s) => document.querySelector(s);
const stage = $('#readerStage');
const progressBar = $('#progressBar');
const hudChapter = $('#hudChapter');
const hudRight = $('#hudRight');
const pinyinTooltip = $('#pinyinTooltip');
const excerptBtn = $('#excerptBtn');
const topBar = $('#topBar');
const barTrigger = $('#barTrigger');
const tocPopover = $('#tocPopover');
const bmPopover = $('#bmPopover');
const scopeToggleBtn = $('#scopeToggleBtn');

const State = {
    fileUrl: '',
    bookKey: '',
    title: '',
    historyKey: '',
    rawBytes: null,
    detectedEncoding: 'utf-8',
    rawText: '',
    chapters: [],
    chunks: [],
    prefs: { ...DEFAULT_PREFS },
    history: { charOffset: 0, scrollLeft: 0, percent: 0, encoding: 'auto', bookmarks: [] },
    activeSearchToken: 0,
    lastSearch: null,
    searchScope: 'txt',
    provider: null
};

function debounce(fn, wait) {
    let t = null;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), wait); };
}

// --- 中文多编码识别与解码 ---
const SIMPLIFIED_MARKERS = new Set(Array.from('的是不了人在有我他这个们中来上大为和国地到以说时要就出会可也你对生能而子那得于着下自之年过发后作里用道行所然家种事成方多经么去法学如都同现当没动面起看定天分还进好小部其些主样理心她本前开但因只从想实日军者意无力它与长把机十民第公此已工使情明性知全三又关点正业外将两高间由问很最重并物手应战向头文体政美相见被利什二等产或新己制身果加西斯月话合回特代内信表化老给世位次度门任常先海通教儿原东声提立及比员解水名真论处走义各入几口认条平系气题活尔更别打女变四神总何电数安少报才结反受目太量再感建务做接必场件计管期市直德资命山金指克许统区保至队形社便空决治展马科司五基眼书非则听白却界达光放强即像难且权思王象完设式色路记南品住告类求据程北边死张该交规万取拉格望觉术领共确传师观清今切院让识候带导争运笑飞风步改收根干造言联持组每济车亲极林服快办议往元英士证近失转夫令准布始怎呢存未远叫台单影具罗字爱击流备兵连调深商算质团红集百需价花党华城石级整府离况亚请技际约示复病息究线似官火断精满支视消越器容照须九增研写称企八功吗包片史委乎查轻易早曾除农找装广显吧阿李标谈吃图念六引历首医局突专费号另周较注语仅考落青随选列武红'));
const TRADITIONAL_MARKERS = new Set(Array.from('這們為國時會來對個說發經過與學現動開實點業將兩間問點體產機經關從當還進種樣理無長張頭經變電數報結場計區隊達強難權設記類據領確傳觀識導爭運飛聯組濟車親極辦議證遠單影愛擊備調質團紅華級離況請際複斷滿視消器須研寫企易農裝廣顯標圖歷醫專費較註語僅考隨選'));
const CN_PUNCT = new Set(Array.from('，。、“”！？：；（）《》【】—…、'));

function scoreDecodedChinese(text, encodingName) {
    let bad = 0, ctrl = 0, cjk = 0, punct = 0, simp = 0, trad = 0;
    const len = Math.min(text.length, 16000);
    for (let i = 0; i < len; i++) {
        const code = text.charCodeAt(i);
        if (code === 0xFFFD) { bad++; continue; }
        if (code < 0x20 && code !== 0x09 && code !== 0x0A && code !== 0x0D) { ctrl++; continue; }
        if (code >= 0x4E00 && code <= 0x9FFF) {
            cjk++;
            const ch = text[i];
            if (SIMPLIFIED_MARKERS.has(ch)) simp++;
            if (TRADITIONAL_MARKERS.has(ch)) trad++;
        } else if (CN_PUNCT.has(text[i])) {
            punct++;
        }
    }
    const langBonus = encodingName === 'gb18030' ? (simp * 2.2) : (trad * 2.6 + simp * 0.4);
    return cjk * 3 + punct * 5 + langBonus - bad * 120 - ctrl * 35;
}

function decodeChineseBuffer(arrayBuffer, forcedEncoding = 'auto') {
    const bytes = new Uint8Array(arrayBuffer);
    const clean = (s) => s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

    if (forcedEncoding && forcedEncoding !== 'auto') {
        try {
            return { encoding: forcedEncoding, text: clean(new TextDecoder(forcedEncoding).decode(bytes)) };
        } catch (_) { }
    }

    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        return { encoding: 'utf-8', text: clean(new TextDecoder('utf-8').decode(bytes)) };
    }
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
        return { encoding: 'utf-16le', text: clean(new TextDecoder('utf-16le').decode(bytes)) };
    }
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
        return { encoding: 'utf-16be', text: clean(new TextDecoder('utf-16be').decode(bytes)) };
    }

    try {
        const utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return { encoding: 'utf-8', text: clean(utf8Text) };
    } catch (_) { }

    const probeLen = Math.min(bytes.length, 16384);
    let evenZeros = 0, oddZeros = 0;
    for (let i = 0; i < probeLen; i++) {
        if (bytes[i] === 0) {
            if ((i & 1) === 0) evenZeros++;
            else oddZeros++;
        }
    }
    const halfProbe = probeLen / 2;
    if (halfProbe > 32) {
        if (oddZeros / halfProbe > 0.25 && evenZeros / halfProbe < 0.03) {
            return { encoding: 'utf-16le', text: clean(new TextDecoder('utf-16le').decode(bytes)) };
        }
        if (evenZeros / halfProbe > 0.25 && oddZeros / halfProbe < 0.03) {
            return { encoding: 'utf-16be', text: clean(new TextDecoder('utf-16be').decode(bytes)) };
        }
    }

    const sample = bytes.subarray(0, Math.min(bytes.length, 32768));
    let bestEnc = 'gb18030';
    let bestScore = -Infinity;
    for (const enc of ['gb18030', 'big5']) {
        try {
            const dec = new TextDecoder(enc).decode(sample);
            const sc = scoreDecodedChinese(dec, enc);
            if (sc > bestScore) { bestScore = sc; bestEnc = enc; }
        } catch (_) { }
    }
    try {
        return { encoding: bestEnc, text: clean(new TextDecoder(bestEnc).decode(bytes)) };
    } catch (_) { }

    if (window.Encoding) {
        try {
            const detected = window.Encoding.detect(sample) || 'UTF8';
            const unicodeArr = window.Encoding.convert(bytes, { to: 'UNICODE', from: detected });
            return { encoding: String(detected).toLowerCase(), text: clean(window.Encoding.codeToString(unicodeArr)) };
        } catch (_) { }
    }
    return { encoding: 'utf-8', text: clean(new TextDecoder('utf-8').decode(bytes)) };
}

// --- 章节解析与 DOM 分块渲染 ---
const CHAPTER_RE = /^(?:(?:正文\s*)?第[零一二三四五六七八九十百千万两0-9]{1,9}[章回节卷部篇集幕话](?:[\s　:：·.\-—].{0,42})?|(?:卷[零一二三四五六七八九十百千万两0-9]{1,6}|Chapter\s*\d+|CHAPTER\s*\d+|Part\s*\d+|Section\s*\d+)(?:[\s　:：·.\-—].{0,42})?|(?:楔子|序章|序言|序幕|序|引子|前言|前记|尾声|终章|后记|番外(?:\s*[一二三四五六七八九十0-9]*)?)(?:[\s　:：·.\-—].{0,32})?)$/;

function parseChaptersAndBuildChunks(text) {
    const totalLen = Math.max(1, text.length);
    const rawChapters = [];
    let lineStart = 0;

    while (lineStart < text.length) {
        let nl = text.indexOf('\n', lineStart);
        if (nl === -1) nl = text.length;
        const trimmed = text.slice(lineStart, nl).trim();
        if (trimmed.length >= 1 && trimmed.length <= 48 && CHAPTER_RE.test(trimmed)) {
            rawChapters.push({ title: trimmed, startOffset: lineStart });
        }
        lineStart = nl + 1;
    }

    const chapters = [];
    if (rawChapters.length >= 2) {
        if (rawChapters[0].startOffset > 60) {
            chapters.push({ index: 0, title: '序 / 开头', startOffset: 0, endOffset: rawChapters[0].startOffset });
        }
        for (let i = 0; i < rawChapters.length; i++) {
            const start = rawChapters[i].startOffset;
            const end = i + 1 < rawChapters.length ? rawChapters[i + 1].startOffset : text.length;
            chapters.push({
                index: chapters.length,
                title: rawChapters[i].title,
                startOffset: start,
                endOffset: end
            });
        }
    } else {
        const SEG_SIZE = 18000;
        let pos = 0, segNo = 1;
        while (pos < text.length) {
            let next = Math.min(text.length, pos + SEG_SIZE);
            if (next < text.length) {
                const nl = text.indexOf('\n', next);
                if (nl !== -1 && nl - next < 2000) next = nl + 1;
            }
            const pct = ((pos / totalLen) * 100).toFixed(1) + '%';
            chapters.push({
                index: chapters.length,
                title: rawChapters.length === 1 && segNo === 1 ? rawChapters[0].title : `第 ${segNo} 段 (${pct})`,
                startOffset: pos,
                endOffset: next
            });
            pos = next;
            segNo++;
        }
    }

    chapters.forEach(c => {
        c.percent = ((c.startOffset / totalLen) * 100).toFixed(1) + '%';
    });

    const CHUNK_TARGET = 36000;
    const chunks = [];
    const frag = document.createDocumentFragment();

    for (const ch of chapters) {
        let pos = ch.startOffset;
        while (pos < ch.endOffset) {
            let end = Math.min(ch.endOffset, pos + CHUNK_TARGET);
            if (end < ch.endOffset) {
                const nl = text.indexOf('\n', end);
                if (nl !== -1 && nl < ch.endOffset && nl - end < 3000) end = nl + 1;
            }
            const slice = text.slice(pos, end);
            const div = document.createElement('div');
            div.className = 'txt-chunk';
            const tn = document.createTextNode(slice);
            div.appendChild(tn);
            div.dataset.chunkIdx = String(chunks.length);
            frag.appendChild(div);
            chunks.push({
                index: chunks.length,
                chapterIdx: ch.index,
                startOffset: pos,
                endOffset: end,
                text: slice,
                el: div,
                textNode: tn
            });
            pos = end;
        }
    }

    stage.replaceChildren(frag);
    State.chapters = chapters;
    State.chunks = chunks;
    renderTocList();
}

// --- 字符偏移锚定 ---
function getChunkAtOffset(charOffset) {
    const chunks = State.chunks;
    if (!chunks.length) return null;
    let lo = 0, hi = chunks.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const c = chunks[mid];
        if (charOffset < c.startOffset) hi = mid - 1;
        else if (charOffset >= c.endOffset) lo = mid + 1;
        else return c;
    }
    return chunks[Math.max(0, Math.min(chunks.length - 1, lo))];
}

function getChapterAtOffset(charOffset) {
    const chs = State.chapters;
    if (!chs.length) return null;
    let lo = 0, hi = chs.length - 1, ans = chs[0];
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (chs[mid].startOffset <= charOffset) { ans = chs[mid]; lo = mid + 1; }
        else hi = mid - 1;
    }
    return ans;
}

function captureCurrentCharOffset() {
    const r = stage.getBoundingClientRect();
    const probePoints = [
        [r.left + 24, r.top + 28],
        [r.left + 64, r.top + 64],
        [r.left + 120, r.top + 100]
    ];
    for (const [px, py] of probePoints) {
        let node = null, offset = 0;
        if (document.caretRangeFromPoint) {
            const cr = document.caretRangeFromPoint(px, py);
            if (cr) { node = cr.startContainer; offset = cr.startOffset; }
        } else if (document.caretPositionFromPoint) {
            const cp = document.caretPositionFromPoint(px, py);
            if (cp) { node = cp.offsetNode; offset = cp.offset; }
        }
        if (node && node.nodeType === Node.TEXT_NODE && node.parentElement && node.parentElement.classList.contains('txt-chunk')) {
            const cIdx = Number(node.parentElement.dataset.chunkIdx);
            const chunk = State.chunks[cIdx];
            if (chunk) return chunk.startOffset + Math.min(offset, chunk.text.length);
        }
    }
    const maxScroll = Math.max(1, stage.scrollWidth - stage.clientWidth);
    return Math.round((stage.scrollLeft / maxScroll) * State.rawText.length);
}

function scrollToCharOffset(charOffset, { smooth = false, align = 'left' } = {}) {
    const chunk = getChunkAtOffset(Math.max(0, Math.min(State.rawText.length - 1, charOffset)));
    if (!chunk || !chunk.textNode) return;
    const localOff = Math.max(0, Math.min(chunk.text.length - 1, charOffset - chunk.startOffset));
    try {
        const range = document.createRange();
        range.setStart(chunk.textNode, localOff);
        range.setEnd(chunk.textNode, Math.min(chunk.text.length, localOff + 1));
        const rect = range.getBoundingClientRect();
        const sr = stage.getBoundingClientRect();
        if (!rect || (rect.width === 0 && rect.height === 0)) return;
        let target = stage.scrollLeft + (rect.left - sr.left);
        if (align === 'center') target -= (sr.width - rect.width) / 2;
        else target -= 12;
        const maxScroll = Math.max(0, stage.scrollWidth - stage.clientWidth);
        target = Math.max(0, Math.min(maxScroll, target));
        if (smooth) animateHorizontalScrollTo(target);
        else {
            cancelSmoothScroll();
            stage.scrollLeft = target;
            updateProgressHud();
        }
    } catch (_) { }
}

// --- 横向无缝滚屏与键盘翻页 ---
let scrollAnimRaf = null;
let scrollTargetX = 0;

function cancelSmoothScroll() {
    if (scrollAnimRaf) { cancelAnimationFrame(scrollAnimRaf); scrollAnimRaf = null; }
    scrollTargetX = stage.scrollLeft;
}

function animateHorizontalScrollTo(targetX) {
    const maxScroll = Math.max(0, stage.scrollWidth - stage.clientWidth);
    scrollTargetX = Math.max(0, Math.min(maxScroll, targetX));
    if (scrollAnimRaf) return;
    const step = () => {
        const diff = scrollTargetX - stage.scrollLeft;
        if (Math.abs(diff) <= 0.8) {
            stage.scrollLeft = scrollTargetX;
            scrollAnimRaf = null;
            updateProgressHud();
            return;
        }
        stage.scrollLeft += diff * 0.24;
        scrollAnimRaf = requestAnimationFrame(step);
    };
    scrollAnimRaf = requestAnimationFrame(step);
}

window.addEventListener('wheel', (e) => {
    if (e.target && e.target.closest && e.target.closest('.tb-popover, #topBar')) return;
    e.preventDefault();

    let dx = e.deltaX || 0;
    let dy = e.deltaY || 0;
    if (e.deltaMode === 1) { dx *= 40; dy *= 40; }
    else if (e.deltaMode === 2) { dx *= stage.clientWidth * 0.9; dy *= stage.clientWidth * 0.9; }

    if (Math.abs(dx) >= Math.abs(dy) && Math.abs(dx) > 0) {
        cancelSmoothScroll();
        stage.scrollLeft += dx;
    } else if (dy !== 0) {
        const isDiscreteWheel = Math.abs(dy) >= 40;
        if (isDiscreteWheel) {
            const base = scrollAnimRaf ? scrollTargetX : stage.scrollLeft;
            animateHorizontalScrollTo(base + dy * 1.35);
        } else {
            cancelSmoothScroll();
            stage.scrollLeft += dy * 1.1;
        }
    }
}, { passive: false });

function scrollByScreen(dir) {
    const base = scrollAnimRaf ? scrollTargetX : stage.scrollLeft;
    const step = Math.max(240, stage.clientWidth * 0.92);
    animateHorizontalScrollTo(base + dir * step);
}

document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'f' || e.key === 'F' || e.keyCode === 70)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const bridge = window.top && (window.top.__DOC_SEARCH_BRIDGE__ || window.top.__TXT_SEARCH_BRIDGE__);
        if (bridge && typeof bridge.setScope === 'function' && State.searchScope !== 'txt') {
            bridge.setScope('txt', { rerun: false });
        }
        emitEvent('quick_search', '', 'index');
        return;
    }
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT' || e.target.tagName === 'TEXTAREA')) {
        if (e.key === 'Escape') closeTopBarAndPopovers();
        return;
    }
    if (e.key === 'Escape') {
        if (topBar.classList.contains('open') || !tocPopover.hidden || !bmPopover.hidden) {
            closeTopBarAndPopovers();
        }
        return;
    }
    if (e.key === '\\') {
        e.preventDefault();
        emitEvent('quick_search', '', 'index');
        return;
    }
    if ((e.key === 'b' || e.key === 'B') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        addCurrentBookmark();
        return;
    }
    if (e.key === 'ArrowRight') { e.preventDefault(); animateHorizontalScrollTo((scrollAnimRaf ? scrollTargetX : stage.scrollLeft) + 220); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); animateHorizontalScrollTo((scrollAnimRaf ? scrollTargetX : stage.scrollLeft) - 220); }
    else if (e.key === 'PageDown' || (e.code === 'Space' && !e.shiftKey)) { e.preventDefault(); scrollByScreen(1); }
    else if (e.key === 'PageUp' || (e.code === 'Space' && e.shiftKey)) { e.preventDefault(); scrollByScreen(-1); }
    else if (e.key === 'Home') { e.preventDefault(); animateHorizontalScrollTo(0); }
    else if (e.key === 'End') { e.preventDefault(); animateHorizontalScrollTo(stage.scrollWidth); }
});

// --- 进度 HUD 与阅读状态持久化 ---
let hudRaf = 0;
let lastActiveChapterIdx = -1;

function updateProgressHud() {
    hudRaf = 0;
    const maxScroll = Math.max(0, stage.scrollWidth - stage.clientWidth);
    const pct = maxScroll === 0 ? 0 : Math.min(100, Math.max(0, (stage.scrollLeft / maxScroll) * 100));
    progressBar.style.width = pct.toFixed(2) + '%';
    const approxPages = Math.max(1, Math.ceil(stage.scrollWidth / Math.max(1, stage.clientWidth)));
    const curPage = Math.min(approxPages, Math.max(1, Math.round(stage.scrollLeft / Math.max(1, stage.clientWidth)) + 1));
    hudRight.textContent = `${curPage}/${approxPages} · ${pct.toFixed(1)}%`;

    const off = Math.round((pct / 100) * State.rawText.length);
    const ch = getChapterAtOffset(off);
    if (ch) {
        hudChapter.textContent = ch.title;
        if (ch.index !== lastActiveChapterIdx) {
            lastActiveChapterIdx = ch.index;
            highlightActiveTocItem(ch.index);
        }
    }
}

function saveBookHistoryNow() {
    if (!State.historyKey || (window.top && window.top._isBombing)) return;
    const maxScroll = Math.max(1, stage.scrollWidth - stage.clientWidth);
    const charOffset = captureCurrentCharOffset();
    State.history = {
        charOffset,
        scrollLeft: Math.round(stage.scrollLeft),
        percent: Number(((stage.scrollLeft / maxScroll) * 100).toFixed(2)),
        encoding: State.history.encoding || 'auto',
        bookmarks: Array.isArray(State.history.bookmarks) ? State.history.bookmarks : [],
        updatedAt: Date.now()
    };
    writeJSON(State.historyKey, State.history);
}

const saveBookHistoryDebounced = debounce(saveBookHistoryNow, 400);

stage.addEventListener('scroll', () => {
    if (!hudRaf) hudRaf = requestAnimationFrame(updateProgressHud);
    saveBookHistoryDebounced();
}, { passive: true });

// --- 书签管理 ---
function formatBmTime(ts) {
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function extractExcerptAt(charOffset) {
    const text = State.rawText;
    if (!text) return '';
    let s = Math.max(0, Math.min(text.length, charOffset));
    while (s < text.length && /\s/.test(text[s])) s++;
    let e = Math.min(text.length, s + 36);
    const nl = text.indexOf('\n', s);
    if (nl !== -1 && nl < e && nl - s >= 6) e = nl;
    const snippet = text.slice(s, e).replace(/\s+/g, ' ').trim();
    return snippet || '(空白位置)';
}

function updateBookmarkCountUI() {
    const list = Array.isArray(State.history.bookmarks) ? State.history.bookmarks : [];
    $('#bmListBtn').textContent = `书签 (${list.length})`;
    $('#bmPopTitle').textContent = `书签 (${list.length})`;
    $('#clearBmBtn').style.display = list.length > 0 ? '' : 'none';
}

function renderBookmarkList() {
    updateBookmarkCountUI();
    const container = $('#bmList');
    container.textContent = '';
    const list = Array.isArray(State.history.bookmarks) ? State.history.bookmarks : [];
    if (list.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'pop-empty';
        empty.textContent = '暂无书签，点「+ 书签」或按 B 记录当前位置';
        container.appendChild(empty);
        return;
    }
    const frag = document.createDocumentFragment();
    list.forEach((bm) => {
        const row = document.createElement('div');
        row.className = 'bm-item';
        row.dataset.bmId = bm.id;

        const main = document.createElement('div');
        main.className = 'bm-main';

        const top = document.createElement('div');
        top.className = 'bm-top';
        const chSpan = document.createElement('span');
        chSpan.className = 'bm-ch';
        chSpan.textContent = bm.chapter || '正文';
        chSpan.title = bm.chapter || '';
        const pctSpan = document.createElement('span');
        pctSpan.className = 'bm-pct';
        pctSpan.textContent = bm.percent || '';
        top.append(chSpan, pctSpan);

        const ex = document.createElement('div');
        ex.className = 'bm-excerpt';
        ex.textContent = bm.excerpt || '';
        ex.title = bm.excerpt || '';

        const tm = document.createElement('div');
        tm.className = 'bm-time';
        tm.textContent = bm.createdAt ? formatBmTime(bm.createdAt) : '';

        main.append(top, ex, tm);

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'bm-del';
        del.textContent = '×';
        del.title = '删除书签';
        del.onclick = (e) => {
            e.stopPropagation();
            State.history.bookmarks = (State.history.bookmarks || []).filter(x => x.id !== bm.id);
            saveBookHistoryNow();
            renderBookmarkList();
        };

        row.onclick = () => {
            scrollToCharOffset(bm.charOffset || 0, { smooth: true, align: 'left' });
            closeTopBarAndPopovers();
        };

        row.append(main, del);
        frag.appendChild(row);
    });
    container.appendChild(frag);
}

function addCurrentBookmark() {
    if (!State.rawText) return;
    const charOffset = captureCurrentCharOffset();
    const ch = getChapterAtOffset(charOffset);
    const totalLen = Math.max(1, State.rawText.length);
    const percent = ((charOffset / totalLen) * 100).toFixed(1) + '%';
    const excerpt = extractExcerptAt(charOffset);
    const list = Array.isArray(State.history.bookmarks) ? State.history.bookmarks.slice() : [];

    const nearbyIdx = list.findIndex(b => Math.abs((b.charOffset || 0) - charOffset) < 80);
    const entry = {
        id: 'bm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
        charOffset,
        chapter: ch ? ch.title : '正文',
        excerpt,
        percent,
        createdAt: Date.now()
    };
    if (nearbyIdx !== -1) list.splice(nearbyIdx, 1);
    list.unshift(entry);
    if (list.length > 200) list.length = 200;

    State.history.bookmarks = list;
    saveBookHistoryNow();
    renderBookmarkList();

    const btn = $('#addBmBtn');
    const orig = '+ 书签';
    btn.textContent = nearbyIdx !== -1 ? '✓ 已更新' : '✓ 已加';
    setTimeout(() => { btn.textContent = orig; }, 1100);
}

// --- 排版控制条、目录与作用域切换 ---
function hexLuminance(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!m) return 200;
    return 0.299 * parseInt(m[1], 16) + 0.587 * parseInt(m[2], 16) + 0.114 * parseInt(m[3], 16);
}

function syncScopeButtonUI(scope) {
    State.searchScope = scope === 'global' ? 'global' : 'txt';
    const isGlobal = State.searchScope === 'global';
    scopeToggleBtn.textContent = isGlobal ? '搜全站' : '搜本书';
    scopeToggleBtn.classList.toggle('active', isGlobal);
    scopeToggleBtn.title = isGlobal
        ? '当前为全站搜索，点击切回搜本书'
        : '当前为搜本书，点击切换为搜全站';
}

function applyPrefs({ reanchor = false, skipInput = null } = {}) {
    const anchorOff = reanchor ? captureCurrentCharOffset() : null;
    const p = State.prefs;
    const rootEl = document.documentElement;
    const rootStyle = rootEl.style;
    rootStyle.setProperty('--font-size', p.fontSize + 'px');
    rootStyle.setProperty('--line-height', String(p.lineHeight));
    rootStyle.setProperty('--col-width', p.columnWidth + 'px');
    rootStyle.setProperty('--reader-fg', p.color);
    rootStyle.setProperty('--reader-bg', p.backgroundColor);

    const isDark = hexLuminance(p.backgroundColor) < 120;
    rootEl.dataset.ui = isDark ? 'dark' : 'light';
    rootStyle.setProperty('--col-rule', isDark ? 'rgba(255,255,255,0.08)' : 'rgba(44,42,39,0.1)');

    const syncSlider = (sliderEl, val) => {
        const min = Number(sliderEl.min), max = Number(sliderEl.max);
        sliderEl.value = String(Math.max(min, Math.min(max, val)));
    };
    syncSlider($('#fontSizeSlider'), p.fontSize);
    syncSlider($('#lineHeightSlider'), p.lineHeight);
    syncSlider($('#colWidthSlider'), p.columnWidth);

    const fzInput = $('#fzInput');
    const lhInput = $('#lhInput');
    const cwInput = $('#cwInput');
    if (skipInput !== fzInput) fzInput.value = String(p.fontSize);
    if (skipInput !== lhInput) lhInput.value = Number(p.lineHeight).toFixed(2);
    if (skipInput !== cwInput) cwInput.value = String(p.columnWidth);

    $('#fgColor').value = p.color;
    $('#bgColor').value = p.backgroundColor;

    topBar.querySelectorAll('.preset-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.theme === p.theme);
    });

    if (reanchor && anchorOff !== null && State.chunks.length > 0) {
        requestAnimationFrame(() => {
            scrollToCharOffset(anchorOff, { smooth: false, align: 'left' });
            updateProgressHud();
        });
    }
}

const savePrefsDebounced = debounce(() => writeJSON(PREFS_KEY, State.prefs), 250);

function renderTocList(filter = '') {
    const list = $('#tocList');
    list.textContent = '';
    const kw = filter.trim().toLowerCase();
    const frag = document.createDocumentFragment();
    let count = 0;
    for (const ch of State.chapters) {
        if (kw && !ch.title.toLowerCase().includes(kw)) continue;
        count++;
        const row = document.createElement('div');
        row.className = 'toc-item' + (ch.index === lastActiveChapterIdx ? ' active' : '');
        row.dataset.chapterIdx = String(ch.index);
        const t = document.createElement('span');
        t.className = 'toc-item-title';
        t.textContent = ch.title;
        t.title = ch.title;
        const pct = document.createElement('span');
        pct.className = 'toc-item-pct';
        pct.textContent = ch.percent;
        row.append(t, pct);
        frag.appendChild(row);
    }
    if (count === 0) {
        const empty = document.createElement('div');
        empty.className = 'pop-empty';
        empty.textContent = '无匹配章节';
        list.appendChild(empty);
        return;
    }
    list.appendChild(frag);
}

function highlightActiveTocItem(chapterIdx) {
    $('#tocList').querySelectorAll('.toc-item').forEach(el => {
        el.classList.toggle('active', Number(el.dataset.chapterIdx) === chapterIdx);
    });
}

function closePopovers() {
    tocPopover.hidden = true;
    bmPopover.hidden = true;
    $('#tocBtn').classList.remove('active');
    $('#bmListBtn').classList.remove('active');
}

function setTopBarOpen(open) {
    topBar.classList.toggle('open', open);
    barTrigger.style.display = open ? 'none' : 'flex';
    if (!open) closePopovers();
}

function closeTopBarAndPopovers() {
    closePopovers();
    setTopBarOpen(false);
}

function positionPopoverUnder(pop, anchorBtn) {
    const barRect = topBar.getBoundingClientRect();
    const btnRect = anchorBtn.getBoundingClientRect();
    const popW = Math.min(340, window.innerWidth - 24);
    const left = Math.max(12, Math.min(window.innerWidth - popW - 12, btnRect.left));
    pop.style.top = (Math.max(36, Math.round(barRect.bottom)) + 6) + 'px';
    pop.style.left = Math.round(left) + 'px';
}

function initTopBarEvents() {
    barTrigger.onclick = () => setTopBarOpen(true);
    $('#closeBarBtn').onclick = () => closeTopBarAndPopovers();

    document.addEventListener('mousedown', (e) => {
        if (!topBar.classList.contains('open')) return;
        if (e.target && e.target.closest && e.target.closest('#topBar, #barTrigger, .tb-popover')) return;
        closeTopBarAndPopovers();
    });

    $('#tocBtn').onclick = () => {
        const wantOpen = tocPopover.hidden;
        closePopovers();
        if (wantOpen) {
            positionPopoverUnder(tocPopover, $('#tocBtn'));
            tocPopover.hidden = false;
            $('#tocBtn').classList.add('active');
            const active = $('#tocList .toc-item.active');
            if (active) active.scrollIntoView({ block: 'center' });
        }
    };

    $('#addBmBtn').onclick = () => addCurrentBookmark();

    $('#bmListBtn').onclick = () => {
        const wantOpen = bmPopover.hidden;
        closePopovers();
        if (wantOpen) {
            renderBookmarkList();
            positionPopoverUnder(bmPopover, $('#bmListBtn'));
            bmPopover.hidden = false;
            $('#bmListBtn').classList.add('active');
        }
    };

    $('#clearBmBtn').onclick = () => {
        if (!confirm('确定清空本书的全部书签吗？')) return;
        State.history.bookmarks = [];
        saveBookHistoryNow();
        renderBookmarkList();
    };

    function bindRangeAndNumber({ sliderId, inputId, prefKey, min, max, decimals = 0 }) {
        const slider = $(sliderId);
        const input = $(inputId);
        const normalize = (v) => {
            const clamped = Math.max(min, Math.min(max, v));
            return decimals > 0 ? Number(clamped.toFixed(decimals)) : Math.round(clamped);
        };

        slider.oninput = (e) => {
            State.prefs[prefKey] = normalize(Number(e.target.value));
            applyPrefs({ reanchor: true });
            savePrefsDebounced();
        };

        input.onfocus = () => input.select();

        input.oninput = () => {
            const raw = input.value.trim();
            if (raw === '') return;
            const num = Number(raw);
            if (!Number.isFinite(num) || num < min || num > max) return;
            State.prefs[prefKey] = normalize(num);
            applyPrefs({ reanchor: true, skipInput: input });
            savePrefsDebounced();
        };

        const commit = () => {
            const raw = input.value.trim();
            const num = Number(raw);
            if (raw !== '' && Number.isFinite(num)) {
                State.prefs[prefKey] = normalize(num);
                savePrefsDebounced();
            }
            applyPrefs({ reanchor: true });
        };

        input.onchange = commit;
        input.onblur = commit;
        input.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                commit();
                input.blur();
            } else if (e.key === 'Escape') {
                e.stopPropagation();
                applyPrefs({ reanchor: false });
                input.blur();
            }
        };
    }

    bindRangeAndNumber({ sliderId: '#fontSizeSlider', inputId: '#fzInput', prefKey: 'fontSize', min: 10, max: 60, decimals: 0 });
    bindRangeAndNumber({ sliderId: '#lineHeightSlider', inputId: '#lhInput', prefKey: 'lineHeight', min: 1.0, max: 4.0, decimals: 2 });
    bindRangeAndNumber({ sliderId: '#colWidthSlider', inputId: '#cwInput', prefKey: 'columnWidth', min: 200, max: 2000, decimals: 0 });

    topBar.querySelectorAll('.preset-btn').forEach(btn => {
        btn.onclick = () => {
            const th = THEMES[btn.dataset.theme];
            if (!th) return;
            State.prefs.theme = btn.dataset.theme;
            State.prefs.color = th.fg;
            State.prefs.backgroundColor = th.bg;
            applyPrefs({ reanchor: false });
            savePrefsDebounced();
        };
    });
    $('#fgColor').oninput = (e) => {
        State.prefs.color = e.target.value;
        State.prefs.theme = 'custom';
        applyPrefs({ reanchor: false });
        savePrefsDebounced();
    };
    $('#bgColor').oninput = (e) => {
        State.prefs.backgroundColor = e.target.value;
        State.prefs.theme = 'custom';
        applyPrefs({ reanchor: false });
        savePrefsDebounced();
    };

    $('#encodingSelect').onchange = (e) => {
        const enc = e.target.value;
        State.history.encoding = enc;
        saveBookHistoryNow();
        if (State.rawBytes) applyDecodedDocument(enc, { keepOffset: true });
    };

    scopeToggleBtn.onclick = () => {
        const bridge = window.top && window.top.__TXT_SEARCH_BRIDGE__;
        const next = State.searchScope === 'txt' ? 'global' : 'txt';
        syncScopeButtonUI(next);
        if (bridge && typeof bridge.setScope === 'function') {
            bridge.setScope(next, { rerun: true });
        }
    };

    $('#resetBtn').onclick = () => {
        State.prefs = { ...DEFAULT_PREFS };
        applyPrefs({ reanchor: true });
        writeJSON(PREFS_KEY, State.prefs);
    };

    $('#tocSearch').oninput = (e) => renderTocList(e.target.value);
    $('#tocList').onclick = (e) => {
        const row = e.target.closest && e.target.closest('.toc-item');
        if (!row) return;
        const ch = State.chapters[Number(row.dataset.chapterIdx)];
        if (ch) {
            scrollToCharOffset(ch.startOffset, { smooth: true, align: 'left' });
            closeTopBarAndPopovers();
        }
    };

    let resizeAnchor = null;
    const onResizeEnd = debounce(() => {
        if (resizeAnchor !== null) {
            scrollToCharOffset(resizeAnchor, { smooth: false, align: 'left' });
            resizeAnchor = null;
        }
        if (!tocPopover.hidden) positionPopoverUnder(tocPopover, $('#tocBtn'));
        if (!bmPopover.hidden) positionPopoverUnder(bmPopover, $('#bmListBtn'));
        updateProgressHud();
    }, 80);
    window.addEventListener('resize', () => {
        if (resizeAnchor === null && State.chunks.length > 0) resizeAnchor = captureCurrentCharOffset();
        onResizeEnd();
    });
}

// --- 拼音、摘抄与中击全屏 ---
function initSelectionTools() {
    attachSelectionTools({
        tooltipEl: pinyinTooltip,
        excerptBtnEl: excerptBtn,
        excerptLabel: '✏️ 摘抄',
        excerptDoneLabel: '✓ 已摘抄',
        doneDurationMs: 750,
        ignoreSelector: '#topBar, .tb-popover',
        onExcerpt: (text) => emitEvent('SAVE_EXCERPT', text, 'index')
    });
}

function initFullscreenControl() {
    document.body.addEventListener('mousedown', (e) => {
        if (e.button !== 1) return;
        if (e.target && e.target.closest && e.target.closest('#topBar, .tb-popover')) return;
        e.preventDefault();
        try {
            const pDoc = window.parent.document;
            if (!pDoc.fullscreenElement) {
                pDoc.documentElement.requestFullscreen().catch(() => { });
                emitEvent('lightbox', { status: '1' }, 'index');
            } else {
                if (pDoc.exitFullscreen) pDoc.exitFullscreen();
                emitEvent('lightbox', { status: '0' }, 'index');
            }
        } catch (_) { }
    });
}

// --- Wasm 书内检索、高亮与锚记跳转 ---
let activeHitHL = null;

function ensureActiveHitHighlightStyle() {
    if (!searchHighlightSupported()) return false;
    if (!document.getElementById('txt-active-hl-style')) {
        const st = document.createElement('style');
        st.id = 'txt-active-hl-style';
        st.textContent = '::highlight(txt-active-hit) { background-color: rgba(217, 119, 6, 0.82); color: #fff; }';
        document.head.appendChild(st);
    }
    if (!activeHitHL) {
        activeHitHL = new Highlight();
        activeHitHL.priority = 200;
    }
    return true;
}

function clearAllSearchHighlights() {
    resetSearchHighlights();
    publishSearchHighlights();
    if (activeHitHL) {
        activeHitHL.clear();
        if (window.CSS && CSS.highlights) CSS.highlights.delete('txt-active-hit');
    }
}

async function runBookSearch({ keyword, specs, noise, synonymsEnabled, adsPlan, token, cacheMeta }) {
    State.activeSearchToken = token;
    clearAllSearchHighlights();
    const isAds = !!(adsPlan && Array.isArray(adsPlan.terms) && adsPlan.terms.length > 0 && adsPlan.expr);
    if (!keyword || State.chunks.length === 0 || (!isAds && (!Array.isArray(specs) || specs.length === 0))) {
        State.lastSearch = null;
        return { totalHits: 0, shownHits: 0, truncated: false, groups: [] };
    }

    const useHL = searchHighlightSupported();
    const MAX_RECORDED_HITS = 1500;
    const MAX_HL_RANGES = 2000;

    const canCache = !!(State.bookKey && (!cacheMeta || cacheMeta.canCache !== false));
    const queryKey = canCache ? buildBookSearchCacheKey({
        bookSig: `txt:${State.detectedEncoding}:${State.rawText.length}`,
        algoVer: (cacheMeta && cacheMeta.algoVer) || 1,
        synVer: (cacheMeta && cacheMeta.synVer) || '',
        keyword,
        noise,
        useSyn: !!synonymsEnabled,
        adsPlan: isAds ? adsPlan : null
    }) : '';

    if (canCache && queryKey) {
        const cached = await BookDB.getSearch(State.bookKey, queryKey);
        if (token !== State.activeSearchToken) return null;
        if (cached && Array.isArray(cached.hits) && Array.isArray(cached.groupMeta)) {
            let hlCount = 0;
            const { groups, groupMap } = restoreCachedGroups(cached, {
                getGroupIdx: (h) => h.chapterIdx,
                onHit: (h) => {
                    if (!useHL || hlCount >= MAX_HL_RANGES) return;
                    const chunk = State.chunks[h.chunkIdx];
                    if (chunk && chunk.textNode && h.localEnd > h.localStart && h.localEnd <= chunk.text.length) {
                        try {
                            const r = new Range();
                            r.setStart(chunk.textNode, h.localStart);
                            r.setEnd(chunk.textNode, h.localEnd);
                            getSearchHighlight(h.noise).add(r);
                            hlCount++;
                        } catch (_) { }
                    }
                }
            });
            if (useHL) publishSearchHighlights();
            State.lastSearch = { keyword, isAds, hits: cached.hits, groups, groupMap };
            return {
                keyword,
                totalHits: cached.totalHits,
                shownHits: cached.hits.length,
                truncated: !!cached.truncated,
                groups
            };
        }
    }

    const sw = await waitForSharedWasm();
    if (token !== State.activeSearchToken) return null;
    if (!sw) throw new Error('Wasm 搜索引擎未就绪');
    const totalLen = Math.max(1, State.rawText.length);

    const hits = [];
    const groupMap = new Map();
    let totalHits = 0;
    let hlCount = 0;

    const recordChunkMatches = (chunk, ch, matchList) => {
        for (const m of matchList) {
            const localStart = m.start;
            const localEnd = m.end;
            const packedNoise = m.noise;
            totalHits++;

            if (useHL && hlCount < MAX_HL_RANGES && localEnd > localStart && localEnd <= chunk.text.length) {
                try {
                    const r = new Range();
                    r.setStart(chunk.textNode, localStart);
                    r.setEnd(chunk.textNode, localEnd);
                    getSearchHighlight(packedNoise).add(r);
                    hlCount++;
                } catch (_) { }
            }

            const charStart = chunk.startOffset + localStart;
            const charEnd = chunk.startOffset + localEnd;
            const pct = ((charStart / totalLen) * 100).toFixed(1) + '%';

            let g = groupMap.get(chunk.chapterIdx);
            if (!g) {
                g = {
                    type: 'txt-group',
                    path: `txt-group:${chunk.chapterIdx}`,
                    groupIndex: chunk.chapterIdx,
                    title: ch ? ch.title : `第 ${chunk.chapterIdx + 1} 节`,
                    percent: ch ? ch.percent : pct,
                    count: 0,
                    hits: []
                };
                groupMap.set(chunk.chapterIdx, g);
            }
            g.count++;

            if (hits.length < MAX_RECORDED_HITS) {
                const compact = buildCompactPreview(chunk.text, localStart, localEnd, packedNoise, matchList, { snapToNewline: true });
                const hitObj = {
                    hitIndex: hits.length,
                    chunkIdx: chunk.index,
                    chapterIdx: chunk.chapterIdx,
                    localStart,
                    localEnd,
                    charStart,
                    charEnd,
                    noise: packedNoise,
                    termIdx: typeof m.termIdx === 'number' ? m.termIdx : 0,
                    percent: pct,
                    preview: compact.preview,
                    highlights: compact.highlights
                };
                hits.push(hitObj);
                g.hits.push(hitObj);
            }
        }
    };

    if (isAds) {
        const chunksByChapter = new Map();
        for (const c of State.chunks) {
            let list = chunksByChapter.get(c.chapterIdx);
            if (!list) { list = []; chunksByChapter.set(c.chapterIdx, list); }
            list.push(c);
        }
        const { aborted } = await runSectionAdsScan({
            sw,
            adsPlan,
            sections: State.chapters,
            getUnits: (ch) => (chunksByChapter.get(ch.index) || []).map(chunk => ({ text: chunk.text, chunk })),
            isCancelled: () => token !== State.activeSearchToken,
            onUnitMatches: (u, ch, merged) => recordChunkMatches(u.chunk, ch, merged)
        });
        if (aborted) return null;
    } else {
        let sliceStart = performance.now();
        for (let ci = 0; ci < State.chunks.length; ci++) {
            if (token !== State.activeSearchToken) return null;
            const chunk = State.chunks[ci];
            const matches = collectWasmMatches(sw, chunk.text, specs, noise, 0);
            if (matches.length > 0) {
                recordChunkMatches(chunk, State.chapters[chunk.chapterIdx], matches);
            }
            if (performance.now() - sliceStart >= 10) {
                await new Promise(r => setTimeout(r, 0));
                sliceStart = performance.now();
            }
        }
    }

    if (token !== State.activeSearchToken) return null;
    if (useHL) publishSearchHighlights();

    const groups = Array.from(groupMap.values()).sort((a, b) => a.groupIndex - b.groupIndex);
    const truncated = totalHits > hits.length;
    State.lastSearch = { keyword, isAds, hits, groups, groupMap };

    if (canCache && queryKey) {
        BookDB.putSearch(State.bookKey, queryKey, 'txt', {
            keyword,
            isAds,
            totalHits,
            truncated,
            hits,
            groupMeta: packGroupMeta(groups)
        });
    }

    return {
        keyword,
        totalHits,
        shownHits: hits.length,
        truncated,
        groups
    };
}

function getTxtSnippets(path) {
    return resolveBookSnippets(State.lastSearch, path, {
        groupRadius: 58,
        groupMaxWindowChars: 180,
        hitRadius: 150,
        snapToNewline: true,
        getGroupIdx: (h) => h.chapterIdx,
        getUnitKey: (h) => h.chunkIdx,
        getUnitText: (h) => (State.chunks[h.chunkIdx] && State.chunks[h.chunkIdx].text) || ''
    });
}

function jumpToHitAnchor(hitIndex) {
    const last = State.lastSearch;
    if (!last) return;
    const hit = last.hits[hitIndex];
    if (!hit) return;
    const chunk = State.chunks[hit.chunkIdx];
    if (!chunk || !chunk.textNode) return;

    try {
        const range = document.createRange();
        range.setStart(chunk.textNode, hit.localStart);
        range.setEnd(chunk.textNode, Math.min(chunk.text.length, hit.localEnd));

        if (ensureActiveHitHighlightStyle()) {
            activeHitHL.clear();
            activeHitHL.add(range);
            CSS.highlights.set('txt-active-hit', activeHitHL);
        }

        const rect = range.getBoundingClientRect();
        const sr = stage.getBoundingClientRect();
        const target = stage.scrollLeft + (rect.left - sr.left) - (sr.width - rect.width) / 2;
        const maxScroll = Math.max(0, stage.scrollWidth - stage.clientWidth);
        const clamped = Math.max(0, Math.min(maxScroll, target));
        cancelSmoothScroll();
        stage.scrollLeft = clamped;
        updateProgressHud();
        saveBookHistoryDebounced();
        requestAnimationFrame(() => { try { flashHitPulse(range.getBoundingClientRect(), 'txt-hit-pulse', { minHeight: 20 }); } catch (_) { } });
    } catch (err) {
        console.warn('[TXT] 锚记跳转异常:', err);
    }
}

function registerWithMainSearch() {
    const bridge = window.top && window.top.__TXT_SEARCH_BRIDGE__;
    if (!bridge) return;
    State.provider = {
        title: State.title,
        path: State.fileUrl,
        runSearch: runBookSearch,
        getSnippets: getTxtSnippets,
        jumpTo: jumpToHitAnchor,
        clearHighlights: clearAllSearchHighlights,
        onScopeChange: syncScopeButtonUI
    };
    bridge.register(State.provider);
}

// --- 文档装载与启动引导 ---
function applyDecodedDocument(forcedEncoding, { keepOffset = false } = {}) {
    const prevOffset = keepOffset ? captureCurrentCharOffset() : (State.history.charOffset || 0);
    const { encoding, text } = decodeChineseBuffer(State.rawBytes, forcedEncoding);
    State.detectedEncoding = encoding;
    State.rawText = text;
    State.lastSearch = null;
    clearAllSearchHighlights();

    const sizeKB = (State.rawBytes.byteLength / 1024).toFixed(0);
    $('#fileMetaSub').textContent = `${sizeKB}KB · ${encoding.toUpperCase()}`;
    $('#encodingSelect').value = forcedEncoding || 'auto';

    parseChaptersAndBuildChunks(text);
    applyPrefs({ reanchor: false });
    updateBookmarkCountUI();

    requestAnimationFrame(() => {
        if (prevOffset > 0) {
            scrollToCharOffset(prevOffset, { smooth: false, align: 'left' });
        } else if (State.history.scrollLeft > 0 && !keepOffset) {
            stage.scrollLeft = State.history.scrollLeft;
        } else {
            stage.scrollLeft = 0;
        }
        updateProgressHud();
    });
}

window.addEventListener('pagehide', (e) => {
    saveBookHistoryNow();
    clearAllSearchHighlights();
    try {
        const bridge = window.top && window.top.__TXT_SEARCH_BRIDGE__;
        if (bridge && State.provider) bridge.unregister(State.provider);
    } catch (_) { }

});

window.addEventListener('pageshow', (e) => {
    if (e.persisted && State.chunks.length > 0) {
        registerWithMainSearch();
    }
});

async function bootstrap() {
    const savedPrefs = readJSON(PREFS_KEY);
    if (savedPrefs && typeof savedPrefs === 'object') {
        State.prefs = { ...DEFAULT_PREFS, ...savedPrefs };
        if (State.prefs.theme === 'parchment' || State.prefs.theme === 'paper' || State.prefs.theme === 'forest') {
            State.prefs.theme = 'light';
        }
    }
    applyPrefs({ reanchor: false });
    initTopBarEvents();
    initSelectionTools();
    initFullscreenControl();

    const params = new URLSearchParams(window.location.search);
    const rawFileUrl = (params.get('file') || '').trim();
    if (!rawFileUrl) {
        stage.innerHTML = '<div class="txt-loading">未指定 TXT 文件路径。</div>';
        return;
    }
    let safeFetchUrl = '';
    let decodedPathname = '';
    try {
        if (/\\/.test(rawFileUrl) || /^\/\//.test(rawFileUrl)) throw new Error('非法路径格式');
        const parsed = new URL(rawFileUrl, window.location.href);
        if (parsed.origin !== window.location.origin) throw new Error('禁止跨源加载 TXT');
        try { decodedPathname = decodeURIComponent(parsed.pathname); }
        catch (_) { decodedPathname = parsed.pathname; }
        const segs = decodedPathname.replace(/^\/+/, '').split('/');
        if (segs.length < 2 || segs[0].toLowerCase() !== 'ebook' || segs.some(s => !s || s === '.' || s === '..' || s.startsWith('.'))) {
            throw new Error('仅允许加载 /ebook/ 目录下的 TXT 文件');
        }
        if (!/\.txt$/i.test(decodedPathname)) throw new Error('仅支持 .txt 文件');
        safeFetchUrl = parsed.pathname;
    } catch (err) {
        const errEl = document.createElement('div');
        errEl.className = 'txt-loading';
        errEl.textContent = `无效的 TXT 文件路径：${err && err.message ? err.message : String(err)}`;
        stage.replaceChildren(errEl);
        return;
    }
    State.fileUrl = safeFetchUrl;
    State.bookKey = normalizeBookKey(decodedPathname);
    State.title = decodedPathname.split('/').pop() || 'Untitled.txt';
    State.historyKey = 'txt.history_' + (State.bookKey || State.title);
    const legacyHistoryKey = 'txt.history_' + State.title;
    document.title = State.title;
    $('#fileTitle').textContent = State.title;
    $('#fileTitle').title = State.title;

    const savedHist = readJSON(State.historyKey) || (State.historyKey !== legacyHistoryKey ? readJSON(legacyHistoryKey) : null);
    if (savedHist && typeof savedHist === 'object') {
        State.history = {
            ...State.history,
            ...savedHist,
            bookmarks: Array.isArray(savedHist.bookmarks) ? savedHist.bookmarks : []
        };
        if (!savedPrefs) {
            if (savedHist.fontSize) State.prefs.fontSize = Math.round(Number(savedHist.fontSize) * 16) || DEFAULT_PREFS.fontSize;
            if (savedHist.lineHeight) State.prefs.lineHeight = Number(savedHist.lineHeight) || DEFAULT_PREFS.lineHeight;
            if (savedHist.color) State.prefs.color = savedHist.color;
            if (savedHist.backgroundColor) State.prefs.backgroundColor = savedHist.backgroundColor;
            applyPrefs({ reanchor: false });
        }
    }
    updateBookmarkCountUI();

    try {
        const res = await fetch(safeFetchUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        State.rawBytes = await res.arrayBuffer();
        applyDecodedDocument(State.history.encoding || 'auto', { keepOffset: false });
        registerWithMainSearch();
    } catch (err) {
        const errEl = document.createElement('div');
        errEl.className = 'txt-loading';
        errEl.textContent = `无法加载文件：${err && err.message ? err.message : String(err)}`;
        stage.replaceChildren(errEl);
    }
}

if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', bootstrap, { once: true });
} else {
    bootstrap();
}
