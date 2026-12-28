#include "storage/WorkingCopy.h"
#include "os/Process.h"

#include "storage/BlobLayout.h"
#include "storage/OldCopy.h"
#include "storage/SqliteFile.h"
#include "async/MainThreadQueue.h"
#include "fs/FileSystem.h"
#include "json/Json.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <random>
#include <set>
#include <utility>
#include <variant>
#include <vector>


namespace magerie {

namespace {

constexpr size_t kHeaderBytes = 100;
constexpr int kOpenCopyTries = 3;
// How long the snapshot waits for a commit on the main connection to finish.
constexpr int kSnapshotBusyMs = 60'000;
constexpr const char* kRecordName = "source.json";
constexpr const char* kOutboxName = ".outbox.mage";
constexpr int64_t kProgressEveryMs = 100;

int64_t SteadyMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now().time_since_epoch()).count();
}

int64_t NowMs() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

std::string RandomId() {
    std::random_device rd;
    std::mt19937_64 gen((static_cast<uint64_t>(rd()) << 32) ^ rd());
    char buf[17];
    snprintf(buf, sizeof buf, "%016llx", static_cast<unsigned long long>(gen()));
    return buf;
}

std::string IdentityJson(const FileIdentity& id) {
    char buf[192];
    snprintf(buf, sizeof buf, "{\"exists\":%s,\"changeCounter\":%u,\"size\":%llu,\"modifiedAt\":%llu}",
             id.exists ? "true" : "false", id.changeCounter,
             static_cast<unsigned long long>(id.size), static_cast<unsigned long long>(id.modifiedAt));
    return buf;
}

// source.json: what a working folder is a copy of, for the next copy-back and
// for recovery after a crash (B3).
struct Record {
    std::string document;
    FileIdentity base;          // the share file as last seen
    uint32_t uploaded = 0;      // the working copy's change counter the share holds
    uint32_t snapshot = 0;      // the counter of the copy-back last started
    std::string machine;
    long pid = 0;
    int64_t openedMs = 0;
};

std::string RecordJson(const Record& r) {
    std::string out = "{\"document\":" + json::Quote(r.document);
    out += ",\"base\":" + IdentityJson(r.base);
    out += ",\"uploaded\":" + std::to_string(r.uploaded);
    out += ",\"snapshot\":" + std::to_string(r.snapshot);
    out += ",\"machine\":" + json::Quote(r.machine);
    out += ",\"pid\":" + std::to_string(r.pid);
    out += ",\"opened\":" + std::to_string(r.openedMs) + "}\n";
    return out;
}

bool WriteRecord(IFileSystem& fs, const std::string& folder, const Record& r) {
    return !std::holds_alternative<FSError>(fs.UpdateFileAtomic(fs.Join({folder, kRecordName}), RecordJson(r)));
}

std::string ErrorText(const FSError& e) {
    return e.message.empty() ? std::string("file system error") : e.message;
}

// Tests (SnapshotHeldForTests, GateSnapshotsForTests): the working copies
// whose snapshot holds its read transaction now, and the one whose snapshots
// wait there until the gate opens.
std::mutex gHeldMutex;
std::condition_variable gGateOpened;
std::set<std::string> gHeld;
std::string gGated;
constexpr auto kGateMaxWait = std::chrono::seconds(10);

// Copies the working copy to `outbox` under a read transaction of its own, so
// a commit on the main connection waits for the copy instead of tearing it.
int LayoutAt(IFileSystem& fs, const std::string& path);

