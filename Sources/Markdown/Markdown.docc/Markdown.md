# ``Markdown``

Render Markdown text in SwiftUI.

## Overview

``Markdown/Markdown`` is a SwiftUI view that previews Markdown. It wraps a web
view running this package's [unified](https://github.com/unifiedjs/unified)
pipeline. GitHub Flavored Markdown, syntax highlighting and KaTeX work offline
without further setup.

```swift
import SwiftUI
import Markdown

struct ContentView: View {
    @State private var text = """
    # Hello World

    Render Markdown text in SwiftUI.
    """

    var body: some View {
        Markdown(content: $text)
    }
}
```

The binding is read continuously, so pairing the preview with an editor updates
it as you type:

```swift
VStack {
    Markdown(content: $text)
    TextEditor(text: $text)
}
```

### Styling

Padding and typography come from ``MarkdownStyle``. Apply one with
``SwiftUICore/View/markdownStyle(_:)``; every field stands on its own, so changing
a single thing leaves the rest at its default.

```swift
Markdown(content: $text)
    .markdownStyle(
        MarkdownStyle(
            padding: 24,
            fontFamily: "Georgia, serif",
            fontSize: 17,
            lineHeight: 1.7
        )
    )
```

Font stacks use CSS `font-family` syntax, so fallbacks are written the way they
are on the web. Changing the style on a preview that is already on screen
updates it in place.

Set ``MarkdownStyle/scalesWithTextSize`` to let the text follow the reader's
text size setting.

### Formulas

Use paired `$$` within text. A formula in a paragraph of its own is centered.
For a multiline formula, put the delimiters on separate lines. A single `$`
stays text. Delimiters in code and unfinished blocks stay readable. The
KaTeX-prefixed code syntax continues to work.

```markdown
Euler: $$e^{i\pi} + 1 = 0$$

$$
\sum_{i=1}^n i = \frac{n(n+1)}{2}
$$
```

### Light and dark

The preview follows the environment's colour scheme. To pin it, pass one to
``Markdown/Markdown/init(content:theme:)``.

### Remote content

The preview treats the text as untrusted. Raw HTML is reduced to formatting
elements, no script in a document runs, and nothing opens unless a link is
followed.

Images from the web are not loaded either, since that would tell their server
when the text is read. Each is replaced by its description, linking to the
original. Allow them with ``SwiftUICore/View/markdownAllowsRemoteImages(_:)``.

### Opening faster

Loading the preview page takes longer than rendering most documents, so a page
is kept for the next preview when one closes. Its document is removed first. To
have the first preview open as quickly, call ``Markdown/Markdown/prewarm()``
when one is likely to follow.

## Topics

### Essentials

- ``Markdown/Markdown``
- ``SwiftUICore/View/markdownStyle(_:)``
- ``SwiftUICore/View/markdownAllowsRemoteImages(_:)``

### Scrolling along with an editor

- ``MarkdownScrollProxy``
- ``SwiftUICore/View/markdownScrollProxy(_:)``

### Styling

- ``MarkdownStyle``

### Bundling fonts

- <doc:BundlingFonts>
- ``MarkdownFontFace``
- ``MarkdownFontSource``
- ``MarkdownFontWeight``
- ``MarkdownFontStyle``

### Hosting view

- ``MarkdownWebView``
