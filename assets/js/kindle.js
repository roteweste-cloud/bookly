import { api, apiUrl, closeModal, esc, openModal, toast } from './api.js';

const FORMAT_HINT = {
    md: 'Wird automatisch als Kindle-EPUB (mit Cover & Inhaltsverzeichnis) erzeugt – optimal für alle Kindle-Generationen inkl. Oasis.',
    mdzip: 'Wird automatisch als Kindle-EPUB (mit Bildern, Cover & Inhaltsverzeichnis) erzeugt – optimal für alle Kindle-Generationen inkl. Oasis.',
};

const AMAZON_PDOC_URL = 'https://www.amazon.de/hz/mycd/preferences/myx#/home/settings/pdoc';
const AMAZON_READER_LIBRARY_URL = 'https://lesen.amazon.de/kindle-library';
const AMAZON_SEARCH_BASE = 'https://lesen.amazon.de/kindle-library/search?libraryType=BOOKS&sortType=title&querySize=50';

async function loadConfig() {
    return api('/api/kindle/config');
}

function senderBox(cfg) {
    if (!cfg.from_email) return '';
    return `
        <details class="kindle-help" ${cfg.devices.length ? '' : 'open'}>
            <summary>Wichtig: Einmalige Einrichtung bei Amazon (verhindert Fehler E014)</summary>
            <ol>
                <li>Öffne <a href="${AMAZON_PDOC_URL}" target="_blank" rel="noopener">Amazon → Einstellungen für persönliche Dokumente ↗</a>.</li>
                <li>Trage unter <em>Liste der genehmigten E-Mail-Adressen für persönliche Dokumente</em> exakt diese Absenderadresse ein (bei mehreren Amazon-Konten in jedem Konto einzeln!):</li>
            </ol>
            <div class="kindle-sender">
                <code>${esc(cfg.from_email)}</code>
                <button class="btn btn-sm" type="button" id="kindle-copy-sender">Kopieren</button>
            </div>
            <p class="kindle-muted">Hinweis: Auch wenn es deine eigene Amazon-Login-E-Mail ist, muss sie dort explizit eingetragen sein – sonst lehnt Amazon die Zustellung mit <strong>E014</strong> ab.</p>
        </details>`;
}

function bindCopy(modal, cfg) {
    modal.querySelector('#kindle-copy-sender')?.addEventListener('click', () => {
        navigator.clipboard?.writeText(cfg.from_email);
        toast('Absenderadresse kopiert.');
    });
}