bool Snapshot(IFileSystem& fs, const std::string& store, const std::string& outbox,
              int delayMs, uint32_t* counter, std::string* reason) {
    sqlite3* db = nullptr;
    if (OpenSqliteFile(store, &db, SQLITE_OPEN_READONLY) != SQLITE_OK) {
        *reason = std::string("could not open the working copy: ") + (db ? sqlite3_errmsg(db) : "out of memory");
        if (db) sqlite3_close(db);
        return false;
    }
    sqlite3_busy_timeout(db, kSnapshotBusyMs);
    bool ok = sqlite3_exec(db, "BEGIN", nullptr, nullptr, nullptr) == SQLITE_OK;
    // A deferred transaction takes its read lock at the first read.
    sqlite3_stmt* read = nullptr;
    ok = ok && sqlite3_prepare_v2(db, "SELECT count(*) FROM sqlite_master", -1, &read, nullptr) == SQLITE_OK
            && sqlite3_step(read) == SQLITE_ROW;
    if (read) sqlite3_finalize(read);
    if (!ok) {
        *reason = std::string("could not read the working copy: ") + sqlite3_errmsg(db);
    } else {
        {
            std::unique_lock<std::mutex> lock(gHeldMutex);
            gHeld.insert(store);
            // A gate left shut (a failed test) opens by itself, so the worker
            // never hangs.
            gGateOpened.wait_for(lock, kGateMaxWait, [&] { return gGated != store; });
        }
        if (delayMs > 0) std::this_thread::sleep_for(std::chrono::milliseconds(delayMs));
        const auto copied = fs.CopyFileData(store, outbox, nullptr, /*flush*/ false);
        if (const auto* err = std::get_if<FSError>(&copied)) {
            ok = false;
            *reason = "could not take a snapshot: " + ErrorText(*err);
        }
    }
    sqlite3_exec(db, "COMMIT", nullptr, nullptr, nullptr);
    {
        std::lock_guard<std::mutex> lock(gHeldMutex);
        gHeld.erase(store);
    }
    sqlite3_close(db);
    if (!ok) return false;
    const auto head = fs.ReadFileRange(outbox, 0, kHeaderBytes);
    const auto* bytes = std::get_if<std::vector<uint8_t>>(&head);
    const std::optional<uint32_t> c = bytes ? ChangeCounterOf(bytes->data(), bytes->size()) : std::nullopt;
    if (!c) {
        *reason = "the snapshot is not a document";
        return false;
    }
    *counter = *c;
    return true;
}

// One copy-back, on the worker: snapshot the working copy, write it beside
// the document, flush, check the document is still `base` (unless `force`),
// rename. `record` is updated and written as it goes.
CopyBackResult RunCopyBack(IFileSystem& fs, const std::atomic<bool>& stopping, int snapshotDelayMs,
                           const std::string& storePath, const std::string& documentPath,
                           const std::string& folder, const FileIdentity& base, bool force, Record& record);

} // namespace

std::optional<uint32_t> ChangeCounterOf(const uint8_t* header, size_t length) {
    static const char kMagic[16] = {'S', 'Q', 'L', 'i', 't', 'e', ' ', 'f', 'o', 'r', 'm', 'a', 't', ' ', '3', '\0'};
    if (!header || length < 28 || std::memcmp(header, kMagic, sizeof kMagic) != 0) return std::nullopt;
    return (static_cast<uint32_t>(header[24]) << 24) | (static_cast<uint32_t>(header[25]) << 16)
         | (static_cast<uint32_t>(header[26]) << 8) | static_cast<uint32_t>(header[27]);
}

std::optional<FileIdentity> ReadFileIdentity(IFileSystem& fs, const std::string& path) {
    const auto st = fs.Stat(path);
    if (const auto* err = std::get_if<FSError>(&st)) {
        if (err->code == FSErrorCode::NotFound) return FileIdentity{};
        return std::nullopt;
    }
    const FileStats& s = std::get<FileStats>(st);
    if (s.isDirectory) return std::nullopt;
    const auto head = fs.ReadFileRange(path, 0, kHeaderBytes);
    const auto* bytes = std::get_if<std::vector<uint8_t>>(&head);
    if (!bytes) return std::nullopt;
    FileIdentity id;
    id.exists = true;
    id.size = s.size;
    id.modifiedAt = s.modifiedAt;
    // Something that is not a document still has an identity: counter 0.
    id.changeCounter = ChangeCounterOf(bytes->data(), bytes->size()).value_or(0);
    return id;
}

struct WorkingCopies::Entry {
    std::string documentPath;
    std::string folder;
    FileIdentity base;
    Record record;
    bool uploading = false;
    struct Request {
        bool force = false;
        std::vector<std::function<void(const CopyBackResult&)>> done;
    };
    std::optional<Request> queued;
    std::vector<std::function<void(const WorkingCopyClose&)>> closing;
    bool discard = false;
};

WorkingCopies::WorkingCopies(IFileSystem& fs, std::string root)
    : _fs(fs), _root(std::move(root)), _alive(std::make_shared<bool>(true)) {
    for (int lane = 0; lane < kLanes; lane++) {
        _workers[lane] = std::thread([this, lane] { WorkerLoop(static_cast<Lane>(lane)); });
    }
}

WorkingCopies::~WorkingCopies() {
    *_alive = false;
    Stop();
}

