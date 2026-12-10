/**
 * epub-sandbox-guard.js —— Bibi 章节 iframe 沙箱同步守卫（须在 bibi.js 之前同步执行）
 * 强制所有动态创建或解析注入的 <iframe> 锁定 sandbox="allow-same-origin allow-scripts"：
 * 注意：该 sandbox 组合本身不阻止脚本执行或同源访问，仅用于兼容父窗口向章节挂载交互事件，
 * 同时封禁 allow-top-navigation、allow-popups、allow-forms、allow-modals 与 allow-downloads；
 * 章节脚本与外联的实际阻断依赖前置 sanitizer.js（DOMPurify）清洗与 bibi.js 注入的章节 <meta CSP>。
 */
(function () {
    'use strict';
    const SANDBOX_POLICY = 'allow-same-origin allow-scripts';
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
