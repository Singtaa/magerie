#include "record/TakeFold.h"

#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "record/TakeFile.h"
#include "record/TakeFormat.h"
#include "record/TakeTimeline.h"
#include "storage/Sha256.h"
#include "storage/SqliteFile.h"
#include "storage/WorkingCopy.h"

#include <atomic>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <mutex>
#include <optional>
#include <random>
#include <variant>
#include <vector>

namespace magerie {

namespace {

std::atomic<bool> gFailNextFold{false};

// The board goes into take_chunks this many bytes at a time, as a payload's.
constexpr size_t kBoardChunkBytes = 8u << 20;

// The row tables a recording's rows are in, each with the columns it copies
// (seg follows).
struct RowTable {
    const char* name;
    const char* columns;
};
constexpr RowTable kRowTables[] = {
    {"take_input", "t, kind, json"},
    {"take_deltas", "t, kind, json"},
    {"take_checkpoints", "t, kind, json"},
    {"take_ui", "t, kind, json"},
    {"take_keyframes", "t, kind, json"},
    {"take_payloads", "t, kind, name, mime, hash, size"},
    {"take_timeline", "t, t_end, kind, text, count"},
};

int Exec(::sqlite3* db, const std::string& sql) { return sqlite3_exec(db, sql.c_str(), nullptr, nullptr, nullptr); }

bool HasColumn(::sqlite3* db, const char* schema, const char* table, const char* column) {
    sqlite3_stmt* st = nullptr;
    const std::string sql = std::string("PRAGMA ") + schema + ".table_info(" + table + ")";
    if (sqlite3_prepare_v2(db, sql.c_str(), -1, &st, nullptr) != SQLITE_OK) return false;
    bool has = false;
    while (!has && sqlite3_step(st) == SQLITE_ROW) {
        const auto* name = reinterpret_cast<const char*>(sqlite3_column_text(st, 1));
        has = name && std::strcmp(name, column) == 0;
    }
    sqlite3_finalize(st);
    return has;
}

std::optional<std::string> Meta(::sqlite3* db, const char* schema, const char* key) {
    sqlite3_stmt* st = nullptr;
    const std::string sql = std::string("SELECT value FROM ") + schema + ".take_meta WHERE key = ?";
    if (sqlite3_prepare_v2(db, sql.c_str(), -1, &st, nullptr) != SQLITE_OK) return std::nullopt;
    sqlite3_bind_text(st, 1, key, -1, SQLITE_TRANSIENT);
    std::optional<std::string> out;
    if (sqlite3_step(st) == SQLITE_ROW) {
        const auto* v = reinterpret_cast<const char*>(sqlite3_column_text(st, 0));
        out = v ? v : "";
    }
    sqlite3_finalize(st);
    return out;
}

double MetaNumber(::sqlite3* db, const char* schema, const char* key) {
    const auto v = Meta(db, schema, key);
    return v ? std::strtod(v->c_str(), nullptr) : 0.0;
}

std::string Stem(const std::string& path) {
    std::string base = std::filesystem::path(OsFsPath(path)).filename().string();
    if (base.size() > 4 && base.compare(base.size() - 4, 4, ".mgr") == 0) base.resize(base.size() - 4);
    return base;
}

// The id the next recording takes in the take at `path`; 2 for a take with
// one (format 2, or format 3 with no punch-in yet).
int64_t NextRecordingId(const std::string& path) {
    ::sqlite3* db = nullptr;
    int64_t next = 2;
    if (OpenSqliteFile(path, &db, SQLITE_OPEN_READONLY) == SQLITE_OK) {
        sqlite3_stmt* st = nullptr;
        if (sqlite3_prepare_v2(db, "SELECT MAX(id) FROM take_segments", -1, &st, nullptr) == SQLITE_OK && sqlite3_step(st) == SQLITE_ROW &&
            sqlite3_column_type(st, 0) != SQLITE_NULL) {
            next = std::max<int64_t>(2, sqlite3_column_int64(st, 0) + 1);
        }
        sqlite3_finalize(st);
    }
    if (db) sqlite3_close(db);
    return next;
}

// The recording's start board as one blob in take_chunks: the board tables
// of its file, as a standalone .mage, by its hash. "" when it fails.
std::string StoreBoard(::sqlite3* db, const std::string& recordingPath, const std::string& scratch) {
    std::string error;
    if (!CloneTakeBoard(recordingPath, scratch, &error)) return "";
    std::ifstream in(OsFsPath(scratch), std::ios::binary);
    if (!in.is_open()) return "";
    sqlite3_stmt* put = nullptr;
    if (sqlite3_prepare_v2(db, "INSERT INTO take_chunks (hash, n, data) VALUES ('pending-board', ?, ?)", -1, &put, nullptr) != SQLITE_OK) return "";
    Sha256 sha;
    std::string buf(kBoardChunkBytes, '\0');
    bool ok = true;
    for (int64_t n = 0; ok; ++n) {
        in.read(buf.data(), static_cast<std::streamsize>(buf.size()));
        const size_t len = static_cast<size_t>(in.gcount());
        if (len == 0) break;
        sha.Update(buf.data(), len);
        sqlite3_bind_int64(put, 1, n);
        sqlite3_bind_blob64(put, 2, buf.data(), len, SQLITE_STATIC);
        ok = sqlite3_step(put) == SQLITE_DONE;
        sqlite3_reset(put);
        sqlite3_clear_bindings(put);
        if (len < buf.size()) break;
    }
    sqlite3_finalize(put);
    in.close();
    GetFileSystem().Delete(scratch);
    if (!ok) return "";
    sha.Finalize();
    const std::string hash = sha.HexDigest();
    // The same board stored once (two punch-ins at one point of one replay).
    sqlite3_stmt* seen = nullptr;
    bool have = false;
    if (sqlite3_prepare_v2(db, "SELECT 1 FROM take_chunks WHERE hash = ? AND n = 0", -1, &seen, nullptr) == SQLITE_OK) {
        sqlite3_bind_text(seen, 1, hash.c_str(), -1, SQLITE_TRANSIENT);
        have = sqlite3_step(seen) == SQLITE_ROW;
        sqlite3_finalize(seen);
    }
    sqlite3_stmt* st = nullptr;
    const char* sql = have ? "DELETE FROM take_chunks WHERE hash = 'pending-board'" : "UPDATE take_chunks SET hash = ? WHERE hash = 'pending-board'";
    if (sqlite3_prepare_v2(db, sql, -1, &st, nullptr) != SQLITE_OK) return "";
    if (!have) sqlite3_bind_text(st, 1, hash.c_str(), -1, SQLITE_TRANSIENT);
    ok = sqlite3_step(st) == SQLITE_DONE;
    sqlite3_finalize(st);
    return ok ? hash : "";
}

// In the open copy (main) with the recording attached (r): the take made
// format 3 when it is 2, the recording's segment, rows, params, cursors and
// chunks, its start board, and the readable layer built again. Returns the
// new id, 0 on a failure (`why` says it).
int64_t FoldInto(::sqlite3* db, const std::string& recordingPath, const PunchIn& punch, const std::string& scratch, std::string& why) {
    auto failed = [&](const std::string& what) {
        why = what + ": " + sqlite3_errmsg(db);
        return int64_t{0};
    };
    // Format 2: a seg column on every row table (its default makes each old
    // row recording 1's, and no old row is written), then take_segments.
    for (const RowTable& table : kRowTables) {
        if (HasColumn(db, "main", table.name, "seg")) continue;
        if (Exec(db, std::string("ALTER TABLE main.") + table.name + " ADD COLUMN seg INTEGER NOT NULL DEFAULT 1") != SQLITE_OK) {
            return failed(std::string("cannot upgrade ") + table.name);
        }
    }
    if (Exec(db, take::kSchema) != SQLITE_OK) return failed("cannot upgrade the take's tables");
    {
        sqlite3_stmt* st = nullptr;
        if (sqlite3_prepare_v2(db, "INSERT OR IGNORE INTO take_segments (id, parent, at_ms, end_ms, started, board) VALUES (1, 0, 0, ?, ?, '')", -1,
                               &st, nullptr) != SQLITE_OK) {
            return failed("cannot write recording 1");
        }
        const std::string started = Meta(db, "main", "startWallClock").value_or("");
        sqlite3_bind_double(st, 1, MetaNumber(db, "main", "endMs"));
        sqlite3_bind_text(st, 2, started.c_str(), -1, SQLITE_TRANSIENT);
        const bool ok = sqlite3_step(st) == SQLITE_DONE;
        sqlite3_finalize(st);
        if (!ok) return failed("cannot write recording 1");
    }
    int64_t id = 0;
    {
        sqlite3_stmt* st = nullptr;
        if (sqlite3_prepare_v2(db, "SELECT COALESCE(MAX(id), 1) + 1 FROM take_segments", -1, &st, nullptr) != SQLITE_OK) return failed("cannot read the recordings");
        if (sqlite3_step(st) == SQLITE_ROW) id = sqlite3_column_int64(st, 0);
        sqlite3_finalize(st);
    }
    if (id < 2) return failed("cannot read the recordings");
    const std::string board = StoreBoard(db, recordingPath, scratch);
    if (board.empty()) return failed("cannot store the recording's start board");
    {
        sqlite3_stmt* st = nullptr;
        if (sqlite3_prepare_v2(db, "INSERT INTO take_segments (id, parent, at_ms, end_ms, started, board) VALUES (?, ?, ?, ?, ?, ?)", -1, &st,
                               nullptr) != SQLITE_OK) {
            return failed("cannot write the recording");
        }
        const std::string started = Meta(db, "r", "startWallClock").value_or("");
        sqlite3_bind_int64(st, 1, id);
        sqlite3_bind_int64(st, 2, punch.parent);
        sqlite3_bind_double(st, 3, punch.atMs);
        sqlite3_bind_double(st, 4, MetaNumber(db, "r", "endMs"));
        sqlite3_bind_text(st, 5, started.c_str(), -1, SQLITE_TRANSIENT);
        sqlite3_bind_text(st, 6, board.c_str(), -1, SQLITE_TRANSIENT);
        const bool ok = sqlite3_step(st) == SQLITE_DONE;
        sqlite3_finalize(st);
        if (!ok) return failed("cannot write the recording");
    }
    // Its rows as written, each its own time from 0, in their order.
    for (const RowTable& table : kRowTables) {
        const std::string sql = std::string("INSERT INTO main.") + table.name + " (" + table.columns + ", seg) SELECT " + table.columns + ", " +
                                std::to_string(id) + " FROM r." + table.name + " ORDER BY seq";
        if (Exec(db, sql) != SQLITE_OK) return failed(std::string("cannot copy ") + table.name);
    }
    // Shared by hash: only what the take lacks.
    for (const char* sql : {"INSERT OR IGNORE INTO main.take_params (hash, json) SELECT hash, json FROM r.take_params",
                            "INSERT OR IGNORE INTO main.take_cursors (hash, width, height, hx, hy, png) SELECT hash, width, height, hx, hy, png FROM r.take_cursors",
                            "INSERT OR IGNORE INTO main.take_chunks (hash, n, data) SELECT hash, n, data FROM r.take_chunks"}) {
        if (Exec(db, sql) != SQLITE_OK) return failed("cannot copy the recording's shared rows");
    }
    if (Exec(db, "INSERT OR REPLACE INTO main.take_meta (key, value) VALUES ('format', '" + std::to_string(take::kFormat) + "')") != SQLITE_OK) {
        return failed("cannot write the take's format");
    }
    return id;
}

}  // namespace

namespace testing {
void FailNextFold() { gFailNextFold = true; }
}  // namespace testing

std::string TakeFileIdentity(const std::string& path) {
    const auto id = ReadFileIdentity(GetFileSystem(), path);
    if (!id || !id->exists) return "";
    return std::to_string(id->changeCounter) + ":" + std::to_string(id->size) + ":" + std::to_string(id->modifiedAt);
}

std::string PunchLockPath(const std::string& folder, const std::string& take) {
    return GetFileSystem().Join({folder, "punch-" + Sha256::Compute(take.data(), take.size()).substr(0, 16) + ".lock"});
}

namespace {

std::mutex gHoldMu;

// "open-<the take>-": what each hold on `take` begins with.
std::string HoldPrefix(const std::string& take) {
    std::error_code ec;
    const auto canon = std::filesystem::weakly_canonical(OsFsPath(take), ec);
    const std::string key = ec ? take : canon.string();
    return "open-" + Sha256::Compute(key.data(), key.size()).substr(0, 16) + "-";
}

// Whether a hold beginning with `prefix` is alive, or none can be read. The
// files of dead ones go.
bool SweepHolds(const std::string& folder, const std::string& prefix) {
    IFileSystem& fs = GetFileSystem();
    auto listed = fs.ReadDir(folder);
    const auto* files = std::get_if<std::vector<FileStats>>(&listed);
    if (!files) return true;
    bool alive = false;
    for (const FileStats& f : *files) {
        if (f.name.rfind("open-", 0) != 0 || f.name.size() < 5 || f.name.compare(f.name.size() - 5, 5, ".lock") != 0) continue;
        const std::string path = fs.Join({folder, f.name});
        if (fs.TryLockFile(path)) fs.Delete(path);
        else if (f.name.rfind(prefix, 0) == 0) alive = true;
    }
    return alive;
}

}  // namespace

std::unique_ptr<FileLock> HoldTakeOpen(const std::string& folder, const std::string& take) {
    if (folder.empty()) return nullptr;
    std::lock_guard<std::mutex> guard(gHoldMu);
    SweepHolds(folder, "");
    static std::random_device random;
    IFileSystem& fs = GetFileSystem();
    // Another instance's sweep may take a new file for a dead one's before it
    // is locked: then another.
    for (int i = 0; i < 5; ++i) {
        const std::string path = fs.Join({folder, HoldPrefix(take) + std::to_string(random()) + ".lock"});
        auto lock = fs.TryLockFile(path);
        if (lock && fs.Exists(path)) return lock;
    }
    return nullptr;
}

bool TakeHeldOpen(const std::string& folder, const std::string& take) {
    std::lock_guard<std::mutex> guard(gHoldMu);
    return SweepHolds(folder, HoldPrefix(take));
}

namespace {

// The take at `take` changed by one atomic replace: cloned beside itself
// (hidden, on its volume, so the rename over it is one step; APFS: a clone,
// elsewhere a copy, off the main thread), `change` run on the clone (it owns
// its transaction), the readable layer built again for the played path the
// clone has then, and the clone renamed over the take while the take is
// still the file `identity` names. "" when the take is replaced; else why,
// and the take is as it was. `changed` is the words for a take that changed
// since `identity` was read.
std::string ReplaceTake(const std::string& take, const std::string& identity, const std::string& changed,
                        const std::function<bool(::sqlite3* db, std::string& why)>& change) {
    const std::string now = TakeFileIdentity(take);
    if (now.empty()) return Stem(take) + " is no longer where it was";
    if (now != identity) return changed;
    const std::string folder = GetFileSystem().Dirname(take);
    const std::string copy = GetFileSystem().Join({folder, "." + Stem(take) + ".mgr.folding"});
    GetFileSystem().Delete(copy);
    const auto copied = GetFileSystem().CopyFileData(take, copy, nullptr, false);
    if (std::get_if<FSError>(&copied)) return "cannot copy " + Stem(take);
    auto drop = [&](const std::string& why) {
        GetFileSystem().Delete(copy);
        GetFileSystem().Delete(copy + "-journal");
        return why;
    };
    ::sqlite3* db = nullptr;
    if (OpenSqliteFile(copy, &db, SQLITE_OPEN_READWRITE) != SQLITE_OK) {
        if (db) sqlite3_close(db);
        return drop("cannot open the copy of " + Stem(take));
    }
    sqlite3_busy_timeout(db, 2000);
    Exec(db, "PRAGMA journal_mode = DELETE");
    Exec(db, "PRAGMA synchronous = FULL");
    std::string why;
    bool ok = change(db, why);
    // The readable layer, built for the played path the take has now.
    if (ok) {
        TakeReader reader;
        reader.Attach(db);
        const TakeTimeline timeline = BuildTakeTimeline(reader, reader.PathEndMs(), Stem(take) + ".mgr", reader.Meta("startWallClock").value_or(""));
        sqlite3_stmt* st = nullptr;
        ok = sqlite3_prepare_v2(db, "INSERT OR REPLACE INTO take_text (name, text) VALUES ('timeline.md', ?)", -1, &st, nullptr) == SQLITE_OK;
        if (ok) {
            sqlite3_bind_text(st, 1, timeline.markdown.c_str(), static_cast<int>(timeline.markdown.size()), SQLITE_TRANSIENT);
            ok = sqlite3_step(st) == SQLITE_DONE;
            sqlite3_finalize(st);
        }
        if (!ok) why = std::string("cannot write the take's timeline: ") + sqlite3_errmsg(db);
    }
    sqlite3_close(db);
    if (!ok) return drop(why.empty() ? "the change failed" : why);
    // Still the file `identity` names: then the copy takes its place, at once.
    if (TakeFileIdentity(take) != identity) return drop(changed);
    const auto replaced = GetFileSystem().RenameOver(copy, take);
    if (std::get_if<FSError>(&replaced)) return drop("cannot replace " + Stem(take));
    return "";
}

}  // namespace

FoldOutcome FoldRecording(const std::string& recordingPath, const PunchIn& punch) {
    FoldOutcome out;
    out.ownStem = GetFileSystem().Join({GetFileSystem().Dirname(punch.take), Stem(punch.take) + " recording"});
    out.recording = NextRecordingId(punch.take);
    int64_t id = 0;
    const std::string folder = GetFileSystem().Dirname(punch.take);
    const std::string scratch = GetFileSystem().Join({folder, "." + Stem(punch.take) + ".mgr.folding.board"});
    out.why = ReplaceTake(punch.take, punch.identity, Stem(punch.take) + " changed while recording", [&](::sqlite3* db, std::string& why) {
        if (gFailNextFold.exchange(false)) {
            why = "the disk refused the fold";
            return false;
        }
        sqlite3_stmt* attach = nullptr;
        if (sqlite3_prepare_v2(db, "ATTACH DATABASE ? AS r", -1, &attach, nullptr) != SQLITE_OK) {
            why = std::string("cannot read the recording: ") + sqlite3_errmsg(db);
            return false;
        }
        sqlite3_bind_text(attach, 1, recordingPath.c_str(), -1, SQLITE_TRANSIENT);
        const bool attached = sqlite3_step(attach) == SQLITE_DONE;
        sqlite3_finalize(attach);
        if (!attached) {
            why = std::string("cannot read the recording: ") + sqlite3_errmsg(db);
            return false;
        }
        if (Exec(db, "BEGIN IMMEDIATE") == SQLITE_OK) {
            id = FoldInto(db, recordingPath, punch, scratch, why);
            if (id > 0 && Exec(db, "COMMIT") != SQLITE_OK) {
                why = std::string("cannot finish the fold: ") + sqlite3_errmsg(db);
                id = 0;
            }
            if (id == 0) Exec(db, "ROLLBACK");
        } else {
            why = std::string("cannot write the copy: ") + sqlite3_errmsg(db);
        }
        Exec(db, "DETACH DATABASE r");
        return id > 0;
    });
    if (!out.why.empty()) return out;
    out.folded = true;
    out.recording = id;
    return out;
}

std::string AddTakeEdits(const std::string& take, const std::string& identity, const std::vector<std::string>& rows) {
    if (rows.empty()) return "";
    return ReplaceTake(take, identity, Stem(take) + " changed since it was opened", [&](::sqlite3* db, std::string& why) {
        auto failed = [&](const std::string& what) {
            why = what + ": " + sqlite3_errmsg(db);
            Exec(db, "ROLLBACK");
            return false;
        };
        if (Exec(db, "BEGIN IMMEDIATE") != SQLITE_OK) return failed("cannot write the copy");
        if (Exec(db, "CREATE TABLE IF NOT EXISTS take_edits (seq INTEGER PRIMARY KEY, json TEXT NOT NULL)") != SQLITE_OK) {
            return failed("cannot write the take's edits");
        }
        for (const std::string& row : rows) {
            sqlite3_stmt* st = nullptr;
            if (sqlite3_prepare_v2(db, "INSERT INTO take_edits (json) VALUES (?)", -1, &st, nullptr) != SQLITE_OK) return failed("cannot write the take's edits");
            sqlite3_bind_text(st, 1, row.c_str(), static_cast<int>(row.size()), SQLITE_TRANSIENT);
            const bool ok = sqlite3_step(st) == SQLITE_DONE;
            sqlite3_finalize(st);
            if (!ok) return failed("cannot write the take's edits");
        }
        if (Exec(db, "COMMIT") != SQLITE_OK) return failed("cannot finish the take's edits");
        return true;
    });
}

}  // namespace magerie
