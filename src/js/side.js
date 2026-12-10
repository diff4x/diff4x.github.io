/**
 * side.js —— 侧边栏目录树、已阅标记 (SideDB)、历史菜单、目录重建死链清理与悬停预览（运行于 #side iframe）
 */
if (window.top && window.top.VirtualCursor) {
    window.top.VirtualCursor.attach(window);
}

// 交互与高亮时间参数
const childId = "side";
const RIGHT_CLICK_DOUBLE_MS = 300;          // 判定右键双击的时间窗 (ms)
const RIGHT_CLICK_DISTANCE = 8;             // 判定右键双击的最大位移 (px)
const RECENT_WINDOW_MS = 4320 * 60 * 1000;  // 近期更新高亮窗口 (72 小时, ms)
const HOVER_PREVIEW_DELAY_MS = 350;         // 悬停缩略图延迟 (ms)
const HISTORY_MAX = 50;                     // 普通历史记录条数上限
const PINNED_HISTORY_MAX = 10;              // 固定栏条目上限 (FIFO)

// 侧栏运行态与通道
const $ = sel => document.querySelector(sel);
const $$ = sel => document.querySelectorAll(sel);
let flag_jump_from_search = false;
let lastRightClickTime = 0;
let lastRightClickX = 0;
let lastRightClickY = 0;
let rightClickTimer = null;
let previewTooltip = null;
let hoverTimeout = null;
let lastMouseX = 0;
let lastMouseY = 0;
let commentCounts = {};
let audioPlayState = { active: false, playing: false, path: "" };
let audioWaveEl = null;
let audioWaveHost = null;
let latestValidCatalogPaths = null;

window.childId = childId;
const store = createStore({ last_li_a: [], pinned_history: [] });
const ctxId = window.top === window.self ? "index" : window.childId;
const bus = window.top.SiteCore.createBus(ctxId, window);
const emitEvent = bus.emit;


// --- 基础辅助与评论数显示 ---

function createStore(defaults = {}) {
    return window.top.SiteCore.createStore(defaults);
}

function parse_date(stamp) {
    if (!stamp || stamp.length < 14) return null;
    return new Date(
        stamp.substring(0, 4), stamp.substring(4, 6) - 1, stamp.substring(6, 8),
        stamp.substring(8, 10), stamp.substring(10, 12), stamp.substring(12, 14)
    );
}

function getFileNameFromPath(path) {
    return path.split("/").pop();
}

function encodePathSegments(path) {
    return String(path ?? "").split("/").map(s => (s === "" || s === "." || s === "..") ? s : encodeURIComponent(s)).join("/");
}

function refreshHtmlTitle(a) {
    const parts = [];
    if (a.dataset.dateTitle) parts.push(a.dataset.dateTitle);
    const n = commentCounts[a.dataset.path] || 0;
    if (n > 0) parts.push(`💬 ${n} ${n > 1 ? "comments" : "comment"}`);
    if (parts.length) a.setAttribute("title", parts.join("\n"));
    else a.removeAttribute("title");
}

function applyCommentCounts(counts) {
    commentCounts = (counts && typeof counts === "object") ? counts : {};
    document.querySelectorAll("#html a[data-path]").forEach(refreshHtmlTitle);
}

function normalizeAudioPath(raw) {
    if (typeof raw !== "string") return "";
    let p = raw.split("#")[0].split("?")[0].trim();
    if (/%[0-9A-Fa-f]{2}/.test(p)) {
        try { p = decodeURIComponent(p); } catch (_) { }
    }
    const idx = p.indexOf("/audio/");
    if (idx !== -1) p = p.slice(idx + 1);
    return p.replace(/\\/g, "/").replace(/^(?:\.\.\/|\.\/|\/)+/, "");
}

function ensureAudioWaveEl() {
    if (!audioWaveEl) {
        const el = document.createElement("span");
        el.className = "audio-wave";
        el.setAttribute("aria-hidden", "true");
        el.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
        audioWaveEl = el;
    }
    return audioWaveEl;
}

function clearAudioWaveIndicator() {
    if (audioWaveHost) {
        audioWaveHost.classList.remove("has-audio-wave");
        audioWaveHost = null;
    }
    if (audioWaveEl && audioWaveEl.parentElement) {
        audioWaveEl.remove();
    }
}

function resolveAudioWaveTarget(audioPath) {
    if (!audioPath) return null;
    const audioRoot = document.getElementById("audio");
    if (!audioRoot) return null;
    const link = audioRoot.querySelector(`a[data-path="${CSS.escape(audioPath)}"]`);
    if (!link) return null;
    const li = link.closest("li");
    if (!li) return null;

    let outermostHiddenCat = null;
    let cur = li.parentElement;
    while (cur && cur !== audioRoot) {
        if (cur.tagName === "UL" && cur.classList.contains("hidden")) {
            const prev = cur.previousElementSibling;
            if (prev && prev.classList.contains("category")) {
                outermostHiddenCat = prev;
            }
        }
        cur = cur.parentElement;
    }
    return outermostHiddenCat || li;
}

