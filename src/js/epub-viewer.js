/**
 * epub-viewer.js —— Bibi 章节安全加固、TOC 叶子分段、Wasm 书内搜索与瞬时定位
 */
import {
    SEARCH_HL_STYLE,
    SEARCH_SYN_HL_STYLE,
    SEARCH_SYN2_HL_STYLE,
    searchHlTier,
    searchHlBucket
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
import { getSelectionEndRect, placeFloatingBox } from './selection-tools.js';

const TIER_SIZE = SEARCH_HL_STYLE.length;
const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEMPLATE',
    'RT', 'RP', 'IFRAME', 'OBJECT', 'AUDIO', 'VIDEO'
]);
const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DETAILS', 'DIALOG',
    'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HGROUP', 'HR', 'LI',
    'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD',
    'TFOOT', 'TH', 'THEAD', 'TR', 'UL'
]);

const ITEM_HL_CSS = [
    ...SEARCH_HL_STYLE.map(([a, c], b) => `::highlight(epub-hl-${b}) { background-color: rgba(255, 235, 0, ${a}); color: ${c}; }`),
    ...SEARCH_SYN_HL_STYLE.map(([a, c], b) => `::highlight(epub-syn-${b}) { background-color: rgba(56, 189, 248, ${a}); color: ${c}; }`),
    ...SEARCH_SYN2_HL_STYLE.map(([a, c], b) => `::highlight(epub-syn2-${b}) { background-color: rgba(56, 189, 248, ${a}); color: ${c}; }`),
    '::highlight(epub-active-hit) { background-color: rgba(249, 115, 22, 0.85); color: #fff; }'
].join('\n');

function hlSlot(noise) {
    return searchHlTier(noise) * TIER_SIZE + searchHlBucket(noise);
}

function hlNameBySlot(slot) {
    if (slot < TIER_SIZE) return `epub-hl-${slot}`;
    if (slot < TIER_SIZE * 2) return `epub-syn-${slot - TIER_SIZE}`;
    return `epub-syn2-${slot - TIER_SIZE * 2}`;
}

const State = {
    opened: false,
    title: '',
    bookKey: '',
    items: [],
    totalChars: 0,
    sections: [],
    groupUnit: '节',
    activeSearchToken: 0,
    lastSearch: null,
    activeHit: null,
    searchScope: 'txt',
    scopeBtn: null,
    provider: null,
    boundDocs: new WeakSet(),
    highlightedItemIndices: new Set()
};

// --- BUS 通信、快捷键与顶部作用域按钮 ---
const bus = (window.top && window.top.SiteCore && typeof window.top.SiteCore.createBus === 'function')
    ? window.top.SiteCore.createBus('content', window)
    : null;
if (bus) {
    bus.on(({ type }) => {
        if (type === 'DESTROY_HIGHLIGHT') clearAllHighlights();
    });
}

function emitToIndex(type, payload) {
    if (bus) bus.emit(type, payload, 'index');
}

function getSearchBridge() {
    try {
        return window.top && (window.top.__DOC_SEARCH_BRIDGE__ || window.top.__TXT_SEARCH_BRIDGE__);
    } catch (_) {
        return null;
    }
}

function syncScopeUI(scope) {
    State.searchScope = scope === 'global' ? 'global' : 'txt';
    const btn = State.scopeBtn;
    if (!btn) return;
    const isGlobal = State.searchScope === 'global';
    btn.textContent = isGlobal ? '搜全站' : '搜本书';
    btn.classList.toggle('is-global', isGlobal);
    btn.title = isGlobal
        ? '当前为全站搜索，点击切回搜本书'
        : '当前为搜本书，点击切换为搜全站';
}

function openMainBookSearch({ forceBook = false } = {}) {
    const bridge = getSearchBridge();
    if (forceBook && bridge && typeof bridge.setScope === 'function' && State.searchScope !== 'txt') {
        bridge.setScope('txt', { rerun: false });
    }
    emitToIndex('quick_search', '');
}

function bindSearchHotkeysOnWindow(win) {
    if (!win) return;
    try {
        win.addEventListener('keydown', (e) => {
            const cmd = (e.ctrlKey || e.metaKey) && !e.altKey;
            if (cmd && (e.key === 'f' || e.key === 'F' || e.keyCode === 70)) {
                e.preventDefault();
                e.stopImmediatePropagation();
                openMainBookSearch({ forceBook: true });
                return;
            }
            if (e.key === '\\' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                const active = win.document && win.document.activeElement;
                const tag = (active && active.tagName || '').toUpperCase();
                if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !(active && active.isContentEditable)) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    openMainBookSearch({ forceBook: false });
                }
            }
        }, true);
    } catch (_) { }
}

bindSearchHotkeysOnWindow(window);

function mountMenuScopeButton() {
    if (State.scopeBtn && document.body.contains(State.scopeBtn)) return;
    const menuR = document.getElementById('bibi-menu-r');
    if (!menuR) return;

    const btn = document.createElement('button');
    btn.id = 'epubSearchScope';
    btn.type = 'button';
    btn.textContent = '搜本书';
    btn.title = '当前为搜本书，点击切换为搜全站';

    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend'].forEach((evt) => {
        btn.addEventListener(evt, (e) => { e.stopPropagation(); });
    });
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const bridge = getSearchBridge();
        const next = State.searchScope === 'txt' ? 'global' : 'txt';
        syncScopeUI(next);
        if (bridge && typeof bridge.setScope === 'function') {
            bridge.setScope(next, { rerun: true });
        }
    });

    menuR.insertBefore(btn, menuR.firstChild);
    State.scopeBtn = btn;
    syncScopeUI(State.searchScope);
}

// --- 章节安全加固与 DOM 文本提取 ---
function ensureItemHighlightStyle(doc) {
    if (!doc || !doc.head) return;
    if (doc.getElementById('epub-search-hl-style')) return;
    const st = doc.createElement('style');
    st.id = 'epub-search-hl-style';
    st.textContent = ITEM_HL_CSS;
    doc.head.appendChild(st);
}

