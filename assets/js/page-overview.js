// Bookly – Kindle-artige Seitenübersicht (Zoom-Out Miniaturseiten-Raster)

import { esc } from './api.js';
import { getRectForCharOffset } from './highlights.js';

const ZOOM_LEVELS = ['compact', 'normal', 'large'];
const ZOOM_STORAGE_KEY = 'bookly_overview_zoom';

function loadZoomLevel() {
    try {
        const saved = localStorage.getItem(ZOOM_STORAGE_KEY);
        if (ZOOM_LEVELS.includes(saved)) return saved;
    } catch { /* ignore */ }
    return 'normal';
}

function saveZoomLevel(level) {
    try { localStorage.setItem(ZOOM_STORAGE_KEY, level); } catch { /* ignore */ }
}

function sanitizeTemplateNode(articleEl) {
    const clone = articleEl.cloneNode(true);
    clone.removeAttribute('id');
    clone.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    clone.querySelectorAll('.is-focused-p').forEach(el => el.classList.remove('is-focused-p'));
    clone.querySelectorAll('mark.bookly-search-pulse').forEach(m => {
        const p = m.parentNode;
        if (!p) return;
        while (m.firstChild) p.insertBefore(m.firstChild, m);
        p.removeChild(m);
    });
    return clone;
}

/**
 * Mountet die herausgezoomte Seitenübersicht in `containerEl`.
 * Gibt `{ setPreviewChapter(idx), refreshLayout(), destroy() }` zurück.
 */
