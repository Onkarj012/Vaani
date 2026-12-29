// The macOS actions verify.ts needs: press the hotkey, read a TextEdit window, list windows.
import AppKit
import ApplicationServices

let args = Array(CommandLine.arguments.dropFirst())

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var value: AnyObject?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func findTextEditWindow(_ title: String) -> AXUIElement? {
  for app in NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.TextEdit") {
    let windows = attribute(AXUIElementCreateApplication(app.processIdentifier), kAXWindowsAttribute) as? [AXUIElement] ?? []
    for window in windows where (attribute(window, kAXTitleAttribute) as? String)?.hasPrefix(title) == true { return window }
  }
  return nil
}

func textEditWindow(_ title: String) -> AXUIElement {
  guard let window = findTextEditWindow(title) else { fail("No TextEdit window named \(title).") }
  return window
}

func textArea(in element: AXUIElement) -> AXUIElement? {
  if attribute(element, kAXRoleAttribute) as? String == kAXTextAreaRole { return element }
  for child in attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] {
    if let found = textArea(in: child) { return found }
  }
  return nil
}

func key(_ code: CGKeyCode, _ down: Bool, _ flags: CGEventFlags) {
  guard let event = CGEvent(keyboardEventSource: CGEventSource(stateID: .hidSystemState), virtualKey: code, keyDown: down) else {
    fail("Could not create a key event.")
  }
  event.flags = flags
  event.post(tap: .cghidEventTap)
  usleep(20_000)
}

switch args.first {
case "trusted":
  print(AXIsProcessTrusted() && CGPreflightScreenCaptureAccess())

case "hold":  // Holds Ctrl+Option+Shift+F9 for the given milliseconds.
  guard args.count == 2, let ms = UInt32(args[1]) else { fail("hold <ms>") }
  let control: CGEventFlags = .maskControl
  let option: CGEventFlags = [.maskControl, .maskAlternate]
  let all: CGEventFlags = [.maskControl, .maskAlternate, .maskShift]
  key(59, true, control); key(58, true, option); key(56, true, all); key(101, true, all)
  usleep(ms * 1000)
  key(101, false, all); key(56, false, option); key(58, false, control); key(59, false, [])

case "front":
  print(NSWorkspace.shared.frontmostApplication?.bundleIdentifier ?? "")

case "text":
  guard args.count == 2, let area = textArea(in: textEditWindow(args[1])) else { fail("text <window title>") }
  print(attribute(area, kAXValueAttribute) as? String ?? "", terminator: "")

case "close":  // Closes every window or tab whose title starts with this. TextEdit reopens any that are left.
  guard args.count == 2 else { fail("close <title prefix>") }
  for _ in 1...10 {
    guard let window = findTextEditWindow(args[1]), let button = attribute(window, kAXCloseButtonAttribute) else { break }
    AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString)
    usleep(400_000)
  }

case "windows":  // On-screen windows of one process: id, layer, title.
  guard args.count == 2, let pid = Int(args[1]) else { fail("windows <pid>") }
  let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  let mine = all.filter { $0[kCGWindowOwnerPID as String] as? Int == pid }.map {
    ["id": $0[kCGWindowNumber as String] ?? 0, "layer": $0[kCGWindowLayer as String] ?? 0, "title": $0[kCGWindowName as String] ?? ""]
  }
  print(String(data: try! JSONSerialization.data(withJSONObject: mine), encoding: .utf8)!)

case "clipboard":  // A hash of everything on the clipboard, so its content is never printed.
  var hasher: UInt64 = 5381
  for item in NSPasteboard.general.pasteboardItems ?? [] {
    for type in item.types.sorted(by: { $0.rawValue < $1.rawValue }) {
      for byte in Array(type.rawValue.utf8) + [UInt8](item.data(forType: type) ?? Data()) { hasher = hasher &* 33 &+ UInt64(byte) }
    }
  }
  print(hasher)

default:
  fail("Usage: mac trusted|hold|front|text|close|windows|clipboard")
}