function syncAudioWaveIndicator() {
    if (!audioPlayState.active || !audioPlayState.path) {
        clearAudioWaveIndicator();
        return;
    }
    const target = resolveAudioWaveTarget(audioPlayState.path);
    if (!target) {
        clearAudioWaveIndicator();
        return;
    }
    const wave = ensureAudioWaveEl();
    wave.classList.toggle("paused", !audioPlayState.playing);
    if (audioWaveHost !== target || wave.parentElement !== target) {
        if (audioWaveHost) audioWaveHost.classList.remove("has-audio-wave");
        target.classList.add("has-audio-wave");
        target.prepend(wave);
        audioWaveHost = target;
    }
}

function applyAudioPlayState(state) {
    if (!state || typeof state !== "object" || !state.active) {
        audioPlayState = { active: false, playing: false, path: "" };
    } else {
        audioPlayState = {
            active: true,
            playing: !!state.playing,
            path: normalizeAudioPath(state.path)
        };
    }
    syncAudioWaveIndicator();
}


// --- 目录树渲染 ---

function buildCatalogFromLiteData(data) {
    if (!data || typeof data !== "object") return;

    const containers = {
        html: $("#html"),
        image: $("#gallery"),
        ebook: $("#ebook"),
        video: $("#video"),
        audio: $("#audio")
    };
    const pathPrefixes = { html: "html/", image: "gallery/", video: "video/", audio: "audio/", ebook: "ebook/" };

    Object.keys(containers).forEach(key => {
        const container = containers[key];
        if (!container) return;
        container.innerHTML = "";
        const branch = data[key];
        if (!branch) return;
        renderStructuredTree(branch, container, key, pathPrefixes[key]);
    });

    const validPaths = collectValidCatalogPaths(containers);
    if (validPaths.size > 0) {
        latestValidCatalogPaths = validPaths;
        pruneDeadHistoryEntries(validPaths);
    }

    document.body.style.opacity = 1;
    document.body.style.transition = "opacity 0.3s ease";

    if (!window._eventsBound) {
        if (typeof click_func === "function") click_func();
        if (typeof dbl_click_func === "function") dbl_click_func();
        if (typeof hover_func === "function") hover_func();
        window._eventsBound = true;
    }

    if (typeof updateRecentLinks === "function") updateRecentLinks();

    if (!window._markSystemBound) {
        window._markSystemBound = true;
        mark();
    } else if (window._markSystemReady) {
        attachMarkButtonsToDOM();
        if (validPaths.size > 0 && window.MarkSystem && typeof window.MarkSystem.prune === "function") {
            window.MarkSystem.prune(validPaths).catch(err => {
                console.warn("[Side] 清理失效标记失败:", err);
            });
        }
    }
    if (!window._menuSystemBound) { menu(); window._menuSystemBound = true; }

    audioWaveHost = null;
    try {
        applyCommentCounts(window.top && window.top.commentCounts);
        if (window.top && window.top._audioPlayState) {
            applyAudioPlayState(window.top._audioPlayState);
        } else {
            syncAudioWaveIndicator();
        }
    } catch {}
}

function collectValidCatalogPaths(containers) {
    const valid = new Set();
    Object.values(containers).forEach(container => {
        if (!container) return;
        container.querySelectorAll("a[data-path]").forEach(a => {
            const p = a.dataset.path;
            if (p) valid.add(p);
        });
    });
    return valid;
}

function pruneDeadHistoryEntries(validPaths) {
    if (!(validPaths instanceof Set) || validPaths.size === 0) return;
    if (window._isBombing || (window.top && window.top._isBombing)) return;

    let removedHistory = 0;
    let removedPinned = 0;

    const rawHistory = store.last_li_a;
    if (Array.isArray(rawHistory)) {
        const seen = new Set();
        const nextHistory = [];
        for (const p of rawHistory) {
            if (typeof p === "string" && p && validPaths.has(p) && !seen.has(p)) {
                seen.add(p);
                nextHistory.push(p);
                if (nextHistory.length >= HISTORY_MAX) break;
            }
        }
        if (nextHistory.length !== rawHistory.length || nextHistory.some((p, i) => p !== rawHistory[i])) {
            removedHistory = Math.max(0, rawHistory.length - nextHistory.length);
            store.last_li_a = nextHistory;
        }
    } else if (typeof rawHistory === "string" && rawHistory && !validPaths.has(rawHistory)) {
        removedHistory = 1;
        store.last_li_a = [];
    }

    const rawPinned = store.pinned_history;
    if (Array.isArray(rawPinned)) {
        const seen = new Set();
        const nextPinned = [];
        for (const p of rawPinned) {
            if (typeof p === "string" && p && validPaths.has(p) && !seen.has(p)) {
                seen.add(p);
                nextPinned.push(p);
                if (nextPinned.length >= PINNED_HISTORY_MAX) break;
            }
        }
        if (nextPinned.length !== rawPinned.length || nextPinned.some((p, i) => p !== rawPinned[i])) {
            removedPinned = Math.max(0, rawPinned.length - nextPinned.length);
            store.pinned_history = nextPinned;
        }
    }

    if (removedHistory > 0 || removedPinned > 0) {
        console.log(`[Side] 目录重建自动清理死链: history=${removedHistory}, pinned=${removedPinned}`);
        const historyList = document.querySelector("#historyWrapper .history-list");
        if (historyList && historyList.style.display && historyList.style.display !== "none") {
            renderHistoryList(historyList, { preserveScroll: true });
        }
    }
}

