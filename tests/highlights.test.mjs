import test from 'node:test';
import assert from 'node:assert/strict';
import {
    expandOffsetToWord,
    isCollapsibleWhitespace,
    snapRangeToPunctuation,
    trimTextNodeSlice,
} from '../assets/js/highlights.js';

function makeNode({ nodeType = 3, nodeValue = '', tagName = null, parentElement = null, previousSibling = null, nextSibling = null }) {
    return { nodeType, nodeValue, tagName, parentElement, previousSibling, nextSibling };
}

test('snapRangeToPunctuation takes trailing sentence and clause punctuation', () => {
    const text = 'Er sah sie an, und sagte: „Es ist soweit.“ Danach ging er?!';

    // Wort vor Komma
    const rComma = snapRangeToPunctuation(text, 0, 13);
    assert.equal(text.slice(rComma.start, rComma.end), 'Er sah sie an,');

    // Satz vor ." + balanciertes öffnendes „
    const quoteStart = text.indexOf('Es ist soweit');
    const rQuote = snapRangeToPunctuation(text, quoteStart, quoteStart + 'Es ist soweit'.length);
    assert.equal(text.slice(rQuote.start, rQuote.end), '„Es ist soweit.“');

    // Mehrfache Satzendzeichen ?!
    const endStart = text.indexOf('Danach ging er');
    const rEnd = snapRangeToPunctuation(text, endStart, endStart + 'Danach ging er'.length);
    assert.equal(text.slice(rEnd.start, rEnd.end), 'Danach ging er?!');
});

test('snapRangeToPunctuation balances parentheses and guillemets without eating next word', () => {
    const text = 'Ein (kurzer) Hinweis und »ein Zitat!« sowie don’t stop.';

    const pStart = text.indexOf('kurzer');
    const rParen = snapRangeToPunctuation(text, pStart, pStart + 'kurzer'.length);
    assert.equal(text.slice(rParen.start, rParen.end), '(kurzer)');

    const gStart = text.indexOf('ein Zitat');
    const rGuil = snapRangeToPunctuation(text, gStart, gStart + 'ein Zitat'.length);
    assert.equal(text.slice(rGuil.start, rGuil.end), '»ein Zitat!«');

    const aStart = text.indexOf('don');
    const rApos = snapRangeToPunctuation(text, aStart, aStart + 3);
    assert.equal(text.slice(rApos.start, rApos.end), 'don');
});

test('expandOffsetToWord includes punctuation even when tapping directly on it', () => {
    const text = 'Letzter Satz.\nNächster Absatz.';
    const dotIdx = text.indexOf('.');

    // Direkt auf den Punkt tippen -> Satz. statt zurückzuspringen
    const onDot = expandOffsetToWord(text, dotIdx);
    assert.equal(text.slice(onDot.start, onDot.end), 'Satz.');

    // Auf das Wort vor dem Punkt tippen -> ebenfalls Satz.
    const onWord = expandOffsetToWord(text, text.indexOf('Satz') + 1);
    assert.equal(text.slice(onWord.start, onWord.end), 'Satz.');

    // Auf den Zeilenumbruch zwischen Absätzen tippen -> niemals nur '\n' zurückgeben
    const nlIdx = text.indexOf('\n');
    const onNl = expandOffsetToWord(text, nlIdx);
    assert.notEqual(text.slice(onNl.start, onNl.end).trim(), '');
    assert.equal(text.slice(onNl.start, onNl.end), 'Satz.');
});

test('expandOffsetToWord handles opening quotes and closing quotes cleanly', () => {
    const text = 'Sie flüsterte: „Komm mit!“';
    const openIdx = text.indexOf('„');
    const closeIdx = text.indexOf('“');

    const onOpen = expandOffsetToWord(text, openIdx);
    assert.equal(text.slice(onOpen.start, onOpen.end), '„Komm');

    const onClose = expandOffsetToWord(text, closeIdx);
    assert.equal(text.slice(onClose.start, onClose.end), 'mit!“');
});

test('isCollapsibleWhitespace and trimTextNodeSlice never highlight blank lines under paragraphs', () => {
    const article = makeNode({ nodeType: 1, tagName: 'ARTICLE' });
    const p1 = makeNode({ nodeType: 1, tagName: 'P', parentElement: article });
    const p2 = makeNode({ nodeType: 1, tagName: 'P', parentElement: article });
    const br = makeNode({ nodeType: 1, tagName: 'BR', parentElement: p1 });

    // Inter-Absatz-Newline direkt unter <article>
    const interBlockNl = makeNode({
        nodeType: 3,
        nodeValue: '\n',
        parentElement: article,
        previousSibling: p1,
        nextSibling: p2,
    });
    assert.equal(isCollapsibleWhitespace(interBlockNl, '\n'), true);
    assert.equal(trimTextNodeSlice(interBlockNl, 0, 1), null);

    // Abschließender Zeilenumbruch + Leerzeichen am Absatzende innerhalb von <p>
    const trailingNlText = makeNode({
        nodeType: 3,
        nodeValue: 'Absatzende.\n   ',
        parentElement: p1,
        previousSibling: null,
        nextSibling: null,
    });
    const trimmed = trimTextNodeSlice(trailingNlText, 0, trailingNlText.nodeValue.length);
    assert.deepEqual(trimmed, { localStart: 0, localEnd: 'Absatzende.'.length });

    // Leerzeichen vor <br> am Zeilenende
    const beforeBr = makeNode({
        nodeType: 3,
        nodeValue: 'Zeile eins.  \n',
        parentElement: p1,
        previousSibling: null,
        nextSibling: br,
    });
    const trimmedBr = trimTextNodeSlice(beforeBr, 0, beforeBr.nodeValue.length);
    assert.deepEqual(trimmedBr, { localStart: 0, localEnd: 'Zeile eins.'.length });

    // Normales Inline-Leerzeichen zwischen zwei Inline-Elementen bleibt erhalten
    const em1 = makeNode({ nodeType: 1, tagName: 'EM', parentElement: p1 });
    const em2 = makeNode({ nodeType: 1, tagName: 'EM', parentElement: p1 });
    const inlineSpace = makeNode({
        nodeType: 3,
        nodeValue: ' ',
        parentElement: p1,
        previousSibling: em1,
        nextSibling: em2,
    });
    assert.equal(isCollapsibleWhitespace(inlineSpace, ' '), false);
    assert.deepEqual(trimTextNodeSlice(inlineSpace, 0, 1), { localStart: 0, localEnd: 1 });
});
