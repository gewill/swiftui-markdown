// The functions the host app calls. Text arrives as an argument, never as
// source code, and nothing in here logs it.
const markdownPage = (() => {
    const root = document.getElementById('__markdown_preview__');
    const allowsRemoteImages = location.pathname === '/index-remote-images.html';
    // What is on the page, in order: the source of each piece and its nodes.
    let pieces = [];
    let isPlain = false;

    // Tags that hide or swallow the text after them until they are closed.
    const swallowing = new Set(('script style iframe object noscript noframes noembed template title textarea select ' +
        'plaintext xmp details audio video svg math rp').split(' '));
    // The ones in which other tags are no tags.
    const verbatim = new Set('script style iframe noframes noembed title textarea xmp'.split(' '));
    // Follows the document on its way through the parser. A name the document
    // cannot guess, or it could bring its own. Another mark goes ahead, since what
    // comes first decides how the rest is read: after a <col> only as columns.
    const endMark = 'end-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16)).join('');
    const startMark = `start-${endMark}`;

    const skip = (pattern, text, index) => {
        pattern.lastIndex = index;
        return pattern.test(text) ? pattern.lastIndex : index;
    };

    /// Where the tag or comment at `start` ends, the way a browser reads it, or
    /// -1 if it does not. HTML has fewer spaces than \s.
    function tagEnd(text, start) {
        const after = (end, from) => {
            const index = text.indexOf(end, from);
            return index < 0 ? -1 : index + end.length;
        };
        if (text.startsWith('<!--', start)) {
            const end = skip(/-?>/y, text, start + 4);
            if (end > start + 4) return end;
            const close = skip(/[^]*?--!?>/y, text, start + 4);
            return close > start + 4 ? close : -1;
        }
        if (!/[a-z]/i.test(text[text[start + 1] === '/' ? start + 2 : start + 1] || '')) return after('>', start + 2);
        let index = skip(/\/?[^\t\n\f\r />]*/y, text, start + 1);
        while (index < text.length) {
            index = skip(/[\t\n\f\r /]*/y, text, index);
            if (text[index] === '>') return index + 1;
            index = skip(/=?[^\t\n\f\r />=]*/y, text, index);
            const value = skip(/[\t\n\f\r ]*=[\t\n\f\r ]*/y, text, index);
            if (value === index) continue;
            if (text[value] === '"' || text[value] === "'") {
                index = after(text[value], value + 1);
                if (index < 0) return -1;
            } else {
                index = skip(/[^\t\n\f\r >]*/y, text, value);
            }
        }
        return -1;
    }

    /// The swallowing tags in a piece of HTML, and those that never end. With
    /// `showsAll` also the ones that are only text as long as the tag around them
    /// is a tag.
    function tagsIn(text, showsAll) {
        const tags = [];
        // A name can be as long as the text. The ones that matter are short.
        const start = /<(?:(\/?)([a-z][^\t\n\f\r />]{0,20})|[!?/])/gi;
        const lacksEnd = new Set();
        let unended = 0;
        for (let match = start.exec(text); match; match = start.exec(text)) {
            const { index, 1: slash, 2: tag } = match;
            const name = (tag || '').toLowerCase();
            // Looking for an end that is not there takes the rest of the text.
            const end = unended < 100 ? tagEnd(text, index) : -1;
            if (end < 0) {
                unended += 1;
                start.lastIndex = index + 1;
                tags.push({ index, name, end: index + 1, isEnded: false });
                continue;
            }
            start.lastIndex = end;
            if (!swallowing.has(name)) continue;
            tags.push({ index, name, end, isClosing: slash === '/', isEnded: true });
            if (slash || showsAll || !verbatim.has(name) || lacksEnd.has(name)) continue;
            const closing = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi');
            closing.lastIndex = end;
            const found = closing.exec(text);
            if (found) start.lastIndex = found.index;
            else lacksEnd.add(name);
        }
        return tags;
    }

    // What holds a sentence, with each of its tags in a node of its own.
    const sentences = new Set(['paragraph', 'heading', 'tableCell']);

    const tagsOf = node => node.type === 'html' ? [node] : (node.children || []).flatMap(tagsOf);

    /// Someone who writes about a <select> does not mean one. Without its end it
    /// would take the rest of the document with it, so it is shown as text.
    /// Works on the parsed document: what stands in code is no tag. `showsAll`
    /// shows every tag that could swallow anything, closed or not.
    function showUnclosedTags({ showsAll }) {
        // The part of a <details> that folds is often written as Markdown, with
        // the tags around it in different blocks.
        const closingDetails = new Map();
        // A Markdown boundary such as </strong> can end the HTML tokenizer's
        // text mode. Keep tags inside a textarea or similar element literal
        // even when its opening and closing tags straddle that boundary.
        const isText = new WeakSet();
        const escapeTag = node => {
            node.value = node.value.replace(/</g, '&lt;');
            isText.add(node);
        };
        const readSentence = (nodes, showsAll) => {
            const tags = nodes.map(node => tagsIn(node.value, true)[0]);
            const lastEnd = new Map();
            tags.forEach((tag, index) => { if (tag?.isClosing) lastEnd.set(tag.name, index); });
            for (let index = 0; index < nodes.length; index += 1) {
                const tag = tags[index];
                if (!tag || tag.isClosing || !verbatim.has(tag.name)) continue;
                if (showsAll || !(lastEnd.get(tag.name) > index)) {
                    for (; index < nodes.length; index += 1) escapeTag(nodes[index]);
                    return;
                }
                // Only title and textarea decode character references.
                // In raw text, escaping a tag would show the escape itself.
                const decodesEntities = tag.name === 'textarea' || tag.name === 'title';
                for (index += 1; !(tags[index]?.isClosing && tags[index].name === tag.name); index += 1) {
                    if (decodesEntities) escapeTag(nodes[index]);
                    else nodes[index].type = 'text';
                }
            }
        };
        // From the end to the start. Returns the closing tags in `node` that
        // have nothing to close in there.
        const visit = (node, showsAll) => {
            // Bold text and links are no bounds for the tags around and in them.
            const children = sentences.has(node.type) ? tagsOf(node) : node.children;
            if (children !== node.children) readSentence(children, showsAll);
            const closing = new Map();
            const countsOf = name => name === 'details' ? closingDetails : closing;
            const count = (name, change) => countsOf(name).set(name, (countsOf(name).get(name) || 0) + change);
            for (const child of children.slice().reverse()) {
                // Notes move to the end of the page, away from what could close them.
                if (child.children) visit(child, showsAll || child.type === 'footnoteDefinition').forEach((number, name) => count(name, number));
                if (child.type !== 'html' || isText.has(child)) continue;
                const { value } = child;
                let parts = [];
                let rest = value.length;
                let textStart = value.length;
                for (const { index, name, end, isClosing, isEnded } of tagsIn(value, showsAll).reverse()) {
                    if (isEnded && !showsAll && (isClosing || countsOf(name).get(name) > 0)) {
                        count(name, isClosing ? 1 : -1);
                        continue;
                    }
                    if (verbatim.has(name) && !isClosing) {
                        // What follows was no HTML in there, and still is none.
                        parts = [];
                        textStart = index;
                    } else {
                        // Its attributes may hold more that looks like a tag.
                        parts.push(value.slice(end, rest), value.slice(index, end).replace(/</g, '&lt;'));
                    }
                    rest = index;
                }
                child.value = value.slice(0, rest) + parts.reverse().join('') + value.slice(textStart).replace(/</g, '&lt;');
            }
            return closing;
        };
        return tree => {
            visit(tree, showsAll);
            tree.children.unshift({ type: 'html', value: `<wbr id="${startMark}">` });
            tree.children.push({ type: 'html', value: `<wbr id="${endMark}">` });
        };
    }

    /// The lines to highlight in a code block, as in {1,3-5}, are written out one
    /// by one. Keeps to those there are.
    function limitHighlights() {
        const linesIn = (list, count) => {
            const ranges = list.split(',').map(part => /^(\d+)(?:-(\d+))?$/.exec(part)).filter(Boolean)
                .map(([, from, to = from]) => [Math.min(from, to), Math.min(count, Math.max(from, to))])
                .sort(([a], [b]) => a - b);
            const lines = [];
            for (const [from, to] of ranges) {
                for (let line = Math.max(1, from, (lines[lines.length - 1] || 0) + 1); line <= to; line += 1) lines.push(line);
            }
            return lines.length > 0 ? `{${lines.join()}}` : '';
        };
        const visit = node => {
            node.children?.forEach(visit);
            if (node.type !== 'code' || !node.meta) return;
            const list = /\{([\d,-]+)\}/.exec(node.meta.split(',').map(part => part.trim()).join());
            // Without its braces the rest cannot make up another list.
            if (list) node.meta = node.meta.replace(/[{}]/g, '') + ' ' + linesIn(list[1], node.value.split('\n').length);
        };
        return visit;
    }

    /// Every row of a table is filled up to the width of the first. A few thousand
    /// characters could ask for millions of cells. Without the alignment of its
    /// columns a row keeps to the cells it has.
    function limitTables() {
        const visit = node => {
            node.children?.forEach(visit);
            if (node.type === 'table' && node.align?.length * node.children.length > 100000) node.align = null;
        };
        return visit;
    }

    // In characters. Laying out a formula takes quadratic time.
    const maxFormula = 20000;

    const codeText = node => node.value || (node.children || []).map(codeText).join('');

    /// Colouring looks at the whole block for every line of it, so a very long one
    /// goes without.
    function choosePlugins(stage, plugins) {
        if (stage !== 'rehype') return plugins;
        const [highlight, ...others] = plugins;
        const long = [];
        const hide = () => function visit(node) {
            if (node.tagName !== 'pre') return node.children?.forEach(visit);
            if (codeText(node).replace(/\n$/, '').split('\n').length <= 1000) return;
            node.tagName = 'long-pre';
            long.push(node);
        };
        const show = () => () => long.forEach(node => { node.tagName = 'pre'; });
        // Another one takes any link with ".mp4" or ".mov" somewhere in it for a
        // film, and what the link says is gone. It has a test to find them.
        return [hide, highlight, show, ...others.filter(plugin => !plugin[1]?.test)];
    }

    /// Code is a formula if it says so with "KaTeX:". The parser would take
    /// `katex.min.css` for one as well, unless it finds something else there. So
    /// is a formula that would take many seconds.
    function keepCode() {
        return function visit(node) {
            if (node.tagName !== 'code') return node.children?.forEach(visit);
            const text = codeText(node);
            const isFormula = /^katex:/i.test(text) || /language-katex/i.test(node.properties?.className);
            if (isFormula ? text.length > maxFormula : /^katex/i.test(text)) node.tagName = 'kept-code';
        };
    }

    /// The parser only counts how often a formula uses macros, whatever they turn
    /// into. This is where it keeps those that the formula defines, and adds up
    /// what comes out of them.
    const maxMacroLetters = 3 * maxFormula;
    let macroLetters = 0;
    function makeMacros() {
        let letters = 0;
        // One token can hold any number of them, as in \verb.
        const count = tokens => {
            const amount = tokens.reduce((sum, token) => sum + Math.max(1, token.text?.length || 0), 0);
            letters += amount;
            macroLetters += amount;
            if (letters > maxFormula || macroLetters > maxMacroLetters) throw new Error('the macros are too long');
        };
        return new Proxy({}, {
            get(macros, name) {
                const macro = macros[name];
                if (!Array.isArray(macro?.tokens)) return macro;
                if (!(macro.numArgs > 0)) {
                    count(macro.tokens);
                    return macro;
                }
                // KaTeX 0.19 pastes arguments into a new array. Count each
                // referenced argument before it allocates those copies.
                return context => {
                    count(macro.tokens);
                    const consume = context.consumeArgs;
                    context.consumeArgs = function (numArgs, delimiters) {
                        this.consumeArgs = consume;
                        const args = consume.call(this, numArgs, delimiters);
                        for (let index = macro.tokens.length - 1; index >= 0; index -= 1) {
                            if (macro.tokens[index].text !== '#') continue;
                            const name = macro.tokens[--index]?.text;
                            if (/^[1-9]$/.test(name) && args[Number(name) - 1]) count(args[Number(name) - 1]);
                        }
                        return args;
                    };
                    return macro;
                };
            },
            set(macros, name, macro) {
                macros[name] = macro;
                return true;
            }
        });
    }
    // Never inherit a trust setting. Each formula still gets a fresh macro budget.
    const katexOptions = { trust: false, get macros() { return makeMacros(); } };

    const buttons = new WeakSet();
    const options = {
        katexOptions,
        dollarFormulas: true,
        filterPlugins: choosePlugins,
        rehypePlugins: [keepCode],
        rewrite: (node, index, parent) => {
            if (node.type !== 'element') return;
            if (node.tagName === 'kept-code') node.tagName = 'code';
            // Formulas and copy buttons are made after this. A document cannot
            // pass anything of its own off as one, nor borrow their styles.
            // A comment can add a class as well, under whatever spelling it likes.
            for (const key of buttons.has(node) ? [] : Object.keys(node.properties || {})) {
                if (!/^class(?:name)?$/i.test(key)) continue;
                const names = [].concat(node.properties[key]).flatMap(name => String(name).split(/\s+/))
                    .filter(name => !/^(?:katex|copied|markdown-)/i.test(name));
                // These make a formula of anything.
                const isMath = name => /^(?:language-math|math-inline|math-display)$/.test(name);
                const { length } = names.some(isMath) ? codeText(node) : '';
                // The parser takes all of the block for the formula, also what
                // raw HTML has put next to the code.
                const isPart = names.includes('language-math') && parent?.tagName === 'pre' && codeText(parent).length !== length;
                node.properties[key] = length > maxFormula || isPart ? names.filter(name => !isMath(name)) : names;
            }
            if (node.tagName === 'pre') {
                const button = copyElement();
                buttons.add(button);
                node.children.push(button);
            }
        }
    };

    function parse(source, showsAll = false) {
        const mayHoldTags = /<[a-z/!?]/i.test(source);
        const remarkPlugins = [limitHighlights, limitTables];
        if (mayHoldTags) remarkPlugins.push([showUnclosedTags, { showsAll }]);
        // The parser counts from behind a byte order mark.
        const text = source.replace(/^\uFEFF/, '');
        const rewrite = (node, ...place) => {
            markdownScrollSync.annotate(node, text);
            options.rewrite(node, ...place);
        };
        const html = markdown.default(source, { ...options, rewrite, remarkPlugins });
        const content = sanitizeMarkdown(html, {
            allowsRemoteImages, inspect: markdownScrollSync.collect, didReplace: markdownScrollSync.inherit
        });
        if (mayHoldTags) {
            // Tags that cross each other can still swallow the rest. The parser
            // has the last word: if the mark is not where it was put, neither is
            // the text before it.
            const mark = content.getElementById(endMark);
            if (!mark || mark.closest('details,svg,rp')) {
                if (showsAll) throw new Error('the end is missing');
                return parse(source, true);
            }
            mark.remove();
            const start = content.getElementById(startMark);
            if (start?.nextSibling?.nodeType === Node.TEXT_NODE) start.nextSibling.data = start.nextSibling.data.replace(/^\n/, '');
            start?.remove();
        }
        return content;
    }

    /// Shows the document as plain text if it cannot be rendered. Leaving the
    /// previous one in place would pass it off as this one.
    function render(source, pieceSize) {
        if (isPlain) clearContent();
        try {
            renderPieces(source, pieceSize);
        } catch (error) {
            renderPlain(source);
        }
    }

    function renderPlain(source) {
        clearContent();
        const plain = document.createElement('div');
        plain.style.whiteSpace = 'pre-wrap';
        plain.textContent = source;
        root.append(plain);
        isPlain = true;
        markdownScrollSync.didRender([{ source, nodes: [] }]);
    }

    function clearContent() {
        pieces = [];
        isPlain = false;
        root.replaceChildren();
    }

    function renderPieces(text, pieceSize) {
        const { head, tail: unchanged, middle } = markdownPieces(pieces.map(piece => piece.source), text, pieceSize);
        // Reuse only a freshly parsed fragment within this render. Each copy
        // has its own DOM and line map and consumes the same macro budget.
        let lastMacroPiece;
        const parsePiece = source => {
            const before = macroLetters;
            if (lastMacroPiece?.source === source && before + lastMacroPiece.macroLetters <= maxMacroLetters) {
                macroLetters += lastMacroPiece.macroLetters;
                const nodes = lastMacroPiece.nodes.map(node => {
                    const copy = node.cloneNode(true);
                    markdownScrollSync.transfer(node, copy);
                    return copy;
                });
                return { source, nodes, before, macroLetters: lastMacroPiece.macroLetters };
            }
            const content = parse(source);
            content.append('\n');
            const piece = { source, nodes: Array.from(content.childNodes), before, macroLetters: macroLetters - before };
            lastMacroPiece = piece.macroLetters > 0 && macroLetters <= maxMacroLetters ? piece : undefined;
            return piece;
        };
        const previous = pieces[head - 1];
        macroLetters = head > 0 ? previous.before + previous.macroLetters : 0;
        const added = middle.map(parsePiece);
        // Which macro is one too many depends on all that come before it.
        const isOver = letters => letters > maxMacroLetters;
        const rest = pieces.slice(pieces.length - unchanged).map(piece => {
            const isSame = piece.macroLetters === 0 || piece.before === macroLetters || (isOver(piece.before) && isOver(macroLetters)) ||
                !isOver(Math.max(piece.before, macroLetters) + piece.macroLetters);
            if (!isSame) return parsePiece(piece.source);
            piece.before = macroLetters;
            macroLetters += piece.macroLetters;
            return piece;
        });
        let tail = 0;
        while (tail < unchanged && rest[unchanged - 1 - tail] === pieces[pieces.length - 1 - tail]) tail += 1;
        added.push(...rest.slice(0, unchanged - tail));
        const replaced = pieces.slice(head, pieces.length - tail);
        const kept = pieces.slice(pieces.length - tail);
        const following = kept.flatMap(piece => piece.nodes)[0] || null;

        // Not if some of `added` was there before: a node has only one place.
        if (tail === unchanged) reuseEqualNodes(replaced, added);

        const reused = new Set(added.flatMap(piece => piece.nodes));
        for (const node of replaced.flatMap(piece => piece.nodes)) {
            if (!reused.has(node)) node.remove();
        }
        let next = following;
        for (const node of added.flatMap(piece => piece.nodes).reverse()) {
            if (node.parentNode !== root) root.insertBefore(node, next);
            next = node;
        }
        pieces = [...pieces.slice(0, head), ...added, ...kept];
        markdownScrollSync.didRender(pieces);
    }

    /// Keeps the nodes at either end that render the same as before, so a loaded
    /// image or a selection survives an edit elsewhere in its piece.
    function reuseEqualNodes(replaced, added) {
        const before = replaced.flatMap(piece => piece.nodes);
        const slots = added.flatMap(piece => piece.nodes.map((_, index) => ({ piece, index })));
        const reuse = (node, { piece, index }) => {
            if (!node.isEqualNode(piece.nodes[index])) return false;
            markdownScrollSync.transfer(piece.nodes[index], node);
            piece.nodes[index] = node;
            return true;
        };
        let start = 0;
        while (start < before.length && start < slots.length && reuse(before[start], slots[start])) start += 1;
        let end = 0;
        while (end < Math.min(before.length, slots.length) - start &&
            reuse(before[before.length - 1 - end], slots[slots.length - 1 - end])) end += 1;
    }

    /// Leaves nothing of the document behind, for a page that will be reused.
    function clear() {
        clearContent();
        // Following a footnote used to leave its name here.
        if (location.hash) history.replaceState(null, '', location.pathname);
        getSelection().removeAllRanges();
        scrollTo(0, 0);
        markdownScrollSync.reset();
        clearTimeout(copiedTimer);
        // The parser keeps the last &name; it has looked up.
        markdown.default('&amp;');
        // `RegExp.input` holds on to the last text that was searched.
        /^/.test('');
    }

    function setTheme(mode) {
        document.documentElement.setAttribute('data-color-mode', mode);
    }

    /// Custom properties go straight onto the root element. Rewriting a <style>
    /// sheet instead re-parses every @font-face in it and drops the already
    /// loaded fonts, which shows up as a flash of fallback text on each change.
    function setStyle(padding, variables) {
        keepReadingPosition(() => {
            root.style.padding = '';
            Object.assign(root.style, padding);
            for (const [name, value] of Object.entries(variables)) {
                if (value === null) document.documentElement.style.removeProperty(name);
                else document.documentElement.style.setProperty(name, value);
            }
            markdownScrollSync.layoutChanged();
        });
    }

    function setFontFaces(css) {
        let element = document.getElementById('__markdown_font_faces__');
        if (!element) {
            element = document.createElement('style');
            element.id = '__markdown_font_faces__';
            document.head.appendChild(element);
        }
        element.textContent = css;
    }

    /// What is seen is what is copied. The source of a formula can hold more: its
    /// comments, for one.
    function textOf(block) {
        // Without the MathML, which repeats every formula out of sight.
        block.classList.add('markdown-copying');
        const text = block.innerText;
        block.classList.remove('markdown-copying');
        return text;
    }

    let copiedTimer = 0;

    // One listener for every copy button: inline handlers would need the policy
    // to allow inline scripts, which is what keeps scripts in a document out.
    root.addEventListener('click', event => {
        const button = event.target.closest('.copied');
        const block = button && button.closest('pre');
        if (!block) return;
        copyTextToClipboard(textOf(block), () => {
            root.querySelector('.copied.active')?.classList.remove('active');
            button.classList.add('active');
            clearTimeout(copiedTimer);
            copiedTimer = setTimeout(() => button.classList.remove('active'), 2000);
        });
    });
    // Jumps within the page are made here. As a navigation they would put a part
    // of the document into the address and the history of a page that is reused.
    root.addEventListener('click', event => {
        const link = event.target.closest('a[href]');
        const target = link && link.getAttribute('href');
        if (!target || !target.startsWith('#')) return;
        event.preventDefault();
        let id = target.slice(1);
        // The names of footnotes are encoded where they are defined, too.
        if (!link.matches('[data-footnote-ref], [data-footnote-backref]')) {
            try { id = decodeURIComponent(id); } catch (error) { /* Not encoded. */ }
        }
        const element = id && (document.getElementById(id) || root.querySelector(`a[name="${CSS.escape(id)}"]`));
        if (!element || !root.contains(element)) return;
        element.scrollIntoView();
        takeReadingPosition();
    });
    // Only a selection has a menu worth showing. The page's own offers Reload.
    document.addEventListener('contextmenu', event => {
        if (getSelection().isCollapsed) event.preventDefault();
    });

    return { render, renderPlain, parse, clear, setTheme, setStyle, setFontFaces };
})();

// Once every script has run, or the first render could come before the ones
// that watch for it.
document.addEventListener('DOMContentLoaded', () => {
    if (window.webkit) window.webkit.messageHandlers.mdPreviewDidReady.postMessage(null);
});
