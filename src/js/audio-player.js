/**
 * audio-player.js —— 悬浮音乐播放器（运行于主线程，按需懒加载）
 */
import { $, saveMediaPosition, resumeMediaPosition, encodePathSegments } from './shared-utils.js';

// 运行态标记
let pagehideBound = false;


// --- 路径规范与收藏读取 ---

function bindPagehideSave() {
    if (pagehideBound) return;
    pagehideBound = true;
    window.addEventListener('pagehide', () => {
        if (window._isBombing) return;
        const a = document.getElementById('_audio');
        if (a) saveMediaPosition(a);
    });
}

function normalizeAudioPath(raw) {
    if (typeof raw !== 'string') return '';
    let s = raw.split('#')[0].split('?')[0].trim();
    if (/%[0-9A-Fa-f]{2}/.test(s)) {
        try { s = decodeURIComponent(s); } catch (_) { }
    }
    const idx = s.indexOf('/audio/');
    if (idx !== -1) s = s.slice(idx + 1);
    return s.replace(/\\/g, '/').replace(/^(?:\.\.\/|\.\/|\/)+/, '');
}

function getCleanFavList(store) {
    const raw = store.favList;
    if (!Array.isArray(raw)) return [];
    const sc = window.SiteCore || (window.top && window.top.SiteCore);
    return sc ? sc.sanitizeAudioList(raw) : raw.filter(x => typeof x === 'string');
}


// --- 播放器渲染与入口 ---

