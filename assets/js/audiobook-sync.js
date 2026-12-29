// Bookly – Bidirektionale Text↔Audio-Synchronisation (SRT-satzgenau + Pausengewichtete Schätzung)
// sowie clientseitiges Audio/SRT-Paaren & intelligentes Kapitel-Matching

import { collectTextNodes } from './highlights.js';

/**
 * Baut aus einem Kapitel-DOM (oder rohem fullText) das exakte Mapping zwischen
 * normalisiertem Plaintext (identisch zu PHP HtmlSanitizer::extractPlainText)
 * und den rohen DOM-Zeichen-Offsets, inklusive Satzgrenzen & Pausengewichten.
 */
export function buildDomTextMap(rootOrText) {
    const fullText = typeof rootOrText === 'string'
        ? rootOrText
        : collectTextNodes(rootOrText).fullText;

    let norm = '';
    const normToRawStart = [];
    const normToRawEnd = [];
    let i = 0;
    const len = fullText.length;

    while (i < len && /\s/.test(fullText[i])) i++;
    while (i < len) {
        if (/\s/.test(fullText[i])) {
            const wsStart = i;
            while (i < len && /\s/.test(fullText[i])) i++;
            if (i < len) {
                norm += ' ';
                normToRawStart.push(wsStart);
                normToRawEnd.push(i);
            }
        } else {
            norm += fullText[i];
            normToRawStart.push(i);
            normToRawEnd.push(i + 1);
            i++;
        }
    }

    // Satzgrenzen & kumulative Pausengewichte für Schätzungs-Fallback (ohne .srt)
    const sentences = splitIntoSentences(fullText);
    let totalWeight = 0;
    for (const s of sentences) {
        s.wStart = totalWeight;
        const w = estimateSentenceWeight(s.text, s.isBreakAfter);
        totalWeight += w;
        s.wEnd = totalWeight;
    }

    return {
        fullText,
        norm,
        normLen: norm.length,
        normToRawStart,
        normToRawEnd,
        sentences,
        totalWeight: Math.max(1, totalWeight),
    };
}

function estimateSentenceWeight(text, isBreakAfter) {
    const len = text.length;
    const commas = (text.match(/[,;:–—]/g) || []).length;
    const ends = (text.match(/[.!?…]/g) || []).length;
    return Math.max(4, len + commas * 5 + ends * 12 + (isBreakAfter ? 22 : 0));
}

/**
 * Zerlegt den Kapitel-Rohtext in Sätze mit [start, end) im Rohtext.
 */
export function splitIntoSentences(fullText) {
    const sentences = [];
    const len = fullText.length;
    let start = 0;

    const pushSlice = (s, e, isBreakAfter) => {
        while (s < e && /\s/.test(fullText[s])) s++;
        while (e > s && /\s/.test(fullText[e - 1])) e--;
        if (e > s) {
            sentences.push({
                start: s,
                end: e,
                text: fullText.slice(s, e),
                isBreakAfter: Boolean(isBreakAfter),
                wStart: 0,
                wEnd: 0,
            });
        }
    };

    for (let i = 0; i < len; i++) {
        const ch = fullText[i];
        // Harter Absatzumbruch
        if (ch === '\n') {
            pushSlice(start, i, true);
            while (i + 1 < len && /\s/.test(fullText[i + 1])) i++;
            start = i + 1;
            continue;
        }
        // Satzende (. ! ? …) gefolgt von optionalen Anführungszeichen und Whitespace
        if (ch === '.' || ch === '!' || ch === '?' || ch === '…') {
            let endPos = i + 1;
            while (endPos < len && /[»«"'“”„‘’)\]]/.test(fullText[endPos])) {
                endPos++;
            }
            if (endPos >= len || /\s/.test(fullText[endPos])) {
                // Häufige deutsche Abkürzungen nicht als Satzende werten
                const before = fullText.slice(Math.max(start, i - 6), i + 1).toLowerCase();
                if (!/(?:\b(?:z\.|b\.|d\.|h\.|u\.|a\.|s\.|nr\.|dr\.|mr\.|ms\.|st\.|ca\.|bzw\.|usw\.|vgl\.|abs\.|kap\.))$/.test(before)) {
                    const isBreak = endPos < len && fullText[endPos] === '\n';
                    pushSlice(start, endPos, isBreak);
                    start = endPos;
                    i = endPos - 1;
                }
            }
        }
    }
    if (start < len) {
        pushSlice(start, len, true);
    }
    return sentences;
}

/**
 * Erweitert einen beliebigen Zeichen-Offset im Rohtext auf den zugehörigen Satz.
 */
export function expandOffsetToSentence(domMap, rawOffset) {
    if (!domMap || domMap.sentences.length === 0) {
        return { start: Math.max(0, rawOffset), end: Math.max(0, rawOffset), text: '' };
    }
    const list = domMap.sentences;
    let lo = 0;
    let hi = list.length - 1;
    let best = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].start <= rawOffset) {
            best = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    const s = list[best];
    return { start: s.start, end: s.end, text: s.text };
}

/**
 * Wandelt einen Rohtext-DOM-Offset in den entsprechenden normalisierten Offset um.
 */
