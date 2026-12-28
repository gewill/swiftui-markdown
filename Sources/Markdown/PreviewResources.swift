import Foundation
import WebKit

/// Serves the preview page, its scripts and the host app's fonts to the web view.
///
/// Nothing else is reachable: a request names either a file of the bundled page
/// or a font that a style has registered.
final class PreviewResources: NSObject, WKURLSchemeHandler {
    static let scheme = "markdown-preview"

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

    private var fonts = [String: URL]()

    /// Keep only this page's active faces. Preserve addresses for unchanged
    /// files and never reassign a retired address to a different file.
    func replaceFonts(_ stylesheet: ((URL) -> URL) -> String) -> String {
        var paths = Dictionary(uniqueKeysWithValues: fonts.map { ($0.value, $0.key) })
        var active = [String: URL]()
        let css = stylesheet { file in
            let path = paths[file] ?? "/fonts/registered/\(UUID().uuidString).\(file.pathExtension.lowercased())"
            paths[file] = path
            active[path] = file
            return URL(string: Self.origin + path) ?? URL(fileURLWithPath: "/dev/null")
        }
        fonts = active
        return css
    }

    // MARK: Loading

    private static let bundle: Bundle? = Bundle.module
        .path(forResource: "web", ofType: "bundle")
        .flatMap(Bundle.init(path:))

    func data(for url: URL) -> (data: Data, mimeType: String)? {
        guard url.scheme == Self.scheme, url.host == "preview" else {
            return nil
        }
        if let font = fonts[url.path] {
            // Mapped, so a font of many megabytes is not copied into memory here.
            return (try? Data(contentsOf: font, options: .mappedIfSafe)).map { ($0, Self.mimeType(for: font)) }
        }
        guard let root = Self.bundle?.resourceURL?.standardizedFileURL else {
            return nil
        }
        if Self.isPage(url) {
            guard let html = try? String(contentsOf: root.appendingPathComponent(Self.pagePath), encoding: .utf8) else {
                return nil
            }
            let page = url.path == Self.remoteImagesPagePath
                ? html.replacingOccurrences(of: "img-src data:", with: "img-src data: https: http:")
                : html
            return (Data(page.utf8), "text/html")
        }
        let file = root.appendingPathComponent(url.path).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/") else {
            return nil
        }
        return (try? Data(contentsOf: file)).map { ($0, Self.mimeType(for: file)) }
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
        guard let url = task.request.url, let (data, mimeType) = self.data(for: url) else {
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
