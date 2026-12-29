// Bookly – Reader-Extras: Buchschnitt, Daumen-Scrubber, Kontext-Brücke, Seiden-Lesezeichen,
// Daumen-Anker, Sitzungs-/WPM-Tracker, Inline-Fußnoten, Bild-Lightbox, Spoilerfreie Suche & Ausklang

import { api, esc, state, toast } from './api.js';
import { navigate } from './app.js';
import { collectTextNodes } from './highlights.js';
import { enqueueOfflineSync } from './offline.js';
import { stopAmbient } from './ambient.js';
import { openFeedbackModal } from './feedback.js';

/* ---------- 1. Persönlicher Lese-Sitzungs- & WPM-Tracker (#3, #24) ---------- */
export function createSessionTracker({ bookId, isShared, initialWpm = 230, onWpmUpdate = null }) {
    let activeStartMs = Date.now();
    let lastActivityMs = Date.now();
    let accumulatedSec = 0;
    let accumulatedWords = 0;
    let currentWpm = Math.max(80, Math.min(600, Number(initialWpm) || 230));
    const startedAtIso = new Date().toISOString().slice(0, 19).replace('T', ' ');

    function notePageTurn(wordsOnPage = 0) {
        const now = Date.now();
        const deltaSec = (now - lastActivityMs) / 1000;
        lastActivityMs = now;
        // Realistische Lesezeit pro Seite: 4 bis 180 Sekunden
        if (deltaSec >= 4 && deltaSec <= 180) {
            accumulatedSec += deltaSec;
            if (wordsOnPage > 10) {
                accumulatedWords += wordsOnPage;
                const instantWpm = Math.round(wordsOnPage / (deltaSec / 60));
                if (instantWpm >= 80 && instantWpm <= 600) {
                    currentWpm = Math.round(currentWpm * 0.8 + instantWpm * 0.2);
                    if (onWpmUpdate) onWpmUpdate(currentWpm);
                }
            }
        }
    }

    function getWpm() {
        return currentWpm;
    }

    async function flush() {
        if (isShared || !state.user) return;
        const now = Date.now();
        const tailSec = (now - lastActivityMs) / 1000;
        if (tailSec >= 4 && tailSec <= 60) {
            accumulatedSec += tailSec;
        }
        const dur = Math.round(accumulatedSec);
        if (dur < 15) return;
        const payload = {
            duration_sec: dur,
            words_read: Math.round(accumulatedWords),
            started_at: startedAtIso,
        };
        accumulatedSec = 0;
        accumulatedWords = 0;
        activeStartMs = now;
        lastActivityMs = now;

        try {
            const res = await api(`/api/books/${bookId}/sessions`, { method: 'POST', body: payload });
            if (res?.personal_wpm && onWpmUpdate) {
                currentWpm = res.personal_wpm;
                onWpmUpdate(currentWpm);
            }
        } catch {
            enqueueOfflineSync(`/api/books/${bookId}/sessions`, 'POST', payload).catch(() => {});
        }
    }

    return { notePageTurn, getWpm, flush, getElapsedSec: () => Math.round((Date.now() - activeStartMs) / 1000) };
}

