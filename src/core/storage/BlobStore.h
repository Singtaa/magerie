#pragma once

#include <string>
#include <vector>
#include <optional>
#include <memory>
#include <cstdint>
#include <functional>

namespace magerie {

struct BlobStoreImpl;

// Metadata for a logical asset record (maps a stable user-facing id to a
// content-addressed blob). The blob hash is SHA-256 hex of the asset bytes.
struct AssetMeta {
    std::string id;
    std::string type;           // e.g. "canvasData", "importedImage", "thumbnail"
    std::string hash;           // SHA-256 hex (64 chars)
    uint64_t    byteSize = 0;
    std::string originalPath;   // Optional, empty when unused
};

// SQLite-backed single-file document store.
//
// Backing schema (user_version = 2, #1160):
//   manifest(id=1 singleton, json TEXT)
//   blobs(hash PK, byte_size, mime, refcount)
//   blob_chunks(hash -> blobs.hash ON DELETE CASCADE, idx, data), PK (hash, idx)
//   assets(id PK, type, hash -> blobs.hash, original_path)
//
// A blob's bytes are its chunk rows in idx order, each written once as a
// fresh insert. Layout 1 (user_version = 1) kept them in a blobs.data column.
// Either opens as it is: opening never changes the file (#1516). A store's
// first write migrates layout 1 in one transaction, once a copy of the file
// is beside it (OldCopy.h). A later layout is refused (FromNewerVersion).
//
// Assets share blobs via SHA-256 content addressing. Refcounts are maintained
// on WriteAsset/DeleteAsset so that orphan blobs are GC'd the moment nothing
// references them — no sweep pass needed.
class BlobStore {
public:
    ~BlobStore();

    BlobStore(const BlobStore&) = delete;
    BlobStore& operator=(const BlobStore&) = delete;
    BlobStore(BlobStore&& other) noexcept;
    BlobStore& operator=(BlobStore&& other) noexcept;

    // Open an existing .mage (SQLite) file, leaving its bytes alone until the
    // first write. Returns nullptr if the file does not exist, is not a valid
    // SQLite database, or is a newer Magerie's. `keepOldFile` false: the
    // first write to a layout-1 file keeps no copy of it (a draft, a working
    // copy: not the person's file).
    static std::unique_ptr<BlobStore> Open(const std::string& path, bool keepOldFile = true);

    // Whether `path` is a .mage of a later layout than this build reads: a
    // newer Magerie wrote it, and no save here may replace it.
    static bool FromNewerVersion(const std::string& path);

    // Open an existing .mage in **read-only, immutable** mode. Mutator
    // methods (WriteAsset / WriteManifest / Begin / Commit / DeleteAsset /
    // Rollback) will fail. SQLite is told via `?immutable=1` URI that the
    // file will not be written to, which (a) hard-rejects any accidental
    // write attempt at the SQLite layer, and (b) suppresses creation of
    // any journal sidecar entirely (no `-journal`, no `-wal`, no `-shm`).
    //
    // Use for libraries (MAL, User Library) that we only ever read. The
    // writable open path (Open) uses DELETE journal mode, so it produces
    // no `-wal` / `-shm` sidecars either, and only a short-lived
    // `-journal` file during an open transaction; this read-only path
    // remains the right choice when "we will never write" is part of the
    // contract — same-machine library files we'd be embarrassed to
    // corrupt by a stray writeAsset.
    //
    // The "immutable" promise is per-handle: another writer can still
    // open the same file via Open() and modify it. This handle won't see
    // the writes; reload the handle to refresh.
    static std::unique_ptr<BlobStore> OpenReadOnly(const std::string& path);

    // Create a new empty .mage file (overwrites if it already exists).
    static std::unique_ptr<BlobStore> Create(const std::string& path);

    // True when this handle was opened read-only via OpenReadOnly().
    bool IsReadOnly() const { return _readOnly; }

    // How long a write waits for another connection's lock before it fails.
    // None by default. A working copy (core/storage/WorkingCopy.h) sets one:
    // its copy-back's snapshot holds a read lock while it copies the file, and
    // a save meanwhile waits for it instead of failing.
    void SetBusyTimeout(int ms);

    // Manifest (single-row table; overwrites on every write).
    std::optional<std::string> ReadManifest();
    bool WriteManifest(const std::string& json);

