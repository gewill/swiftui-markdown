// Finds the places where a document can be cut so that rendering the pieces
// separately gives the same result as rendering it whole.
//
// Almost all of an update is spent parsing, and typing changes one paragraph.
// Cutting the text lets the rest of the page keep what it already has.

/// The offsets at which a new piece may start, in ascending order, or null when
/// the document has to be rendered as a whole.
///
/// A cut goes after a blank line and before unindented text, which closes every
/// list, quote and paragraph that was open. Anything that can reach across such
/// a line makes the whole document one piece: raw HTML, link and footnote
/// definitions, and fences that are indented or nested.
function markdownCuts(text) {
    // A display formula may include blank lines that look like block cuts.
    if (/(?:^|[ \t>])\$\$[ \t]*$/m.test(text)) return null;
    if (text.includes('<') || text.includes(']:') || text.includes('[^') || text.includes('\r')) return null;
    // The parser skips a byte order mark, but only where a text begins.
    if (text.includes('\uFEFF')) return null;

    const cuts = [];
    let fence = null;
    let afterBlank = false;
    for (let start = 0; start < text.length;) {
        let end = text.indexOf('\n', start);
        if (end < 0) end = text.length;
        const line = text.slice(start, end);

        if (fence) {
            const closing = /^(`{3,}|~{3,})[ \t]*$/.exec(line);
            if (closing && closing[1][0] === fence[0] && closing[1].length >= fence.length) fence = null;
            else if (/^[ \t]+(`{3}|~{3})/.test(line)) return null;
            afterBlank = false;
        } else if (/^[ \t]*$/.test(line)) {
            // Not trim(): a line holding only a full-width space is text.
            afterBlank = true;
        } else {
            const opening = /^(`{3,}|~{3,})/.exec(line);
            if (!opening && /`{3}|~{3}/.test(line)) return null;
            // List items and quotes may belong with what came before.
            if (afterBlank && start > 0 && !/^([ \t>]|[-+*]([ \t]|$)|\d+[.)])/.test(line)) cuts.push(start);
            // ```code``` on one line is inline code, not a fence.
            if (opening) {
                if (opening[1][0] === '`' && line.indexOf('`', opening[1].length) >= 0) return null;
                fence = opening[1];
            }
            afterBlank = false;
        }
        start = end + 1;
    }
    return cuts;
}

/// Groups blocks up to a target size, cutting early after formulas and reusing
/// the pieces of `previous` that are unchanged at either end.
/// Returns how many to keep at the start and end, and the text in between.
function markdownPieces(previous, text, size = 2000) {
    const cuts = markdownCuts(text);
    if (!cuts) {
        const isSame = previous.length === 1 && previous[0] === text;
        return { head: isSame ? 1 : 0, tail: 0, middle: isSame ? [] : [text] };
    }
    const isCut = new Set(cuts).add(0).add(text.length);

    let head = 0;
    let from = 0;
    while (head < previous.length) {
        const next = from + previous[head].length;
        if (!isCut.has(next) || !text.startsWith(previous[head], from)) break;
        from = next;
        head += 1;
    }

    let tail = 0;
    let to = text.length;
    while (tail < previous.length - head) {
        const piece = previous[previous.length - 1 - tail];
        const next = to - piece.length;
        if (next < from || !isCut.has(next) || !text.startsWith(piece, next)) break;
        to = next;
        tail += 1;
    }

    const middle = [];
    let start = from, blockStart = from;
    for (const cut of cuts) {
        if (cut <= from) continue;
        if (cut >= to) break;
        // A short formula can expand to thousands of nodes. Keep such
        // blocks separate so that identical ones can share the parsing work.
        const formula = /^(?:`{3,}|~{3,})(?:katex|math)\b/i.test(text.slice(blockStart, cut));
        blockStart = cut;
        if (cut - start >= size || formula) {
            middle.push(text.slice(start, cut));
            start = cut;
        }
    }
    if (start < to) middle.push(text.slice(start, to));
    return { head, tail, middle };
}
