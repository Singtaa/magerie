// The .mage file's layout (#1160): see BlobLayout.h.

#include "storage/BlobLayout.h"
#include "storage/SqliteStatements.h"

#include <algorithm>
#include <cstring>

namespace magerie::blob_layout {

// Layout 2 (#1160): a blob's row holds no bytes; they are in blob_chunks rows,
// each one fresh insert, so a blob is written to the file once. One row of
// bytes overwritten in place (layout 1: a zero-filled row, then each chunk
// written into it) had the rollback journal copy every page first, and the
// bytes reached the disk three times. A blob row is small, so its refcount
// is cheap to update too. Deleting a blob deletes its chunks.
#define BLOBS_TABLE_SQL \
        "CREATE TABLE IF NOT EXISTS blobs (" \
        "  hash      TEXT    PRIMARY KEY," \
        "  byte_size INTEGER NOT NULL," \
        "  mime      TEXT," \
        "  refcount  INTEGER NOT NULL DEFAULT 0" \
        ");"
#define BLOB_CHUNKS_TABLE_SQL \
        "CREATE TABLE IF NOT EXISTS blob_chunks (" \
        "  hash TEXT    NOT NULL REFERENCES blobs(hash) ON DELETE CASCADE," \
        "  idx  INTEGER NOT NULL," \
        "  data BLOB    NOT NULL," \
        "  PRIMARY KEY (hash, idx)" \
        ");"

// One transaction: as autocommits, each statement journaled and synced on
// its own, 8-10 ms of every create on Windows (#922 lane8e).
// `auto_vacuum` first: a file-level header setting, only before any table.
// Every new .mage is born incremental, so a save's incremental_vacuum
// (Commit()) returns deleted blobs' pages to the OS.
bool CreateSchema(sqlite3* db) {
    static const char* kSchema =
        "BEGIN;"
        "PRAGMA auto_vacuum = INCREMENTAL;"
        "PRAGMA user_version = 2;"   // kCurrent
        "CREATE TABLE IF NOT EXISTS manifest ("
        "  id   INTEGER PRIMARY KEY CHECK (id = 1),"
        "  json TEXT    NOT NULL"
        ");"
        BLOBS_TABLE_SQL
        BLOB_CHUNKS_TABLE_SQL
        "CREATE TABLE IF NOT EXISTS assets ("
        "  id            TEXT PRIMARY KEY,"
        "  type          TEXT NOT NULL,"
        "  hash          TEXT NOT NULL REFERENCES blobs(hash),"
        "  original_path TEXT"
        ");"
        "CREATE INDEX IF NOT EXISTS idx_assets_type ON assets(type);"
        "CREATE INDEX IF NOT EXISTS idx_assets_hash ON assets(hash);"
        "COMMIT;";
    return ExecSQL(db, kSchema);   // a failure leaves it open: Create's close rolls it back
}

// Sanity: the file must have our three tables AND a `user_version` this build
// reads. Used by both Open() and OpenReadOnly() to reject random SQLite files
// / future-incompatible .mage documents. The version, or 0 when the file is
// not one.
int ReadVersion(sqlite3* db) {
    sqlite3_stmt* check = nullptr;
    if (sqlite3_prepare_v2(db,
            "SELECT COUNT(*), SUM(name = 'manifest') FROM sqlite_master "
            "WHERE type='table' AND name IN ('manifest','blobs','assets')",
            -1, &check, nullptr) != SQLITE_OK) {
        return 0;
    }
    int tableCount = 0;
    bool manifest = false;
    if (sqlite3_step(check) == SQLITE_ROW) {
        tableCount = sqlite3_column_int(check, 0);
        manifest = sqlite3_column_int(check, 1) == 1;
    }
    sqlite3_finalize(check);
    if (!manifest) return 0;

    sqlite3_stmt* ver = nullptr;
    if (sqlite3_prepare_v2(db, "PRAGMA user_version", -1, &ver, nullptr) != SQLITE_OK) {
        return 0;
    }
    int userVersion = -1;
    if (sqlite3_step(ver) == SQLITE_ROW) {
        userVersion = sqlite3_column_int(ver, 0);
    }
    sqlite3_finalize(ver);
    // A later layout may have other tables than these beside its manifest.
    if (userVersion > kCurrent) return kNewer;
    return tableCount == 3 && userVersion >= 1 ? userVersion : 0;
}

int HeaderVersion(const uint8_t* header, size_t length) {
    static const char kMagic[16] = {'S', 'Q', 'L', 'i', 't', 'e', ' ', 'f', 'o', 'r', 'm', 'a', 't', ' ', '3', '\0'};
    // user_version: four bytes at offset 60, most significant first.
    if (!header || length < 64 || std::memcmp(header, kMagic, sizeof kMagic) != 0) return 0;
    const uint32_t version = (static_cast<uint32_t>(header[60]) << 24) | (static_cast<uint32_t>(header[61]) << 16)
                           | (static_cast<uint32_t>(header[62]) << 8) | static_cast<uint32_t>(header[63]);
    if (version > static_cast<uint32_t>(kCurrent)) return kNewer;
    return static_cast<int>(version);
}

// A chunk row of blob `hash`: bytes [idx * chunk, ...), the next fresh insert.
bool InsertChunkRow(sqlite3* db, const std::string& hash, sqlite3_int64 idx, const uint8_t* data, int n) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db, "INSERT INTO blob_chunks (hash, idx, data) VALUES (?1, ?2, ?3)", -1, &stmt, nullptr) != SQLITE_OK) return false;
    BindText(stmt, 1, hash);
    sqlite3_bind_int64(stmt, 2, idx);
    sqlite3_bind_blob(stmt, 3, data, n, SQLITE_STATIC);
    const bool ok = StepWrite(stmt) == SQLITE_DONE;
    sqlite3_finalize(stmt);
    return ok;
}

