//
//  SwiftUIView.swift
//
//
//  Created by 王楚江 on 2022/3/10.
//
import Foundation
import SwiftUI
import WebKit

#if os(OSX)
    import AppKit
    public typealias CustomView = NSView
#else
    import UIKit
    public typealias CustomView = UIView
#endif


/// The platform view that hosts the preview.
///
/// ``Markdown`` creates one of these and drives it; there is normally no reason
/// to use it directly. It is public because `Markdown` vends it from
/// `makeNSView(context:)` and `makeUIView(context:)`.
public class MarkdownWebView: CustomView, WKNavigationDelegate {
    /// Opens a link. Set by ``Markdown``, since only a view can read the
    /// environment. By default the system decides.
    var openURL = EnvironmentValues().openURL
    private struct Constants {
        static let mdPreviewDidReady = "mdPreviewDidReady"
        static let mdPreviewDidChanged = "mdPreviewDidChanged"
        static let mdPreviewDidScroll = "mdPreviewDidScroll"
        static let mdPreviewDidOpenSource = "mdPreviewDidOpenSource"
    }
    /// Nil once the view has been dismantled and the page handed back.
    private(set) var page: PreviewPage?

    var textDidChanged: ((String) -> Void)?

    internal var pageLoaded = false
    private var currentContent: String = ""
    internal var pendingContent: String?
    internal var pendingStyle: MarkdownStyle?
    internal var pendingTheme: ColorScheme?
    internal var appliedFontFaces: [MarkdownFontFace] { page?.appliedFontFaces ?? [] }
    private var isRendering = false
    private var needsRender = false
    /// Tells a render that was running when its page went away from a current one.
    private var renderGeneration = 0
    /// How often in a row the content process went down while rendering.
    private var crashes = 0
    private var lastRendered = ""
    /// The failure can be reported before the end of the process is.
    private var hasFailed = false
    private var currentStyle: MarkdownStyle?
    private var currentTheme: ColorScheme?

    override init(frame frameRect: CGRect) {
        super.init(frame: frameRect)
        initWebView()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        initWebView()
    }