/* ---------- 2. „Wo war ich?“-Kontextbrücke (#2) ---------- */
export function maybeShowContextBridge({ slot, book, contentEl, currentOffset, highlights, onDismiss }) {
    if (!slot || !book?.state?.last_read_at || currentOffset < 60) return;
    const lastMs = Date.parse(String(book.state.last_read_at).replace(' ', 'T'));
    if (Number.isNaN(lastMs)) return;
    const hoursAgo = (Date.now() - lastMs) / 3600000;
    if (hoursAgo < 4) return;

    const { fullText } = collectTextNodes(contentEl);
    if (!fullText || fullText.length < 40) return;
    const before = fullText.slice(Math.max(0, currentOffset - 280), currentOffset).trim();
    if (before.length < 25) return;

    const sentences = before.split(/(?<=[.!?])\s+/).slice(-2).join(' ');
    const snippet = sentences.length > 20 ? sentences : ('…' + before.slice(-160));
    const lastHl = highlights.length > 0 ? highlights[highlights.length - 1] : null;

    slot.innerHTML = `
        <div class="context-bridge-card" id="r-context-bridge">
            <div class="context-bridge-eyebrow">
                <span>Wo war ich? · Zuletzt vor ${hoursAgo >= 48 ? `${Math.round(hoursAgo / 24)} Tagen` : `${Math.round(hoursAgo)} Std.`}</span>
                <button class="btn btn-ghost btn-sm" id="r-bridge-close" type="button" style="padding:2px 6px">✕</button>
            </div>
            <div class="context-bridge-text">„…${esc(snippet)}“</div>
            ${lastHl ? `<div class="context-bridge-hl">Letzte Markierung: „${esc(lastHl.quote_exact.slice(0, 95))}${lastHl.quote_exact.length > 95 ? '…' : ''}“</div>` : ''}
        </div>
    `;
    slot.querySelector('#r-bridge-close')?.addEventListener('click', () => {
        slot.innerHTML = '';
        if (onDismiss) onDismiss();
    });
}