void WorkingCopies::Stop() {
    _stopping = true;
    {
        std::lock_guard<std::mutex> lock(_m);
        _stop = true;
    }
    _cv.notify_all();
    for (std::thread& worker : _workers) {
        if (worker.joinable()) worker.join();
    }
}

void WorkingCopies::ForgetAll() {
    bool joined = false;
    {
        std::lock_guard<std::mutex> lock(_m);
        joined = _stop;
    }
    for (const auto& [storePath, e] : _entries) {
        // Once the workers are joined, a flag still set is a job that will
        // never run (its landing never reached the main thread: the record
        // is then older than the share, and the folder stays).
        if (!joined && (e->uploading || e->queued)) continue;
        const std::optional<FileIdentity> store = ReadFileIdentity(_fs, storePath);
        const bool none = store && !store->exists;
        const bool synced = store && store->exists && store->changeCounter == e->record.uploaded;
        if (none || synced) _fs.DeleteRecursive(e->folder);
    }
    _entries.clear();
}

void WorkingCopies::Post(Lane lane, std::function<void()> work) {
    {
        std::lock_guard<std::mutex> lock(_m);
        _jobs[lane].push_back(Job{std::move(work)});
    }
    _cv.notify_all();
}

void WorkingCopies::WorkerLoop(Lane lane) {
    for (;;) {
        Job job;
        {
            std::unique_lock<std::mutex> lock(_m);
            _cv.wait(lock, [this, lane] { return _stop || !_jobs[lane].empty(); });
            // A job under way finishes; the rest are dropped at shutdown and
            // their folders found by recovery (B3).
            if (_stop) return;
            job = std::move(_jobs[lane].front());
            _jobs[lane].pop_front();
        }
        job.work();
    }
}

void WorkingCopies::OnMain(std::function<void()> fn) {
    std::shared_ptr<bool> alive = _alive;
    MainThreadQueue::Post([alive, fn = std::move(fn)] {
        if (*alive) fn();
    });
}

bool WorkingCopies::Wanted(const std::string& documentPath) {
    return WantedFrom(_forced, documentPath);
}

bool WorkingCopies::WantedFrom(std::optional<bool> forced, const std::string& documentPath) {
    if (forced) return *forced;
    const char* env = std::getenv("MAGERIE_WORKING_COPY");
    if (env && std::strcmp(env, "always") == 0) return true;
    return _fs.VolumeOf(documentPath) != VolumeKind::Local;
}

void WorkingCopies::Open(const std::string& documentPath, CopyProgress progress,
                         std::function<void(const WorkingCopyOpen&)> done) {
    IFileSystem& fs = _fs;
    const std::string root = _root;
    const std::string machine = fs.MachineName();
    // On the worker: passed on to the main thread, at most every 100 ms.
    auto lastPost = std::make_shared<std::atomic<int64_t>>(0);
    std::function<bool(uint64_t, uint64_t)> onWorker =
        [this, progress = std::move(progress), lastPost](uint64_t doneBytes, uint64_t total) {
            if (_stopping) return false;
            if (!progress) return true;
            const int64_t now = SteadyMs();
            if (doneBytes < total && now - lastPost->load() < kProgressEveryMs) return true;
            lastPost->store(now);
            OnMain([progress, doneBytes, total] { progress(doneBytes, total); });
            return true;
        };
    Post(kOpenLane, [this, &fs, root, machine, forced = _forced, documentPath, onWorker = std::move(onWorker),
                     done = std::move(done)] {
        WorkingCopyOpen out;
        Record record;
        if (!WantedFrom(forced, documentPath)) {
            out.ok = true;
            out.inPlace = true;
            out.storePath = documentPath;
            OnMain([out, done] {
                if (done) done(out);
            });
            return;
        }
        const std::string folder = fs.Join({root, RandomId()});
        const auto made = fs.EnsurePrivateDir(root);
        const auto madeFolder = std::holds_alternative<FSError>(made) ? made : fs.Mkdir(folder);
        if (const auto* err = std::get_if<FSError>(&madeFolder)) {
            out.reason = "could not make the working folder: " + ErrorText(*err);
        } else {
            const std::string store = fs.Join({folder, fs.Basename(documentPath)});
            for (int attempt = 0; attempt < kOpenCopyTries && !out.ok && out.reason.empty(); attempt++) {
                const std::optional<FileIdentity> before = ReadFileIdentity(fs, documentPath);
                if (!before || !before->exists) {
                    out.reason = before ? "the document is not there" : "the document cannot be read";
                    break;
                }
                const auto copied = fs.CopyFileData(documentPath, store, onWorker, /*flush*/ true);
                if (const auto* err = std::get_if<FSError>(&copied)) {
                    out.reason = "could not copy the document: " + ErrorText(*err);
                    break;
                }
                const std::optional<FileIdentity> after = ReadFileIdentity(fs, documentPath);
                // Changed while it was copied: someone saved meanwhile.
                if (!after || *after != *before) continue;
                record.document = documentPath;
                record.base = *after;
                record.uploaded = after->changeCounter;
                record.snapshot = after->changeCounter;
                record.machine = machine;
                record.pid = os::CurrentProcessId();
                record.openedMs = NowMs();
                if (!WriteRecord(fs, folder, record)) {
                    out.reason = "could not write the working folder's record";
                    break;
                }
                out.ok = true;
                out.storePath = store;
                out.folder = folder;
                out.share = *after;
            }
            if (!out.ok && out.reason.empty()) out.reason = "the document kept changing while it was copied";
            if (!out.ok) fs.DeleteRecursive(folder);
        }
        OnMain([this, out, record, done] {
            if (out.ok) Adopt(out, record.document, record.base, record.uploaded, record.machine, record.pid, record.openedMs);
            if (done) done(out);
        });
    });
}

