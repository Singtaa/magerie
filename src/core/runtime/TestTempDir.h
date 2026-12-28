#pragma once

#include <string>

namespace magerie {

// The temp dir a --test process hands to JS as magerie.fs.tempDir (#697):
// <platform temp dir>/magerie-test-<pid>, created on first use.
//
// Tests build scratch paths as join(tempDir, "<name>-" + Date.now()), and the
// suite runs several test binaries at once (test.sh shards, a second checkout,
// an agent's rerun). Two processes in the same millisecond picked the same
// file and one failed with "EXPORT FAILED" / "no video track". A per-process
// dir makes every such path unique per process without touching the ~70 test
// files that build one.
//
// Folders left by a dead process (a crash, a killed run) are pruned the next
// time a test process creates its own (ProcessCacheDir::PruneDead); a live process's folder is never
// touched, and nothing is deleted at exit, so a failed run's files stay for
// inspection until the next run.
namespace TestTempDir {

// The per-process dir, created (and dead siblings pruned) on the first call.
// Falls back to the platform temp dir when it cannot be created.
std::string ForProcess();

} // namespace TestTempDir

} // namespace magerie