/* ---------- 3. Spoilerfreie „Im Buch“-Suche & On-Demand-Wörterbuch (#20) ---------- */
export async function openLookupPopover({ slot, word, bookLang, apiPrefix, currentChapter, currentOffset, onJump }) {
    if (!slot || !word) return;
    const stripped = String(word).trim().replace(/^[„“”"«»‹›‘’'()[\].!?…,;:\s]+|[„“”"«»‹›‘’'()[\].!?…,;:\s]+$/g, '');
    const cleanWord = (stripped || String(word).trim()).slice(0, 60);
    slot.innerHTML = `
        <div class="lookup-popover" id="r-lookup-pop">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
                <strong style="font-family:var(--font-serif);font-size:17px">„${esc(cleanWord)}“</strong>
                <button class="btn btn-ghost btn-sm" id="r-lookup-close" type="button">✕</button>
            </div>
            <div class="seg-group" style="margin-bottom:12px">
                <button class="seg-btn active" id="r-lookup-tab-book" type="button">Bisher im Buch (spoilerfrei)</button>
                <button class="seg-btn" id="r-lookup-tab-dict" type="button">Wörterbuch laden</button>
            </div>
            <div id="r-lookup-body" style="font-size:13.5px;color:var(--ink-muted)">Suche in bisherigen Kapiteln…</div>
        </div>
    `;
    const close = () => { slot.innerHTML = ''; };
    slot.querySelector('#r-lookup-close').onclick = close;
    const body = slot.querySelector('#r-lookup-body');
    const tabBook = slot.querySelector('#r-lookup-tab-book');
    const tabDict = slot.querySelector('#r-lookup-tab-dict');

    const loadInBook = async () => {
        tabBook.classList.add('active');
        tabDict.classList.remove('active');
        body.textContent = 'Suche in bisher gelesenen Kapiteln…';
        try {
            const url = `${apiPrefix}/search?q=${encodeURIComponent(cleanWord)}&max_chapter=${currentChapter}&max_offset=${currentOffset}`;
            const res = await api(url);
            const items = res.results || [];
            if (items.length === 0) {
                body.innerHTML = `<p style="margin:0">Kommt in den bisher gelesenen Kapiteln noch nicht vor.</p>`;
                return;
            }
            body.innerHTML = `
                <div style="font-size:11.5px;margin-bottom:8px;color:var(--ink-faint)">${items.length} frühere Stelle${items.length === 1 ? '' : 'n'} (spoilerfrei):</div>
                ${items.slice(0, 12).map((r, i) => `
                    <div class="hl-card" data-lhit="${i}" style="margin-bottom:8px;cursor:pointer">
                        <div style="font-size:11px;color:var(--accent);font-weight:600;margin-bottom:2px">${esc(r.chapter_title)}</div>
                        <div style="font-size:13px;color:var(--ink)">${esc(r.snippet)}</div>
                    </div>
                `).join('')}
            `;
            body.querySelectorAll('[data-lhit]').forEach(el => el.addEventListener('click', () => {
                const hit = items[parseInt(el.dataset.lhit, 10)];
                close();
                if (onJump) onJump(hit);
            }));
        } catch (err) {
            body.textContent = err.message;
        }
    };

    const loadDict = async () => {
        tabDict.classList.add('active');
        tabBook.classList.remove('active');
        body.textContent = 'Kurzdefinition wird abgerufen…';
        try {
            const res = await api(`/api/lookup?word=${encodeURIComponent(cleanWord)}&lang=${encodeURIComponent(bookLang || 'de')}`);
            if (!res.found) {
                body.innerHTML = `<p style="margin:0">Kein Wörterbuch- oder Wikipedia-Eintrag für „${esc(cleanWord)}“ gefunden.</p>`;
                return;
            }
            body.innerHTML = `
                <div style="line-height:1.55;color:var(--ink);margin-bottom:8px">${esc(res.summary)}</div>
                <div style="font-size:11.5px;color:var(--ink-faint);display:flex;justify-content:space-between">
                    <span>Quelle: ${esc(res.source)}</span>
                    ${res.url ? `<a href="${esc(res.url)}" target="_blank" rel="noopener">Vollständig öffnen ↗</a>` : ''}
                </div>
            `;
        } catch (err) {
            body.textContent = err.message || 'Abruf fehlgeschlagen (offline?).';
        }
    };

    tabBook.onclick = loadInBook;
    tabDict.onclick = loadDict;
    loadInBook();
}

/* ---------- 4. Inline-Fußnoten & Bild-Lightbox (#21) ---------- */
export function wireFootnotesAndLightbox(contentEl, slot) {
    // Bild-Lightbox
    contentEl.querySelectorAll('img').forEach(img => {
        img.style.cursor = 'zoom-in';
        img.addEventListener('click', (e) => {
            e.stopPropagation();
            const fig = img.closest('figure');
            const cap = fig?.querySelector('figcaption')?.textContent || img.alt || '';
            const lb = document.createElement('div');
            lb.className = 'book-lightbox';
            lb.innerHTML = `
                <img src="${esc(img.src)}" alt="${esc(cap)}">
                ${cap ? `<div class="book-lightbox-cap">${esc(cap)}</div>` : ''}
            `;
            lb.addEventListener('click', (ev) => {
                if (ev.target.tagName === 'IMG' && !lb.classList.contains('is-zoomed')) {
                    lb.classList.add('is-zoomed');
                    return;
                }
                lb.remove();
            });
            document.body.appendChild(lb);
        });
    });

    // Inline-Fußnoten (lokale Anker #fn... / epub:type="noteref")
    contentEl.querySelectorAll('a[href^="#"]').forEach(a => {
        const href = a.getAttribute('href') || '';
        const targetId = href.slice(1);
        if (!targetId) return;
        const target = contentEl.querySelector(`[id="${CSS.escape(targetId)}"]`);
        if (!target) return;
        a.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            const txt = target.textContent.trim();
            if (!txt || !slot) return;
            slot.innerHTML = `
                <div class="footnote-popover">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
                        <span style="font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:var(--r-aura);font-weight:600">Fußnote</span>
                        <button class="btn btn-ghost btn-sm" id="r-fn-close" type="button" style="padding:2px 6px">✕</button>
                    </div>
                    <div style="font-family:var(--font-serif);font-size:14px;line-height:1.55">${esc(txt)}</div>
                </div>
            `;
            slot.querySelector('#r-fn-close').onclick = () => { slot.innerHTML = ''; };
        });
    });
}