export function rawOffsetToNormOffset(domMap, rawOffset) {
    const arr = domMap?.normToRawStart;
    if (!arr || arr.length === 0) return 0;
    let lo = 0;
    let hi = arr.length - 1;
    let best = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (arr[mid] <= rawOffset) {
            best = mid;
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return best;
}

/**
 * Wandelt einen normalisierten Bereich [cs, ce) zurück in den exakten DOM-Rohtextbereich [rawStart, rawEnd).
 */
export function normRangeToRawRange(domMap, cs, ce) {
    const starts = domMap?.normToRawStart;
    const ends = domMap?.normToRawEnd;
    if (!starts || starts.length === 0) return { start: 0, end: 0 };
    const sIdx = Math.max(0, Math.min(starts.length - 1, cs));
    const eIdx = Math.max(sIdx, Math.min(ends.length - 1, Math.max(sIdx, ce - 1)));
    return {
        start: starts[sIdx],
        end: ends[eIdx],
    };
}

/**
 * Text → Audio: Berechnet zu einem DOM-Zeichen-Offset die exakte Audio-Startzeit in Sekunden
 * (mit SRT-Cues satzgenau, sonst über pausengewichtete Satz-Schätzung).
 */
export function charOffsetToAudioTime(domMap, syncData, durationSec, rawOffset) {
    const safeDur = Math.max(0, Number(durationSec) || Number(syncData?.duration_sec) || 0);
    const cues = Array.isArray(syncData?.cues) ? syncData.cues : [];

    if (syncData?.mode === 'srt' && cues.length > 0 && domMap && domMap.normLen > 0) {
        const normOff = rawOffsetToNormOffset(domMap, Math.max(0, rawOffset));
        // Binärsuche nach dem Cue, der normOff enthält (oder direkt davor liegt)
        let lo = 0;
        let hi = cues.length - 1;
        let best = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (cues[mid].cs <= normOff) {
                best = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        // Falls normOff schon hinter dem Ende dieses Cues liegt und der nächste Cue nah dran ist, den nächsten wählen
        if (best + 1 < cues.length && normOff >= cues[best].ce && (cues[best + 1].cs - normOff) <= 6) {
            best++;
        }
        const cue = cues[best];
        return {
            timeSec: Math.max(0, cue.s / 1000),
            cueIndex: best,
            exact: true,
            cueText: cue.t || '',
        };
    }

    // Fallback ohne SRT: Satzanfang finden und pausengewichtet auf durationSec abbilden
    if (domMap && domMap.sentences.length > 0 && safeDur > 0) {
        const sent = expandOffsetToSentence(domMap, Math.max(0, rawOffset));
        const match = domMap.sentences.find(s => s.start === sent.start) || domMap.sentences[0];
        const frac = Math.max(0, Math.min(0.995, match.wStart / domMap.totalWeight));
        return {
            timeSec: frac * safeDur,
            cueIndex: -1,
            exact: false,
            cueText: match.text,
        };
    }

    const textLen = Math.max(1, domMap?.fullText?.length || 1);
    const frac = Math.max(0, Math.min(0.995, rawOffset / textLen));
    return {
        timeSec: frac * safeDur,
        cueIndex: -1,
        exact: false,
        cueText: '',
    };
}

/**
 * Audio → Text: Ermittelt zur aktuellen Audiozeit (in Sekunden) den zugehörigen DOM-Satzbereich [start, end).
 */
export function audioTimeToCharRange(domMap, syncData, durationSec, timeSec) {
    const safeTime = Math.max(0, Number(timeSec) || 0);
    const safeDur = Math.max(0.1, Number(durationSec) || Number(syncData?.duration_sec) || 1);
    const cues = Array.isArray(syncData?.cues) ? syncData.cues : [];

    if (syncData?.mode === 'srt' && cues.length > 0 && domMap && domMap.normLen > 0) {
        const ms = Math.round(safeTime * 1000);
        let lo = 0;
        let hi = cues.length - 1;
        let best = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (cues[mid].s <= ms) {
                best = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        const cue = cues[best];
        const raw = normRangeToRawRange(domMap, cue.cs, cue.ce);
        return {
            start: raw.start,
            end: raw.end,
            cueIndex: best,
            cueText: cue.t || '',
            exact: true,
        };
    }

    // Fallback ohne SRT: inverse pausengewichtete Satz-Suche
    if (domMap && domMap.sentences.length > 0) {
        const frac = Math.max(0, Math.min(0.9999, safeTime / safeDur));
        const targetW = frac * domMap.totalWeight;
        const list = domMap.sentences;
        let lo = 0;
        let hi = list.length - 1;
        let best = 0;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (list[mid].wStart <= targetW) {
                best = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        const s = list[best];
        return {
            start: s.start,
            end: s.end,
            cueIndex: best,
            cueText: s.text,
            exact: false,
        };
    }

    return { start: 0, end: 0, cueIndex: -1, cueText: '', exact: false };
}

/**
 * Paart eine FileList/Array aus Audiodateien (.m4a/.mp3/...) und Untertiteln (.srt/.vtt)
 * anhand des Basisnamens und ordnet sie intelligent den Buchkapiteln zu.
 */
export function matchFilesToChaptersClient(fileList, chapters) {
    const audioExts = new Set(['m4a', 'mp3', 'ogg', 'opus', 'wav', 'aac', 'webm']);
    const srtExts = new Set(['srt', 'vtt']);

    const audios = [];
    const srts = [];
    const srtByBase = new Map();

    for (const f of Array.from(fileList || [])) {
        const name = f.name || '';
        const dot = name.lastIndexOf('.');
        if (dot < 0) continue;
        const ext = name.slice(dot + 1).toLowerCase();
        const base = name.slice(0, dot).toLowerCase();
        if (audioExts.has(ext)) {
            audios.push({ file: f, name, base, ext });
        } else if (srtExts.has(ext)) {
            srts.push({ file: f, name, base, ext });
            srtByBase.set(base, f);
        }
    }

    audios.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));
    srts.sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true }));

    const normTitle = (s) => {
        const dot = s.lastIndexOf('.');
        const noExt = dot > 0 ? s.slice(0, dot) : s;
        return noExt
            .replace(/^\d+[\s._-]+/, '')
            .toLowerCase()
            .replace(/[–—\-:;,.!?"'„“()]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    };

    const extractNum = (s) => {
        const m = s.match(/\b(?:kapitel|chapter|kap\.?|teil|part)\s*(\d+)\b/i);
        return m ? parseInt(m[1], 10) : null;
    };

    const isFrontmatter = (ch) => {
        const chars = Number(ch.char_count || 0);
        const title = String(ch.title || '').toLowerCase();
        if (chars < 200) return true;
        if (chars < 1800 && /^(cover|titel|titelseite|impressum|copyright|widmung|inhalt|inhaltsverzeichnis|vorbemerkung|buchtitel)/.test(title)) {
            return true;
        }
        return false;
    };

    const assignNames = (items) => {
        const used = new Set();
        const out = new Map();

        for (const it of items) {
            const fNorm = normTitle(it.name);
            const fNum = extractNum(it.name);
            const fTokens = [...new Set(fNorm.split(/\s+/).filter(Boolean))];
            let bestIdx = null;
            let bestScore = 0;

            for (const ch of chapters) {
                const cIdx = Number(ch.index);
                if (used.has(cIdx) || Number(ch.char_count || 0) === 0) continue;
                const cNorm = normTitle(String(ch.title || ''));
                const cNum = extractNum(String(ch.title || ''));
                let score = 0;
                if (fNorm && cNorm) {
                    if (fNorm === cNorm) score = 1.0;
                    else if (cNorm.includes(fNorm) || fNorm.includes(cNorm)) score = 0.88;
                    else {
                        const cTokens = [...new Set(cNorm.split(/\s+/).filter(Boolean))];
                        if (fTokens.length && cTokens.length) {
                            const common = fTokens.filter(t => cTokens.includes(t)).length;
                            score = (2 * common) / (fTokens.length + cTokens.length);
                        }
                    }
                }
                if (fNum !== null && cNum !== null && fNum === cNum) {
                    score = Math.max(score, 0.78) + 0.15;
                }
                if (score > bestScore) {
                    bestScore = score;
                    bestIdx = cIdx;
                }
            }

            if (bestIdx !== null && bestScore >= 0.55) {
                out.set(it.name, bestIdx);
                used.add(bestIdx);
            } else {
                out.set(it.name, null);
            }
        }

        const remaining = chapters
            .filter(ch => !used.has(Number(ch.index)) && !isFrontmatter(ch))
            .map(ch => Number(ch.index));
        let ptr = 0;
        for (const it of items) {
            if (out.get(it.name) !== null) continue;
            if (ptr < remaining.length) {
                out.set(it.name, remaining[ptr]);
                used.add(remaining[ptr]);
                ptr++;
            }
        }
        return out;
    };

    const audioMap = assignNames(audios);
    const pairedSrts = new Set();
    const audioRows = audios.map((a) => {
        const srtFile = srtByBase.get(a.base) || null;
        if (srtFile) pairedSrts.add(srtFile.name);
        return {
            kind: 'audio',
            audioFile: a.file,
            srtFile,
            chapterIndex: audioMap.get(a.name) ?? null,
        };
    });

    // Übrig gebliebene .srt/.vtt-Dateien (für reinen SRT-Nachupload)
    const orphanSrts = srts.filter(s => !pairedSrts.has(s.name));
    const srtMap = assignNames(orphanSrts);
    const srtOnlyRows = orphanSrts.map(s => ({
        kind: 'srt',
        audioFile: null,
        srtFile: s.file,
        chapterIndex: srtMap.get(s.name) ?? null,
    }));

    return [...audioRows, ...srtOnlyRows];
}

export function formatAudioTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${m}:${pad(r)}`;
}

export function formatDurationHuman(sec) {
    const totalMin = Math.max(1, Math.round((Number(sec) || 0) / 60));
    if (totalMin < 60) return `${totalMin} Min.`;
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m > 0 ? `${h} Std. ${m} Min.` : `${h} Std.`;
}
