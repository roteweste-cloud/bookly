// Bookly – Authentische Natur-Klangwelten (Dual-Deck Equal-Power Crossfade Engine),
// Papierrascheln, Haptik & Wake Lock

import { apiUrl } from './api.js';

export const AMBIENT_GROUPS = [
    { key: 'places', label: 'Leseorte' },
    { key: 'nature', label: 'Natur & Draußen' },
];

export const AMBIENT_PRESETS = [
    { key: 'off', label: 'Stille', icon: '○', file: null, group: null, hint: 'Kein Hintergrundgeräusch', gain: 1.0 },
    // Leseorte (2 × 3)
    { key: 'library', label: 'Bibliothek', icon: '📖', file: '/assets/audio/library.mp3', group: 'places', hint: 'Ruhiger Lesesaal & leises Blättern', gain: 1.05 },
    { key: 'cafe', label: 'Café', icon: '☕', file: '/assets/audio/cafe.mp3', group: 'places', hint: 'Gemütliches Kaffeehaus im Hintergrund', gain: 0.85 },
    { key: 'fireplace', label: 'Kamin', icon: '🔥', file: '/assets/audio/fireplace.mp3', group: 'places', hint: 'Warmes, knisterndes Kaminfeuer', gain: 1.0 },
    { key: 'rain_window', label: 'Am Fenster', icon: '🪟', file: '/assets/audio/rain-window.mp3', group: 'places', hint: 'Sanfter Regen gegen die Fensterscheibe', gain: 0.95 },
    { key: 'train', label: 'Nachtzug', icon: '🚂', file: '/assets/audio/train.mp3', group: 'places', hint: 'Ruhiges, gleichmäßiges Gleisrollen', gain: 0.95 },
    { key: 'cat', label: 'Katze', icon: '🐈', file: '/assets/audio/cat.mp3', group: 'places', hint: 'Leises Katzenschnurren im Lesesessel', gain: 1.05 },
    // Natur & Draußen (3 × 3)
    { key: 'park', label: 'Im Park', icon: '🌳', file: '/assets/audio/park.mp3', group: 'nature', hint: 'Parkbank & sanftes Vogelgezwitscher', gain: 0.95 },
    { key: 'woodland', label: 'Waldbach', icon: '🌿', file: '/assets/audio/woodland.mp3', group: 'nature', hint: 'Waldlichtung mit sanftem Bach & Amseln', gain: 0.95 },
    { key: 'forest', label: 'Wald & Wind', icon: '🌲', file: '/assets/audio/forest.mp3', group: 'nature', hint: 'Sanftes Blätterrauschen im Wind', gain: 1.0 },
    { key: 'river', label: 'Flussufer', icon: '💧', file: '/assets/audio/river.mp3', group: 'nature', hint: 'Ruhiges Fließen beim Lesen am Wasser', gain: 0.9 },
    { key: 'rain_leaves', label: 'Gartenregen', icon: '🍃', file: '/assets/audio/rain-leaves.mp3', group: 'nature', hint: 'Leichter Regen auf Blättern & Veranda', gain: 0.95 },
    { key: 'rain', label: 'Regen', icon: '🌧', file: '/assets/audio/rain.mp3', group: 'nature', hint: 'Sanfter Regen im Freien', gain: 1.0 },
    { key: 'ocean', label: 'Meer', icon: '🌊', file: '/assets/audio/ocean.mp3', group: 'nature', hint: 'Ruhiges Meeresrauschen', gain: 1.0 },
    { key: 'evening_village', label: 'Abenddorf', icon: '🏡', file: '/assets/audio/evening-village.mp3', group: 'nature', hint: 'Ruhiger Sommerabend auf dem Balkon', gain: 0.95 },
    { key: 'night', label: 'Sommernacht', icon: '☾', file: '/assets/audio/night.mp3', group: 'nature', hint: 'Sanftes Grillenzirpen in der Nacht', gain: 1.0 },
];

// Kompatibilitäts-Mapping für ältere gespeicherte Preset-Namen
const LEGACY_MAP = { wind: 'forest', brown: 'ocean' };

let audioCtx = null;
let masterGain = null;
let activeSources = [];
let loopTimer = null;
let currentPreset = 'off';
let loadingPreset = null;
let currentPresetGain = 1.0;
let currentVolume = 0.35;
let playGeneration = 0;

const stateListeners = new Set();

