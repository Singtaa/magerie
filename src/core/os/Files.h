#pragma once

// Small file calls for the tools that start in milliseconds (magerie-route,
// runtime/AgentRouter): no fs/ layer, no long-path handling. Paths are UTF-8.
// Bodies: os/posix/Files.cpp and os/windows/Files.cpp.

#include <string>
#include <vector>

namespace magerie::os {

// '\\' on Windows, '/' elsewhere.
char PathSeparator();

// `dir` and `name` with one separator between them.
std::string JoinPath(const std::string& dir, const std::string& name);

// The names of the plain files in `dir` (no folders), in no order; empty
// when it cannot be read.
std::vector<std::string> ListFileNames(const std::string& dir);

bool PathExists(const std::string& path);

// The whole file, bytes as they are.
bool ReadFileBytes(const std::string& path, std::string& out);

// The user's home, UTF-8: USERPROFILE on Windows, HOME elsewhere; "" when unset.
std::string HomeDir();

// Replaces the file with `data`, bytes as they are.
bool WriteFileBytes(const std::string& path, const std::string& data);

void RemoveFile(const std::string& path);

// `to` as a clone of `from`, where the disk shares their blocks: at once,
// taking no space (macOS on APFS). False anywhere else, or when `to` exists:
// the caller copies the bytes.
bool CloneFileAt(const std::string& from, const std::string& to);

// One folder, owner-only where the OS has modes; true when it exists after.
bool MakeDir(const std::string& path);

// The temp folder, no trailing separator: %TEMP% on Windows; TMPDIR, else
// /tmp, elsewhere.
std::string TempDir();

// Removes the plain files in `dir` last written more than `seconds` ago.
void RemoveFilesOlderThan(const std::string& dir, long long seconds);

// stdin and stdout pass bytes untouched (Windows: no CRLF translation).
void SetBinaryStdio();

} // namespace magerie::os