void WorkingCopies::Create(const std::string& documentPath, std::function<void(const WorkingCopyOpen&)> done) {
    IFileSystem& fs = _fs;
    const std::string root = _root;
    const std::string machine = fs.MachineName();
    Post(kOpenLane, [this, &fs, root, machine, forced = _forced, documentPath, done = std::move(done)] {
        WorkingCopyOpen out;
        Record record;
        if (!WantedFrom(forced, documentPath)) {
            out.ok = true;
            out.inPlace = true;
            out.storePath = documentPath;
            OnMain([out, done] {
                if (done) done(out);
            });
            return;
        }
        const std::string folder = fs.Join({root, RandomId()});
        const auto made = fs.EnsurePrivateDir(root);
        const auto madeFolder = std::holds_alternative<FSError>(made) ? made : fs.Mkdir(folder);
        const std::optional<FileIdentity> there = ReadFileIdentity(fs, documentPath);
        if (const auto* err = std::get_if<FSError>(&madeFolder)) {
            out.reason = "could not make the working folder: " + ErrorText(*err);
        } else if (!there) {
            out.reason = "what is at the path cannot be read";
            fs.DeleteRecursive(folder);
        } else if (there->exists && LayoutAt(fs, documentPath) == blob_layout::kNewer) {
            out.reason = "a newer Magerie made the file there; save under another name";
            fs.DeleteRecursive(folder);
        } else {
            record.document = documentPath;
            record.base = *there;
            // Nothing of this working copy is on the share yet.
            record.uploaded = 0;
            record.snapshot = 0;
            record.machine = machine;
            record.pid = os::CurrentProcessId();
            record.openedMs = NowMs();
            if (!WriteRecord(fs, folder, record)) {
                out.reason = "could not write the working folder's record";
                fs.DeleteRecursive(folder);
            } else {
                out.ok = true;
                out.storePath = fs.Join({folder, fs.Basename(documentPath)});
                out.folder = folder;
                out.share = *there;
            }
        }
        OnMain([this, out, record, done] {
            if (out.ok) Adopt(out, record.document, record.base, record.uploaded, record.machine, record.pid, record.openedMs);
            if (done) done(out);
        });
    });
}

void WorkingCopies::Adopt(const WorkingCopyOpen& out, const std::string& documentPath, const FileIdentity& base,
                          uint32_t uploaded, const std::string& machine, long pid, int64_t openedMs) {
    auto entry = std::make_unique<Entry>();
    entry->documentPath = documentPath;
    entry->folder = out.folder;
    entry->base = base;
    entry->record.document = documentPath;
    entry->record.base = base;
    entry->record.uploaded = uploaded;
    entry->record.snapshot = uploaded;
    entry->record.machine = machine;
    entry->record.pid = pid;
    entry->record.openedMs = openedMs;
    _entries[out.storePath] = std::move(entry);
}

void WorkingCopies::CopyBack(const std::string& storePath, bool force,
                             std::function<void(const CopyBackResult&)> done) {
    const auto found = _entries.find(storePath);
    if (found == _entries.end()) {
        CopyBackResult r;
        r.reason = "not a working copy";
        if (done) done(r);
        return;
    }
    Entry& e = *found->second;
    if (!e.queued) e.queued = Entry::Request{};
    // A newer request carries the whole document too: it takes the queued
    // one's place, and both callers hear its result.
    e.queued->force = e.queued->force || force;
    if (done) e.queued->done.push_back(std::move(done));
    StartNext(storePath);
}

