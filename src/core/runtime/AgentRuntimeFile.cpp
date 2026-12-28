#include "runtime/AgentRuntimeFile.h"
#include "runtime/AgentRouter.h"
#include "runtime/AgentLog.h"
#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "runtime/AppDataDir.h"
#include "runtime/TestConfig.h"
#include "os/Process.h"

#include <algorithm>
#include <atomic>
#include <map>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <iterator>
#include <string>
#include <mutex>
#include <vector>
#include <variant>

namespace magerie {
namespace AgentRuntimeFile {

namespace {

struct State {
    std::mutex mutex;
    std::string dir;        // empty = disabled
    std::string path;       // this process's file, once written
    bool pruned = false;    // dead-pid sweep done for `dir`
    long long startedMs = 0;
    bool advertised = true; // SetAdvertised
    long long focusedMs = 0;  // 0 = no window of ours has gained focus yet
    // One per App (a window, or the headless board), by board.
    struct Board {
        std::string id;           // NoteBoard: "w1", "w2", ...
        int port = 0;             // NoteEndpoint: its server's port, 0 = off
        long long focusedMs = 0;  // when it last gained focus, 0 = never
        bool hasDocument = false; // NoteDocument has run
        std::string path;         // "" = untitled
        bool dirty = false;
        std::string name;         // NoteName: the board's name, the title bar pill
    };
    std::map<const void*, Board> boards;
    // A write that has not landed (#857), retried by Tick at retryAt.
    bool behind = false;
    std::string marker;     // our <pid>.info.pending, while it exists
    int failedAttempts = 0; // in a row: the backoff and the log
    mainloop::Clock::time_point retryAt{};
};

// Tick's fast path, read without the mutex: a write or a marker removal
// waits for its retry.
std::atomic<bool> g_retryDue{false};

// On Windows the write itself already waited out a holder for
// kHeldFileWaitMs (FileSystem.h, #866), so a write that failed met a longer
// hold: the retries start there and double, and a holder that never lets go
// costs one attempt every 10 s. Elsewhere a failure is not a holder (a full
// disk, a dir that could not be made), and the same schedule serves.
constexpr int kRetryFirstMs = kHeldFileWaitMs;
constexpr int kRetryMaxMs = 10000;

int BackoffMs(int failedAttempts) {
    int ms = kRetryFirstMs;
    for (int i = 1; i < failedAttempts && ms < kRetryMaxMs; ++i) ms *= 2;
    return (std::min)(ms, kRetryMaxMs);
}

// The pid a runtime file or its marker is named after; -1 for other names.
long PidOfName(const std::string& name) {
    for (const std::string suffix : {".info", ".info.pending"}) {
        if (name.size() <= suffix.size() || name.compare(name.size() - suffix.size(), suffix.size(), suffix) != 0) continue;
        const std::string digits = name.substr(0, name.size() - suffix.size());
        if (digits.empty()) return -1;
        for (char c : digits) {
            if (!std::isdigit(static_cast<unsigned char>(c))) return -1;
        }
        return std::strtol(digits.c_str(), nullptr, 10);
    }
    return -1;
}

long long NowMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

State& S() {
    static State s;
    return s;
}

// Removes this process's file on a normal exit (static destructors run on
// exit() on both platforms), and a headless instance's log with it. A crash
// leaves both; readers and the next launch's prune skip a dead pid's .info,
// and its .log stays for whoever looks into the crash.
struct ExitGuard {
    ~ExitGuard() {
        Remove();
        AgentLog::RemoveFile();
    }
};

void ArmExitGuard() {
    static ExitGuard guard;
    (void)guard;
}

// Caller holds the mutex.
void PruneDeadLocked(State& s) {
    if (s.pruned || s.dir.empty()) return;
    s.pruned = true;
    IFileSystem& fs = GetFileSystem();
    auto listed = fs.ReadDir(s.dir, ReadDirOptions{});
    if (!std::holds_alternative<std::vector<FileStats>>(listed)) return;
    const long self = os::CurrentProcessId();
    for (const FileStats& e : std::get<std::vector<FileStats>>(listed)) {
        const long pid = PidOfName(e.name);
        if (pid < 0 || os::IsProcessAlive(pid)) continue;
        fs.Delete(fs.Join({s.dir, e.name}));
    }
    // A marker of our pid that is not ours: a crashed process that had this
    // pid left it, and it would make our current file read as behind.
    const std::string inherited = fs.Join({s.dir, std::to_string(self) + ".info.pending"});
    if (s.marker.empty() && fs.Exists(inherited)) fs.Delete(inherited);
}

// Caller holds the mutex. A write of this process's file failed: log the
// attempt, leave the marker for readers, schedule Tick's retry.
void WriteFailedLocked(State& s, IFileSystem& fs, const std::string& path, const std::string& why) {
    s.behind = true;
    s.failedAttempts++;
    if (s.marker.empty()) {
        // A fresh name, so a reader holding the file cannot block it.
        const std::string marker = path + ".pending";
        if (std::holds_alternative<AtomicWriteOutcome>(fs.WriteFileAtomic(marker, "", 0600, /*exclusive*/ true))) {
            s.marker = marker;
        }
    }
    // A clean exit removes the marker, even when no write ever landed.
    ArmExitGuard();
    const int delayMs = BackoffMs(s.failedAttempts);
    s.retryAt = mainloop::Clock::now() + std::chrono::milliseconds(delayMs);
    g_retryDue.store(true);
    fprintf(stderr, "[runtime-file] could not write %s (attempt %d): %s; retrying in %d ms%s\n",
            path.c_str(), s.failedAttempts, why.c_str(), delayMs,
            s.marker.empty() ? " (no .pending marker either)" : "");
}

// Caller holds the mutex. The file is current, so the marker goes; a removal
// that fails is retried like a write, or readers would take a current file
// for a stale one.
void DropMarkerLocked(State& s, IFileSystem& fs) {
    if (!s.marker.empty()) {
        auto gone = fs.Delete(s.marker);
        if (std::holds_alternative<FSError>(gone) && std::get<FSError>(gone).code != FSErrorCode::NotFound) {
            s.failedAttempts++;
            const int delayMs = BackoffMs(s.failedAttempts);
            s.retryAt = mainloop::Clock::now() + std::chrono::milliseconds(delayMs);
            g_retryDue.store(true);
            fprintf(stderr, "[runtime-file] could not remove %s (attempt %d): %s; retrying in %d ms\n",
                    s.marker.c_str(), s.failedAttempts, std::get<FSError>(gone).message.c_str(), delayMs);
            return;
        }
        s.marker.clear();
    }
    s.failedAttempts = 0;
    g_retryDue.store(false);
}

// Caller holds the mutex. Publishing stops (a clean exit, or a test turning
// it off): this process's file and marker go, and no retry is left.
void ForgetLocked(State& s) {
    IFileSystem& fs = GetFileSystem();
    if (!s.path.empty()) fs.Delete(s.path);
    if (!s.marker.empty()) fs.Delete(s.marker);
    s.path.clear();
    s.marker.clear();
    s.behind = false;
    s.failedAttempts = 0;
    g_retryDue.store(false);
}

// Caller holds the mutex. Writes the current state; a failure leaves it to
// Tick's retry, which writes whatever the state is by then.
// A board name in a window= line: spaces, '%' and control bytes as %XX, so
// the line stays one line of space-separated fields (AgentRouter unescapes).
std::string EscapeField(const std::string& v) {
    static const char* hex = "0123456789ABCDEF";
    std::string out;
    for (unsigned char c : v) {
        if (c <= 0x20 || c == '%' || c == 0x7f) {
            out += '%';
            out += hex[c >> 4];
            out += hex[c & 15];
        } else {
            out += static_cast<char>(c);
        }
    }
    return out;
}

void WriteLocked(State& s) {
    if (s.dir.empty()) return;
    IFileSystem& fs = GetFileSystem();
    const std::string path = fs.Join({s.dir, std::to_string(os::CurrentProcessId()) + ".info"});
    // ~/.magerie and its run/ both owner-only (M2).
    fs.EnsurePrivateDir(fs.Dirname(s.dir));
    if (auto made = fs.EnsurePrivateDir(s.dir); std::holds_alternative<FSError>(made)) {
        WriteFailedLocked(s, fs, path, std::get<FSError>(made).message);
        return;
    }
    PruneDeadLocked(s);

    if (s.startedMs == 0) s.startedMs = NowMs();
    // The top-level port is the bound window focused last (older CLIs read
    // only it); every window has its own line below.
    const State::Board* lead = nullptr;
    for (const auto& [key, b] : s.boards) {
        if (b.port > 0 && (!lead || b.focusedMs > lead->focusedMs)) lead = &b;
    }
    const bool bound = lead != nullptr;
    const int port = bound ? lead->port : 0;
    const bool on = bound && s.advertised;
    std::string body;
    body += "pid=" + std::to_string(os::CurrentProcessId()) + "\n";
    // Which product this is (item 24). The CLI and the MCP instance info
    // print it.
    body += "app=Magerie\n";
    // A headless instance says so, and carries the name it was started with
    // (`magerie start --name`): the CLI never hands a person's bare call to an
    // agent's headless board, and `-i <name>` picks one (docs/design/headless.md).
    if (g_testConfig.HeadlessApp()) body += "kind=headless\n";
    if (!g_testConfig.instanceName.empty()) body += "name=" + g_testConfig.instanceName + "\n";
    // The agent session that started it (`magerie start` passes its session
    // key in MAGERIE_INSTANCE_OWNER), so `magerie list` marks it "yours" for
    // that session; `magerie start --window` too, and says so with
    // agent=window. One line: anything past a line break is dropped.
    if (g_testConfig.AgentWindow()) body += "agent=window\n";
    if (g_testConfig.HeadlessApp() || g_testConfig.AgentWindow()) {
        if (const char* owner = std::getenv("MAGERIE_INSTANCE_OWNER"); owner && *owner) {
            std::string o = owner;
            o = o.substr(0, o.find_first_of("\r\n"));
            if (!o.empty()) body += "owner=" + o + "\n";
        }
    }
#ifdef MAGERIE_VERSION
    body += std::string("version=") + MAGERIE_VERSION + "\n";
#endif
    body += "started=" + std::to_string(s.startedMs) + "\n";
    if (s.focusedMs > 0) body += "focused=" + std::to_string(s.focusedMs) + "\n";
    body += std::string("server=") + (on ? "on" : "off") + "\n";
    // Bound but not advertised (A0): the app's own Terminal-node shells still
    // reach it with their spawn-time URL and shell token. Neither is written
    // here; the CLI in such a shell only needs to know it is not "off".
    if (bound && !s.advertised) body += "shells=on\n";
    if (on) {
        body += "port=" + std::to_string(port) + "\n";
        // An address, never `localhost` (H1): mirrors MCP_LOOPBACK_HOST.
        body += "url=http://127.0.0.1:" + std::to_string(port) + "/mcp\n";
    }
    const std::string res = fs.BundleResourceDir();
    if (!res.empty()) body += "bin=" + fs.Join({res, "bin"}) + "\n";
    // A headless instance's log goes beside its file, opened on the first
    // write (the directory exists by now): `magerie logs` reads it.
    if (g_testConfig.HeadlessApp() && AgentLog::FilePath().empty()) {
        AgentLog::OpenFile(fs.Join({s.dir, std::to_string(os::CurrentProcessId()) + ".log"}));
    }
    if (const std::string log = AgentLog::FilePath(); !log.empty()) body += "log=" + log + "\n";
    std::vector<const State::Board*> withDocument;
    for (const auto& [key, b] : s.boards) {
        if (b.hasDocument) withDocument.push_back(&b);
    }
    if (withDocument.size() == 1) {
        const State::Board& d = *withDocument.front();
        body += "document=" + (d.path.empty() ? std::string("untitled") : d.path) + "\n";
        body += std::string("dirty=") + (d.dirty ? "yes" : "no") + "\n";
    } else if (withDocument.size() > 1) {
        size_t dirty = 0;
        for (const State::Board* d : withDocument) dirty += d->dirty ? 1 : 0;
        body += "documents=" + std::to_string(withDocument.size()) + "\n";
        body += "dirty=" + std::to_string(dirty) + "\n";
    }
    // Every window, in id order ("w2" before "w10"): a port that is not
    // advertised (A0) is written as 0, as the top-level url is left out.
    std::vector<const State::Board*> windows;
    for (const auto& [key, b] : s.boards) {
        if (!b.id.empty()) windows.push_back(&b);
    }
    std::sort(windows.begin(), windows.end(), [](const State::Board* a, const State::Board* b) {
        return a->id.size() != b->id.size() ? a->id.size() < b->id.size() : a->id < b->id;
    });
    for (const State::Board* w : windows) {
        body += "window=" + w->id;
        body += " port=" + std::to_string(s.advertised ? w->port : 0);
        body += " focused=" + std::to_string(w->focusedMs);
        body += std::string(" dirty=") + (w->dirty ? "yes" : "no");
        if (!w->name.empty()) body += " board=" + EscapeField(w->name);
        body += " document=" + (w->path.empty() ? std::string("untitled") : w->path) + "\n";
    }

    auto wrote = fs.WriteFileAtomic(path, body, 0600, false);
    if (std::holds_alternative<FSError>(wrote)) {
        WriteFailedLocked(s, fs, path, std::get<FSError>(wrote).message);
        return;
    }
    s.path = path;
    ArmExitGuard();
    if (s.behind) {
        fprintf(stderr, "[runtime-file] wrote %s after %d failed attempt(s)\n", path.c_str(), s.failedAttempts);
        s.behind = false;
    }
    DropMarkerLocked(s, fs);
}

// Caller holds the mutex. Re-publishes a file already published (or due):
// a board's change never turns publishing on (disabled under --test, before
// EnableDefault).
void RepublishLocked(State& s) {
    if (!s.path.empty() || s.behind) WriteLocked(s);
}

} // namespace

static std::string RuntimeDirectory() {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    return s.dir;
}

long FindOtherInstanceOnPort(int port) {
    if (port <= 0) return 0;
    const auto dir = RuntimeDirectory();
    if (dir.empty()) return 0;
    // The CLI's own reading of the runtime files (AgentRouter): a live Magerie
    // of this user whose server is on, with any window on that port.
    const long self = os::CurrentProcessId();
    for (const AgentRouter::Instance& i : AgentRouter::ReadInstances(dir)) {
        if (i.pid == self || !i.serverOn) continue;
        for (const AgentRouter::Window& w : i.windows) {
            if (w.port == port) return i.pid;
        }
    }
    return 0;
}

long FindOtherInstanceWithDocument(const std::string& path) {
    const auto dir = RuntimeDirectory();
    if (dir.empty() || path.empty()) return 0;
    const auto file = OsFsPath(path);
    const long self = os::CurrentProcessId();
    for (const AgentRouter::Instance& i : AgentRouter::ReadInstances(dir)) {
        if (i.pid == self || i.behind) continue;
        for (const AgentRouter::Window& w : i.windows) {
            if (w.document.empty() || w.document == "untitled") continue;
            std::error_code ec;
            if (std::filesystem::equivalent(file, OsFsPath(w.document), ec) && !ec) return i.pid;
        }
    }
    return 0;
}

std::vector<long> OtherHeadlessWithUnsaved() {
    std::vector<long> pids;
    const auto dir = RuntimeDirectory();
    if (dir.empty()) return pids;
    const long self = os::CurrentProcessId();
    for (const AgentRouter::Instance& i : AgentRouter::ReadInstances(dir)) {
        if (i.pid == self || i.kind != "headless") continue;
        for (const AgentRouter::Window& w : i.windows) {
            if (!w.dirty) continue;
            pids.push_back(i.pid);
            break;
        }
    }
    return pids;
}

void NoteBoard(const void* board, const std::string& windowId) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    State::Board& b = s.boards[board];
    if (b.id == windowId) return;
    b.id = windowId;
    RepublishLocked(s);
}

void NoteEndpoint(const void* board, int port) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    State::Board& b = s.boards[board];
    b.port = port > 0 ? port : 0;
    // A server start or stop publishes even the first time (the file then
    // says the server state), unless publishing is disabled.
    WriteLocked(s);
}

