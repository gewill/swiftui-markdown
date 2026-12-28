import Foundation
import WebKit
#if !os(OSX)
import UIKit
#endif

/// A web view with the preview page loaded, which outlives the view showing it.
///
/// Loading the page takes most of the time it takes to open a preview, so one
/// page is kept for the next preview when a view goes away. It holds no document
/// while it waits.
final class PreviewPage: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    let resources = PreviewResources()
    let webView: WKWebView
    weak var owner: MarkdownWebView?
    var isReady = false
    var appliedFontFaces = [MarkdownFontFace]()
    var allowsRemoteImages = false

    override private init() {
        let controller = WKUserContentController()
        let configuration = WKWebViewConfiguration()
        configuration.userContentController = controller
        // Nothing about a document should reach the disk.
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(resources, forURLScheme: PreviewResources.scheme)
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()

        // The controller keeps its handlers alive, and the web view keeps the
        // controller. Handing it self would keep all three forever.
        let handler = WeakScriptMessageHandler(target: self)
        for name in ["mdPreviewDidReady", "mdPreviewDidChanged", "mdPreviewDidScroll", "mdPreviewDidOpenSource"] {
            controller.add(handler, name: name)
        }

        #if DEBUG
        if #available(iOS 16.4, macOS 13.3, *) {
            webView.isInspectable = true
        }
        #endif

        #if os(OSX)
        webView.setValue(true, forKey: "drawsTransparentBackground") // Prevent white flick
        #elseif os(iOS)
        webView.isOpaque = false
        #endif

        load()
    }

    func load() {
        isReady = false
        appliedFontFaces = []
        webView.load(URLRequest(url: PreviewResources.pageURL(allowsRemoteImages: allowsRemoteImages)))
    }

    func call(_ function: String, _ arguments: [String], completion: @escaping (Error?) -> Void) {
        let script = "\(function.contains(".") ? "" : "markdownPage.")\(function)(\(arguments.joined(separator: ","))); null"
        webView.evaluateJavaScript(script) { _, error in completion(error) }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let owner = owner {
            owner.userContentController(controller, didReceive: message)
        } else if message.name == "mdPreviewDidReady" {
            isReady = true
        }
    }

    // MARK: - Reuse

    private(set) static var spare: PreviewPage?
    private static var memoryWarningObserver: NSObjectProtocol?

    static func take() -> PreviewPage {
        defer { spare = nil }
        return spare ?? PreviewPage()
    }

    /// Waits for the main run loop. A web view made before the app has started,
    /// as in `App.init`, crashes in UIKit's gesture handling when first touched.
    static func prewarm() {
        DispatchQueue.main.async {
            if spare == nil {
                keep(PreviewPage())
            }
        }
    }

    /// Keeps the page only once it has confirmed that the document is gone.
    static func recycle(_ page: PreviewPage) {
        page.owner = nil
        page.webView.navigationDelegate = page
        page.webView.removeFromSuperview()
        guard page.isReady, !page.allowsRemoteImages else {
            return
        }
        #if !os(OSX)
        page.webView.scrollView.setZoomScale(1, animated: false)
        #endif
        page.call("clear", []) { error in
            if error == nil, spare == nil {
                keep(page)
            }
        }
    }

    static func discardSpare() {
        spare = nil
    }

    private static func keep(_ page: PreviewPage) {
        page.webView.navigationDelegate = page
        spare = page

        #if !os(OSX)
        if memoryWarningObserver == nil {
            memoryWarningObserver = NotificationCenter.default.addObserver(
                forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
            ) { _ in discardSpare() }
        }
        #endif
    }

    // While it waits, the page is its own navigation delegate.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        isReady = false
        if Self.spare === self {
            Self.discardSpare()
        }
    }
}

private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?

    init(target: WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(controller, didReceive: message)
    }
}
