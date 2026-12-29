import Foundation
import Speech
import AVFoundation

let writeLock = NSLock()
func emit(_ obj: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []) else { return }
  writeLock.lock()
  defer { writeLock.unlock() }
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func authString(_ s: SFSpeechRecognizerAuthorizationStatus) -> String {
  switch s {
  case .notDetermined: return "notDetermined"
  case .authorized: return "authorized"
  case .denied: return "denied"
  case .restricted: return "restricted"
  @unknown default: return "unknown"
  }
}

func micAuthString(_ s: AVAuthorizationStatus) -> String {
  switch s {
  case .notDetermined: return "notDetermined"
  case .authorized: return "authorized"
  case .denied: return "denied"
  case .restricted: return "restricted"
  @unknown default: return "unknown"
  }
}

let args = Array(CommandLine.arguments.dropFirst())
let defaultDictationLocale = "en-US"

if args.first == "status" {
  let localeId = args.dropFirst().first ?? defaultDictationLocale
  let supported = SFSpeechRecognizer.supportedLocales().contains(Locale(identifier: localeId))
  let rec = supported ? SFSpeechRecognizer(locale: Locale(identifier: localeId)) : nil
  emit([
    "event": "status",
    "localeSupported": supported,
    "available": (rec?.isAvailable ?? false),
    "onDeviceSupported": (rec?.supportsOnDeviceRecognition ?? false),
    "speechAuth": authString(SFSpeechRecognizer.authorizationStatus()),
    "micAuth": micAuthString(AVCaptureDevice.authorizationStatus(for: .audio)),
    "locale": localeId,
  ])
  exit(0)
}

if args.first == "transcribe-file" {
  guard args.count >= 2 else {
    emit(["event": "error", "code": "BAD_ARGS", "message": "transcribe-file requires a PCM audio file path"])
    exit(2)
  }
  let path = args[1]
  let localeId = args.count >= 3 ? args[2] : defaultDictationLocale
  SFSpeechRecognizer.requestAuthorization { auth in
    guard auth == .authorized else {
      emit(["event": "error", "code": "SPEECH_PERMISSION_DENIED", "message": "Speech recognition not authorized"])
      exit(3)
    }
    DispatchQueue.main.async {
      guard SFSpeechRecognizer.supportedLocales().contains(Locale(identifier: localeId)), let rec = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else {
        emit(["event": "error", "code": "UNSUPPORTED_LOCALE", "message": "Unsupported speech locale \(localeId)"])
        exit(5)
      }
      do {
        let url = URL(fileURLWithPath: path)
        let audioFile = try AVAudioFile(forReading: url)
        let processingFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: audioFile.fileFormat.sampleRate, channels: 1, interleaved: false)!
        guard let frameCapacity = AVAudioFrameCount(exactly: 4096), let pcmBuf = AVAudioPCMBuffer(pcmFormat: processingFormat, frameCapacity: frameCapacity) else { exit(6) }

        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if rec.supportsOnDeviceRecognition && !args.contains("--no-ondevice") {
          req.requiresOnDeviceRecognition = true
        }
        var finalText = ""
        var lastPartial = ""
        var completed = false
        let task = rec.recognitionTask(with: req) { result, error in
          DispatchQueue.main.async {
            if completed { return }
            if let r = result {
              lastPartial = r.bestTranscription.formattedString
              emit(["event": "partial", "text": lastPartial])
              if r.isFinal {
                completed = true
                finalText = lastPartial
                emit(["event": "file_result", "text": finalText, "segments": r.bestTranscription.segments.count])
                exit(0)
              }
            }
            if let e = error {
              completed = true
              emit(["event": "error", "code": "FILE_RECOGNITION_ERROR", "message": "\(e.localizedDescription)"])
              exit(4)
            }
          }
        }
        _ = task
        // Feed real PCM buffers in 4096-frame chunks with pacing then endAudio.
        while audioFile.framePosition < audioFile.length {
          pcmBuf.frameLength = 0
          let remaining = audioFile.length - audioFile.framePosition
          let toRead = AVAudioFrameCount(min(Int64(4096), remaining))
          if toRead == 0 { break }
          try audioFile.read(into: pcmBuf, frameCount: toRead)
          if pcmBuf.frameLength == 0 { break }
          if pcmBuf.format.channelCount == 1 {
            req.append(pcmBuf)
          } else if let converted = AVAudioPCMBuffer(pcmFormat: processingFormat, frameCapacity: pcmBuf.frameCapacity) {
            // Mono downmix if source is multichannel
            let converter = AVAudioConverter(from: pcmBuf.format, to: processingFormat)
            var err: NSError?
            let inBuf = pcmBuf
            converter?.convert(to: converted, error: &err) { _, status in
              status.pointee = .haveData
              return inBuf
            }
            if err == nil { req.append(converted) } else { req.append(pcmBuf) }
          }
          usleep(20000)
        }
        req.endAudio()
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) {
          if !completed {
            if !lastPartial.isEmpty {
              emit(["event": "file_result", "text": lastPartial, "segments": 1])
            } else {
              emit(["event": "error", "code": "FILE_TIMEOUT", "message": "Timed out waiting for speech recognition result"])
            }
            exit(0)
          }
        }
      } catch {
        emit(["event": "error", "code": "FILE_READ_ERROR", "message": "Could not read audio file: \(error.localizedDescription)"])
        exit(6)
      }
    }
  }
  RunLoop.main.run()
}

