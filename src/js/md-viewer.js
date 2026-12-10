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
let _currentRawMd = '';
let _currentSafePath = '';
let _diffHistory = [];
let _diffMode = false;
let _diffFromVal = '';
let _diffToVal = 'current';
let _diffOnlyChanges = false;
let _diffHunks = [];
let _diffActiveHunkIdx = -1;
let _diffBusy = false;
let _diffMinimapRaf = 0;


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
    const stash = (html, plain = '') => {
        const idx = tokens.length;
        tokens.push({ html, plain });
        return `\x00T${idx}\x00`;
    };
    const restoreRawPlain = (str) => {
        let s = String(str ?? '');
        let g = 0;
        while (s.includes('\x00T') && g++ < 8) {
            s = s.replace(/\x00T(\d+)\x00/g, (_, idx) => {
                const tok = tokens[Number(idx)];
                return tok ? tok.plain : '';
            });
        }
        return decodeBasicHtmlEntities(s);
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
                out += stash(`<code>${escapeHtml(code)}</code>`, code);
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
        return pre + stash(`<span class="md-math">${formatLatexMathHtml(expr)}</span>`, formatLatexMathPlain(expr));
    });

    // 3. 反斜杠转义字符
    out = out.replace(/\\([\\`*_{}[\]()#+\-.!|$<>])/g, (_, ch) => stash(escapeHtml(ch), ch));

    // 4. HTML 全量转义，后续仅拼接安全白名单标签
    out = escapeHtml(out);

    // 5. 图片 ![alt](url) —— 属性值强制按纯文本展开后再转义，避免内嵌 HTML token 破坏双引号边界
    out = out.replace(/!\[([^\]]*)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+(?:&quot;([^&]*)&quot;|&#39;([^&]*)&#39;))?\)/g, (_, alt, url, t1, t2) => {
        const safeSrc = sanitizeMdImageUrl(restoreRawPlain(url), ctx.basePath);
        if (!safeSrc) return alt;
        const plainAlt = restoreRawPlain(alt);
        const rawTitle = t1 || t2;
        const titleAttr = rawTitle ? ` title="${escapeHtml(restoreRawPlain(rawTitle))}"` : '';
        return stash(`<img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(plainAlt)}"${titleAttr} loading="lazy">`, plainAlt);
    });

    // 6. 链接 [text](url)
    out = out.replace(/\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)(?:\s+(?:&quot;([^&]*)&quot;|&#39;([^&]*)&#39;))?\)/g, (_, label, url, t1, t2) => {
        const safeHref = sanitizeMdLinkUrl(restoreRawPlain(url), ctx.basePath);
        const inner = applyInlineEmphasis(label);
        if (!safeHref) return inner;
        const rawTitle = t1 || t2;
        const titleAttr = rawTitle ? ` title="${escapeHtml(restoreRawPlain(rawTitle))}"` : '';
        const plainLabel = restoreRawPlain(label);
        if (safeHref.startsWith('#')) {
            return stash(`<a href="${escapeHtml(safeHref)}" class="md-anchor-link"${titleAttr}>${inner}</a>`, plainLabel);
        }
        return stash(`<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${inner}</a>`, plainLabel);
    });

    // 7. 尖括号自动链接与裸链接
    out = out.replace(/&lt;(https?:\/\/[^&<>\s]+)&gt;/g, (_, url) => {
        const rawUrl = restoreRawPlain(url);
        const safe = sanitizeHttpUrl(rawUrl);
        if (!safe) return `&lt;${url}&gt;`;
        return stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${url}</a>`, rawUrl);
    });
    out = out.replace(/(^|[\s(（【\[])(https?:\/\/[^\s<>"'）)】\]]+)/g, (m, pre, url) => {
        const cleanUrl = url.replace(/[.,;:!?。，；：！？]+$/, '');
        const trail = url.slice(cleanUrl.length);
        const rawUrl = restoreRawPlain(cleanUrl);
        const safe = sanitizeHttpUrl(rawUrl);
        if (!safe) return m;
        return pre + stash(`<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${cleanUrl}</a>`, rawUrl) + trail;
    });

    // 8. 粗体、斜体与删除线
    out = applyInlineEmphasis(out);

    // 9. 逐层还原占位符
    let guard = 0;
    while (out.includes('\x00T') && guard++ < 8) {
        out = out.replace(/\x00T(\d+)\x00/g, (_, idx) => {
            const tok = tokens[Number(idx)];
            return tok ? tok.html : '';
        });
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




// --- 历史快照 Diff 引擎（方案 B+：渲染后块/行级 LCS + 段内词级微高亮 + 仅看变更折叠） ---

function formatDiffSnapTime(ts, short = false) {
    if (!ts) return '未知时间';
    const d = new Date(ts);
    const pad = (n) => String(n).padStart(2, '0');
    if (short) {
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isBinarySnapValue(v) {
    return ArrayBuffer.isView(v) || Object.prototype.toString.call(v) === '[object ArrayBuffer]';
}

async function decompressSnapBytes(buffer) {
    const bytes = ArrayBuffer.isView(buffer)
        ? new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength)
        : new Uint8Array(buffer);
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return await new Response(stream).text();
}

async function loadMdSnapshotsForPath(safePath) {
    if (!safePath || !window.SiteCore || typeof window.SiteCore.openMainDB !== 'function') return [];
    const normalized = safePath.startsWith('/') ? safePath : ('/' + safePath);
    const tryKeys = Array.from(new Set([
        normalized,
        normalized.slice(1),
        normalized.toLowerCase(),
        normalized.slice(1).toLowerCase()
    ]));
    const lowerSet = new Set(tryKeys.map(k => k.toLowerCase()));

    let idb = null;
    try {
        idb = await window.SiteCore.openMainDB();
        if (!idb.objectStoreNames.contains('html_snapshots')) return [];
        const rec = await new Promise((resolve) => {
            try {
                const tx = idb.transaction('html_snapshots', 'readonly');
                const os = tx.objectStore('html_snapshots');
                const keysReq = os.getAllKeys();
                keysReq.onsuccess = () => {
                    const allKeys = Array.isArray(keysReq.result) ? keysReq.result : [];
                    let hitKey = null;
                    for (const tk of tryKeys) {
                        if (allKeys.includes(tk)) { hitKey = tk; break; }
                    }
                    if (hitKey === null) {
                        for (const ak of allKeys) {
                            const s = String(ak);
                            let ds = s;
                            try { ds = decodeURI(s); } catch (_) { }
                            if (lowerSet.has(s.toLowerCase()) || lowerSet.has(ds.toLowerCase())) {
                                hitKey = ak;
                                break;
                            }
                        }
                    }
                    if (hitKey === null) { resolve(null); return; }
                    const getReq = os.get(hitKey);
                    getReq.onsuccess = () => resolve(getReq.result || null);
                    getReq.onerror = () => resolve(null);
                };
                keysReq.onerror = () => resolve(null);
                tx.onabort = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
        if (!rec) return [];
        let list = [];
        if (Array.isArray(rec.history)) {
            list = rec.history.filter(it => it && (typeof it.text === 'string' || isBinarySnapValue(it.text)));
        } else if (typeof rec.text === 'string' || isBinarySnapValue(rec.text)) {
            list = [{ text: rec.text, ts: rec.ts || 0, compressed: !!rec.compressed }];
        }
        return list.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    } catch (e) {
        console.warn('[MD Diff] 读取历史快照失败:', e);
        return [];
    } finally {
        if (idb) {
            try { idb.close(); } catch (_) { }
        }
    }
}

async function resolveDiffSourceMd(val) {
    if (val === 'current') return _currentRawMd || '';
    const item = _diffHistory[Number(val)];
    if (!item) return '';
    if (typeof item._decoded === 'string') return item._decoded;
    let text = '';
    if (item.compressed && isBinarySnapValue(item.text)) {
        text = await decompressSnapBytes(item.text);
    } else if (typeof item.text === 'string') {
        text = item.text;
    } else if (isBinarySnapValue(item.text)) {
        const bytes = ArrayBuffer.isView(item.text)
            ? new Uint8Array(item.text.buffer, item.text.byteOffset, item.text.byteLength)
            : new Uint8Array(item.text);
        text = new TextDecoder('utf-8').decode(bytes);
    }
    item._decoded = text;
    return text;
}

function fallbackLcsDiff(a, b) {
    let prefix = 0;
    const minLen = Math.min(a.length, b.length);
    while (prefix < minLen && a[prefix] === b[prefix]) prefix++;
    let suffix = 0;
    while (
        suffix < (minLen - prefix) &&
        a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
    ) {
        suffix++;
    }

    const ops = [];
    for (let i = 0; i < prefix; i++) ops.push({ type: 'equal', oldIdx: i, newIdx: i });

    const aMid = a.slice(prefix, a.length - suffix);
    const bMid = b.slice(prefix, b.length - suffix);
    const n = aMid.length;
    const m = bMid.length;

    if (n === 0) {
        for (let j = 0; j < m; j++) ops.push({ type: 'insert', oldIdx: -1, newIdx: prefix + j });
    } else if (m === 0) {
        for (let i = 0; i < n; i++) ops.push({ type: 'delete', oldIdx: prefix + i, newIdx: -1 });
    } else if (n * m <= 250000) {
        const dp = new Int32Array((n + 1) * (m + 1));
        const stride = m + 1;
        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                if (aMid[i] === bMid[j]) dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
                else dp[i * stride + j] = Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
            }
        }
        let i = 0, j = 0;
        while (i < n && j < m) {
            if (aMid[i] === bMid[j]) {
                ops.push({ type: 'equal', oldIdx: prefix + i, newIdx: prefix + j });
                i++; j++;
            } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
                ops.push({ type: 'delete', oldIdx: prefix + i, newIdx: -1 });
                i++;
            } else {
                ops.push({ type: 'insert', oldIdx: -1, newIdx: prefix + j });
                j++;
            }
        }
        while (i < n) { ops.push({ type: 'delete', oldIdx: prefix + i, newIdx: -1 }); i++; }
        while (j < m) { ops.push({ type: 'insert', oldIdx: -1, newIdx: prefix + j }); j++; }
    } else {
        for (let i = 0; i < n; i++) ops.push({ type: 'delete', oldIdx: prefix + i, newIdx: -1 });
        for (let j = 0; j < m; j++) ops.push({ type: 'insert', oldIdx: -1, newIdx: prefix + j });
    }

    for (let k = 0; k < suffix; k++) {
        ops.push({ type: 'equal', oldIdx: a.length - suffix + k, newIdx: b.length - suffix + k });
    }
    return ops;
}

async function runMdLcsDiff(oldKeys, newKeys) {
    try {
        if ((!window.sharedWasm || !window.sharedWasm.ready) && typeof window.ensureSharedWasm === 'function') {
            await Promise.race([
                window.ensureSharedWasm(),
                new Promise(r => setTimeout(r, 1500))
            ]);
        }
        if (window.sharedWasm && typeof window.sharedWasm.compute_lcs_diff === 'function') {
            const res = window.sharedWasm.compute_lcs_diff(oldKeys, newKeys);
            if (Array.isArray(res)) return res;
        }
    } catch (e) {
        console.warn('[MD Diff] Wasm compute_lcs_diff 降级为纯 JS:', e);
    }
    return fallbackLcsDiff(oldKeys, newKeys);
}

function tokenizeMarkdownForDiff(mdText, basePath) {
    const rendered = renderMarkdown(mdText, { basePath });
    const host = document.createElement('div');
    host.innerHTML = rendered.html;

    const tokens = [];
    const emitElement = (el) => {
        if (!el || el.nodeType !== 1) return;
        const tag = el.tagName.toUpperCase();

        if (/^H[1-6]$/.test(tag)) {
            const level = Number(tag[1]);
            tokens.push({
                type: 'heading',
                level,
                id: el.id || '',
                text: (el.textContent || '').trim(),
                html: el.outerHTML,
                key: `H${level}:${el.innerHTML}`
            });
            return;
        }

        if (tag === 'P' || tag === 'HR') {
            tokens.push({
                type: 'block',
                tag: tag.toLowerCase(),
                html: el.outerHTML,
                key: `${tag}:${el.innerHTML}`
            });
            return;
        }

        if (tag === 'BLOCKQUOTE') {
            tokens.push({ type: 'bq_start', html: '<blockquote>', key: 'BQ_START' });
            for (const child of Array.from(el.children)) emitElement(child);
            tokens.push({ type: 'bq_end', html: '</blockquote>', key: 'BQ_END' });
            return;
        }

        if (tag === 'UL' || tag === 'OL') {
            const lTag = tag.toLowerCase();
            const startAttr = (lTag === 'ol' && el.hasAttribute('start'))
                ? ` start="${escapeHtml(el.getAttribute('start'))}"`
                : '';
            tokens.push({
                type: 'list_start',
                tag: lTag,
                html: `<${lTag}${startAttr}>`,
                key: `LIST_START:${lTag}${startAttr}`
            });
            for (const li of Array.from(el.children)) {
                if (li.tagName && li.tagName.toUpperCase() === 'LI') {
                    tokens.push({
                        type: 'list_item',
                        html: li.outerHTML,
                        key: `LI:${li.innerHTML}`
                    });
                }
            }
            tokens.push({ type: 'list_end', tag: lTag, html: `</${lTag}>`, key: `LIST_END:${lTag}` });
            return;
        }

        if (tag === 'DIV' && el.classList.contains('md-table-wrap')) {
            const table = el.querySelector('table');
            if (!table) {
                tokens.push({ type: 'block', tag: 'div', html: el.outerHTML, key: `DIV:${el.innerHTML}` });
                return;
            }
            tokens.push({ type: 'table_start', html: '<div class="md-table-wrap"><table>', key: 'TBL_START' });
            const theadTr = table.querySelector('thead tr');
            if (theadTr) {
                tokens.push({
                    type: 'table_head',
                    html: `<thead>${theadTr.outerHTML}</thead>`,
                    key: `THEAD:${theadTr.innerHTML}`
                });
            }
            tokens.push({ type: 'tbody_start', html: '<tbody>', key: 'TBODY_START' });
            table.querySelectorAll('tbody > tr').forEach(tr => {
                tokens.push({
                    type: 'table_row',
                    html: tr.outerHTML,
                    key: `TR:${tr.innerHTML}`
                });
            });
            tokens.push({ type: 'table_end', html: '</tbody></table></div>', key: 'TBL_END' });
            return;
        }

        if (tag === 'DIV' && el.classList.contains('md-code-block')) {
            const headEl = el.querySelector('.md-code-head');
            const codeEl = el.querySelector('pre code');
            const langEl = el.querySelector('.md-code-lang');
            const lang = (langEl && langEl.textContent || 'text').trim();
            const headHtml = headEl ? headEl.outerHTML : '';
            tokens.push({
                type: 'code_start',
                html: `<div class="md-code-block">${headHtml}<pre><code>`,
                key: `CODE_START:${lang}`
            });
            const rawCode = codeEl ? (codeEl.textContent || '') : '';
            const lines = rawCode.split('\n');
            for (const line of lines) {
                tokens.push({
                    type: 'code_line',
                    text: line,
                    html: escapeHtml(line),
                    key: `CODE:${line}`
                });
            }
            tokens.push({ type: 'code_end', html: '</code></pre></div>', key: 'CODE_END' });
            return;
        }

        tokens.push({ type: 'block', tag: tag.toLowerCase(), html: el.outerHTML, key: `${tag}:${el.innerHTML}` });
    };

    for (const child of Array.from(host.children)) emitElement(child);
    return tokens;
}

const INLINE_UNIT_RE = /[A-Za-z0-9_]+|\s+|[\u4e00-\u9fff]|[^\sA-Za-z0-9_\u4e00-\u9fff]/g;

function splitInlineUnits(str) {
    const out = [];
    if (!str) return out;
    INLINE_UNIT_RE.lastIndex = 0;
    let m;
    while ((m = INLINE_UNIT_RE.exec(str)) !== null) {
        out.push({ text: m[0], start: m.index, end: m.index + m[0].length });
    }
    return out;
}

function mergeRanges(ranges) {
    if (ranges.length <= 1) return ranges;
    const out = [ranges[0].slice()];
    for (let i = 1; i < ranges.length; i++) {
        const last = out[out.length - 1];
        if (ranges[i][0] <= last[1]) last[1] = Math.max(last[1], ranges[i][1]);
        else out.push(ranges[i].slice());
    }
    return out;
}

function computeInlineDiffRanges(oldText, newText) {
    if (oldText === newText) return null;
    const a = splitInlineUnits(oldText);
    const b = splitInlineUnits(newText);
    if (!a.length || !b.length) return null;

    let pre = 0;
    const minU = Math.min(a.length, b.length);
    while (pre < minU && a[pre].text === b[pre].text) pre++;

    let suf = 0;
    while (suf < (minU - pre) && a[a.length - 1 - suf].text === b[b.length - 1 - suf].text) suf++;

    const aMid = a.slice(pre, a.length - suf);
    const bMid = b.slice(pre, b.length - suf);
    const n = aMid.length;
    const m = bMid.length;

    let matchedChars = 0;
    for (let i = 0; i < pre; i++) matchedChars += a[i].text.length;
    for (let i = 0; i < suf; i++) matchedChars += a[a.length - 1 - i].text.length;

    const delRanges = [];
    const insRanges = [];

    if (n > 0 && m > 0 && n * m <= 36000) {
        const stride = m + 1;
        const dp = new Uint16Array((n + 1) * stride);
        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                if (aMid[i].text === bMid[j].text) {
                    dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
                } else {
                    const down = dp[(i + 1) * stride + j];
                    const right = dp[i * stride + (j + 1)];
                    dp[i * stride + j] = down >= right ? down : right;
                }
            }
        }
        let i = 0, j = 0;
        while (i < n && j < m) {
            if (aMid[i].text === bMid[j].text) {
                matchedChars += aMid[i].text.length;
                i++; j++;
            } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
                delRanges.push([aMid[i].start, aMid[i].end]);
                i++;
            } else {
                insRanges.push([bMid[j].start, bMid[j].end]);
                j++;
            }
        }
        while (i < n) { delRanges.push([aMid[i].start, aMid[i].end]); i++; }
        while (j < m) { insRanges.push([bMid[j].start, bMid[j].end]); j++; }
    } else {
        if (n > 0) delRanges.push([aMid[0].start, aMid[n - 1].end]);
        if (m > 0) insRanges.push([bMid[0].start, bMid[m - 1].end]);
    }

    const maxLen = Math.max(oldText.length, newText.length, 1);
    if (matchedChars / maxLen < 0.25) return null;

    return {
        delRanges: mergeRanges(delRanges),
        insRanges: mergeRanges(insRanges),
        similarity: matchedChars / maxLen
    };
}

function wrapTextRangesInElement(rootEl, ranges, tagName, clsName) {
    if (!rootEl || !ranges || ranges.length === 0) return;
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, null);
    const nodes = [];
    let pos = 0;
    while (walker.nextNode()) {
        const node = walker.currentNode;
        const len = node.nodeValue ? node.nodeValue.length : 0;
        if (len > 0) {
            nodes.push({ node, start: pos, end: pos + len });
            pos += len;
        }
    }

    let rIdx = 0;
    for (const item of nodes) {
        while (rIdx < ranges.length && ranges[rIdx][1] <= item.start) rIdx++;
        if (rIdx >= ranges.length) break;
        if (ranges[rIdx][0] >= item.end) continue;

        const text = item.node.nodeValue;
        const frag = document.createDocumentFragment();
        let cursor = 0;
        for (let k = rIdx; k < ranges.length && ranges[k][0] < item.end; k++) {
            const rs = Math.max(0, ranges[k][0] - item.start);
            const re = Math.min(text.length, ranges[k][1] - item.start);
            if (rs > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, rs)));
            if (re > rs) {
                const wrap = document.createElement(tagName);
                wrap.className = clsName;
                wrap.textContent = text.slice(rs, re);
                frag.appendChild(wrap);
            }
            cursor = Math.max(cursor, re);
        }
        if (cursor < text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));
        item.node.replaceWith(frag);
    }
}

function buildHighlightedCodeLineHtml(text, ranges, tagName, clsName) {
    if (!ranges || ranges.length === 0) return escapeHtml(text);
    let out = '';
    let cursor = 0;
    for (const [s, e] of ranges) {
        const cs = Math.max(cursor, Math.min(s, text.length));
        const ce = Math.max(cs, Math.min(e, text.length));
        if (cs > cursor) out += escapeHtml(text.slice(cursor, cs));
        if (ce > cs) out += `<${tagName} class="${clsName}">${escapeHtml(text.slice(cs, ce))}</${tagName}>`;
        cursor = ce;
    }
    if (cursor < text.length) out += escapeHtml(text.slice(cursor));
    return out;
}

function buildInlineDiffHtmlPair(oldTok, newTok) {
    if (!oldTok || !newTok || oldTok.type !== newTok.type) return null;

    if (oldTok.type === 'code_line') {
        const diff = computeInlineDiffRanges(oldTok.text || '', newTok.text || '');
        if (!diff) return null;
        return {
            oldHtml: buildHighlightedCodeLineHtml(oldTok.text || '', diff.delRanges, 'del', 'md-diff-inline-del'),
            newHtml: buildHighlightedCodeLineHtml(newTok.text || '', diff.insRanges, 'ins', 'md-diff-inline-ins')
        };
    }

    if (oldTok.type === 'table_row') {
        const tOld = document.createElement('template');
        const tNew = document.createElement('template');
        tOld.innerHTML = `<table><tbody>${oldTok.html}</tbody></table>`;
        tNew.innerHTML = `<table><tbody>${newTok.html}</tbody></table>`;
        const trOld = tOld.content.querySelector('tr');
        const trNew = tNew.content.querySelector('tr');
        if (!trOld || !trNew) return null;
        const cellsOld = Array.from(trOld.children);
        const cellsNew = Array.from(trNew.children);
        if (cellsOld.length !== cellsNew.length) return null;
        let anyInline = false;
        for (let c = 0; c < cellsOld.length; c++) {
            const diff = computeInlineDiffRanges(cellsOld[c].textContent || '', cellsNew[c].textContent || '');
            if (diff) {
                wrapTextRangesInElement(cellsOld[c], diff.delRanges, 'del', 'md-diff-inline-del');
                wrapTextRangesInElement(cellsNew[c], diff.insRanges, 'ins', 'md-diff-inline-ins');
                anyInline = true;
            }
        }
        return anyInline ? { oldHtml: trOld.outerHTML, newHtml: trNew.outerHTML } : null;
    }

    if (oldTok.type === 'heading' || oldTok.type === 'block' || oldTok.type === 'list_item') {
        if (oldTok.type === 'block' && oldTok.tag === 'hr') return null;
        const tOld = document.createElement('template');
        const tNew = document.createElement('template');
        tOld.innerHTML = oldTok.html;
        tNew.innerHTML = newTok.html;
        const elOld = tOld.content.firstElementChild;
        const elNew = tNew.content.firstElementChild;
        if (!elOld || !elNew) return null;
        const diff = computeInlineDiffRanges(elOld.textContent || '', elNew.textContent || '');
        if (!diff) return null;
        wrapTextRangesInElement(elOld, diff.delRanges, 'del', 'md-diff-inline-del');
        wrapTextRangesInElement(elNew, diff.insRanges, 'ins', 'md-diff-inline-ins');
        return { oldHtml: elOld.outerHTML, newHtml: elNew.outerHTML };
    }

    return null;
}

const DIFF_STRUCT_TYPES = new Set([
    'bq_start', 'bq_end', 'list_start', 'list_end',
    'table_start', 'tbody_start', 'table_end', 'code_start', 'code_end'
]);

function tagRootHtmlElement(html, cls, hunkId, kind) {
    return html.replace(/^<([a-zA-Z0-9-]+)([^>]*)>/, (_, tag, attrs) => {
        let nextAttrs = attrs || '';
        if (/\bclass="/i.test(nextAttrs)) {
            nextAttrs = nextAttrs.replace(/\bclass="([^"]*)"/i, (m, c) => `class="${c} ${cls}"`);
        } else {
            nextAttrs += ` class="${cls}"`;
        }
        nextAttrs += ` data-diff-hunk="${hunkId}" data-diff-kind="${kind}"`;
        return `<${tag}${nextAttrs}>`;
    });
}

function assembleMdDiffHtml(oldTokens, newTokens, diffOps) {
    const opHunk = new Int32Array(diffOps.length).fill(-1);
    const inlineHtmlOverride = new Map();
    let nextHunkId = 0;

    let i = 0;
    while (i < diffOps.length) {
        const op = diffOps[i];
        const tok = op.type === 'delete' ? oldTokens[op.oldIdx] : newTokens[op.newIdx];
        if (op.type === 'equal' || !tok || DIFF_STRUCT_TYPES.has(tok.type)) {
            i++;
            continue;
        }
        const hunkId = nextHunkId++;
        const delIndices = [];
        const insIndices = [];
        let j = i;
        while (j < diffOps.length) {
            const cur = diffOps[j];
            if (cur.type === 'equal') break;
            const cTok = cur.type === 'delete' ? oldTokens[cur.oldIdx] : newTokens[cur.newIdx];
            if (cTok && !DIFF_STRUCT_TYPES.has(cTok.type)) {
                opHunk[j] = hunkId;
                if (cur.type === 'delete') delIndices.push(j);
                else insIndices.push(j);
            }
            j++;
        }

        const usedIns = new Set();
        for (const dIdx of delIndices) {
            const dTok = oldTokens[diffOps[dIdx].oldIdx];
            let bestPair = null;
            let bestI = -1;
            for (const nIdx of insIndices) {
                if (usedIns.has(nIdx)) continue;
                const nTok = newTokens[diffOps[nIdx].newIdx];
                if (!nTok || nTok.type !== dTok.type) continue;
                const paired = buildInlineDiffHtmlPair(dTok, nTok);
                if (paired) {
                    bestPair = paired;
                    bestI = nIdx;
                    break;
                }
            }
            if (bestPair && bestI !== -1) {
                usedIns.add(bestI);
                inlineHtmlOverride.set(dIdx, bestPair.oldHtml);
                inlineHtmlOverride.set(bestI, bestPair.newHtml);
            }
        }
        i = j;
    }

    const out = [];
    let inCode = false;
    let inTable = false;
    let inTbody = false;
    let openListTag = '';
    let inQuote = false;

    const closeCode = () => { if (inCode) { out.push('</code></pre></div>'); inCode = false; } };
    const closeTable = () => {
        if (inTbody) { out.push('</tbody>'); inTbody = false; }
        if (inTable) { out.push('</table></div>'); inTable = false; }
    };
    const closeList = () => { if (openListTag) { out.push(`</${openListTag}>`); openListTag = ''; } };
    const closeQuote = () => { if (inQuote) { out.push('</blockquote>'); inQuote = false; } };

    for (let idx = 0; idx < diffOps.length; idx++) {
        const op = diffOps[idx];
        const isDel = op.type === 'delete';
        const isIns = op.type === 'insert';
        const tok = isDel ? oldTokens[op.oldIdx] : newTokens[op.newIdx];
        if (!tok) continue;

        switch (tok.type) {
            case 'code_start':
                if (isDel && inCode) break;
                closeCode(); closeTable(); closeList();
                out.push(tok.html);
                inCode = true;
                break;
            case 'code_end':
                if (!inCode) break;
                closeCode();
                break;
            case 'code_line': {
                if (!inCode) {
                    closeTable(); closeList();
                    out.push('<div class="md-code-block"><pre><code>');
                    inCode = true;
                }
                const inner = inlineHtmlOverride.has(idx) ? inlineHtmlOverride.get(idx) : tok.html;
                const safeLine = inner === '' ? ' ' : inner;
                if (isIns || isDel) {
                    const cls = isIns ? 'md-diff-add' : 'md-diff-del';
                    const kind = isIns ? 'add' : 'del';
                    out.push(`<span class="md-diff-code-line ${cls}" data-diff-hunk="${opHunk[idx]}" data-diff-kind="${kind}">${safeLine}</span>`);
                } else {
                    out.push(`<span class="md-diff-code-line">${safeLine}</span>`);
                }
                break;
            }
            case 'table_start':
                if (isDel && inTable) break;
                closeCode(); closeTable(); closeList();
                out.push(tok.html);
                inTable = true;
                break;
            case 'table_head':
                if (!inTable) { closeCode(); closeList(); out.push('<div class="md-table-wrap"><table>'); inTable = true; }
                if (inTbody) break;
                if (isIns || isDel) {
                    const cls = isIns ? 'md-diff-add' : 'md-diff-del';
                    const kind = isIns ? 'add' : 'del';
                    out.push(tok.html.replace(/<tr([^>]*)>/, `<tr$1 class="${cls}" data-diff-hunk="${opHunk[idx]}" data-diff-kind="${kind}">`));
                } else {
                    out.push(tok.html);
                }
                break;
            case 'tbody_start':
                if (!inTable) { closeCode(); closeList(); out.push('<div class="md-table-wrap"><table>'); inTable = true; }
                if (!inTbody) { out.push('<tbody>'); inTbody = true; }
                break;
            case 'table_row': {
                if (!inTable) { closeCode(); closeList(); out.push('<div class="md-table-wrap"><table><tbody>'); inTable = true; inTbody = true; }
                else if (!inTbody) { out.push('<tbody>'); inTbody = true; }
                const html = inlineHtmlOverride.has(idx) ? inlineHtmlOverride.get(idx) : tok.html;
                if (isIns || isDel) {
                    out.push(tagRootHtmlElement(html, isIns ? 'md-diff-add' : 'md-diff-del', opHunk[idx], isIns ? 'add' : 'del'));
                } else {
                    out.push(html);
                }
                break;
            }
            case 'table_end':
                closeTable();
                break;
            case 'list_start':
                if (isDel && openListTag) break;
                closeCode(); closeTable(); closeList();
                out.push(tok.html);
                openListTag = tok.tag || 'ul';
                break;
            case 'list_item': {
                if (!openListTag) { closeCode(); closeTable(); out.push('<ul>'); openListTag = 'ul'; }
                const html = inlineHtmlOverride.has(idx) ? inlineHtmlOverride.get(idx) : tok.html;
                if (isIns || isDel) {
                    out.push(tagRootHtmlElement(html, isIns ? 'md-diff-add' : 'md-diff-del', opHunk[idx], isIns ? 'add' : 'del'));
                } else {
                    out.push(html);
                }
                break;
            }
            case 'list_end':
                closeList();
                break;
            case 'bq_start':
                if (isDel && inQuote) break;
                closeCode(); closeTable(); closeList();
                if (!inQuote) { out.push('<blockquote>'); inQuote = true; }
                break;
            case 'bq_end':
                closeCode(); closeTable(); closeList();
                closeQuote();
                break;
            case 'heading':
            case 'block': {
                closeCode(); closeTable(); closeList();
                let html = inlineHtmlOverride.has(idx) ? inlineHtmlOverride.get(idx) : tok.html;
                if (tok.type === 'heading' && isDel) {
                    html = html.replace(/\bid="([^"]*)"/, 'id="del-$1"');
                }
                if (isIns || isDel) {
                    out.push(tagRootHtmlElement(html, isIns ? 'md-diff-add' : 'md-diff-del', opHunk[idx], isIns ? 'add' : 'del'));
                } else {
                    out.push(html);
                }
                break;
            }
        }
    }

    closeCode();
    closeTable();
    closeList();
    closeQuote();
    return out.join('\n');
}

function createMdDiffSelect(container, options, currentVal, onChange) {
    if (!container) return null;
    container.textContent = '';

    const wrap = document.createElement('div');
    wrap.className = 'md-diff-select';
    wrap.tabIndex = 0;

    const labelSpan = document.createElement('span');
    labelSpan.className = 'md-diff-select-val';
    const caret = document.createElement('span');
    caret.className = 'md-diff-select-caret';
    caret.textContent = '▾';
    const menu = document.createElement('div');
    menu.className = 'md-diff-select-menu';

    let val = currentVal;
    const syncDisplay = () => {
        const hit = options.find(o => o.val === val) || options[0];
        if (!hit) return;
        val = hit.val;
        labelSpan.textContent = hit.label;
        wrap.title = hit.fullTitle || hit.label;
        menu.querySelectorAll('.md-diff-select-opt').forEach(el => {
            el.classList.toggle('is-selected', el.dataset.val === val);
        });
    };

    for (const opt of options) {
        const row = document.createElement('div');
        row.className = 'md-diff-select-opt';
        row.dataset.val = opt.val;
        const left = document.createElement('span');
        left.textContent = opt.label;
        const right = document.createElement('span');
        right.className = 'md-diff-select-time';
        right.textContent = opt.shortTime || '';
        row.append(left, right);
        row.addEventListener('click', (e) => {
            e.stopPropagation();
            wrap.classList.remove('open');
            if (opt.val !== val) {
                val = opt.val;
                syncDisplay();
                if (typeof onChange === 'function') onChange(val);
            }
        });
        menu.appendChild(row);
    }

    wrap.addEventListener('click', (e) => {
        e.stopPropagation();
        const wasOpen = wrap.classList.contains('open');
        document.querySelectorAll('#md-diff-bar .md-diff-select.open').forEach(el => el.classList.remove('open'));
        if (!wasOpen) wrap.classList.add('open');
    });

    wrap.append(labelSpan, caret, menu);
    container.appendChild(wrap);
    syncDisplay();
    return { getValue: () => val, setValue: (v) => { val = v; syncDisplay(); } };
}

function foldUnchangedChildren(parent, itemSelector, makeSep, hasChangeFn) {
    const items = Array.from(parent.children).filter(el => el.matches(itemSelector));
    if (items.length === 0) return;

    let run = [];
    const flushRun = () => {
        if (run.length === 0) return;
        const sep = makeSep(run.length);
        const hiddenBatch = run.slice();
        sep.addEventListener('click', (e) => {
            e.stopPropagation();
            hiddenBatch.forEach(el => el.classList.remove('md-diff-hidden'));
            sep.remove();
            scheduleDiffMinimapRender();
        });
        run[0].before(sep);
        run = [];
    };

    for (const el of items) {
        if (hasChangeFn(el)) {
            flushRun();
        } else {
            el.classList.add('md-diff-hidden');
            run.push(el);
        }
    }
    flushRun();
}

function applyDiffOnlyFilter(enabled) {
    const contentEl = $('#md-content');
    if (!contentEl) return;

    contentEl.querySelectorAll('.md-diff-fold-sep').forEach(el => el.remove());
    contentEl.querySelectorAll('.md-diff-hidden').forEach(el => el.classList.remove('md-diff-hidden'));
    contentEl.querySelectorAll('.md-diff-ctx-heading').forEach(el => el.classList.remove('md-diff-ctx-heading'));
    contentEl.classList.toggle('is-diff-only', !!enabled);

    if (!enabled) {
        scheduleDiffMinimapRender();
        return;
    }

    const topChildren = Array.from(contentEl.children);
    const keepSet = new Set();
    const headingStack = [null, null, null, null, null, null];

    for (const el of topChildren) {
        const tag = el.tagName ? el.tagName.toUpperCase() : '';
        if (/^H[1-6]$/.test(tag) && !el.classList.contains('md-diff-del')) {
            const lv = Number(tag[1]) - 1;
            headingStack[lv] = el;
            for (let k = lv + 1; k < 6; k++) headingStack[k] = null;
        }
        const hasChange = el.hasAttribute('data-diff-hunk') || !!el.querySelector('[data-diff-hunk]');
        if (hasChange) {
            keepSet.add(el);
            for (let k = 0; k < 6; k++) {
                if (headingStack[k]) {
                    keepSet.add(headingStack[k]);
                    headingStack[k].classList.add('md-diff-ctx-heading');
                }
            }

            if (tag === 'UL' || tag === 'OL') {
                foldUnchangedChildren(
                    el,
                    'li',
                    (n) => {
                        const li = document.createElement('li');
                        li.className = 'md-diff-fold-sep';
                        li.textContent = `··· 已折叠 ${n} 项未变更条目（点击展开） ···`;
                        return li;
                    },
                    (li) => li.hasAttribute('data-diff-hunk') || !!li.querySelector('[data-diff-hunk]')
                );
            } else if (tag === 'DIV' && el.classList.contains('md-table-wrap')) {
                const tbody = el.querySelector('tbody');
                if (tbody) {
                    const colCount = Math.max(1, el.querySelectorAll('thead th, tbody tr:first-child td').length);
                    foldUnchangedChildren(
                        tbody,
                        'tr',
                        (n) => {
                            const tr = document.createElement('tr');
                            tr.className = 'md-diff-fold-sep';
                            const td = document.createElement('td');
                            td.colSpan = colCount;
                            td.textContent = `··· 已折叠 ${n} 行未变更表格（点击展开） ···`;
                            tr.appendChild(td);
                            return tr;
                        },
                        (tr) => tr.hasAttribute('data-diff-hunk') || !!tr.querySelector('[data-diff-hunk]')
                    );
                }
            } else if (tag === 'DIV' && el.classList.contains('md-code-block')) {
                const codeEl = el.querySelector('pre code');
                if (codeEl) {
                    foldUnchangedChildren(
                        codeEl,
                        '.md-diff-code-line',
                        (n) => {
                            const sp = document.createElement('span');
                            sp.className = 'md-diff-code-line md-diff-fold-sep';
                            sp.textContent = `··· 已折叠 ${n} 行未变更代码（点击展开） ···`;
                            return sp;
                        },
                        (sp) => sp.hasAttribute('data-diff-hunk')
                    );
                }
            } else if (tag === 'BLOCKQUOTE') {
                foldUnchangedChildren(
                    el,
                    '*',
                    (n) => {
                        const div = document.createElement('div');
                        div.className = 'md-diff-fold-sep';
                        div.textContent = `··· 已折叠 ${n} 处未变更引用（点击展开） ···`;
                        return div;
                    },
                    (ch) => ch.hasAttribute('data-diff-hunk') || !!ch.querySelector('[data-diff-hunk]')
                );
            }
        }
    }

    foldUnchangedChildren(
        contentEl,
        '*',
        (n) => {
            const div = document.createElement('div');
            div.className = 'md-diff-fold-sep';
            div.textContent = `··· 已折叠 ${n} 处未变更内容（点击展开） ···`;
            return div;
        },
        (el) => keepSet.has(el)
    );

    scheduleDiffMinimapRender();
}

function collectDiffHunksFromDOM() {
    const contentEl = $('#md-content');
    if (!contentEl) return [];
    const map = new Map();
    const order = [];
    contentEl.querySelectorAll('[data-diff-hunk]').forEach(el => {
        const id = Number(el.dataset.diffHunk);
        const kind = el.dataset.diffKind === 'del' ? 'del' : 'add';
        let h = map.get(id);
        if (!h) {
            h = { id, hasAdd: false, hasDel: false, firstEl: el, els: [] };
            map.set(id, h);
            order.push(h);
        }
        if (kind === 'add') h.hasAdd = true;
        else h.hasDel = true;
        h.els.push(el);
    });
    return order.map(h => ({
        id: h.id,
        kind: (h.hasAdd && h.hasDel) ? 'mod' : (h.hasAdd ? 'add' : 'del'),
        firstEl: h.firstEl,
        els: h.els
    }));
}

function updateDiffSummaryUI() {
    const sumEl = $('#md-diff-summary');
    const prevBtn = $('#md-diff-prev');
    const nextBtn = $('#md-diff-next');
    const total = _diffHunks.length;
    if (sumEl) {
        if (total === 0) sumEl.textContent = '无内容差异';
        else if (_diffActiveHunkIdx >= 0) sumEl.textContent = `${_diffActiveHunkIdx + 1} / ${total} 处变更`;
        else sumEl.textContent = `共 ${total} 处变更`;
    }
    if (prevBtn) prevBtn.disabled = total === 0;
    if (nextBtn) nextBtn.disabled = total === 0;
}

function jumpToDiffHunk(index, { smooth = true } = {}) {
    const total = _diffHunks.length;
    if (total === 0) return;
    const nextIdx = ((index % total) + total) % total;

    if (_diffActiveHunkIdx >= 0 && _diffHunks[_diffActiveHunkIdx]) {
        _diffHunks[_diffActiveHunkIdx].els.forEach(el => el.classList.remove('is-diff-active'));
    }
    _diffActiveHunkIdx = nextIdx;
    const hunk = _diffHunks[nextIdx];
    hunk.els.forEach(el => el.classList.add('is-diff-active'));
    updateDiffSummaryUI();

    const articleWrap = $('#md-article-wrap');
    if (articleWrap && hunk.firstEl) {
        const scale = window._tpZoom || 1;
        const wrapRect = articleWrap.getBoundingClientRect();
        const elRect = hunk.firstEl.getBoundingClientRect();
        const nextTop = Math.max(
            0,
            articleWrap.scrollTop + (elRect.top - wrapRect.top) / scale - articleWrap.clientHeight * 0.35
        );
        articleWrap.scrollTo({ top: nextTop, behavior: smooth ? 'smooth' : 'auto' });
    }
}

function renderDiffMinimap() {
    const mm = $('#md-diff-minimap');
    const articleWrap = $('#md-article-wrap');
    if (!mm || !articleWrap) return;

    mm.textContent = '';
    if (!_diffMode || _diffHunks.length === 0) {
        mm.style.display = 'none';
        return;
    }

    const totalH = Math.max(articleWrap.scrollHeight, 1);
    const scale = window._tpZoom || 1;
    const wrapTop = articleWrap.getBoundingClientRect().top;
    const scrollTop = articleWrap.scrollTop;
    const frag = document.createDocumentFragment();

    _diffHunks.forEach((hunk, idx) => {
        let minTop = Infinity;
        let maxBot = -Infinity;
        for (const el of hunk.els) {
            if (el.classList.contains('md-diff-hidden')) continue;
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) continue;
            const t = scrollTop + (r.top - wrapTop) / scale;
            const b = scrollTop + (r.bottom - wrapTop) / scale;
            if (t < minTop) minTop = t;
            if (b > maxBot) maxBot = b;
        }
        if (!Number.isFinite(minTop)) return;

        const mark = document.createElement('div');
        mark.className = `md-diff-mm-mark is-${hunk.kind}`;
        mark.style.top = `${Math.max(0, Math.min(99, (minTop / totalH) * 100))}%`;
        mark.style.height = `max(4px, ${Math.max(0.5, ((maxBot - minTop) / totalH) * 100)}%)`;
        mark.title = `变更 #${idx + 1} (${hunk.kind === 'mod' ? '修改' : hunk.kind === 'add' ? '新增' : '删除'})`;
        mark.addEventListener('click', (e) => {
            e.stopPropagation();
            jumpToDiffHunk(idx);
        });
        frag.appendChild(mark);
    });

    mm.appendChild(frag);
    mm.style.display = mm.childElementCount > 0 ? 'block' : 'none';
}