function extractItemText(item) {
    const doc = item && item.contentDocument;
    const body = doc && doc.body;
    if (!body) {
        return { text: '', nodes: [], anchorOffsets: new Map() };
    }

    const parts = [];
    const nodes = [];
    const anchorOffsets = new Map();
    let offset = 0;

    const pushBreak = () => {
        if (offset > 0 && parts.length > 0 && !parts[parts.length - 1].endsWith('\n')) {
            parts.push('\n');
            offset += 1;
        }
    };

    const walk = (node, inPre) => {
        const nt = node.nodeType;
        if (nt === Node.TEXT_NODE) {
            const raw = node.nodeValue;
            if (!raw || raw.length === 0) return;
            // 非 <pre> 内的源码换行折为单空格（保持 1:1 UTF-16 长度），避免把同段内词句误截断
            const str = inPre ? raw : raw.replace(/[\r\n]/g, ' ');
            const start = offset;
            parts.push(str);
            offset += str.length;
            nodes.push({ node, start, end: offset });
            return;
        }
        if (nt !== Node.ELEMENT_NODE) return;

        const tag = node.tagName ? node.tagName.toUpperCase() : '';
        if (SKIP_TAGS.has(tag)) return;
        if (node.id === 'excerpt-pop-btn') return;
        if (node.classList && node.classList.contains('pinyin-tooltip')) return;

        if (tag === 'BR') {
            pushBreak();
            return;
        }

        const isBlock = BLOCK_TAGS.has(tag);
        if (isBlock) pushBreak();

        if (node.id && !anchorOffsets.has(node.id)) {
            anchorOffsets.set(node.id, offset);
        }
        if (tag === 'A') {
            const nm = node.getAttribute('name');
            if (nm && !anchorOffsets.has(nm)) anchorOffsets.set(nm, offset);
        }
        const nextPre = inPre || tag === 'PRE';
        for (let child = node.firstChild; child; child = child.nextSibling) {
            walk(child, nextPre);
        }
        if (isBlock) pushBreak();
    };

    walk(body, false);
    return { text: parts.join(''), nodes, anchorOffsets };
}

function hardenChapterDocument(doc) {
    if (!doc || doc._epubHardened) return;
    doc._epubHardened = true;
    if (doc.head && !doc.querySelector('meta[http-equiv="Content-Security-Policy"]')) {
        const meta = doc.createElement('meta');
        meta.httpEquiv = 'Content-Security-Policy';
        meta.content = "script-src 'none'; object-src 'none';";
        doc.head.prepend(meta);
    }
    doc.querySelectorAll('script, iframe, object, embed').forEach(el => el.remove());
    doc.querySelectorAll('*').forEach(el => {
        for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            if (name.startsWith('on') || ((name === 'href' || name === 'src') && /^\s*javascript:/i.test(attr.value))) {
                el.removeAttribute(attr.name);
            }
        }
    });
}

// --- 外层接管：单字拼音、多字摘抄、灯箱手势与 VirtualCursor 穿透 ---
let epubPinyinTip = null;
let epubExcerptBtn = null;
let epubActiveSelWin = null;
let epubLastExcerptText = '';

function ensureOuterSelectionUI() {
    if (!epubPinyinTip) {
        epubPinyinTip = document.getElementById('epub-pinyin-tooltip') || document.createElement('div');
        epubPinyinTip.id = 'epub-pinyin-tooltip';
        epubPinyinTip.className = 'pinyin-tooltip';
        if (!epubPinyinTip.isConnected) document.body.appendChild(epubPinyinTip);
    }
    if (!epubExcerptBtn) {
        epubExcerptBtn = document.getElementById('excerpt-pop-btn') || document.createElement('div');
        epubExcerptBtn.id = 'excerpt-pop-btn';
        epubExcerptBtn.textContent = '✏️';
        if (!epubExcerptBtn.isConnected) document.body.appendChild(epubExcerptBtn);
    }
}

function hideOuterSelectionUI() {
    if (epubPinyinTip) epubPinyinTip.style.display = 'none';
    if (epubExcerptBtn) epubExcerptBtn.style.display = 'none';
    epubLastExcerptText = '';
    epubActiveSelWin = null;
}

function isOuterControlTarget(target) {
    return !!(target && target.closest && target.closest('#excerpt-pop-btn, #epubSearchScope'));
}

function doEpubExcerpt() {
    if (!epubActiveSelWin || !epubExcerptBtn) return;
    let sel = null;
    try { sel = epubActiveSelWin.getSelection(); } catch (_) { }
    const text = sel ? sel.toString().trim() : '';
    if (Array.from(text).length <= 1) return;
    emitToIndex('SAVE_EXCERPT', text);
    const prevWin = epubActiveSelWin;
    epubExcerptBtn.textContent = '✅ 已摘抄';
    epubExcerptBtn.classList.add('is-done');
    setTimeout(() => {
        if (epubExcerptBtn) {
            epubExcerptBtn.style.display = 'none';
            epubExcerptBtn.textContent = '✏️';
            epubExcerptBtn.classList.remove('is-done');
        }
        try {
            const s = prevWin && prevWin.getSelection && prevWin.getSelection();
            if (s) s.removeAllRanges();
        } catch (_) { }
        epubLastExcerptText = '';
        epubActiveSelWin = null;
    }, 800);
}

function toggleBibiLightbox(e) {
    if (e) e.preventDefault();
    const topWin = window.top || window;
    const now = Date.now();
    if (topWin.__bibi_lightbox_toggle_ts && (now - topWin.__bibi_lightbox_toggle_ts) < 350) return;
    topWin.__bibi_lightbox_toggle_ts = now;

    let sideHidden = false;
    try {
        const sideEl = topWin.document && topWin.document.getElementById('side');
        sideHidden = !!(sideEl && sideEl.classList.contains('hide'));
    } catch (_) { }
    const nextOn = !(sideHidden || !!topWin.__bibi_lightbox_on);
    topWin.__bibi_lightbox_on = nextOn;
    try {
        document.documentElement.classList.toggle('__bibi_lightbox_on', nextOn);
    } catch (_) { }
    emitToIndex('lightbox', { status: nextOn ? '1' : '0' });
}

