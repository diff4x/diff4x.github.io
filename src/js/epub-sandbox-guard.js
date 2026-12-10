/**
 * epub-sandbox-guard.js —— Bibi 章节 iframe 沙箱同步守卫（须在 bibi.js 之前同步执行）
 * Chromium / Firefox 锁定 sandbox="allow-same-origin"（引擎层封死章节脚本，父窗口交互监听仍正常工作）；
 * Safari / iOS WebKit 因内核限制自动回退 allow-same-origin allow-scripts，由前置 sanitizer.js 与章节 <meta CSP> 兜底。
 */
(function () {
    'use strict';
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    const isIOS = /\b(?:iPhone|iPad|iPod)\b/i.test(ua) ||
        (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const isSafari = /AppleWebKit\//i.test(ua) && !/(?:Chrome|Chromium|EdgA?|OPR|Firefox|Android)\b/i.test(ua);
    const SANDBOX_POLICY = (isIOS || isSafari) ? 'allow-same-origin allow-scripts' : 'allow-same-origin';
    const origCreateElement = Document.prototype.createElement;
    const origCreateElementNS = Document.prototype.createElementNS;
    const origSetAttr = Element.prototype.setAttribute;
    const origRemoveAttr = Element.prototype.removeAttribute;

    const lockIframe = (el) => {
        if (el && el.tagName === 'IFRAME') {
            try {
                if (el.getAttribute('sandbox') !== SANDBOX_POLICY) {
                    origSetAttr.call(el, 'sandbox', SANDBOX_POLICY);
                }
            } catch (_) { }
        }
        return el;
    };

    Document.prototype.createElement = function (tagName, options) {
        return lockIframe(origCreateElement.call(this, tagName, options));
    };
    Document.prototype.createElementNS = function (ns, qualifiedName, options) {
        return lockIframe(origCreateElementNS.call(this, ns, qualifiedName, options));
    };
    Element.prototype.setAttribute = function (name, value) {
        if (this.tagName === 'IFRAME' && typeof name === 'string' && name.toLowerCase() === 'sandbox') {
            return origSetAttr.call(this, name, SANDBOX_POLICY);
        }
        return origSetAttr.call(this, name, value);
    };
    Element.prototype.removeAttribute = function (name) {
        if (this.tagName === 'IFRAME' && typeof name === 'string' && name.toLowerCase() === 'sandbox') {
            return;
        }
        return origRemoveAttr.call(this, name);
    };

    // 兜底监听：封堵 innerHTML / insertAdjacentHTML 注入或 iframe.sandbox.add() 绕过
    if (typeof MutationObserver === 'function' && document.documentElement) {
        const obs = new MutationObserver((mutations) => {
            for (const m of mutations) {
                if (m.type === 'attributes') {
                    lockIframe(m.target);
                } else if (m.type === 'childList') {
                    for (const node of m.addedNodes) {
                        if (!node || node.nodeType !== 1) continue;
                        if (node.tagName === 'IFRAME') {
                            lockIframe(node);
                        } else if (node.querySelectorAll) {
                            node.querySelectorAll('iframe').forEach(lockIframe);
                        }
                    }
                }
            }
        });
        obs.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['sandbox']
        });
    }
})();
