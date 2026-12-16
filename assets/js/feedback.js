// Bookly – Ausführlicher Roman-Feedbackbogen (automatische Aktualisierung der Geschmacks-Markdown-Datei)

import { api, closeModal, esc, openModal, toast } from './api.js';

const TONE_OPTIONS = [
    'Atmosphärisch', 'Spannend', 'Tiefgründig', 'Humorvoll',
    'Düster', 'Warmherzig', 'Poetisch', 'Schnörkellos',
    'Wendungsreich', 'Ruhig & Entschleunigt', 'Romantisch', 'Philosophisch',
];

const LOVED_OPTIONS = [
    'Starke Dialoge', 'Komplexe Figuren', 'Unerwartete Twists', 'Dichte Weltbeschreibung',
    'Innere Monologe', 'Kurze knackige Kapitel', 'Lange immersive Kapitel',
    'Slow Burn', 'Hohes Tempo', 'Moralische Grauzonen',
];

const DISLIKED_OPTIONS = [
    'Zu langatmig', 'Zu hektisch', 'Klischeehafte Figuren', 'Vorhersehbare Handlung',
    'Zu viele Beschreibungen', 'Zu wenig Tiefe', 'Unbefriedigendes Ende',
    'Zu viel Pathos', 'Zu düster / brutal', 'Zu oberflächlich',
];

const DIMENSIONS = [
    ['writing_style_rating', 'Sprache & Stil'],
    ['characters_rating', 'Figuren & Tiefe'],
    ['plot_rating', 'Handlung & Spannung'],
    ['atmosphere_rating', 'Atmosphäre & Weltbau'],
    ['ending_rating', 'Ende & Auflösung'],
    ['emotional_impact', 'Emotionale Wirkung'],
];

function renderStarRow(name, value = 0, compact = false) {
    return `
        <div class="fb-stars" data-star-group="${name}">
            ${[1, 2, 3, 4, 5].map(n => `
                <button class="fb-star-btn ${n <= value ? 'active' : ''}" data-star-val="${n}" type="button"
                        style="${compact ? 'font-size:18px;padding:1px 2px' : ''}" title="${n} von 5">★</button>
            `).join('')}
        </div>
    `;
}

/**
 * Öffnet den ausführlichen Roman-Feedbackbogen für ein Buch (nach dem Lesen oder jederzeit).
 */
