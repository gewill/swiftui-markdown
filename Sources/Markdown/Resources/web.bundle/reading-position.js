// Keep the passage being read when WKWebView reflows for a new viewport, or when
// a picture or a font arrives long after the text around it.
// All state stays in this document; no Markdown text leaves the web view.
(() => {
    const root = document.getElementById('__markdown_preview__');
    let blocks = [];
    let known = new Set();
    // Whether `blocks` may hold some that take up no space.
    let mayHide = false;
    let anchor = null;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let frame = 0;
    let restoring = false;
    // How tall the text was when the anchor was taken.
    let contentHeight = 0;

    const viewportChanged = () => width !== window.innerWidth || height !== window.innerHeight;

    // Blocks run down the page in order, so a long document needs a handful of
    // measurements per frame rather than one for every block above the viewport.
    function firstVisibleBlock() {
        // Inside a closed <details> a block has no position to compare. There can
        // be thousands, so look at them once, not every frame.
        if (mayHide) {
            blocks = blocks.filter(element => element.getBoundingClientRect().height > 0);
            mayHide = false;
        }
        let low = 0;
        let high = blocks.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            const rect = blocks[middle].getBoundingClientRect();
            if (rect.bottom <= 0) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    const hasSize = rect => rect.height > 0 && rect.width > 0;

    function boxOf({ node, offset }) {
        if (node.nodeType !== Node.TEXT_NODE) return node.getBoundingClientRect();
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 1);
        return range.getBoundingClientRect();
    }

    /// What is at the top of the viewport within a block that begins above it: a
    /// character, or a picture. The block itself would not do. It also grows
    /// when something changes further down in it.
    function placeWithin(element, rect) {
        const caret = document.caretRangeFromPoint(Math.min(window.innerWidth - 1, Math.max(1, rect.left + 2)), 1);
        if (!caret || !element.contains(caret.startContainer)) return null;
        let { startContainer: node, startOffset: offset } = caret;
        if (node.nodeType !== Node.TEXT_NODE) {
            node = node.childNodes[offset] || node.childNodes[offset - 1];
            offset = 0;
            if (!node || (node.nodeType !== Node.TEXT_NODE && node.nodeType !== Node.ELEMENT_NODE)) return null;
        }
        const end = node.nodeType === Node.TEXT_NODE ? Math.min(node.length, offset + 20) : offset + 1;
        for (; offset < end; offset += 1) {
            const box = boxOf({ node, offset });
            // Spaces that are not shown have no box.
            if (hasSize(box)) return box.top < height && box.bottom > -height ? { node, offset, box } : null;
        }
        return null;
    }

    function isInBlock(node) {
        while (node && node !== root && !known.has(node)) node = node.parentNode;
        return node !== root;
    }

    /// Remembers the passage that is being read.
    function take() {
        contentHeight = root.offsetHeight;
        anchor = null;
        // At the top there is nothing to return to.
        if (window.scrollY <= 0) return;
        // On attachment WebKit may already scroll while innerHeight is zero.
        // In that case only the top edge is known, not a viewport fraction.
        const visibleHeight = height || 1;
        // Prefer the first complete block near the top. Otherwise retain the
        // position within a paragraph/code block taller than the viewport.
        let item = null;
        let empty = 0;
        for (let index = firstVisibleBlock(); index < blocks.length; index += 1) {
            const element = blocks[index];
            const rect = element.getBoundingClientRect();
            if (rect.height <= 0 || rect.bottom <= 0) {
                // Not every one of thousands on every frame.
                empty += 1;
                if (empty > 50) mayHide = true;
                continue;
            }
            if (rect.top >= visibleHeight) break;
            if (!item) item = { element, rect };
            if (rect.top >= 0 && rect.top < visibleHeight / 2) {
                item = { element, rect };
                break;
            }
        }
        // Raw HTML may hold its text in anything, or in nothing at all.
        const isNear = item && item.rect.top < visibleHeight / 2;
        const isFirst = item && item.rect.top <= 0;
        const loose = isFirst ? null : placeWithin(root, root.getBoundingClientRect());
        const place = (loose && (!isNear || (loose.box.bottom > 0 && loose.box.top < item.rect.top && !isInBlock(loose.node))) && loose) ||
            (item && item.rect.top < 0 && placeWithin(item.element, item.rect)) ||
            (item && { node: item.element, offset: 0, box: item.rect });
        if (!place) return;
        const { node, offset, box } = place;
        anchor = {
            node,
            offset,
            scrollY: window.scrollY,
            fraction: Math.max(0, -box.top / box.height),
            viewportFraction: height ? Math.max(0, box.top / height) : 0
        };
    }

    function capture() {
        if (restoring) return;
        // A prewarmed page starts at zero size. Its first real dimensions
        // can arrive without a resize event, even after the first scroll.
        if (!width || !height) {
            width = window.innerWidth;
            height = window.innerHeight;
        }
        if (viewportChanged()) return;
        if (root.offsetHeight !== contentHeight) returnToAnchor(true);
        take();
    }

    /// `isScrolled` if the reader may have moved on since the anchor was taken.
    function returnToAnchor(isScrolled) {
        // An editor next to the preview decides, if there is one.
        if (markdownScrollSync.follow()) return;
        if (!anchor || !anchor.node.isConnected) return;
        const box = boxOf(anchor);
        let distance = box.top + anchor.fraction * box.height - anchor.viewportFraction * window.innerHeight;
        if (isScrolled) {
            // A page that got shorter was pulled up by that, not by the reader.
            const end = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
            const moved = window.scrollY - Math.min(anchor.scrollY, end);
            // Too far away to say anything about what is read now.
            if (Math.abs(moved) > window.innerHeight) return;
            distance += moved;
        }
        // Scrolling to the same place would still stop a page that is coasting.
        if (Math.abs(distance) >= 0.5) window.scrollTo(window.scrollX, window.scrollY + distance);
        markdownScrollSync.expectScroll();
    }

    function resize() {
        if (!viewportChanged()) return;
        if (!width || !height) return capture();
        cancelAnimationFrame(frame);
        restoring = true;
        width = window.innerWidth;
        height = window.innerHeight;
        returnToAnchor();
        // WebKit may finish its own offset adjustment after dispatching resize.
        // Retain the same anchor through that layout, then resume normal reading.
        frame = requestAnimationFrame(() => {
            returnToAnchor();
            frame = requestAnimationFrame(() => {
                returnToAnchor();
                restoring = false;
                take();
            });
        });
    }

    /// Makes a change that moves the text, such as a new font size, and returns
    /// to the passage that was being read.
    window.keepReadingPosition = change => {
        capture();
        change();
        returnToAnchor();
        if (!restoring) take();
    };

    // Record the new passage while the old layout is still available. An
    // image can change size between the scroll event and an animation frame.
    window.addEventListener('scroll', capture, { passive: true });
    window.addEventListener('resize', resize);

    // Runs before what has changed is drawn.
    new ResizeObserver(capture).observe(root);

    /// Starts over from what is on the screen.
    function resumeReading() {
        cancelAnimationFrame(frame);
        restoring = false;
        width = window.innerWidth;
        height = window.innerHeight;
        take();
    }

    /// Call after a jump, or what arrives next would still be measured from where
    /// it started.
    window.takeReadingPosition = resumeReading;

    // A new gesture takes precedence over an in-flight resize correction.
    function gestureBegan() {
        if (restoring || viewportChanged()) resumeReading();
    }
    window.addEventListener('touchstart', gestureBegan, { passive: true });
    window.addEventListener('wheel', gestureBegan, { passive: true });
    window.addEventListener('keydown', event => {
        if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
            gestureBegan();
        }
    });

    // Raw HTML may hold its text in a <div>, or only other blocks.
    const hasOwnText = element => element.querySelector('p,pre,li,table,div,dt,dd,h1,h2,h3,h4,h5,h6') === null &&
        element.textContent.trim() !== '';

    function collectBlocks() {
        mayHide = root.querySelector('details') !== null;
        blocks = Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,pre,li,table,hr,div,dt,dd'))
            .filter(element => !element.parentElement.closest('pre,li,table') && (!/^d/i.test(element.localName) || hasOwnText(element)));
        known = new Set(blocks);
    }

    // Rendering replaces the document's blocks. Never apply an old anchor
    // to different content, even if the new text has the same headings.
    function contentChanged() {
        collectBlocks();
        resumeReading();
    }
    new MutationObserver(contentChanged).observe(root, { childList: true });
    // Opening a <details> moves everything below it, which is what was asked for.
    new MutationObserver(contentChanged).observe(root, { attributeFilter: ['open'], subtree: true });
})();
