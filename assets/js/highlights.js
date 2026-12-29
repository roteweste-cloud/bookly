// Bookly – Robuste W3C-TextPosition + TextQuote Markierungs-Engine

/**
 * Liefert alle Textknoten innerhalb eines Containers samt kumulativer Zeichen-Offsets.
 */
export function collectTextNodes(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let offset = 0;
    let n;
    while ((n = walker.nextNode())) {
        const len = n.nodeValue.length;
        nodes.push({ node: n, start: offset, end: offset + len });
        offset += len;
    }
    return { nodes, fullText: nodes.map(x => x.node.nodeValue).join('') };
}

/**
 * Trimmt führende und abschließende Whitespace-Zeichen aus einem Zeichenbereich [start, end),
 * damit Markierungen nie unsichtbare Zeilenumbrüche zwischen Absätzen/Bildern einschließen.
 */
function trimCharRange(fullText, start, end) {
    let s = Math.max(0, Math.min(fullText.length, start));
    let e = Math.max(s, Math.min(fullText.length, end));
    while (s < e && /\s/.test(fullText[s])) s++;
    while (e > s && /\s/.test(fullText[e - 1])) e--;
    return { start: s, end: e };
}

/**
 * Löst eine DOM-Range-Grenze (Textknoten oder Element-Ebene) exakt in einen Zeichen-Offset auf.
 */
function resolveBoundaryOffset(root, nodes, container, offset) {
    if (!container || !root.contains(container)) return -1;
    if (container.nodeType === Node.TEXT_NODE) {
        const found = nodes.find(item => item.node === container);
        return found ? found.start + Math.max(0, Math.min(container.nodeValue.length, offset)) : -1;
    }
    if (container.nodeType === Node.ELEMENT_NODE) {
        const children = container.childNodes;
        if (offset < children.length) {
            const refNode = children[offset];
            for (const item of nodes) {
                if (item.node === refNode) return item.start;
                const pos = refNode.compareDocumentPosition(item.node);
                if ((pos & Node.DOCUMENT_POSITION_CONTAINED_BY) || (pos & Node.DOCUMENT_POSITION_FOLLOWING)) {
                    return item.start;
                }
            }
            return nodes.length ? nodes[nodes.length - 1].end : 0;
        }
        // Ende des Elements: letzter Textknoten innerhalb von container
        for (let i = nodes.length - 1; i >= 0; i--) {
            if (container.contains(nodes[i].node)) {
                return nodes[i].end;
            }
        }
        // Fallback: erster Textknoten nach container
        for (const item of nodes) {
            const pos = container.compareDocumentPosition(item.node);
            if (pos & Node.DOCUMENT_POSITION_FOLLOWING) {
                return item.start;
            }
        }
        return nodes.length ? nodes[nodes.length - 1].end : 0;
    }
    return -1;
}

