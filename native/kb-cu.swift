import Foundation
import ApplicationServices
import CoreGraphics
import AppKit

func argValue(_ name: String, in list: [String] = Array(CommandLine.arguments.dropFirst())) -> String? {
  guard let idx = list.firstIndex(of: name), idx + 1 < list.count else { return nil }
  return list[idx + 1]
}

func fail(_ code: Int32, _ msg: String) -> Never {
  FileHandle.standardError.write("\(msg)\n".data(using: .utf8)!)
  exit(code)
}

func printBounds(_ b: CGRect) -> String {
  return "{\"x\":\(Int(b.origin.x)),\"y\":\(Int(b.origin.y)),\"width\":\(Int(b.width)),\"height\":\(Int(b.height))}"
}

func findWindowInfo(windowId: Int) -> [String: Any]? {
  guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] else { return nil }
  for w in list {
    if let n = w[kCGWindowNumber as String] as? Int, n == windowId { return w }
  }
  return nil
}

func windowBoundsRect(_ info: [String: Any]) -> CGRect? {
  guard let b = info[kCGWindowBounds as String] as? [String: Any],
        let x = b["X"] as? NSNumber, let y = b["Y"] as? NSNumber,
        let w = b["Width"] as? NSNumber, let h = b["Height"] as? NSNumber else { return nil }
  return CGRect(x: x.doubleValue, y: y.doubleValue, width: w.doubleValue, height: h.doubleValue)
}

func largestWindowForPid(_ pid: pid_t) -> (Int, CGRect)? {
  guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
  var best: (Int, CGRect)? = nil
  var bestArea: CGFloat = 0
  for w in list {
    guard let owner = w[kCGWindowOwnerPID as String] as? NSNumber, owner.int32Value == pid,
          let layer = w[kCGWindowLayer as String] as? NSNumber, layer.intValue == 0,
          let wid = w[kCGWindowNumber as String] as? Int,
          let rect = windowBoundsRect(w), rect.width >= 80, rect.height >= 80 else { continue }
    let area = rect.width * rect.height
    if area > bestArea { bestArea = area; best = (wid, rect) }
  }
  return best
}

func parseExpectedBounds(_ raw: String?) -> CGRect? {
  guard let raw = raw else { return nil }
  let parts = raw.split(separator: ",").compactMap { Double($0) }
  guard parts.count == 4 else { return nil }
  return CGRect(x: parts[0], y: parts[1], width: parts[2], height: parts[3])
}

func boundsApproxEqual(_ a: CGRect, _ b: CGRect, tol: CGFloat = 2.0) -> Bool {
  return abs(a.origin.x - b.origin.x) <= tol && abs(a.origin.y - b.origin.y) <= tol && abs(a.width - b.width) <= tol && abs(a.height - b.height) <= tol
}

func requireTargetWindow(_ args: [String]) -> (Int, pid_t, CGRect) {
  guard AXIsProcessTrusted() else { fail(3, "accessibility permission is not granted") }
  guard let widStr = argValue("--window-id", in: args), let wid = Int(widStr) else { fail(2, "--window-id required") }
  guard let info = findWindowInfo(windowId: wid), let rect = windowBoundsRect(info), let ownerPidNum = info[kCGWindowOwnerPID as String] as? NSNumber else {
    fail(7, "leased target window is no longer on screen")
  }
  let targetPid = ownerPidNum.int32Value
  if let pidStr = argValue("--pid", in: args), let expectedPid = Int32(pidStr), expectedPid != targetPid {
    fail(9, "leased window owner process changed (expected pid \(expectedPid), got \(targetPid))")
  }
  return (wid, targetPid, rect)
}

func checkExpectedFrame(_ args: [String], _ rect: CGRect) {
  if let expected = parseExpectedBounds(argValue("--expected-bounds", in: args)), !boundsApproxEqual(rect, expected) {
    fail(8, "leased window moved or resized since last screenshot; capture a fresh screenshot before acting")
  }
}

func ensureTargetFrontmost(_ targetPid: pid_t) {
  if NSWorkspace.shared.frontmostApplication?.processIdentifier != targetPid {
    _ = NSRunningApplication(processIdentifier: targetPid)?.activate(options: [])
    usleep(180_000)
  }
  let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
  if frontPid != targetPid {
    fail(6, "target application (pid \(targetPid)) is not frontmost (frontmost pid \(frontPid)); refusing input")
  }
}

