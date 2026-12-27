// Turns $$…$$ into the renderer's own formula syntax, `KaTeX:…`, before the
// text is parsed. Markdown would otherwise take the underscores and backslashes
// of a formula for its own.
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

    // "Spent $$ and then more $$" is not a formula.
    const isInlineFormula = source => source !== '' && source === source.trim() &&
        (source.includes('\\') || !/[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/.test(source));

    /// The end of the $$ pair whose content starts at `from`, or -1.
    const closing = (line, from) => {
        for (let index = from; index < line.length; index += 1) {
            if (line[index] === '\\') index += 1;
            else if (line.startsWith('$$', index)) return index;
        }
        return -1;
    };

    function convertLine(line) {
        let result = '';
        let index = 0;
        while (index < line.length) {
            const character = line[index];
            if (character === '\\') {
                result += line.slice(index, index + 2);
                index += 2;
            } else if (character === '`') {
                const ticks = /^`+/.exec(line.slice(index))[0];
                let end = index + ticks.length;
                do {
                    end = line.indexOf(ticks, end);
                    if (end < 0) break;
                    const run = /^`+/.exec(line.slice(end))[0].length;
                    if (run === ticks.length) break;
                    end += run;
                } while (true);
                const next = end < 0 ? index + ticks.length : end + ticks.length;
                result += line.slice(index, next);
                index = next;
            } else if (line.startsWith('$$', index)) {
                const end = closing(line, index + 2);
                const source = end < 0 ? '' : line.slice(index + 2, end);
                const isAlone = end >= 0 && line.slice(0, index).trim() === '' && line.slice(end + 2).trim() === '';
                const span = isAlone || isInlineFormula(source) ? codeSpan(source, isAlone) : null;
                result += span || '$$';
                index = span ? end + 2 : index + 2;
            } else {
                result += character;
                index += 1;
            }
        }
        return result;
    }

    /// The line that closes a formula opened on line `start`, or -1.
    function closingLine(lines, start, allowsBlank) {
        for (let index = start + 1; index < lines.length; index += 1) {
            const line = lines[index];
            if (/^[ \t]*(`{3}|~{3})/.test(line) || (!allowsBlank && line.trim() === '')) return -1;
            const end = closing(line, 0);
            if (end >= 0) return line.slice(end + 2).trim() === '' ? index : -1;
        }
        return -1;
    }

    return text => {
        if (!text.includes('$$')) return text;

        const lines = text.replace(/\r\n?/g, '\n').split('\n');
        let fence = null;
        let isHTML = false;
        for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index];
            const mark = /^[ \t]*(?:[-+*>][ \t]+|\d+[.)][ \t]+)*(`{3,}|~{3,})(.*)$/.exec(line);
            if (fence) {
                if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
                continue;
            }
            if (mark && !(mark[1][0] === '`' && mark[2].includes('`'))) {
                fence = mark[1];
                continue;
            }
            // Raw HTML runs to the next blank line and is not Markdown inside.
            isHTML = line.trim() !== '' && (isHTML || /^ {0,3}</.test(line));
            // Four spaces make a code block.
            if (isHTML || !line.includes('$$') || /^( {4}| {0,3}\t)/.test(line)) continue;

            const opening = /^([ ]*)\$\$(.*)$/.exec(line);
            if (opening && closing(opening[2], 0) < 0) {
                const end = closingLine(lines, index, opening[2].trim() === '');
                const body = end < 0 ? '' : [opening[2], ...lines.slice(index + 1, end),
                    lines[end].slice(0, closing(lines[end], 0))].join('\n');
                const span = end < 0 ? null : codeSpan(body, true);
                if (span) {
                    lines[index] = opening[1] + span;
                    lines.fill('', index + 1, end + 1);
                    index = end;
                }
                continue;
            }
            lines[index] = convertLine(line);
        }
        return lines.join('\n');
    };
})();
