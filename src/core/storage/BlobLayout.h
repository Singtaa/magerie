#pragma once

// The .mage file's layout (#1160): its tables, the user_version that names
// them, the migration from layout 1, and a blob's bytes as rows. BlobStore's
// own unit: only core/storage includes it.
//
// Layout 2: blobs(hash, byte_size, mime, refcount) and blob_chunks(hash, idx,
// data), a blob's bytes its chunk rows in idx order, each written once.
// Layout 1: the bytes in one blobs.data column, written in place.

#include "sqlite3.h"

#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace magerie::blob_layout {

// The layout this build writes.
constexpr int kCurrent = 2;

// A new file's tables, in one transaction, at kCurrent. False leaves the
// transaction open: the caller's close rolls it back.
bool CreateSchema(sqlite3* db);

// ReadVersion's answer for a .mage of a later layout: a newer Magerie's.
constexpr int kNewer = -1;

// The file's layout: 1 or kCurrent; kNewer; 0 when it is not a .mage. Reads
// only.
int ReadVersion(sqlite3* db);

// The same from a file's first bytes (SQLite's header, 100 of them), without
// its tables: 0 when they are not an SQLite file's.
int HeaderVersion(const uint8_t* header, size_t length);

// Layout 1 to 2 in one transaction: SQLITE_OK, or the code it failed with and
// the file as it was.
int MigrateToChunks(sqlite3* db);

// The rowid and byte_size of blob `hash`; rowid 0 when none. Either layout.
std::pair<sqlite3_int64, sqlite3_int64> BlobRow(sqlite3* db, const std::string& hash);

// Blob `hash`'s row, `size` bytes, its chunk rows to follow (layout 2).
bool InsertBlobRow(sqlite3* db, const std::string& hash, sqlite3_int64 size, int refcount);

// Chunk row `idx` of blob `hash` (layout 2): a fresh insert.
bool InsertChunkRow(sqlite3* db, const std::string& hash, sqlite3_int64 idx, const uint8_t* data, int n);

// Piece `piece` of blob `hash` (`size` bytes) into `buffer`: layout 2, chunk
// row `piece`; layout 1, bytes [piece * pieceBytes, ...) of its one row.
// False past the last piece, or when the bytes cannot be read.
bool ReadPiece(sqlite3* db, int version, const std::string& hash, sqlite3_int64 size, sqlite3_int64 piece,
               int pieceBytes, std::vector<uint8_t>& buffer);

} // namespace magerie::blob_layout
