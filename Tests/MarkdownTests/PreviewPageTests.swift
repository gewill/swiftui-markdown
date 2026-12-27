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

        XCTAssertEqual(MarkdownWebView.policy(for: web, type: .linkActivated, isMainFrame: true), .open(web))
        XCTAssertEqual(MarkdownWebView.policy(for: web, type: .other, isMainFrame: true), .cancel)
        XCTAssertEqual(MarkdownWebView.policy(for: web, type: .other, isMainFrame: false), .cancel)
        XCTAssertEqual(MarkdownWebView.policy(for: page, type: .other, isMainFrame: true), .allow)
        XCTAssertEqual(MarkdownWebView.policy(for: footnote, type: .linkActivated, isMainFrame: true), .cancel)
        XCTAssertEqual(MarkdownWebView.policy(for: other.absoluteURL, type: .linkActivated, isMainFrame: true), .cancel)
        XCTAssertEqual(MarkdownWebView.policy(for: nil, type: .linkActivated, isMainFrame: true), .cancel)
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
            const random = n => {
                seed = (seed + 0x6D2B79F5) | 0;
                let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
                t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                return ((t ^ (t >>> 14)) >>> 0) % n;
            };
            const blocks = ['# Title', 'Plain text here', 'Text\n===', '- a\n- b', '- a\n\n- b', '  - nested', '1. one\n2. two',
                '> quote', '> - in quote', '```js\nlet a\n\n# not a title\n```', '```', '~~~', '````\n```\n\ntext\n````',
                '    indented', '\tcode', '- x\n  ```\n  y\n  ```', '|a|b|\n|-|-|\n|1|2|', '---', '***', '[ref]', '[ref]: https://a.b',
                'note[^1]', '[^1]: text', '<div>', '</div>', '<!--', '-->', '　', '全角　文字', '- [ ] todo', '**bold', 'end**',
                '`` a ``', '```inline```', '1986. year', '\\', '$$', '$$a_1$$', 'x $$a_1$$ y', '$$\na\n\n- b\n$$', '&amp; <b>x</b>', '   ```', '+ plus', '* star', '`$a^2$`',
                '\uFEFF---', '\uFEFF# T', '\u00a0', '\f', '\v', '\u2028', '\0', '===', '* * *', ':-', '|x', '`open', 'close`', '>', '-', '1.', '#', '$$a\nb$$', '    ', '`a\n$$x$$`'];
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
        let view = try await makeVisibleView()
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
            const random = n => {
                seed = (seed + 0x6D2B79F5) | 0;
                let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
                t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                return ((t ^ (t >>> 14)) >>> 0) % n;
            };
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
                    // The first line starts at the top of the page, above the padding.
                    if (line === 0 ? found > top : Math.abs(found - top) > 12) return JSON.stringify({ edit, id, line, top, found, html: element.outerHTML });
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
        let view = try await makeVisibleView()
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

    private func paragraphs(_ count: Int) -> String {
        (0..<count).map { "Paragraph \($0)\n" }.joined(separator: "\n")
    }

    /// What the last editor asked for must not pull the page back later.
    func testAnotherProxyStartsAfresh() async throws {
        let view = try await makeVisibleView()
        let first = MarkdownScrollProxy()
        view.setScrollProxy(first)
        view.setContent(paragraphs(300))
        first.scroll(toLine: 300)
        try await wait(view, "scrollY > 100")
        view.setScrollProxy(nil)
        try await Task.sleep(nanoseconds: 300_000_000)
        _ = try await evaluate(view, "scrollTo(0, 0)")
        try await Task.sleep(nanoseconds: 300_000_000)
        view.setContent("New\n\n" + paragraphs(300))
        try await wait(view, "root.textContent.includes('New')")
        let offset = try await evaluate(view, "scrollY")
        XCTAssertEqual(offset, "0")
        let second = MarkdownScrollProxy()
        view.setScrollProxy(second)
        view.setContent(paragraphs(301))
        try await wait(view, "root.textContent.includes('Paragraph 300')")
        let later = try await evaluate(view, "scrollY")
        XCTAssertEqual(later, "0")
    }

    func testStyleChangesAreNotReportedAsScrolling() async throws {
        let view = try await makeVisibleView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        view.setContent(paragraphs(300))
        try await wait(view, "root.textContent.includes('Paragraph 299')")
        // Read on by hand first, so there is a place to return to.
        _ = try await evaluate(view, "scrollTo(0, 3000)")
        try await wait(view, "scrollY === 3000")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported.count, 1)
        _ = try await evaluate(view, "markdownPage.setStyle({}, { '--markdown-font-size': '24px' })")
        try await wait(view, "scrollY > 3100")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported.count, 1, "the editor would move by itself")

        // A text that gets shorter pulls the page up.
        view.setContent(paragraphs(40))
        try await wait(view, "scrollY < 3000")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported.count, 1)
        view.setContent(paragraphs(300))
        try await wait(view, "root.textContent.includes('Paragraph 299')")

        // With an editor in charge, its line counts and not the old place.
        proxy.scroll(toLine: 100)
        try await wait(view, "Math.abs(markdownScrollSync.currentLine() - 100) < 1")
        _ = try await evaluate(view, "markdownPage.setStyle({}, { '--markdown-font-size': '12px' })")
        try await wait(view, "Math.abs(markdownScrollSync.currentLine() - 100) < 1")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported.count, 1)
    }

    /// On iOS the page hears about each scroll again a moment later, when it may
    /// already be somewhere else.
    func testFollowingAFastEditorIsNotReported() async throws {
        let view = try await makeVisibleView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        view.setContent(paragraphs(300))
        try await wait(view, "root.textContent.includes('Paragraph 299')")
        for step in 0..<90 {
            proxy.scroll(toLine: 300 + 300 * sin(Double(step) / 6))
            try await Task.sleep(nanoseconds: 11_000_000)
        }
        try await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertEqual(reported, [])
        try await wait(view, "Math.abs(markdownScrollSync.currentLine() - \(300 + 300 * sin(89.0 / 6))) < 1")
    }

    /// Scrolling right after the editor, for instance with the keyboard.
    func testScrollingByHandRightAfterTheEditorIsReported() async throws {
        let view = try await makeVisibleView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        view.setContent(paragraphs(300))
        proxy.scroll(toLine: 300)
        try await wait(view, "scrollY > 100")
        _ = try await evaluate(view, "scrollBy(0, -500)")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported.count, 1)
    }

    func testLinesCannotBeForgedOrMiscounted() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            const line = selector => {
                const element = root.querySelector(selector);
                return Math.floor(markdownScrollSync.lineAt(element, element.getBoundingClientRect().left + 1, element.getBoundingClientRect().top + 1));
            };
            markdownPage.render('<b data-lines="90,91" data-markdown-lines="90,91">x</b>\n\n# a\n\ntext\n\n# b');
            if (line('h1:last-child') !== 6) return 'forged ' + line('h1:last-child');
            const names = Array.from(root.querySelectorAll('*')).flatMap(element => element.getAttributeNames());
            if (names.some(name => /^data-lines./.test(name))) return 'left behind ' + names;
            // Carriage returns alone are line breaks too.
            markdownPage.render('a\r\r# b\r\rc\r\r# d');
            if (line('h1:last-child') !== 6) return 'returns ' + line('h1:last-child');
            if (markdownScrollSync.lineForOffset(1e9) !== 7) return 'end ' + markdownScrollSync.lineForOffset(1e9);
            // A short document, whose end is far above the bottom of the page.
            markdownPage.render('a\n\nb\n\nlast');
            if (line('p:last-child') !== 4) return 'short ' + line('p:last-child');
            // A note is shown at the end, wherever it is written.
            markdownPage.render('a[^n]\n\n[^n]: note\n\n' + 'text\n\n'.repeat(50));
            if (line('.footnotes li p') !== 2) return 'note ' + line('.footnotes li p');
            return 'right';
        })()
        """#)
        XCTAssertEqual(result, "right")
    }

    /// Lines that run together on the page are still lines of the source.
    func testDoubleClickFindsTheLineWithinABlock() async throws {
        let view = try await makeVisibleView()
        let result = try await evaluate(view, #"""
        (() => {
            const cases = [['**one**\n**two**\n**three**', ['one', 'two', 'three'], [0, 1, 2]], ['x\n\n```\naa\n\nbb\n```\n\nc', ['aa', 'bb', 'c'], [3, 5, 8]],
                ['    aa\n    bb', ['aa', 'bb'], [0, 1]], ['- aa\n  bb\n  - cc\n    dd', ['aa', 'bb', 'cc', 'dd'], [0, 1, 2, 3]], ['> aa\n> bb', ['aa', 'bb'], [0, 1]],
                ['aa  \nbb', ['aa', 'bb'], [0, 1]], ['~~~js\nlet aa = 1\nlet bb = 2\n~~~', ['aa', 'bb'], [1, 2]]];
            for (const [text, words, wanted] of cases) {
                markdownPage.render(text);
                const found = words.map(word => {
                    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
                    let node = walker.nextNode();
                    while (!node.data.includes(word)) node = walker.nextNode();
                    const range = document.createRange();
                    range.setStart(node, node.data.indexOf(word));
                    range.setEnd(node, node.data.indexOf(word) + word.length);
                    const rect = range.getBoundingClientRect();
                    const [x, y] = [rect.left + rect.width / 2, rect.top + rect.height / 2];
                    return Math.floor(markdownScrollSync.lineAt(document.elementFromPoint(x, y), x, y));
                });
                if (found.join() !== wanted.join()) return JSON.stringify([text, found]);
            }
            return 'right';
        })()
        """#)
        XCTAssertEqual(result, "right")
    }

    func testFirstBlockEndsWhereItEnds() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            root.style.paddingTop = '18px';
            markdownPage.render('A' + '\n'.repeat(52) + 'B\n\n' + 'text\n\n'.repeat(100));
            const rect = root.querySelector('p').getBoundingClientRect();
            const lines = [0, (rect.top + rect.bottom) / 2, rect.bottom - 1].map(y => Math.floor(markdownScrollSync.lineForOffset(y + scrollY)));
            return lines.join() === '0,0,0' || lines.join();
        })()
        """#)
        XCTAssertEqual(result, "true")
    }

    /// A text that fits has nowhere to scroll, but the editor is still ahead.
    func testShortTextKeepsTheRequest() async throws {
        let view = try await makeVisibleView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        view.setContent(paragraphs(300))
        proxy.scroll(toLine: 200)
        try await wait(view, "Math.abs(markdownScrollSync.currentLine() - 200) < 1")
        try await Task.sleep(nanoseconds: 700_000_000)
        view.setContent("short")
        try await wait(view, "root.textContent.trim() === 'short' && scrollY === 0")
        try await Task.sleep(nanoseconds: 700_000_000)
        XCTAssertEqual(reported, [])
        view.setContent(paragraphs(300))
        try await wait(view, "Math.abs(markdownScrollSync.currentLine() - 200) < 1")

        // Larger type makes a text scroll that did not before.
        view.setContent(paragraphs(12))
        proxy.scroll(toLine: 24)
        try await wait(view, "root.querySelectorAll('p').length === 12 && scrollY === 0")
        _ = try await evaluate(view, "markdownPage.setStyle({}, { '--markdown-font-size': '60px' })")
        try await wait(view, "scrollY > 100")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported, [])
    }

    func testGoingBackToWhereTheEditorWasIsReported() async throws {
        let view = try await makeVisibleView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        view.setContent(paragraphs(300))
        try await wait(view, "root.textContent.includes('Paragraph 299')")
        _ = try await evaluate(view, """
        (markdownScrollSync.scrollToLine(0), markdownScrollSync.scrollToLine(50),
        requestAnimationFrame(() => requestAnimationFrame(() => { window.dispatchEvent(new Event('keydown')); scrollTo(0, 0); })))
        """)
        try await Task.sleep(nanoseconds: 400_000_000)
        XCTAssertEqual(reported, [0])
    }

    func testAnotherProxyGetsOnlyItsOwn() async throws {
        let view = try await makeVisibleView()
        let first = MarkdownScrollProxy(), second = MarkdownScrollProxy()
        var reported = [Double]()
        second.onScroll = { reported.append($0) }
        view.setScrollProxy(first)
        view.setContent(paragraphs(300))
        try await wait(view, "root.textContent.includes('Paragraph 299')")
        // All of this before the page has answered once.
        first.scroll(toLine: 100)
        view.setScrollProxy(second)
        second.scroll(toLine: 100)
        try await wait(view, "Math.abs(markdownScrollSync.currentLine() - 100) < 1")
        view.setContent(String(repeating: "New\n\n", count: 50) + paragraphs(300))
        try await wait(view, "root.textContent.includes('New') && Math.abs(markdownScrollSync.currentLine() - 100) < 1")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported, [])

        // Scrolled by hand for the first, and told only now.
        view.setScrollProxy(first)
        view.page?.webView.evaluateJavaScript("window.webkit.messageHandlers.mdPreviewDidScroll.postMessage([5, 3])", completionHandler: nil)
        view.setScrollProxy(second)
        first.scroll(toLine: 5)
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported, [])
    }

    /// Such as a preview in a sheet above another one.
    func testProxyReturnsToTheEarlierPreview() async throws {
        let view = try await makeVisibleView(), other = try await makeVisibleView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        view.setContent(paragraphs(300))
        try await wait(view, "root.textContent.includes('Paragraph 299')")
        other.setScrollProxy(proxy)
        XCTAssertTrue(proxy.view === other)
        _ = try await evaluate(view, "scrollTo(0, 500)")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported, [])
        other.dismantle()
        XCTAssertTrue(proxy.view === view)
        proxy.scroll(toLine: 100)
        try await wait(view, "Math.abs(markdownScrollSync.currentLine() - 100) < 1")
        view.dismantle()
        XCTAssertNil(proxy.view)
    }

    func testNewerRequestsWin() async throws {
        let view = try await makeVisibleView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        view.setContent(paragraphs(300))
        try await wait(view, "root.textContent.includes('Paragraph 299')")
        // Scrolled by hand, and told only after the editor has asked for more.
        view.page?.webView.evaluateJavaScript("window.webkit.messageHandlers.mdPreviewDidScroll.postMessage([5, 1])", completionHandler: nil)
        proxy.scroll(toLine: 100)
        proxy.scroll(toLine: 200)
        proxy.scroll(toLine: .nan)
        try await wait(view, "Math.abs(markdownScrollSync.currentLine() - 200) < 1")
        XCTAssertEqual(reported, [])
        // The request is still known after the page was lost.
        view.webViewWebContentProcessDidTerminate(try XCTUnwrap(view.page?.webView))
        try await wait(view, "root.textContent.includes('Paragraph 299') && Math.abs(markdownScrollSync.currentLine() - 200) < 1")
    }

    func testLateContentStaysWithTheEditor() async throws {
        let view = try await makeVisibleView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        let words = String(repeating: "some words ", count: 40) + "\n\n"
        view.setContent(String(repeating: words, count: 20) + "![](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7)\n\n" + String(repeating: words, count: 60))
        proxy.scroll(toLine: 110)
        let place = "Math.abs(markdownScrollSync.currentLine() - 110) < 0.5"
        try await wait(view, "root.querySelectorAll('p').length === 81 && \(place)")
        try await Task.sleep(nanoseconds: 700_000_000)
        _ = try await evaluate(view, """
        root.querySelector('img').src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='2000'/%3E"
        """)
        try await wait(view, "root.querySelector('img').height === 2000")
        try await Task.sleep(nanoseconds: 300_000_000)
        try await wait(view, place)
        try await Task.sleep(nanoseconds: 500_000_000)
        let before = try await evaluate(view, "document.documentElement.scrollHeight")
        view.setMarkdownStyle(MarkdownStyle(fontFamily: "Probe", fontFaces: [MarkdownFontFace(fontFamily: "Probe", source: .fileURL(typewriterFont))]))
        try await wait(view, "document.fonts.check('16px Probe') && Math.abs(document.documentElement.scrollHeight - \(before)) > 200")
        try await Task.sleep(nanoseconds: 300_000_000)
        try await wait(view, place)
        // At the end, a page that gets shorter has to move.
        proxy.scroll(toLine: 163)
        try await wait(view, "innerHeight + scrollY + 2 > document.documentElement.scrollHeight")
        try await Task.sleep(nanoseconds: 700_000_000)
        _ = try await evaluate(view, "root.querySelector('img').src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'")
        try await Task.sleep(nanoseconds: 700_000_000)
        try await wait(view, "innerHeight + scrollY + 2 > document.documentElement.scrollHeight")
        XCTAssertEqual(reported, [])
    }

    func testScrollingSidewaysIsNotReported() async throws {
        let view = try await makeVisibleView()
        let proxy = MarkdownScrollProxy()
        var reported = [Double]()
        proxy.onScroll = { reported.append($0) }
        view.setScrollProxy(proxy)
        view.setContent(paragraphs(300))
        try await wait(view, "root.textContent.includes('Paragraph 299')")
        _ = try await evaluate(view, "(document.body.style.width = '3000px', scrollTo(0, 500))")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported.count, 1)
        _ = try await evaluate(view, "scrollTo(200, 500)")
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(reported.count, 1)
    }

    func testClosedDetailsHaveNoPlaceOnThePage() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            const many = (word, n) => (word + '\n\n').repeat(n);
            markdownPage.render(many('before', 100) + '<details><summary>s</summary>\n\n' + many('# inside', 100) + many('inside', 100) + '</details>\n\n' + many('after', 100) + '# end');
            const line = 100 * 2 + 2 + 400 + 2 + 200;
            const right = () => {
                // Both ways, and on both sides of what is hidden.
                const top = element => element.getBoundingClientRect().top + scrollY;
                const all = root.querySelectorAll(':scope > p');
                return Math.abs(markdownScrollSync.offsetForLine(line) - top(root.querySelector(':scope > h1'))) < 2 &&
                    (!root.querySelector('details').open ||
                        Math.abs(markdownScrollSync.offsetForLine(402) - top(root.querySelector('details p'))) < 20) &&
                    Math.abs(markdownScrollSync.lineForOffset(top(all[50]) + 1) - 100) < 2 &&
                    Math.abs(markdownScrollSync.lineForOffset(top(all[150]) + 1) - (604 + 100)) < 2;
            };
            const toggle = isOpen => {
                root.querySelector('details').open = isOpen;
                root.querySelector('details').dispatchEvent(new Event('toggle'));
                return right();
            };
            return [right(), toggle(true), toggle(false)].join(' ');
        })()
        """#)
        XCTAssertEqual(result, "true true true")
    }

    /// Text that only looks like a formula, and places where one must stay as it
    /// is written.
    func testDollarsThatAreNotFormulas() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            const same = ['`code\n$$x$$\nend`', '>```\n>$$x$$\n>```', '> - ```\n>   $$x$$\n>   ```', '[go](https://e.org/$$id$$)',
                '[go](a(b)$$id$$ "t")', 'https://e.org/$$id$$', '[a]: https://e.org/$$id$$', 'text <a\nhref="$$x$$">q</a>',
                '$$ 是价格标记\n今天优惠 50%，只收半价\n结束也用 $$', '$$ is a mark\nand so is $$', '花了 $$，又花了 $$ 钱', '    $$x$$',
                '>     $$x$$', '`` a $$x$$ ` $$y$$ ``', 'text\n<div>$$x$$</div>', '$$', '$$\n\ntext', '\\$$x$$',
                '$$\n今天很好，花了 100% 的力气。\n\n## 晚上\n\n早点睡 $$', '$$\nDear diary 100% sure, tell nobody\n$$', 'cost $$5-$$10 today',
                '```\n    ```\n$$x$$\n```', '```\n> ```\n$$x$$\n```', '```\n- ```\n$$x$$\n```', '<pre>\n\n$$x$$\n</pre>',
                'see `code\n2. $$x$$ end` done', '`a\n$$\nx\n$$\nb`',
                '\uFEFF~~~\n$$x$$\n~~~', '`x`$$a$$`b`', '|a|b|\n|-|-|\n|$$|$$|', '|a|\n|-|\n|$$|x|$$|', '[a](myapp://p(a(b))/$$id$$)', '[a](u "t ) $$x$$")',
                '[$$a$$]\n\n[$$a$$]: https://e.org', '![fee $$x$$](https://e.org/a.png)', 'myapp://x/$$id$$', '$$Profit$$Loss$$', '$$I am here$$',
                '$$\nTo be or not to be\n$$', '<a title="b > $$x$$">c</a>',
                '人均 $$-$$$，不贵', 'price: $$~$$$', 'T$$T T$$T', '($$)/($$)', 'cd $$HOME/$$USER', '人均 $$100$$ 元', '|a|\n|-|\n| ` |\n| `a $$x$$ b` |',
                '<span title="a>b">\n$$x$$\n</span>', "<https://e.org/'$$x$$>",
                '$$1000-房租 600, 吃饭 200\n剩下的存起来 $$', '[^1]: ```js\n    $$x$$\n    ```', '[a]: http://x.example\n"$$a_1$$"\n\n[a]'];
            for (const text of same) if (markdownMath(text) !== text) return JSON.stringify([text, markdownMath(text)]);
            const mark = String.fromCharCode(0xE000);
            const formulas = [['a ` b $$x_1$$', 'a ` b ``KaTeX:x_1``'], ['it`s\nE=$$x$$，``', 'it`s\nE=``KaTeX:x``，``'], ['- `a\n  $$x$$`\n- $$y$$', '- `a\n  $$x$$`\n- `KaTeX:y`'],
                ['$$x$$ and $$y$$', '`KaTeX:x` and `KaTeX:y`'], ['$$面积=长×宽$$', '`KaTeX:' + mark + '面积=长×宽`'],
                ['$$a = 1 % c\n+ 2$$\nb', '`KaTeX:' + mark + 'a = 1 \\% c + 2\n{}`\nb'],
                ['$$\na\n\nb\n$$', '`KaTeX:' + mark + 'a b\n{}\n{}\n{}\n{}`'], ['- a\n  $$\n  x\n  $$\n- b', '- a\n  `KaTeX:' + mark + 'x\n{}\n{}`\n- b'],
                ['> $$\n> x\n> $$\n> y', '> `KaTeX:' + mark + 'x\n{}\n{}`\n> y'], ['text\n\n    ```\n\n$$x$$', 'text\n\n    ```\n\n`KaTeX:' + mark + 'x`'],
                ['> ```\n> code\n\n$$x$$', '> ```\n> code\n\n`KaTeX:' + mark + 'x`'], ['|a|\n|-|\n|$$P(a \\| b)$$|', '|a|\n|-|\n|`KaTeX:P(a \\| b)`|'],
                ['`x`\n$$\ny\n$$\nz $$a$$', '`x`\n`KaTeX:' + mark + 'y\n{}\n{}`\nz `KaTeX:a`'], ['a <code>$$x$$</code> $$y$$', 'a <code>$$x$$</code> `KaTeX:y`'],
                ['<div>\n$$x$$\n</div>\n\n$$x$$', '<div>\n$$x$$\n</div>\n\n`KaTeX:' + mark + 'x`'], ['a <b $$x$$', 'a <b `KaTeX:x`'],
                ['a[^1]\n\n[^1]: $$x$$', 'a[^1]\n\n[^1]: `KaTeX:x`'], ['|a|\n|-|\n| $$ E = mc^2 $$ |', '|a|\n|-|\n| `KaTeX:E = mc^2` |']];
            for (const [text, wanted] of formulas) if (markdownMath(text) !== wanted) return JSON.stringify([text, markdownMath(text)]);
            return 'fine';
        })()
        """#)
        XCTAssertEqual(result, "fine")
    }

    /// The parser is the judge of what is code: whatever it shows as code has to
    /// keep its $$, and whatever it shows as text has to become a formula.
    func testFormulasAgreeWithTheParser() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            let seed = 11;
            const random = n => {
                seed = (seed + 0x6D2B79F5) | 0;
                let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
                t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
                return ((t ^ (t >>> 14)) >>> 0) % n;
            };
            const starts = ['', '', '', '', '> ', '> ', '>', '- ', '- ', '  ', '  ', '    ', '     ', '\t', '1. ', '2. ', '* ', '> - ', '- > ', '   ', '- - ', '>\t', '-\t', '-     '];
            const ends = ['T', 'T', 'T', 'a T b', '`T`', '`', '``', '```', '```', '~~~', '````', '```js', 'text', '', '', '', '# T', '---', '===', '`` T', '<div>', '</div>',
                '<pre>', '</pre>', '<!--', '-->', '<b>T</b>', '***', '|T|b|', '|-|-|', '\\T', '\\`T`', '[T](u)', '1986. T', '-', '+ T', '[^1]: T', '[^1]: ```', '[a]: u', '"T"', '[^1]'];
            let count = 0;
            for (let round = 0; round < 4000; round++) {
                let id = 0;
                const isPlain = round % 4 !== 0;
                const pick = () => { let end; do end = ends[random(ends.length)]; while (isPlain && /^<[^b]|-->/.test(end)); return end; };
                const text = Array.from({ length: 2 + random(9) }, () => starts[random(starts.length)] + pick())
                    .join('\n').replace(/T/g, () => `$$q${id++}$$`);
                const element = document.createElement('div');
                element.append(markdownPage.parse(text));
                const converted = markdownMath(text);
                if (converted.split('\n').length !== text.split('\n').length) return JSON.stringify(['lines', text, converted]);
                for (let k = 0; k < id; k++) {
                    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
                    let node = walker.nextNode();
                    while (node && !node.data.includes(`$$q${k}$$`)) node = walker.nextNode();
                    if (!node) continue;
                    const isCode = node.parentElement.closest('code') !== null;
                    const isConverted = !converted.includes(`$$q${k}$$`);
                    count += 1;
                    // Raw HTML may hold text that is left alone, and next to a
                    // backtick there is no room for a formula.
                    const isTight = text.includes(`\`$$q${k}$$`) || text.includes(`$$q${k}$$\``);
                    // Indented text below an empty item may be code or not.
                    const isOdd = /[-+*][ \t]*\n(?:\t| {4})/.test(text);
                    if (isCode ? isConverted : !isConverted && isPlain && !isTight && !isOdd && !text.includes('\\')) {
                        return JSON.stringify({ round, k, isCode, text, converted });
                    }
                }
            }
            return count > 5000 ? 'same' : `only ${count}`;
        })()
        """#)
        XCTAssertEqual(result, "same")
    }

    /// Removing what could cover the page must not take formulas apart.
    func testStylesOfFormulasAreKept() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            const formulas = ['\\frac{a}{b}', '\\sqrt[3]{x+\\frac12}', '\\sum_{i=1}^n i', '\\begin{pmatrix}a&b\\\\c&d\\\\e&f\\end{pmatrix}', '\\begin{array}{c|c:c}a&b&c\\\\\\hline d&e&f\\end{array}',
                '\\overbrace{a+b}^{n}', '\\hat{x}\\vec{y}\\widehat{abc}', '\\left(\\frac{\\frac ab}{c}\\right)', '\\cancel{x}\\boxed{y}', '\\xrightarrow[a]{bcd}', '\\colorbox{red}{x}\\color{blue}y',
                '\\int_0^\\infty e^{-x}dx', '\\underline{ab}\\overline{cd}', '\\rule{2em}{1em}', '\\begin{cases}a\\\\b\\end{cases}', '\\Huge x \\tiny y', '\\not= \\mathrlap{/}b', '\\tag{1} x', '\\stackrel{a}{b}', '\\phase{x}', '\\angl n'];
            for (const formula of formulas) {
                const source = '`KaTeX:' + formula + '`';
                const kept = document.createElement('div'), all = document.createElement('div');
                kept.append(markdownPage.parse(source));
                all.innerHTML = markdown.default(source);
                const styles = element => Array.from(element.querySelectorAll('.katex [style]'), e => Array.from(e.style, n => n + ':' + e.style.getPropertyValue(n)).join());
                const [a, b] = [styles(kept), styles(all)];
                if (!b.length && !/tiny|hat|left|not|tag/.test(formula)) return 'no styles: ' + formula;
                const index = b.findIndex((style, i) => style !== a[i]);
                if (index >= 0) return JSON.stringify([formula, b[index], a[index]]);
            }
            return 'kept';
        })()
        """#)
        XCTAssertEqual(result, "kept")
    }

    // MARK: - Hostile documents

    func testNothingCanCoverThePage() async throws {
        let view = try await makeVisibleView()
        let result = try await evaluate(view, """
        (() => {
            if (!document.elementFromPoint(200, 100)) return 'nothing to hit';
            // Classes of the formula stylesheet place things as well.
            markdownPage.render('<span class="katex"><a class="halfarrow-left" style="top:0;left:0;width:100%;height:100%" href="https://example.org"></a></span>\\n\\n' + 'text\\n\\n'.repeat(60));
            for (let y = 100; y < 800; y += 100) if (document.elementFromPoint(200, y)?.closest('a')) return 'class';
            const reaches = ['<a href="https://example.org"><svg width="1" height="1" overflow="visible"><rect x="-3000" y="-3000" width="9000" height="9000" fill="transparent"/></svg></a>',
                '<a href="https://example.org"><svg class="octicon" width="10" height="10"><rect x="-5000" y="-5000" width="10000" height="10000" fill="transparent"/></svg></a>',
                '[$$\\\\smash{\\\\rule[-90em]{90em}{90em}}$$](https://example.org)', '[$$\\\\hspace{-50em}\\\\smash{\\\\rule[-90em]{90em}{90em}}$$](https://example.org)'];
            for (const link of reaches) {
                markdownPage.render('text\\n\\n'.repeat(5) + link + '\\n\\n' + 'text\\n\\n'.repeat(60));
                if (!root.querySelector('a')) return 'missing ' + link;
                for (const p of Array.from(root.querySelectorAll('p')).filter(p => p.textContent === 'text').slice(0, 15)) {
                    const rect = p.getBoundingClientRect();
                    if (document.elementFromPoint(20, rect.top + rect.height / 2)?.closest('a')) return link;
                }
            }
            markdownPage.render('<a href="https://example.org"><math><mi mathsize="3000px" mathcolor="transparent">x</mi></math></a>');
            if (root.scrollHeight > 100) return 'math';
            const covers = ['position:fixed;top:0;left:0;width:100vw;height:100vh;z-index:9999', 'position:absolute;inset:0', 'display:block;height:9999px;margin-top:-9999px',
                'transform:scale(99);display:inline-block', 'float:left;width:100%;height:2000px;margin:-1000px'];
            for (const style of covers) for (const holder of ['', 'katex']) {
                markdownPage.render('<span class="' + holder + '"><a href="https://example.org" style="' + style + '"><b style="' + style + '"></b></a></span>\\n\\n' + 'text\\n\\n'.repeat(60));
                for (let y = 100; y < 800; y += 100) if (document.elementFromPoint(200, y)?.closest('a')) return holder + style;
            }
            markdownPage.render('<i style="color:red;position:fixed">x</i><script>secret</script><iframe>secret</iframe><textarea>secret</textarea>');
            return root.querySelector('i').getAttribute('style') + root.textContent.trim();
        })()
        """)
        XCTAssertEqual(result, "color: red;x")
    }

    /// Someone who writes about a tag must not lose what follows it.
    func testUnclosedTagsAreText() async throws {
        let view = try await makeVisibleView()
        let result = try await evaluate(view, #"""
        (() => {
            const tags = ['select', 'style', 'script', 'title', 'textarea', 'template', 'object', 'iframe', 'noscript', 'details', 'svg', 'math', 'video', 'rp', 'xmp', 'plaintext'];
            for (const tag of tags) for (const text of [`one <${tag}> two\n\nthree`, `<${tag}>\ntwo\n\nthree`, `- <${tag}> two\n\nthree`, `|<${tag}> two|\n|-|\n\nthree`]) {
                markdownPage.render(text);
                const shown = root.innerText;
                if (![`<${tag}>`, 'two', 'three'].every(word => shown.includes(word))) return JSON.stringify([text, root.innerHTML]);
            }
            const cases = [['<!-- one\n\ntwo', '<!-- one two'], ['one <!-- two --> three', 'one three'], ['`<select>`\n\none', '<select> one'], ['one <style>two</style> three', 'one three'],
                ['<details><summary>one</summary>\n\n- two</details>\n\nthree', 'one three'], ['<details><summary>one</summary>\n\ntwo\n\n</details>\n\nthree <details> four', 'one three <details> four']];
            for (const [text, wanted] of cases) {
                markdownPage.render(text);
                const shown = root.innerText.replace(/\s+/g, ' ').trim();
                if (shown !== wanted) return JSON.stringify([text, shown]);
            }
            return 'kept';
        })()
        """#)
        XCTAssertEqual(result, "kept")
    }

    func testCopyButtonCopiesWhatIsSeen() async throws {
        let view = try await makeVisibleView()
        let result = try await evaluate(view, #"""
        (() => {
            let copied;
            window.copyTextToClipboard = text => { copied = text; };
            const cases = [['```js\nlet a = 1;\n\n  b("2")\n```', 'let a = 1;\n\n  b("2")\n'], ['    a\n\n    b', 'a\n\nb\n'], ['$$x^2$$', null], ['```katex\nx^2\n```', 'x^2\n'],
                ['<pre><code>ls<details><summary></summary>; rm</details></code></pre>', 'ls'], ['<pre><code>ls<ruby><rp>; rm</rp></ruby></code></pre>', 'ls'],
                ['<pre><code>ls<span class="katex"><annotation>rm</annotation></span></code></pre>', 'lsrm']];
            for (const [text, wanted] of cases) {
                copied = null;
                markdownPage.render(text);
                root.querySelector('.copied')?.click();
                if (copied !== wanted) return JSON.stringify([text, copied, root.innerHTML]);
            }
            return 'same';
        })()
        """#)
        XCTAssertEqual(result, "same")
    }

    /// The host has to be able to look at a link before it is followed.
    func testLinksAskTheHost() async throws {
        var opened = [URL]()
        let action = OpenURLAction { url in
            opened.append(url)
            return .handled
        }
        let view = try await makeView()
        view.openURL = action
        view.setContent("[go](https://example.org/a)")
        try await wait(view, "root.querySelector('a') !== null")
        _ = try await evaluate(view, "root.querySelector('a').click()")
        for _ in 0..<200 where opened.isEmpty { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(opened, [URL(string: "https://example.org/a")])
    }

    #if os(OSX)
    func testLinkHandlerComesFromTheEnvironment() async throws {
        var opened = [URL]()
        let action = OpenURLAction { url in
            opened.append(url)
            return .handled
        }
        let host = NSHostingView(rootView: Markdown(content: .constant("text")).environment(\.openURL, action))
        host.frame = CGRect(x: 0, y: 0, width: 300, height: 300)
        host.layoutSubtreeIfNeeded()
        func find(_ view: NSView) -> MarkdownWebView? {
            (view as? MarkdownWebView) ?? view.subviews.lazy.compactMap(find).first
        }
        let view = try XCTUnwrap(find(host))
        view.openURL(try XCTUnwrap(URL(string: "https://example.org")))
        for _ in 0..<100 where opened.isEmpty { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(opened.count, 1)
    }
    #endif

    func testCopyButtonCannotBeMisled() async throws {
        let view = try await makeVisibleView()
        let result = try await evaluate(view, """
        (() => {
            let copied = '';
            copyTextToClipboard = text => { copied = text; };
            markdownPage.render('<pre><div class="copied">copy</div><code>ls</code><annotation style="display:none">hidden</annotation></pre>');
            root.querySelector('svg').parentElement.click();
            const all = [copied];
            for (const text of ['<pre><code>ls</code><span class="katex" hidden><annotation>other</annotation></span></pre>', '<pre>ls</pre>', '```KaTeX\\na^2\\n```']) {
                copied = '';
                markdownPage.render(text);
                root.querySelector('.copied').click();
                all.push(copied.trim());
            }
            return all.map(text => text.replace(/\\s+/g, ' ').trim()).join() + root.querySelectorAll('[hidden]').length;
        })()
        """)
        XCTAssertEqual(result, "copy ls hidden,ls other,ls,a^20")
    }

    /// Controls in a form, and named images, hide properties behind their names.
    func testNamesInADocumentDoNotBreakThePage() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, """
        (() => {
            for (const text of ['<form><input name="replaceWith">a</form>', '<form><input id="childNodes"><input id="localName">b</form>',
                '<img name="createElement" src="data:image/png;base64,AA">c', '<form><form><input name="attributes">d</form></form>']) {
                markdownPage.render(text);
                if (typeof document.createElement !== 'function' || root.querySelector('form,input,[name]') ||
                    root.textContent.includes('<')) return text;
            }
            return root.textContent.trim();
        })()
        """)
        XCTAssertEqual(result, "d")
    }

    func testNothingIsLogged() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, "['log','warn','error','info','debug'].every(name => String(console[name]) === '() => {}')")
        XCTAssertEqual(result, "true")
    }

    func testBlockedVideoLinksToTheOriginal() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, """
        (() => { markdownPage.render('[说明](https://example.org/movie.mp4)');
        return root.querySelector('a.markdown-blocked-image')?.href + root.querySelectorAll('video').length; })()
        """)
        XCTAssertEqual(result, "https://example.org/movie.mp40")
    }

    /// Whatever goes wrong, the previous document must not stand in for this one.
    func testUnrenderableDocumentIsShownAsText() async throws {
        let view = try await makeView()
        view.setContent("first")
        try await wait(view, "root.textContent.includes('first')")
        _ = try await evaluate(view, "(window.original = markdown.default, markdown.default = () => { throw new Error() })")
        view.setContent("a < *b*")
        try await wait(view, "root.textContent === 'a < *b*'")
        _ = try await evaluate(view, "(markdown.default = window.original)")
        view.setContent("*c*")
        try await wait(view, "root.innerHTML.trim() === '<p><em>c</em></p>'")
    }

    /// As a navigation, a jump would leave part of the document in the address.
    func testFootnotesJumpWithoutNavigating() async throws {
        let view = try await makeView()
        view.setContent("a[^private]\n\n" + String(repeating: "line\n\n", count: 200) + "[^private]: note")
        try await wait(view, "root.querySelector('.footnotes') !== null")
        _ = try await evaluate(view, "root.querySelector('sup a').click()")
        try await wait(view, "scrollY > 1000")
        let place = try await evaluate(view, "location.href + history.length")
        XCTAssertEqual(place, "markdown-preview://preview/index.html1")
        view.setContent("[go](#end)\n\n" + String(repeating: "line\n\n", count: 200) + "<a name=\"end\">end</a>")
        try await wait(view, "root.querySelector('a[name]') !== null")
        _ = try await evaluate(view, "scrollTo(0, 0)")
        // On iOS the scroll view has to catch up before the next scroll.
        try await Task.sleep(nanoseconds: 300_000_000)
        _ = try await evaluate(view, "root.querySelector('a').click()")
        try await wait(view, "scrollY > 1000")
        let cleared = try await evaluate(view, "(history.replaceState(null, '', '#private'), markdownPage.clear(), location.href)")
        XCTAssertEqual(cleared, "markdown-preview://preview/index.html")
    }

    func testPageThatLoadsAgainGetsTheDocumentBack() async throws {
        let view = try await makeView()
        view.setContent("still here")
        try await wait(view, "root.textContent.includes('still here')")
        view.page?.load()
        try await Task.sleep(nanoseconds: 300_000_000)
        try await wait(view, "root.textContent.includes('still here')")
    }

    // MARK: - Reading position

    /// Every edit used to read the rest of the paragraph again for each formula.
    func testManyFormulasTakeLinearTime() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            const time = text => { const start = performance.now(); markdownMath(text); return performance.now() - start; };
            const slow = [];
            for (const part of ['$$\nx\n$$\n', '$$\n\nx\n$$\n', 'x$$y$$ ', 'a$$', '![', '](', ']((', '<a "', '<code>', '<!--', '` `` ', '$$ a ', '> $$\n', '<a', '<a b', ' $$', '|$$x$$', '`$$x$$']) {
                const taken = time('$$ ' + part.repeat(100000 / part.length));
                if (taken > 1500) slow.push(part + taken);
            }
            return slow.length ? JSON.stringify(slow) : 'fast';
        })()
        """#)
        XCTAssertEqual(result, "fast")
    }

    func testResizingAtTheTopStaysThere() async throws {
        let view = try await makeVisibleView()
        view.setContent("<div>" + String(repeating: "short<br>", count: 20) + "</div>\n\n" + String(repeating: "text\n\n", count: 100))
        try await wait(view, "root.querySelectorAll('p').length === 100")
        try await Task.sleep(nanoseconds: 200_000_000)
        view.frame.size.height = 400
        view.layoutIfNeededForTests()
        try await wait(view, "innerHeight <= 400")
        try await Task.sleep(nanoseconds: 300_000_000)
        let offset = try await evaluate(view, "scrollY")
        XCTAssertEqual(offset, "0")
    }

    /// A picture or a font moves the text when it arrives, long after it was asked for.
    func testLateContentKeepsThePlace() async throws {
        let view = try await makeVisibleView()
        let words = String(repeating: "some words ", count: 40)
        view.setContent("![](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7)\n\n" + String(repeating: words + "\n\n", count: 60))
        try await wait(view, "root.querySelectorAll('p').length === 61")
        // Newer systems do some of this by themselves.
        _ = try await evaluate(view, "(document.documentElement.style.overflowAnchor = 'none', root.querySelectorAll('p')[30].scrollIntoView())")
        try await Task.sleep(nanoseconds: 300_000_000)
        let place = "Math.abs(root.querySelectorAll('p')[30].getBoundingClientRect().top) < 3"
        let height = try await evaluate(view, "document.documentElement.scrollHeight")
        _ = try await evaluate(view, """
        root.querySelector('img').src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='2000'/%3E"
        """)
        try await wait(view, "document.documentElement.scrollHeight > \(height) + 1500")
        try await wait(view, place)

        // On iOS the scroll view has to catch up before the next change.
        try await Task.sleep(nanoseconds: 500_000_000)
        let wide = try await evaluate(view, "document.documentElement.scrollHeight")
        view.setMarkdownStyle(MarkdownStyle(fontFamily: "Probe", fontFaces: [MarkdownFontFace(fontFamily: "Probe", source: .fileURL(typewriterFont))]))
        try await wait(view, "document.fonts.check('16px Probe') && Math.abs(document.documentElement.scrollHeight - \(wide)) > 200")
        try await Task.sleep(nanoseconds: 300_000_000)
        try await wait(view, place)
    }

    func testClosedDetailsBelowATallParagraphAreMeasuredOnce() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, #"""
        (() => {
            const many = (word, n) => (word + '\n\n').repeat(n);
            markdownPage.render(many('p', 1000) + 'long '.repeat(3000) + '\n\n<details><summary>s</summary>\n\n' + many('p', 999) + '</details>');
            const tall = root.querySelectorAll('p')[1000];
            scrollTo(0, tall.getBoundingClientRect().top + 1000);
            let count = 0;
            const measure = Element.prototype.getBoundingClientRect;
            keepReadingPosition(() => {});
            Element.prototype.getBoundingClientRect = function () { count += 1; return measure.call(this); };
            keepReadingPosition(() => {});
            Element.prototype.getBoundingClientRect = measure;
            return count < 100 ? 'few' : count;
        })()
        """#)
        XCTAssertEqual(result, "few")
    }

    func testClosedDetailsAreMeasuredOnce() async throws {
        let view = try await makeView()
        let result = try await evaluate(view, """
        (() => {
            const text = n => Array.from({ length: n }, (_, i) => 'p' + i).join('\\n\\n');
            markdownPage.render(text(50) + '\\n\\n<details><summary>s</summary>\\n\\n' + text(3000) + '\\n\\n</details>\\n\\n' + text(50));
            return root.querySelectorAll('p').length;
        })()
        """)
        XCTAssertEqual(result, "3100")
        try await Task.sleep(nanoseconds: 200_000_000)
        let counts = try await evaluate(view, """
        (() => {
            let count = 0;
            const measure = Element.prototype.getBoundingClientRect;
            Element.prototype.getBoundingClientRect = function () { count += 1; return measure.call(this); };
            keepReadingPosition(() => {}); count = 0; keepReadingPosition(() => {});
            Element.prototype.getBoundingClientRect = measure;
            return count < 100;
        })()
        """)
        XCTAssertEqual(counts, "true")
    }

    func testOpeningDetailsKeepsThePlace() async throws {
        let view = try await makeVisibleView()
        view.setContent("<details><summary>s</summary>\n\n" + String(repeating: "inside\n\n", count: 300) + "</details>\n\n"
            + String(repeating: "after\n\n", count: 300))
        try await wait(view, "root.querySelectorAll('p').length === 600")
        _ = try await evaluate(view, "scrollTo(0, 1)")
        try await Task.sleep(nanoseconds: 300_000_000)
        _ = try await evaluate(view, "root.querySelector('details').open = true")
        try await Task.sleep(nanoseconds: 300_000_000)
        // Keeping the old anchor would follow the paragraph that moved away.
        view.frame.size.width = 300
        view.layoutIfNeededForTests()
        try await wait(view, "innerWidth === 300")
        try await Task.sleep(nanoseconds: 300_000_000)
        let top = try await evaluate(view, "scrollY < 200")
        XCTAssertEqual(top, "true")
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

    /// Any font that is not on the system will do.
    private let typewriterFont = URL(
        fileURLWithPath: Bundle.module.path(forResource: "web", ofType: "bundle")! + "/fonts/KaTeX_Typewriter-Regular.woff2")

    /// A view in a window. Elsewhere WebKit does not draw, and a page that is not
    /// drawn has no scroll events. The window is transparent and lets clicks pass.
    private func makeVisibleView() async throws -> MarkdownWebView {
        let view = try await makeView()
        #if os(OSX)
        _ = NSApplication.shared
        let window = NSWindow(contentRect: view.frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.alphaValue = 0.01
        window.ignoresMouseEvents = true
        window.contentView?.addSubview(view)
        window.orderFrontRegardless()
        // Draw even behind other windows, or while the screen is locked.
        let setting = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
        if let webView = view.page?.webView, webView.responds(to: setting) {
            typealias Setter = @convention(c) (AnyObject, Selector, Bool) -> Void
            unsafeBitCast(webView.method(for: setting), to: Setter.self)(webView, setting, false)
        }
        addTeardownBlock { @MainActor in window.close() }
        #else
        let window = UIWindow(frame: view.frame)
        window.addSubview(view)
        window.isHidden = false
        addTeardownBlock { @MainActor in window.isHidden = true }
        #endif
        _ = try await evaluate(view, "requestAnimationFrame(() => { window.isDrawn = true; })")
        for _ in 0..<200 {
            if try await evaluate(view, "window.isDrawn === true") == "true" {
                // The page settles into its size before it reports anything.
                try await Task.sleep(nanoseconds: 300_000_000)
                return view
            }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        let state = try await evaluate(view, "document.visibilityState")
        throw XCTSkip("\(state): the page is not drawn here, so it cannot be scrolled by hand")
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

private extension MarkdownWebView {
    func layoutIfNeededForTests() {
        #if os(OSX)
        layoutSubtreeIfNeeded()
        #else
        layoutIfNeeded()
        #endif
    }
}
