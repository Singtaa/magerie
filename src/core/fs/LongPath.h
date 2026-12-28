#pragma once

#include <filesystem>
#include <string>

namespace magerie {

// Every path handed to the OS goes through here: file-system and SQLite
// (#949), media and image files (Media Foundation, WIC, the clipboard, #952). Win32 refuses
// a path of 260+ chars unless it is in the \\?\ form; the process opt-in
// (longPathAware) only works where the machine enables long paths, off by
// default. A long path gets the \\?\ form, resolved first since that form
// skips Win32's own . / .. handling. A short path, and every path off
// Windows, passes unchanged.

// For SQLite (UTF-8).
std::string OsPath(const std::string& utf8);

// For std::filesystem and the fstreams.
std::filesystem::path OsFsPath(const std::string& utf8);

#ifdef _WIN32
// For the W calls.
std::wstring OsWidePath(const std::string& utf8);
#endif

} // namespace magerie
