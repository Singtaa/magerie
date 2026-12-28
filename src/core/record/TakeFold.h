#pragma once

// A punch-in's recording folded into its take (docs/design/record-mode.md
// section 9, "Writing a punch-in"). The recording is written as a take of its
// own in the support folder, like any take: its board the replay's at the
// press, its rows its own from 0. At Stop (and when a launch recovers it)
// it goes into the take beside the board as one more recording, by one
// atomic replace: the take is cloned beside itself, the clone gains the
// recording (a format 2 take upgraded first), and the clone is renamed over
// the take, so a sync folder or a crash sees the old file or the new, never
// half. No row of an older recording is rewritten.
//
// The take must still be the file the press saw (TakeFileIdentity): one that
// changed meanwhile, or a fold that fails, leaves the take as it was, and
// the recording is saved on its own beside it.

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace magerie {

class FileLock;

struct PunchIn {
    std::string take;      // the take it goes into
    int64_t parent = 1;    // the recording it was punched into
    double atMs = 0;       // where in the parent's own time it starts
    std::string identity;  // TakeFileIdentity at the press
};

// The take file as the press saw it: its SQLite change counter, size and
// modification time. "" when it cannot be read.
std::string TakeFileIdentity(const std::string& path);

// The lock one punch-in into `take` holds while it records (one at a time a
// take), in the support folder `folder`, not beside the take, which a sync
// folder would copy.
std::string PunchLockPath(const std::string& folder, const std::string& take);

// A replay's hold on its take: a lock of its own in the support folder
// `folder`, for as long as the object lives or the process does. Several
// windows and instances may each have one. Null when it cannot be made.
std::unique_ptr<FileLock> HoldTakeOpen(const std::string& folder, const std::string& take);
// Whether any window, of this instance or another, holds `take` so. True when
// the folder cannot be read.
bool TakeHeldOpen(const std::string& folder, const std::string& take);

struct FoldOutcome {
    bool folded = false;
    // The new recording's id in the take; on its own, the one it would have
    // been.
    int64_t recording = 0;
    // Not folded: why, in words, and the name to save it as on its own
    // ("<take> recording", a number follows).
    std::string why;
    std::string ownStem;
};

// `recordingPath` (a finished take) into `punch.take`. Folded, the take holds
// it and `recordingPath` is left for the caller to delete.
FoldOutcome FoldRecording(const std::string& recordingPath, const PunchIn& punch);

// A switch (which recording plays from a point): take_edits rows, each a
// JSON object ({"recording": n, "use": bool}), into the take by the same
// clone, change and replace, while the take is the file `identity` names
// (TakeFileIdentity). "" when done; else why, and the take is as it was.
std::string AddTakeEdits(const std::string& take, const std::string& identity, const std::vector<std::string>& rows);

namespace testing {
// The next fold fails after its copy is made, as on a full disk.
void FailNextFold();
}  // namespace testing

}  // namespace magerie
