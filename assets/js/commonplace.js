// Bookly – Commonplace Book (#23, inkl. PNG-Zitatkarten) & Ruhiges Lese-Tagebuch (#24)

import { api, esc, state, toast } from './api.js';
import { bindTopbarEvents, navigate, renderTopbar } from './app.js';

function wrapCanvasText(ctx, text, maxWidth) {
    const words = String(text || '').split(/\s+/);
    const lines = [];
    let line = '';
    for (const w of words) {
        const test = line ? `${line} ${w}` : w;
        if (ctx.measureText(test).width > maxWidth && line) {
            lines.push(line);
            line = w;
        } else {
            line = test;
        }
    }
    if (line) lines.push(line);
    return lines;
}

/**
 * Rendert eine typografisch edle Buchzitat-Karte (1080×1350 PNG) über HTML5 Canvas (#23).
 */
export function downloadQuoteCardPng(hl) {
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1350;
    const ctx = canvas.getContext('2d');

    // Warmes Naturpapier
    ctx.fillStyle = '#F5F1E8';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Feiner Verlagsrahmen
    ctx.strokeStyle = '#D3C9B8';
    ctx.lineWidth = 3;
    ctx.strokeRect(64, 64, canvas.width - 128, canvas.height - 128);

    // Akzent-Ornament oben
    ctx.fillStyle = '#8C4A32';
    ctx.fillRect(120, 150, 72, 5);

    // Zitat-Text
    ctx.fillStyle = '#26231E';
    const quote = `„${hl.quote_exact}“`;
    const fontSize = quote.length > 260 ? 38 : (quote.length > 140 ? 46 : 54);
    ctx.font = `italic ${fontSize}px Georgia, "Times New Roman", serif`;
    const lines = wrapCanvasText(ctx, quote, canvas.width - 240).slice(0, 14);
    let y = 260;
    const lh = Math.round(fontSize * 1.48);
    for (const l of lines) {
        ctx.fillText(l, 120, y);
        y += lh;
    }

    // Buchtitel & Autor unten
    ctx.fillStyle = '#8C4A32';
    ctx.fillRect(120, canvas.height - 250, 48, 3);
    ctx.fillStyle = '#26231E';
    ctx.font = '600 32px Georgia, serif';
    ctx.fillText(hl.book_title || '', 120, canvas.height - 195, canvas.width - 240);
    ctx.fillStyle = '#6B6459';
    ctx.font = '400 26px system-ui, sans-serif';
    ctx.fillText([hl.book_author, hl.chapter_title].filter(Boolean).join(' · '), 120, canvas.height - 148, canvas.width - 240);

    const a = document.createElement('a');
    a.download = `Bookly-Zitat-${hl.id}.png`;
    a.href = canvas.toDataURL('image/png');
    a.click();
    toast('Zitat-Karte als PNG gespeichert.');
}

/* ==========================================================================
   Commonplace Book (#/notes)
   ========================================================================== */
