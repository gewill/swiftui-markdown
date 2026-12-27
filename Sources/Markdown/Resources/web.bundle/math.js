// Turns $$…$$ into the renderer's own formula syntax, `KaTeX:…`, before the
// text is parsed. Markdown would otherwise take the underscores and backslashes
// of a formula for its own.
//
// When in doubt it is text: a formula left alone can still be read, while text
// taken for a formula loses its spaces.
//
// Every line stays on its line, so positions in the rendered page still refer
// to the text the host app has.

/// Marks a formula that stands on its own rather than in a line of text. From
/// the private use area, so it means nothing in a document.
const displayMathMark = '\uE000';

/// Tells what each line of a document is, as far as formulas are concerned.
const markdownLines = (() => {
    const quote = /^ {0,3}> ?/;
    const item = /^ {0,3}(?:[-+*]|(\d{1,9})[.)])(?= |$)/;
    const rule = /^ {0,3}(?:(?:- *){3,}|(?:\* *){3,}|(?:_ *){3,})$/;
    const underline = /^ {0,3}(?:=+|-+) *$/;
    const heading = /^ {0,3}#{1,6}(?: |$)/;
    const definition = /^ {0,3}\[[^\]]*\]:/;
    const note = /^ {0,3}\[\^[^\]\s]+\]:/;
    const openFence = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/;
    // What starts raw HTML, and what ends it: the end of a tag, or a blank line.
    const raw = [
        [/^ {0,3}<(?:pre|script|style|textarea)(?=[ >]|$)/i, /<\/(?:pre|script|style|textarea)>/i],
        [/^ {0,3}<!--/, /-->/], [/^ {0,3}<\?/, /\?>/], [/^ {0,3}<!\[CDATA\[/, /\]\]>/], [/^ {0,3}<![a-z]/i, />/],
        [new RegExp('^ {0,3}</?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|' +
            'details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|' +
            'html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|' +
            'summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[ >]|/>|$)', 'i'), null]
    ];
    const lonelyTag = /^ {0,3}<\/?[a-z](?:[^<>"']|"[^"]*"|'[^']*')*> *$/i;

    // The line below the head of a table.
    const delimiterRow = /^ {0,3}(?=.*\|)\|? *:?-+:?(?: *\| *:?-+:?)* *\|?$/;

    const columns = row => row.trim().replace(/^\||\\.|\|$/g, '').split('|').length;

    // Nothing is open. A paragraph of one line may turn out to be the head of a
    // table with as many columns as `head` says.
    const nothing = { containers: [], fence: null, html: null, isParagraph: false, head: 0, isTable: false,
        isIndentedCode: false, isEmptyItem: false, isDefinition: false };

    const expand = line => {
        if (!line.includes('\t')) return line;
        let result = '';
        for (const character of line) result += character === '\t' ? ' '.repeat(4 - result.length % 4) : character;
        return result;
    };
    const indentOf = line => line.length - line.trimStart().length;

    /// Takes the quotes and list items that are open off a line.
    function unwrap(line, containers) {
        let rest = line;
        let depth = 0;
        for (const indent of containers) {
            // A quote is 0, a list item the width of its marker.
            if (indent === 0) {
                if (!quote.test(rest)) break;
                rest = rest.replace(quote, '');
            } else if (rest.trim() === '') {
                rest = '';
            } else if (indentOf(rest) >= indent) {
                rest = rest.slice(indent);
            } else {
                break;
            }
            depth += 1;
        }
        return { rest, depth };
    }

    /// `state` is what the lines above have left open. Returns the state after
    /// the line, whether the line is `text`, and whether it goes on with the
    /// paragraph above. `rest` is the line without its containers.
    function read(line, state) {
        let { containers, fence, html } = state;
        const { isParagraph, head, isTable, isIndentedCode, isEmptyItem, isDefinition } = state;
        let { rest, depth } = unwrap(expand(line), containers);
        const isInside = depth === containers.length;
        const done = (change, extra) => ({
            state: { ...nothing, containers, ...change }, isText: false, continues: false, rest, ...extra
        });

        if (fence && isInside) {
            const close = /^ {0,3}(`{3,}|~{3,}) *$/.exec(rest);
            const isClosed = close && close[1][0] === fence[0] && close[1].length >= fence.length;
            return done({ fence: isClosed ? null : fence });
        }
        if (html && isInside && (html.end || rest.trim() !== '')) {
            return done({ html: html.end && html.end.test(rest) ? null : html });
        }

        const opened = [];
        while (true) {
            // Nobody writes this, and it would take forever.
            if (opened.length > 100) return done();
            if (quote.test(rest)) {
                rest = rest.replace(quote, '');
                opened.push(0);
                continue;
            }
            const marker = item.exec(rest);
            if (!marker || rule.test(rest)) break;
            const after = rest.slice(marker[0].length);
            const isEmpty = after.trim() === '';
            // Only some lists can start right below a paragraph, or code.
            if ((isParagraph || isIndentedCode) && isInside && !opened.length && (isEmpty || (marker[1] && Number(marker[1]) !== 1))) break;
            const space = isEmpty || indentOf(after) > 4 ? 1 : indentOf(after);
            rest = rest.slice(marker[0].length + space);
            opened.push(marker[0].length + space);
        }

        // Text goes on with a paragraph even without the marks of its containers.
        const continues = isParagraph && !opened.length && !(isTable && (!isInside || indentOf(rest) >= 4));
        const outer = containers;
        containers = [...containers.slice(0, depth), ...opened];
        if (rest.trim() === '') {
            // An item that starts with an empty line ends with a second one.
            if (isEmptyItem && isInside && !opened.length) containers = containers.slice(0, -1);
            return done({ isEmptyItem: opened.length > 0 && opened[opened.length - 1] > 0 });
        }
        if (indentOf(rest) >= 4 && !continues) return done({ isIndentedCode: isInside });
        if (indentOf(rest) < 4) {
            const mark = openFence.exec(rest);
            if (mark) return done({ fence: mark[1] || mark[2] });
            if (continues && isInside && !isDefinition && underline.test(rest)) return done();
            if (rule.test(rest)) return done();
            if (heading.test(rest)) return done({}, { isText: true });
            for (const [start, end] of raw) {
                if (start.test(rest)) return done({ html: end && end.test(rest) ? null : { end } });
            }
            if ((!continues || !isInside) && lonelyTag.test(rest)) return done({ html: { end: null } });
            // The title of the address above.
            if (isDefinition && continues && /^ *["'(]/.test(rest)) return done({ isParagraph: true });
            if (note.test(rest) || ((!continues || isDefinition) && definition.test(rest))) {
                // The text of a note, unless it is anything but text.
                const text = note.test(rest) ? rest.replace(note, '') : '';
                const isPlain = text.trim() !== '' && indentOf(text) < 4 &&
                    ![quote, item, openFence, heading, definition, /^ {0,3}</].some(start => start.test(text));
                if (isPlain) return done({ isParagraph: true }, { isText: true });
                // Without an empty line below, text goes on with it.
                return done(note.test(rest) ? {} : { isParagraph: true, isDefinition: true });
            }
        }
        if (continues) containers = outer;
        return done({
            isParagraph: true, head: continues ? 0 : columns(rest),
            isTable: continues && (isTable || (head === columns(rest) && delimiterRow.test(rest.trimEnd())))
        }, { isText: true, continues });
    }

    return { read, unwrap: (line, containers) => unwrap(expand(line), containers), isFence: line => openFence.test(line),
        start: nothing };
})();

const markdownMath = (() => {
    const hasCJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
    const hasSentence = /[\u3001\u3002\uff01\uff0c\uff1a\uff1b\uff1f]|[a-z]{2}[,.]? +[a-z]{2}/i;
    const hasOperator = /[\^_={}+<>|/*\u00b1\u00d7\u00f7\u2200-\u22ff-]/;

    /// Whether what stands between two $$ is a formula rather than prose.
    function isFormula(source, isInline) {
        const formula = source.trim();
        // A formula has a letter or a digit, and is more than an amount.
        if (!/[\p{L}\p{N}\\]/u.test(formula) || /^[\d.,% ]+$/.test(formula) || formula.includes('`')) return false;
        // "Spent $$ and then more $$"
        if (isInline && (formula !== source || formula.includes(']('))) return false;
        if (/\\[a-z{}|,;:! \\]/i.test(formula)) return true;
        if (hasSentence.test(formula)) return false;
        // "$$Profit$$"
        if (/[a-z]{4,}/i.test(formula) && !hasOperator.test(formula)) return false;
        return !hasCJK.test(formula) || (!isInline && hasOperator.test(formula));
    }

    /// `extraLines` keeps the lines below where they are. An empty group is
    /// nothing in a formula, and unlike an empty line does not end a paragraph.
    /// `ticks` are the backticks around it.
    function codeSpan(source, isDisplay, ticks, extraLines = 0) {
        // A % would hide whatever follows it.
        const formula = source.replace(/(\\[^])|%/g, (match, escaped) => escaped || '\\%').replace(/\s+/g, ' ').trim();
        return `${ticks}KaTeX:${isDisplay ? displayMathMark : ''}${formula}${'\n{}'.repeat(extraLines)}${ticks}`;
    }

    // What has to be copied as it is, starting at a [, ], < or !: the address of
    // a link, a reference, the description of a picture, a tag, and code in raw
    // HTML. Each returns the offset past it, or -1. They look no further than
    // this, or a long text of openings without an end would take forever.
    const reach = 4000;

    /// The offset past the bracket that closes the one at `start`.
    function closingBracket(text, start, open, close, limit) {
        let depth = 0;
        for (let index = start; index < limit; index += 1) {
            if (text[index] === '\\') index += 1;
            else if (text[index] === open) depth += 1;
            else if (text[index] === close && (depth -= 1) === 0) return index + 1;
        }
        return -1;
    }

    /// The address and title of a link, from the parenthesis at `start`.
    function linkEnd(text, start) {
        const limit = Math.min(text.length, start + reach);
        const skipSpace = from => {
            while (from < limit && /\s/.test(text[from])) from += 1;
            return from;
        };
        let index = skipSpace(start + 1);
        if (text[index] === '<') {
            index = closingBracket(text, index, '<', '>', limit);
            if (index < 0) return -1;
        } else {
            let depth = 0;
            for (; index < limit && !/\s/.test(text[index]); index += 1) {
                if (text[index] === '\\') index += 1;
                else if (text[index] === '(' && (depth += 1) > 32) return -1; // The parser's own limit.
                else if (text[index] === ')' && (depth -= 1) < 0) return index + 1;
            }
            if (depth !== 0) return -1;
        }
        index = skipSpace(index);
        if (/["']/.test(text[index] || '')) {
            const quote = text[index];
            for (index += 1; index < limit && text[index] !== quote; index += 1) if (text[index] === '\\') index += 1;
            index = skipSpace(index + 1);
        } else if (text[index] === '(') {
            index = closingBracket(text, index, '(', ')', limit);
            if (index < 0) return -1;
            index = skipSpace(index);
        }
        return index < limit && text[index] === ')' ? index + 1 : -1;
    }

    const labelOf = label => label.replace(/\s+/g, ' ').trim().toLowerCase();
    /// The offset past the tag, comment or address in angle brackets at `start`.
    function tagEnd(text, start) {
        const limit = Math.min(text.length, start + reach);
        const past = (end, from) => {
            const index = text.slice(from, limit).indexOf(end);
            return index < 0 ? -1 : from + index + end.length;
        };
        if (text.startsWith('<!--', start)) return past('-->', start + 4);
        if (/[!?]/.test(text[start + 1] || '')) return past('>', start + 2);
        if (!/[a-z/]/i.test(text[start + 1] || '')) return -1;
        let quote = '';
        let hasSpace = false;
        for (let index = start + 1; index < limit; index += 1) {
            const character = text[index];
            if (quote) {
                if (character === quote) quote = '';
            } else if (character === '>') {
                return index + 1;
            } else if (character === '<') {
                return -1;
            } else if (/\s/.test(character)) {
                hasSpace = true;
            } else if (hasSpace && /["']/.test(character)) {
                quote = character;
            }
        }
        return -1;
    }

    const codeTag = /<(code|pre|kbd|samp|tt|script|style|textarea)(?=[\s>])/iy;

    /// `labels` are the references the document defines, if they contain $$.
    function verbatimEnd(text, index, labels) {
        const character = text[index];
        if (character === '<') {
            const end = tagEnd(text, index);
            if (end < 0) return -1;
            codeTag.lastIndex = index;
            const name = codeTag.exec(text);
            if (!name) return end;
            const close = text.slice(end, end + reach).toLowerCase().indexOf(`</${name[1].toLowerCase()}`);
            return close < 0 ? end : end + close;
        }
        if (character === ']') {
            if (text[index + 1] === '(') return linkEnd(text, index + 1);
            return text[index + 1] === '[' ? closingBracket(text, index + 1, '[', ']', Math.min(text.length, index + 1000)) : -1;
        }
        const start = character === '!' ? index + 1 : index;
        if (text[start] !== '[' || (character === '[' && labels.size === 0)) return -1;
        const end = closingBracket(text, start, '[', ']', Math.min(text.length, start + 1000));
        if (end < 0) return -1;
        if (labels.has(labelOf(text.slice(start + 1, end - 1)))) return end;
        if (character === '[') return -1;
        // The description of a picture is plain text.
        if (text[end] === '(') return linkEnd(text, end);
        return text[end] === '[' ? closingBracket(text, end, '[', ']', Math.min(text.length, end + 1000)) : -1;
    }

    /// Whether the word that `index` is in started as an address.
    function isInAddress(text, index) {
        let start = index;
        while (start > 0 && index - start < 2000 && !/[\s<]/.test(text[start - 1])) start -= 1;
        return /(?:^|[^a-z])(?:[a-z][a-z0-9+.-]{1,31}:\/\/|www\.)/i.test(text.slice(start, index));
    }

    /// The offset of the $$ that ends a formula in [from, to), or -1.
    function closing(text, from, to) {
        for (let index = from; index < to; index += 1) {
            if (text[index] === '\\') index += 1;
            else if (text.startsWith('$$', index) && index + 2 <= to) return index;
        }
        return -1;
    }

    /// The offset past the next run of exactly `length` backticks, or -1.
    function closingTicks(text, length, from) {
        for (let index = text.indexOf('`', from); index >= 0; index = text.indexOf('`', index)) {
            const start = index;
            while (text[index] === '`') index += 1;
            if (index - start === length) return index;
        }
        return -1;
    }

    return source => {
        if (!source.includes('$$')) return source;

        const lines = source.replace(/\r\n?/g, '\n').split('\n');
        const labels = new Set();
        if (source.includes(']:')) {
            for (const line of lines) {
                const label = /^[ >]*\[((?:[^\[\]\\]|\\.)*\$\$(?:[^\[\]\\]|\\.)*)\]:/.exec(line);
                if (label) labels.add(labelOf(label[1]));
            }
        }
        // The parser skips a byte order mark.
        const mark = lines[0].startsWith('\uFEFF') ? '\uFEFF' : '';
        lines[0] = lines[0].slice(mark.length);
        const result = [];

        /// A formula over several lines, opened by the $$ at the start of `first`.
        function findBlock(index, first, containers) {
            const body = [first.slice(2)];
            for (let last = index + 1; last < lines.length; last += 1) {
                const { rest, depth } = markdownLines.unwrap(lines[last], containers);
                if (depth < containers.length || markdownLines.isFence(rest) || /^ {0,3}#{1,6} /.test(rest)) return null;
                // Only a bare $$ is a block that may have empty lines.
                if (rest.trim() === '' && body[0].trim() !== '') return null;
                const close = closing(rest, 0, rest.length);
                if (close < 0) {
                    body.push(rest);
                    continue;
                }
                body.push(rest.slice(0, close));
                const formula = body.join('\n');
                const isBlock = rest.slice(close + 2).trim() === '' && isFormula(formula, false) &&
                    // $$ in front of a word is a lot of money.
                    (body[0].trim() === '' || formula.includes('\\') || (hasOperator.test(body[0]) && !hasCJK.test(formula)));
                return isBlock ? { formula, last } : null;
            }
            return null;
        }

        /// Converts the formulas in `text`, which is parsed on its own: a
        /// paragraph, a heading or a cell. `findBlockAt` looks for a formula that
        /// goes on below the line of an offset. Returns the text and, if such a
        /// formula ends below it, how far.
        function convertText(text, isCell, findBlockAt) {
            let output = '';
            let index = 0;
            // Runs of backticks that nothing closes. They would close a formula.
            const strayTicks = new Set();
            const ticks = () => {
                let length = 1;
                while (strayTicks.has(length)) length += 1;
                return '`'.repeat(length);
            };
            const copy = end => {
                output += text.slice(index, end);
                index = end;
            };
            const special = /[\\`[\]<!]|\$\$/g;
            const hasAddress = /:\/\/|www\./i.test(text);
            // The line that `index` is in. It may be very long.
            let lineStart = 0;
            let end = -1;
            while (true) {
                // Nothing before this can matter.
                special.lastIndex = index;
                const next = special.exec(text);
                if (!next) break;
                if (next.index > index) copy(next.index);

                const character = text[index];
                if (character === '\\') {
                    copy(Math.min(index + 2, text.length));
                    continue;
                }
                if (character === '`') {
                    let end = index;
                    while (text[end] === '`') end += 1;
                    const close = closingTicks(text, end - index, end);
                    if (close < 0) strayTicks.add(end - index);
                    copy(close < 0 ? end : close);
                    continue;
                }
                if (character !== '$') {
                    const end = verbatimEnd(text, index, labels);
                    copy(end < 0 ? index + 1 : end);
                    continue;
                }
                if (hasAddress && isInAddress(text, index)) {
                    let end = index;
                    while (end < text.length && !/[\s<]/.test(text[end])) end += 1;
                    copy(end);
                    continue;
                }
                if (text[index + 2] === '$') {
                    // $$$ is a price, or a drawing.
                    let end = index;
                    while (text[end] === '$') end += 1;
                    copy(end);
                    continue;
                }

                if (index > end) {
                    const newline = text.indexOf('\n', index);
                    end = newline < 0 ? text.length : newline;
                    lineStart = text.lastIndexOf('\n', index - 1) + 1;
                }
                const close = closing(text, index + 2, end);
                if (close >= 0) {
                    const formula = text.slice(index + 2, close);
                    const isAlone = !isCell && index - lineStart < 200 && /^[ >]*$/.test(text.slice(lineStart, index)) &&
                        text.slice(close + 2, end).trim() === '';
                    const isWholeCell = isCell && text.slice(0, index).trim() === '' && text.slice(close + 2).trim() === '';
                    // Within a word, or in "$$5-$$10", it is not a formula. Next to
                    // another code span the backticks of both would run together.
                    if (isFormula(formula, !isAlone && !isWholeCell) && !/[\w`$]/.test(text[close + 2] || '') &&
                        !/[\w$]/.test(text[index - 1] || '') && !output.endsWith('`')) {
                        output += codeSpan(formula, isAlone, ticks());
                        index = close + 2;
                        continue;
                    }
                } else {
                    const block = !isCell && findBlockAt(index, end);
                    if (block) {
                        output += codeSpan(block.formula, true, ticks(), block.lines);
                        // Go on below the formula, if the text does.
                        for (let line = 0; line <= block.lines; line += 1) {
                            index = text.indexOf('\n', index) + 1;
                            if (index === 0) return { output, linesBelow: block.lines - line };
                        }
                        output += '\n';
                        continue;
                    }
                }
                copy(index + 2);
            }
            return { output: output + text.slice(index), linesBelow: 0 };
        }

        /// Converts lines [from, to), a paragraph or a heading. Returns the line
        /// to go on from, which is further down after a formula over several.
        function convert(from, to, rests, states) {
            const last = states[states.length - 1];
            if (last.isTable) {
                // The parser takes a table apart before it looks at the text.
                for (const row of lines.slice(from, to)) {
                    result.push(row.replace(/(?:\\[^]|[^\\|])+/g, cell => cell.includes('$$') ? convertText(cell, true).output : cell));
                }
                return { next: to, state: last };
            }
            const text = lines.slice(from, to).join('\n');
            let line = 0;
            let counted = 0;
            const { output, linesBelow } = convertText(text, false, (index, end) => {
                for (let next = text.indexOf('\n', counted); next >= 0 && next < index; next = text.indexOf('\n', counted)) {
                    line += 1;
                    counted = next + 1;
                }
                if (text.slice(index, end).trim() !== rests[line].trim()) return null;
                const block = findBlock(from + line, rests[line].trimStart(), states[line].containers);
                return block && { formula: block.formula, lines: block.last - from - line };
            });
            result.push(output);
            return linesBelow > 0 ? { next: to + linesBelow, state: { ...last, isParagraph: true } } : { next: to, state: last };
        }

        let state = markdownLines.start;
        for (let index = 0; index < lines.length;) {
            const first = markdownLines.read(lines[index], state);
            if (!first.isText) {
                result.push(lines[index]);
                state = first.state;
                index += 1;
                continue;
            }
            const rests = [first.rest];
            const states = [first.state];
            let end = index + 1;
            while (states[states.length - 1].isParagraph && end < lines.length) {
                const next = markdownLines.read(lines[end], states[states.length - 1]);
                if (!next.continues) break;
                rests.push(next.rest);
                states.push(next.state);
                end += 1;
            }
            const converted = convert(index, end, rests, states);
            index = converted.next;
            state = converted.state;
        }
        return mark + result.join('\n');
    };
})();