function scheduleDiffMinimapRender() {
    if (_diffMinimapRaf) cancelAnimationFrame(_diffMinimapRaf);
    _diffMinimapRaf = requestAnimationFrame(() => {
        _diffMinimapRaf = 0;
        renderDiffMinimap();
    });
}

function applyTocDiffMarkers() {
    const contentEl = $('#md-content');
    if (!contentEl) return;

    _tocItemById.forEach(btn => {
        btn.querySelectorAll('.md-toc-diff-dot').forEach(d => d.remove());
    });
    if (!_diffMode || _diffHunks.length === 0) return;

    const directStatus = new Map();
    const indirectStatus = new Map();
    const recordKind = (map, id, kind) => {
        if (!id) return;
        let st = map.get(id);
        if (!st) { st = { add: false, del: false }; map.set(id, st); }
        if (kind === 'add') st.add = true;
        else if (kind === 'del') st.del = true;
        else { st.add = true; st.del = true; }
    };

    const headingStack = [null, null, null, null, null, null];
    let curHeadingId = '';

    for (const el of Array.from(contentEl.children)) {
        const tag = el.tagName ? el.tagName.toUpperCase() : '';
        if (/^H[1-6]$/.test(tag) && !el.classList.contains('md-diff-del')) {
            const lv = Number(tag[1]) - 1;
            headingStack[lv] = el.id || '';
            for (let k = lv + 1; k < 6; k++) headingStack[k] = null;
            curHeadingId = el.id || '';
        }
        const changedNodes = el.hasAttribute('data-diff-hunk')
            ? [el]
            : Array.from(el.querySelectorAll('[data-diff-hunk]'));
        if (changedNodes.length === 0) continue;

        let hasAdd = false;
        let hasDel = false;
        for (const n of changedNodes) {
            if (n.dataset.diffKind === 'del') hasDel = true;
            else hasAdd = true;
        }
        const kind = (hasAdd && hasDel) ? 'mod' : (hasAdd ? 'add' : 'del');
        if (curHeadingId) recordKind(directStatus, curHeadingId, kind);
        for (let k = 0; k < 6; k++) {
            const aid = headingStack[k];
            if (aid && aid !== curHeadingId) recordKind(indirectStatus, aid, kind);
        }
    }

    _tocItemById.forEach((btn, id) => {
        const direct = directStatus.get(id);
        const indirect = indirectStatus.get(id);
        const st = direct || indirect;
        if (!st) return;
        const kind = (st.add && st.del) ? 'mod' : (st.add ? 'add' : 'del');
        const dot = document.createElement('span');
        dot.className = `md-toc-diff-dot is-${kind}` + (direct ? '' : ' is-indirect');
        dot.title = kind === 'mod' ? '该章节有修改' : (kind === 'add' ? '该章节有新增' : '该章节有删除');
        btn.appendChild(dot);
    });
}