void WorkingCopies::StartNext(const std::string& storePath) {
    const auto found = _entries.find(storePath);
    if (found == _entries.end()) return;
    Entry& e = *found->second;
    if (e.uploading || !e.queued) return;
    Entry::Request request = std::move(*e.queued);
    e.queued.reset();
    e.uploading = true;
    IFileSystem& fs = _fs;
    Post(kUploadLane, [this, &fs, storePath, documentPath = e.documentPath, folder = e.folder, base = e.base,
          record = e.record, request = std::move(request)]() mutable {
        const CopyBackResult r = RunCopyBack(fs, _stopping, _snapshotDelayMs.load(), storePath, documentPath,
                                             folder, base, request.force, record);
        OnMain([this, storePath, r, record, done = std::move(request.done)] {
            const auto it = _entries.find(storePath);
            if (it != _entries.end()) {
                Entry& entry = *it->second;
                entry.uploading = false;
                entry.record = record;
                if (r.outcome == CopyBackOutcome::Landed) entry.base = r.share;
            }
            for (const auto& fn : done) {
                if (fn) fn(r);
            }
            StartNext(storePath);
            FinishCloseIfIdle(storePath);
        });
    });
}

void WorkingCopies::Close(const std::string& storePath, bool discard,
                          std::function<void(const WorkingCopyClose&)> done) {
    const auto found = _entries.find(storePath);
    if (found == _entries.end()) {
        if (done) done(WorkingCopyClose{});
        return;
    }
    Entry& e = *found->second;
    e.discard = e.discard || discard;
    e.closing.push_back(std::move(done));
    FinishCloseIfIdle(storePath);
}

void WorkingCopies::FinishCloseIfIdle(const std::string& storePath) {
    const auto found = _entries.find(storePath);
    if (found == _entries.end()) return;
    Entry& e = *found->second;
    if (e.closing.empty() || e.uploading || e.queued) return;
    std::vector<std::function<void(const WorkingCopyClose&)>> closing = std::move(e.closing);
    const bool discard = e.discard;
    e.closing.clear();
    e.discard = false;
    // Busy until the close's own work is done: a CopyBack meanwhile queues.
    e.uploading = true;
    IFileSystem& fs = _fs;
    Post(kUploadLane, [this, &fs, storePath, documentPath = e.documentPath, folder = e.folder, base = e.base,
          record = e.record, discard, closing = std::move(closing)]() mutable {
        WorkingCopyClose out;
        const std::optional<FileIdentity> store = ReadFileIdentity(fs, storePath);
        out.synced = store && store->exists && store->changeCounter == record.uploaded;
        if (!discard && !out.synced) {
            out.copyBack = RunCopyBack(fs, _stopping, _snapshotDelayMs.load(), storePath, documentPath, folder,
                                       base, /*force*/ false, record);
            out.synced = out.copyBack->outcome == CopyBackOutcome::Landed;
        }
        if (discard || out.synced) out.deleted = !std::holds_alternative<FSError>(fs.DeleteRecursive(folder));
        OnMain([this, storePath, out, record, discard, closing = std::move(closing)] {
            const auto it = _entries.find(storePath);
            if (it != _entries.end()) {
                if (discard || out.synced) {
                    // A copy-back asked for meanwhile has nothing left to copy.
                    std::optional<Entry::Request> queued = std::move(it->second->queued);
                    _entries.erase(it);
                    if (queued) {
                        CopyBackResult closed;
                        closed.reason = "the document was closed";
                        for (const auto& fn : queued->done) {
                            if (fn) fn(closed);
                        }
                    }
                } else {
                    // Not on the share: kept, for the caller to ask about.
                    Entry& entry = *it->second;
                    entry.uploading = false;
                    entry.record = record;
                }
            }
            for (const auto& fn : closing) {
                if (fn) fn(out);
            }
            StartNext(storePath);
            FinishCloseIfIdle(storePath);
        });
    });
}

