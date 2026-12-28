#pragma once

#include "sqlite3.h"
#include "fs/LongPath.h"

#include <string>

namespace magerie {

// sqlite3_open_v2 on a file path (#949): a long Windows path opens in the \\?\ form
// (fs/LongPath.h), through the VFS whose path buffer holds one that long.
// `uriQuery` non-empty: opened as a file: URI with that query.
inline int OpenSqliteFile(const std::string& path, sqlite3** db, int flags, const std::string& uriQuery = "") {
    const std::string os = OsPath(path);
    const char* vfs = os.rfind("\\\\?\\", 0) == 0 ? "win32-longpath" : nullptr;
    if (uriQuery.empty()) return sqlite3_open_v2(os.c_str(), db, flags, vfs);
    // '%', '?' and '#' end or escape a URI path.
    std::string uri = "file:";
    uri.reserve(os.size() + uriQuery.size() + 8);
    for (const char ch : os) {
        if (ch == '%') uri += "%25";
        else if (ch == '?') uri += "%3F";
        else if (ch == '#') uri += "%23";
        else uri += ch;
    }
    uri += "?" + uriQuery;
    return sqlite3_open_v2(uri.c_str(), db, flags | SQLITE_OPEN_URI, vfs);
}

} // namespace magerie
