/**
 * bilingual.js —— 双语对照页本地编辑、AlignDrafts 草稿暂存与原子固化（运行于 #content iframe）
 */
if (window.top && window.top.VirtualCursor) {
    window.top.VirtualCursor.attach(window);
}

(function () {
    const store = window.top.SiteCore.createStore();

    if (store.online_flag === "1") {
        const panel = document.getElementById('control-panel');
        if (panel) panel.classList.add("hidden");
        const zhEl = document.getElementById('zhText');
        if (zhEl) zhEl.removeAttribute('contenteditable');
    } else {
        const zhText = document.getElementById('zhText');
        const engText = document.getElementById('engText');
        const toggleBtn = document.getElementById('toggleBtn');
        const saveBtn = document.getElementById('saveBtn');
        const statusBar = document.getElementById('status-bar');
        const lockScreen = document.getElementById('lock-screen');
        const lockMsg = document.getElementById('lock-msg');

        const DOC_KEY = document.title.trim();
        let insertMode = false;

        // 草稿库与运行态
        const DB_NAME = "AlignDrafts";
        const STORE_NAME = "draft_texts";

        let _db = null;
        let _dbPromise = null;
        // --- AlignDrafts 持久化 ---

        function initDB() {
            if (_db) return Promise.resolve(_db);
            if (_dbPromise) return _dbPromise;
            _dbPromise = new Promise((resolve, reject) => {
                const req = indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = e => {
                    if (!e.target.result.objectStoreNames.contains(STORE_NAME)) {
                        e.target.result.createObjectStore(STORE_NAME);
                    }
                };
                req.onsuccess = e => {
                    const db = e.target.result;
                    _db = db;
                    _dbPromise = null;
                    db.onversionchange = () => { db.close(); if (_db === db) _db = null; };
                    db.onclose = () => { if (_db === db) _db = null; };
                    resolve(db);
                };
                req.onerror = e => {
                    _dbPromise = null;
                    reject(e);
                };
            });
            return _dbPromise;
        }
        window.addEventListener('pagehide', () => {
            if (_db) { try { _db.close(); } catch (_) { } _db = null; }
        });

        async function saveDraft(text) {
            const db = await initDB();
            return new Promise(resolve => {
                const tx = db.transaction(STORE_NAME, "readwrite");
                tx.objectStore(STORE_NAME).put(text, DOC_KEY);
                tx.oncomplete = () => {
                    const now = new Date();
                    statusBar.textContent = `已自动暂存 ${now.getHours().toString().padStart(2, '0')}:${now.getMinutes().toString().padStart(2, '0')}:${now.getSeconds().toString().padStart(2, '0')}`;
                    resolve();
                };
            });
        }

        async function loadDraft() {
            const db = await initDB();
            return new Promise(resolve => {
                const tx = db.transaction(STORE_NAME, "readonly");
                const req = tx.objectStore(STORE_NAME).get(DOC_KEY);
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            });
        }

        async function destroyDraft() {
            const db = await initDB();
            return new Promise(resolve => {
                const tx = db.transaction(STORE_NAME, "readwrite");
                tx.objectStore(STORE_NAME).delete(DOC_KEY);
                tx.oncomplete = () => resolve();
            });
        }

        let debounceTimer;
        function triggerAutoSave() {
            clearTimeout(debounceTimer);
            statusBar.textContent = "检测到输入，等待保存...";
            debounceTimer = setTimeout(() => {
                saveDraft(zhText.innerText);
            }, 2000);
        }

        // --- 编辑器交互与启动 ---

        function syncHeight() {
            zhText.style.height = "auto";
            const targetHeight = Math.max(engText.clientHeight, zhText.scrollHeight);
            engText.style.height = targetHeight + "px";
            zhText.style.height = targetHeight + "px";
        }

        toggleBtn.addEventListener('click', () => {
            insertMode = !insertMode;
            toggleBtn.textContent = "快速换行: " + (insertMode ? "开" : "关");

            if (insertMode) {
                toggleBtn.style.background = "#e74c3c";
                toggleBtn.style.color = "white";
                toggleBtn.style.borderColor = "#e74c3c";
            } else {
                toggleBtn.style.background = "";
                toggleBtn.style.color = "";
                toggleBtn.style.borderColor = "";
            }
        });

        zhText.addEventListener('input', () => {
            syncHeight();
            triggerAutoSave();
        });

        window.addEventListener('resize', syncHeight);

        zhText.addEventListener('click', () => {
            if (!insertMode) return;
            const sel = window.getSelection();
            if (sel.rangeCount > 0 && sel.isCollapsed && zhText.contains(sel.anchorNode)) {
                insertAtCursor(zhText, "\n  ");
                syncHeight();
                triggerAutoSave();
            }
        });

        function insertAtCursor(field, text) {
            const sel = window.getSelection();
            if (!sel.rangeCount) return;
            const range = sel.getRangeAt(0);
            
            const textNode = document.createTextNode(text);
            range.insertNode(textNode);
            
            range.setStartAfter(textNode);
            range.setEndAfter(textNode);
            sel.removeAllRanges();
            sel.addRange(range);
        }

        async function bootstrap() {
            try {
                const draftText = await loadDraft();
                if (draftText !== undefined && draftText !== null && draftText !== zhText.innerText) {
                    lockMsg.textContent = "发现本地草稿，正在回填反序列化...";
                    await new Promise(r => setTimeout(r, 200));
                    zhText.innerText = draftText;
                    window.dispatchEvent(new Event('bilingual-draft-restored'));
                    statusBar.textContent = "已恢复上次草稿";
                } else {
                    statusBar.textContent = "就绪 (暂无草稿)";
                }
            } catch (e) {
                console.error("IDB 读取失败", e);
            } finally {
                syncHeight();
                lockScreen.style.display = "none";
            }
        }

        bootstrap();

        // --- 剥离运行期节点并固化回原 HTML ---

        saveBtn.addEventListener('click', async () => {
            clearTimeout(debounceTimer);

            const htmlClone = document.documentElement.cloneNode(true);

            const clonedZhText = htmlClone.querySelector('#zhText');
            clonedZhText.textContent = zhText.innerText;

            htmlClone.querySelector('#engText').style.height = '';
            clonedZhText.style.height = '';
            
            const clonedToggleBtn = htmlClone.querySelector('#toggleBtn');
            if (clonedToggleBtn) {
                clonedToggleBtn.textContent = "快速换行: 关";
                clonedToggleBtn.style.background = "";
                clonedToggleBtn.style.color = "";
                clonedToggleBtn.style.borderColor = "";
            }

            const garbageSelectors = [
                '#bar',
                '#gotop',
                '.pinyin-tooltip',
                '#giscus-popup',
                'link[href*="font.css"]',
                'link[href*="content.css"]',
                '#toc',
                '#excerpt-pop-btn',
                '#search-minimap',
                '#diff-minimap',
                '#diff-controls-wrapper',
                '#search-hl-static',
                '#content-init-fade',
                '.active-search-border',
                '.lightbox',
                '.code-tools',
                '.code-line-highlighter',
                '#diff-pre',
                'link[href*="prism.css"]',
                'script[src*="prism.js"]'
            ];
            garbageSelectors.forEach(selector => {
                htmlClone.querySelectorAll(selector).forEach(el => el.remove());
            });
            htmlClone.querySelectorAll('style').forEach(st => {
                if (st.textContent && st.textContent.trim() === 'body { opacity: 0; transition: opacity 0.3s ease; }') {
                    st.remove();
                }
            });
            htmlClone.querySelectorAll('.tp-hover').forEach(el => {
                el.classList.remove('tp-hover');
                if (!el.getAttribute('class')?.trim()) el.removeAttribute('class');
            });
            htmlClone.querySelectorAll('[data-touchpad-hover]').forEach(el => {
                el.removeAttribute('data-touchpad-hover');
            });
            ['data-content-theme', 'data-h-style', 'data-lv0-style', 'data-lv-width'].forEach(attr => {
                htmlClone.removeAttribute(attr);
            });
            const clonedBody = htmlClone.querySelector('body');
            if (clonedBody) {
                clonedBody.style.removeProperty('opacity');
                clonedBody.style.removeProperty('transition');
                if (!clonedBody.getAttribute('style')?.trim()) {
                    clonedBody.removeAttribute('style');
                }
            }

            const htmlString = "<!DOCTYPE html>\n" + htmlClone.outerHTML;
            const safeTitle = document.title.trim() || "Unknown";

            saveBtn.disabled = true;
            lockScreen.style.display = "flex";
            lockScreen.style.flexDirection = "column";
            lockScreen.style.gap = "12px";
            lockScreen.innerHTML = `<div id="bil-lock-text">⌛ 固化中...</div>`;

            try {
                if (window.top && typeof window.top.callLocalApi === "function") {
                    await window.top.callLocalApi('PUT', '/__api/files/html', { title: safeTitle, html: htmlString });
                } else {
                    const m = await import("/src/js/shared-utils.js");
                    await m.callLocalApi('PUT', '/__api/files/html', { title: safeTitle, html: htmlString });
                }
            } catch (err) {
                lockScreen.style.display = "none";
                saveBtn.disabled = false;
                alert("❌ 固化失败（已保留草稿）：" + (err && err.message ? err.message : String(err)));
                return;
            }

            try { await destroyDraft(); } catch (_) { }
            location.reload();
        });
    }
})();
