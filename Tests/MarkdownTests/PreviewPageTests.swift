import SwiftUI
import WebKit
import XCTest
@testable import Markdown

/// These drive the real page in a web view: what matters is what WebKit does
/// with a document, which the text of a script cannot show.
@MainActor
final class PreviewPageTests: XCTestCase {
    override func tearDown() async throws {
        PreviewPage.discardSpare()
    }

    // MARK: - Content arrives intact

    func testAnyTextReachesThePage() async throws {
        let view = try await makeView()
        let documents = [
            #"ends with a backslash\"#,
            #"escaped \` backtick"#,
            "template ${value} and {braces}",
            "line\u{2028}separator \u{2029} and \u{0} null",
            "emoji 👩‍👩‍👧 and 全角　空格",
            #"</script> "quotes" 'single'"#
        ]
        for (index, document) in documents.enumerated() {
            view.setContent(document + "\n\nmarker\(index)")
            try await wait(view, "root.textContent.includes('marker\(index)')")
        }
        view.setContent("template ${value} and {braces}")
        try await wait(view, "root.textContent.trim() === 'template ${value} and {braces}'")
    }

    func testLatestTextWinsWhenUpdatesOverlap() async throws {
        let view = try await makeView()
        for index in 0...50 {
            view.setContent(String(repeating: "word ", count: 2000) + "end\(index).")
        }
        try await wait(view, "root.textContent.includes('end50.')")
    }

    // MARK: - Documents cannot act

    func testDocumentsCannotRunScripts() async throws {
        let view = try await makeView()
        let documents = [
            #"a\`;window.pwned=1;//"#,
            #"<img src="x" onerror="window.pwned=1">"#,
            "<script>window.pwned=1</script>",
            #"<svg onload="window.pwned=1"><animate onbegin="window.pwned=1" attributeName="x"/></svg>"#,
            #"<details open ontoggle="window.pwned=1">x</details>"#,
            #"<iframe srcdoc="<script>parent.pwned=1</script>"></iframe>"#,
            #"<math><mtext><table><mglyph><style><img src=x onerror="window.pwned=1"></style></mglyph></table></mtext></math>"#,
            #"<meta http-equiv="refresh" content="0;url=https://example.com">"#
        ]
        for (index, document) in documents.enumerated() {
            view.setContent(document + "\n\nmarker\(index)")
            try await wait(view, "root.textContent.includes('marker\(index)')")
            try await Task.sleep(nanoseconds: 50_000_000)
            let ran = try await evaluate(view, "'pwned' in window")
            XCTAssertEqual(ran, "false", document)
            let leftovers = try await evaluate(view, """
            [...root.querySelectorAll('*')].filter(e => ['script','iframe','style','meta','object','embed','form']
                .includes(e.localName) || [...e.attributes].some(a => a.name.startsWith('on'))).length
            """)
            XCTAssertEqual(leftovers, "0", document)
        }
    }

    func testScriptLinksLoseTheirAddress() async throws {
        let view = try await makeView()
        view.setContent("""
        [a](javascript:alert(1)) <a href="java&#x09;script:alert(1)">b</a> <a href="data:text/html,x">c</a> \
        [kept](https://example.com/)
        """)
        try await wait(view, "root.textContent.includes('kept')")

        let links = try await evaluate(view, "[...root.querySelectorAll('a[href]')].map(a => a.href).join()")
        XCTAssertEqual(links, "https://example.com/")
    }

    /// The policy has to hold without the sanitizer in front of it.
    func testPolicyBlocksWhatTheSanitizerWouldMiss() async throws {
        let view = try await makeView()
        _ = try await evaluate(view, """
        (window.blocked = [], document.addEventListener('securitypolicyviolation', e => blocked.push(e.effectiveDirective)),
        root.innerHTML = '<img src="http://127.0.0.1:9/x.png"><iframe src="http://127.0.0.1:9/"></iframe>' +
            '<img src="data:," onerror="window.pwned=1">', 1)
        """)
        // The frame never gets that far: the navigation itself is refused.
        try await wait(view, "['img-src', 'script-src-attr'].every(d => blocked.includes(d))")
        let ran = try await evaluate(view, "'pwned' in window")
        XCTAssertEqual(ran, "false")
    }

    func testRemoteImagesBecomeLinksUnlessAllowed() async throws {
        let view = try await makeView()
        view.setContent("![A cat](https://example.invalid/cat.png) ![dot](data:image/gif;base64,R0lGODlhAQABAAAAACw=)")
        try await wait(view, "root.querySelectorAll('img').length === 1")
        let link = try await evaluate(view, "(a => a.textContent + ' ' + a.href)(root.querySelector('a.markdown-blocked-image'))")
        XCTAssertEqual(link, "A cat https://example.invalid/cat.png")

        // Turning it on reloads the page and replays the document.
        view.setAllowsRemoteImages(true)
        try await wait(view, "root.querySelectorAll('img').length === 2")
    }

