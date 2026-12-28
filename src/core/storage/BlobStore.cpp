#include "storage/BlobStore.h"
#include "storage/Sha256.h"
#include "storage/SqliteFile.h"
#include "storage/SqliteStatements.h"
#include "storage/BlobLayout.h"
#include "storage/OldCopy.h"
#include "fs/LongPath.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <set>
#include <thread>

namespace magerie {

static std::atomic<uint32_t> s_readDelayMs{0};

void BlobStore::SetReadDelayForTests(uint32_t ms) {
    s_readDelayMs.store(ms);
}

// The bytes of one blob_chunks row a store writes (#1160), and of one step of
// a precopy or a stage. Measured 31 Oct (#1084, a 500 MB blob): a precopy
// chunk is mostly its commit's sync, 1 MB 16 ms, 4 MB 21 ms, 8 MB 23 ms. 1 MB
// keeps a waiting main-thread call within a frame; the longer copy is
// all off the main thread.
static std::atomic<int> s_chunkBytes{0};
static constexpr int kChunkBytes = 1024 * 1024;

static int ChunkBytes() {
    const int set = s_chunkBytes.load();
    return set > 0 ? set : kChunkBytes;
}

// CountThreadIoForTests: the thread counted, and what it ran.
static std::atomic<bool> s_counting{false};
static std::atomic<std::thread::id> s_countThread{};
static std::atomic<uint64_t> s_countedStatements{0};
static std::atomic<uint64_t> s_countedReadBytes{0};
static std::atomic<uint64_t> s_countedLargestRead{0};
static std::atomic<uint64_t> s_countedWriteBytes{0};
static std::atomic<uint64_t> s_countedCommits{0};
static std::atomic<uint64_t> s_countedWritten{0};
// Only connections to a file of this name, when set (set before counting
// starts; read only while it runs).
static std::string s_countFile;

// By name, not path: the store may hold the file under another spelling of
// its folder (a symlinked temp folder).
static bool CountsFile(sqlite3* db) {
    if (s_countFile.empty()) return true;
    const char* path = db ? sqlite3_db_filename(db, "main") : nullptr;
    if (!path) return false;
    const std::string p(path);
    const size_t slash = p.find_last_of("/\\");
    return (slash == std::string::npos ? p : p.substr(slash + 1)) == s_countFile;
}

static bool CountingHere() {
    return s_counting.load(std::memory_order_acquire) && std::this_thread::get_id() == s_countThread.load();
}

static int CountStatement(unsigned, void*, void* stmt, void*) {
    if (CountingHere() && CountsFile(sqlite3_db_handle(static_cast<sqlite3_stmt*>(stmt)))) {
        s_countedStatements.fetch_add(1, std::memory_order_relaxed);
    }
    return 0;
}

// Every connection reports the statements it starts; only a counted
// thread's are kept (an atomic load otherwise). Commits: WatchCommits.
static void TraceStatements(sqlite3* db) {
    sqlite3_trace_v2(db, SQLITE_TRACE_STMT, &CountStatement, nullptr);
}

void BlobStore::CountThreadIoForTests(bool on, const std::string& onlyFile) {
    s_counting.store(false, std::memory_order_release);
    s_countFile = onlyFile;
    if (!on) return;
    s_countThread.store(std::this_thread::get_id());
    s_countedStatements.store(0);
    s_countedReadBytes.store(0);
    s_countedLargestRead.store(0);
    s_countedWriteBytes.store(0);
    s_countedCommits.store(0);
    s_countedWritten.store(0);
    s_counting.store(true, std::memory_order_release);
}

BlobStore::CountedIo BlobStore::CountedIoForTests() {
    return {s_countedStatements.load(), s_countedReadBytes.load(), s_countedLargestRead.load(), s_countedWriteBytes.load(), s_countedCommits.load(), s_countedWritten.load()};
}

// One read of `bytes` held in memory at once.
static void CountRead(sqlite3* db, uint64_t bytes) {
    if (!CountingHere() || !CountsFile(db)) return;
    s_countedReadBytes.fetch_add(bytes, std::memory_order_relaxed);
    uint64_t largest = s_countedLargestRead.load(std::memory_order_relaxed);
    while (bytes > largest && !s_countedLargestRead.compare_exchange_weak(largest, bytes, std::memory_order_relaxed)) {}
}

struct BlobStoreImpl {
    sqlite3* db = nullptr;

    // Mirrored from BlobStore::_readOnly so the destructor can decide
    // whether to attempt the close-time WAL cleanup pragma. We can't reach
    // the outer object's _readOnly from here once destruction has started.
    bool readOnly = false;

    // Gates the destructor's close-time pragmas. Set to true only after
    // blob_layout::ReadVersion confirms this file is a `.mage`. Without this
    // flag, an Open() that rejects a non-`.mage` SQLite file (or a
    // corrupt one) would still run journal-mode pragmas on the
    // rejected file via the destructor, mutating bytes the user never
    // gave us permission to touch.
    bool verified = false;

    // The file's layout (PRAGMA user_version): 2, a blob's bytes in
    // blob_chunks rows (#1160); 1, in blobs.data. An open reads either as it
    // is; a writable store's first write makes a 1 a 2 (PrepareWrite).
    int version = 2;

    // An open changes nothing in the file (#1516): what a write needs first,
    // the journal mode and the layout, waits for PrepareWrite. False until
    // it ran.
    bool writable = false;

    // Whether that write keeps the layout-1 file beside it (OldCopy.h).
    bool keepOldFile = true;

    // A commit landed since the written observer was last told
    // (BlobStore::TellWritten). Set by the commit hook (WatchCommits), on
    // whichever thread committed: a precopy commits on its worker.
    std::atomic<bool> committed{false};

    // The precopy jobs registered on this store (BlobStore::Precopy), and
    // the cancel they watch. The store waits for them before it closes.
    std::mutex precopyMutex;
    std::condition_variable precopyIdle;
    int precopyJobs = 0;
    std::atomic<bool> precopyCancel{false};
    // Blobs this handle's precopies finished, unnamed until the save that
    // follows names them: the save's sweep (Begin) keeps them. Each was
    // inserted with refcount 1, paid ahead for the first asset that names it,
    // so that pointer does not UPDATE the row (in layout 1 the refcount sat
    // after the bytes and an UPDATE rewrote the whole blob, #1103; a layout-2
    // row holds no bytes, so it now saves only a statement). `prepaidSpent` holds the
    // ones a pointer used inside the open transaction: a rollback gives them
    // back, a commit clears both. Under precopyMutex.
    std::set<std::string> precopied;
    std::set<std::string> prepaidSpent;

    // Calls into the store from any thread but a precopy's (ConnectionTurn):
    // a precopy hands the connection over between chunks while one waits.
    std::atomic<int> callsWaiting{0};

    // Cached prepared statements
    sqlite3_stmt* readManifest       = nullptr;
    sqlite3_stmt* writeManifest      = nullptr;
    sqlite3_stmt* hasAsset           = nullptr;
    sqlite3_stmt* getAssetHash       = nullptr;
    sqlite3_stmt* getAssetMeta       = nullptr;
    sqlite3_stmt* listAssets         = nullptr;
    sqlite3_stmt* readBlobByAsset    = nullptr;   // layout 1
    sqlite3_stmt* assetBlob          = nullptr;   // layout 2: hash and size
    sqlite3_stmt* readChunks         = nullptr;   // layout 2
    sqlite3_stmt* insertChunk        = nullptr;   // layout 2
    sqlite3_stmt* blobExists         = nullptr;
    sqlite3_stmt* insertBlob         = nullptr;
    sqlite3_stmt* incBlobRef         = nullptr;
    sqlite3_stmt* decBlobRef         = nullptr;
    sqlite3_stmt* deleteZeroRefBlob  = nullptr;
    sqlite3_stmt* upsertAsset        = nullptr;
    sqlite3_stmt* deleteAsset        = nullptr;

    void FinalizeStatements() {
        auto finalize = [](sqlite3_stmt*& s) {
            if (s) { sqlite3_finalize(s); s = nullptr; }
        };
        finalize(readManifest);
        finalize(writeManifest);
        finalize(hasAsset);
        finalize(getAssetHash);
        finalize(getAssetMeta);
        finalize(listAssets);
        finalize(readBlobByAsset);
        finalize(assetBlob);
        finalize(readChunks);
        finalize(insertChunk);
        finalize(blobExists);
        finalize(insertBlob);
        finalize(incBlobRef);
        finalize(decBlobRef);
        finalize(deleteZeroRefBlob);
        finalize(upsertAsset);
        finalize(deleteAsset);
    }