function renderStructuredTree(node, container, type, pathPrefix) {
    if (!node || typeof node !== "object") return;

    Object.keys(node)
        .filter(key => key !== "_f")
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .forEach(key => {
            const catSpan = document.createElement("span");
            catSpan.className = "category inactive";
            catSpan.textContent = key === "_uncategorized" ? "未分类" : key;

            const ul = document.createElement("ul");
            ul.className = "hidden";
            catSpan.onclick = () => {
                const isHidden = ul.classList.toggle("hidden");
                catSpan.classList.toggle("inactive", isHidden);
                catSpan.classList.toggle("active", !isHidden);
                syncAudioWaveIndicator();
            };

            container.append(catSpan, ul);

            const childPrefix = key === "_uncategorized" ? pathPrefix : pathPrefix + key + "/";
            renderStructuredTree(node[key], ul, type, childPrefix);
        });

    if (!Array.isArray(node._f)) return;

    const isOnline = store.online_flag === "1";
    const files = node._f.slice().sort((a, b) => {
        if (type === "html") {
            const stampA = (a[3] || "").split("-")[0];
            const stampB = (b[3] || "").split("-")[0];
            if (stampA && stampB && stampA !== stampB) return stampB > stampA ? 1 : -1;
        }
        return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
    });

    const frag = document.createDocumentFragment();
    files.forEach(([name, , itemType, flags]) => {
        const li = document.createElement("li");
        const a = document.createElement("a");
        const isLocalOnly = typeof flags === "string" && flags.includes("localOnly");

        if (type === "html") {
            a.href = "../../html/" + encodeURIComponent(name);
            a.target = "content";
            if (typeof flags === "string" && flags.includes("-")) {
                a.dataset.stamp = flags.split("-")[0];
            }
            a.dataset.path = "html/" + name;
        } else {
            if (type === "ebook" && itemType) a.dataset.type = itemType;
            a.dataset.path = pathPrefix + name;
        }

        if (isLocalOnly) {
            a.dataset.localOnly = "true";
            a.classList.add(isOnline ? "locked" : "unlocked");
        }

        a.textContent = type === "html" ? name.replace(/\.html$/, "") : name;
        li.appendChild(a);
        frag.appendChild(li);
    });
    container.appendChild(frag);
}


// --- 已阅标记 (SideDB) ---

function createMarkButton(path) {
    const btn = document.createElement("span");
    btn.className = "mark-btn";
    btn.dataset.path = path;
    btn.textContent = (window.MarkSystem && window.MarkSystem.urls.has(path)) ? "[UnMark]" : "[Mark]";

    btn.addEventListener("click", async e => {
        e.preventDefault();
        e.stopPropagation();
        if (!window.MarkSystem) return;
        const marked = await window.MarkSystem.toggle(path);
        const escapedPath = CSS.escape(path);
        document.querySelectorAll(`.mark-btn[data-path="${escapedPath}"]`).forEach(el => {
            el.textContent = marked ? "[UnMark]" : "[Mark]";
        });
        document.querySelectorAll(`a[data-path="${escapedPath}"], .history-row[data-path="${escapedPath}"]`).forEach(el => {
            el.classList.toggle("item-marked", marked);
        });
    });

    return btn;
}

