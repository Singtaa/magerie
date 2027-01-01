#pragma once

// The proxy jobs of an engine: at most two run, the rest wait in the order
// they came. Opening a board starts a rebuild for every proxy it cannot find,
// and after a new recipe (ProxyCache.h) that is every one of them: twenty
// transcodes at once would take the whole machine. A waiting job is only its
// closures: no thread, no reader, no file.
//
// Main thread only. The Windows engine is the user.

#include <algorithm>
#include <cstdint>
#include <deque>
#include <functional>
#include <utility>

namespace magerie {

class ProxyQueue {
public:
    static constexpr int kAtOnce = 2;

    // `start` begins the job, now or once one ahead of it ends; the job calls
    // Ended when it is over. `dropped` is what Cancel hands back.
    void Add(uint64_t id, std::function<void()> start, std::function<void()> dropped) {
        _waiting.push_back({ id, std::move(start), std::move(dropped) });
        StartNext();
    }

    // Takes a job that still waits out of the line: it never starts, and its
    // `dropped` comes back for the caller to run. Null for one that started.
    std::function<void()> Cancel(uint64_t id) {
        const auto it = std::find_if(_waiting.begin(), _waiting.end(), [id](const Job& j) { return j.id == id; });
        if (it == _waiting.end()) return nullptr;
        std::function<void()> dropped = std::move(it->dropped);
        _waiting.erase(it);
        return dropped;
    }

    // A job that started is over.
    void Ended() {
        _running--;
        StartNext();
    }

    // The engine is going away: whoever waits never starts and is not told.
    void Clear() { _waiting.clear(); }

    int Waiting() const { return (int)_waiting.size(); }

private:
    struct Job {
        uint64_t id;
        std::function<void()> start;
        std::function<void()> dropped;
    };

    void StartNext() {
        while (_running < kAtOnce && !_waiting.empty()) {
            const std::function<void()> start = std::move(_waiting.front().start);
            _waiting.pop_front();
            _running++;
            start();
        }
    }

    std::deque<Job> _waiting;
    int _running = 0;
};

}  // namespace magerie
