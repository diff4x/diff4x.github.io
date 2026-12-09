/**
 * md-viewer.js —— 通用可拖动、可调尺寸 Markdown 渲染浮窗模板与右侧可折叠目录（运行于主线程）
 * 零外部依赖 GFM 解析器，支持即时加载同源 .md 文件、目录跟随跳转与代码块一键复制。
 */
import {
    $,
    createLocalStoreProxy,
    escapeHtml,
    makeDraggable,
    copyTextFallback
} from './shared-utils.js';

// 浮窗布局与尺寸阈值
const POPUP_ID = 'md-popup';
const CSS_ID = 'md-viewer-css';
const CSS_HREF = 'src/css/md-viewer.css';
const MIN_WIDTH = 420;                // 最小窗口宽度 (px)
const MIN_HEIGHT = 280;               // 最小窗口高度 (px)
const DEFAULT_WIDTH_RATIO = 0.6;      // 首次默认宽度占比
const DEFAULT_HEIGHT_RATIO = 0.9;     // 首次默认高度占比
const NARROW_BREAKPOINT = 600;        // 小于此宽度时目录切换为右侧浮层 (px)
const GOTOP_SHOW_Y = 320;             // 显示回顶按钮滚动阈值 (px)
const MAX_POPUP_Z = 10050;            // 浮窗置顶 z-index 上限
const THEME_KEY = 'md_viewer_theme';  // 持久化主题键 (light | dark)

// 模块运行态
const store = createLocalStoreProxy();
let _cssLoadPromise = null;
let _loadSeq = 0;
let _currentOpts = null;
let _isMaximized = false;
let _savedRect = null;
let _hasCustomGeometry = false;
let _tocUserCollapsed = false;
let _scrollSpyRaf = 0;
let _headingEls = [];
let _tocItemById = new Map();
let _eventsBound = false;


// --- 路径与链接安全校验 ---