function notifyState() {
    const state = getAmbientState();
    stateListeners.forEach((fn) => {
        try { fn(state); } catch { /* ignore */ }
    });
}

export function onAmbientStateChange(listener) {
    stateListeners.add(listener);
    return () => stateListeners.delete(listener);
}

export function getAmbientPreset(key) {
    const resolved = LEGACY_MAP[key] || key;
    return AMBIENT_PRESETS.find((p) => p.key === resolved) || AMBIENT_PRESETS[0];
}

const decodedBufferCache = new Map(); // presetKey -> AudioBuffer
const CROSSFADE_SEC = 4.0;

function ensureAudioContext() {
    if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
    }
    return audioCtx;
}

async function loadPresetBuffer(ctx, presetObj) {
    if (decodedBufferCache.has(presetObj.key)) {
        return decodedBufferCache.get(presetObj.key);
    }
    const res = await fetch(apiUrl(presetObj.file));
    if (!res.ok) throw new Error('Audio konnte nicht geladen werden.');
    const arr = await res.arrayBuffer();
    const buf = await ctx.decodeAudioData(arr);
    decodedBufferCache.set(presetObj.key, buf);
    return buf;
}

export function stopAmbient(fadeMs = 450, silent = false) {
    playGeneration++;
    if (loopTimer) {
        clearTimeout(loopTimer);
        loopTimer = null;
    }

    const sourcesToStop = activeSources;
    activeSources = [];
    currentPreset = 'off';
    loadingPreset = null;
    currentPresetGain = 1.0;

    if (masterGain && audioCtx) {
        const now = audioCtx.currentTime;
        const g = masterGain;
        masterGain = null;
        const fadeSec = Math.max(0.08, fadeMs / 1000);
        try {
            g.gain.cancelScheduledValues(now);
            g.gain.setValueAtTime(Math.max(0.0001, g.gain.value), now);
            g.gain.linearRampToValueAtTime(0.0001, now + fadeSec);
        } catch { /* ignore */ }
        setTimeout(() => {
            sourcesToStop.forEach(({ src, gain }) => {
                try { src.stop(); } catch { /* ignore */ }
                try { src.disconnect(); } catch { /* ignore */ }
                try { gain.disconnect(); } catch { /* ignore */ }
            });
            try { g.disconnect(); } catch { /* ignore */ }
        }, fadeMs + 100);
    } else {
        sourcesToStop.forEach(({ src, gain }) => {
            try { src.stop(); } catch { /* ignore */ }
            try { src.disconnect(); } catch { /* ignore */ }
            try { gain.disconnect(); } catch { /* ignore */ }
        });
    }
    if (!silent) notifyState();
}

/**
 * Startet eine authentische Natur- oder Leseort-Aufnahme mit bruchlosem 4-Sekunden-Equal-Power-Crossfade.
 */