let args = Array(CommandLine.arguments.dropFirst())
guard let cmd = args.first else {
  FileHandle.standardError.write("usage: kb-cu-helper <command>\n".data(using: .utf8)!)
  exit(2)
}

switch cmd {
case "permissions":
  let ax = AXIsProcessTrusted()
  let sr = CGPreflightScreenCaptureAccess()
  print("{\"accessibility\":\(ax ? "true" : "false"),\"screenRecording\":\(sr ? "true" : "false")}")

case "request-accessibility":
  let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
  let trusted = AXIsProcessTrustedWithOptions(opts)
  print("{\"accessibility\":\(trusted ? "true" : "false")}")

case "request-screen":
  let granted = CGRequestScreenCaptureAccess()
  print("{\"screenRecording\":\(granted ? "true" : "false")}")

case "resolve-target":
  guard let name = argValue("--name"), !name.trimmingCharacters(in: .whitespaces).isEmpty else { exit(2) }
  let needle = name.lowercased()
  var apps = NSWorkspace.shared.runningApplications.filter { app in
    app.activationPolicy == .regular && (
      (app.localizedName ?? "").lowercased() == needle ||
      (app.bundleIdentifier ?? "").lowercased() == needle
    )
  }
  guard !apps.isEmpty else { fail(5, "no running regular application named '\(name)'") }
  let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1
  apps.sort { ($0.processIdentifier == frontPid ? 0 : 1) < ($1.processIdentifier == frontPid ? 0 : 1) }
  for app in apps {
    if let (wid, rect) = largestWindowForPid(app.processIdentifier) {
      let nm = (app.localizedName ?? name).replacingOccurrences(of: "\"", with: "'")
      print("{\"pid\":\(app.processIdentifier),\"windowId\":\(wid),\"bounds\":\(printBounds(rect)),\"name\":\"\(nm)\"}")
      exit(0)
    }
  }
  fail(5, "target app '\(name)' has no visible on-screen window")

case "screenshot":
  guard let out = argValue("--out"), let widStr = argValue("--window-id"), let wid = Int(widStr) else { exit(2) }
  guard findWindowInfo(windowId: wid) != nil else { fail(7, "leased window not on screen") }
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  p.arguments = ["-x", "-o", "-l", String(wid), out]
  do {
    try p.run()
    p.waitUntilExit()
    if p.terminationStatus != 0 { fail(p.terminationStatus == 0 ? 1 : p.terminationStatus, "screencapture exited with status \(p.terminationStatus)") }
  } catch {
    fail(1, "screenshot failed: \(error.localizedDescription)")
  }

case "window-info":
  guard let widStr = argValue("--window-id"), let wid = Int(widStr) else { exit(2) }
  guard let info = findWindowInfo(windowId: wid), let rect = windowBoundsRect(info), let ownerPid = info[kCGWindowOwnerPID as String] as? NSNumber else {
    fail(7, "window not on screen")
  }
  let front = NSWorkspace.shared.frontmostApplication?.processIdentifier == ownerPid.int32Value
  print("{\"pid\":\(ownerPid.intValue),\"windowId\":\(wid),\"bounds\":\(printBounds(rect)),\"frontmost\":\(front ? "true" : "false")}")

case "move":
  let (_, _, rect) = requireTargetWindow(args)
  checkExpectedFrame(args, rect)
  guard let xs = argValue("--x", in: args), let ys = argValue("--y", in: args),
        let x = Double(xs), let y = Double(ys) else { exit(2) }
  let pt = CGPoint(x: x, y: y)
  guard rect.contains(pt) else { fail(10, "point is outside current leased window bounds") }
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(30_000)

case "click":
  let (wid, targetPid, rectBefore) = requireTargetWindow(args)
  checkExpectedFrame(args, rectBefore)
  ensureTargetFrontmost(targetPid)
  guard let infoAfter = findWindowInfo(windowId: wid), let rectAfter = windowBoundsRect(infoAfter) else {
    fail(7, "leased target window disappeared during activation")
  }
  checkExpectedFrame(args, rectAfter)
  guard let xs = argValue("--x", in: args), let ys = argValue("--y", in: args),
        let x = Double(xs), let y = Double(ys) else { exit(2) }
  let pt = CGPoint(x: x, y: y)
  guard rectAfter.contains(pt) else { fail(10, "click point is outside current leased window bounds") }
  let buttonName = argValue("--button", in: args) ?? "left"
  let button: CGMouseButton = buttonName == "right" ? .right : .left
  let downType: CGEventType = buttonName == "right" ? .rightMouseDown : .leftMouseDown
  let upType: CGEventType = buttonName == "right" ? .rightMouseUp : .leftMouseUp
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: button)?.post(tap: .cghidEventTap)
  usleep(30_000)
  CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: pt, mouseButton: button)?.post(tap: .cghidEventTap)
  usleep(40_000)
  CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: pt, mouseButton: button)?.post(tap: .cghidEventTap)