function initOuterInteractionLayer() {
    ensureOuterSelectionUI();

    ['mousedown', 'mouseup', 'click', 'touchstart', 'touchend', 'pointerdown', 'pointerup'].forEach((evt) => {
        window.addEventListener(evt, (e) => {
            if (e.target && e.target.closest && e.target.closest('#excerpt-pop-btn')) {
                e.stopPropagation();
                e.stopImmediatePropagation();
                if (evt === 'mousedown') e.preventDefault();
                if (evt === 'click') doEpubExcerpt();
            }
        }, true);
    });

    document.addEventListener('mousedown', (e) => {
        if (isOuterControlTarget(e.target)) return;
        hideOuterSelectionUI();
        if (e.button === 1) toggleBibiLightbox(e);
    }, true);

    document.addEventListener('contextmenu', (e) => {
        if (isOuterControlTarget(e.target)) return;
        if (e.isTrusted) return;
        toggleBibiLightbox(e);
    }, true);

    document.addEventListener('bibi:is-scrolling', hideOuterSelectionUI);
    document.addEventListener('bibi:changed-view', hideOuterSelectionUI);
}

function installVirtualCursorProxy() {
    if (window.top === window.self || !window.top || !window.top.VirtualCursor) return;
    window.top.VirtualCursor.attach(window);
    const outerHandler = typeof window.handleSimPointer === 'function' ? window.handleSimPointer : null;
    let lastTarget = null;

    const findItemIframeAt = (x, y) => {
        const el = document.elementFromPoint(x, y);
        if (!el) return null;
        if (el.closest && el.closest('#excerpt-pop-btn, #epubSearchScope, #bibi-menu, #bibi-panel, .bibi-subpanel')) {
            return null;
        }
        if (el.tagName === 'IFRAME' && el.classList.contains('item')) return el;
        const box = el.closest ? el.closest('.item-box, .item, .spread-box') : null;
        if (box && box.querySelector) return box.querySelector('iframe.item');
        return null;
    };

    const toLocalCoord = (iframeEl, x, y) => {
        const rect = iframeEl.getBoundingClientRect();
        const cs = getComputedStyle(iframeEl);
        const padLeft = parseFloat(cs.paddingLeft) || 0;
        const padTop = parseFloat(cs.paddingTop) || 0;
        const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
        const borderTop = parseFloat(cs.borderTopWidth) || 0;
        const scaleX = rect.width / (iframeEl.offsetWidth || rect.width) || 1;
        const scaleY = rect.height / (iframeEl.offsetHeight || rect.height) || 1;
        const contentLeft = rect.left + (borderLeft + padLeft) * scaleX;
        const contentTop = rect.top + (borderTop + padTop) * scaleY;
        return {
            x: (x - contentLeft) / scaleX,
            y: (y - contentTop) / scaleY
        };
    };

    const forwardLeave = (target) => {
        if (target && target.contentWindow && typeof target.contentWindow.handleSimPointer === 'function') {
            try { target.contentWindow.handleSimPointer({ op: 'leave' }); } catch (_) { }
        }
    };

    window.handleSimPointer = function (payload) {
        const { op, x, y } = payload || {};
        if (op === 'enter') return;
        if (op === 'leave') {
            forwardLeave(lastTarget);
            lastTarget = null;
            if (outerHandler) {
                try { outerHandler({ op: 'leave' }); } catch (_) { }
            }
            return;
        }

        const itemIframe = findItemIframeAt(x, y);
        if (!itemIframe || !itemIframe.contentWindow) {
            forwardLeave(lastTarget);
            lastTarget = null;
            if (outerHandler) outerHandler(payload);
            return;
        }

        try {
            if (!itemIframe.contentWindow._vcAttached && window.top && window.top.VirtualCursor) {
                window.top.VirtualCursor.attach(itemIframe.contentWindow);
            }
        } catch (_) { }

        if (typeof itemIframe.contentWindow.handleSimPointer !== 'function') {
            forwardLeave(lastTarget);
            lastTarget = null;
            if (outerHandler) outerHandler(payload);
            return;
        }

        if (itemIframe !== lastTarget) {
            forwardLeave(lastTarget);
            if (outerHandler) {
                try { outerHandler({ op: 'leave' }); } catch (_) { }
            }
            lastTarget = itemIframe;
        }

        const local = toLocalCoord(itemIframe, x, y);
        itemIframe.contentWindow.handleSimPointer(Object.assign({}, payload, local));
    };
}

function bindChapterInteractions(item) {
    const doc = item && item.contentDocument;
    const win = item && item.contentWindow;
    if (!doc || !win) return;

    ensureOuterSelectionUI();

    try {
        if (window.top && window.top.VirtualCursor) {
            window.top.VirtualCursor.attach(win);
        }
    } catch (_) { }

    doc.addEventListener('mousedown', (e) => {
        hideOuterSelectionUI();
        if (e.button === 1) toggleBibiLightbox(e);
    }, true);

    doc.addEventListener('contextmenu', (e) => {
        if (e.isTrusted) return;
        toggleBibiLightbox(e);
    }, true);

    doc.addEventListener('mouseup', (e) => {
        setTimeout(() => {
            if (!item.isConnected || item.contentDocument !== doc) return;
            let sel = null;
            try { sel = win.getSelection(); } catch (_) { }
            const text = sel ? sel.toString().trim() : '';
            if (!text || !sel || !sel.rangeCount) {
                hideOuterSelectionUI();
                return;
            }
            const chars = Array.from(text);
            if (chars.length === 1) {
                if (epubExcerptBtn) epubExcerptBtn.style.display = 'none';
                epubLastExcerptText = '';
                epubActiveSelWin = null;
                const dict = window.top && window.top.pinyinData;
                const py = dict && dict[chars[0]];
                if (py && epubPinyinTip) {
                    const rangeRect = sel.getRangeAt(0).getBoundingClientRect();
                    const localRect = (rangeRect && (rangeRect.width > 0 || rangeRect.height > 0))
                        ? rangeRect
                        : getSelectionEndRect(sel, e, doc);
                    if (localRect) {
                        const outerRect = toOuterViewportRect(item, localRect);
                        epubPinyinTip.textContent = py;
                        placeFloatingBox(epubPinyinTip, outerRect, { placement: 'above', fallbackWidth: 48, fallbackHeight: 24 });
                    }
                } else if (epubPinyinTip) {
                    epubPinyinTip.style.display = 'none';
                }
                return;
            }

            if (epubPinyinTip) epubPinyinTip.style.display = 'none';
            if (text !== epubLastExcerptText || epubActiveSelWin !== win) {
                const localEnd = getSelectionEndRect(sel, e, doc);
                if (localEnd && epubExcerptBtn) {
                    const outerEnd = toOuterViewportRect(item, localEnd);
                    placeFloatingBox(epubExcerptBtn, outerEnd, { placement: 'below', fallbackWidth: 36, fallbackHeight: 24 });
                    epubLastExcerptText = text;
                    epubActiveSelWin = win;
                }
            }
        }, 10);
    }, true);
}