async function mark() {
    const markSystem = {
        dbName: "SideDB",
        storeName: "marks",
        urls: new Set(),
        db: null,

        async init() {
            return new Promise((resolve, reject) => {
                const req = indexedDB.open(this.dbName, 1);

                req.onupgradeneeded = e => {
                    e.target.result.createObjectStore(this.storeName, { keyPath: "url" });
                };

                req.onsuccess = e => {
                    this.db = e.target.result;
                    this.db.onversionchange = () => {
                        this.db.close();
                        this.db = null;
                    };

                    const legacy = store.ss_marks_lifepod;
                    const mode = legacy ? "readwrite" : "readonly";
                    const os = this.db.transaction(this.storeName, mode).objectStore(this.storeName);
                    if (legacy && Array.isArray(legacy)) {
                        try {
                            os.clear();
                            legacy.forEach(url => os.put({ url }));
                            delete store.ss_marks_lifepod;
                        } catch {}
                    }

                    const getAllReq = os.getAll();
                    getAllReq.onsuccess = () => {
                        this.urls = new Set(getAllReq.result.map(r => r.url));
                        resolve();
                    };
                };

                req.onerror = () => reject(req.error);
            });
        },

        async ensureDB() {
            if (this.db) return this.db;
            return new Promise((resolve, reject) => {
                const req = indexedDB.open(this.dbName, 1);
                req.onupgradeneeded = e => {
                    if (!e.target.result.objectStoreNames.contains(this.storeName)) {
                        e.target.result.createObjectStore(this.storeName, { keyPath: "url" });
                    }
                };
                req.onsuccess = e => {
                    this.db = e.target.result;
                    this.db.onversionchange = () => {
                        this.db.close();
                        this.db = null;
                    };
                    this.db.onclose = () => { this.db = null; };
                    resolve(this.db);
                };
                req.onerror = () => reject(req.error);
            });
        },

        close() {
            if (this.db) {
                try { this.db.close(); } catch (_) { }
                this.db = null;
            }
        },

        async toggle(url) {
            const db = await this.ensureDB();
            const exists = this.urls.has(url);
            return new Promise((resolve, reject) => {
                const tx = db.transaction(this.storeName, "readwrite");
                const os = tx.objectStore(this.storeName);
                if (exists) { os.delete(url); }
                else { os.put({ url }); }
                tx.oncomplete = () => {
                    if (exists) this.urls.delete(url);
                    else this.urls.add(url);
                    resolve(!exists);
                };
                tx.onerror = () => reject(tx.error);
            });
        },

        async prune(validPaths) {
            if (!(validPaths instanceof Set) || validPaths.size === 0) return 0;
            if (window._isBombing || (window.top && window.top._isBombing)) return 0;
            const deadUrls = [];
            for (const url of this.urls) {
                if (typeof url !== "string" || !validPaths.has(url)) {
                    deadUrls.push(url);
                }
            }
            if (deadUrls.length === 0) return 0;
            const db = await this.ensureDB();
            await new Promise((resolve, reject) => {
                const tx = db.transaction(this.storeName, "readwrite");
                const os = tx.objectStore(this.storeName);
                deadUrls.forEach(url => os.delete(url));
                tx.oncomplete = () => {
                    deadUrls.forEach(url => this.urls.delete(url));
                    resolve();
                };
                tx.onerror = () => reject(tx.error);
                tx.onabort = () => reject(tx.error || new Error("MarkSystem prune aborted"));
            });
            this.restoreDOM();
            console.log(`[Side] 目录重建自动清理失效标记: marks=${deadUrls.length}`);
            return deadUrls.length;
        },

        restoreDOM() {
            document.querySelectorAll("a[data-path]").forEach(a => {
                const path = a.dataset.path;
                if (path) a.classList.toggle("item-marked", this.urls.has(path));
            });
            document.querySelectorAll(".history-list .history-row[data-path]").forEach(el => {
                const path = el.dataset.path;
                if (path) el.classList.toggle("item-marked", this.urls.has(path));
            });
        }
    };

    window.MarkSystem = markSystem;
    await markSystem.init();
    if (latestValidCatalogPaths && latestValidCatalogPaths.size > 0) {
        try {
            await markSystem.prune(latestValidCatalogPaths);
        } catch (err) {
            console.warn("[Side] 初始化清理失效标记失败:", err);
        }
    }
    window._markSystemReady = true;
    attachMarkButtonsToDOM();
}

function attachMarkButtonsToDOM() {
    const ms = window.MarkSystem;
    if (!ms) return;
    document.querySelectorAll("li").forEach(li => {
        const a = li.querySelector("a");
        if (!a || !a.dataset.path) return;
        const path = a.dataset.path;
        if (ms.urls.has(path)) a.classList.add("item-marked");
        if (!li.querySelector(".mark-btn")) {
            li.appendChild(createMarkButton(path));
        }
    });
    ms.restoreDOM();
}


// --- 导航点击与双击复制 ---

function bindDelegatedClick(containerSelector, childSelector, handler) {
    const container = document.querySelector(containerSelector);
    if (!container) return;

    container.addEventListener("click", e => {
        const target = e.target.closest(childSelector);
        if (!target || !container.contains(target)) return;

        if (store.online_flag === "1" && target.dataset.localOnly === "true") {
            e.preventDefault();
            e.stopPropagation();
            if (!window._alertLocked) {
                window._alertLocked = true;
                alert("🔒 访问受限：仅限本地查阅。");
                setTimeout(() => { window._alertLocked = false; }, 300);
            }
            return false;
        }

        handler(target, e);
    });
}

function getSiblingLinks(a) {
    return Array.from(a.parentElement.parentElement.children)
        .filter(el => el.tagName === "LI")
        .map(li => li.querySelector("a"))
        .filter(Boolean);
}