function buildDiffVersionOptions() {
    const total = _diffHistory.length + 1;
    const opts = [{ val: 'current', label: `v${total}`, shortTime: '最新版', fullTitle: `v${total} · 最新版` }];
    for (let i = 0; i < _diffHistory.length; i++) {
        const vNum = total - 1 - i;
        const ts = _diffHistory[i].ts || 0;
        opts.push({
            val: String(i),
            label: `v${vNum}`,
            shortTime: formatDiffSnapTime(ts, true),
            fullTitle: `v${vNum} · ${formatDiffSnapTime(ts, false)}`
        });
    }
    return opts;
}

function syncDiffControlsVisibility() {
    const diffBtn = $('#md-diff-btn');
    if (!diffBtn) return;
    const hasSnaps = _diffHistory.length > 0;
    diffBtn.style.display = hasSnaps ? 'inline-flex' : 'none';
    diffBtn.classList.toggle('is-active', _diffMode);
    if (hasSnaps) {
        diffBtn.title = _diffMode
            ? '退出历史版本对比'
            : `对比历史版本差异（共 ${_diffHistory.length + 1} 版）`;
    }
}

async function computeAndRenderDiff({ jumpFirst = true } = {}) {
    if (_diffBusy || !_diffMode) return;
    const popup = document.getElementById(POPUP_ID);
    const contentEl = $('#md-content');
    const statusEl = $('#md-status-tag');
    if (!popup || !contentEl) return;

    if (_diffFromVal === _diffToVal) {
        const sumEl = $('#md-diff-summary');
        if (sumEl) sumEl.textContent = '版本相同';
        return;
    }

    _diffBusy = true;
    statusEl.textContent = '计算 Diff...';
    const seq = _loadSeq;

    try {
        const [oldMd, newMd] = await Promise.all([
            resolveDiffSourceMd(_diffFromVal),
            resolveDiffSourceMd(_diffToVal)
        ]);
        if (seq !== _loadSeq || !_diffMode) return;

        const oldTokens = tokenizeMarkdownForDiff(oldMd, _currentSafePath || '/');
        const newTokens = tokenizeMarkdownForDiff(newMd, _currentSafePath || '/');
        const diffOps = await runMdLcsDiff(
            oldTokens.map(t => t.key),
            newTokens.map(t => t.key)
        );
        if (seq !== _loadSeq || !_diffMode) return;

        contentEl.innerHTML = assembleMdDiffHtml(oldTokens, newTokens, diffOps);

        const tocHeadings = Array.from(contentEl.querySelectorAll('.md-heading:not(.md-diff-del)')).map(el => ({
            level: Number(el.tagName[1]) || 1,
            id: el.id || '',
            text: (el.textContent || '').trim()
        }));
        buildTocDOM(tocHeadings);

        _diffHunks = collectDiffHunksFromDOM();
        _diffActiveHunkIdx = -1;
        applyDiffOnlyFilter(_diffOnlyChanges);
        applyTocDiffMarkers();
        updateDiffSummaryUI();
        scheduleDiffMinimapRender();
        statusEl.textContent = '';

        if (jumpFirst && _diffHunks.length > 0) {
            requestAnimationFrame(() => jumpToDiffHunk(0, { smooth: false }));
        }
    } catch (err) {
        console.error('[MD Diff] 对比计算失败:', err);
        statusEl.textContent = 'Diff 计算失败';
    } finally {
        _diffBusy = false;
    }
}