export function openAudioPlayer(_song, _level, ctx, opts = {}) {
    const { store, emitEvent, adjSearchRight } = ctx;
    bindPagehideSave();
    saveMediaPosition($("#_audio"));

    const prevAudioEl = document.getElementById('_audio');
    if (prevAudioEl) {
        prevAudioEl._tpSuperseded = true;
        try { prevAudioEl.pause(); } catch (_) { }
    }
    const oldAudio = $("#audio"); if (oldAudio) oldAudio.remove();
    const oldBtn = $("#audio_btn"); if (oldBtn) oldBtn.remove();

    let playMode = 'list';
    const hasInitial = Array.isArray(opts.initialSongs) && opts.initialSongs.length > 0;
    let songs = hasInitial ? opts.initialSongs.slice() : (Array.isArray(store.playlist) ? store.playlist.slice() : []);
    let currentSongIndex = Math.max(0, songs.indexOf(_song));

    const stage = document.getElementById('stage');
    stage.insertAdjacentHTML('beforeend',
        `<div id="audio"><div class="audio-progress"><div class="audio-progress-bar" id="a_bar"></div></div>` +
        `<div class="audio_div"><div class="header" id="a_hdr"></div><ul class="playlist" id="_playlist"></ul><br>` +
        `<button id="btn_prv">Prev</button><button id="btn_nxt">Next</button><br>` +
        `<button id="btn_favs">Favorite Songs</button><button id="btn_all">All</button><br>` +
        `<button id="btn_shf">Shuffle</button><button id="btn_slp">Single Loop</button><button id="btn_llp">List Loop</button><br>` +
        `<button id="fav">+Fav-</button><audio id="_audio" controls></audio><button id="btn_cls">destroy</button></div></div>`
    );
    document.body.insertAdjacentHTML('beforeend', `<button id="audio_btn" title="单击显隐, 双击销毁"> 🎵 </button>`);

    const playerContainer = $("#audio"), progressBar = $("#a_bar"), header = $("#a_hdr"),
        playlistElement = $("#_playlist"), audioPlayer = $("#_audio"),
        prevButton = $("#btn_prv"), nextButton = $("#btn_nxt"),
        favListBtn = $("#btn_favs"), allBtn = $("#btn_all"),
        shuffleButton = $("#btn_shf"), singleLoopButton = $("#btn_slp"), listLoopButton = $("#btn_llp"),
        favBtn = $("#fav"), buttonElement = $("#audio_btn"), closeBtn = $("#btn_cls"),
        progressContainer = playerContainer.querySelector('.audio-progress');

    const defaultHeader = (_level && _level.includes("audio/")) ? (_level.split("audio/")[1] || "未分类/") : "未分类/";
    header.textContent = opts.initialTitle || defaultHeader;
    audioPlayer.volume = 0.15;

    const resolveFullPath = (s) => {
        const str = String(s ?? '');
        return str.includes('/') ? str : ((_level || 'audio/') + str);
    };

    const renderPlaylist = (list) => {
        const frag = document.createDocumentFragment();
        list.forEach((s, i) => {
            const fullPath = resolveFullPath(s);
            const fileName = fullPath.split('/').pop() || fullPath;
            const audioIdx = fullPath.indexOf('audio/');
            const lastSlash = fullPath.lastIndexOf('/');
            const dirPart = (audioIdx !== -1 && lastSlash >= audioIdx + 6)
                ? fullPath.slice(audioIdx + 6, lastSlash + 1)
                : '';
            const li = document.createElement('li');
            li.dataset.idx = String(i);
            li.dataset.path = fullPath;
            if (dirPart) li.title = dirPart;
            li.textContent = fileName;
            frag.appendChild(li);
        });
        playlistElement.replaceChildren(frag);
    };

    let destroyed = false;

    const getCurrentTrackPath = () => {
        const li = playlistElement.children[currentSongIndex];
        return normalizeAudioPath((li && li.dataset.path) || audioPlayer.getAttribute('src') || audioPlayer.src || '');
    };

    const emitAudioState = (active, playingOverride) => {
        if (audioPlayer._tpSuperseded) return;
        const state = active
            ? {
                active: true,
                playing: typeof playingOverride === 'boolean'
                    ? playingOverride
                    : (!audioPlayer.paused && !audioPlayer.ended),
                path: getCurrentTrackPath()
            }
            : { active: false, playing: false, path: '' };
        window._audioPlayState = state;
        emitEvent('AUDIO_PLAYING_STATE', state, 'side');
    };

    const loadPlaylist = (newSongs, titleText) => {
        if (!Array.isArray(newSongs) || newSongs.length === 0) return;
        songs = newSongs.slice();
        currentSongIndex = 0;
        header.textContent = titleText;
        renderPlaylist(songs);
        backfill();
        playSong();
    };

    playlistElement.onclick = (e) => {
        const li = e.target.closest && e.target.closest('li');
        if (!li || !playlistElement.contains(li)) return;
        const idx = parseInt(li.dataset.idx, 10);
        if (Number.isInteger(idx) && idx >= 0 && idx < songs.length) {
            currentSongIndex = idx;
            playSong();
        }
    };

    progressContainer.onclick = (e) => {
        const dur = audioPlayer.duration;
        const rect = progressContainer.getBoundingClientRect();
        if (!Number.isFinite(dur) || dur <= 0 || rect.height <= 0) return;
        const percent = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        audioPlayer.currentTime = percent * dur;
    };

    prevButton.onclick = () => {
        if (songs.length === 0) return;
        currentSongIndex = playMode === 'shuffle'
            ? Math.floor(Math.random() * songs.length)
            : (currentSongIndex - 1 + songs.length) % songs.length;
        playSong();
    };
    nextButton.onclick = () => {
        if (songs.length === 0) return;
        currentSongIndex = playMode === 'shuffle'
            ? Math.floor(Math.random() * songs.length)
            : (currentSongIndex + 1) % songs.length;
        playSong();
    };
    favListBtn.onclick = () => loadPlaylist(getCleanFavList(store), 'Favorite Songs');
    allBtn.onclick = () => {
        if (!window.data || window.data.length === 0) return;
        const isOnline = store.online_flag === "1";
        const allSongs = [];
        for (let i = 3; i < window.data.length; i += 4) {
            if (window.data[i] !== "audio") continue;
            if (isOnline && typeof window.data[i - 2] === "string" && window.data[i - 2].includes("localOnly")) {
                continue;
            }
            allSongs.push(window.data[i - 1]);
        }
        loadPlaylist(allSongs, 'All');
    };

    const updateModeUI = () => {
        shuffleButton.classList.toggle("active2", playMode === 'shuffle');
        singleLoopButton.classList.toggle("active2", playMode === 'single');
        listLoopButton.classList.toggle("active2", playMode === 'list');
    };
    shuffleButton.onclick = () => { playMode = playMode === 'shuffle' ? 'list' : 'shuffle'; updateModeUI(); };
    singleLoopButton.onclick = () => { playMode = playMode === 'single' ? 'list' : 'single'; updateModeUI(); };
    listLoopButton.onclick = () => { playMode = playMode === 'list' ? 'single' : 'list'; updateModeUI(); };

    favBtn.onclick = () => {
        const purePath = getCurrentTrackPath();
        if (!purePath) return;
        let items = getCleanFavList(store);
        const sc = window.SiteCore || (window.top && window.top.SiteCore);
        const validPath = sc ? sc.sanitizeAudioPath(purePath) : purePath;
        if (!validPath) return;
        if (items.includes(validPath)) {
            items = items.filter(item => item !== validPath);
            favBtn.classList.remove("active");
        } else {
            items.push(validPath);
            favBtn.classList.add("active");
        }
        store.favList = items;
        backfill();
        emitEvent('UPDATE_FAV_LIST', null, 'side');
    };

    closeBtn.onclick = () => {
        destroyed = true;
        saveMediaPosition(audioPlayer);
        try { audioPlayer.pause(); } catch (_) { }
        emitAudioState(false, false);
        playerContainer.remove();
        buttonElement.remove();
        if ($("#search") && $("#side")) $("#search").style.right = ($("#side").offsetWidth + 4) + "px";
    };
    buttonElement.onclick = () => {
        if (!$("#audio")) return;
        playerContainer.style.display = playerContainer.style.display !== 'none' ? 'none' : 'block';
        if (typeof adjSearchRight === 'function') adjSearchRight();
    };
    buttonElement.ondblclick = closeBtn.onclick;

    audioPlayer.ontimeupdate = () => {
        const dur = audioPlayer.duration;
        if (!Number.isFinite(dur) || dur <= 0) {
            progressBar.style.height = "0%";
            return;
        }
        progressBar.style.height = Math.max(0, Math.min(100, (audioPlayer.currentTime / dur) * 100)) + "%";
    };

    audioPlayer.addEventListener('play', () => { if (!destroyed) emitAudioState(true, true); });
    audioPlayer.addEventListener('playing', () => { if (!destroyed) emitAudioState(true, true); });
    audioPlayer.addEventListener('pause', () => { if (!destroyed) emitAudioState(true, false); });

    audioPlayer.onended = () => {
        if (!destroyed) emitAudioState(true, false);
        if (playMode === 'single') audioPlayer.play().catch(() => { if (!destroyed) emitAudioState(true, false); });
        else nextButton.click();
    };

    const syncUIState = () => {
        const purePath = getCurrentTrackPath();
        const favSet = new Set(getCleanFavList(store).map(normalizeAudioPath));
        favBtn.classList.toggle("active", !!purePath && favSet.has(purePath));
        const listItems = Array.from(playlistElement.children);
        listItems.forEach((item, index) => item.classList.toggle("current", index === currentSongIndex));

        const currentLi = listItems[currentSongIndex];
        if (currentLi) {
            const originalDisplay = playerContainer.style.display;
            playerContainer.style.display = "block";
            currentLi.scrollIntoView({ block: 'center' });
            playerContainer.style.display = originalDisplay;
        }
    };

    const backfill = () => {
        const favSet = new Set(getCleanFavList(store).map(normalizeAudioPath));
        Array.from(playlistElement.children).forEach(item => {
            item.classList.toggle("fav", favSet.has(normalizeAudioPath(item.dataset.path || '')));
        });
    };

    const playSong = () => {
        const targetLi = playlistElement.children[currentSongIndex];
        if (!targetLi) return;
        saveMediaPosition(audioPlayer);
        const rawPath = targetLi.dataset.path || '';
        audioPlayer.dataset.path = rawPath;
        audioPlayer.src = encodePathSegments(rawPath);
        resumeMediaPosition(audioPlayer, rawPath);
        emitAudioState(true, !audioPlayer.paused && !audioPlayer.ended);
        audioPlayer.play().catch(() => { if (!destroyed) emitAudioState(true, false); });
        syncUIState();
        backfill();
    };

    updateModeUI();
    if (typeof adjSearchRight === 'function') adjSearchRight();

    renderPlaylist(songs);
    backfill();
    playSong();
}

