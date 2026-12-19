import { api, apiUrl, closeModal, esc, openModal, toast } from './api.js';

const FORMAT_HINT = {
    md: 'Wird automatisch als Kindle-EPUB (mit Cover & Inhaltsverzeichnis) erzeugt – optimal für alle Kindle-Generationen inkl. Oasis.',
    mdzip: 'Wird automatisch als Kindle-EPUB (mit Bildern, Cover & Inhaltsverzeichnis) erzeugt – optimal für alle Kindle-Generationen inkl. Oasis.',
};

const AMAZON_PDOC_URL = 'https://www.amazon.de/hz/mycd/preferences/myx#/home/settings/pdoc';
const AMAZON_READER_LIBRARY_URL = 'https://read.amazon.de/kindle-library';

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

function buildAmazonSyncBookmarklet() {
    // Läuft direkt auf read.amazon.de/kindle-library in der eingeloggten Browser-Session (100 % same-origin, kein Passwort in Bookly)
    const code = `(async()=>{
if(!/read\\.amazon\\./i.test(location.hostname)){
  if(confirm('Dieses Lesezeichen funktioniert auf deiner Amazon Kindle-Bibliothek (read.amazon.de). Jetzt öffnen?')){
    location.href='${AMAZON_READER_LIBRARY_URL}';
  }
  return;
}
const books=[],seen=new Set();
const add=(asin,title,author,cover)=>{
  const a=String(asin||'').trim().toUpperCase();
  const t=String(title||'').trim();
  if(!t||(a&&seen.has(a)))return;
  if(a)seen.add(a);
  books.push({asin:a,title:t,author:String(author||'').trim(),cover_url:String(cover||'').trim()});
};
try{
  let token='';
  for(let p=0;p<15;p++){
    const u=location.origin+'/kindle-library/search?libraryType=BOOKS&sortType=recency&querySize=50'+(token?'&paginationToken='+encodeURIComponent(token):'');
    const r=await fetch(u,{credentials:'include'});
    if(!r.ok)break;
    const d=await r.json();
    for(const it of (d.itemsList||[])){
      const au=Array.isArray(it.authors)?it.authors.map(x=>String(x).replace(/:$/,'').trim()).filter(Boolean).join(', '):(it.author||'');
      add(it.asin,it.title,au,it.productUrl||it.coverUrl||'');
    }
    if(!d.paginationToken)break;
    token=d.paginationToken;
  }
}catch(e){}
if(books.length===0){
  document.querySelectorAll('[data-asin],li[id^="library-item-"]').forEach(el=>{
    const asin=el.getAttribute('data-asin')||(el.id||'').replace(/^library-item-/,'');
    const img=el.querySelector('img');
    const t=(el.querySelector('[id^="title-"],.title,[data-testid="title"]')?.textContent||img?.alt||'').trim();
    const au=(el.querySelector('[id^="author-"],.author,[data-testid="author"]')?.textContent||'').trim();
    add(asin,t,au,img?.src||'');
  });
}
const json=JSON.stringify({source:'amazon-kindle-library',exported_at:new Date().toISOString(),books},null,2);
const old=document.getElementById('bookly-kindle-sync-box');if(old)old.remove();
const box=document.createElement('div');
box.id='bookly-kindle-sync-box';
box.style.cssText='position:fixed;top:18px;right:18px;z-index:2147483647;background:#1b1a18;color:#f5f1e8;padding:16px 18px;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.45);font-family:system-ui,sans-serif;max-width:340px;font-size:13px;line-height:1.45';
box.innerHTML='<div style="font-weight:700;font-size:15px;margin-bottom:6px">Bookly Kindle-Sync</div><div style="margin-bottom:12px">'+books.length+' Amazon-Kindle-Bücher gefunden.</div><div style="display:flex;gap:8px;flex-wrap:wrap"><button id="bk-cp" style="background:#8C4A32;color:#fff;border:0;padding:7px 12px;border-radius:7px;cursor:pointer;font-weight:600">JSON kopieren</button><button id="bk-dl" style="background:#333;color:#fff;border:0;padding:7px 12px;border-radius:7px;cursor:pointer">Datei speichern</button><button id="bk-x" style="background:transparent;color:#bbb;border:1px solid #444;padding:7px 10px;border-radius:7px;cursor:pointer">✕</button></div>';
document.body.appendChild(box);
box.querySelector('#bk-x').onclick=()=>box.remove();
box.querySelector('#bk-cp').onclick=async()=>{try{await navigator.clipboard.writeText(json);box.querySelector('#bk-cp').textContent='Kopiert ✓';}catch{prompt('Kopiere diesen Text (Strg+C):',json);}};
box.querySelector('#bk-dl').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([json],{type:'application/json'}));a.download='kindle-library.json';a.click();};
})();`;
    return 'javascript:' + encodeURIComponent(code.replace(/\n\s*/g, ''));
}

