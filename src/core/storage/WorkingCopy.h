#pragma once

// A local working copy of a document on a network share (B1 of
// docs/working-copy-design.md).
//
// Two writers over SMB tore a .mage while Magerie reported success, and
// SQLite's locks cannot stop that there.
// So a document on a network volume is copied to <AppData::Dir>/working/<id>/
// when it opens, and every SQLite read and write goes to that copy: the store
// path. The share file, the document path, is only ever replaced whole. A
// save commits locally; then the copy-back takes a snapshot of the working
// copy, writes it beside the document as a temp file, flushes it to the
// server, checks that the document is still the file this window last saw,
// and renames the temp over it.
//
// The check compares the file's identity: SQLite's file change counter
// (header bytes 24-27, raised by every commit of any SQLite writer and by
// nothing else), its size, and its modified time. A document that changed
// since the open or the last copy-back was written by someone else, so the
// copy-back refuses and the working copy keeps the work: the person chooses
// Save As, Replace Their Version, or Cancel.
//
// The snapshot reads the working copy under a read transaction on a
// connection of its own, so a commit on the main connection meanwhile waits
// for it (working copies are opened with a busy timeout) instead of tearing
// it. The rest of the copy-back holds no lock.
//
// All file work runs on two worker threads per registry: one for opens
// (each decides, off the main thread, whether the document wants a working
// copy at all: statfs on a share that stopped answering can block), one for
// copy-backs and closes, in order. So an open never waits behind another
// document's upload. One copy-back is in flight per document and at most one
// more is queued; a newer request replaces the queued one, since each
// carries the whole document. The registry itself is main-thread only. Each working folder's source.json says which document it
// is a copy of, the share file's identity as last seen, and which local
// commit the share holds, so a crash leaves enough to offer the work again
// (B3).

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <thread>

namespace magerie {

class IFileSystem;

// A document file as the share shows it. `exists` false: no file there.
struct FileIdentity {
    bool exists = false;
    uint32_t changeCounter = 0;   // SQLite header bytes 24-27, big-endian
    uint64_t size = 0;
    uint64_t modifiedAt = 0;      // ms since the epoch, as the server stamps it
    bool operator==(const FileIdentity& o) const {
        return exists == o.exists && changeCounter == o.changeCounter && size == o.size && modifiedAt == o.modifiedAt;
    }
    bool operator!=(const FileIdentity& o) const { return !(*this == o); }
};

// One stat and one read of the first 100 bytes. nullopt when the file is
// there but cannot be read; exists == false when it is not there.
std::optional<FileIdentity> ReadFileIdentity(IFileSystem& fs, const std::string& path);

// SQLite's file change counter of a header's first 100 bytes; nullopt when
// they are not an SQLite header.
std::optional<uint32_t> ChangeCounterOf(const uint8_t* header, size_t length);

// How long a save on a working copy waits for a copy-back's snapshot.
constexpr int kWorkingCopyBusyMs = 10'000;

enum class CopyBackOutcome { Landed, Conflict, Failed };

struct CopyBackResult {
    CopyBackOutcome outcome = CopyBackOutcome::Failed;
    FileIdentity share;         // Landed: the new identity. Conflict: what is there now.
    uint32_t uploaded = 0;      // Landed: the working copy's change counter now on the share
    std::string reason;         // Failed: why (the share is gone, the file is in use, ...)
    // How long each step took, in ms; 0 for a step not reached. What a copy
    // over a share costs, and where it waits.
    int64_t snapshotMs = 0;     // the working copy into the outbox
    int64_t writeMs = 0;        // the outbox beside the document, flushed
    int64_t checkMs = 0;        // the document's identity read
    int64_t renameMs = 0;       // the rename over the document
};

struct WorkingCopyOpen {
    bool ok = false;
    // On a local volume (and not forced): no working copy; open the document
    // in place. `storePath` is the document path.
    bool inPlace = false;
    std::string storePath;      // the working copy, which SQLite opens
    std::string folder;         // <root>/<id>
    FileIdentity share;         // the share file as copied
    std::string reason;         // !ok: why (the open does not go ahead in place)
};

struct WorkingCopyClose {
    bool deleted = false;       // the working folder is gone
    bool synced = false;        // the share holds the working copy's last commit
    // The copy-back the close ran first, when the share did not hold it.
    std::optional<CopyBackResult> copyBack;
};

// Bytes done and the total, on the main thread: at most every 100 ms, and
// once at the end.
using CopyProgress = std::function<void(uint64_t done, uint64_t total)>;

class WorkingCopies {
public:
    // `root`: where the working folders live (<AppData::Dir>/working).
    WorkingCopies(IFileSystem& fs, std::string root);
    ~WorkingCopies();

    // Whether a document at `documentPath` gets a working copy: on a network
    // volume, or one the OS cannot name; or anywhere when forced
    // (MAGERIE_WORKING_COPY=always, or SetForcedForTests). Asks the file
    // system, which can block on a share that stopped answering: Open and
    // Create ask on their worker. Main thread only for an agent's save.
    bool Wanted(const std::string& documentPath);
    void SetForcedForTests(std::optional<bool> forced) { _forced = forced; }

