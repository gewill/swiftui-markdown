// The functions the host app calls. Text arrives as an argument, never as
// source code, and nothing in here logs it.
const markdownPage = (() => {
    const root = document.getElementById('__markdown_preview__');
    const allowsRemoteImages = location.pathname === '/index-remote-images.html';
    // What is on the page, in order: the source of each piece and its nodes.
    let pieces = [];
    let isPlain = false;

    // Tags that hide or swallow the text after them until they are closed.
    const swallowing = 'script|style|iframe|object|noscript|noframes|noembed|template|title|textarea|select|plaintext|xmp|' +
        'details|audio|video|svg|math|rp';
    const mayReachOn = new RegExp(`<(?:${swallowing})(?![\\w-])|<[!?]`, 'i');

    /// Someone who writes about a <select> does not mean one. Without its end it
    /// would take the rest of the document with it, so it is shown as text.
    /// Works on the parsed document: what stands in code is no tag.
    function showUnclosedTags() {
        const tags = new RegExp(`<(/?)(${swallowing})(?![\\w-])`, 'gi');
        const ends = { '<!--': '-->', '<![C': ']]>', '<?': '?>' };
        // From the end to the start. Returns the closing tags in `node` that
        // have nothing to close in there.
        const visit = node => {
            const closing = new Map();
            const count = (name, change) => closing.set(name, (closing.get(name) || 0) + change);
            for (const child of node.children.slice().reverse()) {
                if (child.children) visit(child).forEach((number, name) => count(name, number));
                if (child.type !== 'html') continue;
                const { value } = child;
                const unclosed = [];
                const end = ends[/^\s*(<!--|<!\[C|<\?)/.exec(value)?.[1]];
                if (end) {
                    if (!value.includes(end)) unclosed.push(value.indexOf('<'));
                } else {
                    for (const { index, 1: slash, 2: tag } of Array.from(value.matchAll(tags)).reverse()) {
                        const name = tag.toLowerCase();
                        if (slash) count(name, 1);
                        else if (closing.get(name) > 0) count(name, -1);
                        else unclosed.push(index);
                    }
                }
                for (const index of unclosed) child.value = `${child.value.slice(0, index)}&lt;${child.value.slice(index + 1)}`;
            }
            return closing;
        };
        return tree => { visit(tree); };
    }

    const buttons = new WeakSet();
    const options = {
        rewrite: node => {
            if (node.type !== 'element') return;
            markdownScrollSync.annotate(node);
            // Formulas and copy buttons are made after this. A document cannot
            // pass anything of its own off as one, nor borrow their styles.
            const names = node.properties?.className;
            if (names && !buttons.has(node)) {
                node.properties.className = [].concat(names).flatMap(name => String(name).split(/\s+/))
                    .filter(name => !/^(?:katex|copied|markdown-)/i.test(name));
            }
            if (node.tagName === 'pre') {
                const button = copyElement();
                buttons.add(button);
                node.children.push(button);
            }
            const text = node.tagName === 'code' && node.children[0]?.value;
            if (text && text.startsWith(displayMathMark)) {
                node.properties.className = ['math', 'math-display'];
                node.children[0].value = text.slice(1);
            }
        }
    };

    function parse(source) {
        const remarkPlugins = mayReachOn.test(source) ? [showUnclosedTags] : [];
        const html = markdown.default(source, { ...options, remarkPlugins });
        const content = sanitizeMarkdown(html, { allowsRemoteImages });
        markdownScrollSync.collect(content);
        return content;
    }

    /// Shows the document as plain text if it cannot be rendered. Leaving the
    /// previous one in place would pass it off as this one.
    function render(source, pieceSize) {
        if (isPlain) clearContent();
        try {
            renderPieces(source, pieceSize);
        } catch (error) {
            clearContent();
            const plain = document.createElement('div');
            plain.style.whiteSpace = 'pre-wrap';
            plain.textContent = source;
            root.append(plain);
            isPlain = true;
            markdownScrollSync.didRender([{ source, nodes: [] }]);
        }
    }

    function clearContent() {
        pieces = [];
        isPlain = false;
        root.replaceChildren();
    }

    function renderPieces(source, pieceSize) {
        const text = markdownMath(source);
        const { head, tail, middle } = markdownPieces(pieces.map(piece => piece.source), text, pieceSize);
        const replaced = pieces.slice(head, pieces.length - tail);
        const kept = pieces.slice(pieces.length - tail);
        const following = kept.flatMap(piece => piece.nodes)[0] || null;

        const added = middle.map(source => {
            const content = parse(source);
            content.append('\n');
            return { source, nodes: Array.from(content.childNodes) };
        });
        reuseEqualNodes(replaced, added);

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

    // One listener for every copy button: inline handlers would need the policy
    // to allow inline scripts, which is what keeps scripts in a document out.
    root.addEventListener('click', event => {
        const button = event.target.closest('.copied');
        const block = button && button.closest('pre');
        if (!block) return;
        // What is seen is what is copied. A formula is copied as it was written.
        const formula = block.querySelector('.katex annotation');
        copyTextToClipboard(formula ? formula.textContent : block.innerText, () => {
            button.classList.add('active');
            setTimeout(() => button.classList.remove('active'), 2000);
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
        try { id = decodeURIComponent(id); } catch (error) { /* Not encoded. */ }
        const element = id && (document.getElementById(id) || root.querySelector(`a[name="${CSS.escape(id)}"]`));
        if (element && root.contains(element)) element.scrollIntoView();
    });
    // Only a selection has a menu worth showing. The page's own offers Reload.
    document.addEventListener('contextmenu', event => {
        if (getSelection().isCollapsed) event.preventDefault();
    });

    return { render, parse, clear, setTheme, setStyle, setFontFaces };
})();

// Once every script has run, or the first render could come before the ones
// that watch for it.
document.addEventListener('DOMContentLoaded', () => {
    if (window.webkit) window.webkit.messageHandlers.mdPreviewDidReady.postMessage(null);
});