function setCurrent(a) {
    $$("li").forEach(li => li.classList.remove("current"));
    a.parentElement.classList.add("current");
}

function click_func() {
    bindDelegatedClick("#html", "a", a => {
        emitEvent("mask", { op: "add" }, "index");
        store.resource_type = "html";
        store.last_html = a.dataset.path;

        if (flag_jump_from_search) {
            flag_jump_from_search = false;
            if (store.giscus_jump != "1") store.jump_from_search_ex = "1";
            store.giscus_jump = "0";
        } else {
            store.jump_from_search = "0";
            if (store.keyword && store.keyword.trim() !== "") store.jump_from_search_ex = "1";
        }

        setCurrent(a);
        recordHistory(a.dataset.path);

        const date = parse_date(a.dataset.stamp);
        if (date) {
            a.dataset.dateTitle = date.toLocaleDateString("en-US", {
                year: "numeric", month: "long", day: "numeric",
                hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short"
            });
            refreshHtmlTitle(a);
        }
    });

    bindDelegatedClick("#ebook", "a", a => {
        emitEvent("mask", { op: "add" }, "index");
        switch (a.dataset.type) {
            case "txt": store.txt_path = a.dataset.path; break;
            case "pdf": store.pdf_path = a.dataset.path; break;
            case "epub": store.epub_path = a.dataset.path; break;
        }
        store.resource_type = a.dataset.type;
        emitEvent(a.dataset.type, null, "index");
        setCurrent(a);
        recordHistory(a.dataset.path);
    });

    bindDelegatedClick("#video", "a", a => {
        emitEvent("mask", { op: "add" }, "index");
        store.videolist = getSiblingLinks(a).map(el => el.dataset.path);
        store.resource_type = "video";
        store.video_path = a.dataset.path;
        emitEvent("video", null, "index");
        setCurrent(a);
        recordHistory(a.dataset.path);
    });

    bindDelegatedClick("#audio", "a", a => {
        store.playlist = getSiblingLinks(a).map(el => el.textContent);
        store.resource_type = "audio";
        store.song_path = a.dataset.path;
        emitEvent("audio", null, "index");
        setCurrent(a);
        recordHistory(a.dataset.path);
    });

    bindDelegatedClick("#gallery", "a", a => {
        emitEvent("mask", { op: "add" }, "index");
        store.imagelist = getSiblingLinks(a).map(el => el.dataset.path);
        store.resource_type = "image";
        store.image_path = a.dataset.path;
        emitEvent("image", null, "index");
        setCurrent(a);
        recordHistory(a.dataset.path);
    });

    $("#a a").addEventListener("click", () => {
        store.resource_type = "bookmark";
        emitEvent("mask", { op: "remove" }, "index");
    });
}

function copyToClipboard(text) {
    text = text.replace(/\[(?:Mark|UnMark)\]/g, "").trim();

    function legacyCopy(s) {
        const ta = document.createElement("textarea");
        ta.value = s;
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        ta.style.left = "-9999px";
        ta.readOnly = true;
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, s.length);

        let ok = false;
        try { ok = document.execCommand("copy"); }
        catch (err) { console.warn("execCommand 复制失败", err); }
        document.body.removeChild(ta);
        return ok;
    }

    if (legacyCopy(text)) return;

    if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).catch(err => {
            console.warn("复制失败", err);
        });
    }
}

function dbl_click_func() {
    ["#gallery", "#audio", "#video", "#ebook"].forEach(sel => {
        const container = document.querySelector(sel);
        if (!container) return;
        container.addEventListener("dblclick", e => {
            const li = e.target.closest("li");
            if (li && container.contains(li)) copyToClipboard(li.textContent.trim());
        });
    });

    const htmlContainer = document.querySelector("#html");
    if (htmlContainer) {
        htmlContainer.addEventListener("dblclick", e => {
            const li = e.target.closest("li");
            if (li && htmlContainer.contains(li)) copyToClipboard(li.textContent.trim() + ".html");
        });
    }
}

// --- 顶部菜单、历史与近期更新 ---

function makeMenuLink(text, onClick) {
    const a = document.createElement("a");
    a.textContent = text;
    a.className = "o";
    a.onclick = onClick;
    return a;
}

function flashMenu(menuEl) {
    menuEl.style.display = "none";
    setTimeout(() => { menuEl.style.display = ""; }, 100);
}

function getPinnedHistory() {
    const raw = store.pinned_history;
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const p of raw) {
        if (typeof p === "string" && p && !seen.has(p)) {
            seen.add(p);
            out.push(p);
            if (out.length >= PINNED_HISTORY_MAX) break;
        }
    }
    return out;
}

// 固定栏采用 FIFO：新固定条目插至顶部，超出上限时淘汰底部最旧项
function togglePinHistory(path) {
    if (!path) return;
    const pinned = getPinnedHistory();
    const idx = pinned.indexOf(path);
    if (idx !== -1) {
        pinned.splice(idx, 1);
    } else {
        pinned.unshift(path);
        if (pinned.length > PINNED_HISTORY_MAX) pinned.length = PINNED_HISTORY_MAX;
    }
    store.pinned_history = pinned;
}