    func testOnlyFollowedLinksLeaveThePreview() throws {
        let web = try XCTUnwrap(URL(string: "https://example.com"))
        let page = PreviewResources.pageURL(allowsRemoteImages: false)
        let footnote = try XCTUnwrap(URL(string: page.absoluteString + "#note"))
        let other = try XCTUnwrap(URL(string: "other.md", relativeTo: page))

        XCTAssertEqual(MarkdownWebView.policy(for: web, isLink: true, isMainFrame: true), .open(web))
        XCTAssertEqual(MarkdownWebView.policy(for: web, isLink: false, isMainFrame: true), .cancel)
        XCTAssertEqual(MarkdownWebView.policy(for: web, isLink: false, isMainFrame: false), .cancel)
        XCTAssertEqual(MarkdownWebView.policy(for: page, isLink: false, isMainFrame: true), .allow)
        XCTAssertEqual(MarkdownWebView.policy(for: footnote, isLink: true, isMainFrame: true), .allow)
        XCTAssertEqual(MarkdownWebView.policy(for: other.absoluteURL, isLink: true, isMainFrame: true), .cancel)
        XCTAssertEqual(MarkdownWebView.policy(for: nil, isLink: true, isMainFrame: true), .cancel)
    }

    func testOnlyBundledFilesAreServed() throws {
        func data(_ path: String) throws -> Data? {
            PreviewResources.data(for: try XCTUnwrap(URL(string: "markdown-preview://preview" + path)))?.data
        }
        XCTAssertNotNil(try data("/main.js"))
        XCTAssertNotNil(try data("/fonts/KaTeX_Main-Regular.woff2"))
        XCTAssertNil(try data("/../../../etc/hosts"))
        XCTAssertNil(try data("/%2e%2e/%2e%2e/Info.plist"))
        XCTAssertNil(try data("/fonts/registered/99999.ttf"))
        XCTAssertNil(PreviewResources.data(for: URL(fileURLWithPath: "/etc/hosts")))
    }

    // MARK: - Partial updates

