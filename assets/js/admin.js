import { api, closeModal, esc, openModal, state, toast } from './api.js';
import { renderTopbar, bindTopbarEvents } from './app.js';

export async function renderAdmin(container) {
    container.innerHTML = renderTopbar({ active: 'admin' }) + `
        <main class="page-container">
            <div style="color:var(--ink-muted)">Verwaltung wird geladen…</div>
        </main>
    `;
    bindTopbarEvents({ active: 'admin' });

    let data, tagsData = { tags: [], untagged_count: 0 };
    try {
        [data, tagsData] = await Promise.all([
            api('/api/admin/overview'),
            api('/api/tags').catch(() => ({ tags: [], untagged_count: 0 })),
        ]);
        state.pendingApprovalsCount = data.stats?.pending_approvals || 0;
    } catch (err) {
        toast(err.message);
        return;
    }

    const activeUsers = (data.users || []).filter(u => u.status === 'active');
    const groups = data.groups || [];
    const regMode = data.settings.registration_mode || (data.settings.allow_access_requests ? 'approval' : 'closed');
    const defVis = data.settings.default_upload_visibility || 'private';

    const main = container.querySelector('main');
    main.innerHTML = `
        <div class="admin-grid">
            <section class="panel">
                <h2>Lesezimmer-Einstellungen</h2>
                <form id="admin-settings-form">
                    <div class="field-row">
                        <div class="field">
                            <label>Name der Plattform</label>
                            <input class="input" name="site_name" value="${esc(data.settings.site_name)}" required>
                        </div>
                        <div class="field">
                            <label>Registrierungs-Modus</label>
                            <select class="select" name="registration_mode">
                                <option value="open" ${regMode === 'open' ? 'selected' : ''}>Offene Registrierung (sofort lesen, Upload nur nach Freigabe)</option>
                                <option value="approval" ${regMode === 'approval' ? 'selected' : ''}>Zugangsanfragen (manuelle Konto-Freischaltung)</option>
                                <option value="closed" ${regMode === 'closed' ? 'selected' : ''}>Geschlossen (nur per Einladungslink)</option>
                            </select>
                        </div>
                    </div>
                    <div class="field-row">
                        <div class="field">
                            <label>Standard-Sichtbarkeit beim Buch-Upload</label>
                            <select class="select" name="default_upload_visibility">
                                <option value="private" ${defVis === 'private' ? 'selected' : ''}>Privat (nur für mich)</option>
                                <option value="all" ${defVis === 'all' ? 'selected' : ''}>Alle Mitglieder</option>
                            </select>
                        </div>
                        <div class="field" style="justify-content:flex-end">
                            <span style="font-size:12px;color:var(--ink-muted);margin-bottom:8px">
                                Datenbank: <strong>${esc(data.settings.db_driver.toUpperCase())}</strong> ·
                                Bücher: <strong>${data.stats.total_books}</strong> ·
                                Speicherschutz: <strong>${data.settings.storage_protected ? 'Aktiv (.htaccess)' : 'Prüfen'}</strong>
                            </span>
                        </div>
                    </div>
                    <div style="display:flex;justify-content:flex-end">
                        <button class="btn btn-primary btn-sm" type="submit">Einstellungen speichern</button>
                    </div>
                </form>
            </section>

            <section class="panel">
                <h2>E-Mail-Versand (An Kindle senden)</h2>
                ${(() => {
                    const m = data.mail || {};
                    return `
                <form id="admin-mail-form">
                    ${m.config_override ? '<div class="kindle-warn">Teile der Konfiguration kommen aus <code>config.php</code> und haben Vorrang.</div>' : ''}
                    <div class="field-row">
                        <div class="field"><label>Versandart</label>
                            <select class="select" name="driver">
                                <option value="disabled" ${m.driver === 'disabled' ? 'selected' : ''}>Deaktiviert (nur EPUB-Download)</option>
                                <option value="smtp" ${m.driver === 'smtp' ? 'selected' : ''}>SMTP (empfohlen)</option>
                                <option value="phpmail" ${m.driver === 'phpmail' ? 'selected' : ''}>PHP mail()</option>
                            </select></div>
                        <div class="field"><label>Absender-E-Mail (bei Amazon freigeben)</label><input class="input" type="email" name="from_email" value="${esc(m.from_email || '')}"></div>
                    </div>
                    <div class="field-row">
                        <div class="field"><label>Absender-Name</label><input class="input" name="from_name" value="${esc(m.from_name || 'Bookly')}"></div>
                        <div class="field"><label>Max. Anhang (MB)</label><input class="input" type="number" min="1" max="50" name="max_attachment_mb" value="${esc(m.max_attachment_mb || 25)}"></div>
                    </div>
                    <div class="field-row">
                        <div class="field"><label>SMTP-Host</label><input class="input" name="smtp_host" value="${esc(m.smtp_host || '')}" placeholder="smtp.example.org"></div>
                        <div class="field"><label>Port / Verschlüsselung</label>
                            <div style="display:grid;grid-template-columns:1fr 1.4fr;gap:6px">
                                <input class="input" type="number" name="smtp_port" value="${esc(m.smtp_port || 587)}">
                                <select class="select" name="smtp_encryption">
                                    <option value="tls" ${m.smtp_encryption === 'tls' ? 'selected' : ''}>STARTTLS (587)</option>
                                    <option value="ssl" ${m.smtp_encryption === 'ssl' ? 'selected' : ''}>SSL/TLS (465)</option>
                                    <option value="none" ${m.smtp_encryption === 'none' ? 'selected' : ''}>Keine</option>
                                </select>
                            </div></div>
                    </div>
                    <div class="field-row">
                        <div class="field"><label>SMTP-Benutzername</label><input class="input" name="smtp_user" value="${esc(m.smtp_user || '')}" autocomplete="off"></div>
                        <div class="field"><label>SMTP-Passwort ${m.has_password ? '(gespeichert – leer lassen zum Behalten)' : ''}</label><input class="input" type="password" name="smtp_pass" autocomplete="new-password"></div>
                    </div>
                    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end">
                        <button class="btn btn-primary btn-sm" type="submit">Mail-Einstellungen speichern</button>
                        <input class="input" id="mail-test-to" type="email" placeholder="Test an …" style="max-width:240px">
                        <button class="btn btn-sm" type="button" id="btn-mail-test">Test-E-Mail senden</button>
                    </div>
                </form>`;
                })()}
            </section>

            <section class="panel">
                <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;margin-bottom:14px">
                    <h2 style="margin:0">Einmal-Einladungslinks</h2>
                </div>
                <form id="admin-invite-form" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-bottom:16px">
                    <div class="field" style="margin:0;flex:1;min-width:180px">
                        <label>Notiz (z. B. für wen)</label>
                        <input class="input" name="note" placeholder="z. B. Einladung für Anna">
                    </div>
                    <div class="field" style="margin:0;width:120px">
                        <label>Gültig (Tage)</label>
                        <input class="input" type="number" name="expires_days" value="7" min="1" max="90">
                    </div>
                    <label class="checkbox-row" style="margin-bottom:10px">
                        <input type="checkbox" name="can_upload" checked> Darf Bücher hochladen
                    </label>
                    <button class="btn btn-primary btn-sm" type="submit" style="margin-bottom:2px">Einladungslink erstellen</button>
                </form>
                <div id="new-invite-box" style="display:none;padding:12px 14px;border-radius:10px;background:var(--accent-soft);margin-bottom:14px">
                    <div style="font-size:12px;color:var(--accent);font-weight:600;margin-bottom:4px">Einmal-Link (nur einmalig sichtbar):</div>
                    <div style="display:flex;gap:8px;align-items:center">
                        <input class="input" id="new-invite-url" readonly style="font-size:13px">
                        <button class="btn btn-sm" id="btn-copy-invite" type="button">Kopieren</button>
                    </div>
                </div>
                <table class="data-table">
                    <thead><tr><th>Notiz</th><th>Upload</th><th>Status</th><th>Ablauf</th><th></th></tr></thead>
                    <tbody>
                        ${data.invitations.length === 0 ? '<tr><td colspan="5" style="color:var(--ink-muted)">Noch keine Einladungen erstellt.</td></tr>' : data.invitations.map(inv => `
                            <tr>
                                <td>${esc(inv.note || '–')}</td>
                                <td>${inv.can_upload ? 'Ja' : 'Nur Lesen'}</td>
                                <td>${inv.used_at ? `<span class="status-chip status-active">Genutzt (${esc(inv.used_by_username || '')})</span>` : '<span class="status-chip status-pending">Offen</span>'}</td>
                                <td>${esc(inv.expires_at.slice(0, 10))}</td>
                                <td style="text-align:right">
                                    <button class="btn btn-ghost btn-sm" data-del-inv="${inv.id}">Entfernen</button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </section>

            <section class="panel">
                <h2>Mitglieder verwalten</h2>
                <form id="admin-create-user" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;align-items:end;margin-bottom:18px;padding-bottom:18px;border-bottom:1px solid var(--border)">
                    <div class="field" style="margin:0"><label>Benutzername</label><input class="input" name="username" required minlength="3"></div>
                    <div class="field" style="margin:0"><label>Anzeigename</label><input class="input" name="display_name" required></div>
                    <div class="field" style="margin:0"><label>Passwort</label><input class="input" type="password" name="password" required minlength="8"></div>
                    <div class="field" style="margin:0"><label>Rolle</label>
                        <select class="select" name="role"><option value="reader">Leser</option><option value="admin">Admin</option></select>
                    </div>
                    <label class="checkbox-row" style="margin-bottom:10px"><input type="checkbox" name="can_upload" checked> Upload</label>
                    <button class="btn btn-primary btn-sm" type="submit" style="height:40px">Nutzer anlegen</button>
                </form>

                <table class="data-table">
                    <thead><tr><th>Name</th><th>Rolle</th><th>Status</th><th>Upload-Recht</th><th>Bücher</th><th>Aktionen</th></tr></thead>
                    <tbody>
                        ${data.users.map(u => `
                            <tr>
                                <td>
                                    <strong>${esc(u.display_name)}</strong>
                                    <div style="font-size:12px;color:var(--ink-muted)">@${esc(u.username)} ${u.email ? '· ' + esc(u.email) : ''}</div>
                                </td>
                                <td>${u.role === 'admin' ? 'Admin' : 'Leser'}</td>
                                <td>
                                    <span class="status-chip status-${esc(u.status)}">${u.status === 'active' ? 'Aktiv' : (u.status === 'pending' ? 'Wartet auf Freischaltung' : 'Deaktiviert')}</span>
                                    ${u.status === 'active' && !u.can_upload && u.upload_requested_at ? `
                                        <div style="margin-top:4px">
                                            <span class="status-chip status-pending">Upload angefragt</span>
                                            ${u.upload_request_note ? `<div style="font-size:11.5px;color:var(--ink-muted);margin-top:2px">„${esc(u.upload_request_note)}“</div>` : ''}
                                        </div>
                                    ` : ''}
                                </td>
                                <td>
                                    ${u.role === 'admin' ? '<span style="font-size:12px;color:var(--ink-muted)">Immer (Admin)</span>' : `
                                        <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center">
                                            <button class="btn ${u.can_upload ? 'btn-sm' : 'btn-ghost btn-sm'}" data-toggle-upload="${u.id}" data-cur="${u.can_upload ? '1' : '0'}">
                                                ${u.can_upload ? '✓ Upload erlaubt' : 'Nur Lesen'}
                                            </button>
                                            ${!u.can_upload && u.upload_requested_at ? `
                                                <button class="btn btn-primary btn-sm" data-approve-upload="${u.id}">Freischalten</button>
                                                <button class="btn btn-ghost btn-sm" data-dismiss-upload="${u.id}" title="Anfrage ablehnen">✕</button>
                                            ` : ''}
                                        </div>
                                    `}
                                </td>
                                <td>${u.book_count}</td>
                                <td style="display:flex;gap:6px;flex-wrap:wrap">
                                    ${u.status === 'pending' ? `<button class="btn btn-primary btn-sm" data-approve="${u.id}">Freischalten</button>` : ''}
                                    ${u.id !== state.user.id ? `
                                        <button class="btn btn-ghost btn-sm" data-toggle-status="${u.id}" data-status="${esc(u.status)}">
                                            ${u.status === 'active' ? 'Sperren' : 'Aktivieren'}
                                        </button>
                                        <button class="btn btn-danger btn-sm" data-del-user="${u.id}">Löschen</button>
                                    ` : '<span style="font-size:12px;color:var(--ink-faint)">Du</span>'}
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </section>

            <section class="panel">
                <h2>Lesekreise (Freigabe-Gruppen)</h2>
                <p style="font-size:13px;color:var(--ink-muted);margin-top:-6px;margin-bottom:14px">
                    Bündle Mitglieder in Kreise (z. B. <em>Familie</em> oder <em>Freunde</em>), um private Bücher mit einem Klick an die richtige Gruppe freizugeben.
                </p>
                <form id="admin-create-group" style="margin-bottom:18px;padding-bottom:16px;border-bottom:1px solid var(--border)">
                    <div class="field-row">
                        <div class="field" style="margin:0">
                            <label>Name des Lesekreises</label>
                            <input class="input" name="name" required placeholder="z. B. Familie">
                        </div>
                        <div class="field" style="margin:0">
                            <label>Beschreibung (optional)</label>
                            <input class="input" name="description" placeholder="z. B. Persönliche Bücher für die Familie">
                        </div>
                    </div>
                    <div class="field" style="margin-top:10px;margin-bottom:10px">
                        <label>Mitglieder auswählen</label>
                        <div class="group-chip-list">
                            ${activeUsers.length === 0 ? '<span style="font-size:12px;color:var(--ink-muted)">Keine aktiven Mitglieder.</span>' : activeUsers.map(u => `
                                <label class="checkbox-row" style="font-size:13px">
                                    <input type="checkbox" name="member_ids" value="${u.id}">
                                    ${esc(u.display_name)} <span style="color:var(--ink-faint)">(@${esc(u.username)})</span>
                                </label>
                            `).join('')}
                        </div>
                    </div>
                    <button class="btn btn-primary btn-sm" type="submit">+ Lesekreis anlegen</button>
                </form>

                <table class="data-table">
                    <thead><tr><th>Lesekreis</th><th>Mitglieder</th><th>Geteilte Bücher</th><th></th></tr></thead>
                    <tbody>
                        ${groups.length === 0 ? '<tr><td colspan="4" style="color:var(--ink-muted)">Noch keine Lesekreise angelegt.</td></tr>' : groups.map(g => `
                            <tr>
                                <td>
                                    <strong>${esc(g.name)}</strong>
                                    ${g.description ? `<div style="font-size:12px;color:var(--ink-muted)">${esc(g.description)}</div>` : ''}
                                </td>
                                <td style="font-size:13px">
                                    ${g.members.length === 0 ? '<span style="color:var(--ink-faint)">Keine</span>' : g.members.map(m => `<span class="dossier-tag">${esc(m.display_name)}</span>`).join(' ')}
                                </td>
                                <td>${g.book_count}</td>
                                <td style="text-align:right;white-space:nowrap">
                                    <button class="btn btn-ghost btn-sm" data-edit-group="${g.id}">Bearbeiten</button>
                                    <button class="btn btn-danger btn-sm" data-del-group="${g.id}">Löschen</button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </section>

            <section class="panel">
                <h2>Tag-Verwaltung (Umbenennen & Zusammenführen)</h2>
                <p style="font-size:13px;color:var(--ink-muted);margin-top:-6px;margin-bottom:14px">
                    Vereinheitliche bestehende Tags über alle Bücher hinweg (z. B. <em>Krimis</em> → <em>Krimi</em>). Leeres Ziel-Feld entfernt das Tag.
                </p>
                ${(tagsData.tags || []).length === 0 ? '<p style="font-size:13px;color:var(--ink-muted)">Noch keine Tags in der Bibliothek vergeben.</p>' : `
                    <form id="admin-rename-tag" style="display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-bottom:12px">
                        <div class="field" style="margin:0;min-width:180px">
                            <label>Vorhandenes Tag</label>
                            <select class="select" name="from" required>
                                ${tagsData.tags.map(t => `<option value="${esc(t.name)}">${esc(t.name)} (${t.count})</option>`).join('')}
                            </select>
                        </div>
                        <div class="field" style="margin:0;min-width:180px;flex:1">
                            <label>Neuer Name (leer = entfernen)</label>
                            <input class="input" name="to" placeholder="z. B. Krimi">
                        </div>
                        <button class="btn btn-primary btn-sm" type="submit" style="height:40px">Anwenden</button>
                    </form>
                `}
            </section>
        </div>
    `;

    main.querySelector('#admin-settings-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
            const res = await api('/api/admin/settings', {
                method: 'PUT',
                body: {
                    site_name: fd.get('site_name'),
                    registration_mode: fd.get('registration_mode'),
                    default_upload_visibility: fd.get('default_upload_visibility'),
                },
            });
            state.siteName = res.site_name;
            state.registrationMode = res.registration_mode;
            state.allowAccessRequests = res.allow_access_requests;
            state.defaultUploadVisibility = res.default_upload_visibility;
            document.title = state.siteName;
            toast('Einstellungen gespeichert.');
            renderAdmin(container);
        } catch (err) { toast(err.message); }
    });

    main.querySelector('#admin-mail-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
            await api('/api/admin/mail', { method: 'PUT', body: Object.fromEntries(fd.entries()) });
            toast('Mail-Einstellungen gespeichert.');
            renderAdmin(container);
        } catch (err) { toast(err.message, 5000); }
    });
    main.querySelector('#btn-mail-test').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
            const fd = new FormData(main.querySelector('#admin-mail-form'));
            await api('/api/admin/mail', { method: 'PUT', body: Object.fromEntries(fd.entries()) });
            const res = await api('/api/admin/mail/test', { method: 'POST', body: { to: main.querySelector('#mail-test-to').value } });
            toast(`Test-E-Mail an ${res.to} gesendet.`);
        } catch (err) { toast(err.message, 6000); }
        btn.disabled = false;
    });

    main.querySelector('#admin-invite-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
            const res = await api('/api/admin/invitations', {
                method: 'POST',
                body: {
                    note: fd.get('note'),
                    expires_days: parseInt(fd.get('expires_days'), 10) || 7,
                    can_upload: fd.get('can_upload') === 'on',
                },
            });
            const url = `${window.location.origin}${state.basePath}/#/invite/${res.token}`;
            const box = main.querySelector('#new-invite-box');
            const inp = main.querySelector('#new-invite-url');
            box.style.display = 'block';
            inp.value = url;
            main.querySelector('#btn-copy-invite').onclick = () => {
                navigator.clipboard.writeText(url);
                toast('Einladungslink kopiert.');
            };
            toast('Einladungslink erstellt.');
        } catch (err) { toast(err.message); }
    });

    main.querySelector('#admin-create-user').addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        try {
            await api('/api/admin/users', {
                method: 'POST',
                body: {
                    username: fd.get('username'),
                    display_name: fd.get('display_name'),
                    password: fd.get('password'),
                    role: fd.get('role'),
                    can_upload: fd.get('can_upload') === 'on',
                },
            });
            toast('Benutzer angelegt.');
            renderAdmin(container);
        } catch (err) { toast(err.message); }
    });

    main.querySelectorAll('[data-approve]').forEach(btn => btn.addEventListener('click', async () => {
        await api(`/api/admin/users/${btn.dataset.approve}`, { method: 'PATCH', body: { status: 'active' } });
        toast('Benutzer freigeschaltet.');
        renderAdmin(container);
    }));

    main.querySelectorAll('[data-toggle-status]').forEach(btn => btn.addEventListener('click', async () => {
        const next = btn.dataset.status === 'active' ? 'disabled' : 'active';
        await api(`/api/admin/users/${btn.dataset.toggleStatus}`, { method: 'PATCH', body: { status: next } });
        toast(next === 'active' ? 'Benutzer aktiviert.' : 'Benutzer gesperrt.');
        renderAdmin(container);
    }));

    main.querySelectorAll('[data-toggle-upload]').forEach(btn => btn.addEventListener('click', async () => {
        const next = btn.dataset.cur !== '1';
        await api(`/api/admin/users/${btn.dataset.toggleUpload}`, { method: 'PATCH', body: { can_upload: next } });
        toast('Upload-Recht aktualisiert.');
        renderAdmin(container);
    }));

    main.querySelectorAll('[data-approve-upload]').forEach(btn => btn.addEventListener('click', async () => {
        await api(`/api/admin/users/${btn.dataset.approveUpload}`, { method: 'PATCH', body: { can_upload: true } });
        toast('Upload-Recht freigeschaltet.');
        renderAdmin(container);
    }));

    main.querySelectorAll('[data-dismiss-upload]').forEach(btn => btn.addEventListener('click', async () => {
        await api(`/api/admin/users/${btn.dataset.dismissUpload}`, { method: 'PATCH', body: { dismiss_upload_request: true } });
        toast('Upload-Anfrage abgelehnt.');
        renderAdmin(container);
    }));

    // Lesekreise anlegen, bearbeiten, löschen
    main.querySelector('#admin-create-group')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.target;
        const fd = new FormData(form);
        const memberIds = [...form.querySelectorAll('input[name="member_ids"]:checked')].map(i => parseInt(i.value, 10));
        try {
            await api('/api/admin/groups', {
                method: 'POST',
                body: { name: fd.get('name'), description: fd.get('description'), member_ids: memberIds },
            });
            toast('Lesekreis angelegt.');
            renderAdmin(container);
        } catch (err) { toast(err.message); }
    });

    main.querySelectorAll('[data-edit-group]').forEach(btn => btn.addEventListener('click', () => {
        const g = groups.find(x => x.id === parseInt(btn.dataset.editGroup, 10));
        if (!g) return;
        const mSet = new Set(g.member_ids || []);
        openModal(`
            <div class="modal-header">
                <h2 class="modal-title">Lesekreis bearbeiten</h2>
                <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
            </div>
            <form id="edit-group-form">
                <div class="field"><label>Name</label><input class="input" name="name" value="${esc(g.name)}" required></div>
                <div class="field"><label>Beschreibung</label><input class="input" name="description" value="${esc(g.description || '')}"></div>
                <div class="field">
                    <label>Mitglieder</label>
                    <div class="group-chip-list">
                        ${activeUsers.map(u => `
                            <label class="checkbox-row" style="font-size:13px">
                                <input type="checkbox" name="member_ids" value="${u.id}" ${mSet.has(u.id) ? 'checked' : ''}>
                                ${esc(u.display_name)} <span style="color:var(--ink-faint)">(@${esc(u.username)})</span>
                            </label>
                        `).join('')}
                    </div>
                </div>
                <div class="modal-footer">
                    <button class="btn btn-ghost" type="button" id="m-cancel">Abbrechen</button>
                    <button class="btn btn-primary" type="submit">Speichern</button>
                </div>
            </form>
        `, {
            onMount(modal) {
                modal.querySelector('#m-close').onclick = closeModal;
                modal.querySelector('#m-cancel').onclick = closeModal;
                modal.querySelector('#edit-group-form').addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const fd = new FormData(e.target);
                    const memberIds = [...modal.querySelectorAll('input[name="member_ids"]:checked')].map(i => parseInt(i.value, 10));
                    try {
                        await api(`/api/admin/groups/${g.id}`, {
                            method: 'PUT',
                            body: { name: fd.get('name'), description: fd.get('description'), member_ids: memberIds },
                        });
                        toast('Lesekreis aktualisiert.');
                        closeModal();
                        renderAdmin(container);
                    } catch (err) { toast(err.message); }
                });
            },
        });
    }));

    main.querySelectorAll('[data-del-group]').forEach(btn => btn.addEventListener('click', async () => {
        if (!confirm('Diesen Lesekreis wirklich löschen?')) return;
        await api(`/api/admin/groups/${btn.dataset.delGroup}`, { method: 'DELETE' });
        toast('Lesekreis gelöscht.');
        renderAdmin(container);
    }));

    main.querySelector('#admin-rename-tag')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const from = fd.get('from');
        const to = String(fd.get('to') || '').trim();
        if (!to && !confirm(`Tag „${from}“ wirklich aus allen Büchern entfernen?`)) return;
        try {
            const res = await api('/api/admin/tags/rename', { method: 'POST', body: { from, to } });
            toast(`${res.updated_books} Buch/Bücher aktualisiert.`);
            renderAdmin(container);
        } catch (err) { toast(err.message); }
    });

    main.querySelectorAll('[data-del-user]').forEach(btn => btn.addEventListener('click', async () => {
        if (!confirm('Diesen Benutzer wirklich dauerhaft löschen?')) return;
        await api(`/api/admin/users/${btn.dataset.delUser}`, { method: 'DELETE' });
        toast('Benutzer gelöscht.');
        renderAdmin(container);
    }));

    main.querySelectorAll('[data-del-inv]').forEach(btn => btn.addEventListener('click', async () => {
        await api(`/api/admin/invitations/${btn.dataset.delInv}`, { method: 'DELETE' });
        toast('Einladung entfernt.');
        renderAdmin(container);
    }));
}