function createPinButton(path, isPinned, onToggle) {
    const btn = document.createElement("span");
    btn.className = isPinned ? "pin-btn is-pinned" : "pin-btn";
    btn.dataset.pinPath = path;
    btn.textContent = isPinned ? "[Unpin]" : "[Pin]";

    btn.addEventListener("click", e => {
        e.preventDefault();
        e.stopPropagation();
        togglePinHistory(path);
        if (typeof onToggle === "function") onToggle();
    });

    return btn;
}

function createHistoryRow(path, { isPinned, isPinnedSection, isLastPinned, onPinToggle }) {
    const row = document.createElement("span");
    let cls = "history-row";
    if (isPinnedSection) cls += " history-row-pinned";
    if (isLastPinned) cls += " history-row-pinned-last";
    row.className = cls;
    row.dataset.path = path;
    if (window.MarkSystem && window.MarkSystem.urls.has(path)) row.classList.add("item-marked");

    const label = document.createElement("span");
    label.className = "history-label-text";
    label.textContent = getFileNameFromPath(path);
    label.title = path;
    row.appendChild(label);

    row.appendChild(createPinButton(path, isPinned, onPinToggle));
    row.appendChild(createMarkButton(path));

    row.addEventListener("click", e => {
        e.stopPropagation();
        if (e.target.closest(".mark-btn, .pin-btn")) return;
        const link = document.querySelector(`a[data-path="${CSS.escape(path)}"]`);
        if (link) { link.click(); show_current(); }
        else console.warn("未找到对应DOM节点", path);
    });

    return row;
}

function renderHistoryList(container, { preserveScroll = false } = {}) {
    const prevScrollTop = preserveScroll ? container.scrollTop : 0;
    container.innerHTML = "";

    let history = store.last_li_a;
    if (!Array.isArray(history)) history = history ? [history] : [];
    const pinned = getPinnedHistory();
    const pinnedSet = new Set(pinned);

    if (pinned.length === 0 && history.length === 0) {
        const empty = document.createElement("span");
        empty.className = "history-empty";
        empty.textContent = "空";
        container.appendChild(empty);
    } else {
        const rerender = () => renderHistoryList(container, { preserveScroll: true });
        const frag = document.createDocumentFragment();

        pinned.forEach((path, idx) => {
            frag.appendChild(createHistoryRow(path, {
                isPinned: true,
                isPinnedSection: true,
                isLastPinned: idx === pinned.length - 1 && history.length > 0,
                onPinToggle: rerender
            }));
        });

        history.forEach(path => {
            frag.appendChild(createHistoryRow(path, {
                isPinned: pinnedSet.has(path),
                isPinnedSection: false,
                isLastPinned: false,
                onPinToggle: rerender
            }));
        });

        container.appendChild(frag);
    }

    container.style.display = "flex";
    if (preserveScroll) container.scrollTop = prevScrollTop;
}

async function menu() {
    const menuEl = $("#menu-b");
    const btnB = $("#b");
    if (!menuEl || !btnB) return;

    let hideTimer = null;
    btnB.addEventListener("mouseenter", () => {
        if (hideTimer) clearTimeout(hideTimer);
        menuEl.style.visibility = "visible";
        menuEl.style.opacity = "1";
        menuEl.style.pointerEvents = "auto";
    });
    btnB.addEventListener("mouseleave", () => {
        hideTimer = setTimeout(() => {
            menuEl.style.visibility = "hidden";
            menuEl.style.opacity = "0";
            menuEl.style.pointerEvents = "none";
        }, 200);
    });

    const anchorEl = menuEl.querySelector("a.admin, a.t") || menuEl.firstElementChild;
    const insertOrAppend = el => (anchorEl ? menuEl.insertBefore(el, anchorEl) : menuEl.appendChild(el));

    const whatsNew = makeMenuLink("What's new?", () => {
        emitEvent("show_changelog", null, "index");
        flashMenu(menuEl);
    });
    insertOrAppend(whatsNew);

    const excerpts = makeMenuLink("Excerpts", () => {
        emitEvent("OPEN_EXCERPTS_NOTEBOOK", null, "index");
        flashMenu(menuEl);
    });
    insertOrAppend(excerpts);

    const historyWrapper = document.createElement("div");
    historyWrapper.className = "history-wrapper";
    historyWrapper.id = "historyWrapper";

    const historyLabel = document.createElement("a");
    historyLabel.className = "o history-label";
    historyLabel.textContent = "History";

    const historyList = document.createElement("div");
    historyList.className = "history-list";

    historyWrapper.append(historyLabel, historyList);
    menuEl.insertBefore(historyWrapper, excerpts);

    let historyHideTimer = null;
    historyWrapper.addEventListener("mouseenter", () => {
        if (historyHideTimer) { clearTimeout(historyHideTimer); historyHideTimer = null; }
        renderHistoryList(historyList);
    });
    historyWrapper.addEventListener("mouseleave", () => {
        historyHideTimer = setTimeout(() => { historyList.style.display = "none"; }, 1000);
    });

    render_fav_trigger();
}

