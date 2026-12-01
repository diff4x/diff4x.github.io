/**
 * selection-tools.js —— 公共选区终点定位、单字拼音提示与多字摘抄浮钮引擎
 * 供 content.js、pdf-viewer.js、txt-viewer.js、epub-viewer.js 复用，统一处理正反向选区与视口边界翻转。
 */

export function getSelectionEndRect(sel, fallbackEvent = null, ownerDoc = null) {
    const doc = ownerDoc || (sel && sel.focusNode && sel.focusNode.ownerDocument) || document;
    if (sel && sel.rangeCount > 0) {
        try {
            if (sel.focusNode) {
                const caret = doc.createRange();
                caret.setStart(sel.focusNode, sel.focusOffset);
                caret.collapse(true);
                const rect = caret.getBoundingClientRect();
                if (rect && rect.height > 0) return rect;

                if (sel.focusNode.nodeType === Node.TEXT_NODE && sel.focusNode.length > 0) {
                    const r2 = doc.createRange();
                    if (sel.focusOffset > 0) {
                        r2.setStart(sel.focusNode, sel.focusOffset - 1);
                        r2.setEnd(sel.focusNode, sel.focusOffset);
                        const rr = r2.getBoundingClientRect();
                        if (rr && rr.height > 0) {
                            return { left: rr.right, right: rr.right, top: rr.top, bottom: rr.bottom, width: 0, height: rr.height };
                        }
                    } else {
                        r2.setStart(sel.focusNode, 0);
                        r2.setEnd(sel.focusNode, 1);
                        const rr = r2.getBoundingClientRect();
                        if (rr && rr.height > 0) {
                            return { left: rr.left, right: rr.left, top: rr.top, bottom: rr.bottom, width: 0, height: rr.height };
                        }
                    }
                }
            }
        } catch (_) { }

        try {
            const range = sel.getRangeAt(0);
            const rects = Array.from(range.getClientRects()).filter(r => r.width > 0 || r.height > 0);
            if (rects.length > 0) {
                let isBackward = false;
                if (sel.anchorNode && sel.focusNode) {
                    isBackward = sel.anchorNode === sel.focusNode
                        ? sel.focusOffset < sel.anchorOffset
                        : !!(sel.anchorNode.compareDocumentPosition(sel.focusNode) & Node.DOCUMENT_POSITION_PRECEDING);
                }
                const r = isBackward ? rects[0] : rects[rects.length - 1];
                const x = isBackward ? r.left : r.right;
                return { left: x, right: x, top: r.top, bottom: r.bottom, width: 0, height: r.height };
            }
        } catch (_) { }
    }
    if (fallbackEvent && typeof fallbackEvent.clientX === 'number') {
        return {
            left: fallbackEvent.clientX,
            right: fallbackEvent.clientX,
            top: fallbackEvent.clientY - 12,
            bottom: fallbackEvent.clientY + 6,
            width: 0,
            height: 18
        };
    }
    return null;
}

export function placeFloatingBox(el, anchorRect, {
    placement = 'below',
    gap = 6,
    margin = 8,
    fallbackWidth = 48,
    fallbackHeight = 24
} = {}) {
    if (!el || !anchorRect) return false;
    el.style.visibility = 'hidden';
    el.style.display = 'block';
    const w = el.offsetWidth || fallbackWidth;
    const h = el.offsetHeight || fallbackHeight;
    const anchorX = (anchorRect.left + anchorRect.right) / 2;
    const left = Math.max(margin, Math.min(window.innerWidth - w - margin, anchorX - w / 2));

    let top;
    if (placement === 'above') {
        top = anchorRect.top - h - gap;
        if (top < margin && anchorRect.bottom + gap + h <= window.innerHeight - margin) {
            top = anchorRect.bottom + gap;
        } else {
            top = Math.max(margin, Math.min(window.innerHeight - h - margin, top));
        }
    } else {
        top = anchorRect.bottom + gap;
        if (top + h > window.innerHeight - margin && anchorRect.top - h - gap >= margin) {
            top = anchorRect.top - h - gap;
        } else {
            top = Math.max(margin, Math.min(window.innerHeight - h - margin, top));
        }
    }

    el.style.left = Math.round(left) + 'px';
    el.style.top = Math.round(top) + 'px';
    el.style.visibility = 'visible';
    return true;
}