export function openKindleLibrarySyncModal(onImported = null) {
    const bookmarkletHref = buildAmazonSyncBookmarklet();
    let previewItems = [];

    openModal(`
        <div class="modal-header">
            <h2 class="modal-title">Amazon-Kindle-Bibliothek synchronisieren</h2>
            <button class="btn btn-ghost btn-sm" id="m-close">✕</button>
        </div>
        <div class="kindle-sync-steps">
            <div class="kindle-sync-step">
                <span class="kindle-step-num">1</span>
                <div>
                    <strong>Einmalig Lesezeichen anlegen:</strong> Ziehe diesen Button in deine Browser-Lesezeichenleiste:
                    <div style="margin-top:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                        <a class="btn btn-primary btn-sm kindle-bookmarklet-btn" href="${bookmarkletHref}" title="In die Lesezeichenleiste ziehen">📚 Kindle → Bookly</a>
                        <button class="btn btn-ghost btn-sm" type="button" id="ksync-copy-snippet">Oder Skript für Konsole kopieren</button>
                    </div>
                </div>
            </div>
            <div class="kindle-sync-step">
                <span class="kindle-step-num">2</span>
                <div>
                    <strong>Amazon öffnen &amp; auslesen:</strong> Öffne <a href="${AMAZON_READER_LIBRARY_URL}" target="_blank" rel="noopener">read.amazon.de/kindle-library ↗</a> (du bist dort direkt eingeloggt), klicke auf dein neues Lesezeichen und wähle <em>„JSON kopieren“</em> oder <em>„Datei speichern“</em>.
                </div>
            </div>
            <div class="kindle-sync-step">
                <span class="kindle-step-num">3</span>
                <div>
                    <strong>Hier einfügen oder JSON-Datei auswählen:</strong>
                    <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px">
                        <input type="file" id="ksync-file" accept=".json,application/json" hidden>
                        <button class="btn btn-sm" type="button" id="ksync-pick-file">kindle-library.json wählen</button>
                        <button class="btn btn-sm" type="button" id="ksync-paste-btn">Aus Zwischenablage einfügen</button>
                    </div>
                    <textarea class="textarea" id="ksync-json" style="margin-top:8px;min-height:76px;font-family:var(--font-mono);font-size:12px" placeholder='{"books":[{"asin":"B0...","title":"...","author":"..."}]}'></textarea>
                    <div style="margin-top:8px">
                        <button class="btn btn-primary btn-sm" type="button" id="ksync-preview-btn">Bücher prüfen &amp; Vorschau laden</button>
                    </div>
                </div>
            </div>
        </div>

        <div id="ksync-preview-area" style="display:none;margin-top:14px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
                <strong id="ksync-summary"></strong>
                <label class="checkbox-row" style="font-size:12.5px">
                    <input type="checkbox" id="ksync-select-all" checked> Alle neuen auswählen
                </label>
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
            modal.querySelector('.kindle-bookmarklet-btn').addEventListener('click', (e) => {
                e.preventDefault();
                toast('Ziehe diesen Button per Drag & Drop in deine Browser-Lesezeichenleiste.');
            });
            modal.querySelector('#ksync-copy-snippet').onclick = async () => {
                const raw = decodeURIComponent(bookmarkletHref.replace(/^javascript:/, ''));
                try {
                    await navigator.clipboard.writeText(raw);
                    toast('Skript kopiert – auf read.amazon.de in der Konsole (F12) einfügen.');
                } catch {
                    toast('Kopieren nicht möglich – bitte Lesezeichen verwenden.');
                }
            };

            const jsonEl = modal.querySelector('#ksync-json');
            const fileEl = modal.querySelector('#ksync-file');
            modal.querySelector('#ksync-pick-file').onclick = () => fileEl.click();
            fileEl.onchange = async () => {
                const f = fileEl.files?.[0];
                if (!f) return;
                jsonEl.value = await f.text();
                runPreview();
            };
            modal.querySelector('#ksync-paste-btn').onclick = async () => {
                try {
                    const txt = await navigator.clipboard.readText();
                    if (txt) {
                        jsonEl.value = txt;
                        runPreview();
                    }
                } catch {
                    toast('Bitte JSON mit Strg+V in das Textfeld einfügen.');
                    jsonEl.focus();
                }
            };

            const runPreview = async () => {
                const raw = jsonEl.value.trim();
                if (!raw) {
                    toast('Bitte zuerst JSON einfügen oder eine Datei wählen.');
                    return;
                }
                const btn = modal.querySelector('#ksync-preview-btn');
                btn.disabled = true;
                btn.textContent = 'Wird geprüft…';
                try {
                    const res = await api('/api/kindle/library/preview', { method: 'POST', body: { json: raw } });
                    previewItems = res.books || [];
                    const newCount = previewItems.filter(b => b.status === 'new').length;
                    const enrichCount = previewItems.filter(b => b.status === 'enrich').length;
                    const existsCount = previewItems.filter(b => b.status === 'exists').length;
                    modal.querySelector('#ksync-summary').textContent =
                        `${previewItems.length} Bücher erkannt: ${newCount} neu · ${enrichCount} ergänzbar · ${existsCount} bereits im Regal`;
                    const list = modal.querySelector('#ksync-list');
                    list.innerHTML = previewItems.map((b, i) => `
                        <label class="kindle-sync-row">
                            <input type="checkbox" data-ksync-idx="${i}" ${b.status !== 'exists' ? 'checked' : ''}>
                            ${b.cover_url ? `<img src="${esc(b.cover_url)}" alt="" class="kindle-sync-thumb">` : '<span class="kindle-sync-thumb"></span>'}
                            <span style="min-width:0;flex:1">
                                <strong style="display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.title)}</strong>
                                <span class="kindle-muted">${esc(b.author || 'Unbekannter Autor')}${b.asin ? ` · ASIN ${esc(b.asin)}` : ''}</span>
                            </span>
                            <span class="status-chip ${b.status === 'new' ? 'status-active' : 'status-pending'}">
                                ${b.status === 'new' ? 'Neu' : (b.status === 'enrich' ? 'Cover/ASIN ergänzen' : 'Im Regal')}
                            </span>
                        </label>
                    `).join('');
                    modal.querySelector('#ksync-preview-area').style.display = 'block';
                } catch (err) {
                    toast(err.message, 5000);
                } finally {
                    btn.disabled = false;
                    btn.textContent = 'Bücher prüfen & Vorschau laden';
                }
            };

            modal.querySelector('#ksync-preview-btn').onclick = runPreview;
            modal.querySelector('#ksync-select-all').onchange = (e) => {
                modal.querySelectorAll('[data-ksync-idx]').forEach(cb => {
                    const item = previewItems[+cb.dataset.ksyncIdx];
                    if (item && item.status !== 'exists') cb.checked = e.target.checked;
                });
            };
            modal.querySelector('#ksync-import-btn').onclick = async (e) => {
                const selected = [...modal.querySelectorAll('[data-ksync-idx]:checked')].map(cb => previewItems[+cb.dataset.ksyncIdx]);
                if (selected.length === 0) {
                    toast('Bitte mindestens ein Buch auswählen.');
                    return;
                }
                const btn = e.currentTarget;
                btn.disabled = true;
                btn.textContent = `Importiere ${selected.length} Bücher…`;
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
