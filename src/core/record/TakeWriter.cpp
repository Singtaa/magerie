#include "record/TakeWriter.h"

#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "input/PointerEvent.h"
#include "json/Json.h"
#include "record/TakeFile.h"
#include "record/TakeTimeline.h"
#include "storage/Sha256.h"
#include "storage/SqliteFile.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cmath>
#include <cstdlib>
#include <condition_variable>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <map>
#include <mutex>
#include <set>
#include <thread>
#include <type_traits>
#include <variant>

namespace magerie {

namespace {

// A payload goes to the file this many bytes at a time: a large paste never
// sits in memory whole, and no chunk nears SQLite's 1 GB value limit.
constexpr size_t kChunkBytes = 8u << 20;
std::atomic<size_t> gChunkBytes{kChunkBytes};
// The rows and in-memory payloads waiting for the disk, at most: past it the
// disk cannot keep up, and the take fails rather than grow without bound
// (or keep a take with holes).
constexpr size_t kQueueCapBytes = 256ull << 20;
std::atomic<size_t> gQueueCapBytes{kQueueCapBytes};
std::atomic<bool> gFailWrites{false};
std::atomic<bool> gFailNextPayload{false};
// A take's liveness, across instances (#1123): its writer holds an OS lock
// on "<take>.lock" from the reservation to the take's end, and the OS drops
// it however the process ends. Not on the take file itself: a second
// handle's lock there would block SQLite's reads on Windows (LockFileEx is
// mandatory) and closing it would drop SQLite's own locks on the Mac (POSIX
// locks belong to the process).
std::string LockPath(const std::string& path) { return path + ".lock"; }

// The takes this process reserved or writes now, each with its lock.
struct Live {
    std::unique_ptr<FileLock> lock;
    bool writing = false;
};
std::mutex gLiveMu;
std::map<std::string, Live> gLive;
// A reservation's file and its live hold, made as one step, so a recovery
// on another thread never finds the file before the hold; and one recovery
// at a time (two windows' launches).
std::mutex gReserveMu;
std::mutex gRecoverMu;

std::string LiveKey(const std::string& path) {
    std::error_code ec;
    auto canon = std::filesystem::weakly_canonical(std::filesystem::path(OsFsPath(path)), ec);
    return ec ? path : canon.string();
}

// Takes `path`'s lock for this process (kept if held already). False when
// another instance holds it.
bool HoldLive(const std::string& path, bool writing) {
    std::lock_guard<std::mutex> guard(gLiveMu);
    auto [it, fresh] = gLive.try_emplace(LiveKey(path));
    if (fresh) {
        it->second.lock = GetFileSystem().TryLockFile(LockPath(path));
        if (!it->second.lock) {
            gLive.erase(it);
            return false;
        }
    }
    it->second.writing = it->second.writing || writing;
    return true;
}

// The lock goes, and its file unless a crash is being played (the file
// stays as a dead process leaves it).
void ReleaseLive(const std::string& path, bool keepLockFile = false) {
    {
        std::lock_guard<std::mutex> guard(gLiveMu);
        if (gLive.erase(LiveKey(path)) == 0) return;
    }
    if (!keepLockFile) GetFileSystem().Delete(LockPath(path));
}

bool IsLive(const std::string& path) {
    std::lock_guard<std::mutex> guard(gLiveMu);
    return gLive.count(LiveKey(path)) > 0;
}

// sqlite3_step, failing as on a full disk while the test seam is on.
int Step(sqlite3_stmt* st) {
    if (gFailWrites.load()) return SQLITE_FULL;
    return sqlite3_step(st);
}

int Exec(::sqlite3* db, const char* sql) {
    if (gFailWrites.load() && std::strncmp(sql, "ROLLBACK", 8) != 0) return SQLITE_FULL;
    return sqlite3_exec(db, sql, nullptr, nullptr, nullptr);
}

// A failed write in words.
std::string WhyFailed(::sqlite3* db, int rc) {
    if (rc == SQLITE_FULL) return "the disk is full";
    if (rc == SQLITE_TOOBIG) return "a payload is too large";
    if (rc == SQLITE_IOERR || (rc & 0xff) == SQLITE_IOERR) return "the disk could not be written";
    const char* msg = db ? sqlite3_errmsg(db) : nullptr;
    return msg && *msg && rc == sqlite3_errcode(db) ? msg : sqlite3_errstr(rc);
}

int SetMeta(::sqlite3* db, const std::string& key, const std::string& value) {
    sqlite3_stmt* st = nullptr;
    int rc = sqlite3_prepare_v2(db, "INSERT OR REPLACE INTO take_meta (key, value) VALUES (?, ?)", -1, &st, nullptr);
    if (rc != SQLITE_OK) return rc;
    sqlite3_bind_text(st, 1, key.c_str(), -1, SQLITE_TRANSIENT);
    sqlite3_bind_text(st, 2, value.c_str(), static_cast<int>(value.size()), SQLITE_TRANSIENT);
    rc = Step(st);
    sqlite3_finalize(st);
    return rc == SQLITE_DONE ? SQLITE_OK : rc;
}

std::optional<std::string> Meta(::sqlite3* db, const char* key) {
    sqlite3_stmt* st = nullptr;
    if (sqlite3_prepare_v2(db, "SELECT value FROM take_meta WHERE key = ?", -1, &st, nullptr) != SQLITE_OK) return std::nullopt;
    sqlite3_bind_text(st, 1, key, -1, SQLITE_STATIC);
    std::optional<std::string> out;
    if (sqlite3_step(st) == SQLITE_ROW) {
        const auto* v = reinterpret_cast<const char*>(sqlite3_column_text(st, 0));
        out = v ? v : "";
    }
    sqlite3_finalize(st);
    return out;
}

// The file has take_meta, or cannot say (a damaged schema): a take's
// identity, written at Record, is never deleted for want of reading it.
bool HasTakeMeta(::sqlite3* db) {
    sqlite3_stmt* st = nullptr;
    if (sqlite3_prepare_v2(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'take_meta'", -1, &st, nullptr) != SQLITE_OK) {
        return true;
    }
    const int rc = sqlite3_step(st);
    sqlite3_finalize(st);
    return rc != SQLITE_DONE;
}

bool Exists(const std::string& path) {
    std::error_code ec;
    return std::filesystem::exists(std::filesystem::path(OsFsPath(path)), ec);
}

std::string BaseName(const std::string& path) {
    const size_t cut = path.find_last_of("/\\");
    return cut == std::string::npos ? path : path.substr(cut + 1);
}

// The keys take_meta holds for the recorder; JS's meta does not set them.
bool IsRecorderKey(std::string_view key) {
    return key == "format" || key == "startWallClock" || key == "state" || key == "endMs" || key == "stoppedBy" ||
           key == "counts" || key == "cost" || key == "saveBeside" || key == "error" || key == "punchInto" || key == "punchParent" ||
           key == "punchAtMs" || key == "punchIdentity" || key == "commandKey" || key == "dialogs" || key == "board";
}

// The first of name(1), name(2), ... this process creates, exclusively, so
// two windows (or two apps) never take the same file: an empty file there
// is the reservation. "" with `error` set when none can be made.
constexpr int kMaxTakeNumber = 100000;
std::string Reserve(const std::function<std::string(int)>& name, std::string& error, int first = 1) {
    for (int n = std::max(1, first); n < kMaxTakeNumber; ++n) {
        const std::string candidate = name(n);
        auto made = GetFileSystem().CreateExclusive(candidate, "", false);
        if (auto* err = std::get_if<FSError>(&made)) {
            error = "cannot make " + candidate + ": " + err->message;
            return "";
        }
        if (std::get<bool>(made)) return candidate;
    }
    error = "no free name for " + name(1);
    return "";
}

bool HoldsTake(const std::string& path) {
    ::sqlite3* db = nullptr;
    bool has = false;
    if (OpenSqliteFile(path, &db, SQLITE_OPEN_READONLY) == SQLITE_OK) {
        sqlite3_stmt* st = nullptr;
        if (sqlite3_prepare_v2(db, "SELECT 1 FROM sqlite_master WHERE name = 'take_input'", -1, &st, nullptr) == SQLITE_OK) {
            has = sqlite3_step(st) == SQLITE_ROW;
            sqlite3_finalize(st);
        }
    }
    if (db) sqlite3_close(db);
    return has;
}

// "<saveBeside> N.mgr", the first free N from `first`, taken exclusively and
// then replaced by the take in one rename. Returns where the take is.
std::string MoveBeside(const std::string& path, const std::string& saveBeside, std::string& moveError, int first = 1) {
    if (saveBeside.empty()) return path;
    std::string why;
    const std::string dest = Reserve([&](int n) { return saveBeside + " " + std::to_string(n) + ".mgr"; }, why, first);
    if (dest.empty()) {
        moveError = "the take stays at " + path + ": " + why;
        return path;
    }
    const auto renamed = GetFileSystem().RenameOver(path, dest);
    if (!std::get_if<FSError>(&renamed)) return dest;
    // Another volume: copy over the reservation, then drop the original.
    auto copied = GetFileSystem().CopyFileData(path, dest, nullptr, true);
    if (std::get_if<FSError>(&copied)) {
        GetFileSystem().Delete(dest);
        moveError = "the take stays at " + path + ": cannot write " + dest;
        return path;
    }
    GetFileSystem().Delete(path);
    return dest;
}

// A finished take to where it goes: a punch-in's into its take (TakeFold.h),
// or on its own beside it when that cannot be; any other beside its board.
std::string Place(const std::string& path, const std::string& saveBeside, const PunchIn& punch, TakeWriter::Finished& out) {
    if (punch.take.empty()) return MoveBeside(path, saveBeside, out.moveError);
    const FoldOutcome fold = FoldRecording(path, punch);
    out.recording = fold.recording;
    if (fold.folded) {
        out.foldedInto = punch.take;
        GetFileSystem().Delete(path);
        return punch.take;
    }
    out.onItsOwn = true;
    out.foldError = fold.why;
    return MoveBeside(path, fold.ownStem, out.moveError, static_cast<int>(fold.recording));
}

// A punch-in's fields from take_meta (a recovered take's); empty `take` for
// a take that is not one.
PunchIn PunchOf(::sqlite3* db) {
    PunchIn punch;
    punch.take = Meta(db, "punchInto").value_or("");
    if (punch.take.empty()) return punch;
    punch.parent = std::strtoll(Meta(db, "punchParent").value_or("1").c_str(), nullptr, 10);
    punch.atMs = std::strtod(Meta(db, "punchAtMs").value_or("0").c_str(), nullptr);
    punch.identity = Meta(db, "punchIdentity").value_or("");
    return punch;
}

std::string CountsJson(const std::vector<std::pair<std::string, uint64_t>>& counts, size_t timeline) {
    std::string out = "{";
    for (const auto& [name, n] : counts) out += (out.size() > 1 ? "," : "") + json::Quote(name) + ":" + std::to_string(n);
    return out + (out.size() > 1 ? "," : "") + "\"timeline\":" + std::to_string(timeline) + "}";
}

// The finish, on an open take: the readable layer from its rows, then the
// rest of take_meta, in one checked transaction; closes `db`. False when the
// disk refused it: the take stays "recording", for the next launch.
bool FinishFile(::sqlite3* db, const std::string& path, const std::string& startWallClock, const TakeWriter::FinishOptions& options,
                const std::string& state, TakeWriter::Finished& out) {
    TakeReader reader;
    reader.Attach(db);
    const TakeTimeline timeline = BuildTakeTimeline(reader, options.endMs, BaseName(path), startWallClock);
    out.countsJson = CountsJson(options.counts, timeline.lines.size());
    int rc = Exec(db, "BEGIN IMMEDIATE");
    sqlite3_stmt* st = nullptr;
    if (rc == SQLITE_OK) {
        rc = sqlite3_prepare_v2(db, "INSERT INTO take_timeline (t, t_end, kind, text, count) VALUES (?, ?, ?, ?, ?)", -1, &st, nullptr);
        for (size_t i = 0; rc == SQLITE_OK && i < timeline.lines.size(); ++i) {
            const auto& l = timeline.lines[i];
            sqlite3_bind_double(st, 1, l.t);
            sqlite3_bind_double(st, 2, l.tEnd);
            sqlite3_bind_text(st, 3, l.kind.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(st, 4, l.text.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_int(st, 5, l.count);
            const int step = Step(st);
            if (step != SQLITE_DONE) rc = step;
            sqlite3_reset(st);
        }
        sqlite3_finalize(st);
    }
    if (rc == SQLITE_OK) {
        rc = sqlite3_prepare_v2(db, "INSERT OR REPLACE INTO take_text (name, text) VALUES ('timeline.md', ?)", -1, &st, nullptr);
        if (rc == SQLITE_OK) {
            sqlite3_bind_text(st, 1, timeline.markdown.c_str(), static_cast<int>(timeline.markdown.size()), SQLITE_TRANSIENT);
            const int step = Step(st);
            if (step != SQLITE_DONE) rc = step;
            sqlite3_finalize(st);
        }
    }
    const std::string finalState = out.complete ? state : "incomplete";
    for (const auto& [key, value] : std::vector<std::pair<std::string, std::string>>{
             {"endMs", take::Number(options.endMs, 3)},
             {"stoppedBy", options.stoppedBy},
             {"counts", out.countsJson},
             {"cost", options.costJson.empty() ? "{}" : options.costJson},
             {"state", finalState},
         }) {
        if (rc == SQLITE_OK) rc = SetMeta(db, key, value);
    }
    if (rc == SQLITE_OK && !out.error.empty()) rc = SetMeta(db, "error", out.error);
    if (rc == SQLITE_OK) rc = Exec(db, "COMMIT");
    const bool written = rc == SQLITE_OK;
    if (!written) {
        const std::string why = WhyFailed(db, rc);
        Exec(db, "ROLLBACK");
        out.complete = false;
        if (out.error.empty()) out.error = why;
    }
    sqlite3_close(db);
    return written;
}

} // namespace

// A row waiting for the disk: encoded already (a ui note, a row from a
// test), or typed, encoded on the writer thread.
struct TakeWriter::QueuedRow {
    int table = 0;
    double t = 0;
    std::string kind;  // "" for a typed row: its Kind
    std::variant<std::string, take::InputRow, take::DeltaRow, take::CheckpointRow, take::KeyframeRow> body;

    // The row's kind and JSON as the table stores them.
    std::pair<std::string, std::string> Encoded() const {
        return std::visit(
            [this](const auto& b) -> std::pair<std::string, std::string> {
                using B = std::decay_t<decltype(b)>;
                if constexpr (std::is_same_v<B, std::string>) return {kind, b};
                else if constexpr (std::is_same_v<B, take::InputRow> || std::is_same_v<B, take::DeltaRow>)
                    return {take::Kind(b.body), take::Encode(b)};
                else if constexpr (std::is_same_v<B, take::CheckpointRow>) return {"checkpoint", take::Encode(b)};
                else return {"keyframe", take::Encode(b)};
            },
            body);
    }
};

struct TakeWriter::Queue {
    std::deque<QueuedRow> rows;
    std::deque<Payload> payloads;
    std::deque<Cursor> cursors;
    std::deque<std::pair<std::string, std::string>> params;  // hash, json
    std::mutex mu;
    std::condition_variable cv;
    bool stop = false;
    bool abandon = false;
    std::optional<FinishOptions> finish;
    std::function<void(const Finished&)> done;
    Finished finished;
    std::thread thread;
    std::mutex failMu;
    std::string failReason;
    size_t bytes = 0;  // what waits in rows, payloads, cursors and params
    // A board JS is still writing (OpenOptions::boardPending).
    enum class Board { None, Pending, Ready, Failed } board = Board::None;
    std::string boardError;
};

std::string TakeWriter::ResultJson(const Finished& f) {
    std::string out = "{\"path\":" + json::Quote(f.path) + ",\"endMs\":" + take::Number(f.endMs, 3) + ",\"stoppedBy\":" +
                      json::Quote(f.stoppedBy) + ",\"startWallClock\":" + json::Quote(f.startWallClock) +
                      ",\"counts\":" + (f.countsJson.empty() ? "{}" : f.countsJson) + ",\"complete\":" + (f.complete ? "true" : "false");
    if (!f.error.empty()) out += ",\"error\":" + json::Quote(f.error);
    if (!f.moveError.empty()) out += ",\"moveError\":" + json::Quote(f.moveError);
    if (f.failed) out += ",\"failed\":true";
    if (!f.foldedInto.empty()) out += ",\"foldedInto\":" + json::Quote(f.foldedInto) + ",\"recording\":" + std::to_string(f.recording);
    if (f.onItsOwn) out += ",\"onItsOwn\":true,\"recording\":" + std::to_string(f.recording) + ",\"foldError\":" + json::Quote(f.foldError);
    if (!f.lost.empty()) {
        out += ",\"lost\":[";
        for (size_t i = 0; i < f.lost.size(); ++i) out += (i ? "," : "") + json::Quote(f.lost[i]);
        out += "]";
    }
    return out + "}";
}

void TakeWriter::SetChunkBytesForTests(size_t bytes) { gChunkBytes = bytes ? bytes : kChunkBytes; }
void TakeWriter::SetQueueCapForTests(size_t bytes) { gQueueCapBytes = bytes ? bytes : kQueueCapBytes; }

// Under q.mu: counts `bytes` in, and false (the take failed) past the cap.
bool TakeWriter::Queued(size_t bytes) {
    if (_failed) return false;
    _queue->bytes += bytes;
    if (_queue->bytes <= gQueueCapBytes.load()) return true;
    _overflowed = true;
    return false;
}

void TakeWriter::FailIfOverflowed() {
    if (_overflowed.exchange(false)) {
        Fail("the disk cannot keep up: " + std::to_string(gQueueCapBytes.load() >> 20) + " MB waited to be written");
    }
}
void TakeWriter::FailWritesForTests(bool on) { gFailWrites = on; }
void TakeWriter::FailNextPayloadForTests() { gFailNextPayload = true; }

namespace {

// One statement on a take opened for writing, its text values bound in
// order (the tests' edits of a finished take).
bool RunOnTake(const std::string& path, const std::string& sql, const std::vector<std::string>& values) {
    sqlite3* db = nullptr;
    if (OpenSqliteFile(path, &db, SQLITE_OPEN_READWRITE) != SQLITE_OK) {
        if (db) sqlite3_close(db);
        return false;
    }
    sqlite3_stmt* st = nullptr;
    bool ok = sqlite3_prepare_v2(db, sql.c_str(), -1, &st, nullptr) == SQLITE_OK;
    for (size_t i = 0; ok && i < values.size(); ++i) {
        sqlite3_bind_text(st, static_cast<int>(i + 1), values[i].c_str(), -1, SQLITE_TRANSIENT);
    }
    if (ok) ok = sqlite3_step(st) == SQLITE_DONE;
    sqlite3_finalize(st);
    sqlite3_close(db);
    return ok;
}

} // namespace

bool TakeWriter::SetMetaForTests(const std::string& path, const std::string& key, const std::string& value) {
    return RunOnTake(path, "INSERT OR REPLACE INTO take_meta (key, value) VALUES (?, ?)", {key, value});
}

bool TakeWriter::AppendRowForTests(const std::string& path, take::Table table, const std::string& kind, const std::string& json) {
    const std::string name = take::TableName(table);
    return RunOnTake(path, "INSERT INTO " + name + " (t, kind, json) VALUES ((SELECT COALESCE(MAX(t), 0) FROM " + name + "), ?, ?)",
                     {kind, json});
}

std::unique_ptr<TakeWriter> TakeWriter::Open(OpenOptions options, std::string* error) {
    auto fail = [&](const std::string& why) {
        if (error) *error = why;
        return nullptr;
    };
    if (options.path.empty()) return fail("no take file");
    std::error_code ec;
    const auto file = std::filesystem::path(OsFsPath(options.path));
    std::filesystem::create_directories(file.parent_path(), ec);
    if (ec) return fail("cannot make the folder for " + options.path + ": " + ec.message());
    if (!options.cloneFrom.empty()) {
        // The clone lands in a file of the take's own, on the writer thread.
        std::string why;
        options.path = ReserveTakePath(options.path, why);
        if (options.path.empty()) return fail(why);
    } else if (Exists(options.path) && HoldsTake(options.path)) {
        return fail(options.path + " holds a take already");
    }
    // A punch-in: the take as the press saw it, and one punch-in a take.
    std::unique_ptr<FileLock> punchLock;
    std::string punchLockPath;
    if (!options.punch.take.empty()) {
        options.punch.identity = TakeFileIdentity(options.punch.take);
        // To the microsecond, as every take time.
        options.punch.atMs = std::round(options.punch.atMs * 1000.0) / 1000.0;
        if (options.punch.identity.empty()) return fail("This take is no longer where it was opened from.");
        punchLockPath = PunchLockPath(GetFileSystem().Dirname(options.path), options.punch.take);
        punchLock = GetFileSystem().TryLockFile(punchLockPath);
        if (!punchLock) return fail("This take is being recorded into in another window.");
    }
    if (!HoldLive(options.path, true)) return fail("another Magerie is writing " + options.path);
    std::unique_ptr<TakeWriter> writer(new TakeWriter(std::move(options)));
    writer->_punchLock = std::move(punchLock);
    writer->_punchLockPath = punchLockPath;
    return writer;
}

// The file made a take, on the writer thread, before any row: the board
// cloned in, the take's tables, take_meta with JS's fields at once (so a
// crash keeps the take's identity). False, failed, when it cannot be.
std::string TakeWriter::ReserveTakePath(const std::string& path, std::string& error) {
    std::string stem = path;
    if (stem.size() > 4 && stem.compare(stem.size() - 4, 4, ".mgr") == 0) stem.resize(stem.size() - 4);
    std::lock_guard<std::mutex> reserving(gReserveMu);
    const std::string reserved = Reserve([&](int n) { return n == 1 ? stem + ".mgr" : stem + " " + std::to_string(n) + ".mgr"; }, error);
    if (reserved.empty()) return reserved;
    if (!HoldLive(reserved, false)) {
        GetFileSystem().Delete(reserved);
        error = "another Magerie holds " + reserved;
        return "";
    }
    return reserved;
}

bool TakeWriter::ReleaseReservation(const std::string& path) {
    {
        std::lock_guard<std::mutex> guard(gLiveMu);
        auto it = gLive.find(LiveKey(path));
        if (it == gLive.end() || it->second.writing) return false;
    }
    GetFileSystem().Delete(path);
    ReleaseLive(path);
    return true;
}

bool TakeWriter::BoardReady(bool ok, const std::string& error) {
    {
        std::lock_guard<std::mutex> lock(_queue->mu);
        if (_queue->board != Queue::Board::Pending) return false;
        _queue->board = ok ? Queue::Board::Ready : Queue::Board::Failed;
        _queue->boardError = error.empty() ? "the board could not be written" : error;
    }
    _queue->cv.notify_all();
    return true;
}

bool TakeWriter::BoardPending() const {
    std::lock_guard<std::mutex> lock(_queue->mu);
    return _queue->board == Queue::Board::Pending;
}

bool TakeWriter::Prepare() {
    auto failed = [&](const std::string& why) {
        Fail(why);
        return false;
    };
    // A board JS is still writing: wait for it (a Stop meanwhile still
    // waits; a quit fails it first, TakeRecorder::FinishEnding).
    {
        std::unique_lock<std::mutex> lock(_queue->mu);
        _queue->cv.wait(lock, [this] { return _queue->board != Queue::Board::Pending || _queue->abandon; });
        if (_queue->abandon) return false;
        if (_queue->board == Queue::Board::Failed) {
            const std::string why = _queue->boardError;
            lock.unlock();
            return failed(why);
        }
    }
    if (!_options.cloneFrom.empty()) {
        auto copied = GetFileSystem().CopyFileData(_options.cloneFrom, _path, nullptr, false);
        if (auto* err = std::get_if<FSError>(&copied)) return failed("cannot copy the board: " + err->message);
    }
    if (OpenSqliteFile(_path, &_db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX) != SQLITE_OK) {
        const std::string why = _db ? sqlite3_errmsg(_db) : "out of memory";
        if (_db) sqlite3_close(_db);
        _db = nullptr;
        return failed("cannot open " + _path + ": " + why);
    }
    ::sqlite3* db = _db;
    sqlite3_busy_timeout(db, 2000);
    // The board's own DELETE journal, kept: a .mgr opens like a .mage.
    sqlite3_exec(db, "PRAGMA journal_mode = DELETE", nullptr, nullptr, nullptr);
    sqlite3_stmt* taken = nullptr;
    bool hasTake = false;
    if (sqlite3_prepare_v2(db, "SELECT 1 FROM sqlite_master WHERE name = 'take_input'", -1, &taken, nullptr) == SQLITE_OK) {
        hasTake = sqlite3_step(taken) == SQLITE_ROW;
        sqlite3_finalize(taken);
    }
    if (hasTake) return failed(_path + " holds a take already");
    char* schemaError = nullptr;
    if (sqlite3_exec(db, take::kSchema, nullptr, nullptr, &schemaError) != SQLITE_OK) {
        const std::string why = schemaError ? schemaError : "schema";
        sqlite3_free(schemaError);
        return failed("cannot write the take's tables: " + why);
    }
    // The take's identity now, so a crash keeps it: the format, when, JS's
    // fields (the app, the board), and where it goes.
    int rc = Exec(db, "BEGIN IMMEDIATE");
    for (const auto& [key, value] : std::vector<std::pair<std::string, std::string>>{
             {"format", std::to_string(take::kFormat)},
             {"startWallClock", _options.startWallClock},
             {"state", "recording"},
             {"saveBeside", _options.saveBeside},
             // Which modifier bit is the command key where it was recorded,
             // so a replay on the other platform plays Cmd+Z as its Ctrl+Z.
             {"commandKey", Modifier::Command == Modifier::Meta ? "meta" : "ctrl"},
             // Its dialogs' answers are in its input (dialog rows), so a
             // replay answers them and shows none; a take from before shows
             // them, as it always did (TakePlayer::AnswersDialogs).
             {"dialogs", "answered"},
         }) {
        if (rc == SQLITE_OK) rc = SetMeta(db, key, value);
    }
    if (_options.light && rc == SQLITE_OK) rc = SetMeta(db, "board", "none");
    // A punch-in's take, so a recovery folds it in as Stop would.
    for (const auto& [key, value] : std::vector<std::pair<std::string, std::string>>{
             {"punchInto", _options.punch.take},
             {"punchParent", std::to_string(_options.punch.parent)},
             {"punchAtMs", take::Number(_options.punch.atMs, 3)},
             {"punchIdentity", _options.punch.identity},
         }) {
        if (_options.punch.take.empty()) break;
        if (rc == SQLITE_OK) rc = SetMeta(db, key, value);
    }
    // The members view into `meta`: it outlives them.
    const std::string meta = _options.metaJson.empty() ? "{}" : _options.metaJson;
    std::vector<json::RawMember> members;
    if (json::ParseObjectMembers(meta, members)) {
        for (const auto& m : members) {
            if (rc != SQLITE_OK) break;
            if (IsRecorderKey(m.key)) continue;
            std::string v(m.value);
            json::Value parsed;
            if (json::Parse(v, parsed) && parsed.IsString()) v = parsed.AsString();
            rc = SetMeta(db, m.key, v);
        }
    }
    if (rc == SQLITE_OK) rc = Exec(db, "COMMIT");
    if (rc != SQLITE_OK) {
        const std::string why = WhyFailed(db, rc);
        Exec(db, "ROLLBACK");
        return failed("cannot write the take's meta: " + why);
    }
    return true;
}

TakeWriter::TakeWriter(OpenOptions options)
    : _path(options.path), _options(std::move(options)), _queue(std::make_unique<Queue>()) {
    if (_options.boardPending) _queue->board = Queue::Board::Pending;
    _queue->thread = std::thread([this] { Run(); });
}

TakeWriter::~TakeWriter() {
    {
        std::lock_guard<std::mutex> lock(_queue->mu);
        _queue->stop = true;
    }
    _queue->cv.notify_all();
    if (_queue->thread.joinable()) _queue->thread.join();
    if (_db) sqlite3_close(_db);
    ReleaseLive(_options.path);
}

std::string TakeWriter::StatsJson() const {
    char buf[256];
    std::snprintf(buf, sizeof buf,
                  "{\"commits\":%llu,\"payloads\":%llu,\"rows\":%llu,\"rowBytes\":%llu,\"payloadBytes\":%llu,\"writeMs\":%.3f,\"writeMaxMs\":%.3f}",
                  static_cast<unsigned long long>(_commits.load()), static_cast<unsigned long long>(_payloadCommits.load()), static_cast<unsigned long long>(_rowsWritten.load()),
                  static_cast<unsigned long long>(_rowBytes.load()), static_cast<unsigned long long>(_payloadBytes.load()),
                  _writeNs.load() / 1e6, _writeMaxNs.load() / 1e6);
    return buf;
}

void TakeWriter::PushRow(QueuedRow&& row, size_t bytes) {
    {
        std::lock_guard<std::mutex> lock(_queue->mu);
        if (Queued(bytes)) _queue->rows.push_back(std::move(row));
    }
    FailIfOverflowed();
}

void TakeWriter::Push(take::Table table, double t, std::string kind, std::string json) {
    const size_t bytes = kind.size() + json.size();
    PushRow({static_cast<int>(table), t, std::move(kind), std::move(json)}, bytes);
}

// What a typed row holds, near enough for the queue's cap: its encoded size
// is a small multiple of it.
void TakeWriter::Push(take::InputRow row) {
    const double t = row.t;
    size_t bytes = sizeof(take::InputRow);
    if (const auto* text = std::get_if<take::TextRow>(&row.body)) bytes += text->text.size();
    PushRow({static_cast<int>(take::Table::Input), t, {}, std::move(row)}, bytes);
}

void TakeWriter::Push(take::DeltaRow row) {
    const double t = row.t;
    const size_t bytes = sizeof(take::DeltaRow) + row.g.size() + row.id.size();
    PushRow({static_cast<int>(take::Table::Deltas), t, {}, std::move(row)}, bytes);
}

void TakeWriter::Push(take::CheckpointRow row) {
    const double t = row.t;
    const size_t bytes = sizeof(take::CheckpointRow) + row.rects.size() * 96 + row.hashes.size() * 96 + row.gone.size() * 48;
    PushRow({static_cast<int>(take::Table::Checkpoints), t, {}, std::move(row)}, bytes);
}

void TakeWriter::Push(take::KeyframeRow row) {
    const double t = row.t;
    size_t bytes = sizeof(take::KeyframeRow);
    for (const auto& g : row.graphs) bytes += g.nodes.size() * sizeof(take::KeyframeNode) + g.wires.size() * sizeof(take::KeyframeWire);
    PushRow({static_cast<int>(take::Table::Keyframes), t, {}, std::move(row)}, bytes);
}

void TakeWriter::Push(Payload&& payload) {
    {
        std::lock_guard<std::mutex> lock(_queue->mu);
        if (Queued(payload.bytes.size())) _queue->payloads.push_back(std::move(payload));
    }
    FailIfOverflowed();
}

void TakeWriter::Push(Cursor&& cursor) {
    {
        std::lock_guard<std::mutex> lock(_queue->mu);
        if (Queued(cursor.png.size())) _queue->cursors.push_back(std::move(cursor));
    }
    FailIfOverflowed();
}

void TakeWriter::PushParams(std::string hash, std::string json) {
    {
        std::lock_guard<std::mutex> lock(_queue->mu);
        if (Queued(hash.size() + json.size())) _queue->params.push_back({std::move(hash), std::move(json)});
    }
    FailIfOverflowed();
}

void TakeWriter::Fail(const std::string& reason) {
    if (_failed.exchange(true)) return;
    {
        std::lock_guard<std::mutex> lock(_queue->failMu);
        _queue->failReason = reason;
    }
    if (_options.onFailed) _options.onFailed(reason);
}

void TakeWriter::FinishAsync(FinishOptions options, std::function<void(const Finished&)> done) {
    {
        std::lock_guard<std::mutex> lock(_queue->mu);
        if (_queue->stop) return;
        _queue->finish = std::move(options);
        _queue->done = std::move(done);
        _queue->stop = true;
    }
    _queue->cv.notify_all();
}

const TakeWriter::Finished& TakeWriter::Wait() {
    if (_queue->thread.joinable()) _queue->thread.join();
    return _queue->finished;
}

void TakeWriter::Abandon() {
    {
        std::lock_guard<std::mutex> lock(_queue->mu);
        _queue->abandon = true;
        _queue->stop = true;
    }
    _queue->cv.notify_all();
    if (_queue->thread.joinable()) _queue->thread.join();
    if (_db) sqlite3_close(_db);
    _db = nullptr;
    // As a crash: the lock goes with the process, its file stays.
    ReleaseLive(_options.path, true);
}

void TakeWriter::Run() {
    const bool ready = Prepare();
    if (!ready) {
        // Not a take: the file goes, and the finish says why. Abandoned (a
        // crash, in tests), the file stays as a crash leaves it.
        if (_db) sqlite3_close(_db);
        _db = nullptr;
        bool abandoned = false;
        {
            std::lock_guard<std::mutex> lock(_queue->mu);
            abandoned = _queue->abandon;
        }
        if (!abandoned) GetFileSystem().Delete(_path);
    }
    // Statements only on a take's file (sqlite3_prepare_v2 wants a db).
    auto prep = [&](const char* sql, sqlite3_stmt** st) {
        if (_db) sqlite3_prepare_v2(_db, sql, -1, st, nullptr);
    };
    sqlite3_stmt* insert[take::kTableCount] = {};
    for (int i = 0; i < take::kTableCount; ++i) {
        const std::string sql = std::string("INSERT INTO ") + take::TableName(static_cast<take::Table>(i)) + " (t, kind, json) VALUES (?, ?, ?)";
        prep(sql.c_str(), &insert[i]);
    }
    sqlite3_stmt* cursor = nullptr;
    prep("INSERT OR IGNORE INTO take_cursors (hash, width, height, hx, hy, png) VALUES (?, ?, ?, ?, ?, ?)", &cursor);
    sqlite3_stmt* params = nullptr;
    prep("INSERT OR IGNORE INTO take_params (hash, json) VALUES (?, ?)", &params);
    sqlite3_stmt* payload = nullptr;
    prep("INSERT INTO take_payloads (t, kind, name, mime, hash, size) VALUES (?, ?, ?, ?, ?, ?)", &payload);
    sqlite3_stmt* chunk = nullptr;
    prep("INSERT INTO take_chunks (hash, n, data) VALUES ('pending', ?, ?)", &chunk);
    sqlite3_stmt* seen = nullptr;
    prep("SELECT 1 FROM take_chunks WHERE hash = ? AND n = 0", &seen);
    sqlite3_stmt* drop = nullptr;
    prep("DELETE FROM take_chunks WHERE hash = 'pending'", &drop);
    sqlite3_stmt* name = nullptr;
    prep("UPDATE take_chunks SET hash = ? WHERE hash = 'pending'", &name);
    bool prepared = cursor && params && payload && chunk && seen && drop && name;
    for (auto* st : insert) prepared = prepared && st;
    if (ready && !prepared) Fail("cannot write the take's tables: " + std::string(sqlite3_errmsg(_db)));

    // One payload, read and written a chunk at a time, hashed as it goes;
    // the same bytes again keep one copy. A file, or bytes past a chunk, in
    // a transaction of its own (`own`); small bytes in the caller's.
    auto writePayload = [&](Payload& p, bool own) -> int {
        if (gFailNextPayload.exchange(false)) return SQLITE_FULL;
        int rc = own ? Exec(_db, "BEGIN IMMEDIATE") : SQLITE_OK;
        if (rc != SQLITE_OK) return rc;
        const size_t chunkBytes = gChunkBytes.load();
        std::ifstream in;
        if (!p.filePath.empty()) in.open(OsFsPath(p.filePath), std::ios::binary);
        // A file moved, deleted or unreadable since the paste stores no bytes.
        const bool unopened = !p.filePath.empty() && !in.is_open();
        std::string buf;
        Sha256 sha;
        uint64_t size = 0;
        size_t offset = 0;
        for (int64_t n = 0; rc == SQLITE_OK && !unopened; ++n) {
            const char* data = nullptr;
            size_t len = 0;
            if (!p.filePath.empty()) {
                buf.resize(chunkBytes);
                if (in) in.read(buf.data(), static_cast<std::streamsize>(chunkBytes));
                len = in ? chunkBytes : static_cast<size_t>(std::max<std::streamsize>(0, in.gcount()));
                data = buf.data();
            } else {
                len = std::min(chunkBytes, p.bytes.size() - offset);
                data = p.bytes.data() + offset;
                offset += len;
            }
            if (len == 0) break;
            sha.Update(data, len);
            size += len;
            if (p.hashOnly) {
                if (len < chunkBytes) break;
                continue;
            }
            sqlite3_bind_int64(chunk, 1, n);
            sqlite3_bind_blob64(chunk, 2, data, len, SQLITE_STATIC);
            const int step = Step(chunk);
            sqlite3_reset(chunk);
            sqlite3_clear_bindings(chunk);
            if (step != SQLITE_DONE) rc = step;
            if (len < chunkBytes) break;
        }
        sha.Finalize();
        // Short of its size at the paste: changed or cut since, so the bytes
        // are not the ones pasted. Its chunks go; the row says size -1.
        const bool lost = unopened || (p.fileSize >= 0 && static_cast<int64_t>(size) != p.fileSize);
        if (lost && !p.hashOnly && rc == SQLITE_OK) {
            const int step = Step(drop);
            sqlite3_reset(drop);
            if (step != SQLITE_DONE) rc = step;
        }
        const std::string hash = lost ? std::string() : sha.HexDigest();
        bool have = false;
        if (rc == SQLITE_OK && !lost && !p.hashOnly) {
            sqlite3_bind_text(seen, 1, hash.c_str(), -1, SQLITE_TRANSIENT);
            have = sqlite3_step(seen) == SQLITE_ROW;
            sqlite3_reset(seen);
            sqlite3_stmt* st = have ? drop : name;
            if (!have) sqlite3_bind_text(name, 1, hash.c_str(), -1, SQLITE_TRANSIENT);
            const int step = Step(st);
            sqlite3_reset(st);
            if (step != SQLITE_DONE) rc = step;
        }
        if (rc == SQLITE_OK) {
            sqlite3_bind_double(payload, 1, p.t);
            sqlite3_bind_text(payload, 2, p.kind.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(payload, 3, p.name.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(payload, 4, p.mime.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_text(payload, 5, hash.c_str(), -1, SQLITE_TRANSIENT);
            sqlite3_bind_int64(payload, 6, lost ? -1 : static_cast<sqlite3_int64>(size));
            const int step = Step(payload);
            sqlite3_reset(payload);
            if (step != SQLITE_DONE) rc = step;
        }
        if (own && rc == SQLITE_OK) rc = Exec(_db, "COMMIT");
        if (own && rc != SQLITE_OK) Exec(_db, "ROLLBACK");
        if (rc == SQLITE_OK && lost) _lost.push_back(p.name.empty() ? p.filePath : p.name);
        if (rc == SQLITE_OK && own) ++_payloadCommits;
        if (rc == SQLITE_OK && !lost && !p.hashOnly) _payloadBytes += size;
        return rc;
    };

    Queue& q = *_queue;
    for (;;) {
        decltype(q.rows) rows;
        std::deque<Payload> payloads;
        std::deque<Cursor> cursors;
        decltype(q.params) paramRows;
        bool stop = false;
        {
            std::unique_lock<std::mutex> lock(q.mu);
            q.cv.wait_for(lock, std::chrono::milliseconds(200), [&q] { return q.stop; });
            rows.swap(q.rows);
            payloads.swap(q.payloads);
            cursors.swap(q.cursors);
            paramRows.swap(q.params);
            q.bytes = 0;
            stop = q.stop;
        }
        // The payloads first: a row that names one (a paste note) never
        // lands without its bytes, even when a crash or a full disk stops the
        // pass part way through a large file.
        // Small bytes as given (a terminal's output, many a second; a
        // pasted text) go in one transaction a pass, so a streaming terminal
        // costs the disk one commit every 200 ms, not one a drain.
        auto small = [chunkBytes = gChunkBytes.load()](const Payload& p) { return p.filePath.empty() && p.bytes.size() <= chunkBytes; };
        for (size_t i = 0; i < payloads.size() && !_failed;) {
            if (!small(payloads[i])) {
                const int rc = writePayload(payloads[i++], true);
                if (rc != SQLITE_OK) Fail(WhyFailed(_db, rc));
                continue;
            }
            int rc = Exec(_db, "BEGIN IMMEDIATE");
            for (; rc == SQLITE_OK && i < payloads.size() && small(payloads[i]); ++i) rc = writePayload(payloads[i], false);
            if (rc == SQLITE_OK) rc = Exec(_db, "COMMIT");
            if (rc == SQLITE_OK) {
                ++_payloadCommits;
            } else {
                const std::string why = WhyFailed(_db, rc);
                Exec(_db, "ROLLBACK");
                Fail(why);
            }
        }
        // After a failed write the take is over: nothing more but the finish.
        const bool any = !rows.empty() || !cursors.empty() || !paramRows.empty();
        if (any && !_failed) {
            const auto writeStart = std::chrono::steady_clock::now();
            uint64_t bytes = 0;
            for (const auto& [hash, json] : paramRows) bytes += hash.size() + json.size();
            for (const Cursor& c : cursors) bytes += c.png.size();
            int rc = Exec(_db, "BEGIN IMMEDIATE");
            // Params first: a row names them by hash.
            for (const auto& [hash, json] : paramRows) {
                if (rc != SQLITE_OK) break;
                sqlite3_bind_text(params, 1, hash.c_str(), static_cast<int>(hash.size()), SQLITE_TRANSIENT);
                sqlite3_bind_text(params, 2, json.c_str(), static_cast<int>(json.size()), SQLITE_TRANSIENT);
                const int step = Step(params);
                sqlite3_reset(params);
                if (step != SQLITE_DONE) rc = step;
            }
            for (const QueuedRow& row : rows) {
                if (rc != SQLITE_OK) break;
                const auto [kind, json] = row.Encoded();
                bytes += kind.size() + json.size();
                sqlite3_stmt* st = insert[row.table];
                sqlite3_bind_double(st, 1, row.t);
                sqlite3_bind_text(st, 2, kind.c_str(), static_cast<int>(kind.size()), SQLITE_TRANSIENT);
                sqlite3_bind_text(st, 3, json.c_str(), static_cast<int>(json.size()), SQLITE_TRANSIENT);
                const int step = Step(st);
                sqlite3_reset(st);
                if (step != SQLITE_DONE) rc = step;
            }
            for (const Cursor& c : cursors) {
                if (rc != SQLITE_OK) break;
                sqlite3_bind_text(cursor, 1, c.hash.c_str(), -1, SQLITE_TRANSIENT);
                sqlite3_bind_int(cursor, 2, c.w);
                sqlite3_bind_int(cursor, 3, c.h);
                sqlite3_bind_int(cursor, 4, c.hx);
                sqlite3_bind_int(cursor, 5, c.hy);
                sqlite3_bind_blob(cursor, 6, c.png.data(), static_cast<int>(c.png.size()), SQLITE_TRANSIENT);
                const int step = Step(cursor);
                sqlite3_reset(cursor);
                if (step != SQLITE_DONE) rc = step;
            }
            if (rc == SQLITE_OK) rc = Exec(_db, "COMMIT");
            if (rc != SQLITE_OK) {
                const std::string why = WhyFailed(_db, rc);
                Exec(_db, "ROLLBACK");
                Fail(why);
            } else {
                const int64_t ns = std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now() - writeStart).count();
                ++_commits;
                _rowsWritten += rows.size() + paramRows.size() + cursors.size();
                _rowBytes += bytes;
                _writeNs += ns;
                if (ns > _writeMaxNs) _writeMaxNs = ns;
            }
        }
        if (stop) break;
    }
    for (auto* st : insert) sqlite3_finalize(st);
    for (auto* st : {cursor, params, payload, chunk, seen, drop, name}) sqlite3_finalize(st);

    std::optional<FinishOptions> finish;
    std::function<void(const Finished&)> done;
    {
        std::lock_guard<std::mutex> lock(q.mu);
        if (q.abandon) return;
        finish = std::move(q.finish);
        done = std::move(q.done);
    }
    if (!finish) return;
    // The writer's own work beside the main thread's cost, every row in.
    if (finish->costJson.size() > 2 && finish->costJson.back() == '}') {
        finish->costJson.pop_back();
        finish->costJson += ",\"writer\":" + StatsJson() + "}";
    }
    Finished& out = q.finished;
    // A file that never became a take is gone: no path.
    out.path = ready ? _path : std::string();
    out.endMs = finish->endMs;
    out.stoppedBy = finish->stoppedBy;
    out.startWallClock = _options.startWallClock;
    out.complete = !_failed;
    out.failed = _failed;
    {
        std::lock_guard<std::mutex> lock(q.failMu);
        out.error = q.failReason;
    }
    out.lost = _lost;
    if (!out.lost.empty()) {
        out.complete = false;
        if (out.error.empty()) {
            std::string names;
            for (const auto& n : out.lost) names += (names.empty() ? "" : ", ") + n;
            out.error = (out.lost.size() == 1 ? "a pasted file could not be read: " : "pasted files could not be read: ") + names;
        }
    }
    // A finish that writes nothing more when the disk refused: it still
    // tries, and says so when it cannot.
    const bool written = _db && FinishFile(_db, _path, _options.startWallClock, *finish, "done", out);
    _db = nullptr;
    ReleaseLive(_options.path);
    // Unfinished, it stays in the takes folder, where the next launch
    // finishes it.
    if (written) out.path = Place(_path, _options.saveBeside, _options.punch, out);
    if (_punchLock) {
        _punchLock.reset();
        GetFileSystem().Delete(_punchLockPath);
    }
    if (!ready) out.complete = false;
    if (done) done(out);
}

std::vector<TakeWriter::Finished> TakeWriter::RecoverIn(const std::string& folder) {
    return Recover(folder, true);
}

std::vector<TakeWriter::Finished> TakeWriter::RecoverAsAnotherInstanceForTests(const std::string& folder) {
    return Recover(folder, false);
}

std::vector<TakeWriter::Finished> TakeWriter::Recover(const std::string& folder, bool skipOwn) {
    std::lock_guard<std::mutex> recovering(gRecoverMu);
    std::vector<Finished> out;
    std::error_code ec;
    const auto dir = std::filesystem::path(OsFsPath(folder));
    if (!std::filesystem::is_directory(dir, ec)) return out;
    std::vector<std::string> paths, locks;
    for (const auto& entry : std::filesystem::directory_iterator(dir, ec)) {
        const std::string name = entry.path().string();
        if (entry.path().extension() == ".mgr") paths.push_back(name);
        else if (name.size() > 9 && name.compare(name.size() - 9, 9, ".mgr.lock") == 0) locks.push_back(name);
    }
    std::sort(paths.begin(), paths.end());
    // A lock file whose take is gone (finished, or deleted), nobody holding it.
    for (const std::string& lockPath : locks) {
        const std::string path = lockPath.substr(0, lockPath.size() - 5);
        if (Exists(path) || (skipOwn && IsLive(path))) continue;
        if (auto held = GetFileSystem().TryLockFile(lockPath)) {
            held.reset();
            GetFileSystem().Delete(lockPath);
        }
    }
    for (const std::string& path : paths) {
        std::unique_ptr<FileLock> held;
        {
            std::lock_guard<std::mutex> reserving(gReserveMu);
            if (skipOwn && IsLive(path)) continue;
            // Another instance writes it (or reserved it for a board on its way).
            held = GetFileSystem().TryLockFile(LockPath(path));
        }
        if (!held) continue;
        struct Unlock {
            std::unique_ptr<FileLock>& held;
            std::string path;
            ~Unlock() {
                held.reset();
                GetFileSystem().Delete(path);
            }
        } unlock{held, LockPath(path)};
        // A reservation a crash left before the take's board landed: no
        // rows, nothing to finish. Gone with its board's half-built file.
        std::error_code statEc;
        const auto size = std::filesystem::file_size(std::filesystem::path(OsFsPath(path)), statEc);
        if (!statEc && size == 0) {
            GetFileSystem().Delete(path);
            GetFileSystem().Delete(path + ".part");
            continue;
        }
        ::sqlite3* db = nullptr;
        if (OpenSqliteFile(path, &db, SQLITE_OPEN_READWRITE) != SQLITE_OK) {
            if (db) sqlite3_close(db);
            continue;
        }
        sqlite3_busy_timeout(db, 2000);
        // A reservation whose board landed before a crash, and no take's
        // tables after it: no take started on it, and no row was written
        // before its board. Gone, as an empty reservation goes.
        if (!HasTakeMeta(db)) {
            sqlite3_close(db);
            GetFileSystem().Delete(path);
            GetFileSystem().Delete(path + ".part");
            continue;
        }
        if (Meta(db, "state").value_or("") != "recording") {
            sqlite3_close(db);
            continue;
        }
        // Ended at its last row; counted from its rows.
        FinishOptions finish;
        finish.stoppedBy = "crash";
        for (const char* table : {"take_input", "take_deltas", "take_ui", "take_checkpoints", "take_keyframes", "take_payloads"}) {
            sqlite3_stmt* st = nullptr;
            const std::string sql = std::string("SELECT COUNT(*), COALESCE(MAX(t), 0) FROM ") + table;
            uint64_t n = 0;
            if (sqlite3_prepare_v2(db, sql.c_str(), -1, &st, nullptr) == SQLITE_OK && sqlite3_step(st) == SQLITE_ROW) {
                n = static_cast<uint64_t>(sqlite3_column_int64(st, 0));
                finish.endMs = std::max(finish.endMs, sqlite3_column_double(st, 1));
            }
            sqlite3_finalize(st);
            finish.counts.push_back({std::string(table).substr(5), n});
        }
        Finished done;
        done.path = path;
        done.endMs = finish.endMs;
        done.stoppedBy = finish.stoppedBy;
        done.startWallClock = Meta(db, "startWallClock").value_or("");
        const std::string saveBeside = Meta(db, "saveBeside").value_or("");
        const PunchIn punch = PunchOf(db);
        if (FinishFile(db, path, done.startWallClock, finish, "recovered", done)) {
            // A punch-in goes into its take, holding the take's punch lock
            // as its press did; one another window holds is left for later.
            std::unique_ptr<FileLock> punchLock;
            const std::string punchLockPath = punch.take.empty() ? "" : PunchLockPath(folder, punch.take);
            if (!punch.take.empty()) punchLock = GetFileSystem().TryLockFile(punchLockPath);
            if (punch.take.empty() || punchLock) {
                done.path = Place(path, saveBeside, punch, done);
                if (punchLock) {
                    punchLock.reset();
                    GetFileSystem().Delete(punchLockPath);
                }
            }
        }
        out.push_back(std::move(done));
    }
    return out;
}

} // namespace magerie