/* ---------- 5. Buch-Ausklang-Ritual (#22) ---------- */
export function openAusklangOverlay({ slot, book, highlights, sessionSec, onClose }) {
    if (!slot) return;
    const nextInSeries = book.series_name
        ? (state.books || []).find(b =>
            b.id !== book.id &&
            b.series_name === book.series_name &&
            (b.series_index ?? 9999) > (book.series_index ?? 0)
        )
        : null;

    const topQuotes = highlights.slice(0, 3);
    const mins = Math.max(1, Math.round(sessionSec / 60));

    slot.innerHTML = `
        <div class="ausklang-overlay" id="r-ausklang">
            <div class="ausklang-card">
                <div class="ausklang-eyebrow">Buch beendet · Ausklang</div>
                <h2 class="ausklang-title">${esc(book.title)}</h2>
                <p class="ausklang-author">${esc(book.author || '')}${mins > 1 ? ` · ${mins} Min. in dieser Sitzung` : ''}</p>

                ${topQuotes.length > 0 ? `
                    <div class="ausklang-quotes">
                        <div style="font-family:var(--font-ui);font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted);margin-bottom:8px">Deine Lieblingsstellen</div>
                        ${topQuotes.map(q => `<blockquote>„${esc(q.quote_exact)}“</blockquote>`).join('')}
                    </div>
                ` : ''}

                <div class="field" style="text-align:left;margin-top:14px">
                    <label style="font-size:12px;color:var(--ink-muted)">Was nehme ich aus diesem Buch mit?</label>
                    <textarea class="textarea" id="r-ausklang-reflection" rows="3" placeholder="Ein kurzer Gedanke, ein Gefühl oder ein Satz für später…">${esc(book.state?.reflection || '')}</textarea>
                </div>

                <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;margin-top:16px">
                    ${state.user ? `<button class="btn btn-primary" id="r-ausklang-feedback" type="button">★ Ausführliches Roman-Feedback geben</button>` : ''}
                    <button class="btn ${state.user ? '' : 'btn-primary'}" id="r-ausklang-save" type="button">Speichern & zurück</button>
                    ${nextInSeries ? `<button class="btn" id="r-ausklang-next" type="button">Band ${esc(nextInSeries.series_index || '')} aufschlagen →</button>` : ''}
                    <button class="btn btn-ghost" id="r-ausklang-stay" type="button">Im Buch bleiben</button>
                </div>
            </div>
        </div>
    `;

    const dismissAusklang = () => {
        slot.innerHTML = '';
        if (onClose) onClose();
    };

    const saveRefl = async () => {
        const val = slot.querySelector('#r-ausklang-reflection')?.value || '';
        if (state.user) {
            try {
                await api(`/api/books/${book.id}/reflection`, { method: 'PUT', body: { reflection: val } });
                if (book.state) book.state.reflection = val;
            } catch { /* silent */ }
        }
    };

    slot.querySelector('#r-ausklang')?.addEventListener('click', (e) => {
        if (e.target.id === 'r-ausklang') dismissAusklang();
    });
    slot.querySelector('#r-ausklang-feedback')?.addEventListener('click', async () => {
        await saveRefl();
        slot.innerHTML = '';
        openFeedbackModal(book, {
            fromAusklang: true,
            onSaved: () => {
                stopAmbient(300);
                navigate('#/style');
            },
        });
    });
    slot.querySelector('#r-ausklang-save').onclick = async () => {
        await saveRefl();
        stopAmbient(300);
        slot.innerHTML = '';
        toast('Ausklang gespeichert.');
        navigate('#/');
    };
    slot.querySelector('#r-ausklang-next')?.addEventListener('click', async () => {
        await saveRefl();
        slot.innerHTML = '';
        navigate(`#/read/${nextInSeries.id}`);
    });
    slot.querySelector('#r-ausklang-stay').onclick = dismissAusklang;
}
