// Lines the preview up with an editor showing the same text.
//
// Both sides talk in source lines, counted from 0, with a fraction for the way
// through one. A line is the only thing they share: the same paragraph has a
// different height on each side.
const markdownScrollSync = (() => {
    const root = document.getElementById('__markdown_preview__');
    // What the page is measured by.
    const selector = 'p,h1,h2,h3,h4,h5,h6,li,pre,tr,hr,div,dt,dd,summary,figcaption';

    // The lines pass through the HTML under a name the document cannot guess, or
    // it could place blocks wherever it likes.
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => String.fromCharCode(97 + byte % 26)).join('');
    const property = `dataLines${nonce}`;
    const attribute = `data-lines${nonce}`;

    // The lines of an element, and the first line of a text node, relative to the
    // piece it was rendered from: an edit further up moves a piece without
    // rendering it again.
    const linesOf = new WeakMap();
    let pieces = [];
    let blocks = null;
    let lineCount = 0;

    // The connection to the editor, by number. 0 is none.
    let connection = 0;
    // The line the editor asked for, until someone scrolls the page.
    let requestedLine = null;
    // Where the last scrolls made by a script ended, and when.
    let expected = [];
    // Whether someone has touched the page since.
    let isTouched = false;
    let settlesUntil = 0;
    let lastOffset = 0;
    let frame = 0;

    const breaks = source => (source.match(/\r\n|\r|\n/g) || []).length;

    const leadingBreaks = text => breaks(/^[\r\n]*/.exec(text)[0]);

    const textOf = node => node.value || (node.children || []).map(textOf).join('');

    // -1 is the line above the first one, where a text may start with a break.
    const unknown = -2;

    /// Makes the line breaks written as &#10; spaces, which is how they look. The
    /// others tell the lines apart.
    function keepWrittenBreaks(text, source) {
        const { start, end } = text.position || {};
        if (!start?.line || !end?.line) return;
        const written = source.slice(start.offset, end.offset);
        if (!/&(?:#|NewLine;)/i.test(written)) return;
        const added = breaks(text.value) - breaks(written);
        if (added <= 0) return;
        // A carriage return and a line feed are one break, however they are
        // written. In Markdown what follows a backslash is only text, in HTML not.
        const breaksIn = source => source.match(/(?:\r|&#(?:0*13|x0*d);)(?:\n|&(?:#0*10|#x0*a|NewLine);)|\r|\n|&(?:#0*1[03]|#x0*[ad]|NewLine);/gi) || [];
        const all = [breaksIn(written.replace(/\\[^\r\n]/g, '')), breaksIn(written)]
            .find(ends => ends.length === added + breaks(written));
        let index = 0;
        text.value = text.value.replace(/\r\n|\r|\n/g, end => {
            const isWritten = all ? !/[\r\n]/.test(all[index]) : index < added;
            index += 1;
            return isWritten ? ' ' : end;
        });
    }

    /// The first line of each text right inside a parsed node.
    function linesOfTexts({ children, tagName }, firstLine, source, keepsBreaks) {
        const texts = [];
        let run = '';
        // Where the text has got to. The parser loses the position of a text that
        // holds an address, or that it joins with another.
        let line = firstLine;
        children.forEach((child, index) => {
            const { start, end } = child.position || {};
            if (child.type !== 'text') {
                // A <br> ends on the next line, but the text after it repeats that.
                if (child.tagName === 'br') return;
                line = end?.line ? end.line - 1 : line + breaks(textOf(child));
                return;
            }
            // Texts next to each other are one in the HTML. Some are not from the
            // document, such as the line break that goes with a <br>.
            if (children[index - 1]?.type !== 'text') {
                texts.push(unknown);
                run = '';
            }
            if (!keepsBreaks) keepWrittenBreaks(child, source);
            let { value } = child;
            // The first line break in a <pre> is not part of it.
            if (tagName === 'pre' && index === 0) value = value.replace(/^(?:\r\n|\r|\n)/, '');
            if (start?.line) {
                line = start.line - 1;
                // The position does not tell whether a line break was left out.
                if (/[\r\n]/.test(source[start.offset])) line += Math.max(0, leadingBreaks(source.slice(start.offset)) - leadingBreaks(value));
            } else if (end?.line && children[index - 1]?.tagName === 'input') {
                // After the box of a task a line break turns into a space.
                line = end.line - 1 - breaks(value);
            } else if (index === 0 && /^(?:li|blockquote)$/.test(tagName) && value[0] === '\n') {
                // This line break only sets the HTML apart.
                line -= 1;
            }
            if (texts[texts.length - 1] === unknown && (start || value.trim() !== '')) texts[texts.length - 1] = line - breaks(run);
            run += value;
            line += breaks(value);
        });
        return texts;
    }

    /// The lines of the formulas right inside a parsed node. Their element is not
    /// made yet, so they cannot carry them.
    const linesOfFormulas = ({ children }) => children
        .filter(child => child.tagName === 'code' && /^katex/i.test(textOf(child)))
        .map(({ position }) => position?.start?.line ? position.start.line - 1 : unknown);

    const inCode = new WeakSet();
    // Line breaks count in there, however they are written: in a <pre> they are
    // seen, and in a formula they end a comment.
    const keeping = new WeakSet();

    /// Writes the lines of a parsed node into the HTML it turns into, and those
    /// of the text right inside it.
    function annotate(node, source) {
        const { position, children, tagName, type } = node;
        if (type === 'root') {
            // Text next to raw HTML may stand on its own. The page has no element
            // for it, so one brings its lines and is taken out again.
            const texts = linesOfTexts(node, 0, source);
            if (children.some(child => child.type === 'text' ? child.value.trim() !== '' : child.tagName === 'code')) {
                children.push({ type: 'element', tagName: 'wbr', properties: { [property]: `,,,${texts}|${linesOfFormulas(node)}` }, children: [] });
            }
            return;
        }
        if (type !== 'element') return;
        const isMath = ([name, value]) => /^class/i.test(name) && /math/i.test(value);
        if (/^(?:pre|(?:kept-)?code)$/.test(tagName) || keeping.has(node) || Object.entries(node.properties).some(isMath)) {
            [node, ...children].forEach(node => keeping.add(node));
        }
        if (inCode.has(node)) {
            children.forEach(child => inCode.add(child));
            return;
        }
        if (!position?.start?.line) return;
        // A code block is taken apart to be coloured, so its lines are those of
        // its text. The ones between fences start on the second line.
        const mark = tagName === 'pre' && children[0]?.tagName === 'code' ? source[position.start.offset] : '<';
        const codeStart = mark === '<' ? -1 : /[`~]/.test(mark) ? 1 : 0;
        if (codeStart >= 0) children.forEach(child => inCode.add(child));
        const start = position.start.line - 1;
        node.properties[property] = `${[start, position.end?.line || start + 1, codeStart, ...linesOfTexts(node, start, source, keeping.has(node))]}|${linesOfFormulas(node)}`;
    }

    /// Takes the lines back out of the HTML, so that nodes still compare equal
    /// after they have moved.
    function collect(fragment) {
        // The browser cuts a long text into several nodes.
        fragment.normalize();
        for (const element of fragment.querySelectorAll(`[${attribute}]`)) {
            const [own, formulas] = element.getAttribute(attribute).split('|');
            const [start, end, codeStart, ...lines] = own.split(',');
            element.removeAttribute(attribute);
            const holder = start === '' ? fragment : element;
            if (holder === fragment) element.remove();
            else linesOf.set(element, { start: Number(start), end: Number(end), codeStart: Number(codeStart) });
            const assign = (nodes, lines, valueOf) => {
                if (nodes.length !== lines.length) return;
                nodes.forEach((node, index) => { if (Number(lines[index]) !== unknown) linesOf.set(node, valueOf(Number(lines[index]))); });
            };
            const nodes = Array.from(holder.childNodes);
            assign(nodes.filter(node => node.nodeType === Node.TEXT_NODE), lines, line => line);
            assign(nodes.filter(node => node.className === 'katex'), formulas.split(','), line => ({ start: line, end: line + 1, codeStart: -1 }));
        }
    }

    function inherit(from, to) {
        if (linesOf.has(from)) linesOf.set(to, linesOf.get(from));
    }

    const walk = node => document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);

    /// Gives a node that is kept the lines of the equal one it stands in for.
    function transfer(from, to) {
        const [source, target] = [walk(from), walk(to)];
        do {
            const { currentNode: node } = target;
            if (linesOf.has(source.currentNode)) linesOf.set(node, linesOf.get(source.currentNode));
            else linesOf.delete(node);
        } while (source.nextNode() && target.nextNode());
    }

    function didRender(newPieces) {
        pieces = newPieces;
        blocks = null;
        if (!connection) return;
        // Typing changes the height of the page. Stay with the editor, or at
        // least do not take it for someone scrolling.
        if (!follow()) expectScroll();
    }

    /// Every element with a line, in the order of the page and of the text.
    function allBlocks() {
        if (blocks) return blocks;
        blocks = [];
        let first = 0;
        for (const { source, nodes } of pieces) {
            // What a closed <details> holds has no place on the page. Only raw
            // HTML can hide anything, and looking takes time.
            const mayHide = source.includes('<');
            for (const node of nodes) {
                if (node.nodeType === Node.TEXT_NODE && linesOf.has(node) && node.data.trim() !== '') {
                    // Right next to raw HTML text can stand on its own. It may begin
                    // on the line of what comes before it, and count from the next.
                    const previous = blocks.length ? blocks[blocks.length - 1].start : -1;
                    // What is on that line belongs to the one before.
                    const lineEnd = node.data.search(/[\r\n]/);
                    const ownLine = lineEnd < 0 ? node.data : node.data.slice(0, lineEnd);
                    if (first + linesOf.get(node) <= previous && ownLine.trim() !== '') {
                        blocks[blocks.length - 1].tail = { node, end: ownLine.length };
                    }
                    const end = first + linesOf.get(node) + breaks(node.data.trimEnd()) + 1;
                    let start = first + linesOf.get(node);
                    let offset = 0;
                    for (const { 0: space, index } of node.data.matchAll(/^\s+|(?:\r\n|\r|\n)\s*/g)) {
                        if (start > previous && index > 0) break;
                        start += breaks(space);
                        offset = index + space.length;
                    }
                    if (start > previous && start < end) blocks.push({ element: node, offset, start, end, first, isCode: false });
                }
                if (node.nodeType !== Node.ELEMENT_NODE) continue;
                // Notes are gathered at the end, away from where they are written.
                // Following them would send the page there and back.
                if (node.matches('.footnotes')) continue;
                const before = blocks.length;
                for (const element of [node, ...node.querySelectorAll(selector)]) {
                    const lines = linesOf.get(element);
                    if (!lines || (mayHide && element.getClientRects().length === 0)) continue;
                    const start = first + lines.start;
                    // A list item and its first paragraph start on the same line.
                    if (blocks.length && start <= blocks[blocks.length - 1].start) continue;
                    blocks.push({ element, start, end: first + lines.end, first, isCode: lines.codeStart >= 0 });
                }
                // So does a link or a formula after a tag.
                if (before > 0 && blocks.length === before && node.textContent.trim() !== '' && !node.matches(selector) &&
                    first + linesOf.get(node)?.start <= blocks[before - 1].start) blocks[before - 1].tail = { node };
            }
            first += breaks(source);
        }
        lineCount = first + 1;
        return blocks;
    }

    const last = (list, isBefore) => {
        let low = 0;
        let high = list.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (isBefore(list[middle], middle)) low = middle + 1;
            else high = middle;
        }
        return low - 1;
    };

    /// Where a character or an element is on the page, if it is there.
    function rectOf({ node, offset }) {
        if (node.nodeType === Node.ELEMENT_NODE) return node.getClientRects()[0];
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        return range.getClientRects()[0];
    }

    function boxOf(node) {
        if (node.nodeType === Node.ELEMENT_NODE) return node.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect();
    }

    /// Where a block ends, with the text that follows it on the same line.
    function bottomOf({ element, tail }) {
        const { bottom } = boxOf(element);
        if (!tail) return bottom + window.scrollY;
        let box = boxOf(tail.node);
        if (tail.end !== undefined) {
            const range = document.createRange();
            range.setStart(tail.node, 0);
            range.setEnd(tail.node, tail.end);
            box = range.getBoundingClientRect();
        }
        return Math.max(bottom, box.bottom) + window.scrollY;
    }

    /// The same on the page, wherever it is scrolled to.
    const placeOf = ({ top, bottom, left, right }) => ({ top: top + window.scrollY, bottom: bottom + window.scrollY, left, right });

    // The margin above the first line belongs to it, or the tops would not meet.
    const top = ({ start, element, offset }) => start === 0 ? 0 :
        ((offset > 0 && rectOf({ node: element, offset })) || boxOf(element)).top + window.scrollY;
    const contentHeight = () => document.documentElement.scrollHeight;
    // A short text ends above the bottom of the page.
    const textEnd = () => Math.min(contentHeight(), root.getBoundingClientRect().bottom + window.scrollY);

    /// Where the lines after the first one start in the text of a block, up to
    /// `limit`, where it ends or the next one starts.
    function lineStarts(block, limit) {
        if (block.lineStarts) return block.lineStarts;
        const starts = block.lineStarts = [];
        if (block.isCode || block.end - block.start < 2) return starts;
        const walker = walk(block.element);
        let latest = block.start;
        for (let node = walker.currentNode; node; node = walker.nextNode()) {
            if (!linesOf.has(node)) continue;
            if (node.nodeType === Node.ELEMENT_NODE) {
                // A picture or a formula has a line, but no text that knows it.
                if (!node.matches('img, .markdown-blocked-image, .katex')) continue;
                const line = block.first + linesOf.get(node).start;
                if (line <= latest || line >= limit || !rectOf({ node })) continue;
                starts.push({ line, node, offset: 0 });
                latest = line;
                continue;
            }
            let line = block.first + linesOf.get(node);
            if (line >= limit) break;
            let isHidden = false;
            const add = offset => {
                if (isHidden || line <= latest || line >= limit) return;
                // Neither an indentation nor an empty line has a place on the page.
                while (/[ \t\f]/.test(node.data[offset])) offset += 1;
                if (offset >= node.length || /[\r\n]/.test(node.data[offset])) return;
                const start = { line, node, offset };
                if (starts[starts.length - 1]?.node !== node && !rectOf(start)) {
                    // Inside a closed <details>.
                    isHidden = true;
                    return;
                }
                starts.push(start);
                latest = line;
            };
            add(0);
            for (const { 0: end, index } of node.data.matchAll(/\r\n|\r|\n/g)) {
                line += 1;
                add(index + end.length);
            }
        }
        return starts;
    }

    // Text can move within a block that stays the same size.
    let layoutCount = 0;
    const layoutChanged = () => { layoutCount += 1; };
    document.fonts.addEventListener('loadingdone', layoutChanged);

    /// The offset of a line in the text of a block. The ones that share a row are
    /// spread over its height in their order. Going by where they are would lead
    /// back and forth in a text that runs from right to left.
    function offsetOfStart(starts, index, block) {
        const { element } = block;
        // Every scroll event looks at the same few hundred of them, and in a long
        // text each look takes time.
        const box = placeOf(boxOf(element));
        const layout = [layoutCount, window.innerWidth, box.top, box.bottom, box.left, box.right].join();
        if (block.layout !== layout) Object.assign(block, { layout, places: new Map() });
        const { places } = block;
        const placeAt = index => {
            if (!places.has(index)) places.set(index, placeOf(rectOf(starts[index]) || boxOf(element)));
            return places.get(index);
        };
        const middle = ({ top, bottom }) => (top + bottom) / 2;
        const place = placeAt(index);
        const row = last(starts, (_, index) => middle(placeAt(index)) < place.top) + 1;
        const next = last(starts, (_, index) => middle(placeAt(index)) <= place.bottom) + 1;
        const head = placeAt(Math.min(row, index));
        const holder = element.nodeType === Node.ELEMENT_NODE ? element : root;
        const isReversed = getComputedStyle(holder).direction === 'rtl';
        const width = box.right - box.left;
        const indent = width > 0 ? Math.min(1, Math.max(0, (isReversed ? box.right - head.right : head.left - box.left) / width)) : 0;
        const progress = Math.max(0, index - row) / Math.max(1, next - row, index - row + 1);
        return head.top + (head.bottom - head.top) * (indent + (1 - indent) * progress);
    }

    /// The points on either side of a line (`axis` 0) or an offset (1) within
    /// block `index`, as pairs of line and offset. In between, the page is taken
    /// to advance evenly.
    function segment(index, value, axis) {
        const list = allBlocks();
        const next = index + 1 < list.length
            ? [list[index + 1].start, top(list[index + 1])]
            : [lineCount, textEnd()];
        if (index < 0) return [[0, 0], next];
        const block = list[index];
        // One that contains the next, such as a list item, ends where that starts.
        // Below the last one there may be notes.
        const isLast = index + 1 === list.length;
        const end = block.end >= next[0] && !isLast ? next
            : [Math.min(block.end, next[0]), Math.min(bottomOf(block), next[1])];
        if (value > end[axis]) return [end, next];
        const starts = lineStarts(block, Math.min(block.end, next[0]));
        const point = index => [starts[index].line, Math.min(end[1], Math.max(top(block), offsetOfStart(starts, index, block)))];
        const before = last(starts, (start, index) => (axis === 0 ? start.line : point(index)[1]) <= value);
        return [
            before < 0 ? [block.start, top(block)] : point(before),
            before + 1 < starts.length ? point(before + 1) : end
        ];
    }

    function interpolate([a, b], value, from) {
        const to = 1 - from;
        const span = b[from] - a[from];
        const progress = span > 0 ? Math.min(1, Math.max(0, (value - a[from]) / span)) : 0;
        return a[to] + progress * (b[to] - a[to]);
    }

    const offsetForLine = line => allBlocks() && line >= lineCount ? contentHeight() :
        interpolate(segment(last(allBlocks(), block => block.start <= line), line, 0), line, 0);
    const lineForOffset = offset => allBlocks() && offset >= textEnd() ? lineCount :
        interpolate(segment(last(allBlocks(), block => top(block) <= offset), offset, 1), offset, 1);

    // Lining up the top edges would leave the ends apart, since the two sides
    // rarely have the same height left below. What is lined up instead moves from
    // the top edge to the bottom one as the text is scrolled through. The host
    // does the same, so both ends meet.
    function currentLine() {
        const distance = contentHeight() - window.innerHeight;
        // At the top it is the first line, even if nothing is shown for it.
        if (distance <= 0 || window.scrollY <= 0) return 0;
        const progress = Math.min(1, Math.max(0, window.scrollY / distance));
        return lineForOffset(progress * contentHeight());
    }

    /// Where the page is scrolled to for a line of the editor.
    function placeForLine(line) {
        const height = contentHeight();
        return Math.round(offsetForLine(line) / height * Math.max(0, height - window.innerHeight));
    }

    function scrollToLine(line) {
        requestedLine = line;
        // Whoever scrolled the page before that no longer leads.
        cancelAnimationFrame(frame);
        if (contentHeight() <= window.innerHeight) {
            // The page is about to be back at the top, if it is not already.
            expectScroll(0);
            return;
        }
        const target = placeForLine(line);
        if (Math.abs(target - window.scrollY) >= 1) window.scrollTo(window.scrollX, target);
        expectScroll();
    }

    /// Returns to the line the editor asked for. False if someone has scrolled
    /// the page since, or nobody ever asked.
    function follow() {
        if (requestedLine === null) return false;
        scrollToLine(requestedLine);
        return true;
    }

    /// Call after a script has scrolled. The event arrives later, and must not
    /// move the editor. On iOS there is a second one, once the scroll view has
    /// caught up, when the page may already be somewhere else.
    function expectScroll(offset = window.scrollY) {
        const now = performance.now();
        expected = expected.filter(({ time }) => now - time < 3000);
        expected.push({ offset, time: now });
        isTouched = false;
    }

    // The events can take their time on a busy device, unless the page is in use.
    // One that ends where the editor is has nothing to tell it.
    const isExpected = () => expected.some(({ offset, time }) => Math.abs(window.scrollY - offset) < 1 && performance.now() - time < (isTouched ? 500 : 3000)) ||
        (!isTouched && requestedLine !== null && Math.abs(window.scrollY - placeForLine(requestedLine)) < 1.5);

    function connect(number) {
        connection = number;
        requestedLine = null;
        cancelAnimationFrame(frame);
        // The event of the last scroll may still be on its way.
        expectScroll();
    }

    function reset() {
        connect(0);
        expected = [];
        settlesUntil = 0;
        lastOffset = 0;
        didRender([]);
    }

    /// The line at a point of a code block, whose text knows no lines of its own.
    function lineInCode(element, caret) {
        const { start, end, codeStart } = linesOf.get(element);
        const code = element.querySelector('code');
        if (!code || !caret || !code.contains(caret.startContainer)) return null;
        const before = document.createRange();
        before.setStart(code, 0);
        before.setEnd(caret.startContainer, caret.startOffset);
        return Math.min(end - 1, start + codeStart + breaks(before.toString()));
    }

    /// The line at a point of the page. The text there knows best: notes are
    /// gathered at the end, away from the text around them, and lines that run
    /// together on the page are still separate in it.
    function lineAt(target, clientX, clientY) {
        const caret = document.caretRangeFromPoint(clientX, clientY);
        const text = caret?.startContainer;
        const isKnown = text?.nodeType === Node.TEXT_NODE && root.contains(text) && target.contains(text) && linesOf.has(text);
        let element = target;
        while (element && element !== root && !linesOf.has(element)) element = element.parentElement;
        if (!isKnown && (!element || element === root)) return lineForOffset(clientY + window.scrollY);

        let outermost = isKnown ? text : element;
        while (outermost.parentNode !== root) outermost = outermost.parentNode;
        let first = 0;
        for (const { source, nodes } of pieces) {
            if (nodes.includes(outermost)) break;
            first += breaks(source);
        }
        if (isKnown) return first + linesOf.get(text) + breaks(text.data.slice(0, caret.startOffset));

        const { start, end, codeStart } = linesOf.get(element);
        const line = codeStart < 0 ? null : lineInCode(element, caret);
        if (line !== null) return first + line;
        // Something in it, such as a formula, has lines the page does not show.
        const rect = element.getBoundingClientRect();
        const progress = rect.height > 0 ? Math.min(0.999, Math.max(0, (clientY - rect.top) / rect.height)) : 0;
        return first + start + progress * (end - start);
    }

    const post = (name, line) => window.webkit?.messageHandlers[name].postMessage([line, connection]);

    window.addEventListener('scroll', () => {
        // A wide table scrolls sideways, which is no matter of lines.
        const isVertical = window.scrollY !== lastOffset;
        const before = lastOffset;
        lastOffset = window.scrollY;
        if (!connection || !isVertical || performance.now() < settlesUntil) return;
        // A page that got shorter is pulled up, and nobody scrolled.
        const end = Math.max(0, contentHeight() - window.innerHeight);
        const isPulled = before > end + 1 && Math.abs(window.scrollY - end) < 1.5;
        if (isPulled || isExpected()) return;
        // Whoever scrolls the page leads from here on.
        expected = [];
        requestedLine = null;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => post('mdPreviewDidScroll', currentLine()));
    }, { passive: true });
    // WebKit moves the page by itself for a moment after its size has changed.
    window.addEventListener('resize', () => { settlesUntil = performance.now() + 150; });
    for (const type of ['touchstart', 'wheel', 'mousedown', 'keydown']) {
        window.addEventListener(type, () => {
            settlesUntil = 0;
            // From now on only the last scroll can still be a script's: the reader
            // may go back to where an earlier one ended.
            expected = expected.slice(-1);
            isTouched = true;
        }, { passive: true });
    }
    // Opening a <details> brings out what it holds. The event does not bubble.
    root.addEventListener('toggle', () => { blocks = null; }, true);

    root.addEventListener('dblclick', event => {
        if (!connection || event.target.closest('a[href], .copied')) return;
        post('mdPreviewDidOpenSource', lineAt(event.target, event.clientX, event.clientY));
    });

    return { layoutChanged, annotate, collect, inherit, transfer, didRender, scrollToLine, follow, expectScroll, currentLine, offsetForLine, lineForOffset, lineAt, connect, reset };
})();
