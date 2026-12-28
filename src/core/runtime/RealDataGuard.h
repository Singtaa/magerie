// No test run reaches the person's own Magerie data, from C++ either (#1405,
// the native side of #1403).
//
// Under --test, InstallPlatformServices wraps the platform file system in a
// guard that forwards every call and notes each one naming a path inside the
// person's data: <home>/.magerie, <home>/.magerie-dev, and the Magerie Takes
// folder in their videos folder (added by the bindings, which may reach the
// dialogs provider; nothing native touches it before the scripts start). The
// test framework takes the notes (magerie.fs._nativeRealDataTouchesForTests)
// and fails the test that made them, beside the calls JS made itself
// (js/tests/framework/app-data-guard.ts).
//
// Pure path arithmetic (Join, Dirname, Basename, Extname, the folder getters)
// names a path without touching it, so it is not noted. A caller that opens a
// file without the file system (std::filesystem, fopen, sqlite) is outside
// this guard.

#pragma once

#include <string>
#include <vector>

namespace magerie {

class IFileSystem;

namespace RealDataGuard {

struct Touch {
    std::string op;    // the IFileSystem method, e.g. "ReadFile"
    std::string path;  // the path as the caller passed it
};

// A file system that forwards to `inner` and notes the paths under the
// guarded folders. `inner` is not owned and must outlive the process, as the
// installed services do. Its folders: <home>/.magerie and <home>/.magerie-dev.
IFileSystem* Wrap(IFileSystem* inner);

// One more guarded folder (the videos folder's Magerie Takes).
void AddRoot(const std::string& path);

// The guarded folders, as compared (forward slashes; lower case where the
// file system's separator is a backslash).
std::vector<std::string> Roots();

// The touches noted since the last take, oldest first; at most kKept are
// kept, and `dropped` counts the rest.
std::vector<Touch> TakeTouches(size_t* dropped);

constexpr size_t kKept = 256;

} // namespace RealDataGuard
} // namespace magerie
