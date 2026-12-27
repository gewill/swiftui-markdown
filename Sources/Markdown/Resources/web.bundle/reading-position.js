// Keep the passage being read when WKWebView reflows for a new viewport.
// All state stays in this document; no Markdown text leaves the web view.
(() => {
    const root = document.getElementById('__markdown_preview__');
    let blocks = [];
    // Whether `blocks` may hold some that take up no space.
    let mayHide = false;
    let anchor = null;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let frame = 0;
    let restoring = false;
    // A font on its way moves the text before anyone hears that it is there.
    let loadingFonts = false;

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

    function capture() {
        if (restoring || loadingFonts || viewportChanged() || height <= 0) return;
        // Prefer the first complete block near the top. Otherwise retain the
        // position within a paragraph/code block taller than the viewport.
        let item = null;
        // At the top there is nothing to return to.
        if (window.scrollY <= 0) {
            anchor = null;
            return;
        }
        for (let index = firstVisibleBlock(); index < blocks.length; index += 1) {
            const element = blocks[index];
            const rect = element.getBoundingClientRect();
            if (rect.height <= 0 || rect.bottom <= 0) continue;
            if (rect.top >= height) break;
            if (!item) item = { element, rect };
            if (rect.top >= 0 && rect.top < height / 2) {
                item = { element, rect };
                break;
            }
        }
        anchor = item ? {
            element: item.element,
            fraction: Math.max(0, -item.rect.top / item.rect.height),
            viewportFraction: Math.max(0, item.rect.top / height)
        } : null;
    }

    function restore() {
        // An editor next to the preview decides, if there is one.
        if (markdownScrollSync.follow()) return;
        if (!anchor || !anchor.element.isConnected) return;
        const rect = anchor.element.getBoundingClientRect();
        const offset = anchor.viewportFraction * window.innerHeight;
        const distance = rect.top + anchor.fraction * rect.height - offset;
        // Scrolling to the same place would still stop a page that is coasting.
        if (Math.abs(distance) >= 0.5) window.scrollTo(window.scrollX, window.scrollY + distance);
        markdownScrollSync.expectScroll();
    }

    function resize() {
        if (!viewportChanged()) return;
        cancelAnimationFrame(frame);
        restoring = true;
        width = window.innerWidth;
        height = window.innerHeight;
        restore();
        // WebKit may finish its own offset adjustment after dispatching resize.
        // Retain the same anchor through that layout, then resume normal reading.
        frame = requestAnimationFrame(() => {
            restore();
            frame = requestAnimationFrame(() => {
                restore();
                restoring = false;
                capture();
            });
        });
    }

    /// Makes a change that moves the text, such as a new font size, and returns
    /// to the passage that was being read.
    window.keepReadingPosition = change => {
        capture();
        change();
        // At the top there is nothing to return to, unless an editor is ahead.
        if (!markdownScrollSync.follow() && window.scrollY > 0) restore();
    };

    window.addEventListener('scroll', () => {
        if (restoring || viewportChanged()) return;
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(capture);
    }, { passive: true });
    window.addEventListener('resize', resize);

    // A picture or a font may arrive long after the text around it.
    function contentLoaded() {
        if (!restoring && !viewportChanged()) restore();
    }
    root.addEventListener('load', contentLoaded, true);
    root.addEventListener('error', contentLoaded, true);
    // Without a reference WebKit forgets the set, listeners and all.
    const { fonts } = document;
    fonts.addEventListener('loading', () => {
        loadingFonts = true;
        fonts.ready.then(() => {
            if (!loadingFonts) return;
            loadingFonts = false;
            contentLoaded();
        });
    });

    // A new gesture takes precedence over an in-flight resize correction.
    function resumeReading() {
        cancelAnimationFrame(frame);
        restoring = false;
        loadingFonts = false;
        width = window.innerWidth;
        height = window.innerHeight;
        capture();
    }
    window.addEventListener('touchstart', resumeReading, { passive: true });
    window.addEventListener('wheel', resumeReading, { passive: true });
    window.addEventListener('keydown', event => {
        if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
            resumeReading();
        }
    });

    // Raw HTML may hold its text in a <div>, or only other blocks.
    const hasOwnText = element => element.querySelector('p,pre,li,table,div,dt,dd,h1,h2,h3,h4,h5,h6') === null &&
        element.textContent.trim() !== '';

    function collectBlocks() {
        mayHide = root.querySelector('details') !== null;
        blocks = Array.from(root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,pre,li,table,hr,div,dt,dd'))
            .filter(element => !element.parentElement.closest('pre,li,table') && (!/^d/i.test(element.localName) || hasOwnText(element)));
    }

    // Opening a <details> moves everything below it. The event does not bubble.
    root.addEventListener('toggle', () => {
        collectBlocks();
        resumeReading();
    }, true);

    new MutationObserver(() => {
        // Rendering replaces the document's blocks. Never apply an old anchor
        // to different content, even if the new text has the same headings.
        collectBlocks();
        anchor = null;
        resumeReading();
        frame = requestAnimationFrame(capture);
    }).observe(root, { childList: true });
})();
