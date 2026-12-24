import Foundation
import ApplicationServices
import CoreGraphics
import AppKit

func argValue(_ name: String) -> String? {
  let args = CommandLine.arguments
  guard let idx = args.firstIndex(of: name), idx + 1 < args.count else { return nil }
  return args[idx + 1]
}

func position(_ args: [String]) -> CGPoint? {
  guard args.count >= 2, let x = Double(args[0]), let y = Double(args[1]) else { return nil }
  return CGPoint(x: x, y: y)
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

case "screenshot":
  guard let out = argValue("--out") else { exit(2) }
  let p = Process()
  p.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
  p.arguments = ["-x", out]
  do {
    try p.run()
    p.waitUntilExit()
    exit(p.terminationStatus)
  } catch {
    FileHandle.standardError.write("screenshot failed: \(error.localizedDescription)\n".data(using: .utf8)!)
    exit(1)
  }

case "move":
  guard let pt = position(Array(args.dropFirst())) else { exit(2) }
  guard AXIsProcessTrusted() else { FileHandle.standardError.write("accessibility not granted\n".data(using: .utf8)!); exit(3) }
  let ev = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: .left)
  ev?.post(tap: .cghidEventTap)
  usleep(30_000)

case "click":
  guard let pt = position(Array(args.dropFirst())) else { exit(2) }
  guard AXIsProcessTrusted() else { FileHandle.standardError.write("accessibility not granted\n".data(using: .utf8)!); exit(3) }
  let buttonName = args.count >= 4 ? args[3] : "left"
  let button: CGMouseButton = buttonName == "right" ? .right : .left
  let downType: CGEventType = buttonName == "right" ? .rightMouseDown : .leftMouseDown
  let upType: CGEventType = buttonName == "right" ? .rightMouseUp : .leftMouseUp
  CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: pt, mouseButton: button)?.post(tap: .cghidEventTap)
  usleep(30_000)
  CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: pt, mouseButton: button)?.post(tap: .cghidEventTap)
  usleep(40_000)
  CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: pt, mouseButton: button)?.post(tap: .cghidEventTap)

case "type":
  guard AXIsProcessTrusted() else { FileHandle.standardError.write("accessibility not granted\n".data(using: .utf8)!); exit(3) }
  let text = args.count >= 2 ? args[1] : ""
  for scalar in text.unicodeScalars {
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
  guard AXIsProcessTrusted() else { FileHandle.standardError.write("accessibility not granted\n".data(using: .utf8)!); exit(3) }
  guard args.count >= 2 else { exit(2) }
  let parts = args[1].lowercased().split(separator: "+").map(String.init)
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