export function attachSelectionTools(opts = {}) {
    const {
        tooltipEl = null,
        tooltipId = '',
        tooltipClass = '',
        tooltipCssText = '',
        excerptBtnEl = null,
        excerptBtnId = 'excerpt-pop-btn',
        excerptBtnCssText = '',
        excerptLabel = '✏️',
        excerptDoneLabel = '✅ 已摘抄',
        doneClass = '',
        doneStyleBg = '',
        normalStyleBg = '',
        doneDurationMs = 800,
        ignoreSelector = '',
        scrollTargets = null,
        scrollGraceMs = 0,
        clearSelectionOnMouseDown = false,
        eventTarget = document,
        useCaptureMouse = false,
        getSelection = null,
        onExcerpt = null
    } = opts;

    let pyTip = tooltipEl;
    if (!pyTip) {
        pyTip = (tooltipId && document.getElementById(tooltipId)) || document.createElement('div');
        if (tooltipId) pyTip.id = tooltipId;
        if (tooltipClass) pyTip.className = tooltipClass;
        if (tooltipCssText) pyTip.style.cssText = tooltipCssText;
        if (!pyTip.isConnected) document.body.appendChild(pyTip);
    }

    let exBtn = excerptBtnEl;
    if (!exBtn) {
        exBtn = (excerptBtnId && document.getElementById(excerptBtnId)) || document.createElement('div');
        if (excerptBtnId) exBtn.id = excerptBtnId;
        exBtn.textContent = excerptLabel;
        if (excerptBtnCssText) exBtn.style.cssText = excerptBtnCssText;
        if (!exBtn.isConnected) document.body.appendChild(exBtn);
    }

    const exIdSelector = exBtn.id ? `#${exBtn.id}` : '';
    const isExcerptTarget = (target) => !!(target && (target === exBtn || exBtn.contains(target) || (exIdSelector && target.closest && target.closest(exIdSelector))));
    const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

    let lastExcerptText = '';
    let shownAt = 0;

    const hideAll = () => {
        pyTip.style.display = 'none';
        exBtn.style.display = 'none';
    };

    const readSelection = (ev) => {
        if (typeof getSelection === 'function') return getSelection(ev);
        const sel = window.getSelection();
        const text = sel ? sel.toString().trim() : '';
        if (!text || !sel.rangeCount) return null;
        const rangeRect = sel.getRangeAt(0).getBoundingClientRect();
        const endRect = getSelectionEndRect(sel, ev);
        const pinyinRect = (rangeRect && (rangeRect.width > 0 || rangeRect.height > 0)) ? rangeRect : endRect;
        return {
            text,
            endRect,
            pinyinRect,
            clearSelection: () => { try { sel.removeAllRanges(); } catch (_) { } }
        };
    };

    const doExcerpt = () => {
        const info = readSelection({ clientX: 0, clientY: 0 });
        if (!info || Array.from(info.text).length <= 1) return;
        if (typeof onExcerpt === 'function') onExcerpt(info.text, info);
        exBtn.textContent = excerptDoneLabel;
        if (doneClass) exBtn.classList.add(doneClass);
        if (doneStyleBg) exBtn.style.background = doneStyleBg;
        setTimeout(() => {
            exBtn.style.display = 'none';
            exBtn.textContent = excerptLabel;
            if (doneClass) exBtn.classList.remove(doneClass);
            if (normalStyleBg) exBtn.style.background = normalStyleBg;
            if (typeof info.clearSelection === 'function') info.clearSelection();
            lastExcerptText = '';
        }, doneDurationMs);
    };

    ['mousedown', 'mouseup', 'click', 'touchstart', 'touchend', 'pointerdown', 'pointerup'].forEach(evt => {
        window.addEventListener(evt, (e) => {
            if (isExcerptTarget(e.target)) {
                e.stopPropagation();
                e.stopImmediatePropagation();
                if (evt === 'mousedown') e.preventDefault();
                if (evt === 'click') doExcerpt();
            }
        }, true);
    });

    eventTarget.addEventListener('mousedown', (e) => {
        if (isExcerptTarget(e.target)) return;
        pyTip.style.display = 'none';
        if (clearSelectionOnMouseDown) {
            if (e.button !== 0 || (isMac && e.ctrlKey)) return;
            exBtn.style.display = 'none';
            const target = e.target;
            const isEditableTarget = target && (
                target.isContentEditable ||
                target.tagName === 'TEXTAREA' ||
                target.tagName === 'INPUT' ||
                (target.closest && target.closest('[contenteditable]'))
            );
            if (!isEditableTarget) {
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed) {
                    try { sel.removeAllRanges(); } catch (_) { }
                }
            }
        } else {
            exBtn.style.display = 'none';
        }
        lastExcerptText = '';
    }, useCaptureMouse);

    if (Array.isArray(scrollTargets)) {
        const onScroll = () => {
            if (scrollGraceMs > 0 && performance.now() - shownAt <= scrollGraceMs) return;
            hideAll();
        };
        for (const t of scrollTargets) {
            if (t && typeof t.addEventListener === 'function') {
                t.addEventListener('scroll', onScroll, t === document ? true : { passive: true });
            }
        }
    }

    eventTarget.addEventListener('mouseup', (e) => {
        if (isExcerptTarget(e.target)) return;
        if (ignoreSelector && e.target && e.target.closest && e.target.closest(ignoreSelector)) return;
        setTimeout(() => {
            const info = readSelection(e);
            if (!info || !info.text) {
                hideAll();
                lastExcerptText = '';
                return;
            }
            const chars = Array.from(info.text);
            if (chars.length === 1) {
                exBtn.style.display = 'none';
                lastExcerptText = '';
                const dict = window.top && window.top.pinyinData;
                const py = dict && dict[chars[0]];
                const pyRect = info.pinyinRect || info.endRect;
                if (py && pyRect) {
                    pyTip.textContent = py;
                    if (placeFloatingBox(pyTip, pyRect, { placement: 'above', fallbackWidth: 48, fallbackHeight: 24 })) {
                        shownAt = performance.now();
                    }
                } else {
                    pyTip.style.display = 'none';
                }
                return;
            }

            pyTip.style.display = 'none';
            if (info.text !== lastExcerptText && info.endRect) {
                if (placeFloatingBox(exBtn, info.endRect, { placement: 'below', fallbackWidth: 40, fallbackHeight: 24 })) {
                    lastExcerptText = info.text;
                    shownAt = performance.now();
                }
            }
        }, 10);
    }, useCaptureMouse);

    return { hideAll };
}
