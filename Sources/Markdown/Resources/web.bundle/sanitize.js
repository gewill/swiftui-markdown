// Markdown may contain raw HTML, and the text being previewed is not
// necessarily trusted. The page's Content-Security-Policy is what stops scripts
// from running and resources from loading; this pass removes the markup in the
// first place, so nothing depends on a single layer.
const sanitizeMarkdown = (() => {
    const allowedTags = new Set((
        // HTML
        'a abbr b bdi bdo blockquote br caption center cite code col colgroup dd del details dfn div dl dt em ' +
        'figcaption figure font h1 h2 h3 h4 h5 h6 hr i img input ins kbd li mark ol p pre q rp rt ruby s samp ' +
        'section small span strike strong sub summary sup table tbody td tfoot th thead time tr tt u ul var wbr ' +
        // SVG, drawn by KaTeX and the copy button
        'svg g path line rect circle ellipse polyline polygon ' +
        // MathML, written by KaTeX
        'math semantics annotation mrow mi mn mo ms mtext mspace msup msub msubsup mfrac msqrt mroot mstyle ' +
        'mtable mtr mtd munder mover munderover mpadded mphantom menclose'
    ).split(' '));
    // Attributes that carry a URL and are not checked below.
    const blockedAttributes = new Set([
        'srcset', 'srcdoc', 'action', 'formaction', 'background', 'poster', 'ping', 'cite', 'longdesc', 'xlink:href',
        // A new window has nowhere to open.
        'target'
    ]);
    const blockedLinks = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:']);

    const parseURL = value => {
        try { return new URL(value, document.baseURI); } catch (error) { return null; }
    };

    function sanitizeAttributes(element) {
        for (const { name } of Array.from(element.attributes)) {
            const key = name.toLowerCase();
            if (key.startsWith('on') || blockedAttributes.has(key)) element.removeAttribute(name);
        }
        // A named image replaces the property of `document` with the same name.
        if (element.localName !== 'a') element.removeAttribute('name');
        // The page's own ids must stay unique.
        if (element.id.startsWith('__markdown')) element.removeAttribute('id');
        if (element.hasAttribute('href')) {
            const url = parseURL(element.getAttribute('href'));
            if (!url || blockedLinks.has(url.protocol)) element.removeAttribute('href');
        }
    }

    // Blocked media is still worth knowing about, so leave its description
    // behind, linking to the original when it lives on the web.
    function blockedMedia(media) {
        const source = media.getAttribute('src') || media.querySelector('source')?.getAttribute('src');
        const url = source ? parseURL(source) : null;
        const isRemote = url && /^https?:$/.test(url.protocol);
        const placeholder = document.createElement(isRemote && !media.closest('a') ? 'a' : 'span');
        if (placeholder.localName === 'a') placeholder.setAttribute('href', url.href);
        placeholder.className = 'markdown-blocked-image';
        placeholder.textContent = media.getAttribute('alt') || source || '';
        return placeholder;
    }

    // The controls in a form hide its own members, `replaceWith` and all, behind
    // their names, so a form has to go before anything else asks it a question.
    const childNodes = Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes').get;
    function unwrapForms(content) {
        for (const form of content.querySelectorAll('form')) {
            Element.prototype.replaceWith.apply(form, Array.from(childNodes.call(form)));
        }
    }

    /// Parses into an inert template: nothing loads or runs before the fragment
    /// is inserted, and by then it only holds what is allowed.
    return (html, { allowsRemoteImages = false } = {}) => {
        const template = document.createElement('template');
        template.innerHTML = html;
        unwrapForms(template.content);

        for (const element of template.content.querySelectorAll('*')) {
            const tag = element.localName.toLowerCase();
            if (tag === 'style') {
                element.remove();
            } else if (tag === 'video' || tag === 'audio') {
                element.replaceWith(blockedMedia(element));
            } else if (!allowedTags.has(tag)) {
                element.replaceWith(...element.childNodes);
            } else if (tag === 'input' && element.getAttribute('type') !== 'checkbox') {
                element.remove();
            } else if (tag === 'img') {
                const url = parseURL(element.getAttribute('src'));
                const isAllowed = url && (/^data:image\//i.test(url.href) ||
                    (allowsRemoteImages && /^https?:$/.test(url.protocol)));
                if (isAllowed) {
                    sanitizeAttributes(element);
                } else {
                    element.replaceWith(blockedMedia(element));
                }
            } else {
                sanitizeAttributes(element);
            }
        }
        return template.content;
    };
})();
