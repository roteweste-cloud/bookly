// Bookly – Hörbuch-Verwaltung (Tab im Buch-Dossier: Multi-File-/Ordner-Upload, SRT-Paarung & Kapitel-Zuordnung)

import { api, esc, toast } from './api.js';
import { formatDurationHuman, matchFilesToChaptersClient } from './audiobook-sync.js';

function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '–';
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function mountAudiobookManagerTab(container, book, { onChanged = null } = {}) {
    container.innerHTML = '<div style="font-size:13.5px;color:var(--ink-muted);padding:12px 0">Hörbuch-Daten werden geladen…</div>';

    let manifestChapters = [];
    let tracks = [];
    let pendingRows = [];
    let isUploading = false;
    let cancelRequested = false;

    async function loadData() {
        const [mRes, abRes] = await Promise.all([
            api(`/api/books/${book.id}/manifest`),
            api(`/api/books/${book.id}/audiobook`),
        ]);
        manifestChapters = mRes.manifest?.chapters || [];
        tracks = abRes.tracks || [];
    }

    try {
        await loadData();
    } catch (err) {
        container.innerHTML = `<div style="color:var(--danger);font-size:13.5px">${esc(err.message)}</div>`;
        return;
    }

    function chapterOptionsHtml(selectedIdx, includeSkip = false) {
        const skipOpt = includeSkip ? `<option value="-1" ${selectedIdx === null ? 'selected' : ''}>— Überspringen —</option>` : '';
        return skipOpt + manifestChapters.map(ch => `
            <option value="${ch.index}" ${Number(selectedIdx) === Number(ch.index) ? 'selected' : ''}>
                ${ch.index + 1}. ${esc(ch.title)}
            </option>
        `).join('');
    }

    function render() {
        const totalDur = tracks.reduce((sum, t) => sum + (Number(t.duration_sec) || 0), 0);
        const totalSize = tracks.reduce((sum, t) => sum + (Number(t.file_size) || 0), 0);
        const srtCount = tracks.filter(t => t.sync_mode === 'srt').length;

        container.innerHTML = `
            <div class="ab-mgr-intro">
                <p style="margin:0 0 10px;font-size:13.5px;color:var(--ink-muted)">
                    Lade kapitelweise Audiodateien (<code>.m4a</code>, <code>.mp3</code>, <code>.ogg</code>, <code>.opus</code>, <code>.wav</code>) sowie optionale Satz-Untertitel (<code>.srt</code> / <code>.vtt</code>) hoch.
                    Gleichnamige Audio- und SRT-Dateien werden automatisch gepaart und den Buchkapiteln zugeordnet.
                </p>
                <div class="ab-mgr-dropzone" id="ab-dropzone">
                    <div style="font-weight:600;margin-bottom:4px">Audiodateien &amp; .srt hier ablegen</div>
                    <div style="font-size:12.5px;color:var(--ink-muted);margin-bottom:10px">Kapitel werden nacheinander hochgeladen – auch für große Hörbücher (&gt;200 MB) geeignet.</div>
                    <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
                        <button class="btn btn-primary btn-sm" id="ab-pick-files" type="button">Dateien auswählen</button>
                        <button class="btn btn-sm" id="ab-pick-folder" type="button">Kapitel-Ordner wählen</button>
                    </div>
                    <input type="file" id="ab-input-files" multiple accept=".m4a,.mp3,.ogg,.opus,.wav,.aac,.webm,.srt,.vtt" hidden>
                    <input type="file" id="ab-input-folder" webkitdirectory multiple hidden>
                </div>
            </div>

            ${pendingRows.length > 0 ? `
                <div class="ab-mgr-queue" id="ab-queue-box">
                    <div class="ab-mgr-section-head">
                        <strong>Zuordnung prüfen (${pendingRows.length} ${pendingRows.length === 1 ? 'Datei' : 'Dateien'})</strong>
                        <div style="display:flex;gap:6px">
                            ${isUploading
                                ? `<button class="btn btn-danger btn-sm" id="ab-cancel-upload" type="button">Abbrechen</button>`
                                : `<button class="btn btn-ghost btn-sm" id="ab-clear-queue" type="button">Leeren</button>
                                   <button class="btn btn-primary btn-sm" id="ab-start-upload" type="button">Jetzt hochladen</button>`
                            }
                        </div>
                    </div>
                    <div id="ab-upload-progress" style="display:${isUploading ? 'block' : 'none'};margin-bottom:10px">
                        <div class="progress-track"><div class="progress-fill" id="ab-upload-bar" style="width:0%"></div></div>
                        <div id="ab-upload-label" style="font-size:12px;color:var(--ink-muted);margin-top:4px"></div>
                    </div>
                    <div class="ab-mgr-table-wrap">
                        <table class="ab-mgr-table">
                            <thead>
                                <tr>
                                    <th>Datei</th>
                                    <th>Größe</th>
                                    <th>Zielkapitel</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${pendingRows.map((r, i) => `
                                    <tr data-qrow="${i}">
                                        <td>
                                            <div class="ab-mgr-fname">${esc(r.audioFile ? r.audioFile.name : r.srtFile.name)}</div>
                                            ${r.kind === 'audio' && r.srtFile
                                                ? `<span class="ab-badge ab-badge-srt">✓ + ${esc(r.srtFile.name)}</span>`
                                                : (r.kind === 'srt'
                                                    ? `<span class="ab-badge ab-badge-srt">Nur .srt nachladen</span>`
                                                    : `<span class="ab-badge ab-badge-est">Ohne .srt (Schätzung)</span>`)}
                                        </td>
                                        <td style="white-space:nowrap;font-size:12px;color:var(--ink-muted)">${formatBytes(r.audioFile ? r.audioFile.size : r.srtFile.size)}</td>
                                        <td>
                                            <select class="select ab-mgr-select" data-qsel="${i}" ${isUploading ? 'disabled' : ''}>
                                                ${chapterOptionsHtml(r.chapterIndex, true)}
                                            </select>
                                        </td>
                                        <td class="ab-mgr-status" data-qstatus="${i}">${esc(r.statusText || 'Bereit')}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            ` : ''}

            <div class="ab-mgr-existing" style="margin-top:18px">
                <div class="ab-mgr-section-head">
                    <div>
                        <strong>Vorhandene Hörbuch-Kapitel (${tracks.length})</strong>
                        ${tracks.length > 0 ? `<div style="font-size:12px;color:var(--ink-muted)">Gesamt: ${formatDurationHuman(totalDur)} · ${formatBytes(totalSize)} · ${srtCount}/${tracks.length} satzgenau (.srt)</div>` : ''}
                    </div>
                    ${tracks.length > 0 ? `<button class="btn btn-danger btn-sm" id="ab-delete-all" type="button">Alle entfernen</button>` : ''}
                </div>

                ${tracks.length === 0 ? `
                    <p style="font-size:13px;color:var(--ink-muted);margin:8px 0 0">Noch keine Hörbuch-Kapitel hochgeladen.</p>
                ` : `
                    <div class="ab-mgr-table-wrap">
                        <table class="ab-mgr-table">
                            <thead>
                                <tr>
                                    <th>Buchkapitel</th>
                                    <th>Audio &amp; Dauer</th>
                                    <th>Sync</th>
                                    <th>Aktionen</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${tracks.map(t => `
                                    <tr>
                                        <td>
                                            <select class="select ab-mgr-select" data-reassign-track="${t.id}">
                                                ${chapterOptionsHtml(t.chapter_index, false)}
                                            </select>
                                        </td>
                                        <td>
                                            <div class="ab-mgr-fname" title="${esc(t.audio_filename)}">${esc(t.audio_filename)}</div>
                                            <div style="font-size:11.5px;color:var(--ink-muted)">${formatDurationHuman(t.duration_sec)} · ${formatBytes(t.file_size)}</div>
                                        </td>
                                        <td>
                                            ${t.sync_mode === 'srt'
                                                ? `<span class="ab-badge ab-badge-srt" title="${t.cue_count} Sätze ausgerichtet">✓ Satzgenau (${Math.round((t.match_ratio || 0) * 100)}%)</span>`
                                                : `<span class="ab-badge ab-badge-est">≈ Geschätzt</span>`}
                                        </td>
                                        <td style="white-space:nowrap">
                                            <button class="btn btn-ghost btn-sm" data-upload-srt-ch="${t.chapter_index}" type="button" title=".srt/.vtt für dieses Kapitel hochladen">${t.has_srt ? '.srt ersetzen' : '+ .srt'}</button>
                                            <button class="btn btn-danger btn-sm" data-del-track="${t.id}" type="button" title="Track löschen">🗑</button>
                                        </td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                `}
                <input type="file" id="ab-single-srt-input" accept=".srt,.vtt" hidden>
            </div>
        `;

        // Events verdrahten
        const dz = container.querySelector('#ab-dropzone');
        const filesInp = container.querySelector('#ab-input-files');
        const folderInp = container.querySelector('#ab-input-folder');

        const handlePickedFiles = (fileList) => {
            if (!fileList || fileList.length === 0) return;
            const matched = matchFilesToChaptersClient(fileList, manifestChapters);
            if (matched.length === 0) {
                toast('Keine unterstützten Audio- oder .srt-Dateien gefunden.');
                return;
            }
            pendingRows = matched.map(r => ({ ...r, statusText: 'Bereit' }));
            render();
        };

        container.querySelector('#ab-pick-files')?.addEventListener('click', () => filesInp.click());
        container.querySelector('#ab-pick-folder')?.addEventListener('click', () => folderInp.click());
        filesInp?.addEventListener('change', () => handlePickedFiles(filesInp.files));
        folderInp?.addEventListener('change', () => handlePickedFiles(folderInp.files));
        dz?.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
        dz?.addEventListener('dragleave', () => dz.classList.remove('dragover'));
        dz?.addEventListener('drop', (e) => {
            e.preventDefault();
            dz.classList.remove('dragover');
            handlePickedFiles(e.dataTransfer.files);
        });

        container.querySelectorAll('[data-qsel]').forEach(sel => sel.addEventListener('change', () => {
            const idx = parseInt(sel.dataset.qsel, 10);
            const val = parseInt(sel.value, 10);
            if (pendingRows[idx]) {
                pendingRows[idx].chapterIndex = val >= 0 ? val : null;
            }
        }));

        container.querySelector('#ab-clear-queue')?.addEventListener('click', () => {
            pendingRows = [];
            render();
        });

        container.querySelector('#ab-cancel-upload')?.addEventListener('click', () => {
            cancelRequested = true;
            toast('Upload wird nach aktuellem Kapitel gestoppt…');
        });

        container.querySelector('#ab-start-upload')?.addEventListener('click', async () => {
            const active = pendingRows.filter(r => r.chapterIndex !== null && r.chapterIndex >= 0);
            if (active.length === 0) {
                toast('Bitte mindestens einer Datei ein Zielkapitel zuordnen.');
                return;
            }
            isUploading = true;
            cancelRequested = false;
            render();

            const bar = container.querySelector('#ab-upload-bar');
            const lbl = container.querySelector('#ab-upload-label');
            let doneCount = 0;
            let errCount = 0;

            for (let i = 0; i < pendingRows.length; i++) {
                if (cancelRequested) break;
                const row = pendingRows[i];
                const stCell = container.querySelector(`[data-qstatus="${i}"]`);
                if (row.chapterIndex === null || row.chapterIndex < 0) {
                    row.statusText = 'Übersprungen';
                    if (stCell) stCell.textContent = row.statusText;
                    continue;
                }

                row.statusText = 'Lädt hoch…';
                if (stCell) stCell.textContent = row.statusText;
                if (lbl) lbl.textContent = `Kapitel ${doneCount + 1} von ${active.length}: ${row.audioFile ? row.audioFile.name : row.srtFile.name}`;

                try {
                    const fd = new FormData();
                    if (row.kind === 'audio') {
                        fd.append('chapter_index', String(row.chapterIndex));
                        fd.append('audio', row.audioFile);
                        if (row.srtFile) fd.append('srt', row.srtFile);
                        const res = await api(`/api/books/${book.id}/audiobook/tracks`, {
                            method: 'POST',
                            body: fd,
                            isFormData: true,
                        });
                        if (res.tracks) tracks = res.tracks;
                    } else {
                        fd.append('srt', row.srtFile);
                        const res = await api(`/api/books/${book.id}/audiobook/tracks/${row.chapterIndex}/srt`, {
                            method: 'POST',
                            body: fd,
                            isFormData: true,
                        });
                        if (res.tracks) tracks = res.tracks;
                    }
                    row.statusText = '✓ Fertig';
                    if (stCell) stCell.textContent = row.statusText;
                } catch (err) {
                    errCount++;
                    row.statusText = `✗ ${err.message}`;
                    if (stCell) stCell.textContent = row.statusText;
                }

                doneCount++;
                if (bar) bar.style.width = `${Math.round((doneCount / active.length) * 100)}%`;
            }

            isUploading = false;
            if (errCount === 0 && !cancelRequested) {
                pendingRows = [];
                toast(`${doneCount} Hörbuch-${doneCount === 1 ? 'Kapitel' : 'Kapitel'} erfolgreich hochgeladen.`);
            } else {
                toast(`Upload beendet (${doneCount - errCount} OK, ${errCount} Fehler).`, 5000);
            }
            await loadData().catch(() => {});
            render();
            if (onChanged) onChanged();
        });

        // Vorhandene Tracks neu zuordnen
        container.querySelectorAll('[data-reassign-track]').forEach(sel => sel.addEventListener('change', async () => {
            const trackId = parseInt(sel.dataset.reassignTrack, 10);
            const newCh = parseInt(sel.value, 10);
            try {
                const res = await api(`/api/books/${book.id}/audiobook/tracks/${trackId}`, {
                    method: 'PATCH',
                    body: { chapter_index: newCh },
                });
                tracks = res.tracks || tracks;
                toast('Kapitelzuordnung aktualisiert.');
                render();
                if (onChanged) onChanged();
            } catch (err) {
                toast(err.message);
                render();
            }
        }));

        // Einzelnes .srt nachladen
        let srtTargetCh = null;
        const singleSrtInp = container.querySelector('#ab-single-srt-input');
        container.querySelectorAll('[data-upload-srt-ch]').forEach(btn => btn.addEventListener('click', () => {
            srtTargetCh = parseInt(btn.dataset.uploadSrtCh, 10);
            singleSrtInp.value = '';
            singleSrtInp.click();
        }));
        singleSrtInp?.addEventListener('change', async () => {
            const f = singleSrtInp.files?.[0];
            if (!f || srtTargetCh === null) return;
            const fd = new FormData();
            fd.append('srt', f);
            try {
                const res = await api(`/api/books/${book.id}/audiobook/tracks/${srtTargetCh}/srt`, {
                    method: 'POST',
                    body: fd,
                    isFormData: true,
                });
                tracks = res.tracks || tracks;
                toast('SRT-Synchronisation gespeichert.');
                render();
                if (onChanged) onChanged();
            } catch (err) {
                toast(err.message);
            }
        });

        // Einzelnen Track löschen
        container.querySelectorAll('[data-del-track]').forEach(btn => btn.addEventListener('click', async () => {
            const id = parseInt(btn.dataset.delTrack, 10);
            if (!confirm('Dieses Hörbuch-Kapitel wirklich entfernen?')) return;
            try {
                const res = await api(`/api/books/${book.id}/audiobook/tracks/${id}`, { method: 'DELETE' });
                tracks = res.tracks || [];
                toast('Hörbuch-Kapitel entfernt.');
                render();
                if (onChanged) onChanged();
            } catch (err) { toast(err.message); }
        }));

        // Alle Tracks löschen
        container.querySelector('#ab-delete-all')?.addEventListener('click', async () => {
            if (!confirm('Wirklich das gesamte Hörbuch (alle Audiodateien & .srt) für dieses Buch löschen?')) return;
            try {
                await api(`/api/books/${book.id}/audiobook`, { method: 'DELETE' });
                tracks = [];
                toast('Hörbuch entfernt.');
                render();
                if (onChanged) onChanged();
            } catch (err) { toast(err.message); }
        });
    }

    render();
}