    #if os(OSX)
    public override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil { didJoinWindow() }
    }
    #else
    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { didJoinWindow() }
    }
    #endif

    func setContent(_ value: String) {
        guard currentContent != value else {
            return
        }
        currentContent = value

        if pageLoaded {
            executeSetContent(value)
        } else {
            pendingContent = value
        }
    }

    func setTheme(_ theme: ColorScheme) {
        currentTheme = theme
        if pageLoaded {
            executeSetTheme(theme)
        } else {
            pendingTheme = theme
        }
    }

    func setMarkdownStyle(_ style: MarkdownStyle) {
        currentStyle = style
        if pageLoaded {
            executeSetMarkdownStyle(style)
        } else {
            pendingStyle = style
        }
    }

    /// Rendering a long document can take longer than the gap between two
    /// keystrokes. Only one render runs at a time and it is followed by the
    /// latest text, so updates never queue up behind each other.
    private func executeSetContent(_ value: String) {
        guard !isRendering else {
            needsRender = true
            return
        }
        isRendering = true
        if value != lastRendered {
            // Changed, it deserves another try. Once.
            lastRendered = value
            crashes = min(crashes, 1)
        }
        let isPlain = crashes > 1
        let generation = renderGeneration
        callPage(isPlain ? "renderPlain" : "render", Self.javascriptStringLiteral(value)) { [weak self] error in
            guard let self = self, self.renderGeneration == generation else {
                return
            }
            self.isRendering = false
            self.hasFailed = error != nil
            if error == nil, !isPlain {
                self.crashes = 0
            }
            if self.needsRender {
                self.needsRender = false
                self.executeSetContent(self.currentContent)
            }
        }
    }

    private func resetRendering() {
        renderGeneration += 1
        isRendering = false
        needsRender = false
        hasFailed = false
    }

    private func executeSetTheme(_ theme: ColorScheme) {
        // marked.css keys its colour variables off this attribute. The theme-light
        // and theme-dark classes it replaces were never read by any stylesheet.
        let mode = theme == .dark ? "dark" : "light"
        callPage("setTheme", Self.javascriptStringLiteral(mode))
    }

    /// Everything but the font files goes across in a single call.
    private func executeSetMarkdownStyle(_ style: MarkdownStyle) {
        let padding = Self.paddingProperties(for: style)
        let values = Dictionary(Self.rootVariables(for: style).map { ($0.name, $0.value) }) { $1 }
        // Names the style leaves out are sent as null, which clears them.
        let variables = Self.rootVariableNames.reduce(into: [String: Any]()) {
            $0[$1] = values[$1] ?? NSNull()
        }
        callPage("setStyle", Self.javascriptObjectLiteral(padding), Self.javascriptObjectLiteral(variables))
        applyFontFaces(style.fontFaces)
    }

    /// Rebuilt only when the faces themselves change, since replacing the rules
    /// makes WebKit load every font again. A reused page still has its own.
    private func applyFontFaces(_ fontFaces: [MarkdownFontFace]) {
        guard let page = page, fontFaces != page.appliedFontFaces else {
            return
        }
        page.appliedFontFaces = fontFaces
        let css = Self.fontFaceCSS(for: fontFaces, resources: page.resources)
        callPage("setFontFaces", Self.javascriptStringLiteral(css))
    }

    /// Applies whatever arrived before the page was ready. Theme and style go
    /// first so the content is never rendered with default styling for a frame.
    internal func flushPendingUpdates() {
        pageLoaded = true

        if let theme = pendingTheme {
            executeSetTheme(theme)
            pendingTheme = nil
        }
        if let style = pendingStyle {
            executeSetMarkdownStyle(style)
            pendingStyle = nil
        }
        if let content = pendingContent {
            executeSetContent(content)
            pendingContent = nil
        }
        reportScrolling()
    }

    /// The preview never leaves its own page. Links open outside it, and only
    /// when someone follows one: a document must not open anything by itself.
    public func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let isMainFrame = navigationAction.targetFrame?.isMainFrame ?? false
        switch Self.policy(for: navigationAction.request.url, type: navigationAction.navigationType, isMainFrame: isMainFrame) {
        case .allow:
            decisionHandler(.allow)
        case .open(let url):
            openURL(url)
            decisionHandler(.cancel)
        case .cancel:
            decisionHandler(.cancel)
        }
    }

    enum NavigationPolicy: Equatable {
        case allow
        case open(URL)
        case cancel
    }

    static func policy(for url: URL?, type: WKNavigationType, isMainFrame: Bool) -> NavigationPolicy {
        guard let url = url else {
            return .cancel
        }
        if url.scheme == PreviewResources.scheme {
            // Only the host loads the page. A link to it would lose the document
            // or pick the page that allows remote images. Jumps to a footnote
            // never get here: main.js scrolls to it.
            return type == .other && isMainFrame && PreviewResources.isPage(url) ? .allow : .cancel
        }
        return type == .linkActivated ? .open(url) : .cancel
    }

    /// The content process can be killed under memory pressure. Without this the
    /// view keeps believing the page is live and silently drops every later
    /// update, leaving a blank preview until the view is recreated.
    public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Self.log("web content process terminated, reloading the preview")

        pageLoaded = false
        // A document that takes the process down would do so again and again.
        if isRendering || hasFailed {
            crashes += 1
        }
        requeueEverything()
        page?.load()
    }

    /// Off by default: a remote image tells its server when the text is read.
    func setAllowsRemoteImages(_ isAllowed: Bool) {
        guard let page = page, page.allowsRemoteImages != isAllowed else {
            return
        }
        pageLoaded = false
        requeueEverything()
        page.allowsRemoteImages = isAllowed
        page.load()
    }

    // MARK: Scrolling

    private weak var scrollProxy: MarkdownScrollProxy?
    private var hasScrollProxy = false
    private var requestedLine: Double?
    private var isScrolling = false
    /// Counts the proxies this view has had, to tell what was meant for an
    /// earlier one.
    private var scrollConnection = 0

    func setScrollProxy(_ proxy: MarkdownScrollProxy?) {
        // One that is gone reads as nil, and still has to be let go.
        guard proxy !== scrollProxy || (proxy == nil && hasScrollProxy) else {
            return
        }
        scrollProxy?.detach(self)
        scrollProxy = proxy
        hasScrollProxy = proxy != nil
        proxy?.attach(self)
        // What the last one asked for no longer counts, nor does the answer to it.
        requestedLine = nil
        isScrolling = false
        scrollConnection += 1
        if pageLoaded {
            reportScrolling()
        }
    }

    private func reportScrolling() {
        callPage("markdownScrollSync.connect", scrollProxy == nil ? "0" : "\(scrollConnection)")
        if let line = requestedLine {
            scroll(toLine: line)
        }
    }

    /// Only one request is on its way at a time, followed by the latest.
    func scroll(toLine line: Double) {
        guard line.isFinite else {
            return
        }
        requestedLine = line
        guard pageLoaded, !isScrolling else {
            return
        }
        isScrolling = true
        let connection = scrollConnection
        callPage("markdownScrollSync.scrollToLine", "\(line)") { [weak self] _ in
            guard let self = self, connection == self.scrollConnection else {
                return
            }
            self.isScrolling = false
            if let latest = self.requestedLine, latest != line {
                self.scroll(toLine: latest)
            }
        }
    }

    private func requeueEverything() {
        resetRendering()
        // The page that would have answered is gone.
        isScrolling = false
        scrollConnection += 1
        pendingTheme = currentTheme
        pendingStyle = currentStyle
        pendingContent = currentContent
    }

    /// Hands the page back for the next preview, without the document.
    func dismantle() {
        guard let page = page else {
            return
        }
        self.page = nil
        pageLoaded = false
        setScrollProxy(nil)
        requestedLine = nil
        resetRendering()
        currentContent = ""
        lastRendered = ""
        pendingContent = nil
        PreviewPage.recycle(page)
    }
}


