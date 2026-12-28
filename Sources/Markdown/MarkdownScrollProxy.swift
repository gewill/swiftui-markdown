import SwiftUI

/// Keeps a preview and an editor showing the same text at the same place.
///
/// Create one, hand it to the preview with
/// ``SwiftUICore/View/markdownScrollProxy(_:)``, and connect the editor to both
/// ends of it:
///
/// ```swift
/// proxy.onScroll = { line in editor.scroll(toLine: line) }
/// proxy.scroll(toLine: editor.currentLine)
/// ```
///
/// Positions are lines of the source, counted from 0. The fraction is the way
/// through a line, which matters for a paragraph that wraps many times.
///
/// Footnotes are shown at the end of the preview. Scrolling past one in the
/// middle of the source stays with the text around it, instead of going there
/// and back. ``onOpenSource`` does lead from a footnote to where it is written.
///
/// The line that is matched up is the one at the top edge when the text is at its
/// start, and at the bottom edge when it is at its end, moving evenly in between.
/// An editor that works out its line the same way meets the preview at both ends:
///
/// ```swift
/// let progress = offset / (contentHeight - viewportHeight)
/// let line = line(at: progress * contentHeight)
/// ```
///
/// Likewise, call ``scroll(toLine:)`` only when someone scrolls the editor, and
/// not for the scrolling that ``onScroll`` causes. The two would push each other.
///
/// Keep one proxy for as long as the editor and the preview are on screen, for
/// instance in a `@State` property. Handing the preview another one starts
/// afresh. Use it on the main thread.
///
/// This is a plain object rather than observed state, because it is used for
/// every frame of a scroll and none of them should update a view.
public final class MarkdownScrollProxy {
    private struct Entry {
        weak var view: MarkdownWebView?
    }
    private var entries = [Entry]()

    /// The preview that joined last, of those that are still there.
    var view: MarkdownWebView? { entries.last { $0.view != nil }?.view }

    func attach(_ view: MarkdownWebView) {
        detach(view)
        entries.append(Entry(view: view))
    }

    func detach(_ view: MarkdownWebView) {
        entries.removeAll { $0.view == nil || $0.view === view }
    }

    /// Called on the main thread while someone scrolls the preview. Scrolling
    /// caused by ``scroll(toLine:)`` is not reported.
    public var onScroll: ((Double) -> Void)?

    /// Called when someone double-clicks or double-taps the preview, with the
    /// line under the pointer. Links and copy buttons keep their own meaning.
    /// The line is always one of the document, but may be a few off around raw
    /// HTML and line breaks written as `&#10;`.
    public var onOpenSource: ((Double) -> Void)?

    public init() {}

    /// Scrolls the preview to a line, and keeps it there while the text changes,
    /// until someone scrolls the preview. Without a preview it does nothing.
    public func scroll(toLine line: Double) {
        view?.scroll(toLine: line)
    }
}

extension View {
    /// Connects Markdown previews in this view hierarchy to a scroll proxy.
    ///
    /// A proxy serves one preview at a time, the one that appeared last. When that
    /// is gone, the one before it takes over again.
    public func markdownScrollProxy(_ proxy: MarkdownScrollProxy?) -> some View {
        environment(\.markdownScrollProxy, proxy)
    }
}

extension EnvironmentValues {
    var markdownScrollProxy: MarkdownScrollProxy? {
        get { self[MarkdownScrollProxyKey.self] }
        set { self[MarkdownScrollProxyKey.self] = newValue }
    }
}

private struct MarkdownScrollProxyKey: EnvironmentKey {
    static let defaultValue: MarkdownScrollProxy? = nil
}
