import SwiftUI
import WebKit

#if os(OSX)
    import AppKit
    public typealias ViewRepresentable = NSViewRepresentable
#else
    import UIKit
    public typealias ViewRepresentable = UIViewRepresentable
#endif

/// A SwiftUI view that renders Markdown as a live preview.
///
/// The preview runs in a web view driven by the bundled
/// [@wcj/markdown-to-html](https://github.com/jaywcjlove/markdown-to-html)
/// renderer, so GitHub Flavored Markdown, syntax highlighting and KaTeX all
/// work without further setup.
///
/// ```swift
/// struct ContentView: View {
///     @State private var text = "# Hello\n\nSome **Markdown**."
///
///     var body: some View {
///         Markdown(content: $text)
///     }
/// }
/// ```
///
/// The binding is read continuously, so editing the text elsewhere — in a
/// `TextEditor`, say — updates the preview as you type.
///
/// Padding and typography come from ``MarkdownStyle``, applied with
/// ``SwiftUICore/View/markdownStyle(_:)``. Light and dark follow the environment's
/// colour scheme unless you pass one to ``init(content:theme:)``.
///
/// Links are opened with the environment's `openURL` action rather than
/// navigated to inside the preview.
public struct Markdown: ViewRepresentable {
    
    @Binding var content: String
    @Environment(\.colorScheme) var colorScheme
    @Environment(\.markdownStyle) private var environmentStyle: MarkdownStyle
    @Environment(\.openURL) private var openURL
    @Environment(\.sizeCategory) private var sizeCategory
    @Environment(\.markdownAllowsRemoteImages) private var allowsRemoteImages: Bool
    @Environment(\.markdownScrollProxy) private var scrollProxy: MarkdownScrollProxy?
    private var style: MarkdownStyle { environmentStyle.resolved(for: sizeCategory) }
    var textDidChanged: ((String) -> Void)?
    var theme: ColorScheme?

    /// Creates a preview of the given Markdown, following the environment's
    /// colour scheme.
    /// - Parameter content: The Markdown to render. Changes to it are reflected
    ///   in the preview.
    public init(content: Binding<String>) {
        self._content = content
    }

    /// Creates a preview of the given Markdown with an explicit colour scheme.
    /// - Parameters:
    ///   - content: The Markdown to render.
    ///   - theme: The colour scheme to render with.
    public init(content: Binding<String>, theme: ColorScheme?) {
        self._content = content
        self.theme = theme
    }
    
    public func makeCoordinator() -> Coordinator {
        return Coordinator(content: $content, colorScheme: colorScheme, style: style)
    }
    private func getWebView(context: Context) -> MarkdownWebView {
        let codeView = MarkdownWebView()
        codeView.openURL = openURL
        codeView.setAllowsRemoteImages(allowsRemoteImages)
        codeView.setScrollProxy(scrollProxy)
        // A reused page is live already, so the content has to come last.
        codeView.setMarkdownStyle(style)
        codeView.textDidChanged = { text in
            context.coordinator.set(content: text)
        }
        colorScheme == .dark ? codeView.setTheme(.dark) : codeView.setTheme(.light)
        codeView.setContent(content)
        return codeView
    }
    
    private func updateView(_ webview: MarkdownWebView, context: Context) {
        if context.coordinator.colorScheme != colorScheme {
            colorScheme == .dark ? webview.setTheme(.dark) : webview.setTheme(.light)
            context.coordinator.set(colorScheme: colorScheme)
        }
        webview.openURL = openURL
        webview.setAllowsRemoteImages(allowsRemoteImages)
        webview.setScrollProxy(scrollProxy)
        // The coordinator shares this binding, so comparing against it can miss a
        // change. The view compares with what it last rendered.
        webview.setContent(content)
        if context.coordinator.style != style {
            webview.setMarkdownStyle(style)
            context.coordinator.set(style: style)
        }
    }
    // MARK: macOS
    public func makeNSView(context: Context) -> MarkdownWebView {
        return getWebView(context: context)
    }
    
