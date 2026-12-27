// Lines the preview up with an editor showing the same text.
//
// Both sides talk in source lines, counted from 0, with a fraction for the way
// through one. A line is the only thing they share: the same paragraph has a
// different height on each side.
const markdownScrollSync = (() => {
    const root = document.getElementById('__markdown_preview__');
    const positionedTags = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'pre', 'tr', 'hr']);
    const selector = Array.from(positionedTags).join();

    // The lines pass through the HTML under a name the document cannot guess, or
    // it could place blocks wherever it likes.
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => String.fromCharCode(97 + byte % 26)).join('');
    const property = `dataLines${nonce}`;
    const attribute = `data-lines${nonce}`;

    // The lines of an element, relative to the piece it was rendered from: an
    // edit further up moves a piece without rendering it again.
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
    let settlesUntil = 0;
    let lastOffset = 0;
    let frame = 0;

    /// Writes the lines of a parsed node into the HTML it turns into.
    function annotate(node) {
        if (positionedTags.has(node.tagName) && node.position?.start?.line) {
            node.properties[property] = `${node.position.start.line - 1},${node.position.end.line}`;
        }
    }

    /// Takes the lines back out of the HTML, so that nodes still compare equal
    /// after they have moved.
    function collect(fragment) {
        for (const element of fragment.querySelectorAll(`[${attribute}]`)) {
            linesOf.set(element, element.getAttribute(attribute).split(',').map(Number));
            element.removeAttribute(attribute);
        }
    }

    /// Gives a node that is kept the lines of the equal one it stands in for.
    function transfer(from, to) {
        if (from.nodeType !== Node.ELEMENT_NODE) return;
        const targets = [to, ...to.querySelectorAll('*')];
        [from, ...from.querySelectorAll('*')].forEach((element, index) => {
            if (!targets[index]) return;
            if (linesOf.has(element)) linesOf.set(targets[index], linesOf.get(element));
            else linesOf.delete(targets[index]);
        });
    }

    function didRender(newPieces) {
        pieces = newPieces;
        blocks = null;
        if (!connection) return;
        // Typing changes the height of the page. Stay with the editor, or at
        // least do not take it for someone scrolling.
        if (!follow()) expectScroll();
    }

    const breaks = source => (source.match(/\r\n|\r|\n/g) || []).length;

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
                if (node.matches('.footnotes')) continue;
                for (const element of [node, ...node.querySelectorAll(selector)]) {
                    const lines = linesOf.get(element);
                    if (!lines || (mayHide && element.getClientRects().length === 0)) continue;
                    const start = first + lines[0];
                    // A list item and its first paragraph start on the same line.
                    if (blocks.length && start <= blocks[blocks.length - 1].start) continue;
                    blocks.push({ element, start, end: first + lines[1] });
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

    /// The points that surround block `index`, as pairs of line and offset. In
    /// between, the page is taken to advance evenly.
    function segments(index) {
        const list = allBlocks();
        const next = index + 1 < list.length
            ? [list[index + 1].start, top(list[index + 1])]
            : [lineCount, contentHeight()];
        if (index < 0) return [[0, 0], next];
        const block = list[index];
        const rect = block.element.getBoundingClientRect();
        const start = [block.start, top(block)];
        // One that contains the next, such as a list item, ends where that starts.
        if (block.end >= next[0]) return [start, next];
        const bottom = rect.bottom + window.scrollY;
        return [start, [block.end, Math.min(bottom, next[1])], next];
    }

    function interpolate(points, value, from, to) {
        let index = 1;
        while (index < points.length - 1 && value > points[index][from]) index += 1;
        const [a, b] = [points[index - 1], points[index]];
        const span = b[from] - a[from];
        const progress = span > 0 ? Math.min(1, Math.max(0, (value - a[from]) / span)) : 0;
        return a[to] + progress * (b[to] - a[to]);
    }

    const offsetForLine = line => allBlocks() && line >= lineCount ? contentHeight() :
        interpolate(segments(last(allBlocks(), block => block.start <= line)), line, 0, 1);
    const lineForOffset = offset => allBlocks() && offset >= contentHeight() ? lineCount :
        interpolate(segments(last(allBlocks(), block => top(block) <= offset)), offset, 1, 0);

    // Lining up the top edges would leave the ends apart, since the two sides
    // rarely have the same height left below. What is lined up instead moves from
    // the top edge to the bottom one as the text is scrolled through. The host
    // does the same, so both ends meet.
    function currentLine() {
        const distance = contentHeight() - window.innerHeight;
        if (distance <= 0) return 0;
        const progress = Math.min(1, Math.max(0, window.scrollY / distance));
        return lineForOffset(progress * contentHeight());
    }

    function scrollToLine(line) {
        requestedLine = line;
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
    }

    const isExpected = () => expected.some(({ offset, time }, index) => Math.abs(window.scrollY - offset) < 1.5 &&
        (index === expected.length - 1 || performance.now() - time < 500));

    function connect(number) {
        connection = number;
        requestedLine = null;
        // Newer systems move the page by themselves when something above grows,
        // which would look like someone scrolling. reading-position.js does it.
        document.documentElement.style.overflowAnchor = number ? 'none' : '';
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

    /// The same within an element of `count` lines. Lines that run together on the
    /// page are still separate in its text.
    function lineWithin(element, count, clientX, clientY) {
        const isCode = element.localName === 'pre';
        const content = (isCode && element.querySelector('code')) || element;
        const text = content.textContent;
        // The line breaks around it are the markup's, not the document's.
        const leading = isCode ? 0 : breaks(text.slice(0, text.length - text.trimStart().length));
        const total = breaks(isCode ? text : text.trim());
        // Code between fences starts on the second line.
        const start = isCode && count > total ? 1 : 0;
        const caret = document.caretRangeFromPoint(clientX, clientY);
        if (caret && content.contains(caret.startContainer) && (isCode || element.localName === 'li' || total + 1 === count)) {
            const before = document.createRange();
            before.setStart(content, 0);
            before.setEnd(caret.startContainer, caret.startOffset);
            return Math.min(count - 1, Math.max(0, start + breaks(before.toString()) - leading));
        }
        // Something in it, such as a formula, has lines the page does not show.
        const rect = element.getBoundingClientRect();
        const progress = rect.height > 0 ? Math.min(0.999, Math.max(0, (clientY - rect.top) / rect.height)) : 0;
        return progress * count;
    }

    /// The line at a point of the page. The element there knows best: notes are
    /// gathered at the end, away from the text around them.
    function lineAt(target, clientX, clientY) {
        for (let element = target; element && element !== root; element = element.parentElement) {
            const lines = linesOf.get(element);
            if (!lines) continue;
            let top = element;
            while (top.parentElement !== root) top = top.parentElement;
            let first = 0;
            for (const { source, nodes } of pieces) {
                if (nodes.includes(top)) break;
                first += breaks(source);
            }
            return first + lines[0] + lineWithin(element, lines[1] - lines[0], clientX, clientY);
        }
        return lineForOffset(clientY + window.scrollY);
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
