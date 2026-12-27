import Foundation
import WebKit

/// Serves the preview page, its scripts and the host app's fonts to the web view.
///
/// Nothing else is reachable: a request names either a file of the bundled page
/// or a font that a style has registered.
final class PreviewResources: NSObject, WKURLSchemeHandler {
    static let scheme = "markdown-preview"
    static let shared = PreviewResources()

    private static let origin = "\(scheme)://preview"
    private static let pagePath = "/index.html"
    private static let remoteImagesPagePath = "/index-remote-images.html"

    static func pageURL(allowsRemoteImages: Bool) -> URL {
        URL(string: origin + (allowsRemoteImages ? remoteImagesPagePath : pagePath))!
    }

    static func isPage(_ url: URL) -> Bool {
        url.host == "preview" && (url.path == pagePath || url.path == remoteImagesPagePath)
    }

    // MARK: Fonts

    private static var fonts = [String: URL]()
    private static var fontPaths = [URL: String]()

    /// The address a registered font is served from. The path is a number, so
    /// the page never learns where the file is.
    static func fontURL(for file: URL) -> URL {
        let path = fontPaths[file] ?? {
            let path = "/fonts/registered/\(fonts.count + 1).\(file.pathExtension.lowercased())"
            fonts[path] = file
            fontPaths[file] = path
            return path
        }()
        return URL(string: origin + path) ?? URL(fileURLWithPath: "/dev/null")
    }

    // MARK: Loading

    private static let bundle: Bundle? = Bundle.module
        .path(forResource: "web", ofType: "bundle")
        .flatMap(Bundle.init(path:))

    static func data(for url: URL) -> (data: Data, mimeType: String)? {
        guard url.scheme == scheme, url.host == "preview" else {
            return nil
        }
        if let font = fonts[url.path] {
            // Mapped, so a font of many megabytes is not copied into memory here.
            return (try? Data(contentsOf: font, options: .mappedIfSafe)).map { ($0, mimeType(for: font)) }
        }
        guard let root = bundle?.resourceURL?.standardizedFileURL else {
            return nil
        }
        if isPage(url) {
            guard let html = try? String(contentsOf: root.appendingPathComponent(pagePath), encoding: .utf8) else {
                return nil
            }
            let page = url.path == remoteImagesPagePath
                ? html.replacingOccurrences(of: "img-src data:", with: "img-src data: https: http:")
                : html
            return (Data(page.utf8), "text/html")
        }
        let file = root.appendingPathComponent(url.path).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/") else {
            return nil
        }
        return (try? Data(contentsOf: file)).map { ($0, mimeType(for: file)) }
    }

    private static func mimeType(for file: URL) -> String {
        switch file.pathExtension.lowercased() {
        case "html": return "text/html"
        case "css": return "text/css"
        case "js": return "text/javascript"
        case "otf": return "font/otf"
        case "ttf": return "font/ttf"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        default: return "application/octet-stream"
        }
    }

    // Answered before returning, so a task can never be stopped halfway through.
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, let (data, mimeType) = Self.data(for: url) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let isText = mimeType.hasPrefix("text/")
        task.didReceive(URLResponse(
            url: url,
            mimeType: mimeType,
            expectedContentLength: data.count,
            textEncodingName: isText ? "utf-8" : nil
        ))
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