const BLOCK_TAGS = new Set([
    'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT',
    'FIGCAPTION', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION',
    'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);

const NON_INLINE_CONTAINERS = new Set([
    'ARTICLE', 'SECTION', 'DIV', 'MAIN', 'ASIDE', 'HEADER', 'FOOTER',
    'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'COLGROUP',
    'UL', 'OL', 'DL', 'FIGURE', 'SELECT',
]);

const WORD_CHAR_RE = /[\p{L}\p{N}_'\u2019-]/u;
const TRAILING_PUNCT_RE = /^[.!?…,;:]/;
const CLOSING_WRAP_RE = /^[”"»«›‹’')\]\u201C\u201D\u2019]/;
const OPENING_WRAP_RE = /^[„“"«»‹›‘'(\[\u201E\u201C\u2018]/;
const CLOSING_TO_OPENING = {
    '\u201C': ['\u201E'],
    '\u201D': ['\u201C'],
    '"': ['"'],
    '«': ['»'],
    '»': ['«'],
    '‹': ['›'],
    '›': ['‹'],
    '\u2018': ['\u201A'],
    '\u2019': ['\u2018'],
    ')': ['('],
    ']': ['['],
};

function isInlineNode(n) {
    if (!n) return false;
    if (n.nodeType === 3) return /\S/.test(n.nodeValue || '');
    if (n.nodeType !== 1) return false;
    if (n.tagName === 'BR') return false;
    if (typeof getComputedStyle === 'function') {
        try {
            const disp = getComputedStyle(n).display;
            return disp.startsWith('inline') || disp === 'ruby' || disp === 'ruby-text';
        } catch { /* fallback below */ }
    }
    return !BLOCK_TAGS.has(n.tagName);
}

/**
 * Prüft, ob ein reiner Whitespace-Ausschnitt strukturell/kollabierend ist (z. B. '\n' zwischen
 * </p> und <figure> oder <p>). Würde man ihn in <mark> wickeln, entstünde eine sichtbare Leerzeile!
 */
export function isCollapsibleWhitespace(textNode, slice) {
    if (/\S/.test(slice)) return false;
    const parent = textNode.parentElement;
    if (!parent) return true;
    if (NON_INLINE_CONTAINERS.has(parent.tagName)) return true;
    return !isInlineNode(textNode.previousSibling) || !isInlineNode(textNode.nextSibling);
}

/**
 * Bereinigt einen Teilbereich innerhalb eines einzelnen Textknotens, damit weder inter-block
 * Whitespace noch abschließende Zeilenumbrüche/Leerzeichen am Absatzende markiert werden.
 */
export function trimTextNodeSlice(textNode, localStart, localEnd) {
    const val = textNode?.nodeValue || '';
    let s = Math.max(0, Math.min(val.length, localStart));
    let e = Math.max(s, Math.min(val.length, localEnd));
    if (e <= s) return null;

    const rawSlice = val.slice(s, e);
    if (isCollapsibleWhitespace(textNode, rawSlice)) return null;

    if (s === 0 && !isInlineNode(textNode.previousSibling)) {
        while (s < e && /\s/.test(val[s])) s++;
    }
    if (e === val.length && !isInlineNode(textNode.nextSibling)) {
        while (e > s && /\s/.test(val[e - 1])) e--;
    }
    // Abschließende Zeilenumbrüche innerhalb eines Textknotens nie mitmarkieren
    while (e > s && (val[e - 1] === '\n' || val[e - 1] === '\r')) e--;
    while (s < e && (val[s] === '\n' || val[s] === '\r')) s++;

    if (e <= s) return null;
    if (isCollapsibleWhitespace(textNode, val.slice(s, e))) return null;
    return { localStart: s, localEnd: e };
}

/**
 * Erweitert einen Zeichenbereich [start, end) sauber um direkt anliegende Satzzeichen am Ende
 * (z. B. . ! ? … , ; : und schließende Anführungszeichen/Klammern) und balanciert bei Bedarf
 * direkt vor dem Start stehende öffnende Anführungszeichen/Klammern.
 */
export function snapRangeToPunctuation(fullText, start, end) {
    if (!fullText) return { start: 0, end: 0 };
    const trimmed = trimCharRange(fullText, start, end);
    let s = trimmed.start;
    let e = trimmed.end;
    if (e <= s) return { start: s, end: e };

    // Direkt anliegende Satzzeichen & schließende Anführungszeichen/Klammern am Ende mitnehmen
    while (e < fullText.length) {
        const ch = fullText[e];
        if (TRAILING_PUNCT_RE.test(ch)) {
            e++;
            continue;
        }
        if (CLOSING_WRAP_RE.test(ch)) {
            const nextCh = e + 1 < fullText.length ? fullText[e + 1] : '';
            if (!nextCh || !WORD_CHAR_RE.test(nextCh)) {
                e++;
                continue;
            }
        }
        break;
    }

    // Passendes öffnendes Anführungszeichen / Klammer unmittelbar vor dem Start balancieren
    while (s > 0) {
        const prev = fullText[s - 1];
        const slice = fullText.slice(s, e);
        let matched = false;
        for (let i = slice.length - 1; i >= 0; i--) {
            const ch = slice[i];
            if (!CLOSING_WRAP_RE.test(ch)) {
                if (TRAILING_PUNCT_RE.test(ch)) continue;
                break;
            }
            const openers = CLOSING_TO_OPENING[ch];
            if (openers && openers.includes(prev)) {
                const closeCount = slice.split(ch).length - 1;
                const openCount = prev === ch ? closeCount : (slice.split(prev).length - 1);
                if (prev === ch ? (closeCount % 2 === 1) : (closeCount > openCount)) {
                    matched = true;
                    break;
                }
            }
        }
        if (matched) {
            s--;
        } else {
            break;
        }
    }

    return { start: s, end: e };
}

/**
 * Berechnet aus einer Browser-Selection den exakten W3C-Dual-Anchor (Offsets + Quote + Prefix/Suffix).
 */
export function selectionToAnchor(root, selection) {
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return null;

    const { nodes, fullText } = collectTextNodes(root);
    let startOffset = resolveBoundaryOffset(root, nodes, range.startContainer, range.startOffset);
    let endOffset = resolveBoundaryOffset(root, nodes, range.endContainer, range.endOffset);

    // Fallback, falls Start/End nicht direkt aufgelöst werden konnten
    if (startOffset < 0 || endOffset < 0 || endOffset <= startOffset) {
        const raw = selection.toString().trim();
        if (!raw) return null;
        const idx = fullText.indexOf(raw);
        if (idx < 0) return null;
        startOffset = idx;
        endOffset = idx + raw.length;
    }

    const trimmed = snapRangeToPunctuation(fullText, startOffset, endOffset);
    if (trimmed.end <= trimmed.start) return null;

    const quote = fullText.slice(trimmed.start, trimmed.end);
    return {
        start_offset: trimmed.start,
        end_offset: trimmed.end,
        quote_exact: quote,
        quote_prefix: fullText.slice(Math.max(0, trimmed.start - 36), trimmed.start),
        quote_suffix: fullText.slice(trimmed.end, trimmed.end + 36),
    };
}

/**
 * Findet die aktuelle Start/End-Position eines Highlights im Kapitel-DOM (Offset + Quote-Fallback).
 */
function resolveAnchor(fullText, hl) {
    const quote = hl.quote_exact || '';
    if (!quote) return null;

    // 1. Exakter Offset-Check
    if (hl.start_offset >= 0 && hl.end_offset <= fullText.length) {
        const slice = fullText.slice(hl.start_offset, hl.end_offset);
        if (slice.trim() === quote.trim()) {
            const trimmed = trimCharRange(fullText, hl.start_offset, hl.end_offset);
            if (trimmed.end > trimmed.start) return trimmed;
        }
    }

    // 2. Kontext-Suche (Prefix + Quote oder Quote + Suffix)
    if (hl.quote_prefix) {
        const idx = fullText.indexOf(hl.quote_prefix + quote);
        if (idx >= 0) {
            const s = idx + hl.quote_prefix.length;
            return trimCharRange(fullText, s, s + quote.length);
        }
    }
    if (hl.quote_suffix) {
        const idx = fullText.indexOf(quote + hl.quote_suffix);
        if (idx >= 0) {
            return trimCharRange(fullText, idx, idx + quote.length);
        }
    }

    // 3. Direkte Zitat-Suche
    const idx = fullText.indexOf(quote);
    if (idx >= 0) {
        return trimCharRange(fullText, idx, idx + quote.length);
    }

    // 4. Whitespace-normalisierter Fallback (z. B. bei absatzübergreifenden Markierungen)
    const normQuote = quote.replace(/\s+/g, ' ').trim();
    if (normQuote.length >= 4) {
        const res = resolveSearchMatchInDom({ __fullText: fullText }, {
            match: normQuote,
            prefix: (hl.quote_prefix || '').replace(/\s+/g, ' ').trim(),
            suffix: (hl.quote_suffix || '').replace(/\s+/g, ' ').trim(),
            offset: hl.start_offset || 0,
        });
        if (res) return trimCharRange(fullText, res.start, res.end);
    }
    return null;
}

/**
 * Wickelt einen Textbereich [start, end) sicher in <mark>-Elemente ein,
 * auch wenn der Bereich über mehrere Inline-/Absatz-Knoten läuft.
 * Gibt alle erzeugten <mark>-Elemente in Dokumentreihenfolge zurück.
 */
export function wrapTextRange(root, start, end, { className = 'bookly-hl', attrs = {}, tailAttrs = {} } = {}) {
    const { nodes, fullText } = collectTextNodes(root);
    const trimmed = trimCharRange(fullText, start, end);
    if (trimmed.end <= trimmed.start) return [];

    const affected = nodes.filter(item => item.end > trimmed.start && item.start < trimmed.end);
    const created = [];

    // Rückwärts iterieren, damit Split-Operationen frühere Offsets nicht verschieben
    for (let i = affected.length - 1; i >= 0; i--) {
        const item = affected[i];
        const rawLocalStart = Math.max(0, trimmed.start - item.start);
        const rawLocalEnd = Math.min(item.node.nodeValue.length, trimmed.end - item.start);
        const cleanSlice = trimTextNodeSlice(item.node, rawLocalStart, rawLocalEnd);
        if (!cleanSlice) continue;

        const { localStart, localEnd } = cleanSlice;
        let targetNode = item.node;
        if (localEnd < targetNode.nodeValue.length) {
            targetNode.splitText(localEnd);
        }
        if (localStart > 0) {
            targetNode = targetNode.splitText(localStart);
        }

        const mark = document.createElement('mark');
        mark.className = className;
        for (const [k, v] of Object.entries(attrs)) {
            mark.setAttribute(k, String(v));
        }
        targetNode.parentNode.insertBefore(mark, targetNode);
        mark.appendChild(targetNode);
        created.push(mark);
    }
    created.reverse();
    if (created.length > 0 && tailAttrs && Object.keys(tailAttrs).length > 0) {
        const last = created[created.length - 1];
        for (const [k, v] of Object.entries(tailAttrs)) {
            last.setAttribute(k, String(v));
        }
    }
    return created;
}

/**
 * Entfernt ein Array von <mark>-Elementen sauber ohne Textverlust.
 */
export function unwrapMarks(marks) {
    if (!marks || !marks.length) return;
    const parents = new Set();
    // Rückwärts unwrappen, damit verschachtelte <mark>-Elemente sauber gelöst werden
    for (let i = marks.length - 1; i >= 0; i--) {
        const m = marks[i];
        const p = m?.parentNode;
        if (!p) continue;
        while (m.firstChild) p.insertBefore(m.firstChild, m);
        p.removeChild(m);
        parents.add(p);
    }
    parents.forEach(p => p.normalize());
}

/**
 * Wendet alle Markierungen des aktuellen Kapitels auf den DOM an.
 * Geteilte Mitglieder-Markierungen werden zuerst (außen) und eigene zuletzt (innen) gewickelt,
 * sodass eigene Markierungen bei Überlappung immer Klick-Priorität haben.
 */
export function applyHighlightsToDom(root, highlights) {
    // Bestehende Marks sauber entfernen (unwrappen)
    unwrapMarks(Array.from(root.querySelectorAll('mark.bookly-hl')));

    if (!highlights || highlights.length === 0) return;

    const { fullText } = collectTextNodes(root);
    const sharedResolved = [];
    const ownResolved = [];
    for (const hl of highlights) {
        const r = resolveAnchor(fullText, hl);
        if (!r) continue;
        if (hl.is_own === false) {
            sharedResolved.push({ hl, start: r.start, end: r.end });
        } else {
            ownResolved.push({ hl, start: r.start, end: r.end });
        }
    }

    const applyList = (list, isSharedMark) => {
        list.sort((a, b) => b.start - a.start);
        for (const item of list) {
            const hasNote = Boolean(item.hl.note && String(item.hl.note).trim() !== '');
            const attrs = {
                'data-hl-id': item.hl.id,
                'data-color': item.hl.color || 'sand',
            };
            if (hasNote) attrs['data-has-note'] = '1';
            if (isSharedMark) {
                attrs['data-shared'] = '1';
                if (item.hl.author_name) attrs['data-author'] = item.hl.author_name;
            }
            wrapTextRange(root, item.start, item.end, {
                className: isSharedMark ? 'bookly-hl bookly-hl-shared' : 'bookly-hl',
                attrs,
                tailAttrs: hasNote ? { 'data-hl-tail': '1' } : {},
            });
        }
    };

    applyList(sharedResolved, true);
    applyList(ownResolved, false);
}

/**
 * Löst einen Suchtreffer aus PHP (normalisierter Plaintext) exakt auf den rohen DOM-Textbereich auf.
 */
export function resolveSearchMatchInDom(root, hit) {
    const matchStr = String(hit?.match || '').trim();
    if (!matchStr) return null;

    const fullText = (root && typeof root.__fullText === 'string') ? root.__fullText : collectTextNodes(root).fullText;
    if (!fullText) return null;

    // Normalisierten Text (analog zu HtmlSanitizer::extractPlainText) + Index-Mapping aufbauen
    let norm = '';
    const normToRawStart = [];
    const normToRawEnd = [];
    let i = 0;
    const len = fullText.length;
    while (i < len && /\s/.test(fullText[i])) i++;
    while (i < len) {
        if (/\s/.test(fullText[i])) {
            const wsStart = i;
            while (i < len && /\s/.test(fullText[i])) i++;
            if (i < len) {
                norm += ' ';
                normToRawStart.push(wsStart);
                normToRawEnd.push(i);
            }
        } else {
            norm += fullText[i];
            normToRawStart.push(i);
            normToRawEnd.push(i + 1);
            i++;
        }
    }

    const normLower = norm.toLowerCase();
    const matchNorm = matchStr.replace(/\s+/g, ' ').toLowerCase();
    const prefixNorm = String(hit?.prefix || '').replace(/\s+/g, ' ').toLowerCase();
    const suffixNorm = String(hit?.suffix || '').replace(/\s+/g, ' ').toLowerCase();

    let foundStart = -1;

    if (prefixNorm && suffixNorm) {
        const idx = normLower.indexOf(prefixNorm + matchNorm + suffixNorm);
        if (idx >= 0) foundStart = idx + prefixNorm.length;
    }
    if (foundStart < 0 && prefixNorm) {
        const idx = normLower.indexOf(prefixNorm + matchNorm);
        if (idx >= 0) foundStart = idx + prefixNorm.length;
    }
    if (foundStart < 0 && suffixNorm) {
        const idx = normLower.indexOf(matchNorm + suffixNorm);
        if (idx >= 0) foundStart = idx;
    }
    if (foundStart < 0) {
        const occurrences = [];
        let pos = 0;
        while ((pos = normLower.indexOf(matchNorm, pos)) >= 0) {
            occurrences.push(pos);
            pos += Math.max(1, matchNorm.length);
        }
        if (occurrences.length > 0) {
            if (typeof hit.occurrence === 'number' && occurrences[hit.occurrence] !== undefined) {
                foundStart = occurrences[hit.occurrence];
            } else {
                const targetOff = Number(hit.offset) || 0;
                foundStart = occurrences.reduce((best, cur) =>
                    Math.abs(cur - targetOff) < Math.abs(best - targetOff) ? cur : best, occurrences[0]);
            }
        }
    }

    if (foundStart < 0 || foundStart >= normToRawStart.length) return null;
    const foundEndIdx = Math.min(normToRawEnd.length - 1, foundStart + matchNorm.length - 1);
    return {
        start: normToRawStart[foundStart],
        end: normToRawEnd[foundEndIdx],
    };
}

/**
 * Findet das DOM-Element / die Position für einen bestimmten Zeichen-Offset im Kapitel.
 * Überspringt unsichtbare Whitespace-Zeichen, damit der Seitensprung nie still fehlschlägt.
 */
export function getRectForCharOffset(root, charOffset) {
    const { nodes } = collectTextNodes(root);
    if (nodes.length === 0) return null;

    const measureNodeAt = (item, localIdx) => {
        const val = item.node.nodeValue || '';
        if (!val.length) return null;
        const idx = Math.max(0, Math.min(val.length - 1, localIdx));
        const range = document.createRange();
        range.setStart(item.node, idx);
        range.setEnd(item.node, Math.min(val.length, idx + 1));
        const rect = range.getBoundingClientRect();
        return rect && (rect.width > 0 || rect.height > 0) ? rect : null;
    };

    let targetIdx = nodes.findIndex(n => charOffset >= n.start && charOffset <= n.end);
    if (targetIdx < 0) targetIdx = nodes.length - 1;

    const firstItem = nodes[targetIdx];
    const localStart = Math.max(0, Math.min(firstItem.node.nodeValue.length - 1, charOffset - firstItem.start));
    const direct = measureNodeAt(firstItem, localStart);
    if (direct) return direct;

    // Vorwärts nach dem nächsten sichtbaren Zeichen suchen
    for (let i = targetIdx; i < nodes.length; i++) {
        const val = nodes[i].node.nodeValue || '';
        const from = i === targetIdx ? localStart : 0;
        const m = val.slice(from).search(/\S/);
        if (m >= 0) {
            const r = measureNodeAt(nodes[i], from + m);
            if (r) return r;
        }
    }
    // Rückwärts nach dem vorherigen sichtbaren Zeichen suchen
    for (let i = targetIdx; i >= 0; i--) {
        const val = nodes[i].node.nodeValue || '';
        const trimmed = val.trimEnd();
        if (trimmed.length > 0) {
            const r = measureNodeAt(nodes[i], trimmed.length - 1);
            if (r) return r;
        }
    }
    return null;
}

/**
 * Bestimmt per Binärsuche den exakten Zeichen-Offset des ersten im Viewport sichtbaren Textes.
 */
export function findFirstVisibleCharOffset(root, viewportRect, mode = 'paged') {
    const { nodes } = collectTextNodes(root);
    if (nodes.length === 0 || !viewportRect) return null;

    const visibleNodes = [];
    for (const item of nodes) {
        if (/\S/.test(item.node.nodeValue || '')) {
            visibleNodes.push(item);
        }
    }
    if (visibleNodes.length === 0) return null;

    const isAfterStart = (item) => {
        const val = item.node.nodeValue;
        const idx = val.search(/\S/);
        if (idx < 0) return false;
        const range = document.createRange();
        range.setStart(item.node, idx);
        range.setEnd(item.node, Math.min(val.length, idx + 1));
        const r = range.getBoundingClientRect();
        if (!r || (r.width === 0 && r.height === 0)) return false;
        if (mode === 'scroll') {
            return r.bottom >= viewportRect.top + 4;
        }
        return r.right >= viewportRect.left + 4;
    };

    let lo = 0;
    let hi = visibleNodes.length - 1;
    let best = 0;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (isAfterStart(visibleNodes[mid])) {
            best = mid;
            hi = mid - 1;
        } else {
            lo = mid + 1;
        }
    }

    const chosen = visibleNodes[best];
    const val = chosen.node.nodeValue;
    const firstNonWs = Math.max(0, val.search(/\S/));
    return chosen.start + firstNonWs;
}

/**
 * Findet den exakten Zeichen-Offset im Kapitel unter den Bildschirmkoordinaten (clientX, clientY).
 * Funktioniert 100 % zuverlässig per Range-Geometrie, auch bei user-select: none auf Touch-Geräten.
 */
export function charOffsetFromPoint(root, clientX, clientY, viewportRect = null) {
    const { nodes, fullText } = collectTextNodes(root);
    if (nodes.length === 0) return null;

    // 1. Schneller Pfad über caretRangeFromPoint / caretPositionFromPoint
    try {
        let hitNode = null;
        let hitOff = 0;
        if (typeof document.caretRangeFromPoint === 'function') {
            const r = document.caretRangeFromPoint(clientX, clientY);
            if (r && r.startContainer && r.startContainer.nodeType === Node.TEXT_NODE && root.contains(r.startContainer)) {
                hitNode = r.startContainer;
                hitOff = r.startOffset;
            }
        } else if (typeof document.caretPositionFromPoint === 'function') {
            const p = document.caretPositionFromPoint(clientX, clientY);
            if (p && p.offsetNode && p.offsetNode.nodeType === Node.TEXT_NODE && root.contains(p.offsetNode)) {
                hitNode = p.offsetNode;
                hitOff = p.offset;
            }
        }
        if (hitNode && /\S/.test(hitNode.nodeValue || '')) {
            const found = nodes.find(n => n.node === hitNode);
            if (found) {
                // Geometrie-Check: Blink liefert bei CSS-Multi-Column + translateX auf Folgeseiten teils
                // Offsets aus einer anderen Spalte – nur akzeptieren, wenn der Treffer wirklich nah am Tipp-Punkt liegt!
                const val = hitNode.nodeValue || '';
                const idx = Math.max(0, Math.min(Math.max(0, val.length - 1), hitOff));
                if (val.length > 0) {
                    const checkRange = document.createRange();
                    checkRange.setStart(hitNode, idx);
                    checkRange.setEnd(hitNode, Math.min(val.length, idx + 1));
                    const hr = checkRange.getBoundingClientRect();
                    if (hr && (hr.width > 0 || hr.height > 0)) {
                        const dx = clientX < hr.left ? hr.left - clientX : (clientX > hr.right ? clientX - hr.right : 0);
                        const dy = clientY < hr.top ? hr.top - clientY : (clientY > hr.bottom ? clientY - hr.bottom : 0);
                        const vpCheck = viewportRect || root.getBoundingClientRect();
                        const inVp = hr.right >= vpCheck.left - 4 && hr.left <= vpCheck.right + 4 && hr.bottom >= vpCheck.top - 4 && hr.top <= vpCheck.bottom + 4;
                        if (inVp && dx <= 44 && dy <= 44) {
                            return Math.max(0, Math.min(fullText.length - 1, found.start + idx));
                        }
                    }
                }
            }
        }
    } catch { /* fallback below */ }

    // 2. Bulletproof Range-Fallback (funktioniert immer, auch mit user-select: none)
    const vp = viewportRect || root.getBoundingClientRect();
    const candidates = [];
    const range = document.createRange();

    for (const item of nodes) {
        if (!/\S/.test(item.node.nodeValue || '')) continue;
        range.selectNodeContents(item.node);
        const r = range.getBoundingClientRect();
        if (!r || (r.width === 0 && r.height === 0)) continue;
        if (r.right < vp.left - 24 || r.left > vp.right + 24 || r.bottom < vp.top - 24 || r.top > vp.bottom + 24) {
            continue;
        }
        const dx = clientX < r.left ? r.left - clientX : (clientX > r.right ? clientX - r.right : 0);
        const dy = clientY < r.top ? r.top - clientY : (clientY > r.bottom ? clientY - r.bottom : 0);
        candidates.push({ item, dist: dy * 3 + dx });
    }
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => a.dist - b.dist);

    let bestOffset = null;
    let bestScore = Infinity;
    const topCandidates = candidates.slice(0, 6);

    for (const { item } of topCandidates) {
        const val = item.node.nodeValue || '';
        const len = val.length;
        // Erst per getClientRects die beste Zeile im Textknoten prüfen, dann Zeichen genau bestimmen
        for (let i = 0; i < len; i++) {
            if (/\s/.test(val[i])) continue;
            range.setStart(item.node, i);
            range.setEnd(item.node, i + 1);
            const r = range.getBoundingClientRect();
            if (!r || (r.width === 0 && r.height === 0)) continue;
            if (r.right < vp.left - 4 || r.left > vp.right + 4 || r.bottom < vp.top - 4 || r.top > vp.bottom + 4) {
                continue;
            }
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const dy = Math.abs(clientY - cy);
            const dx = Math.abs(clientX - cx);
            const score = dy * 4 + dx;
            if (score < bestScore) {
                bestScore = score;
                bestOffset = item.start + i;
            }
        }
        if (bestScore < 14) break;
    }

    return bestOffset;
}

/**
 * Ermittelt den ersten und letzten sichtbaren Nicht-Whitespace-Zeichen-Offset auf der
 * aktuell im Viewport sichtbaren Seite (für nahtloses Rand-Blättern beim Markieren).
 */
export function findVisiblePageCharBounds(root, viewportRect) {
    const { nodes } = collectTextNodes(root);
    if (nodes.length === 0 || !viewportRect) return null;

    const range = document.createRange();
    const visibleNodes = [];
    for (const item of nodes) {
        if (!/\S/.test(item.node.nodeValue || '')) continue;
        range.selectNodeContents(item.node);
        const r = range.getBoundingClientRect();
        if (!r || (r.width === 0 && r.height === 0)) continue;
        if (r.right < viewportRect.left - 2 || r.left > viewportRect.right + 2 || r.bottom < viewportRect.top - 2 || r.top > viewportRect.bottom + 2) {
            continue;
        }
        visibleNodes.push(item);
    }
    if (visibleNodes.length === 0) return null;

    const isCharVisible = (node, i) => {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        if (!r || (r.width === 0 && r.height === 0)) return false;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        return cx >= viewportRect.left - 2 && cx <= viewportRect.right + 2
            && cy >= viewportRect.top - 2 && cy <= viewportRect.bottom + 2;
    };

    let first = null;
    for (const item of visibleNodes) {
        const val = item.node.nodeValue || '';
        for (let i = 0; i < val.length; i++) {
            if (/\s/.test(val[i])) continue;
            if (isCharVisible(item.node, i)) {
                first = item.start + i;
                break;
            }
        }
        if (first !== null) break;
    }

    let last = null;
    for (let nIdx = visibleNodes.length - 1; nIdx >= 0; nIdx--) {
        const item = visibleNodes[nIdx];
        const val = item.node.nodeValue || '';
        for (let i = val.length - 1; i >= 0; i--) {
            if (/\s/.test(val[i])) continue;
            if (isCharVisible(item.node, i)) {
                last = item.start + i;
                break;
            }
        }
        if (last !== null) break;
    }

    if (first === null || last === null || last < first) return null;
    return { first, last };
}

/**
 * Erweitert einen Zeichen-Offset auf vollständige Wortgrenzen inkl. direkt anliegender Satzzeichen.
 */
export function expandOffsetToWord(fullText, offset) {
    if (!fullText || fullText.length === 0) return { start: 0, end: 0 };
    let idx = Math.max(0, Math.min(fullText.length - 1, offset));

    // Reine Whitespace-Treffer (z. B. am Absatzende) auf das nächste sichtbare Zeichen snappen
    if (/\s/.test(fullText[idx])) {
        let found = -1;
        for (let i = idx - 1; i >= Math.max(0, idx - 16); i--) {
            if (fullText[i] === '\n' || fullText[i] === '\r') break;
            if (!/\s/.test(fullText[i])) { found = i; break; }
        }
        if (found < 0) {
            for (let i = idx + 1; i < Math.min(fullText.length, idx + 16); i++) {
                if (!/\s/.test(fullText[i])) { found = i; break; }
            }
        }
        if (found < 0) {
            for (let i = idx - 1; i >= 0; i--) {
                if (!/\s/.test(fullText[i])) { found = i; break; }
            }
        }
        if (found < 0) return { start: 0, end: 0 };
        idx = found;
    }

    let start = idx;
    let end = idx + 1;

    if (WORD_CHAR_RE.test(fullText[idx])) {
        while (start > 0 && WORD_CHAR_RE.test(fullText[start - 1])) start--;
        while (end < fullText.length && WORD_CHAR_RE.test(fullText[end])) end++;
    } else if (TRAILING_PUNCT_RE.test(fullText[idx]) || CLOSING_WRAP_RE.test(fullText[idx])) {
        let w = idx;
        while (w > 0 && !WORD_CHAR_RE.test(fullText[w]) && !/\s/.test(fullText[w])) w--;
        if (WORD_CHAR_RE.test(fullText[w])) {
            start = w;
            end = w + 1;
            while (start > 0 && WORD_CHAR_RE.test(fullText[start - 1])) start--;
            while (end < fullText.length && WORD_CHAR_RE.test(fullText[end])) end++;
        }
    } else if (OPENING_WRAP_RE.test(fullText[idx])) {
        if (idx + 1 < fullText.length && WORD_CHAR_RE.test(fullText[idx + 1])) {
            end = idx + 2;
            while (end < fullText.length && WORD_CHAR_RE.test(fullText[end])) end++;
        }
    }

    return snapRangeToPunctuation(fullText, start, end);
}

/**
 * Liefert alle sichtbaren Zeilen-Rechtecke (DOMRect[]) für einen Zeichenbereich [start, end),
 * bereinigt um kollabierenden/abschließenden Whitespace (nie Leerzeilen unter Absätzen).
 */
export function getClientRectsForCharRange(root, startOffset, endOffset) {
    const rawStart = Math.min(startOffset, endOffset);
    const rawEnd = Math.max(startOffset, endOffset);
    if (rawEnd <= rawStart) return [];

    const { nodes, fullText } = collectTextNodes(root);
    const { start, end } = trimCharRange(fullText, rawStart, rawEnd);
    if (end <= start) return [];

    const rects = [];
    const range = document.createRange();

    for (const item of nodes) {
        if (item.end <= start || item.start >= end) continue;
        const rawLocalStart = Math.max(0, start - item.start);
        const rawLocalEnd = Math.min(item.node.nodeValue.length, end - item.start);
        const cleanSlice = trimTextNodeSlice(item.node, rawLocalStart, rawLocalEnd);
        if (!cleanSlice) continue;
        range.setStart(item.node, cleanSlice.localStart);
        range.setEnd(item.node, cleanSlice.localEnd);
        for (const r of Array.from(range.getClientRects())) {
            if (r.width > 0.5 && r.height > 0.5) {
                rects.push(r);
            }
        }
    }
    return rects;
}

/**
 * Erzeugt aus einem Zeichenbereich [startOffset, endOffset) den W3C-Dual-Anchor für die Highlights-API.
 */
export function anchorFromCharRange(root, startOffset, endOffset) {
    const rawStart = Math.min(startOffset, endOffset);
    const rawEnd = Math.max(startOffset, endOffset);
    if (rawEnd <= rawStart) return null;
    const { fullText } = collectTextNodes(root);
    const { start, end } = snapRangeToPunctuation(fullText, rawStart, rawEnd);
    if (end <= start) return null;
    const quote = fullText.slice(start, end);
    return {
        start_offset: start,
        end_offset: end,
        quote_exact: quote,
        quote_prefix: fullText.slice(Math.max(0, start - 36), start),
        quote_suffix: fullText.slice(end, end + 36),
    };
}
