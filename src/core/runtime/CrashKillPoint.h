#pragma once

namespace magerie {

// Crash tests (golden path --crash): with MAGERIE_TIMELAPSE_KILL_AT=<point>
// and MAGERIE_TIMELAPSE_KILL_ARM=<file>, the first time the code reaches
// <point> while <file> exists, the process ends with SIGKILL
// (TerminateProcess on Windows), the way a crash or a power cut would: no
// cleanup, no crash dialog. The arm file lets the driver choose the moment.
// Unset: a no-op after one getenv. Safe from any thread.
//
// Points: "segment-written", "manifest-written" (timelapse, #766 P1-4);
// "layer-file-written" (a new layer file is in place, no archive names it
// yet), "rotation-json-deleted" (rotation deleted a backup's .json, not
// yet its .mage), "layer-file-swept" (the sweep deleted one file and has
// more to go) (#778); "save-manifest-written" (a document's manifest is
// written, its save not committed: BlobStoreBindings, #791).
void CrashKillPointForTests(const char* point);

} // namespace magerie