// Layout 1 to 2 (#1160), at a store's first write, in one transaction: a
// failure leaves the file as it was and the write fails. The bytes move a megabyte at
// a time into chunk rows; the old table goes, and an incremental vacuum
// returns its pages now, not at the first save. Foreign keys are off for the
// table swap (SQLite's own recipe for changing a table) and checked before
// the commit.
int MigrateToChunks(sqlite3* db) {
    constexpr int kMigrateChunkBytes = 1024 * 1024;
    if (!ExecSQL(db, "PRAGMA foreign_keys = OFF")) return SQLITE_ERROR;
    if (!ExecSQL(db, "BEGIN IMMEDIATE")) {
        const int rc = sqlite3_errcode(db);
        ExecSQL(db, "PRAGMA foreign_keys = ON");
        return rc;
    }
    bool ok = ExecSQL(db,
        "CREATE TABLE blobs_v2 ("
        "  hash      TEXT    PRIMARY KEY,"
        "  byte_size INTEGER NOT NULL,"
        "  mime      TEXT,"
        "  refcount  INTEGER NOT NULL DEFAULT 0"
        ");"
        "INSERT INTO blobs_v2 (hash, byte_size, mime, refcount) SELECT hash, byte_size, mime, refcount FROM blobs;"
        BLOB_CHUNKS_TABLE_SQL);

    std::vector<std::pair<sqlite3_int64, std::string>> rows;
    if (ok) {
        sqlite3_stmt* list = nullptr;
        ok = sqlite3_prepare_v2(db, "SELECT rowid, hash FROM blobs", -1, &list, nullptr) == SQLITE_OK;
        while (ok && sqlite3_step(list) == SQLITE_ROW) rows.emplace_back(sqlite3_column_int64(list, 0), ColumnText(list, 1));
        sqlite3_finalize(list);
    }
    std::vector<uint8_t> buffer;
    for (size_t i = 0; ok && i < rows.size(); i++) {
        sqlite3_blob* in = nullptr;
        ok = sqlite3_blob_open(db, "main", "blobs", "data", rows[i].first, 0, &in) == SQLITE_OK;
        const int size = ok ? sqlite3_blob_bytes(in) : 0;
        sqlite3_int64 idx = 0;
        for (int at = 0; ok && at < size; at += kMigrateChunkBytes, idx++) {
            const int n = std::min(kMigrateChunkBytes, size - at);
            buffer.resize(static_cast<size_t>(n));
            ok = sqlite3_blob_read(in, buffer.data(), n, at) == SQLITE_OK &&
                 InsertChunkRow(db, rows[i].second, idx, buffer.data(), n);
        }
        if (in) sqlite3_blob_close(in);
    }

    ok = ok && ExecSQL(db,
        "DROP TABLE blobs;"
        "ALTER TABLE blobs_v2 RENAME TO blobs;"
        "PRAGMA user_version = 2;");
    if (ok) {
        sqlite3_stmt* check = nullptr;
        ok = sqlite3_prepare_v2(db, "PRAGMA foreign_key_check", -1, &check, nullptr) == SQLITE_OK &&
             sqlite3_step(check) == SQLITE_DONE;
        sqlite3_finalize(check);
    }
    ok = ok && ExecSQL(db, "COMMIT");
    int rc = SQLITE_OK;
    if (!ok) {
        rc = sqlite3_errcode(db);
        if (rc == SQLITE_OK) rc = SQLITE_ERROR;   // a foreign key check that found one
        ExecSQL(db, "ROLLBACK");
    }
    ExecSQL(db, "PRAGMA foreign_keys = ON");
    if (ok) ExecSQL(db, "PRAGMA incremental_vacuum");
    return rc;
}