async function enterDiffMode() {
    if (_diffHistory.length === 0) return;
    const popup = document.getElementById(POPUP_ID);
    const diffBar = $('#md-diff-bar');
    if (!popup || !diffBar) return;

    const opts = buildDiffVersionOptions();
    if (!_diffToVal || !opts.some(o => o.val === _diffToVal)) _diffToVal = 'current';
    if (!_diffFromVal || !opts.some(o => o.val === _diffFromVal) || _diffFromVal === _diffToVal) {
        _diffFromVal = opts[1] ? opts[1].val : opts[0].val;
    }

    createMdDiffSelect($('#md-diff-to-wrap'), opts, _diffToVal, (val) => {
        _diffToVal = val;
        computeAndRenderDiff({ jumpFirst: true });
    });
    createMdDiffSelect($('#md-diff-from-wrap'), opts, _diffFromVal, (val) => {
        _diffFromVal = val;
        computeAndRenderDiff({ jumpFirst: true });
    });

    const onlyCb = $('#md-diff-only-cb');
    if (onlyCb) onlyCb.checked = _diffOnlyChanges;

    _diffMode = true;
    diffBar.hidden = false;
    popup.classList.add('is-diff-mode');
    syncDiffControlsVisibility();
    await computeAndRenderDiff({ jumpFirst: true });
}

