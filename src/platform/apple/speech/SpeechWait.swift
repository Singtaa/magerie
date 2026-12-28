// SpeechWait.swift: waits for work that may never end, such as a download with no network. A slow one is waited
// for as long as it moves; one that stands still is left to go on by itself.
import Foundation

@available(macOS 26.0, *)
enum SpeechWait {
    struct Still: Error {}
    enum Step { case offline, getting }

    /// Gets what `here` looks for: with no network it says so at once and waits for one, however long; one that
    /// goes meanwhile is waited for again. False when it did not come though there was a network. Throws once
    /// `over`: nobody wants it any more.
    static func bring(offline: () -> Bool, over: () -> Bool, say: (Step) -> Void, here: () async -> Bool, get: () async -> Void) async throws -> Bool {
        while true {
            if offline() {
                say(.offline)
                while offline() {
                    if over() { throw CancellationError() }
                    try await Task.sleep(for: .milliseconds(100))
                }
            }
            if over() { throw CancellationError() }
            say(.getting)
            await get()
            if await here() { return true }
            if !offline() { return false }
        }
    }

    /// Ends when `work` does, with its error if it had one. Throws Still once `moved` has stayed the same for
    /// `limit` seconds (asked each time: it may depend on what the work says of itself), not counting the time the Mac slept: the work goes on, and nobody waits for it.
    static func follow(limit: () -> Double, moved: () -> Double, _ work: @escaping @Sendable () async throws -> Void) async throws {
        let end = End()
        Task {
            do {
                try await work()
                end.set(.success(()))
            } catch { end.set(.failure(error)) }
        }
        let clock = SuspendingClock()
        var last = moved()
        var since = clock.now
        while true {
            if let result = end.get() { return try result.get() }
            try await Task.sleep(for: .milliseconds(50))
            let now = moved()
            if now != last {
                last = now
                since = clock.now
            } else if since.duration(to: clock.now) >= .seconds(limit()), end.get() == nil { throw Still() }
        }
    }

    private final class End: @unchecked Sendable {
        private let lock = NSLock()
        private var result: Result<Void, Error>?
        func set(_ r: Result<Void, Error>) { lock.withLock { result = r } }
        func get() -> Result<Void, Error>? { lock.withLock { result } }
    }
}