// The rowid and size of the blob `hash` names in `db`; rowid 0 when none.
// Looked up again for every piece: a VACUUM between them renumbers rows.
std::pair<sqlite3_int64, sqlite3_int64> BlobRow(sqlite3* db, const std::string& hash) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db, "SELECT rowid, byte_size FROM blobs WHERE hash = ?1", -1, &stmt, nullptr) != SQLITE_OK) return {0, 0};
    BindText(stmt, 1, hash);
    std::pair<sqlite3_int64, sqlite3_int64> row{0, 0};
    if (sqlite3_step(stmt) == SQLITE_ROW) row = {sqlite3_column_int64(stmt, 0), sqlite3_column_int64(stmt, 1)};
    sqlite3_finalize(stmt);
    return row;
}

// Blob `hash`'s row, `size` bytes, with no bytes yet: its chunk rows follow.
bool InsertBlobRow(sqlite3* db, const std::string& hash, sqlite3_int64 size, int refcount) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db, "INSERT INTO blobs (hash, byte_size, refcount) VALUES (?1, ?2, ?3)",
            -1, &stmt, nullptr) != SQLITE_OK) return false;
    BindText(stmt, 1, hash);
    sqlite3_bind_int64(stmt, 2, size);
    sqlite3_bind_int(stmt, 3, refcount);
    const bool ok = StepWrite(stmt) == SQLITE_DONE;
    sqlite3_finalize(stmt);
    return ok;
}

// Piece `piece` of blob `hash` (`size` bytes) into `buffer`, from a store of
// either layout: layout 2, its chunk row `piece`; layout 1, bytes
// [piece * pieceBytes, ...) of its one row. False past the last piece, or
// when the bytes cannot be read. A piece is the most a copy holds at once.
bool ReadPiece(sqlite3* db, int version, const std::string& hash, sqlite3_int64 size, sqlite3_int64 piece,
               int pieceBytes, std::vector<uint8_t>& buffer) {
    if (version == 1) {
        const sqlite3_int64 at = piece * pieceBytes;
        if (at >= size) return false;
        const int n = static_cast<int>(std::min<sqlite3_int64>(pieceBytes, size - at));
        const sqlite3_int64 row = BlobRow(db, hash).first;
        if (row == 0) return false;
        buffer.resize(static_cast<size_t>(n));
        sqlite3_blob* in = nullptr;
        const bool ok = sqlite3_blob_open(db, "main", "blobs", "data", row, 0, &in) == SQLITE_OK &&
                        sqlite3_blob_read(in, buffer.data(), n, static_cast<int>(at)) == SQLITE_OK;
        if (in) sqlite3_blob_close(in);
        return ok;
    }
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db, "SELECT data FROM blob_chunks WHERE hash = ?1 AND idx = ?2", -1, &stmt, nullptr) != SQLITE_OK) return false;
    BindText(stmt, 1, hash);
    sqlite3_bind_int64(stmt, 2, piece);
    bool ok = sqlite3_step(stmt) == SQLITE_ROW;
    if (ok) {
        const auto* data = static_cast<const uint8_t*>(sqlite3_column_blob(stmt, 0));
        const int n = sqlite3_column_bytes(stmt, 0);
        ok = n > 0 && data;
        if (ok) buffer.assign(data, data + n);
    }
    sqlite3_finalize(stmt);
    return ok;
}

} // namespace magerie::blob_layout