    ~BlobStoreImpl() {
        // Belt-and-suspenders: on a writable handle, force the file into a
        // sidecar-free state before close. The journal mode is now DELETE
        // for any handle opened/created by Open()/Create() (see
        // ApplyConnectionPragmas), so the pragmas below are usually
        // no-ops. They earn their keep in two cases:
        //
        //   1. We opened a legacy `.mage` that was last saved in WAL mode
        //      but the Open-time `journal_mode = DELETE` pragma was
        //      blocked (another reader held a lock, etc.). The
        //      checkpoint + mode switch retries here.
        //   2. Future code that re-enables WAL for a specific scenario:
        //      this dtor guarantees the user never sees `-wal` / `-shm`
        //      files lingering after we drop the handle.
        //
        // Order matters: rollback any open transaction first, reset all
        // statements (SQLite refuses the mode switch with statements
        // mid-iteration — same gotcha Compact() handles), THEN run the
        // cleanup pragmas, THEN finalize and close.
        // A store that wrote nothing leaves the file as it was.
        if (db && verified && writable && !readOnly) {
            // Defensive: callers SHOULD commit/rollback before close,
            // but if they didn't, undo the in-flight changes so we don't
            // leave a phantom commit in the WAL.
            if (sqlite3_get_autocommit(db) == 0) {
                sqlite3_exec(db, "ROLLBACK", nullptr, nullptr, nullptr);
            }
            for (sqlite3_stmt* s = sqlite3_next_stmt(db, nullptr);
                 s != nullptr;
                 s = sqlite3_next_stmt(db, s)) {
                sqlite3_reset(s);
            }
            // TRUNCATE checkpoint flushes the WAL into the main DB and
            // shrinks `-wal` to zero so the subsequent mode switch can
            // unlink it without hesitation.
            sqlite3_exec(db, "PRAGMA wal_checkpoint(TRUNCATE)",
                         nullptr, nullptr, nullptr);
            // No-op if already DELETE. If we were in WAL, this is what
            // actually deletes the `-wal` and `-shm` files from disk.
            sqlite3_exec(db, "PRAGMA journal_mode = DELETE",
                         nullptr, nullptr, nullptr);
        }

        FinalizeStatements();
        if (db) {
            sqlite3_close(db);
            db = nullptr;
        }
    }
};

static std::atomic<BlobStore::WrittenObserver> s_writtenObserver{nullptr};

void BlobStore::SetWrittenObserver(WrittenObserver observer) {
    s_writtenObserver.store(observer, std::memory_order_release);
}

// SQLite runs the commit hook as a write transaction commits: a COMMIT, or
// each write statement outside a transaction (reads never). The store tells
// the written observer once the call that made it returns.
static int OnCommit(void* arg) {
    auto* impl = static_cast<BlobStoreImpl*>(arg);
    impl->committed.store(true);
    if (CountingHere() && CountsFile(impl->db)) s_countedCommits.fetch_add(1, std::memory_order_relaxed);
    return 0;   // never vetoes the commit
}

static void WatchCommits(BlobStoreImpl* impl) {
    sqlite3_commit_hook(impl->db, &OnCommit, impl);
}

void BlobStore::TellWritten() {
    if (!_impl || !_impl->db || !_impl->committed.load()) return;
    // Inside a transaction nothing has reached the file: its commit tells.
    if (sqlite3_get_autocommit(_impl->db) == 0) return;
    if (!_impl->committed.exchange(false)) return;
    if (CountingHere() && CountsFile(_impl->db)) s_countedWritten.fetch_add(1, std::memory_order_relaxed);
    if (const WrittenObserver observer = s_writtenObserver.load(std::memory_order_acquire)) observer(_path);
}

// A mutator's first line: tells the written observer as the mutator returns,
// after its last statement, whichever return it takes.
struct TellWrittenOnReturn {
    BlobStore& store;
    ~TellWrittenOnReturn() { store.TellWritten(); }
};

// sqlite3_mutex_enter / leave around a scope. The connection's mutex is
// recursive, so the store's own calls inside it still work.
struct HoldConnection {
    sqlite3_mutex* m;
    explicit HoldConnection(sqlite3* db) : m(sqlite3_db_mutex(db)) { sqlite3_mutex_enter(m); }
    ~HoldConnection() { sqlite3_mutex_leave(m); }
    HoldConnection(const HoldConnection&) = delete;
    HoldConnection& operator=(const HoldConnection&) = delete;
};

// Configure connection-level pragmas that must be set per-connection (not
// persisted in the database file itself), except `journal_mode` which IS
// persisted in the file header and acts as a one-shot migration when the
// mode changes — i.e. opening a legacy WAL-mode `.mage` with this code
// path triggers SQLite to checkpoint the WAL into the main DB, flip the
// header to DELETE, and unlink the `-wal` / `-shm` sidecars in one step.
//
// Why DELETE and not WAL? `.mage` is a single-user document file. We
// don't need WAL's reader/writer concurrency, and WAL leaves persistent
// `<file>-wal` and `<file>-shm` sidecars next to the user's document
// whenever it's open — visible noise in Finder for the duration of every
// edit session. DELETE mode produces a brief `<file>-journal` only during
// an open transaction, which SQLite removes on commit/rollback. The
// commit-perf trade is small for our workload: saves are user-initiated
// and infrequent (autosave writes to a separate path under tempDir), and
// the per-commit `incremental_vacuum` still works in DELETE mode.
static void ApplyJournalMode(sqlite3* db) {
    ExecSQL(db, "PRAGMA journal_mode = DELETE");
}

// What a connection sets for itself: nothing here reaches the file.
static void ApplyConnectionPragmas(sqlite3* db) {
    ExecSQL(db, "PRAGMA synchronous = NORMAL");
    ExecSQL(db, "PRAGMA foreign_keys = ON");
    ExecSQL(db, "PRAGMA temp_store = MEMORY");
}

static bool PrepareStatements(BlobStoreImpl* impl) {
    if (impl->version == 1) {
        impl->readBlobByAsset = Prepare(impl->db,
            "SELECT b.data FROM assets a JOIN blobs b ON a.hash = b.hash WHERE a.id = ?1");
    } else {
        impl->assetBlob = Prepare(impl->db,
            "SELECT b.hash, b.byte_size FROM assets a JOIN blobs b ON a.hash = b.hash WHERE a.id = ?1");
        impl->readChunks = Prepare(impl->db,
            "SELECT data FROM blob_chunks WHERE hash = ?1 ORDER BY idx");
        impl->insertChunk = Prepare(impl->db,
            "INSERT INTO blob_chunks (hash, idx, data) VALUES (?1, ?2, ?3)");
    }

    impl->readManifest = Prepare(impl->db,
        "SELECT json FROM manifest WHERE id = 1");

    impl->writeManifest = Prepare(impl->db,
        "INSERT INTO manifest (id, json) VALUES (1, ?1) "
        "ON CONFLICT(id) DO UPDATE SET json = excluded.json");

    impl->hasAsset = Prepare(impl->db,
        "SELECT 1 FROM assets WHERE id = ?1");

    impl->getAssetHash = Prepare(impl->db,
        "SELECT hash FROM assets WHERE id = ?1");

    impl->getAssetMeta = Prepare(impl->db,
        "SELECT a.id, a.type, a.hash, b.byte_size, IFNULL(a.original_path, '') "
        "FROM assets a JOIN blobs b ON a.hash = b.hash WHERE a.id = ?1");

    impl->listAssets = Prepare(impl->db,
        "SELECT a.id, a.type, a.hash, b.byte_size, IFNULL(a.original_path, '') "
        "FROM assets a JOIN blobs b ON a.hash = b.hash ORDER BY a.id");

    impl->blobExists = Prepare(impl->db,
        "SELECT 1 FROM blobs WHERE hash = ?1");

    impl->insertBlob = Prepare(impl->db,
        "INSERT INTO blobs (hash, byte_size, refcount) VALUES (?1, ?2, 0)");

    impl->incBlobRef = Prepare(impl->db,
        "UPDATE blobs SET refcount = refcount + 1 WHERE hash = ?1");

    impl->decBlobRef = Prepare(impl->db,
        "UPDATE blobs SET refcount = refcount - 1 WHERE hash = ?1");

    impl->deleteZeroRefBlob = Prepare(impl->db,
        "DELETE FROM blobs WHERE hash = ?1 AND refcount <= 0");

    impl->upsertAsset = Prepare(impl->db,
        "INSERT INTO assets (id, type, hash, original_path) VALUES (?1, ?2, ?3, ?4) "
        "ON CONFLICT(id) DO UPDATE SET "
        "  type          = excluded.type, "
        "  hash          = excluded.hash, "
        "  original_path = excluded.original_path");

    impl->deleteAsset = Prepare(impl->db,
        "DELETE FROM assets WHERE id = ?1");

    return impl->readManifest && impl->writeManifest && impl->hasAsset &&
           impl->getAssetHash && impl->getAssetMeta && impl->listAssets &&
           (impl->version == 1 ? impl->readBlobByAsset != nullptr
                               : impl->assetBlob && impl->readChunks && impl->insertChunk) &&
           impl->blobExists && impl->insertBlob &&
           impl->incBlobRef && impl->decBlobRef && impl->deleteZeroRefBlob &&
           impl->upsertAsset && impl->deleteAsset;
}

BlobStore::BlobStore(const std::string& path, std::unique_ptr<BlobStoreImpl> impl, bool readOnly)
    : _path(path), _impl(std::move(impl)), _readOnly(readOnly) {}

// A precopy job reads this store from its worker: the store waits for it to
// stop (at its next chunk) before the connection closes.
static void StopPrecopies(BlobStoreImpl& impl) {
    std::unique_lock<std::mutex> lock(impl.precopyMutex);
    if (impl.precopyJobs == 0) return;
    impl.precopyCancel.store(true);
    impl.precopyIdle.wait(lock, [&] { return impl.precopyJobs == 0; });
    impl.precopyCancel.store(false);
}

// A call into the store: a precopy on a worker hands the connection over
// between chunks while one waits, since the connection's mutex is not fair
// (#1084: a waiting main-thread call once waited out a whole 1.4 s copy).
struct ConnectionTurn {
    BlobStoreImpl* impl;
    explicit ConnectionTurn(BlobStoreImpl* i) : impl(i) { if (impl) impl->callsWaiting.fetch_add(1); }
    ~ConnectionTurn() { if (impl) impl->callsWaiting.fetch_sub(1); }
    ConnectionTurn(const ConnectionTurn&) = delete;
    ConnectionTurn& operator=(const ConnectionTurn&) = delete;
};

BlobStore::~BlobStore() {
    if (_impl) StopPrecopies(*_impl);
}
BlobStore::BlobStore(BlobStore&&) noexcept = default;
BlobStore& BlobStore::operator=(BlobStore&& other) noexcept {
    if (this == &other) return *this;
    if (_impl) StopPrecopies(*_impl);
    _path = std::move(other._path);
    _impl = std::move(other._impl);
    _readOnly = other._readOnly;
    return *this;
}

std::unique_ptr<BlobStore> BlobStore::Open(const std::string& path, bool keepOldFile) {
    auto impl = std::make_unique<BlobStoreImpl>();
    int rc = OpenSqliteFile(path, &impl->db, SQLITE_OPEN_READWRITE);
    if (rc != SQLITE_OK) return nullptr;
    TraceStatements(impl->db);
    WatchCommits(impl.get());

    impl->readOnly = false;

    // Reads only: the open leaves the file as it is, a .mage or not.
    impl->version = blob_layout::ReadVersion(impl->db);
    if (impl->version <= 0) return nullptr;
    impl->keepOldFile = keepOldFile;

    ApplyConnectionPragmas(impl->db);
    if (!PrepareStatements(impl.get())) return nullptr;

    // Mark verified only after we've fully committed to treating this
    // file as a `.mage`. Gates the destructor's close-time pragmas.
    impl->verified = true;
    return std::unique_ptr<BlobStore>(new BlobStore(path, std::move(impl), false));
}

std::unique_ptr<BlobStore> BlobStore::OpenReadOnly(const std::string& path) {
    auto impl = std::make_unique<BlobStoreImpl>();

    // `?immutable=1` tells SQLite the file will never be written to during
    // this connection's lifetime, which suppresses both `-wal` and `-shm`
    // sidecar creation and skips the journaling cost entirely. Combined
    // with SQLITE_OPEN_READONLY we get a pure-read handle.
    int rc = OpenSqliteFile(path, &impl->db, SQLITE_OPEN_READONLY, "immutable=1");
    if (rc != SQLITE_OK) return nullptr;
    TraceStatements(impl->db);
    WatchCommits(impl.get());

    impl->readOnly = true;

    // Don't apply the writable pragmas (journal_mode, synchronous,
    // foreign_keys, temp_store). `journal_mode` is itself a write op
    // and would fail on a read-only handle; the others aren't needed
    // for pure reads.

    impl->version = blob_layout::ReadVersion(impl->db);
    if (impl->version <= 0) return nullptr;
    if (!PrepareStatements(impl.get())) return nullptr;
    return std::unique_ptr<BlobStore>(new BlobStore(path, std::move(impl), true));
}

bool BlobStore::FromNewerVersion(const std::string& path) {
    sqlite3* db = nullptr;
    const bool newer = OpenSqliteFile(path, &db, SQLITE_OPEN_READONLY, "immutable=1") == SQLITE_OK &&
                       blob_layout::ReadVersion(db) == blob_layout::kNewer;
    if (db) sqlite3_close(db);
    return newer;
}

std::unique_ptr<BlobStore> BlobStore::Create(const std::string& path) {
    // Remove any existing file so Create() always starts fresh. SQLite opens
    // existing files when present, which would silently keep stale tables.
    std::error_code removeError;
    std::filesystem::remove(OsFsPath(path), removeError);

    auto impl = std::make_unique<BlobStoreImpl>();
    int rc = OpenSqliteFile(path, &impl->db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE);
    if (rc != SQLITE_OK) return nullptr;
    TraceStatements(impl->db);
    WatchCommits(impl.get());

    impl->readOnly = false;

    ApplyJournalMode(impl->db);
    ApplyConnectionPragmas(impl->db);
    impl->writable = true;

    if (!blob_layout::CreateSchema(impl->db)) return nullptr;
    if (!PrepareStatements(impl.get())) return nullptr;

    // Verified-by-construction: we just minted the schema. Mirrors the
    // post-ReadVersion flag in Open(); gates the destructor's
    // close-time pragmas. The remove at the top of this function also
    // ensures the file is one we own regardless.
    impl->verified = true;
    return std::unique_ptr<BlobStore>(new BlobStore(path, std::move(impl), false));
}

// VACUUM refuses to run while any prepared statement is mid-iteration ("SQL
// statements in progress"). Our query helpers reset *before* binding, so a
// SELECT that returned SQLITE_ROW can sit "in progress" until its next use.
// That pending read also holds the file's SHARED lock while a document is
// open, so another connection (a second Magerie, any process) cannot commit a
// write to it: measured 2026-10-19, it is what refuses a
// second writer today. Writes never stay pending (StepWrite).
// Reset every cached statement so a VACUUM has a clean slate.
static void ResetAllStatements(sqlite3* db) {
    for (sqlite3_stmt* s = sqlite3_next_stmt(db, nullptr); s != nullptr;
         s = sqlite3_next_stmt(db, s)) {
        sqlite3_reset(s);
    }
}

static BlobStore::TransactionResult ResultOf(int rc) {
    using Result = BlobStore::TransactionResult;
    if (rc == SQLITE_OK) return Result::Ok;
    const int primary = rc & 0xff;
    return primary == SQLITE_BUSY || primary == SQLITE_LOCKED ? Result::Locked : Result::Failed;
}

static BlobStore::TransactionResult ExecTransaction(sqlite3* db, const char* sql) {
    return ResultOf(sqlite3_exec(db, sql, nullptr, nullptr, nullptr));
}

static std::string QueryJournalMode(sqlite3* db) {
    sqlite3_stmt* stmt = Prepare(db, "PRAGMA journal_mode");
    std::string mode = stmt && sqlite3_step(stmt) == SQLITE_ROW ? ColumnText(stmt, 0) : "";
    sqlite3_finalize(stmt);
    return mode;
}

BlobStore::TransactionResult BlobStore::PrepareWrite() {
    if (_readOnly || !_impl || !_impl->db) return TransactionResult::Failed;
    if (_impl->writable) return TransactionResult::Ok;
    StopPrecopies(*_impl);
    HoldConnection hold(_impl->db);
    ResetAllStatements(_impl->db);
    if (QueryJournalMode(_impl->db) != "delete") {
        ApplyJournalMode(_impl->db);
        _impl->committed.store(true);   // the header changed, no commit hook ran
    }
    if (_impl->version == 1) {
        // Refused by another connection's lock, a reader's too (the commit
        // would wait on it): said before a copy is made.
        const auto free = ExecTransaction(_impl->db, "BEGIN EXCLUSIVE");
        if (free != TransactionResult::Ok) return free;
        ExecSQL(_impl->db, "ROLLBACK");
        // A journal still not in the file would be missing from its copy.
        if (QueryJournalMode(_impl->db) != "delete") return TransactionResult::Locked;
        std::string kept;
        if (_impl->keepOldFile) {
            // A read held open keeps another Magerie's save out of the file
            // while it is copied; on Windows a write lock would refuse the
            // copy its bytes.
            const auto held = ExecTransaction(_impl->db, "BEGIN; SELECT COUNT(*) FROM sqlite_master");
            if (held == TransactionResult::Ok) kept = KeepOldCopy(_path);
            ExecSQL(_impl->db, "ROLLBACK");
            if (held != TransactionResult::Ok) return held;
            if (kept.empty()) return TransactionResult::NotKept;
        }
        _impl->FinalizeStatements();
        const int migration = blob_layout::MigrateToChunks(_impl->db);
        const bool migrated = migration == SQLITE_OK;
        if (migrated) _impl->version = blob_layout::kCurrent;
        const bool prepared = PrepareStatements(_impl.get());
        if (!migrated) {
            // The file is as it was: its copy says nothing it does not.
            std::error_code ignored;
            if (!kept.empty()) std::filesystem::remove(OsFsPath(kept), ignored);
            return ResultOf(migration);
        }
        if (!prepared) return TransactionResult::Failed;
    }
    _impl->writable = true;
    TellWritten();
    return TransactionResult::Ok;
}

std::optional<std::string> BlobStore::ReadManifest() {
    ConnectionTurn turn{_impl.get()};
    if (!_impl || !_impl->readManifest) return std::nullopt;
    sqlite3_reset(_impl->readManifest);
    if (sqlite3_step(_impl->readManifest) != SQLITE_ROW) return std::nullopt;
    return ColumnText(_impl->readManifest, 0);
}

bool BlobStore::WriteManifest(const std::string& json) {
    ConnectionTurn turn{_impl.get()};
    TellWrittenOnReturn tell{*this};
    if (_readOnly) return false;
    if (!_impl || !_impl->writeManifest || PrepareWrite() != TransactionResult::Ok) return false;
    sqlite3_reset(_impl->writeManifest);
    BindText(_impl->writeManifest, 1, json);
    return StepWrite(_impl->writeManifest) == SQLITE_DONE;
}

bool BlobStore::HasAsset(const std::string& id) const {
    ConnectionTurn turn{_impl.get()};
    if (!_impl || !_impl->hasAsset) return false;
    sqlite3_reset(_impl->hasAsset);
    BindText(_impl->hasAsset, 1, id);
    return sqlite3_step(_impl->hasAsset) == SQLITE_ROW;
}

std::optional<AssetMeta> BlobStore::GetAsset(const std::string& id) {
    ConnectionTurn turn{_impl.get()};
    if (!_impl || !_impl->getAssetMeta) return std::nullopt;
    sqlite3_reset(_impl->getAssetMeta);
    BindText(_impl->getAssetMeta, 1, id);
    if (sqlite3_step(_impl->getAssetMeta) != SQLITE_ROW) return std::nullopt;

    AssetMeta meta;
    meta.id           = ColumnText(_impl->getAssetMeta, 0);
    meta.type         = ColumnText(_impl->getAssetMeta, 1);
    meta.hash         = ColumnText(_impl->getAssetMeta, 2);
    meta.byteSize     = static_cast<uint64_t>(sqlite3_column_int64(_impl->getAssetMeta, 3));
    meta.originalPath = ColumnText(_impl->getAssetMeta, 4);
    return meta;
}

std::optional<std::vector<uint8_t>> BlobStore::ReadAsset(const std::string& id) {
    ConnectionTurn turn{_impl.get()};
    if (const uint32_t delay = s_readDelayMs.load()) std::this_thread::sleep_for(std::chrono::milliseconds(delay));
    if (!_impl) return std::nullopt;
    if (_impl->version == 1) {
        if (!_impl->readBlobByAsset) return std::nullopt;
        sqlite3_reset(_impl->readBlobByAsset);
        BindText(_impl->readBlobByAsset, 1, id);
        if (sqlite3_step(_impl->readBlobByAsset) != SQLITE_ROW) return std::nullopt;

        const void* blob = sqlite3_column_blob(_impl->readBlobByAsset, 0);
        int size = sqlite3_column_bytes(_impl->readBlobByAsset, 0);
        std::vector<uint8_t> result(static_cast<size_t>(size));
        if (size > 0 && blob) {
            std::memcpy(result.data(), blob, static_cast<size_t>(size));
        }
        CountRead(_impl->db, result.size());
        return result;
    }

    if (!_impl->assetBlob || !_impl->readChunks) return std::nullopt;
    sqlite3_reset(_impl->assetBlob);
    BindText(_impl->assetBlob, 1, id);
    if (sqlite3_step(_impl->assetBlob) != SQLITE_ROW) return std::nullopt;
    const std::string hash = ColumnText(_impl->assetBlob, 0);
    const sqlite3_int64 size = sqlite3_column_int64(_impl->assetBlob, 1);
    sqlite3_reset(_impl->assetBlob);
    if (size < 0) return std::nullopt;

    std::vector<uint8_t> result(static_cast<size_t>(size));
    size_t at = 0;
    sqlite3_reset(_impl->readChunks);
    BindText(_impl->readChunks, 1, hash);
    while (sqlite3_step(_impl->readChunks) == SQLITE_ROW) {
        const void* data = sqlite3_column_blob(_impl->readChunks, 0);
        const size_t n = static_cast<size_t>(sqlite3_column_bytes(_impl->readChunks, 0));
        if (at + n > result.size()) { at = SIZE_MAX; break; }
        if (n > 0 && data) std::memcpy(result.data() + at, data, n);
        at += n;
    }
    sqlite3_reset(_impl->readChunks);
    // Chunks that do not add up to the blob's size are not its bytes.
    if (at != result.size()) return std::nullopt;
    CountRead(_impl->db, result.size());
    return result;
}

bool BlobStore::ReadAssetChunks(const std::string& id, const std::function<bool(const uint8_t*, size_t)>& sink) {
    ConnectionTurn turn{_impl.get()};
    if (!_impl || !sink) return false;
    if (_impl->version == 1) {
        if (!_impl->readBlobByAsset) return false;
        sqlite3_reset(_impl->readBlobByAsset);
        BindText(_impl->readBlobByAsset, 1, id);
        if (sqlite3_step(_impl->readBlobByAsset) != SQLITE_ROW) {
            sqlite3_reset(_impl->readBlobByAsset);
            return false;
        }
        const void* blob = sqlite3_column_blob(_impl->readBlobByAsset, 0);
        const size_t size = static_cast<size_t>(sqlite3_column_bytes(_impl->readBlobByAsset, 0));
        const bool ok = size == 0 || (blob && sink(static_cast<const uint8_t*>(blob), size));
        sqlite3_reset(_impl->readBlobByAsset);
        if (ok) CountRead(_impl->db, size);
        return ok;
    }

    if (!_impl->assetBlob || !_impl->readChunks) return false;
    sqlite3_reset(_impl->assetBlob);
    BindText(_impl->assetBlob, 1, id);
    if (sqlite3_step(_impl->assetBlob) != SQLITE_ROW) {
        sqlite3_reset(_impl->assetBlob);
        return false;
    }
    const std::string hash = ColumnText(_impl->assetBlob, 0);
    const sqlite3_int64 size = sqlite3_column_int64(_impl->assetBlob, 1);
    sqlite3_reset(_impl->assetBlob);
    if (size < 0) return false;

    sqlite3_int64 at = 0;
    bool ok = true;
    sqlite3_reset(_impl->readChunks);
    BindText(_impl->readChunks, 1, hash);
    while (ok && sqlite3_step(_impl->readChunks) == SQLITE_ROW) {
        const void* data = sqlite3_column_blob(_impl->readChunks, 0);
        const size_t n = static_cast<size_t>(sqlite3_column_bytes(_impl->readChunks, 0));
        if (at + static_cast<sqlite3_int64>(n) > size) { ok = false; break; }
        if (n > 0) ok = data && sink(static_cast<const uint8_t*>(data), n);
        at += static_cast<sqlite3_int64>(n);
    }
    sqlite3_reset(_impl->readChunks);
    // Chunks that do not add up to the blob's size are not its bytes.
    if (!ok || at != size) return false;
    CountRead(_impl->db, static_cast<size_t>(size));
    return true;
}

bool BlobStore::WriteAsset(const std::string& id,
                           const std::string& type,
                           const std::vector<uint8_t>& data,
                           const std::string& originalPath) {
    ConnectionTurn turn{_impl.get()};
    if (_readOnly) return false;
    if (!_impl) return false;

    // Compute the SHA-256 *after* the read-only check so we don't pay
    // the hash cost on a write that's about to fail. The check is also
    // what makes the read-only contract observable to callers — without
    // it, SQLite still rejects the write (returning false at the upsert
    // step) but only after several wasted statement preparations.
    return WriteAssetHashed(id, type, data, Sha256::Compute(data.data(), data.size()), originalPath);
}

namespace {

bool BlobExists(BlobStoreImpl* impl, const std::string& hash) {
    sqlite3_reset(impl->blobExists);
    BindText(impl->blobExists, 1, hash);
    return sqlite3_step(impl->blobExists) == SQLITE_ROW;
}

// Point asset `id` at the stored blob `newHash`, keeping every blob's
// refcount equal to the asset rows that name it.
bool PointAssetAt(BlobStoreImpl* impl, const std::string& id, const std::string& type,
                  const std::string& newHash, const std::string& originalPath) {
    // Look up any existing hash this asset id already points at.
    std::string oldHash;
    sqlite3_reset(impl->getAssetHash);
    BindText(impl->getAssetHash, 1, id);
    if (sqlite3_step(impl->getAssetHash) == SQLITE_ROW) {
        oldHash = ColumnText(impl->getAssetHash, 0);
    }

    // Repoint the asset row to the new hash BEFORE touching the old blob's
    // refcount. ORDER IS LOad-BEARING (#105): `assets.hash` carries a
    // `REFERENCES blobs(hash)` foreign key and `foreign_keys = ON`, so a blob
    // can't be deleted while any asset still points at it. If we ran
    // deleteZeroRefBlob(oldHash) while THIS asset row still referenced oldHash,
    // the DELETE is rejected by the FK constraint (SQLITE_CONSTRAINT, which we
    // don't check) and the now-dead blob lingers in the table at refcount 0
    // forever — invisible to incremental_vacuum AND a full VACUUM, because it's
    // a live row, not a freelist page. That's the per-save .mage bloat: every
    // re-baked canvas leaks its predecessor. (DeleteAsset doesn't hit this: it
    // removes the asset row first, then deletes the blob.) Upserting to newHash
    // here releases the old reference so the cleanup below actually lands.
    sqlite3_reset(impl->upsertAsset);
    BindText(impl->upsertAsset, 1, id);
    BindText(impl->upsertAsset, 2, type);
    BindText(impl->upsertAsset, 3, newHash);
    if (originalPath.empty()) {
        sqlite3_bind_null(impl->upsertAsset, 4);
    } else {
        BindText(impl->upsertAsset, 4, originalPath);
    }
    if (StepWrite(impl->upsertAsset) != SQLITE_DONE) return false;

    // Now adjust refcounts — only when the hash actually changed. Bump the new
    // blob, drop the old, and delete the old blob if that drop hit refcount 0
    // (no asset pins it anymore, so the FK now permits the delete).
    if (oldHash != newHash) {
        bool prepaid = false;
        {
            std::lock_guard<std::mutex> lock(impl->precopyMutex);
            if (impl->precopied.erase(newHash) != 0) {
                impl->prepaidSpent.insert(newHash);
                prepaid = true;
            }
        }
        if (!prepaid) {
            sqlite3_reset(impl->incBlobRef);
            BindText(impl->incBlobRef, 1, newHash);
            StepWrite(impl->incBlobRef);
        }

        if (!oldHash.empty()) {
            sqlite3_reset(impl->decBlobRef);
            BindText(impl->decBlobRef, 1, oldHash);
            StepWrite(impl->decBlobRef);

            sqlite3_reset(impl->deleteZeroRefBlob);
            BindText(impl->deleteZeroRefBlob, 1, oldHash);
            StepWrite(impl->deleteZeroRefBlob);
        }
    }

    return true;
}

} // namespace

bool BlobStore::WriteAssetHashed(const std::string& id,
                                 const std::string& type,
                                 const std::vector<uint8_t>& data,
                                 const std::string& newHash,
                                 const std::string& originalPath) {
    ConnectionTurn turn{_impl.get()};
    TellWrittenOnReturn tell{*this};
    if (_readOnly) return false;
    if (!_impl || newHash.empty() || PrepareWrite() != TransactionResult::Ok) return false;
    if (CountingHere() && CountsFile(_impl->db)) s_countedWriteBytes.fetch_add(data.size(), std::memory_order_relaxed);

    // One savepoint: outside a save's transaction it commits as one, so no
    // half-written blob is ever stored under its hash; inside one it nests.
    // The connection is held throughout: a precopy, stage or drop on a
    // worker shares it and stops at an open transaction it did not open.
    HoldConnection hold(_impl->db);
    if (!ExecSQL(_impl->db, "SAVEPOINT write_asset")) return false;
    bool ok = true;
    // Insert the blob if this content isn't already stored: its row, then its
    // bytes as chunk rows.
    if (!BlobExists(_impl.get(), newHash)) {
        sqlite3_reset(_impl->insertBlob);
        BindText(_impl->insertBlob, 1, newHash);
        sqlite3_bind_int64(_impl->insertBlob, 2, static_cast<sqlite3_int64>(data.size()));
        ok = StepWrite(_impl->insertBlob) == SQLITE_DONE;
        const size_t chunk = static_cast<size_t>(ChunkBytes());
        sqlite3_int64 idx = 0;
        for (size_t at = 0; ok && at < data.size(); at += chunk, idx++) {
            const int n = static_cast<int>(std::min(chunk, data.size() - at));
            sqlite3_reset(_impl->insertChunk);
            BindText(_impl->insertChunk, 1, newHash);
            sqlite3_bind_int64(_impl->insertChunk, 2, idx);
            sqlite3_bind_blob(_impl->insertChunk, 3, data.data() + at, n, SQLITE_STATIC);
            ok = StepWrite(_impl->insertChunk) == SQLITE_DONE;
        }
    }
    ok = ok && PointAssetAt(_impl.get(), id, type, newHash, originalPath);
    if (!ok) ExecSQL(_impl->db, "ROLLBACK TO write_asset");
    ExecSQL(_impl->db, "RELEASE write_asset");
    return ok;
}

bool BlobStore::AliasAsset(const std::string& id, const std::string& type, const std::string& fromId) {
    ConnectionTurn turn{_impl.get()};
    if (_readOnly || !_impl) return false;
    auto from = GetAsset(fromId);
    if (!from || from->hash.empty()) return false;
    return AliasBlob(id, type, from->hash);
}

bool BlobStore::AliasBlob(const std::string& id, const std::string& type, const std::string& hash) {
    ConnectionTurn turn{_impl.get()};
    TellWrittenOnReturn tell{*this};
    if (_readOnly || !_impl || hash.empty() || PrepareWrite() != TransactionResult::Ok) return false;
    StopPrecopies(*_impl);   // a blob mid-copy is not one to name
    if (!BlobExists(_impl.get(), hash)) return false;
    return PointAssetAt(_impl.get(), id, type, hash, "");
}

namespace {

// Insert blob `hash` into `to` with `from`'s bytes, a piece at a time, each a
// fresh chunk row. False leaves no row behind (a failed copy deletes what it
// inserted; its chunk rows go with it).
bool CopyBlobStreamed(const BlobStoreImpl& from, sqlite3* to, const std::string& hash) {
    const auto [fromRow, size] = blob_layout::BlobRow(from.db, hash);
    if (fromRow == 0 || !blob_layout::InsertBlobRow(to, hash, size, 0)) return false;
    std::vector<uint8_t> buffer;
    bool ok = true;
    sqlite3_int64 at = 0;
    for (sqlite3_int64 piece = 0; ok && at < size; piece++) {
        ok = blob_layout::ReadPiece(from.db, from.version, hash, size, piece, ChunkBytes(), buffer) &&
             at + static_cast<sqlite3_int64>(buffer.size()) <= size &&
             blob_layout::InsertChunkRow(to, hash, piece, buffer.data(), static_cast<int>(buffer.size()));
        if (ok) {
            CountRead(from.db, buffer.size());
            at += static_cast<sqlite3_int64>(buffer.size());
        }
    }
    if (ok && CountingHere() && CountsFile(to)) s_countedWriteBytes.fetch_add(static_cast<uint64_t>(size), std::memory_order_relaxed);
    if (!ok) {
        sqlite3_stmt* undo = nullptr;
        if (sqlite3_prepare_v2(to, "DELETE FROM blobs WHERE hash = ?1 AND refcount = 0", -1, &undo, nullptr) == SQLITE_OK) {
            BindText(undo, 1, hash);
            StepWrite(undo);
        }
        sqlite3_finalize(undo);
    }
    return ok;
}

} // namespace

bool BlobStore::CopyAssetFrom(BlobStore& source, const std::string& id) {
    ConnectionTurn turn{_impl.get()};
    ConnectionTurn sourceTurn{source._impl.get()};
    TellWrittenOnReturn tell{*this};
    if (_readOnly || !_impl || !source._impl || &source == this || PrepareWrite() != TransactionResult::Ok) return false;
    StopPrecopies(*_impl);   // a blob mid-copy is not one to point at
    auto meta = source.GetAsset(id);
    if (!meta || meta->hash.empty()) return false;
    // The bytes go store to store a chunk at a time, never whole in memory:
    // a save moves gigabyte proxies this way (#1081). A blob this store
    // already holds is not copied at all.
    if (!BlobExists(_impl.get(), meta->hash) && !CopyBlobStreamed(*source._impl, _impl->db, meta->hash)) return false;
    return PointAssetAt(_impl.get(), id, meta->type, meta->hash, meta->originalPath);
}

// Precopy (#1084): blobs copied into a document ahead of its save, on a
// worker. Each chunk holds both connections' locks (SQLite is built
// serialized, so every call already takes them) for one transaction, which
// commits as the chunk's blob handles close: the main thread waits at most
// one chunk for a store, and no transaction stays open between chunks for
// another write to join.

namespace {


bool ExecHash(sqlite3* db, const char* sql, const std::string& a, const std::string& b = "") {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr) != SQLITE_OK) return false;
    BindText(stmt, 1, a);
    if (!b.empty()) BindText(stmt, 2, b);
    const bool ok = StepWrite(stmt) == SQLITE_DONE;
    sqlite3_finalize(stmt);
    return ok;
}

