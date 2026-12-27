// The functions the host app calls. Text arrives as an argument, never as
// source code, and nothing in here logs it.
const markdownPage = (() => {
    const root = document.getElementById('__markdown_preview__');
    const allowsRemoteImages = location.pathname === '/index-remote-images.html';
    // What is on the page, in order: the source of each piece and its nodes.
    let pieces = [];

    const options = {
        rewrite: node => {
            if (node.type !== 'element') return;
            markdownScrollSync.annotate(node);
            if (node.tagName === 'pre') node.children.push(copyElement());
            const text = node.tagName === 'code' && node.children[0]?.value;
            if (text && text.startsWith(displayMathMark)) {
                node.properties.className = ['math', 'math-display'];
                node.children[0].value = text.slice(1);
            }
        }
    };

    function parse(source) {
        const content = sanitizeMarkdown(markdown.default(source, options), { allowsRemoteImages });
        markdownScrollSync.collect(content);
        return content;
    }

    function render(source, pieceSize) {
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
        pieces = [];
        root.replaceChildren();
        markdownScrollSync.reset();
        getSelection().removeAllRanges();
        scrollTo(0, 0);
    }

    function setTheme(mode) {
        document.documentElement.setAttribute('data-color-mode', mode);
    }

    /// Custom properties go straight onto the root element. Rewriting a <style>
    /// sheet instead re-parses every @font-face in it and drops the already
    /// loaded fonts, which shows up as a flash of fallback text on each change.
    function setStyle(padding, variables) {
        root.style.padding = '';
        Object.assign(root.style, padding);
        keepReadingPosition(() => {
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
        const code = block.querySelector('annotation') || block.querySelector('code');
        copyTextToClipboard(code ? code.textContent : '', () => {
            button.classList.add('active');
            setTimeout(() => button.classList.remove('active'), 2000);
        });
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
