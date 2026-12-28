// A microphone that is not one: what MagerieSpeech.swift uses of AVAudioEngine and AVCaptureDevice, over a wav, for
// prove-mic.sh, which builds the library with these names in place of Apple's. No device is opened and nothing is
// asked. Every step goes to the file STANDIN_MIC_LOG, with its time in ms since 1970.
//   STANDIN_MIC_WAV    what it hears, from the start each time it opens, round and round
//   STANDIN_MIC_GRANT  the person's yes: the ask waits until this file exists (unset: yes at once)
import AVFoundation
import Foundation

enum StandIn {
    static let env = ProcessInfo.processInfo.environment
    static let lock = NSLock()
    static func log(_ what: String) {
        guard let path = env["STANDIN_MIC_LOG"] else { return }
        lock.withLock {
            guard let f = fopen(path, "a") else { return }
            fputs("\(Int(Date().timeIntervalSince1970 * 1000)) \(what)\n", f)
            fclose(f)
        }
    }
    static func result(_ object: [String: Any]) {
        guard let kind = object["kind"] as? String, kind != "level" else { return }
        log("transcriber \(kind)")
    }
}

enum StandInDevice {
    static func authorizationStatus(for: AVMediaType) -> AVAuthorizationStatus {
        StandIn.env["STANDIN_MIC_GRANT"] == nil ? .authorized : .notDetermined
    }
    static func requestAccess(for: AVMediaType) async -> Bool {
        StandIn.log("mic asked")
        if let grant = StandIn.env["STANDIN_MIC_GRANT"] {
            while !FileManager.default.fileExists(atPath: grant) { try? await Task.sleep(nanoseconds: 20_000_000) }
        }
        StandIn.log("mic granted")
        return true
    }
}

final class StandInNode: @unchecked Sendable {
    let wav: AVAudioFile
    var tap: AVAudioNodeTapBlock?
    init() { wav = try! AVAudioFile(forReading: URL(fileURLWithPath: StandIn.env["STANDIN_MIC_WAV"]!)) }
    func outputFormat(forBus: Int) -> AVAudioFormat { wav.processingFormat }
    func installTap(onBus: Int, bufferSize: AVAudioFrameCount, format: AVAudioFormat?, block: @escaping AVAudioNodeTapBlock) {
        StandIn.lock.withLock { tap = block }
    }
    func removeTap(onBus: Int) { StandIn.lock.withLock { tap = nil } }
}

final class StandInEngine: @unchecked Sendable {
    let inputNode = StandInNode()
    private var timer: DispatchSourceTimer?
    private var sent = 0
    func prepare() {}
    func start() throws {
        StandIn.log("mic open")
        let wav = inputNode.wav
        let n = AVAudioFrameCount(wav.processingFormat.sampleRate / 10)
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "stand-in-mic"))
        timer.schedule(deadline: .now() + 0.1, repeating: 0.1)
        // Holds the engine as Core Audio does: one let go without a stop stays on.
        timer.setEventHandler { [self] in
            guard let buffer = AVAudioPCMBuffer(pcmFormat: wav.processingFormat, frameCapacity: n) else { return }
            if wav.length - wav.framePosition < AVAudioFramePosition(n) { wav.framePosition = 0 }
            try? wav.read(into: buffer, frameCount: n)
            sent += 1
            if sent % 10 == 0 { StandIn.log("mic on, \(sent / 10) s") }
            let tap = StandIn.lock.withLock { inputNode.tap }
            tap?(buffer, AVAudioTime(hostTime: mach_absolute_time() - AVAudioTime.hostTime(forSeconds: 0.1)))
        }
        self.timer = timer
        timer.resume()
    }
    func stop() {
        guard let timer else { return }
        timer.cancel()
        self.timer = nil
        StandIn.log("mic closed")
    }
}