namespace {

int LayoutAt(IFileSystem& fs, const std::string& path) {
    const auto head = fs.ReadFileRange(path, 0, kHeaderBytes);
    const auto* bytes = std::get_if<std::vector<uint8_t>>(&head);
    return bytes ? blob_layout::HeaderVersion(bytes->data(), bytes->size()) : 0;
}

// The first copy-back over a file of the old layout (#1516): it stays beside
// the document under its own name, as a save in place leaves it (OldCopy.h).
bool KeepOldOnShare(IFileSystem& fs, const std::string& documentPath) {
    const std::string kept = OldCopyPath(documentPath);
    if (kept.empty()) return false;
    const auto copied = fs.CopyFileData(documentPath, kept, nullptr, /*flush*/ true);
    if (std::holds_alternative<FSError>(copied)) {
        fs.Delete(kept);
        return false;
    }
    return true;
}

CopyBackResult RunCopyBack(IFileSystem& fs, const std::atomic<bool>& stopping, int snapshotDelayMs,
                           const std::string& storePath, const std::string& documentPath,
                           const std::string& folder, const FileIdentity& base, bool force, Record& record) {
    CopyBackResult r;
    const std::string outbox = fs.Join({folder, kOutboxName});
    uint32_t counter = 0;
    std::string reason;
    int64_t at = SteadyMs();
    const auto step = [&at](int64_t* ms) { const int64_t now = SteadyMs(); *ms = now - at; at = now; };
    const bool snapped = Snapshot(fs, storePath, outbox, snapshotDelayMs, &counter, &reason);
    step(&r.snapshotMs);
    if (!snapped) {
        r.reason = reason;
        fs.Delete(outbox);
        return r;
    }
    record.snapshot = counter;
    WriteRecord(fs, folder, record);
    const std::string temp = fs.Join({fs.Dirname(documentPath),
                                      ".~" + fs.Basename(documentPath) + ".upload-" + RandomId()});
    const auto wrote = fs.CopyFileData(outbox, temp,
        [&stopping](uint64_t, uint64_t) { return !stopping.load(); }, /*flush*/ true);
    step(&r.writeMs);
    if (const auto* err = std::get_if<FSError>(&wrote)) {
        r.reason = "could not write beside the document: " + ErrorText(*err);
        fs.Delete(temp);
    } else {
        // The check sits as close to the rename as it can.
        const std::optional<FileIdentity> now = ReadFileIdentity(fs, documentPath);
        step(&r.checkMs);
        if (!now) {
            r.reason = "could not read the document on the share";
            fs.Delete(temp);
        } else if (!force && *now != base) {
            r.outcome = CopyBackOutcome::Conflict;
            r.share = *now;
            fs.Delete(temp);
        } else if (now->exists && LayoutAt(fs, documentPath) == 1 && LayoutAt(fs, temp) != 1 && !KeepOldOnShare(fs, documentPath)) {
            r.reason = "could not keep a copy of the old file beside it";
            fs.Delete(temp);
        } else {
            const auto replaced = fs.RenameOver(temp, documentPath);
            step(&r.renameMs);
            if (const auto* err = std::get_if<FSError>(&replaced)) {
                r.reason = "could not replace the document: " + ErrorText(*err);
                fs.Delete(temp);
            } else {
                r.outcome = CopyBackOutcome::Landed;
                r.uploaded = counter;
                // A failed read leaves no base this window can vouch for: the
                // next copy-back then asks rather than overwrites.
                const std::optional<FileIdentity> landed = ReadFileIdentity(fs, documentPath);
                r.share = landed ? *landed : FileIdentity{true, 0, 0, 0};
                record.base = r.share;
                record.uploaded = counter;
                WriteRecord(fs, folder, record);
            }
        }
    }
    fs.Delete(outbox);
    return r;
}

} // namespace

bool WorkingCopies::IsWorkingCopy(const std::string& storePath) const {
    return _entries.count(storePath) != 0;
}

std::string WorkingCopies::DocumentPathOf(const std::string& storePath) const {
    const auto found = _entries.find(storePath);
    return found == _entries.end() ? std::string{} : found->second->documentPath;
}

bool WorkingCopies::SnapshotHeldForTests(const std::string& storePath) {
    std::lock_guard<std::mutex> lock(gHeldMutex);
    return gHeld.count(storePath) > 0;
}

void WorkingCopies::GateSnapshotsForTests(const std::string& storePath) {
    {
        std::lock_guard<std::mutex> lock(gHeldMutex);
        gGated = storePath;
    }
    gGateOpened.notify_all();
}

bool WorkingCopies::Busy(const std::string& storePath) const {
    const auto found = _entries.find(storePath);
    return found != _entries.end() && (found->second->uploading || found->second->queued.has_value());
}

} // namespace magerie