    // Main thread. On the open worker: a document on a local volume comes
    // back `inPlace`; any other is copied into a new working folder.
    // `progress` and `done` run on the main thread. A document that changed
    // while it was being copied is copied again (up to three times).
    void Open(const std::string& documentPath, CopyProgress progress,
              std::function<void(const WorkingCopyOpen&)> done);

    // Main thread. A save onto a new path, on the open worker: `inPlace` for
    // a local volume; for a share, a new working folder whose store path has
    // no file yet (the caller creates the document there), checked at the
    // first copy-back against what is at `documentPath` now (nothing, or the
    // file the person chose to replace).
    void Create(const std::string& documentPath, std::function<void(const WorkingCopyOpen&)> done);

    // Main thread. After a local save: copy the working copy back to its
    // document. `force` skips the identity check (Replace Their Version).
    // `done` runs on the main thread for this request, or with the result of
    // the request that replaced it in the queue.
    void CopyBack(const std::string& storePath, bool force,
                  std::function<void(const CopyBackResult&)> done);

    // Main thread, once the window's own connection to `storePath` is closed.
    // When no copy-back is under way or queued: if the share holds the working
    // copy's last commit (its change counter is the one last copied back), or
    // with `discard`, the folder is deleted. Otherwise one copy-back runs
    // first, checked, never forced (a commit with no copy-back after it: an
    // autosave, a migration at open), and the folder goes when it lands. When
    // it does not, the working copy stays registered, so the caller can ask
    // (Save As, Replace Their Version, Discard) and call CopyBack or Close
    // again. A folder left at quit is found by recovery (B3).
    void Close(const std::string& storePath, bool discard, std::function<void(const WorkingCopyClose&)> done);

    // Teardown, main thread. Stops the workers: a copy-back under way
    // finishes its rename or stops at its next block (the share untouched,
    // the folder kept); the rest are dropped. Before the owner files go, so
    // no rename lands after another machine could claim the document.
    // Idempotent; the destructor calls it.
    void Stop();
    // Main thread, once the window's stores are closed (a quit, after Stop;
    // a JS reload): forgets every working copy, deleting each folder whose
    // last commit the share holds, or that never got a store. The rest stay
    // on disk for recovery (B3). Before Stop, one whose copy-back is still
    // running (a reload) is forgotten and its folder left too.
    void ForgetAll();

    bool IsWorkingCopy(const std::string& storePath) const;
    std::string DocumentPathOf(const std::string& storePath) const;
    // Uploading or queued.
    bool Busy(const std::string& storePath) const;

    const std::string& Root() const { return _root; }
    // Tests keep their working folders under their own temp folder.
    void SetRootForTests(std::string root) { _root = std::move(root); }
    // Tests: each snapshot holds its read transaction this long first, so a
    // commit meanwhile can be shown to wait for it.
    void SetSnapshotDelayForTests(int ms) { _snapshotDelayMs = ms; }
    // Tests: whether a snapshot of `storePath` holds its read transaction
    // now. A commit made then waits for it, and goes in the next copy-back.
    static bool SnapshotHeldForTests(const std::string& storePath);
    // Tests: snapshots of `storePath` wait there, holding the read
    // transaction, until the gate opens (an empty path; or 10 s pass).
    static void GateSnapshotsForTests(const std::string& storePath);

private:
    struct Entry;
    struct Job { std::function<void()> work; };
    enum Lane { kOpenLane = 0, kUploadLane = 1, kLanes = 2 };

    void Post(Lane lane, std::function<void()> work);
    void WorkerLoop(Lane lane);
    // Wanted, on a worker: `forced` was read on the main thread.
    bool WantedFrom(std::optional<bool> forced, const std::string& documentPath);
    // Runs `fn` on the main thread, unless this registry is gone by then.
    void OnMain(std::function<void()> fn);
    void StartNext(const std::string& storePath);
    void FinishCloseIfIdle(const std::string& storePath);
    // On the main thread, once a folder is ready: registers it.
    void Adopt(const WorkingCopyOpen& out, const std::string& documentPath, const FileIdentity& base,
               uint32_t uploaded, const std::string& machine, long pid, int64_t openedMs);

    IFileSystem& _fs;
    std::string _root;
    std::optional<bool> _forced;
    std::map<std::string, std::unique_ptr<Entry>> _entries;   // by store path, main thread
    std::shared_ptr<bool> _alive;

    // Set at shutdown: a copy under way stops at its next block (the share
    // is untouched and the folder stays for recovery) instead of holding up
    // the quit.
    std::atomic<bool> _stopping{false};
    std::atomic<int> _snapshotDelayMs{0};
    std::mutex _m;
    std::condition_variable _cv;
    std::deque<Job> _jobs[kLanes];
    bool _stop = false;
    std::thread _workers[kLanes];
};

} // namespace magerie
