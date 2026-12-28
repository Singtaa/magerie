#pragma once

#include <string>

namespace magerie {

class IFileSystem;

// Per-process cache folders in a temp dir several Magerie processes share
// (a dev build beside the real one, a second window's process, tests).
//
// A cache a running process still uses must never be swept by another one,
// however old its files are, and a quit or crash never cleans up after
// itself. So each process writes under a folder named by its pid, and a
// sweep deletes only folders whose pid is not running. TestTempDir
// (#697) is the same pattern one level up.
namespace ProcessCacheDir {

// Delete <parent>/<prefix><pid> folders whose pid is dead. This process's own
// folder and a live process's folder are never touched; names that are not
// exactly <prefix><digits> are left alone.
void PruneDead(IFileSystem& fs, const std::string& parent, const std::string& prefix);

// <base>/<name>/<pid>, created, with the dead-pid folders next to it pruned on
// every call (a directory listing: call it when about to write, not per
// frame). "" when `name` is not a plain folder name or the folder cannot be
// created.
std::string For(const std::string& base, const std::string& name);

} // namespace ProcessCacheDir

} // namespace magerie