let continuousFlag = args.contains("--continuous") && (args.last == "1" || args.contains("true"))
let forceServerFlag = args.contains("--no-ondevice")
let localeArg: String? = {
  guard let i = args.firstIndex(of: "--locale"), i + 1 < args.count else { return nil }
  return args[i + 1]
}()
let useLocale = localeArg.flatMap { $0.isEmpty ? nil : $0 } ?? defaultDictationLocale

// Engine, requests and tasks are confined to main run loop (Apple canonical Speech + AVAudioEngine model).
var engine: AVAudioEngine? = nil
var recognitionRequest: SFSpeechAudioBufferRecognitionRequest? = nil
var recognitionTask: SFSpeechRecognitionTask? = nil
var recognizer: SFSpeechRecognizer? = nil
var continuous = continuousFlag
var stopping = false
var cancelled = false
var finished = false
var committedText = ""
var lastSegmentText = ""
var lastLevelEmit = Date.distantPast

func combinedText() -> String {
  let a = committedText.trimmingCharacters(in: .whitespacesAndNewlines)
  let b = lastSegmentText.trimmingCharacters(in: .whitespacesAndNewlines)
  if a.isEmpty { return b }
  if b.isEmpty { return a }
  return a + " " + b
}

func commitSegment() {
  let seg = lastSegmentText.trimmingCharacters(in: .whitespacesAndNewlines)
  if !seg.isEmpty {
    committedText = committedText.isEmpty ? seg : (committedText + " " + seg)
  }
  lastSegmentText = ""
}

func cleanupAudio() {
  if let eng = engine {
    if eng.isRunning { eng.stop() }
    eng.inputNode.removeTap(onBus: 0)
  }
  engine = nil
  recognitionRequest?.endAudio()
  recognitionRequest = nil
}

func finishSession(exitCode: Int32, event: String) {
  if finished { return }
  finished = true
  cleanupAudio()
  if event == "done" {
    emit(["event": "done", "text": combinedText()])
  } else if event == "cancelled" {
    emit(["event": "cancelled"])
  }
  exit(exitCode)
}

func handleTaskResult(result: SFSpeechRecognitionResult?, error: Error?) {

  if finished || cancelled { return }
  if let r = result {
    lastSegmentText = r.bestTranscription.formattedString
    emit(["event": "partial", "text": combinedText(), "segment": lastSegmentText])
    if r.isFinal {
      commitSegment()
      if continuous && !stopping {
        recognitionRequest = nil
        recognitionTask = nil
        startSegmentTask()
      } else {
        finishSession(exitCode: 0, event: "done")
      }
      return
    }
  }
  if let err = error as NSError? {
    if cancelled || finished { return }
    if stopping {
      commitSegment()
      finishSession(exitCode: 0, event: "done")
      return
    }
    let recoverable = err.domain == "kAFAssistantErrorDomain" || err.code == 1 || err.code == 203 || err.code == 209 || err.code == 1101 || err.code == 1110
    if continuous && !stopping && recoverable {
      commitSegment()
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
        if !stopping && !cancelled && !finished { startSegmentTask() }
      }
      return
    }
    emit(["event": "error", "code": "RECOGNITION_ERROR", "message": "\(err.localizedDescription) (\(err.domain) \(err.code))", "text": combinedText()])
    finishSession(exitCode: 4, event: "error")
  }
}

func startSegmentTask() {
  if stopping || cancelled || finished { return }
  guard let rec = recognizer else { return }

  // Fresh engine + tap per segment (cleanest buffer lifetime, Apple reference lifecycle).
  cleanupAudio()
  lastSegmentText = ""

  let req = SFSpeechAudioBufferRecognitionRequest()
  req.shouldReportPartialResults = true
  req.taskHint = continuous ? .dictation : .dictation
  if rec.supportsOnDeviceRecognition && !forceServerFlag {
    req.requiresOnDeviceRecognition = true
  }
  recognitionRequest = req

  let task = rec.recognitionTask(with: req) { result, error in
    DispatchQueue.main.async {
      handleTaskResult(result: result, error: error)
    }
  }
  recognitionTask = task

  let eng = AVAudioEngine()
  engine = eng
  let input = eng.inputNode
  let format = input.outputFormat(forBus: 0)
  guard format.sampleRate > 0 && format.channelCount > 0 else {
    emit(["event": "error", "code": "NO_AUDIO_INPUT", "message": "No active microphone input format is available."])
    finishSession(exitCode: 6, event: "error")
    return
  }
  input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
    // Append directly on the capture thread as recommended by Apple sample code.
    req.append(buffer)
    guard let ch = buffer.floatChannelData else { return }
    let frames = Int(buffer.frameLength)
    guard frames > 0 else { return }
    var sum: Float = 0
    let ptr = ch[0]
    for i in 0..<frames { let v = ptr[i]; sum += v * v }
    let rms = sqrt(Double(sum) / Double(frames))

    let level = min(1.0, max(0.0, (rms - 0.004) * 14))
    DispatchQueue.main.async {
      if Date().timeIntervalSince(lastLevelEmit) > 0.09 && !finished {
        lastLevelEmit = Date()
        emit(["event": "level", "level": level])
      }
    }
  }

  eng.prepare()
  do {
    try eng.start()
    emit(["event": "segment_started", "onDevice": req.requiresOnDeviceRecognition])
  } catch {
    emit(["event": "error", "code": "AUDIO_ENGINE_FAILED", "message": "Could not start microphone capture: \(error.localizedDescription)"])
    finishSession(exitCode: 6, event: "error")
  }
}