export async function openKindleSendModal(book) {
    let cfg;
    try {
        cfg = await loadConfig();
    } catch (err) {
        toast(err.message);
        return;
    }
    const isPdf = book.format === 'pdf';
    const isEpub = book.format === 'epub';
    const dev = cfg.devices;

    openModal(`
        <div class="modal-header">
            <h2 class="modal-title">An Kindle senden</h2>
            <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
        </div>
        <p class="kindle-book"><strong>${esc(book.title)}</strong>${book.author ? ` · ${esc(book.author)}` : ''}</p>

        ${!cfg.mail_enabled ? `<div class="kindle-warn">Der E-Mail-Versand ist noch nicht eingerichtet${cfg.is_admin ? ' – aktiviere ihn unter <em>Verwaltung → E-Mail-Versand</em>' : ' – bitte den Administrator darum'}. Du kannst das Kindle-EPUB trotzdem herunterladen.</div>` : ''}

        <div class="field">
            <label>Kindle-Gerät</label>
            ${dev.length ? `
                <select class="select" id="kindle-device">
                    ${dev.map(d => `<option value="${esc(d.id)}" ${d.is_default ? 'selected' : ''}>${esc(d.name)} (${esc(d.email)})</option>`).join('')}
                </select>` : `<div class="kindle-muted">Noch kein Gerät hinterlegt.</div>`}
            <button class="btn btn-ghost btn-sm" type="button" id="kindle-manage" style="align-self:flex-start">${dev.length ? 'Geräte verwalten' : '+ Kindle-Gerät hinzufügen'}</button>
        </div>

        ${isPdf ? `
            <div class="field">
                <label class="checkbox-row"><input type="radio" name="kmode" value="original" checked> Original-Layout beibehalten</label>
                <label class="checkbox-row"><input type="radio" name="kmode" value="convert"> Für Kindle-Reflow konvertieren (Betreff „Convert“)</label>
            </div>` : isEpub ? `
            <div class="field">
                <label class="checkbox-row"><input type="radio" name="kmode" value="original" checked> Original-EPUB senden (empfohlen)</label>
                <label class="checkbox-row"><input type="radio" name="kmode" value="rebuild"> Neu als Kindle-EPUB aufbereiten (Bookly-Metadaten & -Cover)</label>
            </div>` : `<p class="kindle-muted">${esc(FORMAT_HINT[book.format] || '')}</p>`}

        ${senderBox(cfg)}
        <div id="kindle-history" class="kindle-muted"></div>

        <div class="modal-footer">
            ${!isPdf ? `<a class="btn" id="kindle-download" href="#">Kindle-EPUB herunterladen</a>` : ''}
            <button class="btn btn-primary" id="kindle-send" ${(!cfg.mail_enabled || !dev.length) ? 'disabled' : ''}>An Kindle senden</button>
        </div>
        <p class="kindle-muted">Bei Dateien über ${cfg.max_attachment_mb} MB: EPUB herunterladen und über <a href="https://www.amazon.de/sendtokindle" target="_blank" rel="noopener">amazon.de/sendtokindle</a> senden.</p>
    `, {
        onMount(modal) {
            modal.querySelector('#m-close').onclick = closeModal;
            bindCopy(modal, cfg);
            const mode = () => modal.querySelector('input[name="kmode"]:checked')?.value || 'auto';

            modal.querySelector('#kindle-manage').onclick = () => {
                openKindleDevicesModal(() => openKindleSendModal(book));
            };
            const dl = modal.querySelector('#kindle-download');
            if (dl) {
                dl.addEventListener('click', () => {
                    dl.setAttribute('href', apiUrl(`/api/books/${book.id}/export/epub${mode() === 'rebuild' ? '?rebuild=1' : ''}`));
                });
            }
            api(`/api/books/${book.id}/kindle/history`).then(res => {
                const last = (res.history || []).find(h => h.status === 'sent');
                if (last) {
                    modal.querySelector('#kindle-history').textContent =
                        `Zuletzt gesendet an „${last.device_name}“ am ${new Date(last.created_at.replace(' ', 'T') + 'Z').toLocaleString('de-DE')}.`;
                }
            }).catch(() => {});

            modal.querySelector('#kindle-send').onclick = async (e) => {
                const btn = e.currentTarget;
                btn.disabled = true;
                btn.textContent = 'Wird gesendet…';
                try {
                    const res = await api(`/api/books/${book.id}/kindle/send`, {
                        method: 'POST',
                        body: { device_id: modal.querySelector('#kindle-device')?.value, mode: mode() },
                    });
                    toast(`„${book.title}“ wurde an ${res.device} gesendet – erscheint nach dem nächsten WLAN-Sync.`, 5000);
                    closeModal();
                } catch (err) {
                    toast(err.message, 6000);
                    btn.disabled = false;
                    btn.textContent = 'An Kindle senden';
                }
            };
        },
    });
}