// The hash asset `id` names, or "" (a local statement: any thread).
std::string AssetHash(sqlite3* db, const std::string& id) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db, "SELECT hash FROM assets WHERE id = ?1", -1, &stmt, nullptr) != SQLITE_OK) return "";
    BindText(stmt, 1, id);
    std::string hash = sqlite3_step(stmt) == SQLITE_ROW ? ColumnText(stmt, 0) : "";
    sqlite3_finalize(stmt);
    return hash;
}

// Whether an asset row names blob `hash` (the assets.hash index).
bool Named(sqlite3* db, const std::string& hash) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db, "SELECT 1 FROM assets WHERE hash = ?1 LIMIT 1", -1, &stmt, nullptr) != SQLITE_OK) return true;
    BindText(stmt, 1, hash);
    const bool named = sqlite3_step(stmt) == SQLITE_ROW;
    sqlite3_finalize(stmt);
    return named;
}

} // namespace

void BlobStore::SetPrecopyChunkBytesForTests(int bytes) {
    s_chunkBytes.store(bytes > 0 ? bytes : 0);
}

BlobStore::Precopy::Precopy(BlobStore& dest, BlobStore& source, std::vector<std::string> hashes)
    : _dest(dest), _source(source), _hashes(std::move(hashes)) {
    dest.PrepareWrite();   // here, on the store's own thread; Run stops without it
    for (BlobStoreImpl* impl : {dest._impl.get(), source._impl.get()}) {
        if (!impl) continue;
        std::lock_guard<std::mutex> lock(impl->precopyMutex);
        impl->precopyJobs++;
    }
}

