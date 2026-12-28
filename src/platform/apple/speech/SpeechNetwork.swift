// SpeechNetwork.swift: whether this Mac has a network at all, asked before Apple's speech model is. Without one
// Apple's download neither fails nor says anything for minutes.
import Foundation
import Network

@available(macOS 26.0, *)
final class SpeechNetwork: @unchecked Sendable {
    private let lock = NSLock()
    private var status: NWPath.Status?
    private let monitor = NWPathMonitor()

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            lock.withLock { self.status = path.status }
        }
        monitor.start(queue: DispatchQueue(label: "com.magerie.speech.network"))
    }

    deinit { monitor.cancel() }

    /// macOS says so within a few ms; not knowing is no reason to say there is none.
    func known() async {
        for _ in 0..<50 where lock.withLock({ status }) == nil { try? await Task.sleep(for: .milliseconds(20)) }
    }

    /// No network at all. One that is there and leads nowhere counts as there.
    var offline: Bool { lock.withLock { status } == .unsatisfied }
}
