// Turns $$…$$ into the renderer's own formula syntax, `KaTeX:…`, before the
// text is parsed. Markdown would otherwise take the underscores and backslashes
// of a formula for its own.
//
// When in doubt it is text: a formula left alone can still be read, while text
// taken for a formula loses its spaces and whatever follows a %.
//
// Every line stays on its line, so positions in the rendered page still refer
// to the text the host app has.

/// Marks a formula that stands on its own rather than in a line of text. From
/// the private use area, so it means nothing in a document.
const displayMathMark = '\uE000';

const markdownMath = (() => {
    const codeSpan = (formula, isDisplay) => {
        // Newlines in a formula are spaces, but they also end a % comment.
        const source = formula.split('\n').map(line => line.replace(/(^|[^\\])%.*$/, '$1').trim()).join(' ').trim();
        if (!source || source.includes('`')) return null;
        return `\`KaTeX:${isDisplay ? displayMathMark : ''}${source}\``;
    };

    const hasCJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
    const isTight = source => source !== '' && source === source.trim();
    // "Spent $$ and then more $$" is not a formula.
    const isInlineFormula = source => isTight(source) && !source.includes('](') &&
        (source.includes('\\') || !hasCJK.test(source));
    // On a line of its own.
    const isFormulaAlone = source => isTight(source) || source.includes('\\') || !hasCJK.test(source);
    // Text right after an opening $$ that is closed on a later line. A bare $$
    // is an opening by itself.
    const opensFormula = source => source.trim() === '' || source.includes('\\') ||
        (/[\^_={}+<>]/.test(source) && !hasCJK.test(source));

    // Prefixes of lists and quotes.
    const fenceLine = /^[ \t]*(?:(?:>|[-+*][ \t]|\d+[.)][ \t])[ \t]*)*(`{3,}|~{3,})(.*)$/;
    // Four spaces make a code block, also inside a list or a quote.
    const codeLine = /^( {4}| {0,3}\t)|^ {0,3}(?:(?:>|[-+*]|\d+[.)]) ?)*(?:>|[-+*]|\d+[.)])(?: {5}| ?\t)/;
    const definitionLine = /^ {0,3}\[[^\]]*\]:/;
    const itemOrHeading = /^ {0,3}(?:[-+*]|\d+[.)]|#{1,6})(?:[ \t]|$)/;
    const htmlLine = /^ {0,3}</;
    const quoteLine = /^ {0,3}>/;

    // What has to be copied as it is: the address of a link, the name of a
    // reference, a tag, or a bare address. Bounded, so that a long paragraph
    // of openings without an end does not take forever.
    const verbatim = new RegExp([
        /\]\((?:[^()\\]|\\[^]|\((?:[^()\\]|\\[^]){0,2000}\)){0,2000}\)/,
        /\]\[[^\]]{0,1000}\]/,
        /<[a-z/!?][^>]{0,4000}>/,
        /(?:https?:\/\/|www\.)\S+/
    ].map(part => part.source).join('|'), 'iy');

    const isFence = line => {
        const mark = fenceLine.exec(line);
        return mark && !(mark[1][0] === '`' && mark[2].includes('`')) ? mark : null;
    };

    return source => {
        if (!source.includes('$$')) return source;

        const text = source.replace(/\r\n?/g, '\n');
        let lineFrom = 0;
        let lineTo = -1;
        const lineEnd = from => {
            // Asked for over and over within a line, which may be very long.
            if (from < lineFrom || from > lineTo) {
                const end = text.indexOf('\n', from);
                lineFrom = from;
                lineTo = end < 0 ? text.length : end;
            }
            return lineTo;
        };
        /// The offset of the $$ that ends a formula in [from, to), or -1.
        const closing = (from, to) => {
            for (let index = from; index < to; index += 1) {
                if (text[index] === '\\') index += 1;
                else if (text.startsWith('$$', index) && index + 2 <= to) return index;
            }
            return -1;
        };
        /// The offset past the next run of exactly `length` backticks, or -1.
        const closingTicks = (length, from, to) => {
            for (let index = text.indexOf('`', from); index >= 0 && index < to; index = text.indexOf('`', index)) {
                const start = index;
                while (text[index] === '`') index += 1;
                if (index - start === length) return index;
            }
            return -1;
        };
        /// Where the paragraph that has a line at `start` ends: code spans and
        /// links do not reach any further.
        const paragraphEnd = start => {
            const isQuote = quoteLine.test(text.slice(start, lineEnd(start)));
            let next = lineEnd(start) + 1;
            while (next < text.length) {
                const line = text.slice(next, lineEnd(next));
                if (line.trim() === '' || isFence(line) || htmlLine.test(line) || itemOrHeading.test(line) ||
                    (!isQuote && quoteLine.test(line))) break;
                next = lineEnd(next) + 1;
            }
            return Math.min(next, text.length);
        };
        /// The $$ that closes a formula opened on an earlier line, or -1.
        const closingBelow = (from, allowsBlank) => {
            for (let start = from; start < text.length; start = lineEnd(start) + 1) {
                const end = lineEnd(start);
                const line = text.slice(start, end);
                if (/^[ \t]*(`{3}|~{3})/.test(line) || (!allowsBlank && line.trim() === '')) return -1;
                const close = closing(start, end);
                if (close >= 0) return text.slice(close + 2, end).trim() === '' ? close : -1;
            }
            return -1;
        };

        let result = '';
        /// Converts from the start of a line to the end of its paragraph and
        /// returns the offset to go on from, again the start of a line.
        const convertParagraph = start => {
            const limit = paragraphEnd(start);
            let index = start;
            const copy = to => {
                result += text.slice(index, to);
                index = to;
            };
            while (index < limit) {
                const character = text[index];
                if (character === '\\') {
                    copy(Math.min(index + 2, limit));
                    continue;
                }
                if (character === '`') {
                    let end = index;
                    while (text[end] === '`') end += 1;
                    const close = closingTicks(end - index, end, limit);
                    copy(close < 0 ? end : close);
                    continue;
                }
                if (/[\]<hw]/i.test(character)) {
                    verbatim.lastIndex = index;
                    if (verbatim.test(text) && verbatim.lastIndex <= limit) {
                        copy(verbatim.lastIndex);
                        continue;
                    }
                }
                if (!text.startsWith('$$', index)) {
                    copy(index + 1);
                    continue;
                }

                const end = lineEnd(index);
                let before = index - 1;
                while (text[before] === ' ') before -= 1;
                const isFirst = before < 0 || text[before] === '\n';
                const close = closing(index + 2, end);
                if (close >= 0) {
                    const formula = text.slice(index + 2, close);
                    const isAlone = isFirst && text.slice(close + 2, end).trim() === '';
                    const isFormula = isAlone ? isFormulaAlone(formula) : isInlineFormula(formula);
                    const span = isFormula ? codeSpan(formula, isAlone) : null;
                    if (span) {
                        result += span;
                        index = close + 2;
                        continue;
                    }
                } else if (isFirst && opensFormula(text.slice(index + 2, end))) {
                    const last = closingBelow(end + 1, text.slice(index + 2, end).trim() === '');
                    const formula = last < 0 ? '' : text.slice(index + 2, last);
                    const span = last < 0 ? null : codeSpan(formula, true);
                    if (span) {
                        const next = lineEnd(last);
                        result += span + '\n'.repeat(formula.split('\n').length - 1) + text.slice(next, next + 1);
                        return next + 1;
                    }
                }
                copy(index + 2);
            }
            return index;
        };

        let fence = null;
        let isHTML = false;
        for (let index = 0; index < text.length;) {
            const end = lineEnd(index);
            const line = text.slice(index, end);
            const mark = isFence(line);
            let isVerbatim = true;
            if (fence) {
                if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
            } else if (mark) {
                fence = mark[1];
            } else {
                // Raw HTML runs to the next blank line and is not Markdown inside.
                isHTML = line.trim() !== '' && (isHTML || htmlLine.test(line));
                isVerbatim = isHTML || line.trim() === '' || codeLine.test(line) || definitionLine.test(line);
            }
            if (isVerbatim) {
                result += text.slice(index, end + 1);
                index = end + 1;
            } else {
                index = convertParagraph(index);
            }
        }
        return result;
    };
})();