BlobStore::Precopy::~Precopy() {
    for (BlobStoreImpl* impl : {_dest._impl.get(), _source._impl.get()}) {
        if (!impl) continue;
        std::lock_guard<std::mutex> lock(impl->precopyMutex);
        if (--impl->precopyJobs == 0) impl->precopyIdle.notify_all();
    }
}

bool BlobStore::Precopy::Cancelled() const {
    return _dest._impl->precopyCancel.load() || _source._impl->precopyCancel.load();
}

size_t BlobStore::Precopy::Run(const Progress& progress) {
    BlobStoreImpl* dest = _dest._impl.get();
    BlobStoreImpl* source = _source._impl.get();
    if (_dest._readOnly || !dest || !source || !dest->db || !source->db || dest == source || !dest->writable) return 0;
    // A build without SQLite's mutexes could not share a connection.
    if (!sqlite3_db_mutex(dest->db) || !sqlite3_db_mutex(source->db)) return 0;

    uint64_t total = 0;
    std::vector<sqlite3_int64> sizes;
    {
        HoldConnection lockSource(source->db);
        for (const std::string& hash : _hashes) {
            sizes.push_back(blob_layout::BlobRow(source->db, hash).second);
            total += static_cast<uint64_t>(sizes.back());
        }
    }
    const bool diag = std::getenv("MAGERIE_PRECOPY_DIAG") != nullptr;
    using Clock = std::chrono::steady_clock;
    const auto ms = [](Clock::time_point a) { return std::chrono::duration<double, std::milli>(Clock::now() - a).count(); };
    std::vector<uint8_t> buffer;
    uint64_t done = 0;
    size_t present = 0;
    for (size_t i = 0; i < _hashes.size() && !Cancelled(); i++) {
        const std::string& hash = _hashes[i];
        const sqlite3_int64 size = sizes[i];
        // Under its own hash from the first chunk: nothing names the row, and
        // a save or copy into this store stops the job first (StopPrecopies),
        // which deletes a row it did not finish, its chunks with it.
        bool ok = size > 0;
        double insertMs = 0, longestChunkMs = 0;
        {
            HoldConnection lockDest(dest->db);
            // A save is open: it copies what it needs itself.
            if (sqlite3_get_autocommit(dest->db) == 0) break;
            if (blob_layout::BlobRow(dest->db, hash).first != 0) {
                if (Named(dest->db, hash)) {
                    present++;
                    done += static_cast<uint64_t>(size);
                    continue;
                }
                // Unnamed: what a crash left mid-copy, maybe half of it.
                ExecHash(dest->db, "DELETE FROM blobs WHERE hash = ?1", hash);
            }
            const auto t0 = Clock::now();
            // refcount 1: paid ahead for the save's first pointer (BlobStoreImpl::precopied).
            ok = ok && blob_layout::InsertBlobRow(dest->db, hash, size, 1);
            insertMs = ms(t0);
        }
        sqlite3_int64 at = 0;
        for (sqlite3_int64 piece = 0; ok && at < size; piece++) {
            if (Cancelled()) { ok = false; break; }
            const auto t0 = Clock::now();
            {
                HoldConnection lockSource(source->db);
                ok = blob_layout::ReadPiece(source->db, source->version, hash, size, piece, ChunkBytes(), buffer) &&
                     at + static_cast<sqlite3_int64>(buffer.size()) <= size;
            }
            if (!ok) break;
            const int n = static_cast<int>(buffer.size());
            {
                // The chunk row commits on its own (autocommit): a fresh insert,
                // so its pages are new and nothing is journaled first (#1160).
                HoldConnection lockDest(dest->db);
                if (sqlite3_get_autocommit(dest->db) == 0) { ok = false; break; }
                ok = blob_layout::InsertChunkRow(dest->db, hash, piece, buffer.data(), n);
            }
            longestChunkMs = std::max(longestChunkMs, ms(t0));
            if (ok) {
                at += n;
                done += static_cast<uint64_t>(n);
                if (progress) progress(done, total);
            }
            // Hand the connections over to a call waiting for one (the main
            // thread never waits more than a chunk).
            while ((dest->callsWaiting.load() > 0 || source->callsWaiting.load() > 0) && !Cancelled()) {
                std::this_thread::sleep_for(std::chrono::microseconds(100));
            }
        }
        if (diag) {
            fprintf(stderr, "[PRECOPY-DIAG] %lld bytes chunk=%d insert=%.1fms longestChunk=%.1fms ok=%d\n",
                    static_cast<long long>(size), ChunkBytes(), insertMs, longestChunkMs, ok ? 1 : 0);
        }
        HoldConnection lockDest(dest->db);
        if (ok) {
            std::lock_guard<std::mutex> lock(dest->precopyMutex);
            dest->precopied.insert(hash);
            present++;
            continue;
        }
        // Unfinished: the row goes, unless an asset names it now (one did not
        // when the job began). Inside a transaction its next save's sweep
        // drops it instead.
        if (sqlite3_get_autocommit(dest->db) != 0) {
            ExecHash(dest->db, "DELETE FROM blobs WHERE hash = ?1 AND hash NOT IN (SELECT hash FROM assets)", hash);
        }
    }
    {
        HoldConnection lockDest(dest->db);
        _dest.TellWritten();
    }
    return present;
}