function prepareItemForSearch(item) {
    if (!item || item.IsPlaceholder || !item.contentDocument || !item.contentWindow) return;
    const doc = item.contentDocument;
    hardenChapterDocument(doc);
    ensureItemHighlightStyle(doc);
    if (!State.boundDocs.has(doc)) {
        State.boundDocs.add(doc);
        bindSearchHotkeysOnWindow(item.contentWindow);
        bindChapterInteractions(item);
    }
}

// --- 全文索引与 TOC 叶子分段 ---
function resolveAnchorOffset(itemData, rawSelector) {
    if (!itemData || !rawSelector || typeof rawSelector !== 'string') return 0;
    let id = rawSelector.replace(/^#/, '');
    if (!id) return 0;
    if (itemData.anchorOffsets.has(id)) return itemData.anchorOffsets.get(id);
    try {
        const dec = decodeURIComponent(id);
        if (itemData.anchorOffsets.has(dec)) return itemData.anchorOffsets.get(dec);
        id = dec;
    } catch (_) { }

    const doc = itemData.item && itemData.item.contentDocument;
    const el = doc && doc.getElementById(id);
    if (el && itemData.nodes.length > 0) {
        for (const n of itemData.nodes) {
            const rel = el.compareDocumentPosition(n.node);
            if (rel & (Node.DOCUMENT_POSITION_CONTAINED_BY | Node.DOCUMENT_POSITION_FOLLOWING)) {
                return n.start;
            }
        }
    }
    return 0;
}

function buildLeafTocSections() {
    const totalLen = Math.max(1, State.totalChars);
    const navWrap = window.I && window.I.Panel && window.I.Panel.BookInfo && window.I.Panel.BookInfo.Navigation;
    const tocNav = navWrap && (navWrap.querySelector('nav.bibi-nav-toc') || navWrap.querySelector('nav'));
    const rawEntries = [];

    if (tocNav) {
        let order = 0;
        const walkList = (container, depth) => {
            const lis = container.querySelectorAll(':scope > ol > li, :scope > ul > li');
            for (const li of lis) {
                const ownLink = Array.from(li.children).find(el => el.tagName === 'A') || null;
                const childLists = Array.from(li.children).filter(el => el.tagName === 'OL' || el.tagName === 'UL');
                const childLinksCount = childLists.reduce((sum, ul) => sum + ul.querySelectorAll('a').length, 0);
                const isLeaf = childLinksCount === 0;

                if (ownLink && ownLink.Destination && typeof ownLink.Destination.ItemIndex === 'number') {
                    const itemIdx = ownLink.Destination.ItemIndex;
                    const itemData = State.items[itemIdx];
                    const title = (ownLink.textContent || '').replace(/\s+/g, ' ').trim();
                    if (itemData && title) {
                        const localOffset = ownLink.Destination.ElementSelector
                            ? resolveAnchorOffset(itemData, ownLink.Destination.ElementSelector)
                            : 0;
                        const globalPos = itemData.globalStart + localOffset;
                        rawEntries.push({
                            title,
                            itemIndex: itemIdx,
                            localOffset,
                            globalPos,
                            isLeaf,
                            depth,
                            order: order++
                        });
                    }
                }

                for (const childList of childLists) {
                    walkList(li, depth + 1);
                    break;
                }
            }
        };
        walkList(tocNav, 0);

        if (rawEntries.length === 0) {
            const allLinks = tocNav.querySelectorAll('a');
            allLinks.forEach((a, idx) => {
                if (!a.Destination || typeof a.Destination.ItemIndex !== 'number') return;
                const itemIdx = a.Destination.ItemIndex;
                const itemData = State.items[itemIdx];
                const title = (a.textContent || '').replace(/\s+/g, ' ').trim();
                if (!itemData || !title) return;
                const localOffset = a.Destination.ElementSelector
                    ? resolveAnchorOffset(itemData, a.Destination.ElementSelector)
                    : 0;
                const li = a.closest('li');
                const isLeaf = !li || li.querySelectorAll('li a').length === 0;
                rawEntries.push({
                    title,
                    itemIndex: itemIdx,
                    localOffset,
                    globalPos: itemData.globalStart + localOffset,
                    isLeaf,
                    depth: 0,
                    order: idx
                });
            });
        }
    }

    if (rawEntries.length > 0) {
        rawEntries.sort((a, b) =>
            (a.globalPos - b.globalPos)
            || (Number(a.isLeaf) - Number(b.isLeaf))
            || (a.depth - b.depth)
            || (a.order - b.order)
        );
        const dedup = [];
        for (const ent of rawEntries) {
            if (dedup.length > 0 && Math.abs(ent.globalPos - dedup[dedup.length - 1].globalPos) <= 2) {
                dedup[dedup.length - 1] = ent;
            } else {
                dedup.push(ent);
            }
        }

        const sections = [];
        if (dedup[0].globalPos > 60) {
            sections.push({
                index: 0,
                title: '封面 / 开头',
                startGlobal: 0,
                endGlobal: dedup[0].globalPos,
                percent: '0.0%'
            });
        }
        for (let i = 0; i < dedup.length; i++) {
            const startGlobal = dedup[i].globalPos;
            const endGlobal = i + 1 < dedup.length ? dedup[i + 1].globalPos : State.totalChars;
            sections.push({
                index: sections.length,
                title: dedup[i].title,
                startGlobal,
                endGlobal,
                percent: ((startGlobal / totalLen) * 100).toFixed(1) + '%'
            });
        }
        State.sections = sections;
        State.groupUnit = '节';
        return;
    }

    const sections = [];
    const nonEmptyItems = State.items.filter(it => it && it.text.trim().length > 0);
    if (nonEmptyItems.length <= 2 && State.totalChars > 36000) {
        const SEG_SIZE = 18000;
        let segNo = 1;
        for (const it of nonEmptyItems) {
            let pos = 0;
            while (pos < it.text.length) {
                let next = Math.min(it.text.length, pos + SEG_SIZE);
                if (next < it.text.length) {
                    const nl = it.text.indexOf('\n', next);
                    if (nl !== -1 && nl - next < 2000) next = nl + 1;
                }
                const startGlobal = it.globalStart + pos;
                const pct = ((startGlobal / totalLen) * 100).toFixed(1) + '%';
                sections.push({
                    index: sections.length,
                    title: `第 ${segNo} 段`,
                    startGlobal,
                    endGlobal: it.globalStart + next,
                    percent: pct
                });
                pos = next;
                segNo++;
            }
        }
        State.sections = sections;
        State.groupUnit = '段';
        return;
    }

    for (const it of State.items) {
        if (!it) continue;
        let title = '';
        const doc = it.item && it.item.contentDocument;
        if (doc && doc.body) {
            const h = doc.body.querySelector('h1, h2, h3, h4');
            if (h) title = (h.textContent || '').replace(/\s+/g, ' ').trim();
        }
        if (!title) title = `第 ${it.itemIndex + 1} 节`;
        if (title.length > 44) title = title.slice(0, 44) + '…';
        sections.push({
            index: sections.length,
            title,
            startGlobal: it.globalStart,
            endGlobal: it.globalEnd,
            percent: ((it.globalStart / totalLen) * 100).toFixed(1) + '%'
        });
    }
    State.sections = sections;
    State.groupUnit = '节';
}

function getSectionAtGlobalOffset(globalOffset) {
    const secs = State.sections;
    if (!secs || secs.length === 0) {
        return { index: 0, title: '正文', startGlobal: 0, endGlobal: State.totalChars, percent: '0.0%' };
    }
    let lo = 0, hi = secs.length - 1, ans = secs[0];
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (secs[mid].startGlobal <= globalOffset) { ans = secs[mid]; lo = mid + 1; }
        else hi = mid - 1;
    }
    return ans;
}