export async function startAmbient(preset, volume = currentVolume) {
    const resolvedKey = LEGACY_MAP[preset] || preset;
    currentVolume = Math.max(0.02, Math.min(1, Number(volume) || 0.35));
    if (!resolvedKey || resolvedKey === 'off') {
        stopAmbient(350);
        return;
    }

    const presetObj = AMBIENT_PRESETS.find(p => p.key === resolvedKey && p.file);
    if (!presetObj) {
        stopAmbient(250);
        return;
    }

    stopAmbient(220, true);
    const myGen = ++playGeneration;
    const ctx = ensureAudioContext();
    if (!ctx) {
        notifyState();
        return;
    }

    currentPreset = resolvedKey;
    currentPresetGain = Number(presetObj.gain) || 1.0;
    loadingPreset = decodedBufferCache.has(resolvedKey) ? null : resolvedKey;
    notifyState();

    let buffer;
    try {
        buffer = await loadPresetBuffer(ctx, presetObj);
    } catch {
        if (myGen === playGeneration) {
            currentPreset = 'off';
            loadingPreset = null;
            currentPresetGain = 1.0;
            notifyState();
        }
        return;
    }
    if (myGen !== playGeneration) return;

    loadingPreset = null;
    notifyState();

    const master = ctx.createGain();
    const targetGain = Math.min(0.85, currentVolume * 0.55 * currentPresetGain);
    master.gain.setValueAtTime(0.0001, ctx.currentTime);
    master.gain.linearRampToValueAtTime(targetGain, ctx.currentTime + 1.1);
    master.connect(ctx.destination);
    masterGain = master;

    const duration = buffer.duration;
    const fadeSec = Math.min(CROSSFADE_SEC, Math.max(1.2, duration * 0.18));
    const stepSec = Math.max(2.0, duration - fadeSec);

    const scheduleDeck = (startTime, isFirst) => {
        if (myGen !== playGeneration || !masterGain) return;

        const src = ctx.createBufferSource();
        src.buffer = buffer;

        const deckGain = ctx.createGain();
        if (isFirst) {
            deckGain.gain.setValueAtTime(1.0, startTime);
        } else {
            // Weiches Equal-Power-Einblenden über fadeSec
            deckGain.gain.setValueAtTime(0.0001, startTime);
            deckGain.gain.linearRampToValueAtTime(1.0, startTime + fadeSec);
        }

        // Weiches Ausblenden am Ende dieses Decks
        const fadeOutStart = startTime + duration - fadeSec;
        deckGain.gain.setValueAtTime(1.0, fadeOutStart);
        deckGain.gain.linearRampToValueAtTime(0.0001, startTime + duration);

        src.connect(deckGain);
        deckGain.connect(masterGain);

        const entry = { src, gain: deckGain };
        activeSources.push(entry);

        src.onended = () => {
            try { src.disconnect(); } catch { /* ignore */ }
            try { deckGain.disconnect(); } catch { /* ignore */ }
            activeSources = activeSources.filter(x => x !== entry);
        };

        src.start(startTime);
        src.stop(startTime + duration + 0.05);

        // Nächstes Deck rechtzeitig vor dem Übergang planen
        const nextStart = startTime + stepSec;
        const msUntilSchedule = Math.max(500, (nextStart - ctx.currentTime - 1.5) * 1000);
        loopTimer = setTimeout(() => {
            scheduleDeck(nextStart, false);
        }, msUntilSchedule);
    };

    scheduleDeck(ctx.currentTime + 0.04, true);
}

export function setAmbientVolume(volume) {
    currentVolume = Math.max(0.02, Math.min(1, Number(volume) || 0.35));
    if (masterGain && audioCtx) {
        const targetGain = Math.min(0.85, currentVolume * 0.55 * currentPresetGain);
        masterGain.gain.setTargetAtTime(targetGain, audioCtx.currentTime, 0.08);
    }
}

export function getAmbientState() {
    return { preset: currentPreset, loading: loadingPreset, volume: currentVolume };
}

/**
 * Flüsterleises Papier-Rascheln beim Umblättern (#7, opt-in)
 */
export function playPageTurnSound() {
    try {
        const ctx = ensureAudioContext();
        if (!ctx) return;
        const length = Math.floor(ctx.sampleRate * 0.08);
        const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
        const out = buffer.getChannelData(0);
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < length; i++) {
            const w = Math.random() * 2 - 1;
            b0 = 0.997 * b0 + w * 0.029;
            b1 = 0.985 * b1 + w * 0.032;
            b2 = 0.950 * b2 + w * 0.048;
            out[i] = (b0 + b1 + b2 + w * 0.018) * 1.4;
        }
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1800;
        bp.Q.value = 1.2;
        const g = ctx.createGain();
        const now = ctx.currentTime;
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.055, now + 0.018);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
        src.connect(bp);
        bp.connect(g);
        g.connect(ctx.destination);
        src.start(now);
    } catch { /* silent */ }
}

/**
 * Mikro-Haptik beim Blättern / Lesezeichen (#7, #18)
 */
export function triggerHaptic(strength = 0) {
    try {
        if (window.BooklyAndroid?.hapticTick) {
            window.BooklyAndroid.hapticTick(strength);
            return;
        }
        navigator.vibrate?.(strength > 0 ? 16 : 7);
    } catch { /* silent */ }
}

/* ---------- Screen Wake Lock + Android KeepScreenOn (#18) ---------- */
let wakeLockSentinel = null;

export async function setScreenKeepAwake(enabled) {
    try {
        window.BooklyAndroid?.setKeepScreenOn?.(Boolean(enabled));
    } catch { /* silent */ }

    if (!('wakeLock' in navigator)) return;
    if (enabled) {
        if (wakeLockSentinel) return;
        try {
            wakeLockSentinel = await navigator.wakeLock.request('screen');
            wakeLockSentinel.addEventListener('release', () => { wakeLockSentinel = null; });
        } catch { /* silent */ }
    } else if (wakeLockSentinel) {
        try { await wakeLockSentinel.release(); } catch { /* ignore */ }
        wakeLockSentinel = null;
    }
}
