// Bookly – Authentische Natur-Klangwelten (Dual-Deck Equal-Power Crossfade Engine),
// Papierrascheln, Haptik & Wake Lock

import { apiUrl } from './api.js';

export const AMBIENT_PRESETS = [
    { key: 'off', label: 'Stille', icon: '○', file: null },
    { key: 'rain', label: 'Regen', icon: '🌧', file: '/assets/audio/rain.mp3' },
    { key: 'fireplace', label: 'Kamin', icon: '🔥', file: '/assets/audio/fireplace.mp3' },
    { key: 'forest', label: 'Wald & Wind', icon: '🌲', file: '/assets/audio/forest.mp3' },
    { key: 'ocean', label: 'Meer', icon: '🌊', file: '/assets/audio/ocean.mp3' },
    { key: 'train', label: 'Nachtzug', icon: '🚂', file: '/assets/audio/train.mp3' },
    { key: 'night', label: 'Sommernacht', icon: '☾', file: '/assets/audio/night.mp3' },
];

// Kompatibilitäts-Mapping für ältere gespeicherte Preset-Namen
const LEGACY_MAP = { wind: 'forest', brown: 'ocean' };

let audioCtx = null;
let masterGain = null;
let activeSources = [];
let loopTimer = null;
let currentPreset = 'off';
let currentVolume = 0.35;
let playGeneration = 0;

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

export function stopAmbient(fadeMs = 450) {
    playGeneration++;
    if (loopTimer) {
        clearTimeout(loopTimer);
        loopTimer = null;
    }

    const sourcesToStop = activeSources;
    activeSources = [];
    currentPreset = 'off';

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
}

/**
 * Startet eine authentische Naturaufnahme mit bruchlosem 4-Sekunden-Equal-Power-Crossfade.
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

    stopAmbient(220);
    const myGen = ++playGeneration;
    const ctx = ensureAudioContext();
    if (!ctx) return;

    currentPreset = resolvedKey;

    let buffer;
    try {
        buffer = await loadPresetBuffer(ctx, presetObj);
    } catch {
        if (myGen === playGeneration) currentPreset = 'off';
        return;
    }
    if (myGen !== playGeneration) return;

    const master = ctx.createGain();
    master.gain.setValueAtTime(0.0001, ctx.currentTime);
    master.gain.linearRampToValueAtTime(currentVolume * 0.55, ctx.currentTime + 1.1);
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
        masterGain.gain.setTargetAtTime(currentVolume * 0.55, audioCtx.currentTime, 0.08);
    }
}

export function getAmbientState() {
    return { preset: currentPreset, volume: currentVolume };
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
