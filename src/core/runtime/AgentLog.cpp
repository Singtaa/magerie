#include "runtime/AgentLog.h"

#include "os/StderrTee.h"

#include <atomic>
#include <chrono>
#include <cstddef>
#include <cstdio>
#include <deque>
#include <mutex>

namespace magerie::AgentLog {

namespace {

struct State {
    std::mutex mutex;
    std::deque<Line> ring;
    uint64_t nextSeq = 1;
    std::string partial;     // stderr bytes after the last '\n'
    FILE* file = nullptr;
    std::string path;
    size_t fileBytes = 0;
};

// Leaked on purpose: the tee's detached thread may append while statics are
// being destroyed at exit.
State& S() {
    static State* state = new State();
    return *state;
}

int64_t NowMs() {
    using namespace std::chrono;
    return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

void WriteFileLocked(State& s, const Line& line) {
    if (!s.file) return;
    // UTC time of day, worked out here: no platform time call in the core.
    const int64_t dayMs = line.unixMs % 86400000;
    char stamp[32];
    std::snprintf(stamp, sizeof stamp, "%02d:%02d:%02d.%03dZ", static_cast<int>(dayMs / 3600000),
                  static_cast<int>(dayMs / 60000 % 60), static_cast<int>(dayMs / 1000 % 60), static_cast<int>(dayMs % 1000));
    const int n = std::fprintf(s.file, "%s %s %s\n", stamp, KindName(line.kind), line.text.c_str());
    std::fflush(s.file);
    if (n > 0) s.fileBytes += static_cast<size_t>(n);
    if (s.fileBytes < kFileRotateBytes) return;
    std::fclose(s.file);
    std::rename(s.path.c_str(), (s.path + ".1").c_str());
    s.file = std::fopen(s.path.c_str(), "w");
    s.fileBytes = 0;
}

void PushLocked(State& s, Kind kind, std::string_view text) {
    Line line;
    line.seq = s.nextSeq++;
    line.unixMs = NowMs();
    line.kind = kind;
    if (text.size() > kLineMaxBytes) {
        line.text.assign(text.substr(0, kLineMaxBytes));
        line.text += "...";
    } else {
        line.text.assign(text);
    }
    WriteFileLocked(s, line);
    s.ring.push_back(std::move(line));
    while (s.ring.size() > kCapacity) s.ring.pop_front();
}

void AppendLocked(State& s, Kind kind, std::string_view text) {
    size_t start = 0;
    while (start <= text.size()) {
        const size_t end = text.find('\n', start);
        if (end == std::string_view::npos) {
            if (start < text.size()) PushLocked(s, kind, text.substr(start));
            return;
        }
        PushLocked(s, kind, text.substr(start, end - start));
        start = end + 1;
    }
}

void OnStderrBytes(const char* bytes, size_t length) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    s.partial.append(bytes, length);
    size_t start = 0;
    for (size_t nl = s.partial.find('\n'); nl != std::string::npos; nl = s.partial.find('\n', start)) {
        PushLocked(s, Kind::Stderr, std::string_view(s.partial).substr(start, nl - start));
        start = nl + 1;
    }
    s.partial.erase(0, start);
    // A line that never ends still reaches the ring, cut.
    if (s.partial.size() > kLineMaxBytes) {
        PushLocked(s, Kind::Stderr, s.partial);
        s.partial.clear();
    }
}

} // namespace

const char* KindName(Kind kind) {
    switch (kind) {
        case Kind::Stderr: return "stderr";
        case Kind::Console: return "console";
        case Kind::Tool: return "tool";
        case Kind::Dialog: return "dialog";
    }
    return "stderr";
}

bool KindFromName(std::string_view name, Kind& kind) {
    for (Kind k : {Kind::Stderr, Kind::Console, Kind::Tool, Kind::Dialog}) {
        if (name == KindName(k)) { kind = k; return true; }
    }
    return false;
}

std::atomic<bool> g_teed{false};

void Start() {
    if (os::StartStderrTee(OnStderrBytes)) g_teed = true;
}

bool StderrTeed() {
    return g_teed.load();
}

bool OpenFile(const std::string& path) {
    State& s = S();
    {
        std::lock_guard<std::mutex> lock(s.mutex);
        if (s.file) return true;
        s.file = std::fopen(path.c_str(), "w");
        if (!s.file) return false;
        s.path = path;
        s.fileBytes = 0;
        // What the ring holds already (the start-up) opens the file.
        for (const Line& line : s.ring) WriteFileLocked(s, line);
    }
    os::QuietStdio();
    return true;
}

std::string FilePath() {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    return s.path;
}

void RemoveFile() {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    if (!s.file) return;
    std::fclose(s.file);
    s.file = nullptr;
    std::remove(s.path.c_str());
    std::remove((s.path + ".1").c_str());
    s.path.clear();
}

void Append(Kind kind, std::string_view text) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    AppendLocked(s, kind, text);
}

void Console(std::string_view line, bool toStderr) {
    Append(Kind::Console, line);
    if (os::StdioQuiet()) return;
    std::string out(line);
    out += '\n';
    if (toStderr) {
        os::WriteOriginalStderr(out.data(), out.size());
    } else {
        std::fwrite(out.data(), 1, out.size(), stdout);
        std::fflush(stdout);
    }
}

ReadResult Read(uint64_t since, size_t max, unsigned kinds) {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    ReadResult r;
    r.next = s.nextSeq;
    if (max == 0 || s.ring.empty()) return r;
    const uint64_t oldest = s.ring.front().seq;
    if (since != 0 && since < oldest) r.dropped = oldest - since;
    const uint64_t from = since > oldest ? since : oldest;
    for (size_t i = static_cast<size_t>(from - oldest); i < s.ring.size(); i++) {
        if (kinds & KindBit(s.ring[i].kind)) r.lines.push_back(s.ring[i]);
    }
    // Too many: the newest `max`.
    if (r.lines.size() > max) r.lines.erase(r.lines.begin(), r.lines.end() - static_cast<std::ptrdiff_t>(max));
    return r;
}

uint64_t NextSeq() {
    State& s = S();
    std::lock_guard<std::mutex> lock(s.mutex);
    return s.nextSeq;
}

} // namespace magerie::AgentLog
