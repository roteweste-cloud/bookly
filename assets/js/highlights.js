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
 * Berechnet aus einer Browser-Selection den exakten W3C-Dual-Anchor (Offsets + Quote + Prefix/Suffix).
 */
export function selectionToAnchor(root, selection) {
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return null;

    const { nodes, fullText } = collectTextNodes(root);
    let startOffset = -1;
    let endOffset = -1;

    for (const item of nodes) {
        if (item.node === range.startContainer) {
            startOffset = item.start + range.startOffset;
        }
        if (item.node === range.endContainer) {
            endOffset = item.start + range.endOffset;
        }
    }

    // Fallback, falls Start/End auf Element-Ebene liegen
    if (startOffset < 0 || endOffset < 0 || endOffset <= startOffset) {
        const raw = selection.toString().trim();
        if (!raw) return null;
        const idx = fullText.indexOf(raw);
        if (idx < 0) return null;
        startOffset = idx;
        endOffset = idx + raw.length;
    }

    const quote = fullText.slice(startOffset, endOffset).trim();
    if (!quote) return null;

    return {
        start_offset: startOffset,
        end_offset: endOffset,
        quote_exact: quote,
        quote_prefix: fullText.slice(Math.max(0, startOffset - 36), startOffset),
        quote_suffix: fullText.slice(endOffset, endOffset + 36),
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
            return { start: hl.start_offset, end: hl.end_offset };
        }
    }

    // 2. Kontext-Suche (Prefix + Quote oder Quote + Suffix)
    if (hl.quote_prefix) {
        const idx = fullText.indexOf(hl.quote_prefix + quote);
        if (idx >= 0) {
            const s = idx + hl.quote_prefix.length;
            return { start: s, end: s + quote.length };
        }
    }
    if (hl.quote_suffix) {
        const idx = fullText.indexOf(quote + hl.quote_suffix);
        if (idx >= 0) {
            return { start: idx, end: idx + quote.length };
        }
    }

    // 3. Direkte Zitat-Suche
    const idx = fullText.indexOf(quote);
    if (idx >= 0) {
        return { start: idx, end: idx + quote.length };
    }
    return null;
}

/**
 * Wickelt einen Textbereich [start, end) sicher in <mark>-Elemente ein,
 * auch wenn der Bereich über mehrere Inline-/Absatz-Knoten läuft.
 * Gibt alle erzeugten <mark>-Elemente in Dokumentreihenfolge zurück.
 */
export function wrapTextRange(root, start, end, { className = 'bookly-hl', attrs = {}, tailAttrs = {} } = {}) {
    const { nodes } = collectTextNodes(root);
    const affected = nodes.filter(item => item.end > start && item.start < end);
    const created = [];

    // Rückwärts iterieren, damit Split-Operationen frühere Offsets nicht verschieben
    for (let i = affected.length - 1; i >= 0; i--) {
        const item = affected[i];
        const localStart = Math.max(0, start - item.start);
        const localEnd = Math.min(item.node.nodeValue.length, end - item.start);
        if (localEnd <= localStart) continue;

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
    for (const m of marks) {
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
 */
export function applyHighlightsToDom(root, highlights) {
    // Bestehende Marks sauber entfernen (unwrappen)
    unwrapMarks(Array.from(root.querySelectorAll('mark.bookly-hl')));

    if (!highlights || highlights.length === 0) return;

    const { fullText } = collectTextNodes(root);
    const resolved = [];
    for (const hl of highlights) {
        const r = resolveAnchor(fullText, hl);
        if (r) resolved.push({ hl, start: r.start, end: r.end });
    }

    // Von hinten nach vorne anwenden
    resolved.sort((a, b) => b.start - a.start);
    for (const item of resolved) {
        const hasNote = Boolean(item.hl.note && String(item.hl.note).trim() !== '');
        const attrs = {
            'data-hl-id': item.hl.id,
            'data-color': item.hl.color || 'sand',
        };
        if (hasNote) attrs['data-has-note'] = '1';
        wrapTextRange(root, item.start, item.end, {
            className: 'bookly-hl',
            attrs,
            tailAttrs: hasNote ? { 'data-hl-tail': '1' } : {},
        });
    }
}

/**
 * Löst einen Suchtreffer aus PHP (normalisierter Plaintext) exakt auf den rohen DOM-Textbereich auf.
 */
export function resolveSearchMatchInDom(root, hit) {
    const matchStr = String(hit?.match || '').trim();
    if (!matchStr) return null;

    const { fullText } = collectTextNodes(root);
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
 */
export function getRectForCharOffset(root, charOffset) {
    const { nodes } = collectTextNodes(root);
    if (nodes.length === 0) return null;
    const target = nodes.find(n => charOffset >= n.start && charOffset <= n.end) || nodes[nodes.length - 1];
    const local = Math.max(0, Math.min(target.node.nodeValue.length, charOffset - target.start));
    const range = document.createRange();
    range.setStart(target.node, local);
    range.setEnd(target.node, Math.min(target.node.nodeValue.length, local + 1));
    const rect = range.getBoundingClientRect();
    return rect && (rect.width > 0 || rect.height > 0) ? rect : null;
}
