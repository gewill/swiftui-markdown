// Lines the preview up with an editor showing the same text.
//
// Both sides talk in source lines, counted from 0, with a fraction for the way
// through one. A line is the only thing they share: the same paragraph has a
// different height on each side.
const markdownScrollSync = (() => {
    const root = document.getElementById('__markdown_preview__');
    const positionedTags = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'pre', 'tr', 'hr']);

    // The lines of an element, relative to the piece it was rendered from: an
    // edit further up moves a piece without rendering it again.
    const linesOf = new WeakMap();
    let pieces = [];
    let blocks = null;
    let lineCount = 0;

    let isReporting = false;
    let requestedLine = null;
    let ignoresScrollUntil = 0;
    let frame = 0;

    /// Writes the lines of a parsed node into the HTML it turns into.
    function annotate(node) {
        if (positionedTags.has(node.tagName) && node.position?.start?.line) {
            node.properties.dataMarkdownLines = `${node.position.start.line - 1},${node.position.end.line}`;
        }
    }

    /// Takes the lines back out of the HTML, so that nodes still compare equal
    /// after they have moved.
    function collect(fragment) {
        for (const element of fragment.querySelectorAll('[data-markdown-lines]')) {
            const lines = element.getAttribute('data-markdown-lines').split(',').map(Number);
            element.removeAttribute('data-markdown-lines');
            if (lines.length === 2 && lines.every(Number.isFinite)) linesOf.set(element, lines);
        }
    }

    /// Gives a node that is kept the lines of the equal one it stands in for.
    function transfer(from, to) {
        if (from.nodeType !== Node.ELEMENT_NODE) return;
        const targets = [to, ...to.querySelectorAll('*')];
        [from, ...from.querySelectorAll('*')].forEach((element, index) => {
            if (linesOf.has(element)) linesOf.set(targets[index], linesOf.get(element));
            else linesOf.delete(targets[index]);
        });
    }

    function didRender(newPieces) {
        pieces = newPieces;
        blocks = null;
        // Typing changes the height of the page. Stay with the editor.
        if (requestedLine !== null) scrollToLine(requestedLine);
    }

    /// Every element with a line, in the order of the page and of the text.
    function allBlocks() {
        if (blocks) return blocks;
        blocks = [];
        let first = 0;
        for (const { source, nodes } of pieces) {
            for (const node of nodes) {
                if (node.nodeType !== Node.ELEMENT_NODE) continue;
                // Notes are gathered at the end, away from where they are written.
                if (node.matches('.footnotes')) continue;
                for (const element of [node, ...node.querySelectorAll('*')]) {
                    const lines = linesOf.get(element);
                    if (!lines) continue;
                    const start = first + lines[0];
                    // A list item and its first paragraph start on the same line.
                    if (blocks.length && start <= blocks[blocks.length - 1].start) continue;
                    blocks.push({ element, start, end: first + lines[1] });
                }
            }
            first += source.split('\n').length - 1;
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
        const start = [block.start, top(block)];
        // One that contains the next, such as a list item, ends where that starts.
        if (block.end >= next[0]) return [start, next];
        const bottom = start[1] + block.element.getBoundingClientRect().height;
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

    const offsetForLine = line =>
        interpolate(segments(last(allBlocks(), block => block.start <= line)), line, 0, 1);
    const lineForOffset = offset =>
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
        if (distance <= 0) return;
        const target = Math.round(offsetForLine(line) / height * distance);
        if (Math.abs(target - window.scrollY) < 1) return;
        ignoreScrolling();
        window.scrollTo(window.scrollX, target);
    }

    /// Scrolling that nobody did with their own hands must not move the editor.
    /// Its events arrive a little later, and cannot be told apart.
    function ignoreScrolling() {
        ignoresScrollUntil = performance.now() + 150;
    }

    function setReporting(isOn) {
        isReporting = isOn;
    }

    function reset() {
        isReporting = false;
        requestedLine = null;
        cancelAnimationFrame(frame);
        didRender([]);
    }

    const post = (name, line) => window.webkit?.messageHandlers[name].postMessage(line);

    window.addEventListener('scroll', () => {
        if (!isReporting || performance.now() < ignoresScrollUntil) return;
        // Whoever scrolls the page leads from here on.
        requestedLine = null;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => post('mdPreviewDidScroll', currentLine()));
    }, { passive: true });
    window.addEventListener('resize', ignoreScrolling);
    for (const type of ['touchstart', 'wheel']) {
        window.addEventListener(type, () => { ignoresScrollUntil = 0; }, { passive: true });
    }

    root.addEventListener('dblclick', event => {
        if (!isReporting || event.target.closest('a, .copied')) return;
        post('mdPreviewDidOpenSource', lineForOffset(event.clientY + window.scrollY));
    });

    return { annotate, collect, transfer, didRender, scrollToLine, currentLine, offsetForLine, lineForOffset, setReporting, reset };
})();