function buildBookIndex() {
    const rawItems = (window.R && Array.isArray(window.R.Items)) ? window.R.Items : [];
    State.items = new Array(rawItems.length);
    let cursor = 0;

    for (let i = 0; i < rawItems.length; i++) {
        const item = rawItems[i];
        prepareItemForSearch(item);
        const extracted = (!item || item.IsPlaceholder || !item.contentDocument)
            ? { text: '', nodes: [], anchorOffsets: new Map() }
            : extractItemText(item);
        const start = cursor;
        cursor += extracted.text.length;
        State.items[i] = {
            itemIndex: i,
            item,
            text: extracted.text,
            nodes: extracted.nodes,
            anchorOffsets: extracted.anchorOffsets,
            globalStart: start,
            globalEnd: cursor
        };
    }
    State.totalChars = cursor;
    buildLeafTocSections();
}

function recomputeBookOffsets() {
    let cursor = 0;
    for (let i = 0; i < State.items.length; i++) {
        const it = State.items[i];
        if (!it) continue;
        it.globalStart = cursor;
        cursor += it.text.length;
        it.globalEnd = cursor;
    }
    State.totalChars = cursor;
    buildLeafTocSections();
}

async function ensureAllItemsLoadedForSearch(token, reportStatus) {
    const pending = [];
    for (let i = 0; i < State.items.length; i++) {
        const entry = State.items[i];
        const item = entry && entry.item;
        if (item && (item.IsPlaceholder || !item.contentDocument) && !entry.text) {
            pending.push(entry);
        }
    }
    if (pending.length === 0) return { complete: true, aborted: false };

    const pageObs = window.I && window.I.PageObserver;
    if (!pageObs || typeof pageObs.turnItem !== 'function') {
        return { complete: false, aborted: false };
    }

    let loadedAny = false;
    let failedCount = 0;
    for (let k = 0; k < pending.length; k++) {
        if (token !== State.activeSearchToken) return { complete: false, aborted: true };
        if (typeof reportStatus === 'function') {
            reportStatus(`正在加载未展开章节 ${k + 1}/${pending.length}...`);
        }
        const entry = pending[k];
        const item = entry.item;
        try {
            await pageObs.turnItem(item, { Up: true });
            if (token !== State.activeSearchToken) return { complete: false, aborted: true };
            prepareItemForSearch(item);
            if (!item.IsPlaceholder && item.contentDocument) {
                const extracted = extractItemText(item);
                entry.text = extracted.text;
                entry.nodes = extracted.nodes;
                entry.anchorOffsets = extracted.anchorOffsets;
                loadedAny = true;
            } else {
                failedCount++;
            }
        } catch (_) {
            failedCount++;
        }
    }

    if (loadedAny) recomputeBookOffsets();
    return { complete: failedCount === 0, aborted: false };
}

// --- 章节 iframe 高亮绘制 ---
function clearItemHighlights(itemIndex) {
    const itemData = State.items[itemIndex];
    const win = itemData && itemData.item && itemData.item.contentWindow;
    if (!win || !win.CSS || !win.CSS.highlights) return;
    for (let slot = 0; slot < TIER_SIZE * 3; slot++) {
        win.CSS.highlights.delete(hlNameBySlot(slot));
    }
    win.CSS.highlights.delete('epub-active-hit');
}

function clearAllHighlights() {
    for (const idx of State.highlightedItemIndices) {
        clearItemHighlights(idx);
    }
    State.highlightedItemIndices.clear();
    if (State.activeHit) {
        clearItemHighlights(State.activeHit.itemIndex);
        State.activeHit = null;
    }
}

function mapSpanToItemRanges(itemData, matchStart, matchEnd) {
    const ranges = [];
    const nodes = itemData && itemData.nodes;
    const doc = itemData && itemData.item && itemData.item.contentDocument;
    if (!doc || !Array.isArray(nodes) || nodes.length === 0) return ranges;

    let lo = 0, hi = nodes.length - 1, idx = nodes.length;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (nodes[mid].end > matchStart) { idx = mid; hi = mid - 1; }
        else lo = mid + 1;
    }

    for (let i = idx; i < nodes.length; i++) {
        const entry = nodes[i];
        if (entry.start >= matchEnd) break;
        const node = entry.node;
        if (!node || !node.isConnected) continue;
        const from = Math.max(0, matchStart - entry.start);
        const to = Math.min(node.length, matchEnd - entry.start);
        if (to > from) {
            try {
                const r = doc.createRange();
                r.setStart(node, from);
                r.setEnd(node, to);
                ranges.push(r);
            } catch (_) { }
        }
    }
    return ranges;
}