case "type":
  let (widT, targetPid, rect) = requireTargetWindow(args)
  checkExpectedFrame(args, rect)
  ensureTargetFrontmost(targetPid)
  guard let text = argValue("--text", in: args), !text.isEmpty else { exit(2) }
  let scalars = Array(text.unicodeScalars)
  for (idx, scalar) in scalars.enumerated() {
    if idx > 0 && idx % 15 == 0 {
      guard AXIsProcessTrusted() else { fail(3, "accessibility permission revoked mid-typing") }
      guard let wi = findWindowInfo(windowId: widT), let wr = windowBoundsRect(wi), let ownerN = wi[kCGWindowOwnerPID as String] as? NSNumber, ownerN.int32Value == targetPid else {
        fail(7, "target window closed or changed owner mid-typing")
      }
      if let expected = parseExpectedBounds(argValue("--expected-bounds", in: args)), !boundsApproxEqual(wr, expected) {
        fail(8, "target window moved or resized mid-typing")
      }
      if NSWorkspace.shared.frontmostApplication?.processIdentifier != targetPid {
        fail(6, "target application lost focus mid-typing")
      }
    }
    var ch = UniChar(scalar.value)
    if let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true) {
      down.keyboardSetUnicodeString(stringLength: 1, unicodeString: &ch)
      down.post(tap: .cghidEventTap)
    }
    if let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
      up.keyboardSetUnicodeString(stringLength: 1, unicodeString: &ch)
      up.post(tap: .cghidEventTap)
    }
    usleep(4_000)
  }

case "key":
  let (_, targetPid, rect) = requireTargetWindow(args)
  checkExpectedFrame(args, rect)
  ensureTargetFrontmost(targetPid)
  guard let keyArg = argValue("--key", in: args) else { exit(2) }
  let parts = keyArg.lowercased().split(separator: "+").map(String.init)
  let keyName = parts.last ?? ""
  let keyMap: [String: CGKeyCode] = [
    "return": 36, "enter": 36, "escape": 53, "esc": 53, "tab": 48, "space": 49, "delete": 51,
    "backspace": 51, "left": 123, "right": 124, "up": 126, "down": 125, "home": 115, "end": 119,
    "a": 0, "b": 11, "c": 8, "d": 2, "e": 14, "f": 3, "g": 5, "h": 4, "i": 34, "j": 38, "k": 40,
    "l": 37, "m": 46, "n": 45, "o": 31, "p": 35, "q": 12, "r": 15, "s": 1, "t": 17, "u": 32,
    "v": 9, "w": 13, "x": 7, "y": 16, "z": 6, "0": 29, "1": 18, "2": 19, "3": 20, "4": 21,
  ]
  guard let code = keyMap[keyName] else { exit(2) }
  let src = CGEventSource(stateID: .combinedSessionState)
  let flags: CGEventFlags = parts.contains("cmd") ? .maskCommand : parts.contains("ctrl") ? .maskControl : parts.contains("alt") ? .maskAlternate : .maskShift
  let useFlags = parts.contains("cmd") || parts.contains("ctrl") || parts.contains("alt") || parts.contains("shift")
  let down = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true)
  if useFlags { down?.flags = flags }
  down?.post(tap: .cghidEventTap)
  usleep(20_000)
  let up = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false)
  up?.post(tap: .cghidEventTap)

default:
  FileHandle.standardError.write("unknown command \(cmd)\n".data(using: .utf8)!)
  exit(2)
}
