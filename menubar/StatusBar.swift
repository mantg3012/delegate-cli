import Combine
import SwiftUI

// AppKit instead of MenuBarExtra: opening the panel must trigger a quota read, and MenuBarExtra has no event for it.
@MainActor final class StatusBar: NSObject, NSApplicationDelegate {
  static let shared = StatusBar() // NSApplication keeps its delegate weakly
  let model = Model(), popover = NSPopover()
  let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  private var changes: AnyCancellable?

  func applicationDidFinishLaunching(_: Notification) {
    popover.behavior = .transient
    let panel = NSHostingController(rootView: Panel(model: model) { [popover] in popover.performClose(nil) })
    panel.sizingOptions = .preferredContentSize // the popover follows the content, so it stays under the icon when quota loads
    popover.contentViewController = panel
    item.button?.imagePosition = .imageLeading
    item.button?.target = self
    item.button?.action = #selector(toggle)
    // objectWillChange fires before the new values are set, so draw on the next turn of the main queue
    changes = model.objectWillChange.receive(on: DispatchQueue.main).sink { [weak self] in self?.draw() }
    draw()
  }

  private func draw() {
    item.button?.title = " \(model.working)"
    let (symbol, label) = model.waiting ? ("exclamationmark.bubble.fill", t("Có agent chờ duyệt", "An agent needs approval"))
      : model.awayUntil != nil ? ("figure.walk", "Out of desk") : ("person.2.fill", t("Agent đang làm việc", "Agents working"))
    item.button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
  }

  @objc func toggle() {
    guard let button = item.button else { return }
    if popover.isShown { return popover.performClose(nil) }
    NSApp.activate() // a transient popover closes at once in an app that is not active
    popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
    popover.contentViewController?.view.window?.makeKey()
    Task { await model.refreshQuota() }
  }
}