func beginSession(locale: String) {
  guard !finished && !cancelled && !stopping else { return }
  guard SFSpeechRecognizer.supportedLocales().contains(Locale(identifier: locale)), let rec = SFSpeechRecognizer(locale: Locale(identifier: locale)) else {
    emit(["event": "error", "code": "UNSUPPORTED_LOCALE", "message": "Speech recognition does not support locale \(locale) on this Mac."])
    finishSession(exitCode: 5, event: "error")
    return
  }
  recognizer = rec
  guard rec.isAvailable else {
    emit(["event": "error", "code": "RECOGNIZER_UNAVAILABLE", "message": "Apple Speech recognition is currently unavailable on this Mac."])
    finishSession(exitCode: 5, event: "error")
    return
  }
  emit(["event": "ready", "continuous": continuous, "locale": locale, "onDevice": (rec.supportsOnDeviceRecognition && !forceServerFlag)])
  startSegmentTask()

  DispatchQueue.main.asyncAfter(deadline: .now() + 300) {
    if !finished && !cancelled { stopGracefully() }
  }
}

func stopGracefully() {
  if stopping || finished || cancelled { return }
  stopping = true
  emit(["event": "stopping"])
  if let eng = engine {
    if eng.isRunning { eng.stop() }
    eng.inputNode.removeTap(onBus: 0)
  }
  recognitionRequest?.endAudio()
  DispatchQueue.main.asyncAfter(deadline: .now() + 3.5) {
    if !finished {
      if committedText.isEmpty { commitSegment() }
      finishSession(exitCode: 0, event: "done")
    }
  }
}

// Blocking POSIX stdin reader on dedicated thread.
DispatchQueue.global(qos: .userInitiated).async {
  let fd = FileHandle.standardInput.fileDescriptor
  let bufSize = 4096
  let ptr = UnsafeMutablePointer<UInt8>.allocate(capacity: bufSize)
  defer { ptr.deallocate() }
  var pending = ""
  while true {
    let n = read(fd, ptr, bufSize)
    if n < 0 {
      if errno == EINTR { continue }
      DispatchQueue.main.async { cancelSession() }
      break
    }
    if n == 0 {
      DispatchQueue.main.async { cancelSession() }
      break
    }
    let chunk = String(decoding: UnsafeBufferPointer(start: ptr, count: n), as: UTF8.self)
    do {
      pending.append(chunk)
      while let nl = pending.firstIndex(of: "\n") {
        let line = String(pending[..<nl]).trimmingCharacters(in: .whitespacesAndNewlines)
        pending.removeSubrange(...nl)
        if line.isEmpty { continue }
        var cmd: String? = nil
        if let d = line.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let c = obj["cmd"] as? String {
          cmd = c
        } else if line == "stop" || line == "cancel" {
          cmd = line
        }
        if let c = cmd {
          DispatchQueue.main.async {
            if c == "stop" { stopGracefully() }
            else if c == "cancel" { cancelSession() }
          }
        }
      }
    }
  }
}

func cancelSession() {
  if finished { return }
  cancelled = true
  recognitionTask?.cancel()
  finishSession(exitCode: 0, event: "cancelled")
}

SFSpeechRecognizer.requestAuthorization { status in
  DispatchQueue.main.async {
    emit(["event": "auth", "speechAuth": authString(status), "micAuth": micAuthString(AVCaptureDevice.authorizationStatus(for: .audio))])
    AVCaptureDevice.requestAccess(for: .audio) { micGranted in
      if status != .authorized {
        emit(["event": "error", "code": "SPEECH_PERMISSION_DENIED", "message": "Speech recognition permission was not granted (System Settings > Privacy & Security > Speech Recognition)."])
        exit(3)
      }
      if !micGranted {
        emit(["event": "error", "code": "MIC_PERMISSION_DENIED", "message": "Microphone permission was not granted (System Settings > Privacy & Security > Microphone)."])
        exit(3)
      }
      DispatchQueue.main.async {
        beginSession(locale: useLocale)
      }
    }
  }
}

RunLoop.main.run()
