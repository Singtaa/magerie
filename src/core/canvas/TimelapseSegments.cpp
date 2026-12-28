#include "canvas/TimelapseSegments.h"

#include "runtime/CrashKillPoint.h"

#include "storage/Sha256.h"

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <system_error>
#include <variant>

namespace magerie {

TimelapseSegments& TimelapseSegments::Shared() {
    static TimelapseSegments instance;
    return instance;
}

// Crash tests: a seal size from the environment, so a short real session
// seals several segments (golden path --crash). Process-wide, so every
// window's folder seals at it.
static uint32_t InitialSegmentBytes() {
    if (const char* v = std::getenv("MAGERIE_TIMELAPSE_SEGMENT_BYTES")) {
        const long n = std::atol(v);
        if (n > 0 && n < 4294967295L) return static_cast<uint32_t>(n);
    }
    return TimelapseSegments::kDefaultSegmentBytes;
}

std::atomic<uint32_t> TimelapseSegments::s_segmentBytes{InitialSegmentBytes()};

void TimelapseSegments::KillPointForTests(const char* point) {
    CrashKillPointForTests(point);
}

void TimelapseSegments::SetFolder(const std::string& folder) {
    _files.SetFolder(folder);
    _manifests.SetFolder(folder);
}
std::string TimelapseSegments::Folder() { return _files.Folder(); }

void TimelapseSegments::SetSegmentBytes(uint32_t bytes) {
    s_segmentBytes = bytes == 0 ? kDefaultSegmentBytes : bytes;
}

std::string TimelapseSegments::PathFor(const std::string& hash) { return _files.PathFor(hash); }

std::string TimelapseSegments::Write(const std::vector<uint8_t>& bytes) {
    if (bytes.empty()) return "";
    const std::string hash = Sha256::Compute(bytes);
    return WriteNamed(hash, bytes) ? hash : "";
}

bool TimelapseSegments::WriteNamed(const std::string& hash, const std::vector<uint8_t>& bytes) {
    const ContentFolder::WriteOutcome wrote = _files.WriteNamed(hash, bytes);
    if (wrote == ContentFolder::WriteOutcome::Written) KillPointForTests("segment-written");
    return wrote != ContentFolder::WriteOutcome::Failed;
}

std::string TimelapseSegments::Locate(const std::string& hash) { return _files.Locate(hash); }

bool TimelapseSegments::Read(const std::string& hash, std::vector<uint8_t>& out) {
    return _files.Read(hash, out);
}

bool TimelapseSegments::ReadRange(const std::string& hash, uint64_t offset, uint32_t length,
                                  std::vector<uint8_t>& out) {
    return _files.ReadRange(hash, offset, length, out);
}

bool TimelapseSegments::Has(const std::string& hash) { return _files.Has(hash); }
bool TimelapseSegments::HasInCurrent(const std::string& hash) { return _files.HasInCurrent(hash); }

bool TimelapseSegments::WriteManifest(const std::string& hash, const std::vector<uint8_t>& bytes) {
    return _manifests.WriteNamed(hash, bytes) != ContentFolder::WriteOutcome::Failed;
}

bool TimelapseSegments::HasManifestInCurrent(const std::string& hash) { return _manifests.HasInCurrent(hash); }

bool TimelapseSegments::ReadManifestIn(const std::string& folder, const std::string& hash,
                                       std::vector<uint8_t>& out) const {
    return ContentFolder::IsHash(hash) && _manifests.ReadIn(folder, hash, out) && Sha256::Compute(out) == hash;
}

} // namespace magerie