export async function openKindleDevicesModal(onDone = null) {
    let cfg;
    try {
        cfg = await loadConfig();
    } catch (err) {
        toast(err.message);
        return;
    }
    let devices = cfg.devices.map(d => ({ ...d }));

    const paint = (modal) => {
        modal.querySelector('#kdev-list').innerHTML = devices.length ? devices.map((d, i) => `
            <div class="kindle-device-row">
                <input class="input" data-k="name" data-i="${i}" value="${esc(d.name)}" placeholder="Name (z. B. Mein Oasis)">
                <input class="input" data-k="email" data-i="${i}" value="${esc(d.email)}" placeholder="name_1234@kindle.com" type="email">
                <label class="checkbox-row"><input type="radio" name="kdef" data-def="${i}" ${d.is_default ? 'checked' : ''}> Standard</label>
                <button class="btn btn-danger btn-sm" type="button" data-del="${i}">✕</button>
            </div>`).join('') : '<p class="kindle-muted">Noch keine Geräte.</p>';
        modal.querySelectorAll('[data-k]').forEach(inp => inp.addEventListener('input', () => { devices[+inp.dataset.i][inp.dataset.k] = inp.value; }));
        modal.querySelectorAll('[data-def]').forEach(r => r.addEventListener('change', () => { devices.forEach((d, i) => { d.is_default = i === +r.dataset.def; }); }));
        modal.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => { devices.splice(+b.dataset.del, 1); paint(modal); }));
    };

    openModal(`
        <div class="modal-header">
            <h2 class="modal-title">Kindle-Geräte &amp; Amazon-Sync</h2>
            <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px;padding:10px 12px;border:1px solid var(--border);border-radius:var(--radius-sm)">
            <div>
                <strong style="font-size:13.5px">Amazon-Kindle-Bibliothek verknüpfen</strong>
                <div class="kindle-muted">Alle deine gekauften Kindle-Bücher inkl. Cover &amp; ASIN nach Bookly übernehmen.</div>
            </div>
            <button class="btn btn-sm" type="button" id="kdev-open-sync">Bibliothek synchronisieren</button>
        </div>
        <div id="kdev-list"></div>
        <button class="btn btn-sm" type="button" id="kdev-add">+ Gerät hinzufügen</button>
        ${senderBox({ ...cfg, devices: [] })}
        <div class="modal-footer"><button class="btn btn-primary" id="kdev-save">Speichern</button></div>
    `, {
        onMount(modal) {
            modal.querySelector('#m-close').onclick = closeModal;
            bindCopy(modal, cfg);
            paint(modal);
            modal.querySelector('#kdev-open-sync').onclick = () => {
                openKindleLibrarySyncModal(onDone);
            };
            modal.querySelector('#kdev-add').onclick = () => {
                devices.push({ id: '', name: '', email: '', is_default: devices.length === 0 });
                paint(modal);
            };
            modal.querySelector('#kdev-save').onclick = async () => {
                try {
                    await api('/api/kindle/devices', { method: 'PUT', body: { devices } });
                    toast('Kindle-Geräte gespeichert.');
                    closeModal();
                    if (onDone) onDone();
                } catch (err) { toast(err.message, 5000); }
            };
        },
    });
}

