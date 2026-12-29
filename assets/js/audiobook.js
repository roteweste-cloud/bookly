// Bookly – Dual-Mode Hörbuch-Player (Mitlese-Leiste im Text + Vollbild-Cover-Player)
// Satzgenaue .srt-Synchronisation, Media Session API, Android-Bridge & Hörzeit-Tracking

import { api, esc, state, toast } from './api.js';
import { getClientRectsForCharRange, getRectForCharOffset } from './highlights.js';
import { enqueueOfflineSync } from './offline.js';
import {
    audioTimeToCharRange,
    buildDomTextMap,
    charOffsetToAudioTime,
    formatAudioTime,
    formatDurationHuman,
} from './audiobook-sync.js';
import { fetchSyncDataCached, resolvePlayableAudioUrl } from './audiobook-offline.js';

const SPEED_OPTIONS = [0.75, 0.9, 1.0, 1.15, 1.25, 1.5, 1.75, 2.0];

// Modul-Singleton: stellt sicher, dass niemals zwei Hörbuch-Audio-Instanzen gleichzeitig laufen können
let activeAudiobookController = null;

export function createAudiobookController({
    book,
    bookId,
    isShared,
    apiPrefix,
    chapters,
    tracks,
    prefs,
    shell,
    stageEl,
    viewport,
    contentEl,
    getCurrentChapter,
    getCurrentPage,
    getReadingMode,
    loadChapter,
    jumpToCharOffset,
    onProgressSync,
    onSavePrefs,
    onOpenDrawer,
    onOpenAmbient,
    onBackToLibrary,
    onReachedBookEnd,
    isSleepAtChapterEnd,
    onConsumeSleepAtChapterEnd,
    getSleepLabel,
    onToggleVolumeKeyPaging,
}) {
    if (activeAudiobookController) {
        try { activeAudiobookController.destroy(); } catch { /* ignore */ }
        activeAudiobookController = null;
    }

    const trackByChapter = new Map();
    const sortedTracks = [...(tracks || [])].sort((a, b) => a.chapter_index - b.chapter_index);
    for (const t of sortedTracks) {
        trackByChapter.set(Number(t.chapter_index), t);
    }

    const audio = new Audio();
    audio.preload = 'metadata';

    let viewMode = 'hidden'; // hidden | readalong | fullscreen
    let activeTrack = null;
    let activeSyncData = null;
    let activeDomMap = null;
    let activeDomChapter = -1;
    let lastCueKey = '';
    let activeSentenceRange = null; // { start, end, cueText, exact }
    let autoFollow = true;
    let showSubtitleInFull = true;
    let playbackRate = SPEED_OPTIONS.includes(Number(prefs.audio_speed)) ? Number(prefs.audio_speed) : 1.0;
    audio.playbackRate = playbackRate;

    let currentRevokeUrl = null;
    let isSeekingScrubber = false;
    let isDestroyed = false;
    let userPaused = false;
    let loadSeq = 0;
    let lastProgressSaveMs = 0;
    let lastAndroidSyncMs = 0;
    let fadeTimer = null;

    // Hörzeit-Tracking (für reading_sessions mit mode: 'listen')
    let listenAccumSec = 0;
    let listenLastTickMs = 0;
    let listenStartedIso = '';

    const syncCache = new Map(); // chapter_index -> syncData

    function getTrackForChapter(chIdx) {
        return trackByChapter.get(Number(chIdx)) || null;
    }

    function getFirstTrack() {
        return sortedTracks[0] || null;
    }

    function getAdjacentTrack(chIdx, delta) {
        const idx = sortedTracks.findIndex(t => Number(t.chapter_index) === Number(chIdx));
        if (idx < 0) return delta > 0 ? sortedTracks[0] || null : null;
        return sortedTracks[idx + delta] || null;
    }

    function ensureDomMapForCurrentChapter() {
        const curCh = getCurrentChapter();
        if (activeDomChapter !== curCh || !activeDomMap) {
            activeDomMap = buildDomTextMap(contentEl);
            activeDomChapter = curCh;
        }
        return activeDomMap;
    }

    function invalidateDomMap() {
        activeDomMap = null;
        activeDomChapter = -1;
        clearSentenceOverlay();
    }

    async function loadSyncForChapter(chIdx) {
        if (syncCache.has(chIdx)) return syncCache.get(chIdx);
        try {
            const data = await fetchSyncDataCached(apiPrefix, isShared ? null : bookId, chIdx);
            syncCache.set(chIdx, data);
            return data;
        } catch {
            return { version: 1, mode: 'estimated', cues: [], duration_sec: 0 };
        }
    }

    /* ---------- Nicht-destruktives Satz-Highlight-Overlay ---------- */
    function clearSentenceOverlay() {
        const ov = document.getElementById('r-audio-hl-overlay');
        if (ov) ov.innerHTML = '';
    }

    function renderSentenceOverlay() {
        const ov = document.getElementById('r-audio-hl-overlay');
        if (!ov) return;
        if (viewMode !== 'readalong' || !activeSentenceRange || !activeTrack) {
            ov.innerHTML = '';
            return;
        }
        if (Number(getCurrentChapter()) !== Number(activeTrack.chapter_index)) {
            ov.innerHTML = '';
            return;
        }
        const { start, end } = activeSentenceRange;
        if (end <= start) {
            ov.innerHTML = '';
            return;
        }
        const stageRect = stageEl.getBoundingClientRect();
        const vpRect = viewport.getBoundingClientRect();
        const rects = getClientRectsForCharRange(contentEl, start, end);
        const visibleRects = rects.filter(r =>
            r.right > vpRect.left + 2 && r.left < vpRect.right - 2 &&
            r.bottom > vpRect.top + 2 && r.top < vpRect.bottom - 2
        );
        if (visibleRects.length === 0) {
            ov.innerHTML = '';
            return;
        }
        ov.innerHTML = visibleRects.map(r => `
            <div class="audio-hl-rect" style="left:${(r.left - stageRect.left - 2).toFixed(1)}px;top:${(r.top - stageRect.top - 1).toFixed(1)}px;width:${(r.width + 4).toFixed(1)}px;height:${(r.height + 2).toFixed(1)}px"></div>
        `).join('');
    }

    function isOffsetVisibleInViewport(rawOffset) {
        const rect = getRectForCharOffset(contentEl, rawOffset);
        if (!rect) return true;
        const vpRect = viewport.getBoundingClientRect();
        if (getReadingMode() === 'scroll') {
            return rect.top >= vpRect.top + 20 && rect.bottom <= vpRect.bottom - 60;
        }
        return rect.left >= vpRect.left - 4 && rect.right <= vpRect.right + 4;
    }

    function renderReturnPill() {
        const slot = document.getElementById('r-audio-return-slot');
        if (!slot) return;
        if (viewMode === 'readalong' && !autoFollow && activeTrack && !audio.paused) {
            slot.innerHTML = `<button class="audio-return-pill" id="r-audio-return-btn" type="button">🎧 Zur Hörstelle zurück</button>`;
            slot.querySelector('#r-audio-return-btn')?.addEventListener('click', async () => {
                autoFollow = true;
                renderReturnPill();
                await followActiveSentenceNow(true);
            });
        } else {
            slot.innerHTML = '';
        }
    }

    async function followActiveSentenceNow(forceJump = false) {
        if (!activeTrack || viewMode !== 'readalong') return;
        const trackCh = Number(activeTrack.chapter_index);
        if (Number(getCurrentChapter()) !== trackCh) {
            if (autoFollow || forceJump) {
                const off = activeSentenceRange ? activeSentenceRange.start : 0;
                await loadChapter(trackCh, off, false);
                ensureDomMapForCurrentChapter();
            } else {
                clearSentenceOverlay();
                return;
            }
        }
        if (activeSentenceRange) {
            if ((autoFollow || forceJump) && !isOffsetVisibleInViewport(activeSentenceRange.start)) {
                jumpToCharOffset(activeSentenceRange.start);
            }
            renderSentenceOverlay();
        }
    }

    /* ---------- Hörzeit-Tracking ---------- */
    function noteListenTick() {
        if (audio.paused || audio.ended) {
            listenLastTickMs = 0;
            return;
        }
        const now = Date.now();
        if (!listenStartedIso) {
            listenStartedIso = new Date().toISOString().slice(0, 19).replace('T', ' ');
        }
        if (listenLastTickMs > 0) {
            const delta = (now - listenLastTickMs) / 1000;
            if (delta > 0 && delta < 30) {
                listenAccumSec += delta;
            }
        }
        listenLastTickMs = now;
    }

    async function flushListeningSession() {
        noteListenTick();
        listenLastTickMs = 0;
        if (isShared || !state.user) {
            listenAccumSec = 0;
            return;
        }
        const dur = Math.round(listenAccumSec);
        if (dur < 15) return;
        const payload = {
            duration_sec: dur,
            words_read: Math.round((dur / 60) * 150 * playbackRate),
            mode: 'listen',
            started_at: listenStartedIso || new Date(Date.now() - dur * 1000).toISOString().slice(0, 19).replace('T', ' '),
        };
        listenAccumSec = 0;
        listenStartedIso = '';
        try {
            await api(`/api/books/${bookId}/sessions`, { method: 'POST', body: payload });
        } catch {
            enqueueOfflineSync(`/api/books/${bookId}/sessions`, 'POST', payload).catch(() => {});
        }
    }

    /* ---------- Fortschritts-Synchronisation ---------- */
    function computeProgressForTrackTime(chIdx, timeSec, charOffset) {
        const total = Math.max(1, chapters.reduce((s, c) => s + (c.char_count || 0), 0));
        let before = 0;
        for (let i = 0; i < chIdx; i++) {
            before += chapters[i]?.char_count || 0;
        }
        const chChars = chapters[chIdx]?.char_count || 0;
        let inCh = charOffset;
        if (inCh <= 0 && activeTrack && activeTrack.duration_sec > 0) {
            inCh = Math.round(chChars * Math.max(0, Math.min(1, timeSec / activeTrack.duration_sec)));
        }
        return Math.max(0, Math.min(1, (before + inCh) / total));
    }

    function pushProgress(force = false) {
        if (!activeTrack) return;
        const now = Date.now();
        if (!force && now - lastProgressSaveMs < 4500) return;
        lastProgressSaveMs = now;
        const chIdx = Number(activeTrack.chapter_index);
        const timeSec = Math.max(0, Number(audio.currentTime) || 0);
        const charOff = activeSentenceRange ? activeSentenceRange.start : 0;
        const prog = computeProgressForTrackTime(chIdx, timeSec, charOff);
        if (onProgressSync) {
            onProgressSync({
                chapter_index: chIdx,
                char_offset: charOff,
                progress: prog,
                audio_time_sec: Number(timeSec.toFixed(2)),
                last_mode: 'listen',
            }, force);
        }
    }

    /* ---------- Media Session API & Android-Bridge ---------- */
    function syncMediaSession(forceAndroid = false) {
        const playing = !audio.paused && !audio.ended && Boolean(activeTrack);
        const chTitle = activeTrack?.chapter_title || chapters[activeTrack?.chapter_index || 0]?.title || book.title;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack?.duration_sec || 0);
        const pos = Math.max(0, Math.min(dur || 0, Number(audio.currentTime) || 0));

        if ('mediaSession' in navigator && activeTrack) {
            try {
                navigator.mediaSession.metadata = new MediaMetadata({
                    title: chTitle,
                    artist: book.author || 'Bookly Hörbuch',
                    album: book.title,
                    artwork: [
                        { src: new URL(book.cover_url, window.location.origin).href, sizes: '512x512', type: 'image/jpeg' },
                    ],
                });
                navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
                if (dur > 0 && typeof navigator.mediaSession.setPositionState === 'function') {
                    navigator.mediaSession.setPositionState({
                        duration: dur,
                        playbackRate,
                        position: Math.min(pos, dur),
                    });
                }
            } catch { /* ignore */ }
        }

        const now = Date.now();
        if (window.BooklyAndroid?.setAudioPlaybackState && (forceAndroid || now - lastAndroidSyncMs >= 1000)) {
            lastAndroidSyncMs = now;
            try {
                window.BooklyAndroid.setAudioPlaybackState(JSON.stringify({
                    active: viewMode !== 'hidden' && Boolean(activeTrack),
                    playing,
                    title: book.title,
                    chapter: chTitle,
                    author: book.author || '',
                    coverUrl: new URL(book.cover_url, window.location.origin).href,
                    durationSec: dur,
                    positionSec: pos,
                    speed: playbackRate,
                }));
            } catch { /* ignore */ }
        }
    }

    function setupMediaSessionHandlers() {
        if (!('mediaSession' in navigator)) return;
        const safeSet = (action, fn) => {
            try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* ignore */ }
        };
        safeSet('play', () => play());
        safeSet('pause', () => pause());
        safeSet('seekbackward', (d) => skipBy(-(d?.seekOffset || 15)));
        safeSet('seekforward', (d) => skipBy(d?.seekOffset || 15));
        safeSet('previoustrack', () => goChapter(-1));
        safeSet('nexttrack', () => goChapter(1));
        safeSet('seekto', (d) => {
            if (typeof d?.seekTime === 'number') seekTo(d.seekTime);
        });
    }
    setupMediaSessionHandlers();

    window.__booklyAudioCommand = (action, val) => {
        if (isDestroyed) return;
        if (action === 'play') play();
        else if (action === 'pause') pause();
        else if (action === 'toggle') togglePlay();
        else if (action === 'seek_rel') skipBy(Number(val) || 0);
        else if (action === 'seek_to') seekTo(Number(val) || 0);
        else if (action === 'prev') goChapter(-1);
        else if (action === 'next') goChapter(1);
        else if (action === 'stop') stopAndHide();
    };

    /* ---------- Audio-Steuerung ---------- */
    async function loadTrack(track, startTimeSec = 0, autoPlay = true) {
        if (isDestroyed || !track) return false;
        const mySeq = ++loadSeq;
        clearTimeout(fadeTimer);
        audio.volume = 1;
        if (autoPlay) userPaused = false;

        const sameTrack = activeTrack && Number(activeTrack.chapter_index) === Number(track.chapter_index) && audio.src;
        activeTrack = track;
        activeSyncData = await loadSyncForChapter(Number(track.chapter_index));
        if (isDestroyed || mySeq !== loadSeq) return false;
        lastCueKey = '';

        if (!sameTrack) {
            audio.pause();
            if (currentRevokeUrl) {
                currentRevokeUrl();
                currentRevokeUrl = null;
            }
            const resolved = await resolvePlayableAudioUrl(track.audio_url);
            if (isDestroyed || mySeq !== loadSeq) {
                if (resolved.revoke) resolved.revoke();
                return false;
            }
            currentRevokeUrl = resolved.revoke;
            audio.src = resolved.url;
            audio.playbackRate = playbackRate;

            await new Promise((resolve) => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    audio.removeEventListener('loadedmetadata', finish);
                    audio.removeEventListener('canplay', finish);
                    audio.removeEventListener('error', finish);
                    resolve();
                };
                audio.addEventListener('loadedmetadata', finish, { once: true });
                audio.addEventListener('canplay', finish, { once: true });
                audio.addEventListener('error', finish, { once: true });
                audio.load();
                setTimeout(finish, 4000);
            });
            if (isDestroyed || mySeq !== loadSeq) return false;
        }

        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (track.duration_sec || 0);
        const clamped = dur > 0 ? Math.max(0, Math.min(dur - 0.25, startTimeSec)) : Math.max(0, startTimeSec);
        try { audio.currentTime = clamped; } catch { /* ignore */ }
        audio.playbackRate = playbackRate;

        updateSentenceFromAudioTime(clamped, true);
        renderPlayerUi();

        if (autoPlay && !userPaused) {
            await play();
        } else {
            syncMediaSession(true);
        }
        return true;
    }

    async function play() {
        if (isDestroyed || !activeTrack) return;
        userPaused = false;
        clearTimeout(fadeTimer);
        audio.volume = 1;
        try {
            await audio.play();
            if (isDestroyed || userPaused) {
                audio.pause();
                return;
            }
            listenLastTickMs = Date.now();
            if (onToggleVolumeKeyPaging) onToggleVolumeKeyPaging(false);
            renderPlayerUi();
            syncMediaSession(true);
        } catch (err) {
            toast('Wiedergabe konnte nicht gestartet werden – bitte Play tippen.');
        }
    }

    function pause() {
        userPaused = true;
        loadSeq++;
        clearTimeout(fadeTimer);
        audio.pause();
        flushListeningSession();
        pushProgress(true);
        if (onToggleVolumeKeyPaging) onToggleVolumeKeyPaging(true);
        renderPlayerUi();
        syncMediaSession(true);
    }

    function togglePlay(e) {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        if (isDestroyed || !activeTrack) return;
        if (audio.paused) play();
        else pause();
    }

    function skipBy(deltaSec) {
        if (!activeTrack) return;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
        const next = Math.max(0, Math.min(dur || 999999, (audio.currentTime || 0) + deltaSec));
        seekTo(next);
    }

    function seekTo(sec) {
        if (!activeTrack) return;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
        const clamped = dur > 0 ? Math.max(0, Math.min(dur, sec)) : Math.max(0, sec);
        try { audio.currentTime = clamped; } catch { /* ignore */ }
        updateSentenceFromAudioTime(clamped, true);
        updateTimeDisplays();
        pushProgress(true);
        syncMediaSession(true);
    }

    function setSpeed(rate) {
        playbackRate = Number(rate) || 1.0;
        audio.playbackRate = playbackRate;
        prefs.audio_speed = playbackRate;
        if (onSavePrefs) onSavePrefs();
        renderPlayerUi();
        syncMediaSession(true);
    }

    function cycleSpeed() {
        const idx = SPEED_OPTIONS.indexOf(playbackRate);
        const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
        setSpeed(next);
        toast(`Geschwindigkeit: ${next}×`);
    }

    async function goChapter(delta) {
        if (!activeTrack) return;
        const target = getAdjacentTrack(activeTrack.chapter_index, delta);
        if (!target) {
            toast(delta > 0 ? 'Letztes Hörbuch-Kapitel erreicht.' : 'Erstes Hörbuch-Kapitel.');
            return;
        }
        const wasPlaying = !audio.paused;
        autoFollow = true;
        if (viewMode === 'readalong' && Number(getCurrentChapter()) !== Number(target.chapter_index)) {
            await loadChapter(Number(target.chapter_index), 0, false);
            ensureDomMapForCurrentChapter();
        }
        await loadTrack(target, 0, wasPlaying);
        pushProgress(true);
    }

    /* ---------- Einstiegspunkte: Ab Satz / Ab aktueller Stelle / Vollbild ---------- */
    async function startFromPosition(chapterIndex, charOffset, { targetView = 'readalong', autoPlay = true, savedAudioTimeSec = null } = {}) {
        if (isDestroyed) return false;
        const startSeq = ++loadSeq;
        let track = getTrackForChapter(chapterIndex);
        let effectiveCh = chapterIndex;
        let effectiveOff = Math.max(0, charOffset || 0);

        if (!track) {
            track = getFirstTrack();
            if (!track) {
                toast('Für dieses Buch ist noch kein Hörbuch hinterlegt.');
                return false;
            }
            effectiveCh = Number(track.chapter_index);
            effectiveOff = 0;
            toast(`Hörbuch startet bei „${track.chapter_title}“.`);
        }

        viewMode = targetView;
        autoFollow = true;
        if (autoPlay) userPaused = false;
        shell.classList.toggle('has-audio-bar', viewMode === 'readalong');
        shell.classList.toggle('has-audio-full', viewMode === 'fullscreen');

        if (Number(getCurrentChapter()) !== effectiveCh) {
            await loadChapter(effectiveCh, effectiveOff, false);
            if (isDestroyed || startSeq !== loadSeq) return false;
        }

        const domMap = ensureDomMapForCurrentChapter();
        const syncData = await loadSyncForChapter(effectiveCh);
        if (isDestroyed || startSeq !== loadSeq) return false;
        const dur = Number(track.duration_sec) || Number(syncData?.duration_sec) || 0;

        let startSec = 0;
        if (savedAudioTimeSec !== null && savedAudioTimeSec > 0 && effectiveOff === 0) {
            startSec = savedAudioTimeSec;
        } else {
            const mapped = charOffsetToAudioTime(domMap, syncData, dur, effectiveOff);
            startSec = mapped.timeSec;
        }

        await loadTrack(track, startSec, autoPlay);
        if (isDestroyed) return false;
        renderPlayerUi();
        if (viewMode === 'readalong') {
            await followActiveSentenceNow(true);
        }
        return true;
    }

    async function switchToFullscreen() {
        if (!activeTrack) {
            await startFromPosition(getCurrentChapter(), 0, { targetView: 'fullscreen', autoPlay: true });
            return;
        }
        viewMode = 'fullscreen';
        shell.classList.remove('has-audio-bar');
        shell.classList.add('has-audio-full');
        clearSentenceOverlay();
        renderReturnPill();
        renderPlayerUi();
    }

    async function switchToText() {
        if (!activeTrack) {
            viewMode = 'hidden';
            shell.classList.remove('has-audio-full', 'has-audio-bar');
            renderPlayerUi();
            return;
        }
        const trackCh = Number(activeTrack.chapter_index);
        const wasPlaying = !audio.paused;
        viewMode = wasPlaying ? 'readalong' : 'hidden';
        autoFollow = true;
        shell.classList.remove('has-audio-full');
        shell.classList.toggle('has-audio-bar', viewMode === 'readalong');

        if (Number(getCurrentChapter()) !== trackCh) {
            await loadChapter(trackCh, 0, false);
        }
        const domMap = ensureDomMapForCurrentChapter();
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
        const range = audioTimeToCharRange(domMap, activeSyncData, dur, audio.currentTime || 0);
        activeSentenceRange = range;
        jumpToCharOffset(range.start);
        renderPlayerUi();
        if (viewMode === 'readalong') {
            renderSentenceOverlay();
        } else {
            // Kurz den aktuellen Satz hervorheben, damit das Auge sofort die Stelle findet
            const ov = document.getElementById('r-audio-hl-overlay');
            if (ov) {
                viewMode = 'readalong';
                renderSentenceOverlay();
                viewMode = 'hidden';
                setTimeout(() => { if (viewMode === 'hidden') clearSentenceOverlay(); }, 2600);
            }
        }
    }

    function stopAndHide() {
        audio.pause();
        flushListeningSession();
        pushProgress(true);
        viewMode = 'hidden';
        autoFollow = true;
        shell.classList.remove('has-audio-bar', 'has-audio-full');
        clearSentenceOverlay();
        renderReturnPill();
        renderPlayerUi();
        if (onToggleVolumeKeyPaging) onToggleVolumeKeyPaging(true);
        syncMediaSession(true);
    }

    function fadeOutAndPause(durationMs = 2800) {
        if (audio.paused) return;
        clearTimeout(fadeTimer);
        const steps = 14;
        const stepMs = Math.max(40, Math.round(durationMs / steps));
        let curStep = 0;
        const startVol = audio.volume;
        const tick = () => {
            curStep++;
            audio.volume = Math.max(0.02, startVol * (1 - curStep / steps));
            if (curStep < steps && !audio.paused && !isDestroyed) {
                fadeTimer = setTimeout(tick, stepMs);
            } else {
                audio.pause();
                audio.volume = 1;
                flushListeningSession();
                pushProgress(true);
                renderPlayerUi();
                syncMediaSession(true);
            }
        };
        tick();
    }

    function onUserManualPageTurn() {
        if (viewMode === 'readalong' && !audio.paused) {
            autoFollow = false;
            renderReturnPill();
        }
        renderSentenceOverlay();
    }

    function onChapterChangedExternally(chIdx) {
        invalidateDomMap();
        if (viewMode === 'readalong' && activeTrack && Number(activeTrack.chapter_index) !== Number(chIdx)) {
            autoFollow = false;
            renderReturnPill();
        }
    }

    function onLayoutChanged() {
        renderSentenceOverlay();
    }

    /* ---------- Satz-Update aus Audio-Position ---------- */
    function updateSentenceFromAudioTime(timeSec, force = false) {
        if (!activeTrack) return;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
        let range = null;

        if (Number(getCurrentChapter()) === Number(activeTrack.chapter_index)) {
            const domMap = ensureDomMapForCurrentChapter();
            range = audioTimeToCharRange(domMap, activeSyncData, dur, timeSec);
        } else if (activeSyncData?.mode === 'srt' && Array.isArray(activeSyncData.cues) && activeSyncData.cues.length > 0) {
            const ms = Math.round(timeSec * 1000);
            let lo = 0, hi = activeSyncData.cues.length - 1, best = 0;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                if (activeSyncData.cues[mid].s <= ms) { best = mid; lo = mid + 1; }
                else { hi = mid - 1; }
            }
            const cue = activeSyncData.cues[best];
            range = { start: cue.cs, end: cue.ce, cueIndex: best, cueText: cue.t || '', exact: true };
        }

        if (!range) return;
        const key = `${activeTrack.chapter_index}:${range.cueIndex}:${range.start}`;
        if (!force && key === lastCueKey) return;
        lastCueKey = key;
        activeSentenceRange = range;

        if (viewMode === 'readalong') {
            followActiveSentenceNow(false);
        }
        const subEl = document.getElementById('ab-full-subtitle');
        if (subEl && showSubtitleInFull) {
            subEl.textContent = range.cueText || '';
        }
    }

    function computeRemainingBookSec() {
        if (!activeTrack) return 0;
        const curDur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
        let rem = Math.max(0, curDur - (audio.currentTime || 0));
        const idx = sortedTracks.findIndex(t => Number(t.chapter_index) === Number(activeTrack.chapter_index));
        if (idx >= 0) {
            for (let i = idx + 1; i < sortedTracks.length; i++) {
                rem += Number(sortedTracks[i].duration_sec) || 0;
            }
        }
        return rem / Math.max(0.5, playbackRate);
    }

    function updateTimeDisplays() {
        if (!activeTrack || isSeekingScrubber) return;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
        const cur = Math.max(0, Number(audio.currentTime) || 0);
        const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;

        const barCur = document.getElementById('ab-bar-cur');
        const barRem = document.getElementById('ab-bar-rem');
        const barRange = document.getElementById('ab-bar-range');
        if (barCur) barCur.textContent = formatAudioTime(cur);
        if (barRem) barRem.textContent = `-${formatAudioTime(Math.max(0, dur - cur))}`;
        if (barRange) barRange.value = String(pct.toFixed(2));

        const fullCur = document.getElementById('ab-full-cur');
        const fullRem = document.getElementById('ab-full-rem');
        const fullRange = document.getElementById('ab-full-range');
        const fullBookRem = document.getElementById('ab-full-book-rem');
        if (fullCur) fullCur.textContent = formatAudioTime(cur);
        if (fullRem) fullRem.textContent = `-${formatAudioTime(Math.max(0, dur - cur))}`;
        if (fullRange) fullRange.value = String(pct.toFixed(2));
        if (fullBookRem) {
            const remBook = computeRemainingBookSec();
            fullBookRem.textContent = remBook > 60 ? `Noch ${formatDurationHuman(remBook)} im Buch` : 'Fast am Ende';
        }
    }

    /* ---------- Audio-Element-Events ---------- */
    audio.addEventListener('timeupdate', () => {
        if (isDestroyed) return;
        noteListenTick();
        updateTimeDisplays();
        updateSentenceFromAudioTime(audio.currentTime || 0, false);
        pushProgress(false);
        syncMediaSession(false);
    });

    audio.addEventListener('play', () => {
        if (isDestroyed) return;
        renderPlayerUi();
        syncMediaSession(true);
    });

    audio.addEventListener('pause', () => {
        if (isDestroyed) return;
        renderPlayerUi();
        syncMediaSession(true);
    });

    audio.addEventListener('ended', async () => {
        if (isDestroyed || !activeTrack) return;
        flushListeningSession();
        if (isSleepAtChapterEnd && isSleepAtChapterEnd()) {
            if (onConsumeSleepAtChapterEnd) onConsumeSleepAtChapterEnd();
            toast('Kapitelende erreicht · Gute Nacht.');
            renderPlayerUi();
            syncMediaSession(true);
            return;
        }
        const nextTrack = getAdjacentTrack(activeTrack.chapter_index, 1);
        if (nextTrack) {
            autoFollow = true;
            if (viewMode === 'readalong') {
                await loadChapter(Number(nextTrack.chapter_index), 0, false);
                ensureDomMapForCurrentChapter();
            }
            await loadTrack(nextTrack, 0, true);
            pushProgress(true);
        } else {
            pushProgress(true);
            toast('Hörbuch beendet.');
            if (viewMode === 'fullscreen') {
                await switchToText();
            }
            if (onReachedBookEnd) onReachedBookEnd();
        }
    });

    /* ---------- UI-Rendering (Kompakte Leiste + Vollbild-Player) ---------- */
    function renderPlayerUi() {
        const barSlot = document.getElementById('r-audio-bar-slot');
        const fullSlot = document.getElementById('r-audio-full-slot');
        if (!barSlot || !fullSlot) return;

        const headBtn = document.getElementById('r-audio-btn');
        if (headBtn) {
            headBtn.classList.toggle('is-active', viewMode !== 'hidden' && !audio.paused);
        }

        if (viewMode === 'hidden' || !activeTrack) {
            barSlot.innerHTML = '';
            fullSlot.innerHTML = '';
            return;
        }

        const playing = !audio.paused && !audio.ended;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
        const cur = Math.max(0, Number(audio.currentTime) || 0);
        const pct = dur > 0 ? Math.min(100, (cur / dur) * 100) : 0;
        const chTitle = activeTrack.chapter_title || chapters[activeTrack.chapter_index]?.title || '';
        const isExact = activeSyncData?.mode === 'srt';
        const sleepTxt = getSleepLabel ? getSleepLabel() : '';

        if (viewMode === 'readalong') {
            fullSlot.innerHTML = '';
            barSlot.innerHTML = `
                <div class="audio-mini-bar" id="r-audio-mini-bar">
                    <div class="audio-mini-scrub-row">
                        <span class="audio-time" id="ab-bar-cur">${formatAudioTime(cur)}</span>
                        <input type="range" class="audio-range" id="ab-bar-range" min="0" max="100" step="0.1" value="${pct.toFixed(2)}" aria-label="Hörbuch-Position">
                        <span class="audio-time" id="ab-bar-rem">-${formatAudioTime(Math.max(0, dur - cur))}</span>
                    </div>
                    <div class="audio-mini-controls">
                        <div class="audio-mini-meta">
                            <span class="audio-sync-dot ${isExact ? 'is-exact' : ''}" title="${isExact ? 'Satzgenau synchronisiert (.srt)' : 'Geschätzte Synchronisation'}"></span>
                            <span class="audio-mini-ch">${esc(chTitle)}</span>
                        </div>
                        <div class="audio-mini-btns">
                            <button class="audio-ctl-btn" id="ab-bar-prev" type="button" title="Vorheriges Kapitel">⏮</button>
                            <button class="audio-ctl-btn" id="ab-bar-back15" type="button" title="15 Sekunden zurück">↺15</button>
                            <button class="audio-play-btn" id="ab-bar-play" type="button" title="${playing ? 'Pause' : 'Abspielen'}">${playing ? '⏸' : '▶'}</button>
                            <button class="audio-ctl-btn" id="ab-bar-fwd15" type="button" title="15 Sekunden vor">15↻</button>
                            <button class="audio-ctl-btn" id="ab-bar-next" type="button" title="Nächstes Kapitel">⏭</button>
                        </div>
                        <div class="audio-mini-right">
                            <button class="audio-pill-btn" id="ab-bar-speed" type="button" title="Wiedergabegeschwindigkeit">${playbackRate}×</button>
                            <button class="audio-pill-btn" id="ab-bar-expand" type="button" title="Vollbild-Hörbuchplayer">⤢ Player</button>
                            <button class="audio-ctl-btn" id="ab-bar-close" type="button" title="Vorlesen beenden">✕</button>
                        </div>
                    </div>
                </div>
            `;

            barSlot.querySelector('#ab-bar-play').onclick = togglePlay;
            barSlot.querySelector('#ab-bar-back15').onclick = () => skipBy(-15);
            barSlot.querySelector('#ab-bar-fwd15').onclick = () => skipBy(15);
            barSlot.querySelector('#ab-bar-prev').onclick = () => goChapter(-1);
            barSlot.querySelector('#ab-bar-next').onclick = () => goChapter(1);
            barSlot.querySelector('#ab-bar-speed').onclick = cycleSpeed;
            barSlot.querySelector('#ab-bar-expand').onclick = switchToFullscreen;
            barSlot.querySelector('#ab-bar-close').onclick = stopAndHide;

            const rangeEl = barSlot.querySelector('#ab-bar-range');
            rangeEl.addEventListener('pointerdown', () => { isSeekingScrubber = true; });
            rangeEl.addEventListener('input', () => {
                const d = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
                const t = (parseFloat(rangeEl.value) / 100) * d;
                const curEl = document.getElementById('ab-bar-cur');
                const remEl = document.getElementById('ab-bar-rem');
                if (curEl) curEl.textContent = formatAudioTime(t);
                if (remEl) remEl.textContent = `-${formatAudioTime(Math.max(0, d - t))}`;
            });
            rangeEl.addEventListener('change', () => {
                isSeekingScrubber = false;
                const d = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
                seekTo((parseFloat(rangeEl.value) / 100) * d);
            });
            return;
        }

        // Dedizierter Vollbild-Hörbuch-Player
        barSlot.innerHTML = '';
        const remBookSec = computeRemainingBookSec();
        fullSlot.innerHTML = `
            <div class="audio-full-overlay" id="r-audio-full">
                <header class="audio-full-top">
                    <div class="reader-chrome-actions">
                        <button class="reader-icon-btn" id="ab-full-back" type="button">← Bibliothek</button>
                        <button class="reader-icon-btn" id="ab-full-toc" type="button">☰ Kapitel</button>
                    </div>
                    <div class="reader-chrome-actions">
                        <button class="reader-icon-btn" id="ab-full-ambient" type="button" title="Klangwelten & Einschlaftimer">☁${sleepTxt ? ` ${esc(sleepTxt)}` : ''}</button>
                        <button class="btn btn-primary btn-sm" id="ab-full-to-text" type="button">📖 Zum Text</button>
                    </div>
                </header>

                <div class="audio-full-body">
                    <div class="audio-full-cover-wrap">
                        <div class="book-3d audio-full-cover">
                            <div class="book-cover-frame">
                                <img src="${esc(book.cover_url)}" alt="${esc(book.title)}">
                            </div>
                        </div>
                    </div>

                    <div class="audio-full-info">
                        <div class="audio-full-eyebrow">
                            <span class="audio-sync-dot ${isExact ? 'is-exact' : ''}"></span>
                            <span>${isExact ? 'Satzgenau synchronisiert' : 'Hörbuch'} · Kap. ${sortedTracks.findIndex(t => Number(t.chapter_index) === Number(activeTrack.chapter_index)) + 1} von ${sortedTracks.length}</span>
                        </div>
                        <h1 class="audio-full-title">${esc(book.title)}</h1>
                        <p class="audio-full-author">${esc(book.author || '')}</p>
                        <p class="audio-full-chapter">${esc(chTitle)}</p>
                    </div>

                    ${showSubtitleInFull ? `
                        <div class="audio-full-subtitle-box" id="ab-full-subtitle-box" title="Tippen zum Ausblenden">
                            <span id="ab-full-subtitle">${esc(activeSentenceRange?.cueText || '')}</span>
                        </div>
                    ` : ''}
                </div>

                <div class="audio-full-controls-wrap">
                    <div class="audio-full-scrub">
                        <input type="range" class="audio-range audio-range-lg" id="ab-full-range" min="0" max="100" step="0.1" value="${pct.toFixed(2)}" aria-label="Kapitel-Position">
                        <div class="audio-full-times">
                            <span id="ab-full-cur">${formatAudioTime(cur)}</span>
                            <span id="ab-full-book-rem">${remBookSec > 60 ? `Noch ${formatDurationHuman(remBookSec)} im Buch` : 'Fast am Ende'}</span>
                            <span id="ab-full-rem">-${formatAudioTime(Math.max(0, dur - cur))}</span>
                        </div>
                    </div>

                    <div class="audio-full-transport">
                        <button class="audio-full-btn" id="ab-full-prev" type="button" title="Vorheriges Kapitel">⏮</button>
                        <button class="audio-full-btn audio-full-skip" id="ab-full-back15" type="button" title="15 Sekunden zurück">↺ 15s</button>
                        <button class="audio-full-play" id="ab-full-play" type="button" title="${playing ? 'Pause' : 'Abspielen'}">${playing ? '⏸' : '▶'}</button>
                        <button class="audio-full-btn audio-full-skip" id="ab-full-fwd30" type="button" title="30 Sekunden vor">30s ↻</button>
                        <button class="audio-full-btn" id="ab-full-next" type="button" title="Nächstes Kapitel">⏭</button>
                    </div>

                    <div class="audio-full-footer-pills">
                        <button class="audio-pill-btn" id="ab-full-speed" type="button">Tempo ${playbackRate}×</button>
                        <button class="audio-pill-btn" id="ab-full-sleep" type="button">☾ ${sleepTxt || 'Timer'}</button>
                        <button class="audio-pill-btn ${showSubtitleInFull ? 'active' : ''}" id="ab-full-sub-toggle" type="button">Untertitel ${showSubtitleInFull ? 'an' : 'aus'}</button>
                    </div>
                </div>
            </div>
        `;

        fullSlot.querySelector('#ab-full-back').onclick = () => {
            flushListeningSession();
            pushProgress(true);
            if (onBackToLibrary) onBackToLibrary();
        };
        fullSlot.querySelector('#ab-full-toc').onclick = () => { if (onOpenDrawer) onOpenDrawer(); };
        fullSlot.querySelector('#ab-full-ambient').onclick = () => { if (onOpenAmbient) onOpenAmbient(); };
        fullSlot.querySelector('#ab-full-sleep').onclick = () => { if (onOpenAmbient) onOpenAmbient(); };
        fullSlot.querySelector('#ab-full-to-text').onclick = switchToText;
        fullSlot.querySelector('#ab-full-play').onclick = togglePlay;
        fullSlot.querySelector('#ab-full-back15').onclick = () => skipBy(-15);
        fullSlot.querySelector('#ab-full-fwd30').onclick = () => skipBy(30);
        fullSlot.querySelector('#ab-full-prev').onclick = () => goChapter(-1);
        fullSlot.querySelector('#ab-full-next').onclick = () => goChapter(1);
        fullSlot.querySelector('#ab-full-speed').onclick = cycleSpeed;
        fullSlot.querySelector('#ab-full-sub-toggle').onclick = () => {
            showSubtitleInFull = !showSubtitleInFull;
            renderPlayerUi();
        };

        const fullRange = fullSlot.querySelector('#ab-full-range');
        fullRange.addEventListener('pointerdown', () => { isSeekingScrubber = true; });
        fullRange.addEventListener('input', () => {
            const d = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
            const t = (parseFloat(fullRange.value) / 100) * d;
            const curEl = document.getElementById('ab-full-cur');
            const remEl = document.getElementById('ab-full-rem');
            if (curEl) curEl.textContent = formatAudioTime(t);
            if (remEl) remEl.textContent = `-${formatAudioTime(Math.max(0, d - t))}`;
        });
        fullRange.addEventListener('change', () => {
            isSeekingScrubber = false;
            const d = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (activeTrack.duration_sec || 0);
            seekTo((parseFloat(fullRange.value) / 100) * d);
        });
    }

    function destroy() {
        isDestroyed = true;
        userPaused = true;
        loadSeq++;
        clearTimeout(fadeTimer);
        audio.pause();
        flushListeningSession();
        if (currentRevokeUrl) {
            currentRevokeUrl();
            currentRevokeUrl = null;
        }
        audio.removeAttribute('src');
        try { audio.load(); } catch { /* ignore */ }
        clearSentenceOverlay();
        window.__booklyAudioCommand = null;
        if (activeAudiobookController === apiHandle) {
            activeAudiobookController = null;
        }
        if (window.BooklyAndroid?.setAudioPlaybackState) {
            try {
                window.BooklyAndroid.setAudioPlaybackState(JSON.stringify({ active: false, playing: false }));
            } catch { /* ignore */ }
        }
        if ('mediaSession' in navigator) {
            try { navigator.mediaSession.playbackState = 'none'; } catch { /* ignore */ }
        }
    }

    const apiHandle = {
        hasTracks: () => sortedTracks.length > 0,
        getTrackForChapter,
        getViewMode: () => viewMode,
        isPlaying: () => !audio.paused && !audio.ended,
        getCurrentAudioState: () => ({
            chapter_index: activeTrack ? Number(activeTrack.chapter_index) : null,
            audio_time_sec: activeTrack ? Number((audio.currentTime || 0).toFixed(2)) : 0,
            last_mode: viewMode !== 'hidden' ? 'listen' : 'read',
        }),
        startFromPosition,
        switchToFullscreen,
        switchToText,
        stopAndHide,
        play,
        pause,
        togglePlay,
        skipBy,
        seekTo,
        fadeOutAndPause,
        onUserManualPageTurn,
        onChapterChangedExternally,
        onLayoutChanged,
        refreshSleepDisplay: () => { if (viewMode === 'fullscreen') renderPlayerUi(); },
        flushListeningSession,
        destroy,
    };

    activeAudiobookController = apiHandle;
    return apiHandle;
}
