#include "record/TakeFile.h"

#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "json/Json.h"
#include "storage/SqliteFile.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <variant>

namespace magerie {

namespace {

// Read-only, and never a journal or a lock file beside it: a take is
// immutable once Stop closed it.
::sqlite3* OpenTake(const std::string& path) {
    ::sqlite3* db = nullptr;
    if (OpenSqliteFile(path, &db, SQLITE_OPEN_READONLY) != SQLITE_OK) {
        if (db) sqlite3_close(db);
        return nullptr;
    }
    return db;
}

bool HasTable(::sqlite3* db, const char* name) {
    sqlite3_stmt* st = nullptr;
    if (sqlite3_prepare_v2(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", -1, &st, nullptr) != SQLITE_OK) {
        return false;
    }
    sqlite3_bind_text(st, 1, name, -1, SQLITE_STATIC);
    const bool has = sqlite3_step(st) == SQLITE_ROW;
    sqlite3_finalize(st);
    return has;
}

bool HasColumn(::sqlite3* db, const char* table, const char* column) {
    sqlite3_stmt* st = nullptr;
    const std::string sql = std::string("PRAGMA table_info(") + table + ")";
    if (sqlite3_prepare_v2(db, sql.c_str(), -1, &st, nullptr) != SQLITE_OK) return false;
    bool has = false;
    while (!has && sqlite3_step(st) == SQLITE_ROW) {
        const auto* name = reinterpret_cast<const char*>(sqlite3_column_text(st, 1));
        has = name && std::strcmp(name, column) == 0;
    }
    sqlite3_finalize(st);
    return has;
}

std::string_view Text(sqlite3_stmt* st, int col) {
    const auto* s = reinterpret_cast<const char*>(sqlite3_column_text(st, col));
    return std::string_view(s ? s : "", static_cast<size_t>(sqlite3_column_bytes(st, col)));
}

// The SQLite header's own account of the file's size, in bytes; 0 when it
// gives none (a header too short, not SQLite, or a size the header marks as
// stale). https://www.sqlite.org/fileformat.html section 1.3.
uint64_t HeaderSize(const std::string& path) {
    std::ifstream in(OsFsPath(path), std::ios::binary);
    unsigned char h[100] = {};
    if (!in.read(reinterpret_cast<char*>(h), sizeof h)) return 0;
    if (std::memcmp(h, "SQLite format 3", 16) != 0) return 0;
    auto be32 = [&](int at) { return (uint32_t(h[at]) << 24) | (uint32_t(h[at + 1]) << 16) | (uint32_t(h[at + 2]) << 8) | uint32_t(h[at + 3]); };
    const uint32_t raw = (uint32_t(h[16]) << 8) | uint32_t(h[17]);
    const uint64_t pageSize = raw == 1 ? 65536 : raw;
    const uint32_t pages = be32(28);
    // The in-header size is valid only while the change counter matches.
    if (pages == 0 || be32(24) != be32(92)) return 0;
    return pageSize * pages;
}

} // namespace

bool IsTakeFile(const std::string& path) {
    ::sqlite3* db = OpenTake(path);
    if (!db) return false;
    const bool take = HasTable(db, "take_input") && HasTable(db, "take_meta");
    sqlite3_close(db);
    return take;
}

std::string TakeRefusal(const std::string& path) {
    const std::string name = std::filesystem::path(OsFsPath(path)).filename().string();
    std::error_code ec;
    const auto size = std::filesystem::file_size(OsFsPath(path), ec);
    if (ec) return name + " cannot be read";
    // The size first: a file cut short loses its schema pages too.
    if (const uint64_t whole = HeaderSize(path); whole > size) {
        return name + " is cut short (" + std::to_string(size) + " of " + std::to_string(whole) + " bytes)";
    }
    ::sqlite3* db = OpenTake(path);
    if (!db) return name + " is not a take";
    std::string why;
    if (!HasTable(db, "take_input") || !HasTable(db, "take_meta")) {
        why = name + " is not a take";
    } else {
        sqlite3_stmt* st = nullptr;
        std::string format;
        int rc = sqlite3_prepare_v2(db, "SELECT value FROM take_meta WHERE key = 'format'", -1, &st, nullptr);
        if (rc == SQLITE_OK) {
            rc = sqlite3_step(st);
            if (rc == SQLITE_ROW) {
                const auto* v = reinterpret_cast<const char*>(sqlite3_column_text(st, 0));
                format = v ? v : "";
                rc = SQLITE_DONE;
            }
        }
        sqlite3_finalize(st);
        char* end = nullptr;
        const long n = std::strtol(format.c_str(), &end, 10);
        if (rc != SQLITE_DONE) why = name + " is damaged";
        else if (format.empty() || !end || *end != '\0' || n < 1) why = name + " has no take format this Magerie knows";
        else if (n > take::kFormat) {
            why = name + " is from a newer Magerie (take format " + std::to_string(n) + "; this one reads " +
                  std::to_string(take::kOldestFormat) + " to " + std::to_string(take::kFormat) + ")";
        } else if (n < take::kOldestFormat) {
            why = name + " is from an older Magerie (take format " + std::to_string(n) + "; this one reads " +
                  std::to_string(take::kOldestFormat) + " to " + std::to_string(take::kFormat) + ")";
        }
        // A take still being written: a replay's reads would hold the
        // writer's locks past its busy timeout and stop it as a failure.
        if (why.empty()) {
            st = nullptr;
            if (sqlite3_prepare_v2(db, "SELECT value FROM take_meta WHERE key = 'state'", -1, &st, nullptr) == SQLITE_OK &&
                sqlite3_step(st) == SQLITE_ROW) {
                const auto* v = reinterpret_cast<const char*>(sqlite3_column_text(st, 0));
                if (v && std::strcmp(v, "recording") == 0) why = name + " is still being recorded";
            }
            sqlite3_finalize(st);
        }
    }
    sqlite3_close(db);
    return why;
}

std::string ReplayRefusal(const std::string& path) {
    std::string why = TakeRefusal(path);
    if (!why.empty()) return why;
    ::sqlite3* db = OpenTake(path);
    if (!db) return "";
    sqlite3_stmt* st = nullptr;
    if (sqlite3_prepare_v2(db, "SELECT 1 FROM take_meta WHERE key = 'board' AND value = 'none'", -1, &st, nullptr) == SQLITE_OK &&
        sqlite3_step(st) == SQLITE_ROW) {
        why = "This recording has no board in it.";
    }
    sqlite3_finalize(st);
    sqlite3_close(db);
    return why;
}

std::string ReadTakeMetaJson(const std::string& path) {
    ::sqlite3* db = OpenTake(path);
    if (!db) return "";
    std::string out;
    sqlite3_stmt* st = nullptr;
    if (HasTable(db, "take_meta") && sqlite3_prepare_v2(db, "SELECT key, value FROM take_meta ORDER BY key", -1, &st, nullptr) == SQLITE_OK) {
        out = "{";
        bool first = true;
        while (sqlite3_step(st) == SQLITE_ROW) {
            const auto* k = reinterpret_cast<const char*>(sqlite3_column_text(st, 0));
            const auto* v = reinterpret_cast<const char*>(sqlite3_column_text(st, 1));
            if (!first) out += ",";
            first = false;
            out += json::Quote(k ? k : "") + ":" + json::Quote(v ? v : "");
        }
        out += "}";
        sqlite3_finalize(st);
    }
    sqlite3_close(db);
    return out;
}

TakeReader::~TakeReader() {
    if (_db && _owned) sqlite3_close(_db);
}

bool TakeReader::Open(const std::string& path) {
    if (_db && _owned) sqlite3_close(_db);
    _db = OpenTake(path);
    _owned = true;
    Reset();
    return _db != nullptr;
}

void TakeReader::Attach(::sqlite3* db) {
    if (_db && _owned) sqlite3_close(_db);
    _db = db;
    _owned = false;
    Reset();
}

void TakeReader::Reset() {
    _damage.clear();
    _params.clear();
    _pathLoaded = false;
    _recordings.clear();
    _path.clear();
}

void TakeReader::LoadPath() {
    if (_pathLoaded || !_db) return;
    _pathLoaded = true;
    sqlite3_stmt* st = nullptr;
    if (HasTable(_db, "take_segments")) {
        if (sqlite3_prepare_v2(_db, "SELECT id, parent, at_ms, end_ms, started, board FROM take_segments ORDER BY id", -1, &st, nullptr) != SQLITE_OK) {
            Damaged("take_segments cannot be read");
        } else {
            int rc;
            while ((rc = sqlite3_step(st)) == SQLITE_ROW) {
                take::Recording r;
                r.id = sqlite3_column_int64(st, 0);
                r.parent = sqlite3_column_int64(st, 1);
                r.atMs = sqlite3_column_double(st, 2);
                r.endMs = sqlite3_column_double(st, 3);
                r.started = std::string(Text(st, 4));
                r.board = std::string(Text(st, 5));
                _recordings.push_back(std::move(r));
            }
            if (rc != SQLITE_DONE) Damaged(sqlite3_errmsg(_db));
            sqlite3_finalize(st);
            st = nullptr;
        }
    }
    // Recording 1's length is the take's end (take_meta), which a format 2
    // take and a take still being written keep there.
    const double metaEnd = [&] {
        const auto v = Meta("endMs");
        return v ? std::strtod(v->c_str(), nullptr) : 0.0;
    }();
    auto first = std::find_if(_recordings.begin(), _recordings.end(), [](const take::Recording& r) { return r.id == 1; });
    if (first == _recordings.end()) _recordings.insert(_recordings.begin(), take::Recording{});
    first = std::find_if(_recordings.begin(), _recordings.end(), [](const take::Recording& r) { return r.id == 1; });
    if (first->endMs <= 0) first->endMs = metaEnd;
    std::vector<std::string> edits;
    if (HasTable(_db, "take_edits") && sqlite3_prepare_v2(_db, "SELECT json FROM take_edits ORDER BY seq", -1, &st, nullptr) == SQLITE_OK) {
        while (sqlite3_step(st) == SQLITE_ROW) edits.emplace_back(Text(st, 0));
        sqlite3_finalize(st);
    }
    _path = take::PlayedPath(_recordings, take::RecordingsOff(edits));
}

const std::vector<take::Recording>& TakeReader::Recordings() {
    LoadPath();
    return _recordings;
}

const std::vector<take::PathSpan>& TakeReader::Path() {
    LoadPath();
    return _path;
}

double TakeReader::PathEndMs() {
    LoadPath();
    if (_path.empty()) return 0;
    const auto& last = _path.back();
    for (const auto& r : _recordings) {
        if (r.id == last.recording) return last.shiftMs + r.endMs;
    }
    return last.shiftMs;
}

bool TakeReader::EachOnPath(const char* table, const char* columns, const std::function<void(::sqlite3_stmt*, double, int64_t)>& row) {
    if (!_db || !HasTable(_db, table)) return false;
    LoadPath();
    // A format 2 take has no seg: its rows are recording 1's.
    const bool seg = HasColumn(_db, table, "seg");
    for (const auto& span : _path) {
        if (!seg && span.recording != 1) continue;
        const bool bounded = std::isfinite(span.toMs);
        // A recording's rows up to and at the point a punch-in takes over:
        // the player had dispatched those (t <= now) at the press.
        const std::string sql = std::string("SELECT ") + columns + " FROM " + table + " WHERE t >= ?1" + (bounded ? " AND t <= ?2" : "") +
                                (seg ? " AND seg = ?3" : "") + " ORDER BY seq";
        sqlite3_stmt* st = nullptr;
        if (sqlite3_prepare_v2(_db, sql.c_str(), -1, &st, nullptr) != SQLITE_OK) {
            Damaged(sqlite3_errmsg(_db));
            return false;
        }
        sqlite3_bind_double(st, 1, span.fromMs);
        if (bounded) sqlite3_bind_double(st, 2, span.toMs);
        if (seg) sqlite3_bind_int64(st, 3, span.recording);
        int rc;
        while ((rc = sqlite3_step(st)) == SQLITE_ROW) row(st, span.shiftMs, span.recording);
        if (rc != SQLITE_DONE) Damaged(sqlite3_errmsg(_db));
        sqlite3_finalize(st);
    }
    return true;
}

bool TakeReader::Has(take::Table table) const { return _db && HasTable(_db, take::TableName(table)); }

bool TakeReader::Each(take::Table table, const std::function<void(const StoredRow&)>& row) {
    return EachOnPath(take::TableName(table), "seq, t, kind, json", [&](sqlite3_stmt* st, double shift, int64_t recording) {
        row({sqlite3_column_int64(st, 0), sqlite3_column_double(st, 1) + shift, Text(st, 2), Text(st, 3), shift, recording});
    });
}

bool TakeReader::EachInput(const std::function<void(const take::InputRow&)>& row) {
    return Each(take::Table::Input, [&](const StoredRow& r) {
        if (auto decoded = take::DecodeInput(r.json)) {
            decoded->t += r.shiftMs;
            row(*decoded);
        }
        else Unreadable(take::Table::Input, r.seq);
    });
}

bool TakeReader::EachDelta(const std::function<void(const take::DeltaRow&)>& row) {
    return Each(take::Table::Deltas, [&](const StoredRow& r) {
        if (auto decoded = take::DecodeDelta(r.json)) {
            decoded->t += r.shiftMs;
            row(*decoded);
        }
        else Unreadable(take::Table::Deltas, r.seq);
    });
}

bool TakeReader::EachUi(const std::function<void(const take::UiRow&)>& row) {
    return Each(take::Table::Ui, [&](const StoredRow& r) {
        if (auto decoded = take::DecodeUi(r.json)) {
            decoded->t += r.shiftMs;
            row(*decoded);
        }
        else Unreadable(take::Table::Ui, r.seq);
    });
}

bool TakeReader::EachKeyframe(const std::function<void(const take::KeyframeRow&)>& row) {
    return Each(take::Table::Keyframes, [&](const StoredRow& r) {
        if (auto decoded = take::DecodeKeyframe(r.json)) {
            decoded->t += r.shiftMs;
            row(*decoded);
        }
        else Unreadable(take::Table::Keyframes, r.seq);
    });
}

std::optional<std::string> TakeReader::Recoded(take::Table table, int64_t seq, std::string_view json, double shiftMs) {
    const take::ParamsResolver resolve = [this](const std::string& hash) { return Params(hash); };
    auto out = take::Recode(table, json, &resolve, shiftMs);
    if (!out) Unreadable(table, seq);
    return out;
}

void TakeReader::Verify() {
    for (take::Table table : {take::Table::Deltas, take::Table::Checkpoints, take::Table::Keyframes}) {
        // A missing table reads as no rows: a take with none written.
        Each(table, [&](const StoredRow& r) { Recoded(table, r.seq, r.json, r.shiftMs); });
        if (!_damage.empty()) return;
    }
}

std::optional<std::string> TakeReader::Meta(const std::string& key) {
    if (!_db) return std::nullopt;
    sqlite3_stmt* st = nullptr;
    if (sqlite3_prepare_v2(_db, "SELECT value FROM take_meta WHERE key = ?", -1, &st, nullptr) != SQLITE_OK) return std::nullopt;
    sqlite3_bind_text(st, 1, key.c_str(), -1, SQLITE_TRANSIENT);
    std::optional<std::string> out;
    const int rc = sqlite3_step(st);
    if (rc == SQLITE_ROW) {
        const auto* v = reinterpret_cast<const char*>(sqlite3_column_text(st, 0));
        out = std::string(v ? v : "");
    } else if (rc != SQLITE_DONE) {
        Damaged(sqlite3_errmsg(_db));
    }
    sqlite3_finalize(st);
    return out;
}

std::optional<std::string> TakeReader::Params(const std::string& hash) {
    if (auto it = _params.find(hash); it != _params.end()) return it->second;
    if (!_db) return std::nullopt;
    sqlite3_stmt* st = nullptr;
    if (sqlite3_prepare_v2(_db, "SELECT json FROM take_params WHERE hash = ?", -1, &st, nullptr) != SQLITE_OK) {
        Damaged("take_params cannot be read");
        return std::nullopt;
    }
    sqlite3_bind_text(st, 1, hash.c_str(), -1, SQLITE_TRANSIENT);
    std::optional<std::string> out;
    const int rc = sqlite3_step(st);
    if (rc == SQLITE_ROW) {
        const auto* v = reinterpret_cast<const char*>(sqlite3_column_text(st, 0));
        out = std::string(v ? v : "");
        _params.emplace(hash, *out);
    } else {
        // A hash a row names and take_params lacks: the take lost a write.
        Damaged(rc == SQLITE_DONE ? "params " + hash + " are missing" : sqlite3_errmsg(_db));
    }
    sqlite3_finalize(st);
    return out;
}

bool TakeReader::EachPayload(const std::function<void(const PayloadRow&)>& row) {
    return EachOnPath("take_payloads", "seq, t, kind, name, hash, size", [&](sqlite3_stmt* st, double shift, int64_t) {
        row({sqlite3_column_int64(st, 0), sqlite3_column_double(st, 1) + shift, std::string(Text(st, 2)), std::string(Text(st, 3)),
             std::string(Text(st, 4)), sqlite3_column_int64(st, 5)});
    });
}

void TakeReader::EachChunk(const std::string& hash, const std::function<void(const char* data, size_t size)>& chunk) {
    if (!_db) return;
    sqlite3_stmt* st = nullptr;
    if (sqlite3_prepare_v2(_db, "SELECT data FROM take_chunks WHERE hash = ? ORDER BY n", -1, &st, nullptr) != SQLITE_OK) {
        Damaged(sqlite3_errmsg(_db));
        return;
    }
    sqlite3_bind_text(st, 1, hash.c_str(), -1, SQLITE_TRANSIENT);
    int rc;
    while ((rc = sqlite3_step(st)) == SQLITE_ROW) {
        chunk(static_cast<const char*>(sqlite3_column_blob(st, 0)), static_cast<size_t>(sqlite3_column_bytes(st, 0)));
    }
    if (rc != SQLITE_DONE) Damaged(sqlite3_errmsg(_db));
    sqlite3_finalize(st);
}

std::optional<std::string> TakeReader::CursorPng(const std::string& hash) {
    if (!_db) return std::nullopt;
    sqlite3_stmt* st = nullptr;
    if (sqlite3_prepare_v2(_db, "SELECT png FROM take_cursors WHERE hash = ?", -1, &st, nullptr) != SQLITE_OK) return std::nullopt;
    sqlite3_bind_text(st, 1, hash.c_str(), -1, SQLITE_TRANSIENT);
    std::optional<std::string> png;
    if (sqlite3_step(st) == SQLITE_ROW) {
        png = std::string(static_cast<const char*>(sqlite3_column_blob(st, 0)), static_cast<size_t>(sqlite3_column_bytes(st, 0)));
    }
    sqlite3_finalize(st);
    return png;
}

std::optional<std::string> TakeReader::CellsJson(const std::string& table) {
    if (!_db || table.rfind("take_", 0) != 0) return std::nullopt;
    for (char ch : table) {
        if (!(ch == '_' || (ch >= 'a' && ch <= 'z'))) return std::nullopt;
    }
    sqlite3_stmt* st = nullptr;
    const std::string sql = "SELECT * FROM " + table + " ORDER BY rowid";
    if (sqlite3_prepare_v2(_db, sql.c_str(), -1, &st, nullptr) != SQLITE_OK) return std::nullopt;
    std::string out = "[";
    while (sqlite3_step(st) == SQLITE_ROW) {
        out += out.size() > 1 ? ",{" : "{";
        const int cols = sqlite3_column_count(st);
        for (int i = 0; i < cols; ++i) {
            const char* name = sqlite3_column_name(st, i);
            out += (i ? "," : "") + take::Quote(name ? name : "?") + ":";
            switch (sqlite3_column_type(st, i)) {
                case SQLITE_INTEGER: out += std::to_string(sqlite3_column_int64(st, i)); break;
                case SQLITE_FLOAT: out += take::Number(sqlite3_column_double(st, i), 6); break;
                case SQLITE_TEXT: {
                    const auto* s = reinterpret_cast<const char*>(sqlite3_column_text(st, i));
                    out += take::Quote(std::string(s ? s : "", static_cast<size_t>(sqlite3_column_bytes(st, i))));
                    break;
                }
                case SQLITE_BLOB: out += std::to_string(sqlite3_column_bytes(st, i)); break;
                default: out += "null"; break;
            }
        }
        out += "}";
    }
    sqlite3_finalize(st);
    return out + "]";
}

void TakeReader::Damaged(const std::string& why) {
    if (_damage.empty()) _damage = why;
}

void TakeReader::Unreadable(take::Table table, int64_t seq) {
    Damaged(std::string("row ") + std::to_string(seq) + " of " + take::TableName(table) + " does not read");
}

bool CloneTakeBoard(const std::string& mgrPath, const std::string& scratchPath, std::string* error) {
    auto fail = [&](const std::string& why) {
        if (error) *error = why;
        return false;
    };
    if (std::string why = ReplayRefusal(mgrPath); !why.empty()) return fail(why);
    std::error_code ec;
    const auto dest = std::filesystem::path(OsFsPath(scratchPath));
    if (std::filesystem::exists(dest, ec)) return fail(scratchPath + " exists already");
    std::filesystem::create_directories(dest.parent_path(), ec);
    if (ec) return fail("cannot make the folder for " + scratchPath + ": " + ec.message());
    auto copied = GetFileSystem().CopyFileData(mgrPath, scratchPath, nullptr, false);
    if (auto* err = std::get_if<FSError>(&copied)) return fail("cannot copy the take's board: " + err->message);
    return true;
}

} // namespace magerie