export function openKindleLibrarySyncModal(onImported = null) {
    const collected = new Map(); // key (asin or title|author) -> item
    let nextToken = '';
    let includeSamples = false;

    const amazonUrl = () => nextToken
        ? `${AMAZON_SEARCH_BASE}&paginationToken=${encodeURIComponent(nextToken)}`
        : AMAZON_SEARCH_BASE;

    const getVisibleItems = () => [...collected.values()].filter(b => includeSamples || !b.is_sample);

    openModal(`
        <div class="modal-header">
            <h2 class="modal-title">Amazon-Kindle-Bibliothek importieren</h2>
            <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
        </div>
        <div class="kindle-sync-steps">
            <div class="kindle-sync-step">
                <span class="kindle-step-num">1</span>
                <div>
                    <strong>Amazon-Bücherliste im Browser öffnen:</strong>
                    <div class="kindle-muted" style="margin:3px 0 8px">Funktioniert in Edge, Chrome, Firefox &amp; Safari – ohne Erweiterung, ohne Lesezeichen, ohne Konsole. Du musst nur im Browser bei Amazon.de angemeldet sein.</div>
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                        <a class="btn btn-primary btn-sm" id="ksync-open-amazon" href="${AMAZON_SEARCH_BASE}" target="_blank" rel="noopener">Amazon-Liste öffnen (Seite 1) ↗</a>
                        <a class="btn btn-ghost btn-sm" href="${AMAZON_READER_LIBRARY_URL}" target="_blank" rel="noopener">Oder lesen.amazon.de öffnen ↗</a>
                    </div>
                </div>
            </div>
            <div class="kindle-sync-step">
                <span class="kindle-step-num">2</span>
                <div>
                    <strong>Text kopieren &amp; hier einfügen</strong> <span class="kindle-muted">(im neuen Amazon-Tab einfach <code>Strg+A</code> → <code>Strg+C</code> drücken)</span>
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px">
                        <button class="btn btn-primary btn-sm" type="button" id="ksync-paste-btn">Aus Zwischenablage einfügen</button>
                        <input type="file" id="ksync-file" accept=".json,.html,.htm,application/json,text/html" hidden>
                        <button class="btn btn-sm" type="button" id="ksync-pick-file">Oder Datei wählen (.json / .html)</button>
                    </div>
                    <textarea class="textarea" id="ksync-json" style="margin-top:8px;min-height:66px;font-family:var(--font-mono);font-size:12px" placeholder="Alternativ hier mit Strg+V einfügen…"></textarea>
                    <div style="margin-top:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                        <button class="btn btn-sm" type="button" id="ksync-preview-btn">Hinzufügen &amp; prüfen</button>
                        <span id="ksync-next-hint" class="kindle-muted"></span>
                    </div>
                </div>
            </div>
        </div>

        <div id="ksync-preview-area" style="display:none;margin-top:14px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                <strong id="ksync-summary"></strong>
                <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
                    <label class="checkbox-row" style="font-size:12.5px">
                        <input type="checkbox" id="ksync-show-samples"> Leseproben anzeigen
                    </label>
                    <label class="checkbox-row" style="font-size:12.5px">
                        <input type="checkbox" id="ksync-select-all" checked> Alle neuen auswählen
                    </label>
                </div>
            </div>
            <div id="ksync-list" class="kindle-sync-list"></div>
            <div class="modal-footer" style="margin-top:12px">
                <button class="btn btn-primary" type="button" id="ksync-import-btn">Ausgewählte Bücher übernehmen</button>
            </div>
        </div>
    `, {
        wide: true,
        onMount(modal) {
            modal.querySelector('#m-close').onclick = closeModal;
            const jsonEl = modal.querySelector('#ksync-json');
            const fileEl = modal.querySelector('#ksync-file');
            const openBtn = modal.querySelector('#ksync-open-amazon');
            const nextHint = modal.querySelector('#ksync-next-hint');

            const renderPreview = () => {
                const all = [...collected.values()];
                const visible = getVisibleItems();
                const sampleCount = all.filter(b => b.is_sample).length;
                const newCount = visible.filter(b => b.status === 'new').length;
                const enrichCount = visible.filter(b => b.status === 'enrich').length;
                const existsCount = visible.filter(b => b.status === 'exists').length;
                modal.querySelector('#ksync-summary').textContent =
                    `${visible.length} Bücher: ${newCount} neu · ${enrichCount} ergänzbar · ${existsCount} bereits im Regal`
                    + (sampleCount > 0 && !includeSamples ? ` (${sampleCount} Leseproben ausgeblendet)` : '');
                const list = modal.querySelector('#ksync-list');
                list.innerHTML = visible.map((b, i) => `
                    <label class="kindle-sync-row">
                        <input type="checkbox" data-ksync-idx="${i}" ${b.status !== 'exists' && !b.is_sample ? 'checked' : ''}>
                        ${b.cover_url ? `<img src="${esc(b.cover_url)}" alt="" class="kindle-sync-thumb">` : '<span class="kindle-sync-thumb"></span>'}
                        <span style="min-width:0;flex:1">
                            <strong style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.title)}</strong>
                            <span class="kindle-muted">${esc(b.author || 'Unbekannter Autor')}${b.asin ? ` · ${esc(b.asin)}` : ''}${b.is_sample ? ' · Leseprobe' : ''}</span>
                        </span>
                        <span class="status-chip ${b.status === 'new' ? 'status-active' : 'status-pending'}">
                            ${b.status === 'new' ? 'Neu' : (b.status === 'enrich' ? 'Cover/ASIN ergänzen' : 'Im Regal')}
                        </span>
                    </label>
                `).join('');
                modal.querySelector('#ksync-preview-area').style.display = 'block';
            };

            const ingestResponse = (res) => {
                for (const b of (res.books || [])) {
                    const key = b.asin || `${b.title}|${b.author}`.toLowerCase();
                    if (!collected.has(key)) collected.set(key, b);
                }
                nextToken = res.next_token || '';
                if (nextToken) {
                    openBtn.href = amazonUrl();
                    openBtn.textContent = `Nächste Amazon-Seite öffnen (ab #${collected.size + 1}) ↗`;
                    nextHint.textContent = `Es gibt noch weitere Bücher! Klicke oben auf „Nächste Amazon-Seite öffnen“, kopiere erneut (Strg+A → Strg+C) und füge ein.`;
                } else {
                    openBtn.href = AMAZON_SEARCH_BASE;
                    openBtn.textContent = 'Amazon-Liste öffnen (Seite 1) ↗';
                    nextHint.textContent = 'Alle Bücher dieser Liste sind erfasst.';
                }
                jsonEl.value = '';
                renderPreview();
            };

            const runPreviewFromText = async (raw) => {
                if (!raw.trim()) {
                    toast('Bitte zuerst Text aus Amazon einfügen oder eine Datei wählen.');
                    return;
                }
                const btn = modal.querySelector('#ksync-preview-btn');
                btn.disabled = true;
                btn.textContent = 'Wird geprüft…';
                try {
                    const res = await api('/api/kindle/library/preview', { method: 'POST', body: { raw } });
                    ingestResponse(res);
                } catch (err) {
                    toast(err.message, 5000);
                } finally {
                    btn.disabled = false;
                    btn.textContent = 'Hinzufügen & prüfen';
                }
            };

            modal.querySelector('#ksync-pick-file').onclick = () => fileEl.click();
            fileEl.onchange = async () => {
                const f = fileEl.files?.[0];
                if (!f) return;
                const fd = new FormData();
                fd.append('file', f);
                try {
                    const res = await api('/api/kindle/library/preview', { method: 'POST', body: fd, isFormData: true });
                    ingestResponse(res);
                } catch (err) {
                    toast(err.message, 5000);
                }
                fileEl.value = '';
            };

            modal.querySelector('#ksync-paste-btn').onclick = async () => {
                try {
                    const txt = await navigator.clipboard.readText();
                    if (txt && txt.trim()) {
                        await runPreviewFromText(txt);
                        return;
                    }
                } catch { /* fallback to manual paste */ }
                toast('Bitte mit Strg+V in das Textfeld einfügen und „Hinzufügen & prüfen“ klicken.');
                jsonEl.focus();
            };

            modal.querySelector('#ksync-preview-btn').onclick = () => runPreviewFromText(jsonEl.value);
            modal.querySelector('#ksync-show-samples').onchange = (e) => {
                includeSamples = e.target.checked;
                renderPreview();
            };
            modal.querySelector('#ksync-select-all').onchange = (e) => {
                const visible = getVisibleItems();
                modal.querySelectorAll('[data-ksync-idx]').forEach(cb => {
                    const item = visible[+cb.dataset.ksyncIdx];
                    if (item && item.status !== 'exists') cb.checked = e.target.checked;
                });
            };

            modal.querySelector('#ksync-import-btn').onclick = async (e) => {
                const visible = getVisibleItems();
                const selected = [...modal.querySelectorAll('[data-ksync-idx]:checked')].map(cb => visible[+cb.dataset.ksyncIdx]);
                if (selected.length === 0) {
                    toast('Bitte mindestens ein Buch auswählen.');
                    return;
                }
                const btn = e.currentTarget;
                btn.disabled = true;
                btn.textContent = `Importiere ${selected.length} Bücher (inkl. Cover)…`;
                try {
                    const res = await api('/api/kindle/library/import', { method: 'POST', body: { books: selected, enrich_existing: true } });
                    toast(`Amazon-Sync fertig: ${res.created} neu, ${res.enriched} ergänzt.`, 5000);
                    closeModal();
                    if (onImported) onImported();
                } catch (err) {
                    toast(err.message, 6000);
                    btn.disabled = false;
                    btn.textContent = 'Ausgewählte Bücher übernehmen';
                }
            };
        },
    });
}
