#pragma once

// Small statement helpers BlobStore.cpp and BlobLayout.cpp share.

#include "sqlite3.h"

#include <string>

namespace magerie {

// Convenience: execute a SQL statement that returns no rows.
inline bool ExecSQL(sqlite3* db, const char* sql) {
    char* err = nullptr;
    int rc = sqlite3_exec(db, sql, nullptr, nullptr, &err);
    if (err) sqlite3_free(err);
    return rc == SQLITE_OK;
}

// Run a write statement and reset it at once. A write left pending keeps the
// connection's transaction busy: one refused with SQLITE_BUSY (another
// connection held the file's write lock) failed every later COMMIT with "SQL
// statements in progress", and the document could not be saved. Reads stay as
// they are: see the note at ResetAllStatements (BlobStore.cpp).
inline int StepWrite(sqlite3_stmt* stmt) {
    const int rc = sqlite3_step(stmt);
    sqlite3_reset(stmt);
    return rc;
}

inline sqlite3_stmt* Prepare(sqlite3* db, const char* sql) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr) != SQLITE_OK) {
        return nullptr;
    }
    return stmt;
}

inline void BindText(sqlite3_stmt* stmt, int idx, const std::string& s) {
    sqlite3_bind_text(stmt, idx, s.data(), static_cast<int>(s.size()), SQLITE_TRANSIENT);
}

inline std::string ColumnText(sqlite3_stmt* stmt, int idx) {
    const unsigned char* text = sqlite3_column_text(stmt, idx);
    if (!text) return std::string();
    int len = sqlite3_column_bytes(stmt, idx);
    return std::string(reinterpret_cast<const char*>(text), static_cast<size_t>(len));
}

} // namespace magerie