    // Assets
    bool HasAsset(const std::string& id) const;
    std::optional<AssetMeta> GetAsset(const std::string& id);
    std::optional<std::vector<uint8_t>> ReadAsset(const std::string& id);
    // ReadAsset without the whole buffer: `sink` gets the bytes in order, a
    // chunk row at a time (layout 1: the one value), and may stop the read
    // by answering false. False when there is no such asset, the sink
    // stopped, or the chunks do not add up to the blob's size. Holds this
    // connection for the whole read: use a handle of its own (a worker's
    // OpenReadOnly), not the document's.
    bool ReadAssetChunks(const std::string& id, const std::function<bool(const uint8_t*, size_t)>& sink);
    bool WriteAsset(const std::string& id,
                    const std::string& type,
                    const std::vector<uint8_t>& data,
                    const std::string& originalPath = "");
    // WriteAsset for bytes whose SHA-256 the caller already has from a
    // trusted source (a layer file this session wrote under its own hash,
    // #317): skips hashing them again. A blob already stored under that
    // hash is not written twice.
    bool WriteAssetHashed(const std::string& id,
                          const std::string& type,
                          const std::vector<uint8_t>& data,
                          const std::string& hash,
                          const std::string& originalPath = "");
    // Text variants: UTF-8 encoded — convenience over the binary methods.
    std::optional<std::string> ReadAssetText(const std::string& id);
    bool WriteAssetText(const std::string& id,
                        const std::string& type,
                        const std::string& content,
                        const std::string& originalPath = "");
    // Point asset `id` at the blob asset `fromId` already points at: one
    // more row on the same bytes, no bytes moved or hashed. An Image layer
    // that still shows the picture it started from is stored this way.
    // False when `fromId` is not in this store.
    bool AliasAsset(const std::string& id, const std::string& type, const std::string& fromId);
    // The same, naming the blob by its SHA-256: false when no blob with that
    // hash is stored. A save whose bytes the store already holds (a
    // timelapse segment that IS an imported picture) writes nothing.
    bool AliasBlob(const std::string& id, const std::string& type, const std::string& hash);
    bool DeleteAsset(const std::string& id);
    std::vector<AssetMeta> ListAssets();
    // Copy one asset (bytes, type, original path) from another store under
    // the same id, inside this store's open transaction when there is one.
    // The bytes never leave native code and keep the source's hash, and
    // stream a chunk at a time: a copy never holds the asset whole (#821,
    // #1081).
    bool CopyAssetFrom(BlobStore& source, const std::string& id);

    // Blobs copied in ahead of a save, on a worker thread (#1084), so the
    // save's own transaction only points asset rows at them (CopyAssetFrom
    // finds each blob and copies nothing). Made on the thread that owns both
    // stores: closing either then stops the job at its next chunk and waits
    // for it. Run once, on any thread. Each chunk is its own transaction,
    // holding the two connections' locks only while it copies, so the main
    // thread waits at most one chunk for a store, and nothing stays open
    // between chunks for another write to join. Nothing names a blob until a
    // save points an asset at it. A Begin, CopyAssetFrom or AliasBlob on
    // `dest` stops a running job first, and a stopped job deletes the blob
    // it had not finished, so no copy ever finds half a blob by its hash.
    // Begin also drops every blob no asset names (a crash mid-copy, a save
    // that never came) except the ones this handle's precopies finished. A
    // store inside a transaction (a save already running) ends the job: that
    // save copies.
    class Precopy {
    public:
        // After each chunk, on the copying thread, with both locks held.
        using Progress = std::function<void(uint64_t done, uint64_t total)>;
        Precopy(BlobStore& dest, BlobStore& source, std::vector<std::string> hashes);
        ~Precopy();
        Precopy(const Precopy&) = delete;
        Precopy& operator=(const Precopy&) = delete;
        // How many of the blobs `dest` now holds, copied or already there.
        size_t Run(const Progress& progress = nullptr);
    private:
        bool Cancelled() const;
        BlobStore& _dest;
        BlobStore& _source;
        std::vector<std::string> _hashes;
    };
    // Assets deleted on a worker thread (#1084): a save's staged copies, once
    // the file holds them, off the save's main-thread path. Made on the
    // thread that owns the store (a close then stops it at its next asset and
    // waits), run once on any thread, one asset at a time on the store's own
    // connection, handed over between assets like a precopy. A blob goes when
    // no other asset names it, and refcount is not kept (#1103), so this is
    // only for a store no other code reads a refcount from: a session's
    // staging file.
    class Drop {
    public:
        // Each id is dropped only while it still names its hash: a write
        // under the same id since then stays.
        Drop(BlobStore& store, std::vector<std::pair<std::string, std::string>> idsAndHashes);
        ~Drop();
        Drop(const Drop&) = delete;
        Drop& operator=(const Drop&) = delete;
        // How many of the assets it deleted.
        size_t Run();
    private:
        BlobStore& _store;
        std::vector<std::pair<std::string, std::string>> _idsAndHashes;
    };
    // A file's bytes into asset `id` on a worker thread (#1084 P2: a render's
    // output into the session's staging store), made on the thread that owns
    // the store (a close then stops it at its next chunk and waits). A
    // streamed hash first, holding no lock; then the blob's row and the file
    // a chunk row at a time, each chunk its own transaction, handed over
    // between chunks like a precopy; the asset row last, so a stage cut off
    // leaves nothing named and deletes its half blob. Bytes stored already
    // take only a reference and the row. Not inside a transaction (Begin):
    // then it does nothing.
    class StageFile {
    public:
        StageFile(BlobStore& store, std::string id, std::string type, std::string path, std::string originalPath);
        ~StageFile();
        StageFile(const StageFile&) = delete;
        StageFile& operator=(const StageFile&) = delete;
        // Whether asset `id` names the file's bytes now.
        bool Run();
    private:
        BlobStore& _store;
        std::string _id, _type, _path, _originalPath;
    };
    // Tests and measurements: the bytes of one chunk row a store writes,
    // and of one step of a precopy or a stage (1 MB). 0 = the default.
    static void SetPrecopyChunkBytesForTests(int bytes);

