SwiftUI Markdown
===

[![Test](https://github.com/gewill/swiftui-markdown/actions/workflows/test.yml/badge.svg)](https://github.com/gewill/swiftui-markdown/actions/workflows/test.yml)
[![Swift](https://img.shields.io/endpoint?url=https%3A%2F%2Fswiftpackageindex.com%2Fapi%2Fpackages%2Fgewill%2Fswiftui-markdown%2Fbadge%3Ftype%3Dswift-versions)](https://swiftpackageindex.com/gewill/swiftui-markdown)
[![Platforms](https://img.shields.io/endpoint?url=https%3A%2F%2Fswiftpackageindex.com%2Fapi%2Fpackages%2Fgewill%2Fswiftui-markdown%2Fbadge%3Ftype%3Dplatforms)](https://swiftpackageindex.com/gewill/swiftui-markdown)

Render Markdown in SwiftUI with an offline renderer built here with unified,
remark and rehype.
[See the dependency graph and update instructions.](#renderer-and-dependencies)

This package began as a fork of
[jaywcjlove/swiftui-markdown](https://github.com/jaywcjlove/swiftui-markdown)
and is now developed independently. The renderer uses the unified plugins
directly instead of `@wcj/markdown-to-html`, so its changes no longer fit
upstream. Thanks to the original author and contributors.

https://github.com/user-attachments/assets/63d0cfda-68f5-4aad-8ce4-a55fcfee036a

<p align="center">
  <img alt="A bundled font, Merriweather, in light and dark mode" src="https://github.com/user-attachments/assets/df7aaac6-4120-47e0-9c4a-dbeed3936197" width="600" height="607">
</p>

<p align="center">
  <img alt="Syntax highlighting in dark mode and KaTeX in light mode" src="https://github.com/user-attachments/assets/007e8815-53eb-462b-b75b-26853cc52975" width="600" height="607">
</p>

## Installation

You can add this package to an Xcode project as a package dependency.

1. From the File menu, select Add Packages…
2. Enter https://github.com/gewill/swiftui-markdown in the Search or Enter Package URL search field
3. Link `Markdown` to your application target

Or add the following to `Package.swift`:

```swift
.package(url: "https://github.com/gewill/swiftui-markdown", from: "3.0.0")
```

Or [add the package in Xcode](https://developer.apple.com/documentation/xcode/adding_package_dependencies_to_your_app).

### Migrating from 2.x

Change the package requirement to `from: "3.0.0"`. A 2.x requirement
excludes this release. The SwiftUI `Markdown(content:)` call stays the same.

- [Remote images](#remote-images) now appear as links by default. Use
  `.markdownAllowsRemoteImages()` only when the host permits network access.
- Raw HTML is filtered and document scripts do not run. Handle links with
  SwiftUI’s `openURL` environment action.
- Remove direct calls to `MarkdownWebView.webView(_:didFinish:)`. The
  preview now manages page readiness and allows text selection and copying.
- Paired `$$` can produce [formulas](#formulas). Use a code span to show
  literal delimiters.

## Usage

```swift
import SwiftUI
import Markdown

struct ContentView: View {
  @State private var mdStr: String = """
    ## Hello World
    
    Render Markdown text in SwiftUI.
    """
  var body: some View {
    VStack {
      Markdown(content: $mdStr)
      TextEditor(text: $mdStr)
    }
  }
}
```

### Formulas

Use paired `$$` for formulas within text. A formula in a paragraph of its
own is centered. For a multiline formula, put each delimiter on its own line.
A single `$`, prices such as `$$100$$` in text, code and unclosed blocks stay
readable. The existing KaTeX code syntax also works.

```markdown
Euler’s identity is $$e^{i\pi} + 1 = 0$$

$$
\sum_{i=1}^n i = \frac{n(n+1)}{2}
$$
```

### Remote images

The preview treats the text as untrusted. Raw HTML is reduced to formatting
elements, no script in a document runs, and nothing opens unless a link is
followed.

Images from the web are not loaded by default either: that would tell their
server when the text is read. A blocked image is replaced by its description,
linking to the original. To load them:

```swift
Markdown(content: $mdStr)
  .markdownAllowsRemoteImages()
```

### Opening the first preview faster

The preview page is reused from one preview to the next. Call
`Markdown.prewarm()` when an editor appears to have it ready for the first one.

### Scrolling along with an editor

`MarkdownScrollProxy` keeps a preview next to an editor at the same place, in
both directions. Positions are source lines, so the editor only has to turn its
scroll offset into a line and back.

```swift
let proxy = MarkdownScrollProxy()

Markdown(content: $mdStr)
  .markdownScrollProxy(proxy)

proxy.onScroll = { line in /* scroll the editor */ }
proxy.onOpenSource = { line in /* double-click: move the cursor there */ }
proxy.scroll(toLine: 12.5)
```

### `.markdownStyle()`

Setting markdown related styles.

```swift
Markdown(content: $mdStr)
  .markdownStyle(
      MarkdownStyle(
        padding: 0, paddingTop: 115, paddingBottom: 2, paddingLeft: 130, paddingRight: 5
      )
  )
```

```swift
Markdown(content: $mdStr)
  .markdownStyle(MarkdownStyle(padding: 35 ))
```

#### System fonts

Use CSS font-family syntax for built-in system fonts. Every field is optional
on its own, so changing just the size keeps the default typeface:

```swift
Markdown(content: $mdStr)
  .markdownStyle(MarkdownStyle(fontSize: 20))
```

```swift
Markdown(content: $mdStr)
  .markdownStyle(
    MarkdownStyle(
      fontFamily: "\"Avenir Next\", -apple-system, sans-serif",
      fontSize: 18,
      lineHeight: 1.6,
      codeFontFamily: "\"SF Mono\", Menlo, monospace"
    )
  )
```

#### Text size

Set `scalesWithTextSize` to let the text follow the reader's text size setting.
`fontSize` is then the size at the default setting. Limit the range the way you
would for any SwiftUI view:

```swift
Markdown(content: $mdStr)
  .markdownStyle(MarkdownStyle(fontSize: 17, scalesWithTextSize: true))
  .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
```

#### App bundled fonts

Fonts imported by the host app can be exposed to the Markdown WebView with
`@font-face`. Use the same `fontFamily` name in the body font stack.
`ttf`, `otf`, `woff` and `woff2` files are supported; `woff2` is the smallest
and is what the example app ships.
Passing one regular face is valid; Markdown bold and italic will fall back to
WebKit synthesis when matching faces are not provided.
When `codeFontFamily` is not provided, inline code inherits `fontFamily` while
fenced code blocks keep the default monospace stack, so column alignment inside
code blocks is preserved. Set `codeFontFamily` to give both inline code and code
blocks a separate stack.

```swift
Markdown(content: $mdStr)
  .markdownStyle(
    MarkdownStyle(
      fontFamily: "'LXGW WenKai', -apple-system, sans-serif",
      fontFaces: [
        // Using a Bundle reference directly (e.g., .main, or .module in a Swift Package):
        MarkdownFontFace(
          fontFamily: "LXGW WenKai",
          source: .bundleResource(
            name: "LXGWWenKai-Regular",
            fileExtension: "ttf",
            bundle: .main
          )
        )
      ]
    )
  )
```

Or reference a bundle by its identifier:

```swift
MarkdownFontFace(
  fontFamily: "LXGW WenKai",
  source: .appResource(
    name: "LXGWWenKai-Regular",
    fileExtension: "ttf",
    bundleIdentifier: "com.example.AppFonts"
  )
)
```

`fontWeight` and `fontStyle` describe what a face covers. Besides `.normal`,
`.bold`, `.italic` and `.oblique` they take `.value(700)`, `.range(400, 700)`
for a variable font, and `.obliqueAngle(14)`.

For Markdown documents, provide regular, bold, italic, and bold italic faces
when you want `**strong**`, `*emphasis*`, and `***strong emphasis***` to use
real font files.

```swift
Markdown(content: $mdStr)
  .markdownStyle(
    MarkdownStyle(
      fontFamily: "'Merriweather', Georgia, serif",
      fontFaces: [
        MarkdownFontFace(
          fontFamily: "Merriweather",
          source: .appResource(name: "Merriweather-Regular", fileExtension: "ttf", bundleIdentifier: nil),
          fontWeight: .normal,
          fontStyle: .normal
        ),
        MarkdownFontFace(
          fontFamily: "Merriweather",
          source: .appResource(name: "Merriweather-Bold", fileExtension: "ttf", bundleIdentifier: nil),
          fontWeight: .bold,
          fontStyle: .normal
        ),
        MarkdownFontFace(
          fontFamily: "Merriweather",
          source: .appResource(name: "Merriweather-Italic", fileExtension: "ttf", bundleIdentifier: nil),
          fontWeight: .normal,
          fontStyle: .italic
        ),
        MarkdownFontFace(
          fontFamily: "Merriweather",
          source: .appResource(name: "Merriweather-BoldItalic", fileExtension: "ttf", bundleIdentifier: nil),
          fontWeight: .bold,
          fontStyle: .italic
        )
      ]
    )
  )
```

The example app includes a `Fonts` page that switches between the default
Markdown style, several named system font stacks, and app-bundled Atkinson
Hyperlegible / Merriweather static font families copied into the app bundle.

## Documentation

[**API documentation**](https://swiftpackageindex.com/gewill/swiftui-markdown/documentation/markdown),
hosted by Swift Package Index, including an article on bundling your own fonts.

To read it offline, open the package in Xcode and choose Product → Build
Documentation, or run:

```sh
xcodebuild docbuild -scheme Markdown -destination 'generic/platform=macOS'
```

The [changelog](CHANGELOG.md) tracks changes since the last sync with
[upstream commit `2ce968f`](https://github.com/jaywcjlove/swiftui-markdown/commit/2ce968ffe518627dd1eb0265f3c6d68896aec193),
which includes [v1.1.0](https://github.com/jaywcjlove/swiftui-markdown/releases/tag/v1.1.0).

## Renderer and dependencies

This repository maintains the [rendering pipeline](renderer/src/index.js)
adapted from [`@wcj/markdown-to-html` 3.0.6](https://github.com/jaywcjlove/markdown-to-html/releases/tag/v3.0.6).
We depend directly on the plugins and can update them independently.
SwiftPM copies the prebuilt `web.bundle` into the app. Only maintainers
rebuilding the renderer need Node.js.

```mermaid
flowchart TB
    upstream["jaywcjlove/swiftui-markdown"] -. origin .-> swift["gewill/swiftui-markdown"]
    swift --> page["WKWebView · main.js"]
    source["renderer/src/index.js + package-lock.json"] -. Rollup .-> renderer
    page -->|Markdown text| renderer
    subgraph renderer ["markdown.min.js · unified"]
        direction LR
        md["remark · Markdown and math"] --> bridge["remark-rehype · Convert the tree"]
        bridge --> html["rehype · Produce HTML"]
    end
    renderer -->|HTML| clean["sanitize.js · Filter HTML and remote images"]
    clean --> preview["Preview · Display content and sync scrolling"]
```

The [manifest](renderer/package.json) pins the modules in this table.
The [lockfile](renderer/package-lock.json) records the complete dependency tree.
We use individual plugins from the remark and rehype projects.

| Stage | Direct dependencies |
| --- | --- |
| [unified](https://github.com/unifiedjs/unified) | `unified` 11.0.5, [`vfile`](https://github.com/vfile/vfile) 6.0.3 |
| [remark](https://github.com/remarkjs/remark) | [`remark-parse`](https://github.com/remarkjs/remark/tree/main/packages/remark-parse) 11.0.0, [`remark-gfm`](https://github.com/remarkjs/remark-gfm) 4.0.1 |
| Tree conversion | [`remark-rehype`](https://github.com/remarkjs/remark-rehype) 11.1.2 |
| [rehype](https://github.com/rehypejs/rehype) | [`rehype-raw`](https://github.com/rehypejs/rehype-raw) 7.0.0, [`rehype-attr`](https://github.com/jaywcjlove/rehype-attr) 4.1.4, [`rehype-stringify`](https://github.com/rehypejs/rehype/tree/main/packages/rehype-stringify) 10.0.1 |
| HTML plugins | [`rehype-ignore`](https://github.com/jaywcjlove/rehype-ignore) 2.0.3, [`rehype-rewrite`](https://github.com/jaywcjlove/rehype-rewrite) 4.0.4, [`rehype-video`](https://github.com/jaywcjlove/rehype-video) 2.3.3 |
| Dollar formulas | [`remark-math`](https://github.com/remarkjs/remark-math) 6.0.0 |
| Code and math | [`rehype-prism-plus`](https://github.com/timlrx/rehype-prism-plus) 2.0.2, [`rehype-katex`](https://github.com/remarkjs/remark-math/tree/main/packages/rehype-katex) 7.0.1 |

### Updating the renderer

[Renovate](renovate.json) is configured to propose dependency and lockfile
updates without merging them. Enable the [Renovate GitHub App](https://github.com/apps/renovate)
for this repository to receive PRs. Review the releases and rebuild on the update
branch using the [pinned Node.js version](renderer/.node-version). From the
repository root, run

```sh
npm --prefix renderer ci --ignore-scripts
npm --prefix renderer run build
npm --prefix renderer run check
npm --prefix renderer test
swift test --filter PreviewPageTests
```

Update this table when a direct dependency changes. Include the manifest,
lockfile, [bundle](Sources/Markdown/Resources/web.bundle/markdown.min.js),
[formula styles](Sources/Markdown/Resources/web.bundle/katex.css) and
[notices](Sources/Markdown/Resources/web.bundle/markdown.NOTICES.txt) in the
same change. [CI](.github/workflows/test.yml) checks the generated files and
rendering snapshots. See the [maintainer guide](renderer/README.md) for
comparisons with a previous release and the two compatibility pins.

## Configure

In a sandboxed macOS app, the preview's web view needs outgoing network
connections. Select the macOS target in Xcode, open **Signing & Capabilities**,
and under **App Sandbox** enable **Outgoing Connections (Client)**, or add the
entitlement directly:

```xml
<key>com.apple.security.network.client</key>
<true/>
```

## Contributors

As always, thanks to our amazing contributors!

<a href="https://github.com/gewill/swiftui-markdown/graphs/contributors">
  <img src="https://raw.githubusercontent.com/gewill/swiftui-markdown/gh-pages/CONTRIBUTORS.svg" />
</a>

Made with [contributors](https://github.com/jaywcjlove/github-action-contributors).

## License

Licensed under the MIT License.
 