export async function openFeedbackModal(book, { onSaved = null, fromAusklang = false } = {}) {
    if (!book || !book.id) return;

    let existing = null;
    try {
        const res = await api(`/api/books/${book.id}/feedback`);
        existing = res?.feedback || null;
    } catch { /* neu anlegen */ }

    const formState = {
        overall_rating: existing?.overall_rating || 0,
        would_read_similar: existing?.would_read_similar || 0,
        pacing_pref: existing?.pacing_pref || 'just_right',
        writing_style_rating: existing?.writing_style_rating || 0,
        characters_rating: existing?.characters_rating || 0,
        plot_rating: existing?.plot_rating || 0,
        atmosphere_rating: existing?.atmosphere_rating || 0,
        ending_rating: existing?.ending_rating || 0,
        emotional_impact: existing?.emotional_impact || 0,
        tone_tags: new Set(existing?.tone_tags || []),
        loved_elements: new Set(existing?.loved_elements || []),
        disliked_elements: new Set(existing?.disliked_elements || []),
        favorite_moment: existing?.favorite_moment || '',
        wish_for_next: existing?.wish_for_next || '',
        general_notes: existing?.general_notes || '',
    };

    openModal(`
        <div class="modal-header">
            <div>
                <div class="hero-eyebrow" style="margin-bottom:2px">${fromAusklang ? 'Buch beendet · Feedbackbogen' : 'Roman-Feedback'}</div>
                <h2 class="modal-title">${esc(book.title)}</h2>
            </div>
            <button class="btn btn-ghost btn-sm" id="m-close" type="button">✕</button>
        </div>

        <p style="font-size:13px;color:var(--ink-muted);margin:0 0 16px">
            Dein Feedback verfeinert automatisch deine persönliche Geschmacks-Datei (<code>.md</code>), damit zukünftige Romane deinen Stil immer besser treffen.
        </p>

        <form id="book-feedback-form" style="display:flex;flex-direction:column;gap:16px">
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px;padding:12px 14px;border-radius:12px;background:var(--bg-subtle)">
                <div>
                    <div style="font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:4px">Gesamteindruck *</div>
                    ${renderStarRow('overall_rating', formState.overall_rating)}
                </div>
                <div>
                    <div style="font-size:12px;font-weight:600;color:var(--ink-muted);margin-bottom:4px">Mehr Romane in dieser Richtung?</div>
                    ${renderStarRow('would_read_similar', formState.would_read_similar)}
                </div>
            </div>

            <div>
                <div style="font-size:12.5px;font-weight:600;color:var(--ink-muted);margin-bottom:6px">Erzähltempo</div>
                <div class="seg-group" id="fb-pacing-group">
                    <button class="seg-btn ${formState.pacing_pref === 'too_slow' ? 'active' : ''}" data-pacing="too_slow" type="button">Eher zu langsam</button>
                    <button class="seg-btn ${formState.pacing_pref === 'just_right' ? 'active' : ''}" data-pacing="just_right" type="button">Genau richtig</button>
                    <button class="seg-btn ${formState.pacing_pref === 'too_fast' ? 'active' : ''}" data-pacing="too_fast" type="button">Eher zu schnell</button>
                </div>
            </div>

            <div>
                <div style="font-size:12.5px;font-weight:600;color:var(--ink-muted);margin-bottom:8px">Detailbewertung (optional, 1–5)</div>
                <div class="fb-dim-grid">
                    ${DIMENSIONS.map(([key, label]) => `
                        <div class="fb-dim-row">
                            <span>${label}</span>
                            ${renderStarRow(key, formState[key], true)}
                        </div>
                    `).join('')}
                </div>
            </div>

            <div>
                <div style="font-size:12.5px;font-weight:600;color:var(--ink-muted);margin-bottom:6px">Welche Stimmung / Tonalität hat dich angesprochen?</div>
                <div class="fb-chip-group" data-chip-set="tone_tags">
                    ${TONE_OPTIONS.map(t => `
                        <button class="fb-chip ${formState.tone_tags.has(t) ? 'active' : ''}" data-chip-val="${esc(t)}" type="button">${esc(t)}</button>
                    `).join('')}
                </div>
            </div>

            <div>
                <div style="font-size:12.5px;font-weight:600;color:var(--ink-muted);margin-bottom:6px">Was hat dir besonders gut gefallen?</div>
                <div class="fb-chip-group" data-chip-set="loved_elements">
                    ${LOVED_OPTIONS.map(t => `
                        <button class="fb-chip ${formState.loved_elements.has(t) ? 'active' : ''}" data-chip-val="${esc(t)}" type="button">${esc(t)}</button>
                    `).join('')}
                </div>
            </div>

            <div>
                <div style="font-size:12.5px;font-weight:600;color:var(--ink-muted);margin-bottom:6px">Was sollte in zukünftigen Romanen eher vermieden werden?</div>
                <div class="fb-chip-group" data-chip-set="disliked_elements">
                    ${DISLIKED_OPTIONS.map(t => `
                        <button class="fb-chip is-avoid ${formState.disliked_elements.has(t) ? 'active' : ''}" data-chip-val="${esc(t)}" type="button">${esc(t)}</button>
                    `).join('')}
                </div>
            </div>

            <div class="field-row">
                <div class="field" style="margin:0">
                    <label>Was ist dir besonders im Kopf geblieben?</label>
                    <textarea class="textarea" id="fb-favorite-moment" rows="2" placeholder="Eine Szene, eine Figur, ein Gefühl…">${esc(formState.favorite_moment)}</textarea>
                </div>
                <div class="field" style="margin:0">
                    <label>Wunsch für zukünftige Romane</label>
                    <textarea class="textarea" id="fb-wish-next" rows="2" placeholder="z. B. mehr Geheimnisse, tiefere Dialoge, anderes Setting…">${esc(formState.wish_for_next)}</textarea>
                </div>
            </div>

            <div class="field" style="margin:0">
                <label>Generelles Feedback (Freitext am Ende)</label>
                <textarea class="textarea" id="fb-general-notes" rows="4" placeholder="Schreib hier alles auf, was dir generell zu diesem Roman gefallen oder gefehlt hat…">${esc(formState.general_notes)}</textarea>
            </div>

            <div class="modal-footer" style="margin-top:4px">
                <button class="btn btn-ghost" id="fb-cancel" type="button">Abbrechen</button>
                <button class="btn btn-primary" id="fb-submit" type="submit">Feedback speichern & Geschmacksprofil aktualisieren</button>
            </div>
        </form>
    `, {
        wide: true,
        onMount(modal) {
            modal.querySelector('#m-close').onclick = closeModal;
            modal.querySelector('#fb-cancel').onclick = closeModal;

            // Sterne-Gruppen
            modal.querySelectorAll('[data-star-group]').forEach(group => {
                const key = group.dataset.starGroup;
                group.querySelectorAll('[data-star-val]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const val = parseInt(btn.dataset.starVal, 10);
                        formState[key] = (formState[key] === val && key !== 'overall_rating') ? 0 : val;
                        group.querySelectorAll('[data-star-val]').forEach(b => {
                            b.classList.toggle('active', parseInt(b.dataset.starVal, 10) <= formState[key]);
                        });
                    });
                });
            });

            // Tempo
            modal.querySelectorAll('[data-pacing]').forEach(btn => {
                btn.addEventListener('click', () => {
                    formState.pacing_pref = btn.dataset.pacing;
                    modal.querySelectorAll('[data-pacing]').forEach(b => b.classList.toggle('active', b === btn));
                });
            });

            // Multi-Select Chips
            modal.querySelectorAll('[data-chip-set]').forEach(group => {
                const setKey = group.dataset.chipSet;
                group.querySelectorAll('[data-chip-val]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const val = btn.dataset.chipVal;
                        if (formState[setKey].has(val)) {
                            formState[setKey].delete(val);
                            btn.classList.remove('active');
                        } else {
                            formState[setKey].add(val);
                            btn.classList.add('active');
                        }
                    });
                });
            });

            // Absenden
            modal.querySelector('#book-feedback-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                if (!formState.overall_rating || formState.overall_rating < 1) {
                    toast('Bitte wähle mindestens eine Gesamtbewertung (1–5 Sterne).');
                    return;
                }
                const submitBtn = modal.querySelector('#fb-submit');
                submitBtn.disabled = true;
                submitBtn.textContent = 'Wird gespeichert…';

                const payload = {
                    overall_rating: formState.overall_rating,
                    would_read_similar: formState.would_read_similar || formState.overall_rating,
                    pacing_pref: formState.pacing_pref,
                    writing_style_rating: formState.writing_style_rating,
                    characters_rating: formState.characters_rating,
                    plot_rating: formState.plot_rating,
                    atmosphere_rating: formState.atmosphere_rating,
                    ending_rating: formState.ending_rating,
                    emotional_impact: formState.emotional_impact,
                    tone_tags: Array.from(formState.tone_tags),
                    loved_elements: Array.from(formState.loved_elements),
                    disliked_elements: Array.from(formState.disliked_elements),
                    favorite_moment: modal.querySelector('#fb-favorite-moment').value.trim(),
                    wish_for_next: modal.querySelector('#fb-wish-next').value.trim(),
                    general_notes: modal.querySelector('#fb-general-notes').value.trim(),
                };

                try {
                    const res = await api(`/api/books/${book.id}/feedback`, { method: 'PUT', body: payload });
                    book.has_feedback = true;
                    book.user_rating = payload.overall_rating;
                    closeModal();
                    toast(`Feedback gespeichert · ${res?.taste_profile?.filename || 'Geschmacksprofil'} aktualisiert.`);
                    if (onSaved) onSaved(res);
                } catch (err) {
                    toast(err.message || 'Feedback konnte nicht gespeichert werden.');
                    submitBtn.disabled = false;
                    submitBtn.textContent = 'Feedback speichern & Geschmacksprofil aktualisieren';
                }
            });
        },
    });
}