    public func updateNSView(_ webview: MarkdownWebView, context: Context) {
        updateView(webview, context: context)
    }
    public static func dismantleNSView(_ webview: MarkdownWebView, coordinator: Coordinator) {
        webview.dismantle()
    }
    // MARK: iOS
    public func makeUIView(context: Context) -> MarkdownWebView {
        getWebView(context: context)
    }
    
    public func updateUIView(_ webview: MarkdownWebView, context: Context) {
        updateView(webview, context: context)
    }

    public static func dismantleUIView(_ webview: MarkdownWebView, coordinator: Coordinator) {
        webview.dismantle()
    }

    /// Loads a preview page ahead of time, so the first preview opens as quickly
    /// as the ones after it.
    ///
    /// Call it on the main thread when a preview is likely to follow, such as
    /// when an editor appears. It does nothing if a page is already waiting.
    public static func prewarm() {
        PreviewPage.prewarm()
    }
}

extension View {
    /// Sets the style for Markdown previews in this view hierarchy.
    ///
    /// ```swift
    /// Markdown(content: $text)
    ///     .markdownStyle(MarkdownStyle(padding: 24, fontSize: 17))
    /// ```
    ///
    /// The style travels through the environment, so it can be applied to a
    /// container and picked up by any preview inside it. Changing it updates
    /// previews that are already on screen.
    /// - Parameter markdownStyle: The style to apply.
    public func markdownStyle(_ markdownStyle: MarkdownStyle) -> some View {
      return environment(\.markdownStyle, markdownStyle)
    }

    /// Sets whether Markdown previews in this view hierarchy load images from
    /// the web.
    ///
    /// They do not by default: loading an image tells its server when, and from
    /// which address, the text is being read. A blocked image is replaced by its
    /// description, linking to the original. Images embedded as `data:` URLs are
    /// always shown.
    ///
    /// Changing this while a preview is on screen reloads it.
    /// - Parameter isAllowed: Whether `http` and `https` images are loaded.
    public func markdownAllowsRemoteImages(_ isAllowed: Bool = true) -> some View {
      return environment(\.markdownAllowsRemoteImages, isAllowed)
    }
}

public extension Markdown {
    class Coordinator: NSObject {
        @Binding private(set) var content: String
        private(set) var colorScheme: ColorScheme
        private(set) var style: MarkdownStyle
        
        init(content: Binding<String>, colorScheme: ColorScheme, style: MarkdownStyle) {
            _content = content
            self.colorScheme = colorScheme
            self.style = style
        }
        
        func set(content: String) {
            if self.content != content {
                self.content = content
            }
        }
        
        func set(colorScheme: ColorScheme) {
            if self.colorScheme != colorScheme {
                self.colorScheme = colorScheme
            }
        }

        func set(style: MarkdownStyle) {
            if self.style != style {
                self.style = style
            }
        }
    }
}

extension EnvironmentValues {
  fileprivate var markdownStyle: MarkdownStyle {
    get { self[MarkdownStyleKey.self] }
    set {
        self[MarkdownStyleKey.self] = newValue
    }
  }
}

private struct MarkdownStyleKey: EnvironmentKey {
  static let defaultValue = MarkdownStyle()
}

extension EnvironmentValues {
  var markdownAllowsRemoteImages: Bool {
    get { self[MarkdownAllowsRemoteImagesKey.self] }
    set { self[MarkdownAllowsRemoteImagesKey.self] = newValue }
  }
}

private struct MarkdownAllowsRemoteImagesKey: EnvironmentKey {
  static let defaultValue = false
}

#if DEBUG
struct Markdown_Previews : PreviewProvider {
    static private var jsonString = """
    ## Hello World
    
    Markdown Preview.
    """
    static var previews: some View {
        Markdown(content: .constant(jsonString))
    }
}
#endif