function paintItemHighlights(itemIndex) {
    const last = State.lastSearch;
    if (!last) return;
    const itemData = State.items[itemIndex];
    const item = itemData && itemData.item;
    const win = item && item.contentWindow;
    const doc = item && item.contentDocument;
    const HighlightCtor = (win && win.Highlight) || window.Highlight;
    if (!win || !doc || !win.CSS || !win.CSS.highlights || typeof HighlightCtor === 'undefined') return;

    ensureItemHighlightStyle(doc);
    clearItemHighlights(itemIndex);

    const itemHits = last.itemHitsMap.get(itemIndex);
    if (!itemHits || itemHits.length === 0) return;

    const pools = new Array(TIER_SIZE * 3).fill(null);
    const MAX_RANGES_PER_ITEM = 1000;
    let count = 0;

    for (const hit of itemHits) {
        if (count >= MAX_RANGES_PER_ITEM) break;
        const slot = hlSlot(hit.noise);
        if (!pools[slot]) {
            const h = new HighlightCtor();
            const tier = Math.floor(slot / TIER_SIZE);
            const bucket = slot % TIER_SIZE;
            h.priority = tier === 0 ? (100 - bucket * 10) : (tier === 1 ? (40 - bucket * 5) : (20 - bucket * 3));
            pools[slot] = h;
        }
        const ranges = mapSpanToItemRanges(itemData, hit.localStart, hit.localEnd);
        for (const r of ranges) {
            pools[slot].add(r);
            count++;
        }
    }

    for (let slot = 0; slot < pools.length; slot++) {
        if (pools[slot] && pools[slot].size > 0) {
            win.CSS.highlights.set(hlNameBySlot(slot), pools[slot]);
        }
    }

    if (State.activeHit && State.activeHit.itemIndex === itemIndex) {
        const activeRanges = mapSpanToItemRanges(itemData, State.activeHit.localStart, State.activeHit.localEnd);
        if (activeRanges.length > 0) {
            const ah = new HighlightCtor();
            ah.priority = 200;
            for (const r of activeRanges) ah.add(r);
            win.CSS.highlights.set('epub-active-hit', ah);
        }
    }
    State.highlightedItemIndices.add(itemIndex);
}