    // Transactional save. A single save boundary typically does:
    //   Begin(); writeAsset(...); writeAsset(...); writeManifest(json); Commit();
    // NotKept: a layout-1 file's first write could not keep its copy first
    // (a full disk), so nothing was written.
    enum class TransactionResult { Ok, Locked, NotKept, Failed };
    TransactionResult BeginTransaction();
    TransactionResult CommitTransaction();
    bool Begin() { return BeginTransaction() == TransactionResult::Ok; }
    bool Commit() { return CommitTransaction() == TransactionResult::Ok; }
    bool Rollback();
    bool InTransaction() const;

    // Whether the file this store opened was renamed over or deleted since
    // (another machine's working-copy copy-back replaced it on this disk).
    // SQLite then refuses every write ("attempt to write a readonly
    // database"), so a save asks instead. The unix VFS reports it; elsewhere
    // false (Windows refuses the rename while the file is open).
    bool HasMoved() const;

    // Force a full reclaim of the database file: rewrite via `VACUUM`,
    // returning every freelist page to the OS. Backs an explicit "Compact
    // Document" action — the heavy option for the rare case where the user
    // wants the smallest possible on-disk footprint. New `.mage` files
    // don't normally need this because Commit() already runs
    // `incremental_vacuum` after every successful commit. VACUUM rewrites
    // the whole file so it's O(file size); not for the hot path.
    // Must NOT be called inside an open transaction.
    bool Compact();

    const std::string& GetPath() const { return _path; }

    // Told when a write of this process has reached a store's file: once
    // after each write made outside a transaction (it commits on its own),
    // once after each Commit, after a Compact. Never for a read, a rollback
    // or a refused write. Called on the writing thread, after the write
    // returns, with the path the store was opened at. One per process; the
    // platform's document layer sets it: macOS moves NSDocument's known
    // modification date, or its next File > Save meets "changed by another
    // application" and writes nothing (MagerieDocument.mm).
    using WrittenObserver = void (*)(const std::string& path);
    static void SetWrittenObserver(WrittenObserver observer);

    // Tests: every ReadAsset waits this long first, on every store and
    // thread (a document on a slow share). 0 = none.
    static void SetReadDelayForTests(uint32_t ms);

    // Tests: count what every store runs on the calling thread from now on,
    // the main thread in the app (the document is never read
    // or written there). Statements are every SQL statement a connection
    // starts, so a cached page counts too: each is a lock and a header read
    // on the file in DELETE journal mode. Turning it on resets the counts.
    struct CountedIo {
        uint64_t statements = 0;
        uint64_t readBytes = 0;    // ReadAsset
        uint64_t largestRead = 0;  // the most bytes one read held at once
        uint64_t writeBytes = 0;   // WriteAsset / WriteAssetHashed
        uint64_t commits = 0;      // transactions committed
        uint64_t written = 0;      // times the written observer was told
    };
    // `onlyFile`: only connections to a file of that name (no folder).
    static void CountThreadIoForTests(bool on, const std::string& onlyFile = "");
    static CountedIo CountedIoForTests();

private:
    BlobStore(const std::string& path, std::unique_ptr<BlobStoreImpl> impl, bool readOnly);

    // Every write's first step, on the store's own thread: the first one
    // settles what the open left alone (the journal mode, layout 1). Ok at
    // once after that; else the file is as it was.
    TransactionResult PrepareWrite();

    // Tells the written observer if a commit landed since it last told and
    // no transaction is open. Every mutator runs it on its way out.
    void TellWritten();
    friend struct TellWrittenOnReturn;

    std::string _path;
    std::unique_ptr<BlobStoreImpl> _impl;
    bool _readOnly = false;
};

} // namespace magerie