extension MarkdownWebView {
    private func initWebView() {
        let page = PreviewPage.take()
        page.owner = self
        self.page = page
        if page.isReady {
            // Usually didMoveToWindow gets there first. A view that is rendered
            // without ever joining a window must not stay empty.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
                self?.flushReusedPage()
            }
        }

        let webview = page.webView
        webview.navigationDelegate = self
        webview.translatesAutoresizingMaskIntoConstraints = false
        addSubview(webview)
        NSLayoutConstraint.activate([
            webview.leadingAnchor.constraint(equalTo: leadingAnchor),
            webview.trailingAnchor.constraint(equalTo: trailingAnchor),
            webview.topAnchor.constraint(equalTo: topAnchor),
            webview.bottomAnchor.constraint(equalTo: bottomAnchor)
        ])
    }

    /// A reused page waits with its content until the view is in a window.
    ///
    /// Joining one makes the main thread wait for the page, for up to a quarter
    /// of a second. Rendering a long document first would use up all of it.
    private func didJoinWindow() {
        DispatchQueue.main.async { [weak self] in self?.flushReusedPage() }
    }

    private func flushReusedPage() {
        // Allowing remote images reloads the page, which reports back by itself.
        guard !pageLoaded, page?.isReady == true else {
            return
        }
        flushPendingUpdates()
    }

    /// Calls a function of `markdownPage` in main.js. The arguments must already
    /// be JavaScript literals.
    private func callPage(_ function: String, _ arguments: String..., completion: ((Error?) -> Void)? = nil) {
        guard pageLoaded, let page = page else {
            Self.log("\(function) was called before the page was ready")
            completion?(nil)
            return
        }
        page.call(function, arguments) { error in
            if let error = error {
                // Only the code: the message can quote the document.
                Self.log("\(function) failed with code \((error as NSError).code)")
            }
            completion?(error)
        }
    }
}