// --- Wasm 书内搜索与摘要生成 ---
async function runEpubSearch({ keyword, specs, noise, synonymsEnabled, adsPlan, token, reportStatus, cacheMeta }) {
    State.activeSearchToken = token;
    clearAllHighlights();

    const isAds = !!(adsPlan && Array.isArray(adsPlan.terms) && adsPlan.terms.length > 0 && adsPlan.expr);
    if (!keyword || (!isAds && (!Array.isArray(specs) || specs.length === 0))) {
        State.lastSearch = null;
        return { totalHits: 0, shownHits: 0, truncated: false, groups: [], groupUnit: State.groupUnit };
    }

    const loadState = await ensureAllItemsLoadedForSearch(token, reportStatus);
    if (loadState.aborted || token !== State.activeSearchToken) return null;

    if (State.totalChars === 0) {
        State.lastSearch = null;
        return {
            keyword,
            totalHits: 0,
            shownHits: 0,
            truncated: false,
            groups: [],
            groupUnit: State.groupUnit,
            statusMsg: '该 EPUB 无可检索文本（可能为纯图版）'
        };
    }

    const canCache = !!(loadState.complete && State.bookKey && (!cacheMeta || cacheMeta.canCache !== false));
    const queryKey = canCache ? buildBookSearchCacheKey({
        bookSig: `epub:${State.items.length}:${State.totalChars}:${State.sections.length}`,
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
            const itemHitsMap = new Map();
            const hasExplicitItemHits = Array.isArray(cached.itemHitsEntries);
            if (hasExplicitItemHits) {
                for (const [idx, arr] of cached.itemHitsEntries) itemHitsMap.set(idx, arr);
            }
            const { groups, groupMap } = restoreCachedGroups(cached, {
                getGroupIdx: (h) => h.sectionIdx,
                onHit: hasExplicitItemHits ? null : (h) => {
                    let iArr = itemHitsMap.get(h.itemIndex);
                    if (!iArr) { iArr = []; itemHitsMap.set(h.itemIndex, iArr); }
                    iArr.push({ localStart: h.localStart, localEnd: h.localEnd, noise: h.noise });
                }
            });
            State.lastSearch = { keyword, isAds, wasmKeywords: [], noise, hits: cached.hits, groups, groupMap, itemHitsMap };
            for (const itemIdx of itemHitsMap.keys()) paintItemHighlights(itemIdx);
            return {
                keyword,
                totalHits: cached.totalHits,
                shownHits: cached.hits.length,
                truncated: !!cached.truncated,
                groups,
                groupUnit: cached.groupUnit || State.groupUnit
            };
        }
    }

    const sw = await waitForSharedWasm();
    if (token !== State.activeSearchToken) return null;
    if (!sw) throw new Error('Wasm 搜索引擎未就绪');

    if (typeof reportStatus === 'function') reportStatus('搜索中...');
    const MAX_RECORDED_HITS = 1500;
    const totalLen = Math.max(1, State.totalChars);

    const hits = [];
    const groupMap = new Map();
    const itemHitsMap = new Map();
    let totalHits = 0;

    const recordItemMatches = (itemData, matchList, fixedSec = null) => {
        let iHits = itemHitsMap.get(itemData.itemIndex);
        if (!iHits) { iHits = []; itemHitsMap.set(itemData.itemIndex, iHits); }

        for (const m of matchList) {
            const localStart = m.start;
            const localEnd = m.end;
            const packedNoise = m.noise;
            totalHits++;

            iHits.push({ localStart, localEnd, noise: packedNoise });

            const globalStart = itemData.globalStart + localStart;
            const sec = fixedSec || getSectionAtGlobalOffset(globalStart);
            const pct = ((globalStart / totalLen) * 100).toFixed(1) + '%';

            let g = groupMap.get(sec.index);
            if (!g) {
                g = {
                    type: 'txt-group',
                    path: `txt-group:${sec.index}`,
                    groupIndex: sec.index,
                    title: sec.title,
                    percent: sec.percent,
                    count: 0,
                    hits: []
                };
                groupMap.set(sec.index, g);
            }
            g.count++;

            if (hits.length < MAX_RECORDED_HITS) {
                const compact = buildCompactPreview(itemData.text, localStart, localEnd, packedNoise, matchList, { snapToNewline: true });
                const hitObj = {
                    hitIndex: hits.length,
                    itemIndex: itemData.itemIndex,
                    sectionIdx: sec.index,
                    localStart,
                    localEnd,
                    globalStart,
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

    let wasmKeywords = [];

    if (isAds) {
        const secs = (State.sections && State.sections.length > 0)
            ? State.sections
            : [{ index: 0, title: '正文', startGlobal: 0, endGlobal: State.totalChars, percent: '0.0%' }];
        let itemCursor = 0;
        const { aborted } = await runSectionAdsScan({
            sw,
            adsPlan,
            sections: secs,
            getUnits: (sec) => {
                if (sec.endGlobal <= sec.startGlobal) return [];
                while (itemCursor < State.items.length && (!State.items[itemCursor] || State.items[itemCursor].globalEnd <= sec.startGlobal)) {
                    itemCursor++;
                }
                const slices = [];
                for (let idx = itemCursor; idx < State.items.length; idx++) {
                    const it = State.items[idx];
                    if (!it) continue;
                    if (it.globalStart >= sec.endGlobal) break;
                    if (!it.text || it.globalEnd <= sec.startGlobal) continue;
                    const sliceStartOff = Math.max(0, sec.startGlobal - it.globalStart);
                    const sliceEndOff = Math.min(it.text.length, sec.endGlobal - it.globalStart);
                    if (sliceEndOff > sliceStartOff) {
                        const text = (sliceStartOff === 0 && sliceEndOff === it.text.length)
                            ? it.text
                            : it.text.slice(sliceStartOff, sliceEndOff);
                        slices.push({ itemData: it, offsetShift: sliceStartOff, text });
                    }
                }
                return slices;
            },
            isCancelled: () => token !== State.activeSearchToken,
            onUnitMatches: (u, sec, merged) => recordItemMatches(u.itemData, merged, sec)
        });
        if (aborted) return null;
    } else {
        wasmKeywords = specs;
        let sliceStart = performance.now();
        for (let i = 0; i < State.items.length; i++) {
            if (token !== State.activeSearchToken) return null;
            const itemData = State.items[i];
            if (!itemData || !itemData.text) continue;

            const matches = collectWasmMatches(sw, itemData.text, wasmKeywords, noise, 0);
            if (matches.length > 0) {
                recordItemMatches(itemData, matches);
            }

            if (performance.now() - sliceStart >= 10) {
                await new Promise(r => setTimeout(r, 0));
                sliceStart = performance.now();
            }
        }
    }

    if (token !== State.activeSearchToken) return null;

    const groups = Array.from(groupMap.values()).sort((a, b) => a.groupIndex - b.groupIndex);
    const truncated = totalHits > hits.length;
    State.lastSearch = { keyword, isAds, wasmKeywords, noise, hits, groups, groupMap, itemHitsMap };

    if (canCache && queryKey) {
        BookDB.putSearch(State.bookKey, queryKey, 'epub', {
            keyword,
            isAds,
            totalHits,
            truncated,
            groupUnit: State.groupUnit,
            hits,
            groupMeta: packGroupMeta(groups),
            itemHitsEntries: truncated ? Array.from(itemHitsMap.entries()) : null
        });
    }

    for (const itemIdx of itemHitsMap.keys()) {
        paintItemHighlights(itemIdx);
    }

    return {
        keyword,
        totalHits,
        shownHits: hits.length,
        truncated,
        groups,
        groupUnit: State.groupUnit
    };
}

function getEpubSnippets(path) {
    return resolveBookSnippets(State.lastSearch, path, {
        groupRadius: 58,
        groupMaxWindowChars: 180,
        hitRadius: 150,
        snapToNewline: true,
        getGroupIdx: (h) => h.sectionIdx,
        getUnitKey: (h) => h.itemIndex,
        getUnitText: (h) => (State.items[h.itemIndex] && State.items[h.itemIndex].text) || ''
    });
}

// --- 跨视图瞬时切页与脉冲反馈 ---
function toOuterViewportRect(item, localRect) {
    const ir = item.getBoundingClientRect();
    const cs = getComputedStyle(item);
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padT = parseFloat(cs.paddingTop) || 0;
    const bdL = parseFloat(cs.borderLeftWidth) || 0;
    const bdT = parseFloat(cs.borderTopWidth) || 0;
    const scaleX = ir.width / (item.offsetWidth || ir.width) || 1;
    const scaleY = ir.height / (item.offsetHeight || ir.height) || 1;
    const left = ir.left + (bdL + padL + localRect.left) * scaleX;
    const top = ir.top + (bdT + padT + localRect.top) * scaleY;
    const width = localRect.width * scaleX;
    const height = localRect.height * scaleY;
    return { left, top, width, height, right: left + width, bottom: top + height };
}

function findNearestPageForOuterRect(item, outerRect) {
    const pages = item && item.Pages;
    if (!Array.isArray(pages) || pages.length === 0) return null;
    if (pages.length === 1) return pages[0];

    const cx = outerRect.left + outerRect.width / 2;
    const cy = outerRect.top + outerRect.height / 2;
    let bestPage = pages[0];
    let bestDist = Infinity;

    for (const page of pages) {
        const pr = page.getBoundingClientRect();
        if (cx >= pr.left && cx <= pr.right && cy >= pr.top && cy <= pr.bottom) {
            return page;
        }
        const dx = cx < pr.left ? (pr.left - cx) : (cx > pr.right ? cx - pr.right : 0);
        const dy = cy < pr.top ? (pr.top - cy) : (cy > pr.bottom ? cy - pr.bottom : 0);
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist) {
            bestDist = d2;
            bestPage = page;
        }
    }
    return bestPage;
}

async function jumpToEpubHit(hitIndex) {
    const last = State.lastSearch;
    if (!last) return;
    const hit = last.hits[hitIndex];
    if (!hit) return;

    const prevHit = State.activeHit;
    State.activeHit = hit;

    const itemData = State.items[hit.itemIndex];
    const item = itemData && itemData.item;
    if (!item) return;

    if (prevHit && prevHit.itemIndex !== hit.itemIndex) {
        paintItemHighlights(prevHit.itemIndex);
    }

    if (item.IsPlaceholder && window.I && window.I.PageObserver) {
        try { await window.I.PageObserver.turnItem(item, { Up: true }); } catch (_) { }
        prepareItemForSearch(item);
    }

    const needNodeRefresh = !item.IsPlaceholder && item.contentDocument && (
        !itemData.nodes.length || !itemData.nodes[0].node || !itemData.nodes[0].node.isConnected
    );
    if (needNodeRefresh) {
        prepareItemForSearch(item);
        const extracted = extractItemText(item);
        itemData.text = extracted.text;
        itemData.nodes = extracted.nodes;
        itemData.anchorOffsets = extracted.anchorOffsets;
    }

    const ranges = mapSpanToItemRanges(itemData, hit.localStart, hit.localEnd);
    paintItemHighlights(hit.itemIndex);

    try {
        if (window.I && window.I.ScrollObserver) window.I.ScrollObserver.forceStopScrolling();
        if (window.R) window.R.Moving = false;
    } catch (_) { }

    const primaryRange = ranges[0] || null;
    const localRect = primaryRange ? primaryRange.getBoundingClientRect() : null;
    let targetPage = (item.Pages && item.Pages[0]) || null;

    if (localRect && (localRect.width > 0 || localRect.height > 0)) {
        const outerBefore = toOuterViewportRect(item, localRect);
        const matched = findNearestPageForOuterRect(item, outerBefore);
        if (matched) targetPage = matched;
    }

    const rvm = window.S && window.S.RVM;
    if (window.R && targetPage) {
        try {
            await window.R.focusOn({ Destination: { Page: targetPage }, Duration: 0 });
            if (window.I && window.I.History) {
                window.I.History.add({ UI: window.Bibi, SumUp: false, Destination: { Page: targetPage } });
            }
        } catch (_) { }
    }

    if (rvm !== 'paged' && primaryRange && window.R && window.R.Main) {
        const afterLocal = primaryRange.getBoundingClientRect();
        if (afterLocal && (afterLocal.width > 0 || afterLocal.height > 0)) {
            const outerNow = toOuterViewportRect(item, afterLocal);
            const main = window.R.Main;
            const mr = main.getBoundingClientRect();
            if (rvm === 'horizontal') {
                const targetX = main.scrollLeft + (outerNow.left - mr.left) - (mr.width - outerNow.width) / 2;
                main.scrollLeft = Math.max(0, targetX);
            } else if (rvm === 'vertical') {
                const targetY = main.scrollTop + (outerNow.top - mr.top) - (mr.height - outerNow.height) / 2;
                main.scrollTop = Math.max(0, targetY);
            }
        }
    }

    if (primaryRange) {
        requestAnimationFrame(() => {
            const rNow = primaryRange.getBoundingClientRect();
            if (rNow && (rNow.width > 0 || rNow.height > 0)) {
                flashHitPulse(toOuterViewportRect(item, rNow), 'epub-hit-pulse');
            }
        });
    }
}

// --- Bibi 生命周期与主站桥接 ---
function onBookOpened() {
    if (State.opened) return;
    State.opened = true;
    mountMenuScopeButton();
    buildBookIndex();

    const params = new URLSearchParams(window.location.search);
    const bookParam = params.get('book') || '';
    State.bookKey = bookParam ? normalizeBookKey(bookParam) : '';
    State.title = (window.B && window.B.Title) || document.title || 'EPUB';

    const bridge = getSearchBridge();
    if (bridge) {
        if (!State.provider) {
            State.provider = {
                kind: 'epub',
                title: State.title,
                runSearch: runEpubSearch,
                getSnippets: getEpubSnippets,
                jumpTo: jumpToEpubHit,
                clearHighlights: clearAllHighlights,
                onScopeChange: syncScopeUI
            };
            bridge.register(State.provider);
        } else {
            State.provider.title = State.title;
        }
    }
}

function cleanupOnUnload() {
    hideOuterSelectionUI();
    clearAllHighlights();
    const bridge = getSearchBridge();
    if (bridge && State.provider) bridge.unregister(State.provider);
    try {
        if (window.top) window.top.__bibi_lightbox_on = false;
    } catch (_) { }
    if (bus) bus.close();
}

window.addEventListener('pagehide', (e) => {
    clearAllHighlights();
    const bridge = getSearchBridge();
    if (bridge && State.provider) bridge.unregister(State.provider);
    if (!e.persisted) cleanupOnUnload();
});

window.addEventListener('pageshow', (e) => {
    if (!e.persisted || !State.opened || !State.provider) return;
    const bridge = getSearchBridge();
    if (bridge) bridge.register(State.provider);
});

function initEpubSearchBridge() {
    initOuterInteractionLayer();
    installVirtualCursorProxy();
    // 直接监听 document 上的原生 CustomEvent，避免抢跑于 Bibi 的 E.initialize() 之前
    document.addEventListener('bibi:created-menu', mountMenuScopeButton);
    document.addEventListener('bibi:postprocessed-item', (ev) => {
        prepareItemForSearch(ev && ev.detail);
    });
    document.addEventListener('bibi:loaded-item', (ev) => {
        const item = ev && ev.detail;
        prepareItemForSearch(item);
        if (State.opened && item && typeof item.Index === 'number' && State.items[item.Index]) {
            const prev = State.items[item.Index];
            const staleNodes = prev.nodes.length > 0 && (!prev.nodes[0].node || !prev.nodes[0].node.isConnected);
            if ((!prev.text || staleNodes) && !item.IsPlaceholder) {
                const extracted = extractItemText(item);
                prev.text = extracted.text;
                prev.nodes = extracted.nodes;
                prev.anchorOffsets = extracted.anchorOffsets;
            }
            if (State.lastSearch) paintItemHighlights(item.Index);
        }
    });
    document.addEventListener('bibi:opened', onBookOpened);

    if (document.getElementById('bibi-menu-r')) mountMenuScopeButton();
    if (window.L && window.L.Opened) onBookOpened();
}

initEpubSearchBridge();