function render_fav_trigger() {
    const existing = document.querySelector(".fav-trigger-btn");
    if (existing) existing.remove();

    const favList = store.favList;
    if (!favList || !Array.isArray(favList) || favList.length === 0) return;

    const btn = document.createElement("a");
    btn.className = "fav-trigger-btn o";
    btn.textContent = `Fav (${favList.length})`;
    btn.onclick = () => {
        document.querySelectorAll("#audio li").forEach(li => li.classList.remove("current"));
        emitEvent("play_fav_list", null, "index");
    };
    const anchor = document.getElementById("historyWrapper");
    if (!anchor) return;
    anchor.after(btn);
}

function recordHistory(path) {
    if (!path) return;
    let history = store.last_li_a;
    if (!Array.isArray(history)) history = history ? [history] : [];
    history = history.filter(p => p !== path);
    history.unshift(path);
    if (history.length > HISTORY_MAX) history = history.slice(0, HISTORY_MAX);
    store.last_li_a = history;
}

function updateRecentLinks() {
    const cutoff = new Date(Date.now() - RECENT_WINDOW_MS);

    $$("ul").forEach(ul => {
        const links = ul.querySelectorAll("a");
        const total = links.length;
        let recentCount = 0;

        links.forEach(a => {
            if (!a.hasAttribute("data-stamp")) return;
            if (parse_date(a.dataset.stamp) >= cutoff) {
                a.classList.add("recent");
                recentCount++;
            } else {
                a.classList.remove("recent");
            }
        });

        const category = ul.previousElementSibling;
        if (!category || !category.classList.contains("category")) return;

        if (recentCount > 0) {
            const ratio = 0.2 + (recentCount / total) * 0.8;
            category.style.backgroundColor = `rgba(255, 100, 100, ${ratio})`;
            category.setAttribute("data-count", `[${recentCount}/${total}]`);
        } else {
            category.style.backgroundColor = "";
            category.setAttribute("data-count", `[${total}]`);
        }
    });
}

function show_current() {
    const current = $("li.current");
    if (!current) return;

    $$("ul").forEach(ul => ul.classList.add("hidden"));
    $$(".category").forEach(c => { c.classList.remove("active"); c.classList.add("inactive"); });

    if (store.resource_type === "bookmark") return;

    let node = current;
    while (node) {
        const ul = node.closest("ul");
        if (!ul) break;
        ul.classList.remove("hidden");

        const category = ul.previousElementSibling;
        if (category && category.classList.contains("category")) {
            category.classList.remove("inactive");
            category.classList.add("active");
        }
        node = ul.parentElement.closest("li, ul");
    }

    syncAudioWaveIndicator();
    setTimeout(() => current.scrollIntoView({ behavior: "smooth", block: "center" }), 100);
}


// --- 侧栏布局与媒体悬停预览 ---

function adj_width() {
    $("#c").addEventListener("click", () => emitEvent("adj_side_width", { op: "+" }, "index"));
    $("#d").addEventListener("click", () => emitEvent("adj_side_width", { op: "-" }, "index"));
}

function go_top() {
    const btn = document.createElement("div");
    btn.id = "gotop";
    btn.innerHTML = "<span>^</span>";
    btn.addEventListener("click", () => {
        document.documentElement.scrollTo({ top: 0, behavior: "smooth" });
    });
    document.body.appendChild(btn);

    let ticking = false;
    window.addEventListener("scroll", () => {
        if (ticking) return;
        ticking = true;
        window.requestAnimationFrame(() => {
            const scrollTop = document.body.scrollTop || document.documentElement.scrollTop;
            $("#gotop").style.display = scrollTop > 500 ? "block" : "none";
            ticking = false;
        });
    }, { passive: true });
}

function initPreviewTooltip() {
    if (previewTooltip) return;
    previewTooltip = document.createElement("div");
    previewTooltip.id = "side-preview-tooltip";
    document.body.appendChild(previewTooltip);
}

function clearPreviewTooltip() {
    if (!previewTooltip) return;
    previewTooltip.querySelectorAll("video, audio").forEach(m => {
        try {
            m.pause();
            m.removeAttribute("src");
            m.load();
        } catch (_) { }
    });
    previewTooltip.style.display = "none";
    previewTooltip.innerHTML = "";
}

function movePreviewTooltip() {
    if (!previewTooltip) return;
    const x = Math.min(lastMouseX + 15, window.innerWidth - 200);
    const y = Math.min(lastMouseY + 15, window.innerHeight - 150);
    previewTooltip.style.transform = `translate3d(${x}px, ${y}px, 0)`;
}

