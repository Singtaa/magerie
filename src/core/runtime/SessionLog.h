#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

class IFileSystem;

// The session log (#1079): a launch whose stderr would otherwise go nowhere
// (a GUI process started from Explorer, a relaunch, a live session) writes
// its CRT and iostream output to <SessionRoot>/logs/<pid>.log. The platform
// opens it (Windows: WindowsTestLog.cpp); this is the folder and the prune.
namespace SessionLog {

// The newest runs kept, the new one included, and the most their logs keep.
constexpr size_t kKeep = 5;
constexpr uint64_t kMaxTotalBytes = 64ull << 20;

struct File {
    std::string name;
    int64_t modified = 0;   // any monotonic clock; only the order matters
    uint64_t size = 0;
};

// <SessionRoot>/logs. "" without a session root.
std::string Dir(IFileSystem& fs);

// "<pid>.log".
std::string FileName(unsigned long pid);

// The earlier runs' logs to delete before a new one opens: of the
// "<digits>.log" files, newest first, all past the first keep - 1, and any
// whose bytes would take the kept ones past maxTotalBytes. Any other name in
// the folder is never touched.
std::vector<std::string> ToPrune(std::vector<File> files, size_t keep = kKeep,
                                 uint64_t maxTotalBytes = kMaxTotalBytes);

} // namespace SessionLog

} // namespace magerie