function exitDiffMode({ rerender = true } = {}) {
    const popup = document.getElementById(POPUP_ID);
    const diffBar = $('#md-diff-bar');
    const mm = $('#md-diff-minimap');
    const contentEl = $('#md-content');

    _diffMode = false;
    _diffHunks = [];
    _diffActiveHunkIdx = -1;
    if (diffBar) diffBar.hidden = true;
    if (mm) { mm.textContent = ''; mm.style.display = 'none'; }
    if (popup) popup.classList.remove('is-diff-mode');
    if (contentEl) contentEl.classList.remove('is-diff-only');
    syncDiffControlsVisibility();

    if (rerender && contentEl && typeof _currentRawMd === 'string' && _currentRawMd.length > 0) {
        const rendered = renderMarkdown(_currentRawMd, { basePath: _currentSafePath || '/' });
        contentEl.innerHTML = rendered.html;
        buildTocDOM(rendered.headings);
        syncActiveTocHeading();
    }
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
    if (_diffMode) scheduleDiffMinimapRender();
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
                `<button type="button" id="md-diff-btn" class="md-hdr-btn" style="display:none;" title="对比历史版本差异">Diff</button>` +
                `<button type="button" id="md-reload" class="md-hdr-btn" title="重新加载文档">刷新</button>` +
                `<button type="button" id="md-theme-toggle" class="md-hdr-btn" title="当前浅色主题，点击切换为深色" aria-pressed="false">🌙 Dark</button>` +
                `<button type="button" id="md-toc-toggle" class="md-hdr-btn is-active" title="展开/收起右侧目录" aria-expanded="true">目录</button>` +
                `<button type="button" id="md-maximize" class="md-hdr-btn" title="最大化窗口">□</button>` +
                `<button type="button" id="md-close" class="md-hdr-btn">Close</button>` +
            `</div>` +
        `</div>` +
        `<div id="md-diff-bar" hidden>` +
            `<div class="md-diff-ver-group">` +
                `<div id="md-diff-to-wrap"></div>` +
                `<span class="md-diff-sep-txt">based on</span>` +
                `<div id="md-diff-from-wrap"></div>` +
            `</div>` +
            `<div class="md-diff-nav-group">` +
                `<span id="md-diff-summary"></span>` +
                `<button type="button" id="md-diff-prev" class="md-hdr-btn" title="上一处变更 (Shift+F7)">▲</button>` +
                `<button type="button" id="md-diff-next" class="md-hdr-btn" title="下一处变更 (F7)">▼</button>` +
            `</div>` +
            `<label id="md-diff-only-wrap" title="折叠未变更段落，仅保留变更内容与所属章节标题">` +
                `<input type="checkbox" id="md-diff-only-cb">仅看变更` +
            `</label>` +
            `<button type="button" id="md-diff-exit" class="md-hdr-btn">退出 Diff</button>` +
        `</div>` +
        `<div id="md-body">` +
            `<div id="md-article-wrap"><article id="md-content" class="md-article"></article></div>` +
            `<div id="md-diff-minimap" aria-hidden="true"></div>` +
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

    $('#md-diff-btn').addEventListener('click', () => {
        if (_diffMode) exitDiffMode({ rerender: true });
        else enterDiffMode();
    });

    $('#md-diff-prev').addEventListener('click', () => {
        if (_diffHunks.length === 0) return;
        const base = _diffActiveHunkIdx < 0 ? _diffHunks.length : _diffActiveHunkIdx;
        jumpToDiffHunk(base - 1);
    });

    $('#md-diff-next').addEventListener('click', () => {
        if (_diffHunks.length === 0) return;
        jumpToDiffHunk(_diffActiveHunkIdx + 1);
    });

    $('#md-diff-only-cb').addEventListener('change', (e) => {
        _diffOnlyChanges = !!e.target.checked;
        if (_diffMode) applyDiffOnlyFilter(_diffOnlyChanges);
    });

    $('#md-diff-exit').addEventListener('click', () => exitDiffMode({ rerender: true }));

    document.addEventListener('click', (e) => {
        if (!e.target || !e.target.closest || !e.target.closest('.md-diff-select')) {
            document.querySelectorAll('#md-diff-bar .md-diff-select.open').forEach(el => el.classList.remove('open'));
        }
    });

    $('#md-reload').addEventListener('click', () => {
        if (_currentOpts) loadAndRender(_currentOpts, { keepScroll: true, preserveDiff: _diffMode });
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
            let codeText = '';
            if (codeEl) {
                const diffLines = codeEl.querySelectorAll('.md-diff-code-line');
                if (diffLines.length > 0) {
                    codeText = Array.from(diffLines)
                        .filter(el => !el.classList.contains('md-diff-del') && !el.classList.contains('md-diff-fold-sep'))
                        .map(el => el.textContent || '')
                        .join('\n');
                } else {
                    codeText = codeEl.textContent || '';
                }
            }
            const ok = codeEl ? await copyTextFallback(codeText) : false;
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
        if (popup.style.display === 'none') return;
        if (_diffMode && e.key === 'F7') {
            e.preventDefault();
            if (_diffHunks.length > 0) {
                const base = _diffActiveHunkIdx < 0 ? (e.shiftKey ? _diffHunks.length : -1) : _diffActiveHunkIdx;
                jumpToDiffHunk(e.shiftKey ? base - 1 : base + 1);
            }
            return;
        }
        if (e.key !== 'Escape') return;
        const openMenus = popup.querySelectorAll('#md-diff-bar .md-diff-select.open');
        if (openMenus.length > 0) {
            openMenus.forEach(el => el.classList.remove('open'));
            return;
        }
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
    if (_diffMode && _diffOnlyChanges && target.classList.contains('md-diff-hidden')) {
        _diffOnlyChanges = false;
        const cb = $('#md-diff-only-cb');
        if (cb) cb.checked = false;
        applyDiffOnlyFilter(false);
    }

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
        const lbl = document.createElement('span');
        lbl.className = 'md-toc-label';
        lbl.textContent = h.text;
        btn.appendChild(lbl);
        btn.title = h.text;
        _tocItemById.set(h.id, btn);
        frag.appendChild(btn);
    }
    tocList.replaceChildren(frag);
    if (headings[0]) setActiveTocItem(headings[0].id);
}


// --- 文档拉取与渲染入口 ---

async function loadAndRender(opts, { keepScroll = false, preserveDiff = false } = {}) {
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
        exitDiffMode({ rerender: false });
        _currentRawMd = opts.markdown;
        _currentSafePath = '/';
        _diffHistory = [];
        syncDiffControlsVisibility();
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
        exitDiffMode({ rerender: false });
        _currentRawMd = '';
        _currentSafePath = '';
        _diffHistory = [];
        syncDiffControlsVisibility();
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
        if (isLocal && safePath.toLowerCase() === '/readme.md' && typeof window.checkReadmeUpdate === 'function') {
            try { await window.checkReadmeUpdate(); } catch (_) { }
            if (seq !== _loadSeq) return;
        }
        const [res, snapshots] = await Promise.all([
            fetch(safePath, {
                cache: isLocal ? 'no-store' : 'no-cache',
                credentials: 'same-origin'
            }),
            loadMdSnapshotsForPath(safePath)
        ]);
        if (seq !== _loadSeq) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const mdText = await res.text();
        if (seq !== _loadSeq) return;

        const switchedDoc = _currentSafePath !== safePath;
        _currentRawMd = mdText;
        _currentSafePath = safePath;
        _diffHistory = snapshots;
        if (switchedDoc) {
            _diffFromVal = '';
            _diffToVal = 'current';
        }
        syncDiffControlsVisibility();

        const wantDiff = (!!opts.openDiff || (preserveDiff && !switchedDoc)) && _diffHistory.length > 0;
        if (wantDiff) {
            const autoCollapse = popup.classList.contains('is-narrow');
            applyTocState(popup, _tocUserCollapsed || autoCollapse);
            await enterDiffMode();
        } else {
            exitDiffMode({ rerender: false });
            const rendered = renderMarkdown(mdText, { basePath: safePath });
            contentEl.innerHTML = rendered.html;
            buildTocDOM(rendered.headings);
            articleWrap.scrollTop = keepScroll ? prevScroll : 0;
            $('#md-gotop').style.display = articleWrap.scrollTop > GOTOP_SHOW_Y ? 'flex' : 'none';
            statusEl.textContent = '';

            const autoCollapse = rendered.headings.length === 0 || popup.classList.contains('is-narrow');
            applyTocState(popup, _tocUserCollapsed || autoCollapse);
            syncActiveTocHeading();
        }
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
        onlineUrl: opts.onlineUrl || '',
        openDiff: !!opts.openDiff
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

    loadAndRender(_currentOpts, {
        keepScroll: sameDoc && wasVisible && !opts.openDiff,
        preserveDiff: sameDoc && wasVisible && _diffMode
    });
}

export function closeMdPopup() {
    const popup = document.getElementById(POPUP_ID);
    if (!popup) return;
    popup.style.display = 'none';
    document.body.classList.remove('md-popup-interacting');
}
