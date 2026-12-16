// Bookly – Persönlicher Bereich „Mein Stil“ (4 getrennte Bereiche: Lese-DNA & Favoriten,
// Ähnliche Bücher aus Bibliothek, Externe Buchtipps, Geschmacks-Markdown für neue Romane)

import { api, apiUrl, esc, state, toast } from './api.js';
import { bindTopbarEvents, navigate, renderTopbar } from './app.js';
import { openFeedbackModal } from './feedback.js';

const DIM_LABELS = [
    ['writing_style', 'Sprache & Stil'],
    ['characters', 'Figuren & Tiefe'],
    ['plot', 'Handlung & Spannung'],
    ['atmosphere', 'Atmosphäre & Weltbau'],
    ['ending', 'Ende & Auflösung'],
    ['emotional_impact', 'Emotionale Wirkung'],
];

export async function renderStyleProfile(container) {
    container.innerHTML = renderTopbar({ active: 'style' }) + `
        <main class="page-container" id="style-main">
            <div style="color:var(--ink-muted)">Dein persönlicher Stil wird analysiert…</div>
        </main>
    `;
    bindTopbarEvents({ active: 'style' });

    let data;
    try {
        data = await api('/api/profile/style');
    } catch (err) {
        toast(err.message);
        return;
    }

    const main = container.querySelector('#style-main');
    if (!main) return;

    const p = data.profile || {};
    const favs = data.favorite_books || [];
    const libRecs = data.library_recommendations || [];
    const md = data.taste_markdown || {};
    const allProfiles = data.all_user_profiles || [];

    const pacingLabel = p.pacing_consensus === 'faster'
        ? 'Eher straff & zügig'
        : (p.pacing_consensus === 'slower' ? 'Eher ruhig & ausführlich' : 'Ausgewogen');

    main.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:flex-end;flex-wrap:wrap;gap:12px;margin-bottom:20px">
            <div>
                <div class="hero-eyebrow">Persönlicher Bereich</div>
                <h1 style="font-family:var(--font-serif);margin:2px 0 0;font-size:28px">Mein Stil & Lesegeschmack</h1>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
                <a class="btn btn-sm" href="#/journal">Tagebuch</a>
                <a class="btn btn-sm" href="#/">← Zur Bibliothek</a>
            </div>
        </div>

        <!-- BEREICH 1: Meine Lese-DNA & Lieblingsromane -->
        <section class="style-section">
            <div class="style-section-head">
                <div>
                    <div class="hero-eyebrow" style="margin-bottom:2px">Bereich 1 · Feedback & Lesezeit</div>
                    <h2 class="style-section-title">Deine Lese-DNA & Lieblingsromane</h2>
                </div>
                <div style="font-size:12.5px;color:var(--ink-muted)">
                    ${p.books_reviewed || 0} bewertete Romane · Ø ${p.avg_rating || 0} ★ · ${p.total_reading_minutes || 0} Min. Lesezeit · Tempo: <strong>${esc(pacingLabel)}</strong>
                </div>
            </div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:20px;margin-bottom:20px">
                <div>
                    <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted);font-weight:600;margin-bottom:10px">Qualitäts-Dimensionen</div>
                    ${DIM_LABELS.map(([k, lbl]) => {
                        const val = Number(p.dimensions?.[k] || 0);
                        const pct = Math.min(100, Math.round((val / 5) * 100));
                        return `
                            <div class="style-dim-bar-row">
                                <span>${lbl}</span>
                                <div class="style-dim-track"><div class="style-dim-fill" style="width:${pct}%"></div></div>
                                <strong style="text-align:right">${val > 0 ? val.toFixed(1) : '–'}</strong>
                            </div>
                        `;
                    }).join('')}
                </div>
                <div style="display:flex;flex-direction:column;gap:12px">
                    ${(p.top_tones?.length > 0) ? `
                        <div>
                            <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted);font-weight:600;margin-bottom:6px">Bevorzugte Stimmungen</div>
                            <div class="fb-chip-group">${p.top_tones.map(t => `<span class="fb-chip active" style="cursor:default">${esc(t)}</span>`).join('')}</div>
                        </div>
                    ` : ''}
                    ${(p.top_loved?.length > 0) ? `
                        <div>
                            <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted);font-weight:600;margin-bottom:6px">Was dich begeistert</div>
                            <div class="fb-chip-group">${p.top_loved.map(t => `<span class="fb-chip active" style="cursor:default">${esc(t)}</span>`).join('')}</div>
                        </div>
                    ` : ''}
                    ${(p.top_disliked?.length > 0) ? `
                        <div>
                            <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted);font-weight:600;margin-bottom:6px">Eher vermeiden</div>
                            <div class="fb-chip-group">${p.top_disliked.map(t => `<span class="fb-chip is-avoid active" style="cursor:default">${esc(t)}</span>`).join('')}</div>
                        </div>
                    ` : ''}
                    ${(!p.top_tones?.length && !p.top_loved?.length) ? `
                        <p style="font-size:13.5px;color:var(--ink-muted);margin:0">
                            Fülle nach dem Lesen (oder im Buch-Dossier) deinen ersten Feedbackbogen aus – daraus entsteht automatisch deine persönliche Lese-DNA.
                        </p>
                    ` : ''}
                </div>
            </div>

            <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted);font-weight:600;margin-bottom:10px">Romane, die dir besonders gefallen</div>
            ${favs.length === 0 ? `
                <p style="font-size:13.5px;color:var(--ink-muted);margin:0">Noch keine Favoriten oder bewerteten Bücher vorhanden.</p>
            ` : `
                <div class="style-books-grid">
                    ${favs.map(b => `
                        <div class="style-book-item">
                            <img class="style-book-thumb" src="${esc(b.cover_url)}" alt="${esc(b.title)}">
                            <div style="min-width:0;flex:1">
                                <strong style="font-family:var(--font-serif);font-size:14.5px;display:block">${esc(b.title)}</strong>
                                <div style="font-size:12px;color:var(--ink-muted);margin-bottom:6px">${esc(b.author || 'Unbekannter Autor')}</div>
                                <div style="font-size:12px;color:var(--ink-muted);display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                                    ${b.overall_rating ? `<span>★ ${b.overall_rating}/5</span>` : ''}
                                    ${b.read_minutes > 0 ? `<span>⏱ ${b.read_minutes} Min.</span>` : ''}
                                    ${b.is_favorite ? `<span>♥ Favorit</span>` : ''}
                                </div>
                                <div style="display:flex;gap:6px;flex-wrap:wrap">
                                    <button class="btn btn-sm" data-style-open="${b.id}" type="button">Öffnen</button>
                                    <button class="btn btn-ghost btn-sm" data-style-fb="${b.id}" data-style-title="${esc(b.title)}" type="button">${b.has_feedback ? 'Feedback bearbeiten' : '+ Feedback'}</button>
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>
            `}
        </section>

        <!-- BEREICH 2: Ähnliche Romane aus deiner Bookly-Bibliothek -->
        <section class="style-section">
            <div class="style-section-head">
                <div>
                    <div class="hero-eyebrow" style="margin-bottom:2px">Bereich 2 · Eigene Bibliothek</div>
                    <h2 class="style-section-title">Ähnliche Romane in deinem Regal</h2>
                </div>
                <span style="font-size:12.5px;color:var(--ink-muted)">Basierend auf deinen Favoriten, Tags, Autoren & Lesezeit</span>
            </div>
            ${libRecs.length === 0 ? `
                <p style="font-size:13.5px;color:var(--ink-muted);margin:0">
                    Aktuell wurden keine weiteren ungelesenen Bücher mit überschneidenden Tags/Autoren in deiner Bibliothek gefunden.
                </p>
            ` : `
                <div class="style-books-grid">
                    ${libRecs.map(b => `
                        <div class="style-book-item">
                            <img class="style-book-thumb" src="${esc(b.cover_url)}" alt="${esc(b.title)}">
                            <div style="min-width:0;flex:1">
                                <strong style="font-family:var(--font-serif);font-size:14.5px;display:block">${esc(b.title)}</strong>
                                <div style="font-size:12px;color:var(--ink-muted);margin-bottom:4px">${esc(b.author || 'Unbekannter Autor')}</div>
                                <div style="font-size:11.5px;color:var(--accent);margin-bottom:8px">${esc((b.match_reasons || []).join(' · '))}</div>
                                <button class="btn btn-primary btn-sm" data-style-open="${b.id}" type="button">Aufschlagen</button>
                            </div>
                        </div>
                    `).join('')}
                </div>
            `}
        </section>

        <!-- BEREICH 3: Neue Entdeckungen (Externe Buchtipps) -->
        <section class="style-section">
            <div class="style-section-head">
                <div>
                    <div class="hero-eyebrow" style="margin-bottom:2px">Bereich 3 · Externe Buchtipps</div>
                    <h2 class="style-section-title">Neue Roman-Entdeckungen für deinen Geschmack</h2>
                </div>
                <button class="btn btn-sm" id="btn-load-discover" type="button">↻ Vorschläge laden</button>
            </div>
            <div id="style-discover-body" style="font-size:13.5px;color:var(--ink-muted)">
                Klicke auf „Vorschläge laden“, um passende externe Roman-Empfehlungen (Google Books / Open Library) abzurufen.
            </div>
        </section>

        <!-- BEREICH 4: Schreib-Briefing & Geschmacks-Markdown (.md) -->
        <section class="style-section">
            <div class="style-section-head">
                <div>
                    <div class="hero-eyebrow" style="margin-bottom:2px">Bereich 4 · Für neue eigene Romane</div>
                    <h2 class="style-section-title">Dein Geschmacks-Profil (${esc(md.filename || 'lesegeschmack.md')})</h2>
                </div>
                <div style="display:flex;gap:8px;flex-wrap:wrap">
                    <button class="btn btn-sm" id="btn-copy-md" type="button">Markdown kopieren</button>
                    <a class="btn btn-primary btn-sm" href="${apiUrl('/api/profile/taste-markdown?download=1')}" target="_blank">↓ Als .md herunterladen</a>
                </div>
            </div>

            ${(p.writing_directives?.length > 0) ? `
                <div style="margin-bottom:14px;padding:12px 14px;border-radius:12px;background:var(--bg-subtle)">
                    <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:var(--accent);font-weight:600;margin-bottom:6px">Abgeleitete Schreib-Impulse</div>
                    <ul style="margin:0;padding-left:18px;font-size:13.5px;line-height:1.6">
                        ${p.writing_directives.map(d => `<li>${esc(d)}</li>`).join('')}
                    </ul>
                </div>
            ` : ''}

            <details>
                <summary style="cursor:pointer;font-size:13px;font-weight:500;color:var(--ink-muted);margin-bottom:8px">
                    Vollständige Markdown-Datei anzeigen (zuletzt aktualisiert: ${esc(md.updated_at || 'gerade eben')})
                </summary>
                <pre class="style-md-preview">${esc(md.content || '')}</pre>
            </details>

            ${allProfiles.length > 1 ? `
                <div style="margin-top:16px;padding-top:14px;border-top:1px solid var(--border)">
                    <div style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:var(--ink-muted);font-weight:600;margin-bottom:8px">Admin · Geschmacks-Dateien aller Mitglieder (für deinen Romane-Ordner)</div>
                    <div style="display:flex;gap:8px;flex-wrap:wrap">
                        ${allProfiles.map(up => `
                            <a class="btn btn-sm" href="${apiUrl(`/api/profile/taste-markdown?download=1&user_id=${up.user_id}`)}" target="_blank">
                                ↓ ${esc(up.display_name)} (${esc(up.filename)})
                            </a>
                        `).join('')}
                    </div>
                </div>
            ` : ''}
        </section>
    `;

    main.querySelectorAll('[data-style-open]').forEach(btn => btn.addEventListener('click', () => {
        navigate(`#/read/${btn.dataset.styleOpen}`);
    }));
    main.querySelectorAll('[data-style-fb]').forEach(btn => btn.addEventListener('click', () => {
        openFeedbackModal(
            { id: parseInt(btn.dataset.styleFb, 10), title: btn.dataset.styleTitle },
            { onSaved: () => renderStyleProfile(container) }
        );
    }));
    main.querySelector('#btn-copy-md')?.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(md.content || '');
            toast('Geschmacks-Markdown kopiert.');
        } catch {
            toast('Kopieren fehlgeschlagen.');
        }
    });

    const loadDiscover = async () => {
        const box = main.querySelector('#style-discover-body');
        if (!box) return;
        box.textContent = 'Suche nach passenden Roman-Entdeckungen…';
        try {
            const res = await api('/api/profile/discover');
            const items = res.discover || [];
            if (items.length === 0) {
                box.textContent = 'Momentan keine externen Vorschläge gefunden (oder offline).';
                return;
            }
            box.innerHTML = `
                <div class="style-books-grid">
                    ${items.map(it => `
                        <div class="style-book-item">
                            ${it.cover_url ? `<img class="style-book-thumb" src="${esc(it.cover_url)}" alt="${esc(it.title)}">` : '<div class="style-book-thumb"></div>'}
                            <div style="min-width:0;flex:1">
                                <strong style="font-family:var(--font-serif);font-size:14.5px;display:block">${esc(it.title)}</strong>
                                <div style="font-size:12px;color:var(--ink-muted);margin-bottom:4px">${esc(it.author || '')}${it.published_year ? ` · ${esc(it.published_year)}` : ''}</div>
                                ${it.description ? `<div style="font-size:12px;color:var(--ink-muted);line-height:1.45">${esc(String(it.description).slice(0, 140))}${String(it.description).length > 140 ? '…' : ''}</div>` : ''}
                            </div>
                        </div>
                    `).join('')}
                </div>
            `;
        } catch (err) {
            box.textContent = err.message || 'Abruf fehlgeschlagen.';
        }
    };
    main.querySelector('#btn-load-discover')?.addEventListener('click', loadDiscover);
}