export async function renderCommonplaceBook(container) {
    let allItems = [];
    let filterColor = 'all';
    let filterBookId = 'all';
    let query = '';

    container.innerHTML = renderTopbar({ active: 'notes' }) + `
        <main class="page-container" id="cp-main">
            <div style="color:var(--ink-muted)">Notizbuch wird aufgeschlagen…</div>
        </main>
    `;
    bindTopbarEvents({ active: 'notes' });

    try {
        const res = await api('/api/highlights/all');
        allItems = res.highlights || [];
    } catch (err) {
        toast(err.message);
        return;
    }

    const paint = () => {
        const main = container.querySelector('#cp-main');
        if (!main) return;

        const booksMap = new Map();
        for (const h of allItems) {
            if (!booksMap.has(h.book_id)) booksMap.set(h.book_id, h.book_title);
        }

        const q = query.trim().toLowerCase();
        const filtered = allItems.filter(h => {
            if (filterColor !== 'all' && h.color !== filterColor) return false;
            if (filterBookId !== 'all' && String(h.book_id) !== filterBookId) return false;
            if (q && !`${h.quote_exact} ${h.note} ${h.book_title} ${h.book_author}`.toLowerCase().includes(q)) return false;
            return true;
        });

        main.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:12px;margin-bottom:20px">
                <div>
                    <div class="hero-eyebrow">Commonplace Book</div>
                    <h1 style="font-family:var(--font-serif);margin:2px 0 0;font-size:28px">Alle Zitate & Gedanken</h1>
                </div>
                <a class="btn btn-sm" href="#/">← Zur Bibliothek</a>
            </div>

            <div class="library-toolbar" style="margin-bottom:20px">
                <div class="filter-pills">
                    ${[['all', 'Alle'], ['sand', 'Sand'], ['sage', 'Salbei'], ['rose', 'Rosé'], ['mist', 'Nebel']].map(([k, lbl]) => `
                        <button class="pill ${filterColor === k ? 'active' : ''}" data-cp-color="${k}">${lbl}</button>
                    `).join('')}
                </div>
                <div class="toolbar-right">
                    <select class="select" id="cp-book-sel">
                        <option value="all">Alle Bücher (${booksMap.size})</option>
                        ${Array.from(booksMap.entries()).map(([id, title]) => `
                            <option value="${id}" ${filterBookId === String(id) ? 'selected' : ''}>${esc(title)}</option>
                        `).join('')}
                    </select>
                    <input class="input" id="cp-search" placeholder="In Zitaten suchen…" value="${esc(query)}" style="width:200px">
                </div>
            </div>

            ${filtered.length === 0 ? `
                <div class="empty-state">
                    <h2>Noch keine passenden Zitate</h2>
                    <p>Markiere Stellen beim Lesen – sie sammeln sich hier automatisch zu deinem persönlichen Gedankenbuch.</p>
                </div>
            ` : `
                <div class="commonplace-grid">
                    ${filtered.map(hl => `
                        <article class="cp-card" data-color="${esc(hl.color)}">
                            <div class="cp-quote">„${esc(hl.quote_exact)}“</div>
                            ${hl.note ? `<div class="cp-note">${esc(hl.note)}</div>` : ''}
                            <div class="cp-foot">
                                <div>
                                    <strong style="color:var(--ink)">${esc(hl.book_title)}</strong><br>
                                    <span>${esc(hl.chapter_title)}</span>
                                </div>
                                <div style="display:flex;gap:6px">
                                    <button class="btn btn-ghost btn-sm" data-cp-png="${hl.id}" title="Als Zitat-Karte (PNG) speichern">Karte</button>
                                    <button class="btn btn-sm" data-cp-open="${hl.book_id}">Öffnen</button>
                                </div>
                            </div>
                        </article>
                    `).join('')}
                </div>
            `}
        `;

        main.querySelectorAll('[data-cp-color]').forEach(btn => btn.addEventListener('click', () => {
            filterColor = btn.dataset.cpColor;
            paint();
        }));
        main.querySelector('#cp-book-sel')?.addEventListener('change', (e) => {
            filterBookId = e.target.value;
            paint();
        });
        main.querySelector('#cp-search')?.addEventListener('input', (e) => {
            query = e.target.value;
            paint();
        });
        main.querySelectorAll('[data-cp-png]').forEach(btn => btn.addEventListener('click', () => {
            const hl = allItems.find(x => x.id === parseInt(btn.dataset.cpPng, 10));
            if (hl) downloadQuoteCardPng(hl);
        }));
        main.querySelectorAll('[data-cp-open]').forEach(btn => btn.addEventListener('click', () => {
            navigate(`#/read/${btn.dataset.cpOpen}`);
        }));
    };

    paint();
}

/* ==========================================================================
   Ruhiges Lese-Tagebuch (#/journal)
   ========================================================================== */
