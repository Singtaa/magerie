#include "runtime/BoardNames.h"
#include "runtime/AgentRouter.h"
#include "runtime/AppDataDir.h"
#include "fs/FileSystem.h"

#include <algorithm>
#include <cctype>
#include <map>
#include <memory>
#include <mutex>
#include <set>

namespace magerie {
namespace BoardNames {

namespace {

struct Held {
    int number = 0;
    std::string name;
    std::unique_ptr<FileLock> lock;
};

struct State {
    std::mutex mutex;
    std::map<const void*, Held> claims;        // a board's claim
    std::map<const void*, std::string> names;  // every board's name now
};

State& S() {
    static State s;
    return s;
}

std::string Lower(std::string v) {
    std::transform(v.begin(), v.end(), v.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return v;
}

// The one-number-ever-for-good counter this replaced (13 Nov): its file goes.
void RemoveOldCounter(IFileSystem& fs, const std::string& agentDir) {
    const std::string old = fs.Join({agentDir, "board-counter"});
    if (fs.Exists(old)) fs.Delete(old);
}

} // namespace

std::string Claim(const void* board, const std::string& prefix) {
    State& s = S();
    std::lock_guard<std::mutex> guard(s.mutex);
    s.claims.erase(board);
    IFileSystem& fs = GetFileSystem();
    const std::string agentDir = AppData::AgentDir(fs);
    RemoveOldCounter(fs, agentDir);

    // Taken: this process's boards' names, then every live Magerie's windows.
    std::set<std::string> taken;
    for (const auto& [b, name] : s.names) {
        if (b != board) taken.insert(Lower(name));
    }
    for (const auto& [b, held] : s.claims) taken.insert(Lower(held.name));
    for (const AgentRouter::Instance& i : AgentRouter::ReadInstances(fs.Join({agentDir, "run"}))) {
        for (const AgentRouter::Window& w : i.windows) {
            if (!w.board.empty()) taken.insert(Lower(w.board));
        }
    }

    const std::string dir = fs.Join({agentDir, "board-names"});
    if (!fs.Exists(dir)) fs.Mkdir(dir);
    for (int n = 1;; n++) {
        const std::string name = prefix + " " + std::to_string(n);
        if (taken.count(Lower(name))) continue;
        // Held by another process (or not lockable: a full disk, a read-only
        // dir). Past a few hundred numbers the lock is not worth more than
        // the name: hand it out unclaimed rather than refuse a new window.
        auto lock = fs.TryLockFile(fs.Join({dir, std::to_string(n) + ".lock"}));
        if (!lock && n < 1000) continue;
        Held& held = s.claims[board];
        held.number = n;
        held.name = name;
        held.lock = std::move(lock);
        s.names[board] = name;
        return name;
    }
}

void NoteName(const void* board, const std::string& name) {
    State& s = S();
    std::lock_guard<std::mutex> guard(s.mutex);
    s.names[board] = name;
    auto it = s.claims.find(board);
    if (it != s.claims.end() && it->second.name != name) s.claims.erase(it);
}

void Forget(const void* board) {
    State& s = S();
    std::lock_guard<std::mutex> guard(s.mutex);
    s.claims.erase(board);
    s.names.erase(board);
}

std::vector<int> HeldForTests() {
    State& s = S();
    std::lock_guard<std::mutex> guard(s.mutex);
    std::vector<int> out;
    for (const auto& [b, held] : s.claims) out.push_back(held.number);
    std::sort(out.begin(), out.end());
    return out;
}

} // namespace BoardNames
} // namespace magerie