extension MarkdownWebView {
    /// Every custom property the style can define, cleared before each update so
    /// that dropping a property from the style also drops it from the page.
    static let rootVariableNames = [
        "--markdown-font-family",
        "--markdown-font-size",
        "--markdown-line-height",
        "--markdown-code-font-family",
        "--markdown-inline-code-font-family"
    ]

    static func rootVariables(for style: MarkdownStyle) -> [(name: String, value: String)] {
        var variables = [(name: String, value: String)]()

        if let fontFamily = style.fontFamily {
            variables.append((name: "--markdown-font-family", value: fontFamily))
        }
        if let fontSize = style.fontSize {
            variables.append((name: "--markdown-font-size", value: "\(fontSize)px"))
        }
        if let lineHeight = style.lineHeight {
            variables.append((name: "--markdown-line-height", value: "\(lineHeight)"))
        }
        if let codeFontFamily = style.codeFontFamily {
            variables.append((name: "--markdown-code-font-family", value: codeFontFamily))
            variables.append((name: "--markdown-inline-code-font-family", value: codeFontFamily))
        } else if let fontFamily = style.fontFamily {
            // Only inline code inherits the body font. Fenced code blocks keep the
            // monospace stack from marked.css so column alignment survives.
            variables.append((name: "--markdown-inline-code-font-family", value: fontFamily))
        }

        return variables
    }

    /// `padding` first, so the edges that are set win over it.
    static func paddingProperties(for style: MarkdownStyle) -> [String: Any] {
        let all = style.padding
        let edges = [
            "paddingTop": style.paddingTop ?? all,
            "paddingRight": style.paddingRight ?? all,
            "paddingBottom": style.paddingBottom ?? all,
            "paddingLeft": style.paddingLeft ?? all
        ]
        return edges.compactMapValues { $0.map { "\($0)px" } }
    }

    static func fontFaceCSS(for fontFaces: [MarkdownFontFace], resources: PreviewResources) -> String {
        resources.replaceFonts { register in
            fontFaces.compactMap { fontFaceCSS($0, register: register) }.joined(separator: "\n")
        }
    }

    /// The two halves combined into one sheet. The view injects them separately;
    /// this is what a page would look like with everything applied at once.
    static func css(for style: MarkdownStyle, resources: PreviewResources = PreviewResources()) -> String {
        var lines = [String]()

        let faces = fontFaceCSS(for: style.fontFaces, resources: resources)
        if !faces.isEmpty {
            lines.append(faces)
        }

        let variables = rootVariables(for: style)
        if !variables.isEmpty {
            let declarations = variables.map { "\($0.name): \($0.value);" }.joined(separator: " ")
            lines.append(":root { \(declarations) }")
        }

        return lines.joined(separator: "\n")
    }