BlobStore::Drop::Drop(BlobStore& store, std::vector<std::pair<std::string, std::string>> idsAndHashes)
    : _store(store), _idsAndHashes(std::move(idsAndHashes)) {
    store.PrepareWrite();
    if (BlobStoreImpl* impl = store._impl.get()) {
        std::lock_guard<std::mutex> lock(impl->precopyMutex);
        impl->precopyJobs++;
    }
}

BlobStore::Drop::~Drop() {
    if (BlobStoreImpl* impl = _store._impl.get()) {
        std::lock_guard<std::mutex> lock(impl->precopyMutex);
        if (--impl->precopyJobs == 0) impl->precopyIdle.notify_all();
    }
}

size_t BlobStore::Drop::Run() {
    BlobStoreImpl* impl = _store._impl.get();
    if (_store._readOnly || !impl || !impl->db || !impl->writable || !sqlite3_db_mutex(impl->db)) return 0;
    size_t dropped = 0;
    for (const auto& [id, hash] : _idsAndHashes) {
        if (impl->precopyCancel.load()) break;
        {
            HoldConnection lock(impl->db);
            if (sqlite3_get_autocommit(impl->db) == 0) break;
            if (hash.empty() || AssetHash(impl->db, id) != hash) continue;
            if (!ExecHash(impl->db, "DELETE FROM assets WHERE id = ?1 AND hash = ?2", id, hash)) continue;
            if (!Named(impl->db, hash)) ExecHash(impl->db, "DELETE FROM blobs WHERE hash = ?1", hash);
            dropped++;
        }
        while (impl->callsWaiting.load() > 0 && !impl->precopyCancel.load()) {
            std::this_thread::sleep_for(std::chrono::microseconds(100));
        }
    }
    HoldConnection lock(impl->db);
    _store.TellWritten();
    return dropped;
}

