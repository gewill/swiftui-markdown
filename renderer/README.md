# Maintaining the offline renderer

[The Swift package](../README.md#renderer-and-dependencies) includes a
self-contained browser script. Its [entry point](src/index.js) was adapted
from [@wcj/markdown-to-html 3.0.6](https://github.com/jaywcjlove/markdown-to-html/blob/v3.0.6/packages/markdown-to-html/src/index.ts)
under the [MIT license](LICENSE). The npm project is private. The app needs
neither npm nor a network connection to parse a document.

## Review an update

1. Inspect the manifest and lockfile changes. [Renovate](../renovate.json)
   groups small direct dependency updates, keeps the two overrides separate,
   and proposes lockfile refreshes. No update merges automatically.
2. Follow the [rebuild steps](../README.md#updating-the-renderer) and update
   the dependency table. The hosted bot only updates dependency files.
   Commit the script, notices and formula stylesheet with the dependency
   change. CI rebuilds them in memory and rejects stale copies.
3. Compare the new bundle against the base of the update branch. From the
   repository root, substitute the intended base revision for `origin/main`
   if needed.

   ```sh
   previous=$(mktemp)
   git show origin/main:Sources/Markdown/Resources/web.bundle/markdown.min.js > "$previous" &&
     RENDERER_BASELINE="$previous" npm --prefix renderer test
   rm "$previous"
   ```

   This adds mixed documents to the fixed HTML, syntax tree and source
   position checks. Investigate differences before changing any expected
   digest. Confirm a deliberate output change in the iOS and macOS previews.
4. Run `PreviewPageTests` on macOS and an iOS simulator. Check code,
   formulas, fonts, remote images, incremental edits and scroll sync.
   To roll back, restore the source, manifest, lockfile, notices, script and
   formula stylesheet from the same known-good revision, then rerun the checks.

## Compatibility checks

- [main.js](../Sources/Markdown/Resources/web.bundle/main.js) calls
  `markdown.default(source, options)`. It wraps the first rehype plugin
  (Prism) for long code blocks, filters out video conversion, and reads source
  positions before KaTeX rewrites the tree. Pass HTML through
  [sanitize.js](../Sources/Markdown/Resources/web.bundle/sanitize.js) before
  inserting it into the preview.
- **rehype-video 2.3.3** generates class arrays. The video wrapper in
  [src/index.js](src/index.js) restores the previous string classes only on
  the elements created by video conversion, before custom rehype plugins run.
  Compare HTML and HAST when changing the wrapper or upgrading the plugin.
- **hast-util-raw 9.2.2** uses parse5 8.1.1 in this lockfile.
  [The Rollup transform](text-compat.js) preserves the previous text tokens
  for table whitespace, highlighted lines and scroll positions. It verifies
  the input hash and aborts on unfamiliar code. When upgrading, first try
  removing the transform. Check unclosed tags and incremental edits as well
  as snapshots before deciding whether to port it. Version 9.2.2 finishes
  raw HTML at Markdown boundaries. In the preview, `showUnclosedTags` keeps
  tags inside text-only elements literal across these boundaries.
- **mdast-util-gfm-autolink-literal 2.1.2** and the **entities 9.0.0** that
  parse5 uses are written for newer WebKit than iOS 14 and 15 have. The build
  does not lower syntax. [Another transform](old-webkit.js) replaces the four
  lookbehinds and the class fields, verifies the input hashes and aborts on
  unfamiliar code. [src/compat.js](src/compat.js) adds the functions that are
  missing there. A test parses every script as ES2021, rejects lookbehinds and
  renders without those functions.
- **KaTeX 0.19.4** ships with the matching official stylesheet. The build
  regenerates and checks the script and CSS, removing font fallbacks that
  are absent from the offline bundle. The 20 bundled WOFF2 fonts
  match this version. When upgrading, check the HTML, CSS, fonts, sanitization,
  macro budgets, and inline and display formulas together.
  Exact baseline comparisons require the same KaTeX version. When migrating
  KaTeX, compare formulas separately, review the changed output and update
  only the affected snapshots after checking styles and source positions.

[notices.js](notices.js) collects licenses from packages included by Rollup.
Three npm archives omit their licenses. The checked-in copies come from
[boolbase](https://github.com/fb55/boolbase/blob/5405202f5fcfbd4222e45e1cb010f40af0081247/LICENSE),
[rehype-katex](https://github.com/remarkjs/remark-math/blob/88a9497e1ede93b958237c85edbf5651faeca7af/license)
and [remark-math](https://github.com/remarkjs/remark-math/blob/76c14978ff6805011b8c56727c54104a511b9055/license).
Check the corresponding upstream revision when replacing a copy.

[dollar-math.js](dollar-math.js) enables paired dollar formulas only when the
preview requests `dollarFormulas`. The browser renderer API keeps its original
default. The tokenizer accepts exactly two dollars alone on each display delimiter
line. A paragraph containing only one formula uses display mode. The
tokenizer leaves common prices and prose to Markdown. Test both accepted
and rejected delimiters when changing remark-math. Unfinished blocks
preserve the Markdown that follows. A possible display
delimiter triggers a whole-document render so that blank lines inside the
formula never split it. Ordinary inline formulas still allow incremental edits.

## Documentation site

[The site workflow](../.github/workflows/site.yml) runs [site.js](site.js)
to render the README diagram as a static SVG and link source files to the
published revision. These build tools stay outside the Swift package.
The workflow publishes the site from the root of `gh-pages`.
