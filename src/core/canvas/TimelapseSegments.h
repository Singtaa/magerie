#pragma once

// TimelapseSegments: the folder of sealed timelapse segments (#766 P1-4,
// docs/archive/design/timelapse-segments-design.md).
//
// A recorder seals its log into segments of up to kSegmentBytes of patch
// bytes. A sealed segment is written here once, as an immutable file named
// by the SHA-256 of its bytes, and leaves RAM; the recorder keeps only an
// index (which segment, which offset, how long). Files are written to a
// temporary name, flushed and renamed (IFileSystem::WriteFileAtomic), so a
// file under its final name is always complete: a manifest can only name a
// segment after its file exists.
//
// One folder per window: each CanvasRegistry (one per App, so per window)
// owns one, and the app points it into that window's session instance dir
// so segments live exactly as long as the crash backups that name them.
// A process-wide folder sent a window's segments to the instance of
// whichever window opened last, where its recovery never looked. Without a
// session (tests, headless) it is <temp>/magerie-timelapse/<pid>, pruned
// for dead pids like the history spill; Shared() is that default, for a
// recorder no registry owns. Files are never deleted
// while the process runs: an autosave manifest may still name a segment a
// purge has dropped.
//
// Thread safety: Write and Read touch only the filesystem and are safe from
// a TaskQueue worker; SetFolder/Folder are guarded by a mutex. The folder
// itself is a ContentFolder (shared with the autosave's layer files, #778).

#include "canvas/ContentFolder.h"

#include <atomic>
#include <cstdint>
#include <string>
#include <vector>

namespace magerie {

class TimelapseSegments {
public:
    // Seal threshold: a recorder seals its tail once it holds this many
    // patch bytes. The tail rides inline in every manifest, so this bounds
    // what each save and each autosave writes beyond new segments: measured
    // at 32 MB, 4096^2 manifests ran 12-25 MB (400 ms per repeat save). At
    // 8 MB a 600 MB recording is ~75 segments, and every asset stays far
    // under the ~954 MiB ceiling.
    static constexpr uint32_t kDefaultSegmentBytes = 8u * 1024u * 1024u;

    TimelapseSegments() : _files("magerie-timelapse", ".tlseg"), _manifests("magerie-timelapse", ".tlman") {}
    // The default folder, for a recorder no CanvasRegistry owns.
    static TimelapseSegments& Shared();

    // "" restores the default folder. New segments go to the new folder;
    // segments already written stay where they are and are still found
    // (reads look in every folder this process has used, newest first).
    void SetFolder(const std::string& folder);
    std::string Folder();

    // Tests: lower the seal threshold so a small canvas seals; 0 restores
    // the default (resetSuiteGlobals does). Process-wide, every folder.
    static void SetSegmentBytes(uint32_t bytes);
    static uint32_t SegmentBytes() { return s_segmentBytes; }

    // Hash `bytes` and write them as segment <hash>, unless that file
    // exists already (same hash, same bytes). Returns the hex hash, "" on
    // failure. Safe on a worker.
    std::string Write(const std::vector<uint8_t>& bytes);
    // Write bytes whose SHA-256 the caller already has from a trusted
    // source (a document store hashes every asset it holds), skipping the
    // hash. False on failure. Safe on a worker.
    bool WriteNamed(const std::string& hash, const std::vector<uint8_t>& bytes);
    // Read a whole segment, or [offset, offset + length) of it. False when
    // the file is missing or short. Safe on a worker.
    bool Read(const std::string& hash, std::vector<uint8_t>& out);
    bool ReadRange(const std::string& hash, uint64_t offset, uint32_t length,
                   std::vector<uint8_t>& out);
    bool Has(const std::string& hash);
    // In the CURRENT folder only. An import must land there: an earlier
    // folder (a crashed session's, after recovery) may be deleted.
    bool HasInCurrent(const std::string& hash);
    // Where a NEW segment named `hash` goes (the current folder).
    std::string PathFor(const std::string& hash);
    // Where segment `hash` is: the current folder, else an earlier one;
    // "" when no folder has it.
    std::string Locate(const std::string& hash);

    // A parked recording's manifest, `<hash>.tlman` beside its segments:
    // an autosave archive names it instead of carrying its bytes (MBs, on
    // every backup). Same lifetime as the segments. Safe on a worker.
    bool WriteManifest(const std::string& hash, const std::vector<uint8_t>& bytes);
    bool HasManifestInCurrent(const std::string& hash);
    // From `folder`, any folder (a crashed instance's), checked against
    // `hash`. False when missing or damaged.
    bool ReadManifestIn(const std::string& folder, const std::string& hash, std::vector<uint8_t>& out) const;

    // Crash tests (golden path --crash, #766): runtime/CrashKillPoint.h, which
    // holds the whole list. This class's points: "segment-written" (a
    // segment file is in place, no manifest names it yet), "manifest-written"
    // (an autosave archive holds the new manifest, or its name, not yet
    // committed).
    static void KillPointForTests(const char* point);

    // Counters for tests and the storage readout.
    uint64_t FilesWritten() const { return _files.FilesWritten(); }

private:
    ContentFolder _files;
    ContentFolder _manifests;
    static std::atomic<uint32_t> s_segmentBytes;   // seeded from the environment
};

} // namespace magerie