BlobStore::StageFile::StageFile(BlobStore& store, std::string id, std::string type, std::string path, std::string originalPath)
    : _store(store), _id(std::move(id)), _type(std::move(type)), _path(std::move(path)), _originalPath(std::move(originalPath)) {
    store.PrepareWrite();
    if (BlobStoreImpl* impl = store._impl.get()) {
        std::lock_guard<std::mutex> lock(impl->precopyMutex);
        impl->precopyJobs++;
    }
}

BlobStore::StageFile::~StageFile() {
    if (BlobStoreImpl* impl = _store._impl.get()) {
        std::lock_guard<std::mutex> lock(impl->precopyMutex);
        if (--impl->precopyJobs == 0) impl->precopyIdle.notify_all();
    }
}

bool BlobStore::StageFile::Run() {
    BlobStoreImpl* impl = _store._impl.get();
    if (_store._readOnly || !impl || !impl->db || !impl->writable || !sqlite3_db_mutex(impl->db) || _id.empty()) return false;
    const auto cancelled = [impl] { return impl->precopyCancel.load(); };
    const auto handOver = [impl, &cancelled] {
        while (impl->callsWaiting.load() > 0 && !cancelled()) std::this_thread::sleep_for(std::chrono::microseconds(100));
    };
    std::ifstream in(OsFsPath(_path), std::ios::binary);
    if (!in) return false;
    const int chunk = ChunkBytes();
    std::vector<uint8_t> buffer(static_cast<size_t>(chunk));
    const auto readChunk = [&in, &buffer, chunk]() -> int {
        in.read(reinterpret_cast<char*>(buffer.data()), chunk);
        return static_cast<int>(in.gcount());
    };

    // 1. The hash, a chunk at a time, holding no lock.
    Sha256 sha;
    sqlite3_int64 size = 0;
    for (int n = readChunk(); n > 0; n = readChunk()) {
        if (cancelled()) return false;
        sha.Update(buffer.data(), static_cast<size_t>(n));
        size += n;
    }
    sha.Finalize();
    const std::string hash = sha.HexDigest();
    if (size > sqlite3_limit(impl->db, SQLITE_LIMIT_LENGTH, -1)) return false;

    // Asset `id` names `hash` now, one more reference; the blob it named
    // before loses one (a fresh id names none).
    const auto pointAsset = [this, impl, &hash]() -> bool {
        const std::string oldHash = AssetHash(impl->db, _id);
        sqlite3_stmt* stmt = nullptr;
        if (sqlite3_prepare_v2(impl->db,
                "INSERT INTO assets (id, type, hash, original_path) VALUES (?1, ?2, ?3, ?4) "
                "ON CONFLICT(id) DO UPDATE SET type = excluded.type, hash = excluded.hash, "
                "original_path = excluded.original_path", -1, &stmt, nullptr) != SQLITE_OK) return false;
        BindText(stmt, 1, _id);
        BindText(stmt, 2, _type);
        BindText(stmt, 3, hash);
        if (_originalPath.empty()) sqlite3_bind_null(stmt, 4); else BindText(stmt, 4, _originalPath);
        const bool ok = StepWrite(stmt) == SQLITE_DONE;
        sqlite3_finalize(stmt);
        if (ok && !oldHash.empty() && oldHash != hash) {
            ExecHash(impl->db, "UPDATE blobs SET refcount = refcount - 1 WHERE hash = ?1", oldHash);
            ExecHash(impl->db, "DELETE FROM blobs WHERE hash = ?1 AND refcount <= 0", oldHash);
        }
        return ok;
    };

    // 2. Stored already: one more reference and the row. A row no asset
    // names yet is another stage of the same bytes still
    // writing: wait for it to land (or go), never name its half.
    for (;;) {
        if (cancelled()) return false;
        {
            HoldConnection lock(impl->db);
            if (sqlite3_get_autocommit(impl->db) == 0) return false;
            if (blob_layout::BlobRow(impl->db, hash).first == 0) {
                // refcount 1: the reference the asset row takes at the end.
                if (!blob_layout::InsertBlobRow(impl->db, hash, size, 1)) return false;
                break;
            }
            if (Named(impl->db, hash)) {
                const bool ok = ExecHash(impl->db, "UPDATE blobs SET refcount = refcount + 1 WHERE hash = ?1", hash) && pointAsset();
                _store.TellWritten();
                return ok;
            }
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    handOver();

    // 3. The bytes, a chunk row a transaction (each a fresh insert, written
    // once, #1160), the lock held only to write.
    in.clear();
    in.seekg(0);
    bool ok = static_cast<bool>(in);
    sqlite3_int64 piece = 0;
    for (sqlite3_int64 at = 0; ok && at < size; at += chunk, piece++) {
        if (cancelled()) { ok = false; break; }
        const int n = readChunk();
        if (n <= 0 || at + n > size) { ok = false; break; }
        {
            HoldConnection lock(impl->db);
            if (sqlite3_get_autocommit(impl->db) == 0) { ok = false; break; }
            ok = blob_layout::InsertChunkRow(impl->db, hash, piece, buffer.data(), n);
        }
        handOver();
    }

    // 4. The row last: until it lands nothing names the blob.
    HoldConnection lock(impl->db);
    if (ok && !cancelled() && sqlite3_get_autocommit(impl->db) != 0) ok = pointAsset();
    else ok = false;
    // Unfinished, or unnamed after all: no half blob stays under its hash.
    if (!ok && !Named(impl->db, hash)) ExecHash(impl->db, "DELETE FROM blobs WHERE hash = ?1", hash);
    _store.TellWritten();
    return ok;
}

// Inside a transaction (Begin): blob rows no asset names go, all but the ones
// this handle's precopies finished for the save about to name them. What a
// crash left mid-copy is never in that set, so it is dropped before any copy
// could find it by its hash. Deleting a blob row deletes its chunk rows.
static void SweepUnnamedBlobs(BlobStoreImpl& impl) {
    std::vector<std::string> unnamed;
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(impl.db, "SELECT hash FROM blobs WHERE hash NOT IN (SELECT hash FROM assets)",
            -1, &stmt, nullptr) != SQLITE_OK) return;
    while (sqlite3_step(stmt) == SQLITE_ROW) unnamed.push_back(ColumnText(stmt, 0));
    sqlite3_finalize(stmt);
    std::set<std::string> keep;
    {
        std::lock_guard<std::mutex> lock(impl.precopyMutex);
        keep = impl.precopied;
    }
    for (const std::string& hash : unnamed) {
        if (!keep.count(hash)) ExecHash(impl.db, "DELETE FROM blobs WHERE hash = ?1", hash);
    }
}

std::optional<std::string> BlobStore::ReadAssetText(const std::string& id) {
    auto bytes = ReadAsset(id);
    if (!bytes) return std::nullopt;
    return std::string(reinterpret_cast<const char*>(bytes->data()), bytes->size());
}

bool BlobStore::WriteAssetText(const std::string& id,
                               const std::string& type,
                               const std::string& content,
                               const std::string& originalPath) {
    std::vector<uint8_t> bytes(content.begin(), content.end());
    return WriteAsset(id, type, bytes, originalPath);
}

bool BlobStore::DeleteAsset(const std::string& id) {
    ConnectionTurn turn{_impl.get()};
    TellWrittenOnReturn tell{*this};
    if (_readOnly) return false;
    if (!_impl) return false;

    std::string oldHash;
    sqlite3_reset(_impl->getAssetHash);
    BindText(_impl->getAssetHash, 1, id);
    if (sqlite3_step(_impl->getAssetHash) == SQLITE_ROW) {
        oldHash = ColumnText(_impl->getAssetHash, 0);
    }
    if (oldHash.empty()) return false;
    if (PrepareWrite() != TransactionResult::Ok) return false;

    sqlite3_reset(_impl->deleteAsset);
    BindText(_impl->deleteAsset, 1, id);
    if (StepWrite(_impl->deleteAsset) != SQLITE_DONE) return false;

    sqlite3_reset(_impl->decBlobRef);
    BindText(_impl->decBlobRef, 1, oldHash);
    StepWrite(_impl->decBlobRef);

    sqlite3_reset(_impl->deleteZeroRefBlob);
    BindText(_impl->deleteZeroRefBlob, 1, oldHash);
    StepWrite(_impl->deleteZeroRefBlob);

    return true;
}

std::vector<AssetMeta> BlobStore::ListAssets() {
    ConnectionTurn turn{_impl.get()};
    std::vector<AssetMeta> out;
    if (!_impl || !_impl->listAssets) return out;
    sqlite3_reset(_impl->listAssets);
    while (sqlite3_step(_impl->listAssets) == SQLITE_ROW) {
        AssetMeta meta;
        meta.id           = ColumnText(_impl->listAssets, 0);
        meta.type         = ColumnText(_impl->listAssets, 1);
        meta.hash         = ColumnText(_impl->listAssets, 2);
        meta.byteSize     = static_cast<uint64_t>(sqlite3_column_int64(_impl->listAssets, 3));
        meta.originalPath = ColumnText(_impl->listAssets, 4);
        out.push_back(std::move(meta));
    }
    return out;
}

void BlobStore::SetBusyTimeout(int ms) {
    if (_impl && _impl->db) sqlite3_busy_timeout(_impl->db, ms);
}

BlobStore::TransactionResult BlobStore::BeginTransaction() {
    ConnectionTurn turn{_impl.get()};
    if (_readOnly || !_impl || !_impl->db) return TransactionResult::Failed;
    // A precopy stops first and drops the row it had not finished (#1084).
    StopPrecopies(*_impl);
    const auto ready = PrepareWrite();
    if (ready != TransactionResult::Ok) return ready;
    const auto result = ExecTransaction(_impl->db, "BEGIN IMMEDIATE");
    if (result == TransactionResult::Ok) SweepUnnamedBlobs(*_impl);
    return result;
}

// Current auto_vacuum mode from the file header: 0 = NONE, 1 = FULL,
// 2 = INCREMENTAL, -1 on query failure.
static int QueryAutoVacuumMode(sqlite3* db) {
    sqlite3_stmt* stmt = nullptr;
    if (sqlite3_prepare_v2(db, "PRAGMA auto_vacuum", -1, &stmt, nullptr) != SQLITE_OK) return -1;
    int mode = -1;
    if (sqlite3_step(stmt) == SQLITE_ROW) mode = sqlite3_column_int(stmt, 0);
    sqlite3_finalize(stmt);
    return mode;
}

BlobStore::TransactionResult BlobStore::CommitTransaction() {
    ConnectionTurn turn{_impl.get()};
    TellWrittenOnReturn tell{*this};
    if (_readOnly || !_impl || !_impl->db) return TransactionResult::Failed;
    const auto result = ExecTransaction(_impl->db, "COMMIT");
    if (result != TransactionResult::Ok) return result;
    {
        // What the save named is named; the rest goes at the next one.
        std::lock_guard<std::mutex> lock(_impl->precopyMutex);
        _impl->precopied.clear();
        _impl->prepaidSpent.clear();
    }

    // Return freelist pages this commit produced (blob row drops via
    // DeleteAsset, replaced blobs in WriteAsset) to the OS so the file stays
    // tight. Vacuum pragmas must run OUTSIDE a transaction; we're in autocommit
    // now (post-COMMIT). Two cases:
    //
    //  - INCREMENTAL mode — every .mage Create()d by current code is born this
    //    way (see Create()). The cheap per-commit incremental_vacuum returns
    //    just this commit's freed pages.
    //  - NONE mode — legacy .mage files minted before auto_vacuum was wired up
    //    (older library docs, hand-built fixtures). incremental_vacuum is a
    //    silent no-op on these, so they bloat forever (#105): a brush
    //    tweak that re-bakes canvases leaks ~25 MB of replaced blobs per save.
    //    Migrate such a file ONCE — set the mode and run a full VACUUM, which
    //    both materializes the header change and compacts every accumulated
    //    freelist page. The header now reads INCREMENTAL, so subsequent commits
    //    take the cheap incremental path above.
    if (QueryAutoVacuumMode(_impl->db) == 0 /* NONE: legacy, never migrated */) {
        ResetAllStatements(_impl->db);
        ExecSQL(_impl->db, "PRAGMA auto_vacuum = INCREMENTAL");
        ExecSQL(_impl->db, "VACUUM");
    } else {
        ExecSQL(_impl->db, "PRAGMA incremental_vacuum");
    }
    return TransactionResult::Ok;
}

bool BlobStore::Rollback() {
    ConnectionTurn turn{_impl.get()};
    if (_readOnly) return false;
    if (!_impl || !_impl->db) return false;
    if (!ExecSQL(_impl->db, "ROLLBACK")) return false;
    // The pointers that spent a precopy's paid-ahead ref are undone.
    std::lock_guard<std::mutex> lock(_impl->precopyMutex);
    _impl->precopied.insert(_impl->prepaidSpent.begin(), _impl->prepaidSpent.end());
    _impl->prepaidSpent.clear();
    return true;
}

bool BlobStore::InTransaction() const {
    ConnectionTurn turn{_impl.get()};
    if (!_impl || !_impl->db) return false;
    return sqlite3_get_autocommit(_impl->db) == 0;
}

bool BlobStore::HasMoved() const {
    ConnectionTurn turn{_impl.get()};
    if (!_impl || !_impl->db) return false;
    int moved = 0;
    if (sqlite3_file_control(_impl->db, "main", SQLITE_FCNTL_HAS_MOVED, &moved) != SQLITE_OK) return false;
    return moved != 0;
}

bool BlobStore::Compact() {
    ConnectionTurn turn{_impl.get()};
    if (_readOnly) return false;
    if (!_impl || !_impl->db) return false;
    // VACUUM (and `auto_vacuum` mode change) cannot run inside an open
    // transaction. Bail before we touch anything so the in-flight save
    // state stays consistent.
    if (sqlite3_get_autocommit(_impl->db) == 0) return false;
    if (PrepareWrite() != TransactionResult::Ok) return false;

    ResetAllStatements(_impl->db);

    // Set the mode first; SQLite materialises the change during the next
    // VACUUM. On files that were already in incremental mode this is a
    // cheap no-op. On legacy NONE-mode files it's the migration step.
    if (!ExecSQL(_impl->db, "PRAGMA auto_vacuum = INCREMENTAL")) return false;
    if (!ExecSQL(_impl->db, "VACUUM")) return false;
    // VACUUM rewrote the file, whether or not SQLite ran the commit hook for it.
    _impl->committed.store(true);
    TellWritten();
    return true;
}

} // namespace magerie