    /// Every edit must leave the page as if the document had been rendered whole.
    func testPartialUpdatesMatchAFullRender() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            let seed = 7;
            const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
            const blocks = ['# Title', 'Plain text here', 'Text\n===', '- a\n- b', '- a\n\n- b', '  - nested', '1. one\n2. two',
                '> quote', '> - in quote', '```js\nlet a\n\n# not a title\n```', '```', '~~~', '````\n```\n\ntext\n````',
                '    indented', '\tcode', '- x\n  ```\n  y\n  ```', '|a|b|\n|-|-|\n|1|2|', '---', '***', '[ref]', '[ref]: https://a.b',
                'note[^1]', '[^1]: text', '<div>', '</div>', '<!--', '-->', '　', '全角　文字', '- [ ] todo', '**bold', 'end**',
                '`` a ``', '```inline```', '1986. year', '\\', '$$', '$$a_1$$', 'x $$a_1$$ y', '$$\na\n\n- b\n$$', '&amp; <b>x</b>', '   ```', '+ plus', '* star', '`$a^2$`'];
            const pick = () => blocks[random(blocks.length)];
            const gaps = ['\n\n', '\n\n', '\n\n', '\n', '\n \t\n', '\n\n\n', '\r\n\r\n'];
            const compact = html => html.replace(/\s+/g, ' ').replace(/> </g, '><').trim();
            const whole = text => { const e = document.createElement('div');
                e.append(markdownPage.parse(markdownMath(text))); return compact(e.innerHTML); };
            let cutDocuments = 0;
            for (let round = 0; round < 400; round++) {
                // Raw HTML and definitions turn cutting off, so leave them out of most rounds.
                const isPlain = round % 4 !== 0;
                const next = () => { let b; do b = pick(); while (isPlain && /<|\]:|\[\^|-->/.test(b)); return b; };
                let parts = Array.from({ length: 3 + random(12) }, next);
                const join = () => parts.map(p => p + gaps[isPlain ? random(6) : random(7)]).join('');
                let text = join();
                for (let edit = 0; edit < 4; edit++) {
                    // Pieces as small as they can be, so every possible cut is made.
                    markdownPage.render(text, 1);
                    if ((markdownCuts(text) || []).length) cutDocuments += 1;
                    const actual = compact(root.innerHTML), expected = whole(text);
                    if (actual !== expected) return JSON.stringify({ round, edit, text, actual, expected }).slice(0, 3000);
                    const at = random(text.length);
                    text = [() => text.slice(0, at) + next() + text.slice(at), () => text.slice(0, at) + text.slice(at + random(20)),
                        () => text + gaps[random(6)] + next(), () => next() + '\n\n' + text][random(4)]();
                }
            }
            return cutDocuments > 400 ? 'same' : 'only ' + cutDocuments + ' documents were cut';
        })()
        """#)
        XCTAssertEqual(result, "same")
    }

    /// Diaries often hold lines of nothing but a full-width space. Markdown does
    /// not count those as blank, so the paragraph goes on.
    func testFullWidthSpaceIsNotABlankLine() async throws {
        let view = try await makeView()
        let cuts = try await evaluate(view, #"[markdownCuts('a\n　\nb').length, markdownCuts('a\n \t\nb').length].join()"#)
        XCTAssertEqual(cuts, "0,1")
    }

    func testAnEditLeavesTheRestOfThePageAlone() async throws {
        let view = try await makeView()
        let paragraphs = (0..<200).map { "Paragraph \($0) " + String(repeating: "text ", count: 20) }
        view.setContent(paragraphs.joined(separator: "\n\n"))
        try await wait(view, "root.querySelectorAll('p').length === 200")
        _ = try await evaluate(view, "(window.before = [...root.querySelectorAll('p')], 1)")

        var edited = paragraphs
        edited[100] += "edited"
        view.setContent(edited.joined(separator: "\n\n"))
        try await wait(view, "root.textContent.includes('edited')")

        let replaced = try await evaluate(view, "[...root.querySelectorAll('p')].filter((p, i) => p !== before[i]).length")
        XCTAssertEqual(replaced, "1")
    }

    func testCopyButtonCopiesTheCode() async throws {
        let view = try await makeView()
        view.setContent("```swift\nlet a = 1\n```")
        try await wait(view, "!!root.querySelector('pre .copied')")
        let copied = try await evaluate(view, """
        (() => { let text; const copy = window.copyTextToClipboard; window.copyTextToClipboard = (t, done) => { text = t; done(true); };
        root.querySelector('.copied').click(); window.copyTextToClipboard = copy;
        return text + '|' + root.querySelector('.copied').classList.contains('active'); })()
        """)
        XCTAssertEqual(copied, "let a = 1\n|true")
    }

    // MARK: - Formulas

    func testDollarFormulas() async throws {
        let view = try await makeView()
        let documents = [
            // Markdown would read the underscores, the backslashes and the list.
            ("$$a_1 + b_1 \\\\ c$$", "1,0"),
            ("$$\na\n\n- b\n$$", "1,0"),
            ("inline $$a_1$$ and $$b_1$$", "0,2"),
            ("$$a$$\n\ntext $$b$$", "1,1"),
            ("花了$$，又花了$$", "0,0"),
            ("```\n$$a$$\n```", "0,0"),
            ("`$$a$$`", "0,0"),
            ("$$\nnot closed", "0,0")
        ]
        for (index, (document, expected)) in documents.enumerated() {
            view.setContent(document + "\n\nmarker\(index)")
            try await wait(view, "root.textContent.includes('marker\(index)')")
            let count = try await evaluate(view, """
            (d => [d, root.querySelectorAll('.katex').length - d].join())(root.querySelectorAll('.katex-display').length)
            """)
            XCTAssertEqual(count, expected, document)
            let leaked = try await evaluate(view, "/\\uE000|KaTeX:/.test(root.textContent)")
            XCTAssertEqual(leaked, "false", document)
        }
    }

    func testBrokenFormulaDoesNotStopThePreview() async throws {
        let view = try await makeView()
        view.setContent("before\n\n$$\\frac{$$\n\nafter")
        try await wait(view, "root.textContent.includes('before') && root.textContent.includes('after')")
        let shown = try await evaluate(view, "root.textContent.includes('\\\\frac{')")
        XCTAssertEqual(shown, "true", "what was typed stays visible")
    }

    /// The host will line the preview up with the editor by line number.
    func testFormulasKeepTheLineCount() async throws {
        let view = try await makeView()
        let same = try await evaluate(view, """
        ['$$a$$', '$$\\na\\n\\nb\\n$$\\nc', '$$a\\nb$$', 'x $$a$$ y\\n$$\\nopen'].every(text =>
            markdownMath(text).split('\\n').length === text.split('\\n').length)
        """)
        XCTAssertEqual(same, "true")
    }

    // MARK: - Selection

    func testTextCanBeSelectedButControlsCannot() async throws {
        let view = try await makeView()
        view.setContent("words\n\n```\ncode\n```\n\n$$a$$")
        try await wait(view, "!!root.querySelector('.copied') && !!root.querySelector('.katex')")
        let styles = try await evaluate(view, """
        ['p', 'code', '.copied', '.katex-mathml', '.katex-html'].map(s =>
            getComputedStyle(root.querySelector(s)).webkitUserSelect).join()
        """)
        XCTAssertEqual(styles, "text,text,none,none,text")
    }

    /// The page's own menu can reload it, which would lose the document.
    func testMenuOnlyOpensOnASelection() async throws {
        let view = try await makeView()
        view.setContent("words")
        try await wait(view, "root.textContent.includes('words')")
        let opens = try await evaluate(view, """
        (() => { const opens = () => root.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const before = opens(); getSelection().selectAllChildren(root); return [before, opens()].join(); })()
        """)
        XCTAssertEqual(opens, "false,true")
    }

    // MARK: - Style

    #if !os(OSX)
    func testFontSizeFollowsTheTextSizeSetting() {
        let style = MarkdownStyle(fontSize: 17, scalesWithTextSize: true)
        for category in [ContentSizeCategory.extraSmall, .large, .extraExtraExtraLarge] {
            // The size a native view gives the same font.
            let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(category))
            let native = UIFontMetrics(forTextStyle: .body)
                .scaledFont(for: .systemFont(ofSize: 17), compatibleWith: traits).pointSize
            XCTAssertEqual(style.resolved(for: category).fontSize, Int(native.rounded()))
        }
        XCTAssertEqual(style.resolved(for: .large).fontSize, 17)
        XCTAssertEqual(MarkdownStyle(scalesWithTextSize: true).resolved(for: .large).fontSize, 16)
        XCTAssertEqual(MarkdownStyle(fontSize: 17).resolved(for: .extraExtraExtraLarge).fontSize, 17, "off by default")
    }
    #endif

    func testStyleReachesThePage() async throws {
        let view = try await makeView()
        view.setMarkdownStyle(MarkdownStyle(padding: 10, paddingTop: 3, fontSize: 21))
        view.setTheme(.dark)
        let probe = """
        [root.style.paddingTop, root.style.paddingLeft, document.documentElement.style.getPropertyValue('--markdown-font-size'),
        document.documentElement.dataset.colorMode].join()
        """
        var applied = try await evaluate(view, probe)
        XCTAssertEqual(applied, "3px,10px,21px,dark")

        view.setMarkdownStyle(MarkdownStyle(padding: 10))
        applied = try await evaluate(view, probe)
        XCTAssertEqual(applied, "10px,10px,,dark", "what a style leaves out is cleared")
    }

    // MARK: - Scrolling with an editor

    /// Every labelled block has to be found at the line it is written on, however
    /// the pieces above it have been cut, moved and kept.
    func testLinesStayRightThroughEdits() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            let seed = 5;
            const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
            let label = 0;
            const block = () => { const id = 'id' + (label += 1) + '.'; return [
                `# ${id}`, `${id} text\nmore`, `- ${id}\n- b`, `1. x\n   - ${id}`, `> ${id}`, '```\ncode\n\ncode\n```\n\n' + id,
                `$$\na\n\nb\n$$\n\n${id}`, `|a|\n|-|\n|${id}|`, `<b>raw</b>\n\n${id}`, `${id} note[^n]\n\n[^n]: n`, `---\n\n${id}`
            ][random(random(8) ? 8 : 11)]; };
            let parts = Array.from({ length: 30 }, block);
            for (let edit = 0; edit < 300; edit++) {
                const text = parts.join('\n\n');
                markdownPage.render(text, 1 + random(200));
                const height = document.documentElement.scrollHeight;
                for (const element of root.querySelectorAll('h1,p,li,tr')) {
                    if (element.closest('.footnotes') || element.querySelector('p,li')) continue;
                    const id = /id\d+\./.exec(element.textContent)?.[0];
                    if (!id) continue;
                    const line = text.slice(0, text.indexOf(id)).split('\n').length - 1;
                    const top = element.getBoundingClientRect().top + scrollY;
                    const found = markdownScrollSync.offsetForLine(line);
                    if (Math.abs(found - top) > 12) return JSON.stringify({ edit, id, line, top, found, html: element.outerHTML });
                }
                for (let k = 0; k < 5; k++) {
                    const offset = random(height), back = markdownScrollSync.offsetForLine(markdownScrollSync.lineForOffset(offset));
                    if (Math.abs(back - offset) > 40) return JSON.stringify({ edit, offset, back });
                }
                const at = random(parts.length);
                random(2) ? parts.splice(at, 1 + random(2)) : parts.splice(at, 0, block(), block());
                if (parts.length < 10) parts.push(block(), block(), block());
            }
            return 'same';
        })()
        """#)
        XCTAssertEqual(result, "same")
    }

    func testBothEndsMeet() async throws {
        let view = try await makeView()
        let lines = (0..<400).map { $0 % 2 == 0 ? "Paragraph \($0)" : "" }
        view.setContent(lines.joined(separator: "\n"))
        view.scroll(toLine: 400)
        try await wait(view, "document.documentElement.scrollHeight - innerHeight - scrollY <= 1")
        view.scroll(toLine: 0)
        try await wait(view, "scrollY === 0")
        view.scroll(toLine: 200)
        try await wait(view, "Math.abs(markdownScrollSync.currentLine() - 200) < 1")
    }

    func testOnlyScrollingByHandIsReported() async throws {
        let view = try await makeView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        view.setContent((0..<300).map { "Paragraph \($0)\n" }.joined(separator: "\n"))
        proxy.scroll(toLine: 300)
        try await wait(view, "scrollY > 100")
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertEqual(reported, [], "the editor would be pushed back")

        // Typing above keeps the preview with the editor.
        view.setContent(String(repeating: "New\n\n", count: 50) + (0..<300).map { "Paragraph \($0)\n" }.joined(separator: "\n"))
        try await wait(view, "root.textContent.includes('New') && Math.abs(markdownScrollSync.currentLine() - 300) < 1")
    }

    func testReusedPageForgetsTheEditor() async throws {
        let view = try await makeView()
        let proxy = MarkdownScrollProxy()
        view.setScrollProxy(proxy)
        XCTAssertTrue(proxy.view === view)
        view.setContent("text")
        view.dismantle()
        XCTAssertNil(proxy.view)
        proxy.scroll(toLine: 3)
    }

    // MARK: - Reuse

    func testPageIsReusedWithoutTheDocument() async throws {
        let view = try await makeView()
        let page = try XCTUnwrap(view.page)
        view.setContent("private words")
        try await wait(view, "root.textContent.includes('private')")

        view.dismantle()
        XCTAssertNil(view.page)
        for _ in 0..<200 where PreviewPage.spare == nil { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertTrue(PreviewPage.spare === page)
        let left = try await evaluate(page, "document.documentElement.innerHTML.includes('private')")
        XCTAssertEqual(left, "false")

        let next = MarkdownWebView(frame: .zero)
        XCTAssertTrue(next.page === page)
        XCTAssertNil(PreviewPage.spare)
        next.setContent("second")
        try await wait(next, "root.textContent.trim() === 'second'")
    }

    func testClosedPreviewsAreReleased() async throws {
        weak var released: WKWebView?
        do {
            let view = try await makeView()
            released = view.page?.webView
            view.setContent("text")
        }
        for _ in 0..<200 where released != nil { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertNil(released)
    }

    func testCrashReplaysEverything() async throws {
        let view = try await makeView()
        view.setTheme(.dark)
        view.setContent("still here")
        let webView = try XCTUnwrap(view.page?.webView)
        view.webViewWebContentProcessDidTerminate(webView)
        XCTAssertFalse(view.pageLoaded)
        try await wait(view, "root.textContent.includes('still here') && document.documentElement.dataset.colorMode === 'dark'")
    }

    // MARK: - Helpers

    private func makeView() async throws -> MarkdownWebView {
        let view = MarkdownWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 800))
        for _ in 0..<2000 where !view.pageLoaded { try await Task.sleep(nanoseconds: 5_000_000) }
        XCTAssertTrue(view.pageLoaded, "the page never became ready")
        return view
    }

    private func evaluate(_ view: MarkdownWebView, _ expression: String) async throws -> String {
        try await evaluate(XCTUnwrap(view.page), expression)
    }

    private func evaluate(_ page: PreviewPage, _ expression: String) async throws -> String {
        let script = "(() => { const root = document.getElementById('__markdown_preview__'); return String(\(expression)); })()"
        return try await withCheckedThrowingContinuation { continuation in
            page.webView.evaluateJavaScript(script) { value, error in
                if let error = error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: value as? String ?? "")
                }
            }
        }
    }

    private func wait(
        _ view: MarkdownWebView, _ condition: String, file: StaticString = #filePath, line: UInt = #line
    ) async throws {
        for _ in 0..<1000 {
            if view.pageLoaded, (try? await evaluate(view, condition)) == "true" { return }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTFail("never became true: \(condition)", file: file, line: line)
    }
}