    static func javascriptStringLiteral(_ value: String) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: [value]),
              let json = String(data: data, encoding: .utf8),
              json.count >= 2 else {
            return "\"\""
        }

        return String(json.dropFirst().dropLast())
    }

    static func javascriptObjectLiteral(_ value: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: .sortedKeys) else {
            return "{}"
        }
        return String(decoding: data, as: UTF8.self)
    }

    private static func fontFaceCSS(_ fontFace: MarkdownFontFace, register: (URL) -> URL) -> String? {
        guard let source = fontSource(for: fontFace.source, register: register) else {
            return nil
        }

        var declarations = [
            "font-family: '\(cssSingleQuoted(fontFace.fontFamily))';",
            "src: \(source);"
        ]

        if let fontWeight = fontFace.fontWeight {
            if let cssValue = fontWeight.cssValue {
                declarations.append("font-weight: \(cssValue);")
            } else {
                log("ignoring out-of-range font weight \(fontWeight)")
            }
        }
        if let fontStyle = fontFace.fontStyle {
            if let cssValue = fontStyle.cssValue {
                declarations.append("font-style: \(cssValue);")
            } else {
                log("ignoring out-of-range font style \(fontStyle)")
            }
        }

        return "@font-face { \(declarations.joined(separator: " ")) }"
    }

    private static func url(for source: MarkdownFontSource) -> URL? {
        switch source {
        case .fileURL(let url):
            return url
        case .appResource(let name, let fileExtension, let bundleIdentifier):
            let bundle: Bundle
            if let bundleIdentifier = bundleIdentifier {
                guard let resolved = Bundle(identifier: bundleIdentifier) else {
                    log("bundle '\(bundleIdentifier)' is not loaded, skipping font '\(name)'")
                    return nil
                }
                bundle = resolved
            } else {
                bundle = .main
            }
            return resource(name, fileExtension, in: bundle)
        case .bundleResource(let name, let fileExtension, let bundle):
            return resource(name, fileExtension, in: bundle)
        }
    }

    private static func resource(_ name: String, _ fileExtension: String?, in bundle: Bundle) -> URL? {
        guard let url = bundle.url(forResource: name, withExtension: fileExtension) else {
            log("font '\(name)' not found in \(bundle.bundleURL.lastPathComponent)")
            return nil
        }
        return url
    }

    private static func log(_ message: String) {
        #if DEBUG
        print("WARNING: MarkdownStyle \(message)")
        #endif
    }

    /// Returns a ready-to-use `src` descriptor, e.g.
    /// `url('markdown-preview://preview/fonts/registered/<id>.ttf') format('truetype')`.
    /// WebKit asks for the file itself, so its bytes never pass through a script.
    private static func fontSource(for source: MarkdownFontSource, register: (URL) -> URL) -> String? {
        guard let url = url(for: source) else {
            return nil
        }
        guard url.isFileURL else {
            log("only supports local file URLs for font sources")
            return nil
        }
        guard FileManager.default.isReadableFile(atPath: url.path) else {
            log("could not read font \(url.lastPathComponent)")
            return nil
        }

        let format: String?
        switch url.pathExtension.lowercased() {
        case "otf": format = "opentype"
        case "ttf": format = "truetype"
        case "woff": format = "woff"
        case "woff2": format = "woff2"
        // Let WebKit sniff an unknown extension rather than claim a format.
        default: format = nil
        }

        let descriptor = "url('\(register(url).absoluteString)')"
        return format.map { "\(descriptor) format('\($0)')" } ?? descriptor
    }

    private static func cssSingleQuoted(_ value: String) -> String {
        value
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
            .replacingOccurrences(of: "\n", with: "\\A ")
    }
}


// MARK: WKScriptMessageHandler

extension MarkdownWebView: WKScriptMessageHandler {

    public func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {

        // is Ready
        if message.name == Constants.mdPreviewDidReady {
            page?.isReady = true
            if pageLoaded {
                // The page was loaded a second time, and is empty again.
                pageLoaded = false
                requeueEverything()
            }
            flushPendingUpdates()
            return
        }

        if message.name == Constants.mdPreviewDidScroll || message.name == Constants.mdPreviewDidOpenSource {
            // It may have been sent just before another proxy took over.
            guard let body = message.body as? [Double], body.count == 2, body[1] == Double(scrollConnection),
                  scrollProxy?.view === self else {
                return
            }
            if message.name == Constants.mdPreviewDidOpenSource {
                scrollProxy?.onOpenSource?(body[0])
            } else if !isScrolling {
                // While a request is on its way this is from before it.
                requestedLine = nil
                scrollProxy?.onScroll?(body[0])
            }
            return
        }

        // is Text change
        if message.name == Constants.mdPreviewDidChanged,
           let text = message.body as? String {

            self.textDidChanged?(text)

            return
        }
    }
}
