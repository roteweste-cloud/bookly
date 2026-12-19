import { api, apiUrl, closeModal, esc, openModal, toast } from './api.js';

const FORMAT_HINT = {
    md: 'Wird automatisch als Kindle-EPUB (mit Cover & Inhaltsverzeichnis) erzeugt – optimal für alle Kindle-Generationen inkl. Oasis.',
    mdzip: 'Wird automatisch als Kindle-EPUB (mit Bildern, Cover & Inhaltsverzeichnis) erzeugt – optimal für alle Kindle-Generationen inkl. Oasis.',
};

async function loadConfig() {
    return api('/api/kindle/config');
}

function senderBox(cfg) {
    if (!cfg.from_email) return '';
    return `
        <details class="kindle-help" ${cfg.devices.length ? '' : 'open'}>
            <summary>Einmalige Einrichtung bei Amazon</summary>
            <ol>
                <li>Amazon → <em>Meine Inhalte und Geräte → Einstellungen → Einstellungen für persönliche Dokumente</em>.</li>
                <li>Unter <em>Genehmigte E-Mail-Adressen</em> diese Absenderadresse hinzufügen:</li>
            </ol>
            <div class="kindle-sender">
                <code>${esc(cfg.from_email)}</code>
                <button class="btn btn-sm" type="button" id="kindle-copy-sender">Kopieren</button>
            </div>
            <p class="kindle-muted">Die @kindle.com-Adresse deines Geräts findest du bei <em>Geräte → Kindle → E-Mail-Adresse</em>.</p>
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
            <h2 class="modal-title">Kindle-Geräte</h2>
            <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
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
