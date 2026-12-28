#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

namespace magerie {

// The instance's recent log: one ring of lines per process, so an agent can
// ask what happened (`logs`, `magerie logs [-f]`; headless slice 2). Four
// kinds:
//
//   stderr   everything written to fd 2 (os/StderrTee.h: native fprintf,
//            the C++ runtime, libraries), one entry per line
//   console  the JS console (log, info, warn, error)
//   tool     an agent's tool call: its name, outcome and time
//   dialog   a dialog: suppressed (headless, --test) and how it was answered,
//            or shown to the person and what they chose
//
// Every instance keeps the ring; a headless one also writes each line to
// ~/.magerie/run/<pid>.log (named by `log=` in its runtime file), one
// "HH:MM:SS.mmmZ kind text" line each (UTC), which rotates to <pid>.log.1
// past kFileRotateBytes and goes on a clean exit.
// Thread-safe. Nothing here writes to stderr: it would be read back in.
namespace AgentLog {

enum class Kind { Stderr, Console, Tool, Dialog };

// The ring keeps the newest kCapacity lines, each cut at kLineMaxBytes.
constexpr size_t kCapacity = 2000;
constexpr size_t kLineMaxBytes = 1024;
constexpr size_t kFileRotateBytes = 8u * 1024u * 1024u;

struct Line {
    uint64_t seq = 0;      // 1, 2, 3, ... for the life of the process
    int64_t unixMs = 0;
    Kind kind = Kind::Stderr;
    std::string text;
};

struct ReadResult {
    std::vector<Line> lines;
    uint64_t next = 1;      // the seq to ask for next time
    uint64_t dropped = 0;   // lines asked for that the ring has already let go
};

const char* KindName(Kind kind);
bool KindFromName(std::string_view name, Kind& kind);

// Tee stderr into the ring (idempotent). Called once at launch.
void Start();
// Whether stderr reaches the ring (false where the platform has no tee).
bool StderrTeed();

// A headless instance: write each line to `path` from now on, and stop
// echoing to the launcher's stderr and stdout (os::QuietStdio). True when
// the file opened.
bool OpenFile(const std::string& path);
std::string FilePath();
// A clean exit: close and delete the file (and its .1).
void RemoveFile();

// One line per '\n' in `text` (a trailing newline adds none).
void Append(Kind kind, std::string_view text);

// A JS console line: into the ring, and echoed as before (stdout for log
// and info, the original stderr for warn and error) unless quiet.
void Console(std::string_view line, bool toStderr);

// A set of kinds for Read: KindBit(a) | KindBit(b).
constexpr unsigned KindBit(Kind kind) { return 1u << static_cast<unsigned>(kind); }
constexpr unsigned kAllKinds = 0xFu;

// Lines of `kinds` with seq >= `since`, oldest first, at most `max` (the
// newest ones when there are more). `since` 0 reads the newest `max`.
ReadResult Read(uint64_t since, size_t max, unsigned kinds = kAllKinds);

// The seq the next line will get.
uint64_t NextSeq();

} // namespace AgentLog

} // namespace magerie