export function mountPageOverview(containerEl, {
    shellEl,
    chapters,
    currentChapter,
    currentPage,
    maxState,
    bookmarks = [],
    highlights = [],
    getChapterMetrics,
    fetchChapterHtml,
    applyHighlights,
    onSelectPage,
    onClose,
    onPreviewChapterChange,
    initialChapter = currentChapter,
    compactHeader = false,
}) {
    let destroyed = false;
    let previewChapter = Math.max(0, Math.min(chapters.length - 1, initialChapter));
    let zoomLevel = loadZoomLevel();
    let renderSeq = 0;

    let intersectionObserver = null;
    let resizeObserver = null;
    let rafId = null;
    let pendingQueue = [];
    const mountedCards = new Map(); // pageIdx -> cardEl

    let activeState = null; // { chapterIdx, totalPages, metrics, baseTemplate, isHuge }

    function clearVirtualObservers() {
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        pendingQueue = [];
        mountedCards.clear();
        if (intersectionObserver) {
            intersectionObserver.disconnect();
            intersectionObserver = null;
        }
        if (resizeObserver) {
            resizeObserver.disconnect();
            resizeObserver = null;
        }
    }

    function getVirtualPageDims(metrics) {
        const padX = Math.round(metrics.innerW * 0.055);
        const padY = Math.round(metrics.innerH * 0.045);
        return {
            padX,
            padY,
            outerW: metrics.innerW + padX * 2,
            outerH: metrics.innerH + padY * 2,
        };
    }

    function updateCardScale(cardEl, metrics) {
        const frame = cardEl.querySelector('.po-page-frame');
        const scaler = cardEl.querySelector('.po-page-scaler');
        if (!frame || !scaler || !metrics.innerW) return;
        const frameW = frame.clientWidth;
        const frameH = frame.clientHeight;
        if (frameW <= 0 || frameH <= 0) return;
        const { outerW, outerH } = getVirtualPageDims(metrics);
        const scale = Math.min(frameW / outerW, frameH / outerH);
        const offsetX = Math.max(0, (frameW - outerW * scale) / 2);
        scaler.style.transform = `translate(${offsetX.toFixed(1)}px, 0) scale(${scale.toFixed(5)})`;
    }

    function mountCardContent(cardEl, pageIdx) {
        if (destroyed || !activeState) return;
        if (cardEl.dataset.mounted === '1') {
            updateCardScale(cardEl, activeState.metrics);
            return;
        }
        const mountTarget = cardEl.querySelector('.po-page-mount');
        if (!mountTarget) return;

        const { metrics, baseTemplate } = activeState;
        const { padX, padY, outerW, outerH } = getVirtualPageDims(metrics);

        const scaler = document.createElement('div');
        scaler.className = 'po-page-scaler';
        scaler.style.width = `${outerW}px`;
        scaler.style.height = `${outerH}px`;
        scaler.style.padding = `${padY}px ${padX}px`;

        const clip = document.createElement('div');
        clip.className = 'po-page-clip';
        clip.style.width = `${metrics.innerW}px`;
        clip.style.height = `${metrics.innerH}px`;

        const cols = document.createElement('div');
        cols.className = 'po-page-cols';
        cols.style.width = `${metrics.innerW}px`;
        cols.style.height = `${metrics.innerH}px`;
        cols.style.columnCount = metrics.isSpread ? '2' : '1';
        cols.style.columnWidth = `${metrics.colW}px`;
        cols.style.columnGap = `${metrics.gap}px`;
        cols.style.columnFill = 'auto';
        cols.style.transform = `translateX(${-pageIdx * metrics.pageStepPx}px)`;

        cols.appendChild(baseTemplate.cloneNode(true));
        clip.appendChild(cols);
        scaler.appendChild(clip);

        mountTarget.innerHTML = '';
        mountTarget.appendChild(scaler);
        cardEl.dataset.mounted = '1';
        cardEl.classList.add('is-rendered');
        mountedCards.set(pageIdx, cardEl);
        updateCardScale(cardEl, metrics);
    }

    function unmountCardContent(pageIdx) {
        const cardEl = mountedCards.get(pageIdx);
        if (!cardEl) return;
        const mountTarget = cardEl.querySelector('.po-page-mount');
        if (mountTarget) mountTarget.innerHTML = '';
        cardEl.dataset.mounted = '0';
        cardEl.classList.remove('is-rendered');
        mountedCards.delete(pageIdx);
    }

    function pumpRenderQueue() {
        rafId = null;
        if (destroyed || !activeState) return;
        const batchSize = activeState.isHuge ? 2 : 4;
        let processed = 0;
        while (pendingQueue.length > 0 && processed < batchSize) {
            const { cardEl, pageIdx } = pendingQueue.shift();
            if (cardEl.dataset.visible === '1' && cardEl.dataset.mounted !== '1') {
                mountCardContent(cardEl, pageIdx);
                processed++;
            }
        }
        if (pendingQueue.length > 0) {
            rafId = requestAnimationFrame(pumpRenderQueue);
        }
    }

    function enqueueCard(cardEl, pageIdx, highPriority = false) {
        if (cardEl.dataset.mounted === '1') return;
        const item = { cardEl, pageIdx };
        if (highPriority) {
            pendingQueue.unshift(item);
        } else {
            pendingQueue.push(item);
        }
        if (!rafId) {
            rafId = requestAnimationFrame(pumpRenderQueue);
        }
    }

    function computePageAnnotations(chIdx, chTotalPages, metrics, measureArticle, isLiveCurrent) {
        const chChars = Math.max(1, chapters[chIdx]?.char_count || 1);
        const bmPages = new Set();
        const hlPages = new Map(); // pageIdx -> Set(color)
        let maxPageIdx = null;

        const offsetToPage = (offset) => {
            if (measureArticle && metrics.pageStepPx > 0) {
                try {
                    const rect = getRectForCharOffset(measureArticle, offset);
                    if (rect) {
                        let relX;
                        if (isLiveCurrent && metrics.viewportLeft !== undefined) {
                            // Live contentEl ist um -currentPage * pageStepPx verschoben
                            relX = (rect.left - metrics.viewportLeft) + (currentPage * metrics.pageStepPx);
                        } else if (metrics.measureLeft !== undefined) {
                            relX = rect.left - metrics.measureLeft;
                        }
                        if (typeof relX === 'number' && !Number.isNaN(relX)) {
                            return Math.max(0, Math.min(chTotalPages - 1, Math.floor((relX + 4) / metrics.pageStepPx)));
                        }
                    }
                } catch { /* fallback below */ }
            }
            return Math.max(0, Math.min(chTotalPages - 1, Math.floor((offset / chChars) * chTotalPages)));
        };

        for (const bm of bookmarks) {
            if (Number(bm.chapter_index) === Number(chIdx)) {
                bmPages.add(offsetToPage(bm.char_offset || 0));
            }
        }

        for (const hl of highlights) {
            if (Number(hl.chapter_index) === Number(chIdx)) {
                const p = offsetToPage(hl.start_offset || 0);
                if (!hlPages.has(p)) hlPages.set(p, new Set());
                hlPages.get(p).add(hl.color || 'sand');
            }
        }

        if (maxState && Number(maxState.chapter_index) === Number(chIdx)) {
            const p = offsetToPage(maxState.char_offset || 0);
            if (!(chIdx === currentChapter && p === currentPage)) {
                maxPageIdx = p;
            }
        }

        return { bmPages, hlPages, maxPageIdx };
    }

    async function prepareChapterLayout(chIdx) {
        const metrics = getChapterMetrics();
        const isLivePagedCurrent = (chIdx === currentChapter && metrics.readingMode === 'paged' && metrics.contentEl);

        if (isLivePagedCurrent) {
            const baseTemplate = sanitizeTemplateNode(metrics.contentEl);
            const annotations = computePageAnnotations(chIdx, metrics.totalPages, metrics, metrics.contentEl, true);
            return {
                chapterIdx: chIdx,
                totalPages: metrics.totalPages,
                metrics,
                baseTemplate,
                annotations,
                isHuge: baseTemplate.innerHTML.length > 180000,
            };
        }

        // Anderes Kapitel oder Scroll-Modus: unsichtbar mit exakt denselben Reader-Variablen ausmessen
        let html = '';
        if (chIdx === currentChapter && metrics.contentEl) {
            html = metrics.contentEl.innerHTML;
        } else {
            const res = await fetchChapterHtml(chIdx);
            html = res?.html || '';
        }
        if (destroyed) return null;

        const host = document.createElement('div');
        host.className = 'po-measure-host';
        host.setAttribute('aria-hidden', 'true');
        host.style.width = `${metrics.innerW}px`;
        host.style.height = `${metrics.innerH}px`;

        const cols = document.createElement('div');
        cols.style.width = `${metrics.innerW}px`;
        cols.style.height = `${metrics.innerH}px`;
        cols.style.columnCount = metrics.isSpread ? '2' : '1';
        cols.style.columnWidth = `${metrics.colW}px`;
        cols.style.columnGap = `${metrics.gap}px`;
        cols.style.columnFill = 'auto';

        const article = document.createElement('article');
        article.className = metrics.contentClass || 'book-content';
        article.setAttribute('lang', metrics.bookLang || 'de');
        article.innerHTML = html;
        if (applyHighlights) {
            try { applyHighlights(article, chIdx); } catch { /* silent */ }
        }

        cols.appendChild(article);
        host.appendChild(cols);
        (shellEl || document.body).appendChild(host);

        const scrollW = cols.scrollWidth;
        const chTotalPages = Math.max(1, Math.ceil((scrollW + metrics.gap - 4) / metrics.pageStepPx));
        const hostRect = host.getBoundingClientRect();
        const measuredMetrics = { ...metrics, measureLeft: hostRect.left };
        const annotations = computePageAnnotations(chIdx, chTotalPages, measuredMetrics, article, false);
        const baseTemplate = sanitizeTemplateNode(article);

        host.remove();

        return {
            chapterIdx: chIdx,
            totalPages: chTotalPages,
            metrics,
            baseTemplate,
            annotations,
            isHuge: baseTemplate.innerHTML.length > 180000,
        };
    }

    function renderSkeletonShell(loading = true) {
        const ch = chapters[previewChapter];
        const chTitle = ch?.title || `Kapitel ${previewChapter + 1}`;
        const hasPrev = previewChapter > 0;
        const hasNext = previewChapter + 1 < chapters.length;
        const isCurrentCh = previewChapter === currentChapter;
        const zoomIdx = ZOOM_LEVELS.indexOf(zoomLevel);

        containerEl.innerHTML = `
            <div class="po-shell ${compactHeader ? 'po-shell-mobile' : ''}" data-po-zoom="${zoomLevel}">
                <div class="po-header">
                    <div class="po-header-left">
                        <div class="po-ch-nav">
                            <button class="po-icon-btn" id="po-prev-ch" type="button" ${hasPrev ? '' : 'disabled'} title="Vorheriges Kapitel in der Übersicht">‹</button>
                            <div class="po-ch-meta">
                                <div class="po-ch-title">${esc(chTitle)}</div>
                                <div class="po-ch-sub" id="po-ch-sub">
                                    Kapitel ${previewChapter + 1} von ${chapters.length}${loading ? ' · Seiten werden geladen…' : ''}
                                </div>
                            </div>
                            <button class="po-icon-btn" id="po-next-ch" type="button" ${hasNext ? '' : 'disabled'} title="Nächstes Kapitel in der Übersicht">›</button>
                        </div>
                    </div>
                    <div class="po-header-right">
                        ${!isCurrentCh ? `<button class="po-current-jump-btn" id="po-jump-current" type="button" title="Zur aktuellen Leseposition zurückspringen">● Zur aktuellen Seite</button>` : ''}
                        <div class="po-zoom-group" title="Ansichtsgröße der Miniaturseiten">
                            <button class="po-zoom-btn" id="po-zoom-out" type="button" ${zoomIdx <= 0 ? 'disabled' : ''} aria-label="Weiter herauszoomen">−</button>
                            <span class="po-zoom-label">${zoomLevel === 'compact' ? 'Viele' : (zoomLevel === 'large' ? 'Groß' : 'Mittel')}</span>
                            <button class="po-zoom-btn" id="po-zoom-in" type="button" ${zoomIdx >= ZOOM_LEVELS.length - 1 ? 'disabled' : ''} aria-label="Näher heranzoomen">+</button>
                        </div>
                        ${!compactHeader ? `<button class="btn btn-ghost btn-sm" id="po-close" type="button" title="Seitenübersicht schließen (Esc)">✕ Weiterlesen</button>` : ''}
                    </div>
                </div>
                <div class="po-scroll" id="po-scroll">
                    ${loading ? `<div class="po-loading">Seitenübersicht wird aufgebaut…</div>` : `<div class="po-grid" id="po-grid"></div>`}
                </div>
            </div>
        `;

        containerEl.querySelector('#po-prev-ch')?.addEventListener('click', () => {
            if (previewChapter > 0) setPreviewChapter(previewChapter - 1);
        });
        containerEl.querySelector('#po-next-ch')?.addEventListener('click', () => {
            if (previewChapter + 1 < chapters.length) setPreviewChapter(previewChapter + 1);
        });
        containerEl.querySelector('#po-jump-current')?.addEventListener('click', () => {
            setPreviewChapter(currentChapter);
        });
        containerEl.querySelector('#po-close')?.addEventListener('click', () => {
            if (onClose) onClose();
        });
        containerEl.querySelector('#po-zoom-out')?.addEventListener('click', () => {
            const idx = ZOOM_LEVELS.indexOf(zoomLevel);
            if (idx > 0) {
                zoomLevel = ZOOM_LEVELS[idx - 1];
                saveZoomLevel(zoomLevel);
                applyZoomChange();
            }
        });
        containerEl.querySelector('#po-zoom-in')?.addEventListener('click', () => {
            const idx = ZOOM_LEVELS.indexOf(zoomLevel);
            if (idx < ZOOM_LEVELS.length - 1) {
                zoomLevel = ZOOM_LEVELS[idx + 1];
                saveZoomLevel(zoomLevel);
                applyZoomChange();
            }
        });
    }

    function applyZoomChange() {
        const shell = containerEl.querySelector('.po-shell');
        if (!shell) return;
        shell.setAttribute('data-po-zoom', zoomLevel);
        const zoomIdx = ZOOM_LEVELS.indexOf(zoomLevel);
        const outBtn = containerEl.querySelector('#po-zoom-out');
        const inBtn = containerEl.querySelector('#po-zoom-in');
        const lbl = containerEl.querySelector('.po-zoom-label');
        if (outBtn) outBtn.disabled = zoomIdx <= 0;
        if (inBtn) inBtn.disabled = zoomIdx >= ZOOM_LEVELS.length - 1;
        if (lbl) lbl.textContent = zoomLevel === 'compact' ? 'Viele' : (zoomLevel === 'large' ? 'Groß' : 'Mittel');

        if (activeState) {
            requestAnimationFrame(() => {
                mountedCards.forEach((cardEl) => updateCardScale(cardEl, activeState.metrics));
                const curCard = containerEl.querySelector('.po-card.is-current');
                if (curCard) curCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
            });
        }
    }

    async function renderChapter(chIdx) {
        const seq = ++renderSeq;
        clearVirtualObservers();
        previewChapter = Math.max(0, Math.min(chapters.length - 1, chIdx));
        if (onPreviewChapterChange) onPreviewChapterChange(previewChapter);

        const isInstantCurrent = (previewChapter === currentChapter);
        if (!isInstantCurrent) {
            renderSkeletonShell(true);
        }

        let prepared = null;
        try {
            prepared = await prepareChapterLayout(previewChapter);
        } catch {
            if (!destroyed && seq === renderSeq) {
                renderSkeletonShell(false);
                const grid = containerEl.querySelector('#po-grid');
                if (grid) grid.innerHTML = `<div class="po-loading">Kapitel konnte nicht geladen werden.</div>`;
            }
            return;
        }
        if (destroyed || seq !== renderSeq || !prepared) return;

        activeState = prepared;
        renderSkeletonShell(false);

        const { totalPages: chPages, metrics, annotations, isHuge } = prepared;
        const isCurrentCh = (previewChapter === currentChapter);

        // Aktuelle Seite im Scroll-Modus approximieren
        let activePageInCh = -1;
        if (isCurrentCh) {
            if (metrics.readingMode === 'paged') {
                activePageInCh = Math.max(0, Math.min(chPages - 1, currentPage));
            } else {
                activePageInCh = Math.max(0, Math.min(chPages - 1, Math.floor((metrics.scrollFraction || 0) * chPages)));
            }
        }

        const subEl = containerEl.querySelector('#po-ch-sub');
        if (subEl) {
            const unitLabel = metrics.isSpread
                ? `${chPages} ${chPages === 1 ? 'Doppelseite' : 'Doppelseiten'}`
                : `${chPages} ${chPages === 1 ? 'Seite' : 'Seiten'}`;
            const curPart = isCurrentCh ? ` · Aktuell: ${metrics.isSpread ? 'Doppelseite' : 'Seite'} ${activePageInCh + 1}` : '';
            subEl.textContent = `Kapitel ${previewChapter + 1} von ${chapters.length} · ${unitLabel}${curPart}`;
        }

        const grid = containerEl.querySelector('#po-grid');
        const scrollEl = containerEl.querySelector('#po-scroll');
        if (!grid || !scrollEl) return;
        grid.classList.toggle('is-spread-grid', Boolean(metrics.isSpread));

        // Sinnvolles Seitenverhältnis der Miniaturseiten (exakt passend zum skalierten Außenmaß)
        const { outerW, outerH } = getVirtualPageDims(metrics);
        const rawRatio = outerW / Math.max(1, outerH);
        const clampedRatio = metrics.isSpread
            ? Math.max(1.05, Math.min(2.0, rawRatio))
            : Math.max(0.48, Math.min(0.95, rawRatio));

        const frag = document.createDocumentFragment();
        const cardEls = [];
        for (let p = 0; p < chPages; p++) {
            const isCurrent = isCurrentCh && p === activePageInCh;
            const hasBookmark = annotations.bmPages.has(p);
            const hlColors = annotations.hlPages.get(p);
            const isMax = annotations.maxPageIdx === p;
            const isPast = isCurrentCh && activePageInCh >= 0 && p < activePageInCh;

            const card = document.createElement('button');
            card.type = 'button';
            card.className = `po-card${isCurrent ? ' is-current' : ''}${isPast ? ' is-past' : ''}${metrics.isSpread ? ' is-spread-card' : ''}`;
            card.dataset.pageIdx = String(p);
            card.setAttribute('aria-label', `${metrics.isSpread ? 'Doppelseite' : 'Seite'} ${p + 1} von ${chPages}${isCurrent ? ' (Aktuelle Seite)' : ''}`);
            if (isCurrent) card.setAttribute('aria-current', 'page');

            const pageLabel = metrics.isSpread
                ? `S. ${p * 2 + 1}–${p * 2 + 2}`
                : `Seite ${p + 1}`;

            const hlDotsHtml = hlColors
                ? `<span class="po-hl-dots" title="Enthält Markierungen">${Array.from(hlColors).slice(0, 3).map(c => `<span class="po-hl-dot" data-color="${esc(c)}"></span>`).join('')}</span>`
                : '';

            card.innerHTML = `
                <div class="po-page-frame" style="aspect-ratio:${clampedRatio.toFixed(4)}">
                    ${isCurrent ? `<span class="po-current-badge">● Aktuelle Seite</span>` : ''}
                    ${hasBookmark ? `<span class="po-bm-ribbon" title="Lesezeichen auf dieser Seite"></span>` : ''}
                    <div class="po-page-skeleton" aria-hidden="true">
                        <span></span><span></span><span></span><span></span><span></span>
                    </div>
                    <div class="po-page-mount"></div>
                    ${metrics.isSpread ? `<div class="po-spread-fold" aria-hidden="true"></div>` : ''}
                </div>
                <div class="po-card-foot">
                    <span class="po-page-num">${pageLabel}</span>
                    <span class="po-card-badges">
                        ${isMax ? `<span class="po-max-tag" title="Weitester Lesestand">Max</span>` : ''}
                        ${hlDotsHtml}
                    </span>
                </div>
            `;

            card.addEventListener('click', () => {
                const chChars = chapters[previewChapter]?.char_count || 0;
                const approxOffset = chPages <= 1 ? 0 : Math.round((p / chPages) * chChars);
                if (onSelectPage) onSelectPage(previewChapter, p, approxOffset);
            });

            frag.appendChild(card);
            cardEls.push(card);
        }
        grid.appendChild(frag);

        // Sofort zur aktuellen Seite scrollen & sie direkt im ersten Frame scharf rendern
        if (activePageInCh >= 0 && cardEls[activePageInCh]) {
            const curCard = cardEls[activePageInCh];
            curCard.dataset.visible = '1';
            curCard.scrollIntoView({ block: 'center', behavior: 'instant' });
            mountCardContent(curCard, activePageInCh);
        }

        const maxMounted = isHuge ? 10 : 28;
        intersectionObserver = new IntersectionObserver((entries) => {
            if (destroyed || seq !== renderSeq) return;
            for (const entry of entries) {
                const cardEl = entry.target;
                const pIdx = parseInt(cardEl.dataset.pageIdx, 10);
                if (entry.isIntersecting) {
                    cardEl.dataset.visible = '1';
                    const isNearCurrent = isCurrentCh && Math.abs(pIdx - activePageInCh) <= 3;
                    enqueueCard(cardEl, pIdx, isNearCurrent);
                } else {
                    cardEl.dataset.visible = '0';
                    if (chPages > maxMounted && mountedCards.size > maxMounted && !(isCurrentCh && pIdx === activePageInCh)) {
                        unmountCardContent(pIdx);
                    }
                }
            }
        }, {
            root: scrollEl,
            rootMargin: '260px 0px',
            threshold: 0.01,
        });

        cardEls.forEach(c => intersectionObserver.observe(c));

        if (typeof ResizeObserver !== 'undefined') {
            resizeObserver = new ResizeObserver(() => {
                if (destroyed || !activeState) return;
                mountedCards.forEach((cardEl) => updateCardScale(cardEl, activeState.metrics));
            });
            resizeObserver.observe(grid);
        }
    }

    function setPreviewChapter(chIdx) {
        if (destroyed) return;
        const clamped = Math.max(0, Math.min(chapters.length - 1, chIdx));
        renderChapter(clamped);
    }

    function refreshLayout() {
        if (destroyed) return;
        renderChapter(previewChapter);
    }

    function destroy() {
        destroyed = true;
        renderSeq++;
        clearVirtualObservers();
        activeState = null;
    }

    renderChapter(previewChapter);

    return { setPreviewChapter, refreshLayout, destroy };
}