function bindHoverPreview(selector, type) {
    const container = document.querySelector(selector);
    if (!container) return;

    container.addEventListener("mouseover", e => {
        const a = e.target.closest("a");
        if (!a || !container.contains(a)) return;
        if (a.getAttribute("data-local-only") === "true" && store.online_flag !== "0") return;
        if (e.relatedTarget && a.contains(e.relatedTarget)) return;

        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        if (hoverTimeout) clearTimeout(hoverTimeout);

        hoverTimeout = setTimeout(() => {
            clearPreviewTooltip();
            const src = "../../" + encodePathSegments(a.dataset.path);
            if (type === "image") {
                const img = document.createElement("img");
                img.src = src;
                img.className = "preview-media";
                previewTooltip.replaceChildren(img);
            } else if (type === "video") {
                const video = document.createElement("video");
                video.src = src;
                video.preload = "metadata";
                video.muted = true;
                video.className = "preview-media";
                video.addEventListener("loadeddata", () => { video.currentTime = 0.5; });
                previewTooltip.replaceChildren(video);
            }
            movePreviewTooltip();
            previewTooltip.style.display = "block";
        }, HOVER_PREVIEW_DELAY_MS);
    });

    container.addEventListener("mousemove", e => {
        const a = e.target.closest("a");
        if (!a || !container.contains(a)) return;
        lastMouseX = e.clientX;
        lastMouseY = e.clientY;
        if (previewTooltip.style.display === "block") movePreviewTooltip();
    });

    container.addEventListener("mouseout", e => {
        const a = e.target.closest("a");
        if (!a || !container.contains(a)) return;
        if (e.relatedTarget && a.contains(e.relatedTarget)) return;

        if (hoverTimeout) { clearTimeout(hoverTimeout); hoverTimeout = null; }
        clearPreviewTooltip();
    });
}

function hover_func() {
    initPreviewTooltip();
    bindHoverPreview("#gallery", "image");
    bindHoverPreview("#video", "video");
}


// --- 事件绑定与启动 ---

bus.on(({ type, payload }) => {

    switch (type) {
        case "RENDER_CATALOG":
            buildCatalogFromLiteData(payload);
            break;

        case "show_update_banner": {
            if (document.getElementById("update-banner")) return;
            const banner = document.createElement("div");
            banner.id = "update-banner";
            banner.innerText = "发现新版本, 点击更新";
            banner.onclick = () => {
                emitEvent("execute_update", null, "index");
                banner.remove();
            };
            document.body.prepend(banner);
            break;
        }

        case "#html a":
        case "#gallery a":
        case "#video a":
        case "#audio a":
        case "#ebook a": {
            const el = document.querySelector(`${type}[data-path="${CSS.escape(payload)}"]`);
            if (el) {
                if (type === "#html a") flag_jump_from_search = true;
                el.click();
            }
            break;
        }

        case "SYNC_CURRENT": {
            if (payload) {
                const el = document.querySelector(`a[data-path="${CSS.escape(payload)}"]`);
                if (el) setCurrent(el);
                recordHistory(payload);
            }
            break;
        }

        case "show_current":
            show_current();
            break;

        case "UPDATE_FAV_LIST":
            render_fav_trigger();
            break;

        case "AUDIO_PLAYING_STATE":
            applyAudioPlayState(payload);
            break;

        case "COMMENT_COUNTS":
            applyCommentCounts(payload);
            break;

        case "update_bookmark_menu":
            document.querySelectorAll("a.current").forEach(a => a.classList.remove("current"));
            emitEvent("mask", { op: "remove" }, "index");
            break;

        default:
            break;
    }
});

window.addEventListener("contextmenu", e => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;

    const now = Date.now();
    const dx = e.clientX - lastRightClickX;
    const dy = e.clientY - lastRightClickY;
    const isDouble = (now - lastRightClickTime) <= RIGHT_CLICK_DOUBLE_MS
        && Math.sqrt(dx * dx + dy * dy) <= RIGHT_CLICK_DISTANCE;

    lastRightClickTime = now;
    lastRightClickX = e.clientX;
    lastRightClickY = e.clientY;

    if (isDouble) {
        clearTimeout(rightClickTimer);
        lastRightClickTime = 0;
        return;
    }

    e.preventDefault();
    rightClickTimer = setTimeout(() => {
        emitEvent("SHOW_GLOBAL_BOOKMARKS", { x: e.clientX, y: e.clientY, source: "side" }, "index");
    }, RIGHT_CLICK_DOUBLE_MS);
});

document.addEventListener("keydown", e => {
    if (e.key === "\\") emitEvent("quick_search", null, "index");
});

window.onload = () => {
    adj_width();
    go_top();
};

if (window.top?.lite_data) {
    buildCatalogFromLiteData(window.top.lite_data);
} else {
    emitEvent("REQUEST_CATALOG", null, "index");
}