function decodeBasicHtmlEntities(s) {
    return String(s ?? '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

function resolveSafeMdUrl(rawSrc) {
    if (typeof rawSrc !== 'string') return '';
    const trimmed = rawSrc.trim();
    if (!trimmed || /[\x00-\x1F\x7F\\]/.test(trimmed) || /^\/\//.test(trimmed)) return '';
    try {
        const parsed = new URL(trimmed, window.location.origin);
        if (parsed.origin !== window.location.origin) return '';
        let decoded = parsed.pathname;
        try { decoded = decodeURIComponent(parsed.pathname); } catch (_) { }
        const segs = decoded.replace(/^\/+/, '').split('/');
        if (segs.length === 0 || segs.some(s => !s || s === '.' || s === '..' || s.startsWith('.'))) {
            return '';
        }
        if (!/\.md$/i.test(decoded)) return '';
        return parsed.pathname;
    } catch (_) {
        return '';
    }
}

function sanitizeHttpUrl(rawUrl) {
    if (typeof rawUrl !== 'string') return '';
    const s = rawUrl.trim();
    if (!s || /[\x00-\x1F\x7F]/.test(s)) return '';
    try {
        const u = new URL(s);
        if (u.protocol === 'https:' || u.protocol === 'http:') return u.href;
    } catch (_) { }
    return '';
}

function sanitizeMdLinkUrl(rawUrl, basePath = '/') {
    if (typeof rawUrl !== 'string') return '';
    const s = rawUrl.trim();
    if (!s || /[\x00-\x1F\x7F]/.test(s)) return '';
    if (s.startsWith('#')) return s;
    if (/^(?:https?:|mailto:)/i.test(s)) {
        try {
            const u = new URL(s);
            if (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:') {
                return u.href;
            }
        } catch (_) { }
        return '';
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) || /^\/\//.test(s)) return '';
    try {
        const base = new URL(basePath || '/', window.location.origin);
        const u = new URL(s, base);
        if (u.origin !== window.location.origin) return '';
        return u.pathname + u.search + u.hash;
    } catch (_) {
        return '';
    }
}

function sanitizeMdImageUrl(rawUrl, basePath = '/') {
    if (typeof rawUrl !== 'string') return '';
    const s = rawUrl.trim();
    if (!s || /[\x00-\x1F\x7F]/.test(s)) return '';
    if (/^https?:/i.test(s)) return sanitizeHttpUrl(s);
    if (/^[a-z][a-z0-9+.-]*:/i.test(s) || /^\/\//.test(s)) return '';
    try {
        const base = new URL(basePath || '/', window.location.origin);
        const u = new URL(s, base);
        if (u.origin !== window.location.origin) return '';
        return u.pathname + u.search;
    } catch (_) {
        return '';
    }
}


// --- 内置 GFM Markdown 解析器（零外部依赖） ---

function stripInlineMdForPlain(raw) {
    return String(raw ?? '')
        .replace(/`+([^`]+)`+/g, '$1')
        .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\$([^$\n]+)\$/g, (_, m) => formatLatexMathPlain(m))
        .replace(/(\*\*|__|~~|\*|_)/g, '')
        .replace(/\\([\\`*_{}[\]()#+\-.!|$<>])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

function makeHeadingSlug(plainText, slugCounts) {
    const base = String(plainText || '')
        .toLowerCase()
        .replace(/[^\w\u4e00-\u9fff\s-]/g, '')
        .trim()
        .replace(/\s+/g, '-') || 'section';
    const count = slugCounts.get(base) || 0;
    slugCounts.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
}

function formatLatexMathPlain(expr) {
    return String(expr ?? '')
        .replace(/\\text\{([^}]*)\}/g, '$1')
        .replace(/\\lfloor/g, '⌊')
        .replace(/\\rfloor/g, '⌋')
        .replace(/\\lceil/g, '⌈')
        .replace(/\\rceil/g, '⌉')
        .replace(/\\ge\b/g, '≥')
        .replace(/\\le\b/g, '≤')
        .replace(/\\ne\b/g, '≠')
        .replace(/\\approx\b/g, '≈')
        .replace(/\\in\b/g, '∈')
        .replace(/\\pm\b/g, '±')
        .replace(/\\times\b/g, '×')
        .replace(/\\cdot\b/g, '·')
        .replace(/\\sum\b/g, '∑')
        .replace(/\\infty\b/g, '∞')
        .replace(/\\min\b/g, 'min')
        .replace(/\\max\b/g, 'max')
        .replace(/\\([{}%&_])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

function formatLatexMathHtml(expr) {
    let s = escapeHtml(formatLatexMathPlain(expr));
    s = s.replace(/_\{([^}]+)\}/g, '<sub>$1</sub>')
        .replace(/_([A-Za-z0-9]+)/g, '<sub>$1</sub>')
        .replace(/\^\{([^}]+)\}/g, '<sup>$1</sup>')
        .replace(/\^([A-Za-z0-9]+)/g, '<sup>$1</sup>');
    return s;
}

function findMatchingBackticks(str, startIdx, ticks) {
    const fence = '`'.repeat(ticks);
    let pos = startIdx;
    while (pos < str.length) {
        const hit = str.indexOf(fence, pos);
        if (hit === -1) return -1;
        const beforeOk = hit === 0 || str[hit - 1] !== '`';
        const afterOk = hit + ticks >= str.length || str[hit + ticks] !== '`';
        if (beforeOk && afterOk) return hit;
        pos = hit + 1;
    }
    return -1;
}

function applyInlineEmphasis(s) {
    return s
        .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
        .replace(/\*\*\*([^*\n]+)\*\*\*/g, '<strong><em>$1</em></strong>')
        .replace(/\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^\w])__([^_\n]+)__(?=[^\w]|$)/g, '$1<strong>$2</strong>')
        .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
        .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1<em>$2</em>');
}

function renderInline(raw, ctx) {
    if (!raw) return '';
    const tokens = [];
    const stash = (html) => {
        const idx = tokens.length;
        tokens.push(html);
        return `\x00T${idx}\x00`;
    };

    // 1. 提取多反引号行内代码（按 CommonMark 等长闭合）
    let out = '';
    for (let i = 0; i < raw.length;) {
        if (raw[i] === '\\' && i + 1 < raw.length && raw[i + 1] === '`') {
            out += raw.slice(i, i + 2);
            i += 2;
            continue;
        }
        if (raw[i] === '`') {
            let ticks = 0;
            while (i + ticks < raw.length && raw[i + ticks] === '`') ticks++;
            const closeIdx = findMatchingBackticks(raw, i + ticks, ticks);
            if (closeIdx !== -1) {
                let code = raw.slice(i + ticks, closeIdx);
                if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) {
                    code = code.slice(1, -1);
                }
                out += stash(`<code>${escapeHtml(code)}</code>`);
                i = closeIdx + ticks;
                continue;
            }
            out += '`'.repeat(ticks);
            i += ticks;
            continue;
        }
        out += raw[i++];
    }

    // 2. 提取行内公式 $...$
    out = out.replace(/(^|[^\\$])\$([^\s$][^$\n]*?[^\s$\\]|[^\s$\\])\$/g, (m, pre, expr) => {
        if (/^\d+(?:[.,]\d+)?$/.test(expr)) return m;
        return pre + stash(`<span class="md-math">${formatLatexMathHtml(expr)}</span>`);
    });

    // 3. 反斜杠转义字符
    out = out.replace(/\\([\\`*_{}[\]()#+\-.!|$<>])/g, (_, ch) => stash(escapeHtml(ch)));

    // 4. HTML 全量转义，后续仅拼接安全白名单标签
    out = escapeHtml(out);

    // 5. 图片 ![alt](url)
    out = out.replace(/!\[([^\]]*)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+(?:&quot;([^&]*)&quot;|&#39;([^&]*)&#39;))?\)/g, (_, alt, url, t1, t2) => {
        const safeSrc = sanitizeMdImageUrl(decodeBasicHtmlEntities(url), ctx.basePath);
        if (!safeSrc) return alt;
        const titleAttr = (t1 || t2) ? ` title="${t1 || t2}"` : '';
        return stash(`<img src="${escapeHtml(safeSrc)}" alt="${alt}"${titleAttr} loading="lazy">`);
    });

    // 6. 链接 [text](url)
    out = out.replace(/\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+(?:&quot;([^&]*)&quot;|&#39;([^&]*)&#39;))?\)/g, (_, label, url, t1, t2) => {
        const safeHref = sanitizeMdLinkUrl(decodeBasicHtmlEntities(url), ctx.basePath);
        const inner = applyInlineEmphasis(label);
        if (!safeHref) return inner;
        const titleAttr = (t1 || t2) ? ` title="${t1 || t2}"` : '';
        if (safeHref.startsWith('#')) {
            return stash(`<a href="${escapeHtml(safeHref)}" class="md-anchor-link"${titleAttr}>${inner}</a>`);
        }
        return stash(`<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${inner}</a>`);
    });

    // 7. 尖括号自动链接与裸链接
    out = out.replace(/&lt;(https?:\/\/[^&<>\s]+)&gt;/g, (_, url) => {
        const safe = sanitizeHttpUrl(decodeBasicHtmlEntities(url));
        if (!safe) return `&lt;${url}&gt;`;
        return stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${url}</a>`);
    });
    out = out.replace(/(^|[\s(（【\[])(https?:\/\/[^\s<>"'）)】\]]+)/g, (m, pre, url) => {
        const cleanUrl = url.replace(/[.,;:!?。，；：！？]+$/, '');
        const trail = url.slice(cleanUrl.length);
        const safe = sanitizeHttpUrl(decodeBasicHtmlEntities(cleanUrl));
        if (!safe) return m;
        return pre + stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${cleanUrl}</a>`) + trail;
    });

    // 8. 粗体、斜体与删除线
    out = applyInlineEmphasis(out);

    // 9. 逐层还原占位符
    let guard = 0;
    while (out.includes('\x00T') && guard++ < 8) {
        out = out.replace(/\x00T(\d+)\x00/g, (_, idx) => tokens[Number(idx)] ?? '');
    }
    return out;
}

function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);

    const cells = [];
    let buf = '';
    for (let i = 0; i < s.length;) {
        if (s[i] === '\\' && i + 1 < s.length && s[i + 1] === '|') {
            buf += '|';
            i += 2;
            continue;
        }
        if (s[i] === '`') {
            let ticks = 0;
            while (i + ticks < s.length && s[i + ticks] === '`') ticks++;
            const close = findMatchingBackticks(s, i + ticks, ticks);
            if (close !== -1) {
                buf += s.slice(i, close + ticks);
                i = close + ticks;
                continue;
            }
            buf += '`'.repeat(ticks);
            i += ticks;
            continue;
        }
        if (s[i] === '|') {
            cells.push(buf.trim());
            buf = '';
            i++;
            continue;
        }
        buf += s[i++];
    }
    cells.push(buf.trim());
    return cells;
}

function parseTableDelimiter(line) {
    if (!line || !line.includes('|')) return null;
    const cells = splitTableRow(line);
    if (cells.length === 0) return null;
    const aligns = [];
    for (const c of cells) {
        if (!/^:?-{1,}:?$/.test(c)) return null;
        if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
        else if (c.endsWith(':')) aligns.push('right');
        else if (c.startsWith(':')) aligns.push('left');
        else aligns.push('');
    }
    return aligns;
}

function isHorizontalRule(line) {
    return /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line);
}

function matchListStart(line) {
    const ul = /^( {0,3})([-*+])[ \t]+(.*)$/.exec(line);
    if (ul) {
        return { ordered: false, marker: ul[2], baseIndent: ul[1].length, contentIndent: ul[1].length + 2, text: ul[3], start: 1 };
    }
    const ol = /^( {0,3})(\d{1,9})([.)])[ \t]+(.*)$/.exec(line);
    if (ol) {
        return {
            ordered: true,
            marker: ol[3],
            baseIndent: ol[1].length,
            contentIndent: ol[1].length + ol[2].length + 2,
            text: ol[4],
            start: Number(ol[2])
        };
    }
    return null;
}

function isBlockStart(lines, idx) {
    const line = lines[idx];
    if (!line || !line.trim()) return true;
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) return true;
    if (/^ {0,3}#{1,6}(?:[ \t]+|$)/.test(line)) return true;
    if (isHorizontalRule(line)) return true;
    if (/^ {0,3}>/.test(line)) return true;
    if (matchListStart(line)) return true;
    if (idx + 1 < lines.length && line.includes('|') && parseTableDelimiter(lines[idx + 1])) return true;
    return false;
}

function countLeadingSpaces(line) {
    let n = 0;
    while (n < line.length) {
        if (line[n] === ' ') n++;
        else if (line[n] === '\t') n += 4;
        else break;
    }
    return n;
}

function dedentLine(line, spaces) {
    let removed = 0;
    let i = 0;
    while (i < line.length && removed < spaces) {
        if (line[i] === ' ') { removed++; i++; }
        else if (line[i] === '\t') { removed += 4; i++; }
        else break;
    }
    return line.slice(i);
}

function parseBlocks(lines, ctx) {
    const htmlParts = [];
    const total = lines.length;

    for (let i = 0; i < total;) {
        const line = lines[i];

        if (!line.trim()) {
            i++;
            continue;
        }

        // 1. 围栏代码块
        const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        if (fenceMatch) {
            const fenceChar = fenceMatch[1][0];
            const fenceLen = fenceMatch[1].length;
            const lang = fenceMatch[2].trim().split(/\s+/)[0] || '';
            const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
            const codeLines = [];
            i++;
            while (i < total && !closeRe.test(lines[i])) {
                codeLines.push(lines[i]);
                i++;
            }
            if (i < total) i++;
            const langLabel = lang || 'text';
            htmlParts.push(
                `<div class="md-code-block">` +
                `<div class="md-code-head"><span class="md-code-lang">${escapeHtml(langLabel)}</span>` +
                `<button type="button" class="md-code-copy" title="复制代码">复制</button></div>` +
                `<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre></div>`
            );
            continue;
        }

        // 2. ATX 标题
        const hMatch = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
        if (hMatch) {
            const level = hMatch[1].length;
            const rawTitle = (hMatch[2] || '').replace(/[ \t]+#+[ \t]*$/, '').trim();
            const plain = stripInlineMdForPlain(rawTitle);
            const id = makeHeadingSlug(plain, ctx.slugCounts);
            ctx.headings.push({ level, id, text: plain || rawTitle });
            htmlParts.push(`<h${level} id="${escapeHtml(id)}" class="md-heading">${renderInline(rawTitle, ctx)}</h${level}>`);
            i++;
            continue;
        }

        // 3. 分割线
        if (isHorizontalRule(line)) {
            htmlParts.push('<hr>');
            i++;
            continue;
        }

        // 4. 引用块
        if (/^ {0,3}>/.test(line)) {
            const qLines = [];
            while (i < total && /^ {0,3}>/.test(lines[i])) {
                qLines.push(lines[i].replace(/^ {0,3}> ?/, ''));
                i++;
            }
            htmlParts.push(`<blockquote>${parseBlocks(qLines, ctx)}</blockquote>`);
            continue;
        }

        // 5. GFM 表格
        if (i + 1 < total && line.includes('|')) {
            const aligns = parseTableDelimiter(lines[i + 1]);
            if (aligns) {
                const headers = splitTableRow(line);
                const colCount = Math.max(headers.length, aligns.length);
                const alignCls = (idx) => aligns[idx] ? ` class="md-align-${aligns[idx]}"` : '';
                let thead = '<thead><tr>';
                for (let c = 0; c < colCount; c++) {
                    thead += `<th${alignCls(c)}>${renderInline(headers[c] || '', ctx)}</th>`;
                }
                thead += '</tr></thead>';

                const bodyRows = [];
                i += 2;
                while (i < total && lines[i].trim() && lines[i].includes('|') && !/^ {0,3}(?:`{3,}|~{3,}|#{1,6}[ \t]|>)/.test(lines[i])) {
                    bodyRows.push(splitTableRow(lines[i]));
                    i++;
                }

                let tbody = '<tbody>';
                for (const cols of bodyRows) {
                    tbody += '<tr>';
                    for (let c = 0; c < colCount; c++) {
                        tbody += `<td${alignCls(c)}>${renderInline(cols[c] || '', ctx)}</td>`;
                    }
                    tbody += '</tr>';
                }
                tbody += '</tbody>';
                htmlParts.push(`<div class="md-table-wrap"><table>${thead}${tbody}</table></div>`);
                continue;
            }
        }

        // 6. 有序 / 无序列表（支持缩进子列表、缩进表格与缩进代码块）
        const listStart = matchListStart(line);
        if (listStart) {
            const isOrdered = listStart.ordered;
            const listTag = isOrdered ? 'ol' : 'ul';
            const startAttr = (isOrdered && listStart.start !== 1) ? ` start="${listStart.start}"` : '';
            const itemsHtml = [];

            while (i < total) {
                const curStart = matchListStart(lines[i]);
                if (!curStart || curStart.ordered !== isOrdered || curStart.baseIndent !== listStart.baseIndent) break;

                const minSubIndent = curStart.baseIndent + 2;
                const itemLines = [curStart.text];
                i++;

                while (i < total) {
                    const nextLine = lines[i];
                    if (!nextLine.trim()) {
                        let look = i + 1;
                        while (look < total && !lines[look].trim()) look++;
                        if (look >= total) {
                            i = look;
                            break;
                        }
                        if (countLeadingSpaces(lines[look]) >= minSubIndent) {
                            itemLines.push('');
                            i++;
                            continue;
                        }
                        const lookStart = matchListStart(lines[look]);
                        if (lookStart && lookStart.ordered === isOrdered && lookStart.baseIndent === listStart.baseIndent) {
                            i = look;
                        }
                        break;
                    }

                    const indent = countLeadingSpaces(nextLine);
                    if (indent >= minSubIndent) {
                        itemLines.push(dedentLine(nextLine, Math.min(indent, curStart.contentIndent)));
                        i++;
                        continue;
                    }

                    if (isBlockStart(lines, i)) break;
                    itemLines.push(nextLine.trim());
                    i++;
                }

                let taskPrefix = '';
                let liClass = '';
                const taskMatch = /^\[([ xX])\][ \t]+(.*)$/.exec(itemLines[0]);
                if (!isOrdered && taskMatch) {
                    const checked = taskMatch[1].toLowerCase() === 'x' ? ' checked' : '';
                    taskPrefix = `<input type="checkbox" disabled${checked}>`;
                    liClass = ' class="md-task-item"';
                    itemLines[0] = taskMatch[2];
                }

                const innerHtml = parseBlocks(itemLines, ctx);
                const singlePara = /^<p>([\s\S]*)<\/p>$/.exec(innerHtml.trim());
                const contentHtml = (singlePara && !innerHtml.includes('</p><p>'))
                    ? (taskPrefix + singlePara[1])
                    : (taskPrefix ? `<p>${taskPrefix}</p>${innerHtml}` : innerHtml);
                itemsHtml.push(`<li${liClass}>${contentHtml}</li>`);
            }

            htmlParts.push(`<${listTag}${startAttr}>${itemsHtml.join('')}</${listTag}>`);
            continue;
        }

        // 7. 普通段落（保留 CommonMark 尾随双空格或反斜杠硬换行）
        const paraLines = [line.trimStart()];
        i++;
        while (i < total && lines[i].trim() && !isBlockStart(lines, i)) {
            paraLines.push(lines[i].trimStart());
            i++;
        }
        let paraHtml = '';
        for (let k = 0; k < paraLines.length; k++) {
            const rawL = paraLines[k];
            const hardBreak = k < paraLines.length - 1 && (rawL.endsWith('  ') || rawL.endsWith('\\'));
            const cleanL = hardBreak ? rawL.replace(/(?: {2,}|\\)$/, '').trimEnd() : rawL.trimEnd();
            paraHtml += renderInline(cleanL, ctx);
            if (k < paraLines.length - 1) paraHtml += hardBreak ? '<br>' : ' ';
        }
        htmlParts.push(`<p>${paraHtml}</p>`);
    }

    return htmlParts.join('\n');
}

export function renderMarkdown(mdText, opts = {}) {
    const normalized = String(mdText ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const ctx = {
        headings: [],
        slugCounts: new Map(),
        basePath: opts.basePath || '/'
    };
    const html = parseBlocks(normalized.split('\n'), ctx);
    return { html, headings: ctx.headings };
}


// --- 样式加载与浮窗构建 ---

function ensureMdStylesheet() {
    if (document.getElementById(CSS_ID)) return _cssLoadPromise || Promise.resolve();
    _cssLoadPromise = new Promise((resolve) => {
        const link = document.createElement('link');
        link.id = CSS_ID;
        link.rel = 'stylesheet';
        link.href = CSS_HREF;
        let settled = false;
        const done = () => {
            if (settled) return;
            settled = true;
            resolve();
        };
        link.onload = done;
        link.onerror = done;
        setTimeout(done, 150);
        document.head.appendChild(link);
    });
    return _cssLoadPromise;
}

function getStageBounds() {
    const stage = document.getElementById('stage');
    const w = (stage && stage.clientWidth) || window.innerWidth;
    const h = (stage && stage.clientHeight) || window.innerHeight;
    return { width: w, height: h };
}

function clientToStageLogical(clientX, clientY) {
    const scale = window._tpZoom || 1;
    const stage = document.getElementById('stage');
    if (stage) {
        const r = stage.getBoundingClientRect();
        return { x: (clientX - r.left) / scale, y: (clientY - r.top) / scale };
    }
    return { x: clientX / scale, y: clientY / scale };
}

function bringToFront(popup) {
    const ids = ['giscus-popup', 'changelog-popup', 'excerpts-popup', 'task-pingpong-box', POPUP_ID];
    let maxZ = 10001;
    for (const id of ids) {
        const el = document.getElementById(id);
        if (!el || el === popup) continue;
        const z = parseInt(getComputedStyle(el).zIndex, 10);
        if (Number.isFinite(z) && z >= maxZ) maxZ = z + 1;
    }
    popup.style.zIndex = String(Math.min(maxZ, MAX_POPUP_Z));
}

function syncNarrowClass(popup) {
    if (!popup) return;
    const fallbackW = Math.round(getStageBounds().width * DEFAULT_WIDTH_RATIO);
    const w = popup.offsetWidth || parseFloat(popup.style.width) || fallbackW;
    popup.classList.toggle('is-narrow', w < NARROW_BREAKPOINT);
}

function applyTocState(popup, collapsed) {
    if (!popup) return;
    popup.classList.toggle('is-toc-collapsed', !!collapsed);
    const btn = $('#md-toc-toggle');
    if (btn) {
        btn.classList.toggle('is-active', !collapsed);
        btn.setAttribute('aria-expanded', String(!collapsed));
    }
}

function readSavedTheme() {
    return store[THEME_KEY] === 'dark' ? 'dark' : 'light';
}

function applyTheme(popup, theme, { persist = false } = {}) {
    if (!popup) return;
    const next = theme === 'dark' ? 'dark' : 'light';
    popup.dataset.theme = next;
    const btn = $('#md-theme-toggle');
    if (btn) {
        const isDark = next === 'dark';
        btn.textContent = isDark ? '☀️ Light' : '🌙 Dark';
        btn.title = isDark ? '当前深色主题，点击切换为浅色' : '当前浅色主题，点击切换为深色';
        btn.setAttribute('aria-pressed', String(isDark));
    }
    if (persist) {
        store[THEME_KEY] = next;
    }
}

function applyPopupRect(popup, rect) {
    const bounds = getStageBounds();
    const maxW = Math.max(240, bounds.width - 16);
    const maxH = Math.max(200, bounds.height - 16);
    const w = Math.max(Math.min(MIN_WIDTH, maxW), Math.min(maxW, Math.round(rect.width)));
    const h = Math.max(Math.min(MIN_HEIGHT, maxH), Math.min(maxH, Math.round(rect.height)));
    const left = Math.max(0, Math.min(Math.max(0, bounds.width - w), Math.round(rect.left)));
    const top = Math.max(0, Math.min(Math.max(0, bounds.height - h), Math.round(rect.top)));
    popup.style.transform = 'none';
    popup.style.margin = '0';
    popup.style.left = left + 'px';
    popup.style.top = top + 'px';
    popup.style.width = w + 'px';
    popup.style.height = h + 'px';
    syncNarrowClass(popup);
}

function syncPopupToStageBounds(popup) {
    if (!popup || popup.style.display === 'none') return;
    if (_isMaximized) {
        const bounds = getStageBounds();
        popup.style.width = bounds.width + 'px';
        popup.style.height = bounds.height + 'px';
        syncNarrowClass(popup);
    } else {
        applyPopupRect(popup, {
            left: popup.offsetLeft,
            top: popup.offsetTop,
            width: popup.offsetWidth,
            height: popup.offsetHeight
        });
    }
}

function setMaximized(popup, nextMax) {
    if (!popup || nextMax === _isMaximized) return;
    const maxBtn = $('#md-maximize');
    if (nextMax) {
        _savedRect = {
            left: popup.offsetLeft,
            top: popup.offsetTop,
            width: popup.offsetWidth,
            height: popup.offsetHeight
        };
        const bounds = getStageBounds();
        _isMaximized = true;
        popup.classList.add('is-maximized');
        popup.style.transform = 'none';
        popup.style.left = '0px';
        popup.style.top = '0px';
        popup.style.width = bounds.width + 'px';
        popup.style.height = bounds.height + 'px';
        if (maxBtn) {
            maxBtn.textContent = '❐';
            maxBtn.title = '还原窗口大小';
        }
    } else {
        _isMaximized = false;
        popup.classList.remove('is-maximized');
        if (_savedRect) {
            applyPopupRect(popup, _savedRect);
        }
        if (maxBtn) {
            maxBtn.textContent = '□';
            maxBtn.title = '最大化窗口';
        }
    }
    syncNarrowClass(popup);
}

function bindResizeHandles(popup) {
    let state = null;

    const onMove = (e) => {
        if (!state) return;
        const pt = clientToStageLogical(e.clientX, e.clientY);
        const dx = pt.x - state.startX;
        const dy = pt.y - state.startY;
        const bounds = getStageBounds();

        let left = state.left;
        let top = state.top;
        let width = state.width;
        let height = state.height;

        if (state.dir.includes('e')) {
            width = Math.max(MIN_WIDTH, Math.min(bounds.width - left, state.width + dx));
        }
        if (state.dir.includes('s')) {
            height = Math.max(MIN_HEIGHT, Math.min(bounds.height - top, state.height + dy));
        }
        if (state.dir.includes('w')) {
            const maxLeft = state.left + state.width - MIN_WIDTH;
            left = Math.max(0, Math.min(maxLeft, state.left + dx));
            width = state.left + state.width - left;
        }
        if (state.dir.includes('n')) {
            const maxTop = state.top + state.height - MIN_HEIGHT;
            top = Math.max(0, Math.min(maxTop, state.top + dy));
            height = state.top + state.height - top;
        }

        popup.style.transform = 'none';
        popup.style.left = Math.round(left) + 'px';
        popup.style.top = Math.round(top) + 'px';
        popup.style.width = Math.round(width) + 'px';
        popup.style.height = Math.round(height) + 'px';
        _hasCustomGeometry = true;
        syncNarrowClass(popup);
    };

    const onUp = () => {
        if (!state) return;
        state = null;
        document.body.classList.remove('md-popup-interacting');
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        window.removeEventListener('blur', onUp);
    };

    popup.querySelectorAll('.md-resize-handle').forEach(handle => {
        handle.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || _isMaximized) return;
            e.preventDefault();
            e.stopPropagation();
            bringToFront(popup);
            const pt = clientToStageLogical(e.clientX, e.clientY);
            state = {
                dir: handle.dataset.dir || 'se',
                startX: pt.x,
                startY: pt.y,
                left: popup.offsetLeft,
                top: popup.offsetTop,
                width: popup.offsetWidth,
                height: popup.offsetHeight
            };
            document.body.classList.add('md-popup-interacting');
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
            window.addEventListener('blur', onUp);
        });
    });
}

function ensurePopupDOM() {
    let popup = document.getElementById(POPUP_ID);
    if (popup) return popup;

    popup = document.createElement('div');
    popup.id = POPUP_ID;
    popup.className = 'elastic-anim';
    popup.innerHTML =
        `<div id="md-header">` +
            `<div id="md-title-wrap">` +
                `<span id="md-title" class="cl-title">Markdown</span>` +
                `<span id="md-status-tag"></span>` +
            `</div>` +
            `<div id="md-header-actions">` +
                `<a id="md-online-link" class="md-hdr-btn" target="_blank" rel="noopener noreferrer" style="display:none;" title="新标签页打开线上文档">线上 ↗</a>` +
                `<button type="button" id="md-reload" class="md-hdr-btn" title="重新加载文档">刷新</button>` +
                `<button type="button" id="md-theme-toggle" class="md-hdr-btn" title="当前浅色主题，点击切换为深色" aria-pressed="false">🌙 Dark</button>` +
                `<button type="button" id="md-toc-toggle" class="md-hdr-btn is-active" title="展开/收起右侧目录" aria-expanded="true">目录</button>` +
                `<button type="button" id="md-maximize" class="md-hdr-btn" title="最大化窗口">□</button>` +
                `<button type="button" id="md-close" class="md-hdr-btn">Close</button>` +
            `</div>` +
        `</div>` +
        `<div id="md-body">` +
            `<div id="md-article-wrap"><article id="md-content" class="md-article"></article></div>` +
            `<aside id="md-toc-aside" aria-label="文档目录">` +
                `<div id="md-toc-head">` +
                    `<span>目录</span>` +
                    `<button type="button" id="md-toc-collapse" title="收起目录">▸</button>` +
                `</div>` +
                `<div id="md-toc-list"></div>` +
            `</aside>` +
            `<button type="button" id="md-gotop" title="回到顶部">↑</button>` +
        `</div>` +
        `<div class="md-resize-handle md-resize-n" data-dir="n"></div>` +
        `<div class="md-resize-handle md-resize-s" data-dir="s"></div>` +
        `<div class="md-resize-handle md-resize-w" data-dir="w"></div>` +
        `<div class="md-resize-handle md-resize-e" data-dir="e"></div>` +
        `<div class="md-resize-handle md-resize-nw" data-dir="nw"></div>` +
        `<div class="md-resize-handle md-resize-ne" data-dir="ne"></div>` +
        `<div class="md-resize-handle md-resize-sw" data-dir="sw"></div>` +
        `<div class="md-resize-handle md-resize-se" data-dir="se"></div>`;

    (document.getElementById('stage') || document.body).appendChild(popup);
    applyTheme(popup, readSavedTheme());
    bindPopupEvents(popup);
    return popup;
}

function bindPopupEvents(popup) {
    if (_eventsBound) return;
    _eventsBound = true;

    const header = $('#md-header');
    const actions = $('#md-header-actions');
    const articleWrap = $('#md-article-wrap');
    const contentEl = $('#md-content');
    const tocList = $('#md-toc-list');
    const gotopBtn = $('#md-gotop');

    popup.addEventListener('mousedown', () => bringToFront(popup));

    // 点击按钮区或最大化状态时阻止 makeDraggable 接管拖拽
    actions.addEventListener('mousedown', (e) => e.stopPropagation());
    header.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        if (_isMaximized) {
            e.stopPropagation();
            return;
        }
        document.body.classList.add('md-popup-interacting');
        const onDragEnd = () => {
            document.body.classList.remove('md-popup-interacting');
            const bounds = getStageBounds();
            const top = Math.max(0, Math.min(bounds.height - 36, popup.offsetTop));
            const left = Math.max(-popup.offsetWidth + 120, Math.min(bounds.width - 120, popup.offsetLeft));
            popup.style.top = top + 'px';
            popup.style.left = left + 'px';
            _hasCustomGeometry = true;
            document.removeEventListener('mouseup', onDragEnd);
            window.removeEventListener('blur', onDragEnd);
        };
        document.addEventListener('mouseup', onDragEnd);
        window.addEventListener('blur', onDragEnd);
    }, true);

    makeDraggable(`#${POPUP_ID}`, '#md-header');
    bindResizeHandles(popup);

    header.addEventListener('dblclick', (e) => {
        if (actions.contains(e.target)) return;
        setMaximized(popup, !_isMaximized);
    });

    $('#md-close').addEventListener('click', () => closeMdPopup());

    $('#md-maximize').addEventListener('click', () => setMaximized(popup, !_isMaximized));

    $('#md-reload').addEventListener('click', () => {
        if (_currentOpts) loadAndRender(_currentOpts, { keepScroll: true });
    });

    $('#md-theme-toggle').addEventListener('click', () => {
        const next = popup.dataset.theme === 'dark' ? 'light' : 'dark';
        applyTheme(popup, next, { persist: true });
    });

    window.addEventListener('storage', (e) => {
        if (e.key === THEME_KEY) {
            applyTheme(popup, readSavedTheme());
        }
    });

    $('#md-toc-toggle').addEventListener('click', () => {
        const nextCollapsed = !popup.classList.contains('is-toc-collapsed');
        _tocUserCollapsed = nextCollapsed;
        applyTocState(popup, nextCollapsed);
    });

    $('#md-toc-collapse').addEventListener('click', () => {
        _tocUserCollapsed = true;
        applyTocState(popup, true);
    });

    gotopBtn.addEventListener('click', () => {
        articleWrap.scrollTo({ top: 0, behavior: 'smooth' });
    });

    // 右侧目录点击跳转
    tocList.addEventListener('click', (e) => {
        const item = e.target.closest && e.target.closest('.md-toc-item');
        if (!item) return;
        scrollToHeadingById(item.dataset.targetId);
        if (popup.classList.contains('is-narrow')) {
            applyTocState(popup, true);
        }
    });

    // 正文锚点跳转与代码块一键复制
    contentEl.addEventListener('click', async (e) => {
        const copyBtn = e.target.closest && e.target.closest('.md-code-copy');
        if (copyBtn) {
            const block = copyBtn.closest('.md-code-block');
            const codeEl = block && block.querySelector('pre code');
            const ok = codeEl ? await copyTextFallback(codeEl.textContent || '') : false;
            const prev = copyBtn.textContent;
            copyBtn.textContent = ok ? '已复制' : '失败';
            setTimeout(() => { copyBtn.textContent = prev; }, 1400);
            return;
        }

        const anchor = e.target.closest && e.target.closest('a.md-anchor-link');
        if (anchor) {
            e.preventDefault();
            const rawHash = (anchor.getAttribute('href') || '').slice(1);
            let targetId = rawHash;
            try { targetId = decodeURIComponent(rawHash); } catch (_) { }
            scrollToHeadingById(targetId);
        }
    });

    // 滚动监听：目录高亮跟随与回顶显隐
    articleWrap.addEventListener('scroll', () => {
        if (_scrollSpyRaf) return;
        _scrollSpyRaf = requestAnimationFrame(() => {
            _scrollSpyRaf = 0;
            gotopBtn.style.display = articleWrap.scrollTop > GOTOP_SHOW_Y ? 'flex' : 'none';
            syncActiveTocHeading();
        });
    }, { passive: true });

    window.addEventListener('resize', () => syncPopupToStageBounds(popup));

    const stageEl = document.getElementById('stage');
    if (stageEl && typeof ResizeObserver === 'function') {
        new ResizeObserver(() => syncPopupToStageBounds(popup)).observe(stageEl);
    }

    document.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || popup.style.display === 'none') return;
        const activeId = document.activeElement && document.activeElement.id;
        if (activeId === 'searchInput' || activeId === 'searchResults' || activeId === 'searchHistory') return;
        closeMdPopup();
    });
}


// --- 目录构建与滚动定位 ---

function scrollToHeadingById(id) {
    if (!id) return;
    const articleWrap = $('#md-article-wrap');
    const contentEl = $('#md-content');
    if (!articleWrap || !contentEl) return;

    let target = null;
    try { target = contentEl.querySelector(`#${CSS.escape(id)}`); } catch (_) { }
    if (!target) {
        const lower = id.toLowerCase();
        target = _headingEls.find(el => (el.id || '').toLowerCase() === lower) || null;
    }
    if (!target) return;

    const scale = window._tpZoom || 1;
    const wrapRect = articleWrap.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const nextTop = Math.max(0, articleWrap.scrollTop + (targetRect.top - wrapRect.top) / scale - 12);
    articleWrap.scrollTo({ top: nextTop, behavior: 'smooth' });
    setActiveTocItem(target.id);
}

function setActiveTocItem(id) {
    let activeBtn = null;
    for (const [k, btn] of _tocItemById.entries()) {
        const isCur = k === id;
        btn.classList.toggle('is-active', isCur);
        if (isCur) activeBtn = btn;
    }
    if (activeBtn) {
        const popup = document.getElementById(POPUP_ID);
        const tocList = $('#md-toc-list');
        if (tocList && (!popup || !popup.classList.contains('is-toc-collapsed'))) {
            const btnTop = activeBtn.offsetTop;
            const btnBottom = btnTop + activeBtn.offsetHeight;
            const viewTop = tocList.scrollTop;
            const viewBottom = viewTop + tocList.clientHeight;
            if (btnTop < viewTop) {
                tocList.scrollTop = btnTop;
            } else if (btnBottom > viewBottom) {
                tocList.scrollTop = btnBottom - tocList.clientHeight;
            }
        }
    }
}

function syncActiveTocHeading() {
    const articleWrap = $('#md-article-wrap');
    if (!articleWrap || _headingEls.length === 0) return;
    const scale = window._tpZoom || 1;
    const wrapTop = articleWrap.getBoundingClientRect().top;
    let current = _headingEls[0];
    for (let i = 0; i < _headingEls.length; i++) {
        if ((_headingEls[i].getBoundingClientRect().top - wrapTop) / scale <= 36) {
            current = _headingEls[i];
        } else {
            break;
        }
    }
    if (current) setActiveTocItem(current.id);
}

function buildTocDOM(headings) {
    const tocList = $('#md-toc-list');
    const contentEl = $('#md-content');
    if (!tocList || !contentEl) return;

    _tocItemById.clear();
    _headingEls = Array.from(contentEl.querySelectorAll('.md-heading'));

    if (!Array.isArray(headings) || headings.length === 0) {
        tocList.innerHTML = '<div class="md-toc-empty">暂无目录</div>';
        return;
    }

    const minLevel = headings.reduce((min, h) => Math.min(min, h.level), 6);
    const frag = document.createDocumentFragment();

    for (const h of headings) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'md-toc-item';
        btn.dataset.targetId = h.id;
        btn.style.paddingLeft = (8 + (h.level - minLevel) * 12) + 'px';
        btn.textContent = h.text;
        btn.title = h.text;
        _tocItemById.set(h.id, btn);
        frag.appendChild(btn);
    }
    tocList.replaceChildren(frag);
    if (headings[0]) setActiveTocItem(headings[0].id);
}


// --- 文档拉取与渲染入口 ---

async function loadAndRender(opts, { keepScroll = false } = {}) {
    const popup = ensurePopupDOM();
    const contentEl = $('#md-content');
    const articleWrap = $('#md-article-wrap');
    const statusEl = $('#md-status-tag');
    const titleEl = $('#md-title');
    const onlineLink = $('#md-online-link');
    const seq = ++_loadSeq;

    const safeOnlineUrl = sanitizeHttpUrl(opts.onlineUrl || '');
    if (safeOnlineUrl) {
        onlineLink.href = safeOnlineUrl;
        onlineLink.style.display = 'inline-flex';
    } else {
        onlineLink.removeAttribute('href');
        onlineLink.style.display = 'none';
    }

    if (typeof opts.markdown === 'string') {
        const title = opts.title || 'Markdown';
        titleEl.textContent = `📄 ${title}`;
        titleEl.title = title;
        statusEl.textContent = '';
        const rendered = renderMarkdown(opts.markdown, { basePath: '/' });
        contentEl.innerHTML = rendered.html;
        buildTocDOM(rendered.headings);
        if (!keepScroll) articleWrap.scrollTop = 0;
        const autoCollapse = rendered.headings.length === 0 || popup.classList.contains('is-narrow');
        applyTocState(popup, _tocUserCollapsed || autoCollapse);
        return;
    }

    const safePath = resolveSafeMdUrl(opts.src);
    if (!safePath) {
        titleEl.textContent = '📄 Markdown';
        statusEl.textContent = '';
        contentEl.innerHTML = '<div class="md-state-box is-error">无效的 Markdown 文件路径（仅支持同源 .md 文件）</div>';
        buildTocDOM([]);
        applyTocState(popup, true);
        return;
    }

    const fileName = safePath.split('/').pop() || 'README.md';
    const title = opts.title || fileName;
    titleEl.textContent = `📄 ${title}`;
    titleEl.title = safePath;
    statusEl.textContent = '加载中...';

    const prevScroll = keepScroll ? articleWrap.scrollTop : 0;
    if (!keepScroll && !contentEl.innerHTML) {
        contentEl.innerHTML = '<div class="md-state-box">正在加载文档...</div>';
    }

    try {
        const isLocal = store.online_flag === '0';
        const res = await fetch(safePath, {
            cache: isLocal ? 'no-store' : 'no-cache',
            credentials: 'same-origin'
        });
        if (seq !== _loadSeq) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const mdText = await res.text();
        if (seq !== _loadSeq) return;

        const rendered = renderMarkdown(mdText, { basePath: safePath });
        contentEl.innerHTML = rendered.html;
        buildTocDOM(rendered.headings);
        articleWrap.scrollTop = keepScroll ? prevScroll : 0;
        $('#md-gotop').style.display = articleWrap.scrollTop > GOTOP_SHOW_Y ? 'flex' : 'none';
        statusEl.textContent = '';

        const autoCollapse = rendered.headings.length === 0 || popup.classList.contains('is-narrow');
        applyTocState(popup, _tocUserCollapsed || autoCollapse);
        syncActiveTocHeading();
    } catch (err) {
        if (seq !== _loadSeq) return;
        statusEl.textContent = '加载失败';
        contentEl.innerHTML =
            `<div class="md-state-box is-error">` +
            `<div>无法加载 ${escapeHtml(safePath)}：${escapeHtml(err && err.message ? err.message : String(err))}</div>` +
            `<button type="button" class="md-retry-btn">重试</button>` +
            `</div>`;
        const retryBtn = contentEl.querySelector('.md-retry-btn');
        if (retryBtn) retryBtn.onclick = () => loadAndRender(opts, { keepScroll: false });
        buildTocDOM([]);
        applyTocState(popup, true);
    }
}

export async function openMdPopup(opts = {}) {
    await ensureMdStylesheet();
    const popup = ensurePopupDOM();
    const sameDoc = !!(_currentOpts && _currentOpts.src && opts.src && _currentOpts.src === opts.src);
    _currentOpts = {
        src: opts.src || '',
        markdown: typeof opts.markdown === 'string' ? opts.markdown : undefined,
        title: opts.title || '',
        onlineUrl: opts.onlineUrl || ''
    };

    const targetTheme = (opts.theme === 'dark' || opts.theme === 'light') ? opts.theme : readSavedTheme();
    applyTheme(popup, targetTheme);

    const wasVisible = popup.style.display !== 'none' && popup.style.display !== '';
    popup.style.display = 'flex';
    bringToFront(popup);

    if (!_hasCustomGeometry && !_isMaximized) {
        const bounds = getStageBounds();
        const defaultW = Math.round(bounds.width * DEFAULT_WIDTH_RATIO);
        const w = Math.min(defaultW, Math.max(MIN_WIDTH, bounds.width - 48));
        const h = Math.min(Math.round(bounds.height * DEFAULT_HEIGHT_RATIO), Math.max(MIN_HEIGHT, bounds.height - 48));
        applyPopupRect(popup, {
            left: (bounds.width - w) / 2,
            top: Math.max(16, (bounds.height - h) / 2),
            width: w,
            height: h
        });
    } else if (_isMaximized) {
        const bounds = getStageBounds();
        popup.style.width = bounds.width + 'px';
        popup.style.height = bounds.height + 'px';
        syncNarrowClass(popup);
    } else if (!wasVisible) {
        applyPopupRect(popup, {
            left: popup.offsetLeft,
            top: popup.offsetTop,
            width: popup.offsetWidth,
            height: popup.offsetHeight
        });
    }

    loadAndRender(_currentOpts, { keepScroll: sameDoc && wasVisible });
}

export function closeMdPopup() {
    const popup = document.getElementById(POPUP_ID);
    if (!popup) return;
    popup.style.display = 'none';
    document.body.classList.remove('md-popup-interacting');
}