export function playFavList(ctx) {
    const { store } = ctx;
    const favs = getCleanFavList(store);
    if (favs.length === 0) return;

    const existingPlayer = $("#audio");
    const existingHeader = existingPlayer ? existingPlayer.querySelector('.header') : null;
    if (existingPlayer && existingHeader && existingHeader.textContent === 'Favorite Songs') {
        if (existingPlayer.style.display === 'none') {
            const toggleBtn = $("#audio_btn");
            if (toggleBtn) toggleBtn.click();
        }
        return;
    }

    store.resource_type = "audio";
    const firstFav = favs[0];
    store.song_path = firstFav;
    if (!existingPlayer) {
        const dir = firstFav.includes("/") ? firstFav.substring(0, firstFav.lastIndexOf('/') + 1) : "audio/";
        openAudioPlayer(firstFav, dir, ctx, { initialSongs: favs, initialTitle: 'Favorite Songs' });
        return;
    }

    const favListBtn = document.getElementById('btn_favs');
    if (favListBtn) favListBtn.click();
    if (existingPlayer.style.display === 'none') {
        const toggleBtn = $("#audio_btn");
        if (toggleBtn) toggleBtn.click();
    }
}

export function playPresetAudio(payload, ctx) {
    const { store, emitEvent } = ctx;
    store.resource_type = "audio";
    store.song_path = payload;
    const fileName = payload.split('/').pop();
    const dir = payload.substring(0, payload.lastIndexOf('/') + 1);

    openAudioPlayer(fileName, dir, ctx);

    setTimeout(() => {
        const slpBtn = document.getElementById("btn_slp");
        if (slpBtn && !slpBtn.classList.contains("active2")) slpBtn.click();
        const playerContainer = document.getElementById("audio");
        if (playerContainer && playerContainer.style.display !== 'none') {
            const toggleBtn = document.getElementById("audio_btn");
            if (toggleBtn) toggleBtn.click();
        }
    }, 100);

    emitEvent('#audio a', payload, 'side');
    emitEvent('show_current', null, 'side');
}