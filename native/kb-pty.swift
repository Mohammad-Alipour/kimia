import Foundation
import Darwin

func fail(_ msg: String) -> Never {
  FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
  exit(2)
}

var args = Array(CommandLine.arguments.dropFirst())
var cwd = FileManager.default.currentDirectoryPath
var cols: UInt16 = 120
var rows: UInt16 = 32

while args.first?.hasPrefix("--") == true {
  let flag = args.removeFirst()
  if flag == "--" { break }
  guard let val = args.first else { fail("Missing value for \(flag)") }
  args.removeFirst()
  switch flag {
  case "--cwd": cwd = val
  case "--cols": cols = UInt16(val) ?? 120
  case "--rows": rows = UInt16(val) ?? 32
  default: fail("Unknown flag \(flag)")
  }
}

guard !args.isEmpty else { fail("Missing command after --") }

var ws = winsize(ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0)
var masterFd: Int32 = -1
let pid = forkpty(&masterFd, nil, nil, &ws)
if pid < 0 { fail("forkpty failed: \(String(cString: strerror(errno)))") }

if pid == 0 {
  _ = chdir(cwd)
  let cArgs = args.map { strdup($0) } + [nil]
  execvp(cArgs[0], cArgs)
  perror("execvp")
  exit(127)
}

var stopRequested: sig_atomic_t = 0
let requestStop: @convention(c) (Int32) -> Void = { _ in
  stopRequested = 1
}
signal(SIGINT, requestStop)
signal(SIGTERM, requestStop)
signal(SIGHUP, requestStop)
signal(SIGPIPE, SIG_IGN)

DispatchQueue.global(qos: .utility).async {
  var buffer = Data()
  let fd3 = Int32(3)
  while true {
    var byte: UInt8 = 0
    let n = withUnsafeMutableBytes(of: &byte) { Darwin.read(fd3, $0.baseAddress, 1) }
    if n <= 0 { break }
    if byte == 10 {
      if let obj = try? JSONSerialization.jsonObject(with: buffer) as? [String: Any] {
        var newWs = winsize(ws_row: UInt16((obj["rows"] as? Int) ?? 32), ws_col: UInt16((obj["cols"] as? Int) ?? 120), ws_xpixel: 0, ws_ypixel: 0)
        _ = ioctl(masterFd, TIOCSWINSZ, &newWs)
      }
      buffer.removeAll()
    } else {
      buffer.append(byte)
    }
  }
}

var running = true
DispatchQueue.global(qos: .userInteractive).async {
  var inbuf = [UInt8](repeating: 0, count: 8192)
  while running {
    let n = inbuf.withUnsafeMutableBytes { raw in Darwin.read(STDIN_FILENO, raw.baseAddress, raw.count) }
    if n <= 0 {
      // Parent closed stdin or exited; never leave kb-pty + shell orphaned under PID 1.
      stopRequested = 1
      break
    }
    inbuf.withUnsafeBytes { raw in
      var offset = 0
      let total = n
      while offset < total {
        let w = Darwin.write(masterFd, raw.baseAddress!.advanced(by: offset), total - offset)
        if w <= 0 { break }
        offset += w
      }
    }
  }
}

var childExited = false
var childStatus: Int32 = 0
var lastDrainAfterExit = Date.distantPast
var termSentAt: Date? = nil
var killSent = false
let stdoutFd = STDOUT_FILENO

while true {
  if stopRequested != 0 && !childExited {
    if termSentAt == nil {
      termSentAt = Date()
      _ = Darwin.kill(pid, SIGHUP)
      _ = Darwin.kill(pid, SIGTERM)
    } else if !killSent && Date().timeIntervalSince(termSentAt!) > 0.8 {
      killSent = true
      _ = Darwin.kill(pid, SIGKILL)
    }
  }
  if !childExited {
    var st: Int32 = 0
    let r = waitpid(pid, &st, WNOHANG)
    if r == pid {
      childExited = true
      childStatus = st
      lastDrainAfterExit = Date()
    }
  } else if Date().timeIntervalSince(lastDrainAfterExit) > 0.4 || stopRequested != 0 {
    break
  }

  var pfd = pollfd(fd: masterFd, events: Int16(POLLIN | POLLHUP | POLLERR), revents: 0)
  let pr = Darwin.poll(&pfd, 1, 100)
  if pr < 0 && errno != EINTR { break }
  if pr > 0 && (pfd.revents & (Int16(POLLIN) | Int16(POLLHUP) | Int16(POLLERR))) != 0 {
    var buf = [UInt8](repeating: 0, count: 16384)
    let n = buf.withUnsafeMutableBytes { raw in Darwin.read(masterFd, raw.baseAddress, raw.count) }
    if n > 0 {
      buf.withUnsafeBytes { raw in
        var written = 0
        while written < n {
          let w = Darwin.write(stdoutFd, raw.baseAddress!.advanced(by: written), n - written)
          if w <= 0 { break }
          written += w
        }
      }
    }
  }
}
running = false
let lowBits = childStatus & 0x7f
if lowBits == 0 { exit((childStatus >> 8) & 0xff) }
if lowBits != 0x7f { exit(128 + lowBits) }
exit(0)