export async function renderReadingJournal(container) {
    container.innerHTML = renderTopbar({ active: 'journal' }) + `
        <main class="page-container" id="journal-main">
            <div style="color:var(--ink-muted)">Lese-Tagebuch wird geöffnet…</div>
        </main>
    `;
    bindTopbarEvents({ active: 'journal' });

    let data;
    try {
        data = await api('/api/journal');
    } catch (err) {
        toast(err.message);
        return;
    }

    const main = container.querySelector('#journal-main');
    if (!main) return;

    const daysMap = new Map((data.days || []).map(d => [d.date, d]));
    const cells = [];
    const now = new Date();
    for (let i = 119; i >= 0; i--) {
        const d = new Date(now);
        d.setDate(now.getDate() - i);
        const key = d.toISOString().slice(0, 10);
        const entry = daysMap.get(key);
        const mins = entry ? entry.minutes : 0;
        const lvl = mins === 0 ? 0 : (mins < 10 ? 1 : (mins < 25 ? 2 : (mins < 45 ? 3 : 4)));
        cells.push(`<div class="mosaic-cell lvl-${lvl}" title="${key}: ${mins} Min."></div>`);
    }

    const goalMin = data.daily_goal_min || 15;
    const todayMin = data.today_minutes || 0;
    const goalPct = Math.min(100, Math.round((todayMin / Math.max(1, goalMin)) * 100));
    const autoOpenLast = Boolean(state.user?.preferences?.auto_open_last);

    main.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:12px;margin-bottom:20px">
            <div>
                <div class="hero-eyebrow">Ruhiger Lese-Rhythmus</div>
                <h1 style="font-family:var(--font-serif);margin:2px 0 0;font-size:28px">Dein Lese-Tagebuch</h1>
            </div>
            <a class="btn btn-sm" href="#/">← Zur Bibliothek</a>
        </div>

        <div class="journal-stats-grid">
            <div class="journal-stat-card">
                <div class="journal-stat-val">${todayMin} / ${goalMin} Min.</div>
                <div class="journal-stat-label">Heute gelesen (${goalPct} % vom sanften Tagesziel)</div>
            </div>
            <div class="journal-stat-card">
                <div class="journal-stat-val">${data.personal_wpm || 230} WPM</div>
                <div class="journal-stat-label">Dein persönliches Lesetempo</div>
            </div>
            <div class="journal-stat-card">
                <div class="journal-stat-val">${data.active_days_120d || 0} Tage</div>
                <div class="journal-stat-label">Aktive Lesetage (letzte 120 Tage)</div>
            </div>
            <div class="journal-stat-card">
                <div class="journal-stat-val">${data.finished_books || 0}</div>
                <div class="journal-stat-label">Beendete Bücher · ${data.total_minutes || 0} Min. gesamt</div>
            </div>
        </div>

        <section class="journal-mosaic-card">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
                <div>
                    <strong style="font-family:var(--font-serif);font-size:17px">120-Tage-Lesemosaik</strong>
                    <div style="font-size:12.5px;color:var(--ink-muted)">Kein Streak-Druck – jeder ruhige Moment im Buch zählt.</div>
                </div>
                <div style="display:flex;align-items:center;gap:10px;font-size:13px">
                    <label style="display:flex;align-items:center;gap:6px">
                        Tagesziel:
                        <select class="select" id="j-goal-sel" style="width:auto">
                            ${[10, 15, 20, 30, 45, 60].map(m => `<option value="${m}" ${goalMin === m ? 'selected' : ''}>${m} Min.</option>`).join('')}
                        </select>
                    </label>
                    <label class="checkbox-row" style="font-size:12.5px">
                        <input type="checkbox" id="j-auto-open" ${autoOpenLast ? 'checked' : ''}> Beim App-Start direkt weiterlesen
                    </label>
                </div>
            </div>
            <div class="journal-mosaic">${cells.join('')}</div>
        </section>

        <section class="journal-mosaic-card">
            <strong style="font-family:var(--font-serif);font-size:17px">Letzte Lese-Sitzungen</strong>
            ${(data.recent_sessions || []).length === 0 ? `
                <p style="font-size:13.5px;color:var(--ink-muted);margin-top:8px">Sobald du im Reader blätterst, erscheinen hier deine ruhigen Lese-Sitzungen.</p>
            ` : `
                <div style="display:flex;flex-direction:column;gap:8px;margin-top:12px">
                    ${data.recent_sessions.map(s => `
                        <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border-radius:10px;background:var(--bg-subtle);font-size:13px">
                            <div>
                                ${s.mode === 'listen' ? '<span title="Hörbuch-Sitzung" style="margin-right:4px">🎧</span>' : ''}<strong>${esc(s.book_title)}</strong>
                                <span style="color:var(--ink-muted)"> · ${esc(s.date_key)}</span>
                            </div>
                            <div style="color:var(--ink-muted)">
                                ${Math.max(1, Math.round(s.duration_sec / 60))} Min.${s.mode === 'listen' ? ' · Hörbuch' : (s.wpm ? ` · ${s.wpm} WPM` : '')}
                            </div>
                        </div>
                    `).join('')}
                </div>
            `}
        </section>
    `;

    main.querySelector('#j-goal-sel')?.addEventListener('change', async (e) => {
        const val = parseInt(e.target.value, 10);
        state.user.preferences = { ...(state.user.preferences || {}), daily_goal_min: val };
        await api('/api/user/preferences', { method: 'PUT', body: { daily_goal_min: val } }).catch(() => {});
        toast(`Sanftes Tagesziel auf ${val} Min. gesetzt.`);
    });
    main.querySelector('#j-auto-open')?.addEventListener('change', async (e) => {
        const val = e.target.checked;
        state.user.preferences = { ...(state.user.preferences || {}), auto_open_last: val };
        await api('/api/user/preferences', { method: 'PUT', body: { auto_open_last: val } }).catch(() => {});
        toast(val ? 'App startet künftig direkt im aktuellen Buch.' : 'App startet wieder im Lesezimmer-Salon.');
    });
}
