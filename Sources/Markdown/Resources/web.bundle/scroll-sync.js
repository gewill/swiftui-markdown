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

    /// Writes the lines of a parsed node into the HTML it turns into, and those
    /// of the text right inside it.
    function annotate(node) {
        const { position, children, tagName } = node;
        if (!position?.start?.line) return;
        // The text of a code block only knows its line within the block.
        const isCode = tagName === 'pre' && children[0]?.tagName === 'code' && !children[0].position;
        const texts = [];
        children.forEach((child, index) => {
            // Texts next to each other are one in the HTML.
            if (child.type !== 'text' || children[index - 1]?.type === 'text') return;
            // The first line break in a <pre> is not part of it.
            const isSkipped = tagName === 'pre' && index === 0 && /^[\r\n]/.test(child.value);
            texts.push(child.position?.start?.line ? child.position.start.line - 1 + (isSkipped ? 1 : 0) : -1);
        });
        const end = position.end?.line || position.start.line;
        node.properties[property] = [position.start.line - 1, end, isCode ? 1 : 0, ...texts].join();
    }

    /// Takes the lines back out of the HTML, so that nodes still compare equal
    /// after they have moved.
    function collect(fragment) {
        for (const element of fragment.querySelectorAll(`[${attribute}]`)) {
            const [start, end, isCode, ...lines] = element.getAttribute(attribute).split(',').map(Number);
            element.removeAttribute(attribute);
            linesOf.set(element, { start, end, isCode: isCode === 1 });
            const texts = Array.from(element.childNodes).filter(node => node.nodeType === Node.TEXT_NODE);
            if (texts.length !== lines.length) continue;
            texts.forEach((text, index) => { if (lines[index] >= 0) linesOf.set(text, lines[index]); });
        }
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
                if (node.nodeType !== Node.ELEMENT_NODE) continue;
                // Notes are gathered at the end, away from where they are written.
                // Following them would send the page there and back.
                if (node.matches('.footnotes')) continue;
                for (const element of [node, ...node.querySelectorAll(selector)]) {
                    const lines = linesOf.get(element);
                    if (!lines || (mayHide && element.getClientRects().length === 0)) continue;
                    const start = first + lines.start;
                    // A list item and its first paragraph start on the same line.
                    if (blocks.length && start <= blocks[blocks.length - 1].start) continue;
                    blocks.push({ element, start, end: first + lines.end, first, isCode: lines.isCode });
                }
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
            if (isBefore(list[middle])) low = middle + 1;
            else high = middle;
        }
        return low - 1;
    };

    // The margin above the first line belongs to it, or the tops would not meet.
    const top = block => block.start === 0 ? 0 : block.element.getBoundingClientRect().top + window.scrollY;
    const contentHeight = () => document.documentElement.scrollHeight;
    // A short text ends above the bottom of the page.
    const textEnd = () => Math.min(contentHeight(), root.getBoundingClientRect().bottom + window.scrollY);

    /// Where the lines after the first one start in the text of a block, up to
    /// `limit`, where the next block starts.
    function lineStarts(block, limit) {
        if (block.lineStarts) return block.lineStarts;
        const starts = block.lineStarts = [];
        if (block.isCode || block.end - block.start < 2) return starts;
        const walker = document.createTreeWalker(block.element, NodeFilter.SHOW_TEXT);
        let latest = block.start;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!linesOf.has(node)) continue;
            let line = block.first + linesOf.get(node);
            if (line >= limit) break;
            const add = offset => {
                if (line <= latest || line >= limit || offset >= node.length) return;
                starts.push({ line, node, offset });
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

    /// The offset of a line in the text of a block. Several may share a row, and
    /// are then spread over its height.
    function offsetOfStart({ node, offset }, { element }) {
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        const rect = range.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        const across = box.width > 0 ? Math.min(1, Math.max(0, (rect.left - box.left) / box.width)) : 0;
        return rect.top + window.scrollY + across * rect.height;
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
        const end = block.end >= next[0] ? next
            : [block.end, Math.min(block.element.getBoundingClientRect().bottom + window.scrollY, next[1])];
        if (value > end[axis]) return [end, next];
        const starts = lineStarts(block, next[0]);
        const point = start => [start.line, Math.min(end[1], Math.max(top(block), offsetOfStart(start, block)))];
        const before = last(starts, start => (axis === 0 ? start.line : point(start)[1]) <= value);
        return [
            before < 0 ? [block.start, top(block)] : point(starts[before]),
            before + 1 < starts.length ? point(starts[before + 1]) : end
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

    function scrollToLine(line) {
        requestedLine = line;
        // Whoever scrolled the page before that no longer leads.
        cancelAnimationFrame(frame);
        const height = contentHeight();
        const distance = height - window.innerHeight;
        if (distance <= 0) {
            // The page is about to be back at the top, if it is not already.
            expectScroll(0);
            return;
        }
        const target = Math.round(offsetForLine(line) / height * distance);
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
        expected = expected.filter(({ time }) => now - time < 500);
        expected.push({ offset, time: now });
        isTouched = false;
    }

    // The event of the last one can take any time, unless the page is in use.
    const isExpected = () => expected.some(({ offset, time }, index) => Math.abs(window.scrollY - offset) < 1 &&
        ((index === expected.length - 1 && !isTouched) || performance.now() - time < 500));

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

    /// The line at a point of a code block, whose lines are those of its text.
    function lineInCode(element, { start, end }, caret) {
        const code = element.querySelector('code');
        if (!code || !caret || !code.contains(caret.startContainer)) return null;
        // Code between fences starts on the second line.
        const isFenced = end - start > breaks(code.textContent);
        const before = document.createRange();
        before.setStart(code, 0);
        before.setEnd(caret.startContainer, caret.startOffset);
        return Math.min(end - 1, start + (isFenced ? 1 : 0) + breaks(before.toString()));
    }

    /// The line at a point of the page. The text there knows best: notes are
    /// gathered at the end, away from the text around them, and lines that run
    /// together on the page are still separate in it.
    function lineAt(target, clientX, clientY) {
        let element = target;
        while (element && element !== root && !linesOf.has(element)) element = element.parentElement;
        if (!element || element === root) return lineForOffset(clientY + window.scrollY);
        let outermost = element;
        while (outermost.parentElement !== root) outermost = outermost.parentElement;
        let first = 0;
        for (const { source, nodes } of pieces) {
            if (nodes.includes(outermost)) break;
            first += breaks(source);
        }

        const lines = linesOf.get(element);
        const caret = document.caretRangeFromPoint(clientX, clientY);
        if (lines.isCode) {
            const line = lineInCode(element, lines, caret);
            if (line !== null) return first + line;
        } else if (caret && element.contains(caret.startContainer) && linesOf.has(caret.startContainer)) {
            const { startContainer: text, startOffset } = caret;
            if (text.nodeType === Node.TEXT_NODE) return first + linesOf.get(text) + breaks(text.data.slice(0, startOffset));
        }
        // Something in it, such as a formula, has lines the page does not show.
        const rect = element.getBoundingClientRect();
        const progress = rect.height > 0 ? Math.min(0.999, Math.max(0, (clientY - rect.top) / rect.height)) : 0;
        return first + lines.start + progress * (lines.end - lines.start);
    }

    const post = (name, line) => window.webkit?.messageHandlers[name].postMessage([line, connection]);

    window.addEventListener('scroll', () => {
        // A wide table scrolls sideways, which is no matter of lines.
        const isVertical = window.scrollY !== lastOffset;
        lastOffset = window.scrollY;
        if (!connection || !isVertical || performance.now() < settlesUntil) return;
        if (isExpected()) return;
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
        if (!connection || event.target.closest('a, .copied')) return;
        post('mdPreviewDidOpenSource', lineAt(event.target, event.clientX, event.clientY));
    });

    return { annotate, collect, transfer, didRender, scrollToLine, follow, expectScroll, currentLine, offsetForLine, lineForOffset, lineAt, connect, reset };
})();