void SetAdvertised(bool advertised) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (s.advertised == advertised) return;
    s.advertised = advertised;
    WriteLocked(s);
}

void NoteFocusedAtForTests(long long ms, const void* board) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    s.focusedMs = ms;
    if (board) s.boards[board].focusedMs = ms;
    // A shell-only instance (A0) still reads server=off + shells=on.
    RepublishLocked(s);
}

void NoteFocused(const void* board) {
    NoteFocusedAtForTests(NowMs(), board);
}

void NoteDocument(const void* board, const std::string& path, bool dirty) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    State::Board& b = s.boards[board];
    if (b.hasDocument && b.path == path && b.dirty == dirty) return;
    b.hasDocument = true;
    b.path = path;
    b.dirty = dirty;
    RepublishLocked(s);
}

void NoteName(const void* board, const std::string& name) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    State::Board& b = s.boards[board];
    if (b.name == name) return;
    b.name = name;
    RepublishLocked(s);
}

void ForgetBoard(const void* board) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (s.boards.erase(board) == 0) return;
    RepublishLocked(s);
}

void Remove() {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    ForgetLocked(s);
}

void Tick() {
    if (!g_retryDue.load(std::memory_order_relaxed)) return;
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (mainloop::Clock::now() < s.retryAt) return;
    if (s.dir.empty()) {
        ForgetLocked(s);
        return;
    }
    // The state as it is now, which a newer publish may have moved on.
    if (s.behind) {
        WriteLocked(s);
        return;
    }
    DropMarkerLocked(s, GetFileSystem());
}

std::optional<mainloop::Clock::time_point> Deadline() {
    if (!g_retryDue.load(std::memory_order_relaxed)) return std::nullopt;
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    return s.retryAt;
}

void EnableDefault() {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (!s.dir.empty()) return;
    IFileSystem& fs = GetFileSystem();
    s.dir = fs.Join({AppData::AgentDir(fs), "run"});
    s.pruned = false;
    WriteLocked(s);
}

void SetDirForTests(const std::string& dir) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    ForgetLocked(s);
    s.dir = dir;
    s.pruned = false;
    if (!dir.empty()) WriteLocked(s);
}

} // namespace AgentRuntimeFile
} // namespace magerie
