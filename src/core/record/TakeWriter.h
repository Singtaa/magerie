#pragma once

// A take's file, from Record to its place beside the board
// (docs/design/record-mode.md section 2b). Opens the .mgr (the board cloned,
// or baked by JS before) and writes the take's tables and take_meta at once,
// so a crash keeps the take's identity. Takes rows on any call and writes
// them on its own thread, one checked transaction a batch, and each payload
// streamed in chunks in a transaction of its own, so a tap never waits on
// the disk and a large file never sits in memory. A batch's payloads are
// written before its rows, so a row never names bytes the take lacks.
//
// A write that fails ends the take: OnFailed says why, at once, and nothing
// more is written but the finish. Finish runs on the writer thread: every
// queued row, the readable layer from the stored rows (TakeTimeline.h), the
// rest of take_meta and the move beside the board. Recover finishes a take
// a crash left "recording" the same way, from its rows.
//
// TakeRecorder (capture and the graph diff) is its only writer of rows.

#include "record/TakeFold.h"
#include "record/TakeFormat.h"

#include <atomic>
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <utility>
#include <vector>

struct sqlite3;

namespace magerie {

class FileLock;

class TakeWriter {
public:
    struct OpenOptions {
        std::string path;
        // A saved .mage cloned as the take's board; empty when the board is
        // at `path` already.
        std::string cloneFrom;
        std::string startWallClock;
        // JS's fields, one take_meta row a member (the recorder's own keys
        // are not JS's to overwrite), written at Record.
        std::string metaJson;
        // Finish moves the take to "<saveBeside> N.mgr", the first free N;
        // empty leaves it. In take_meta too, for a recovered take.
        std::string saveBeside;
        // On the writer thread, once: the first write that failed, in words.
        std::function<void(const std::string& reason)> onFailed;
        // The board is still being written to `path`: the writer thread
        // waits for BoardReady before the take's tables and its first row.
        bool boardPending = false;
        // No board is in the file, and take_meta says so ("board": "none").
        bool light = false;
        // A punch-in (TakeFold.h): the take it goes into at the finish, in
        // place of the move beside the board. Open reads the take's identity
        // and holds the take's punch lock until the finish.
        PunchIn punch;
    };
    struct Payload {
        double t = 0;
        std::string kind, name, mime, filePath, bytes;
        // A file's size when it was pasted (-1: unknown). The writer reads the
        // file later, on its own thread; one it cannot open, or that reads
        // short of this, is lost (Finished::lost).
        int64_t fileSize = -1;
        // Its row says name, size and hash; its bytes are not kept.
        bool hashOnly = false;
    };
    struct Cursor {
        std::string hash;
        int w = 0, h = 0, hx = 0, hy = 0;
        std::string png;
    };
    struct FinishOptions {
        double endMs = 0;
        std::string stoppedBy;
        // The take's counts as take_meta "counts" lists them; "timeline" is
        // added.
        std::vector<std::pair<std::string, uint64_t>> counts;
        std::string costJson;
    };
    struct Finished {
        std::string path;  // where the take is now; "" when it never became one
        double endMs = 0;
        std::string stoppedBy;
        std::string startWallClock;
        std::string countsJson;
        // False when a write failed (the file holds what reached it) or a
        // pasted file was lost.
        bool complete = true;
        bool failed = false;    // a write failed, and the take stopped there
        std::string error;      // why it is not complete, in words
        // The pasted files the writer could not read whole: each is in the
        // take as a row of size -1, with no bytes.
        std::vector<std::string> lost;
        std::string moveError;  // the move beside the board failed
        // A punch-in: the take it went into, and its recording there; or,
        // saved on its own (the take changed, the fold failed), why.
        std::string foldedInto;
        int64_t recording = 0;
        bool onItsOwn = false;
        std::string foldError;
    };

    // A finished take as JS reads it (magerie.record's NativeTakeResult).
    static std::string ResultJson(const Finished& finished);

    // "<stem>.mgr", else "<stem> 2.mgr", ...: the first this process makes,
    // exclusively (an empty file there), so two windows never write one
    // file. "" with `error` set when none can be made. A take baked by JS
    // is baked into one. The reservation holds the take's lock (RecoverIn)
    // until its take ends, or ReleaseReservation when none starts on it.
    static std::string ReserveTakePath(const std::string& path, std::string& error);
    // A reservation no take started on: its file and lock go. False for a
    // path not reserved here, or one a take writes.
    static bool ReleaseReservation(const std::string& path);
    // At once, on the calling thread: the take's file reserved (a clone
    // goes in a fresh one: Path() says where), or `error` and null when
    // `path` holds a take already. The board's clone, the take's tables and
    // take_meta follow on the writer thread, ahead of every row; when they
    // fail, the take fails (onFailed) and its file is deleted.
    static std::unique_ptr<TakeWriter> Open(OpenOptions options, std::string* error);
    // Waits for the thread; a take never finished stays "recording".
    ~TakeWriter();
    TakeWriter(const TakeWriter&) = delete;
    TakeWriter& operator=(const TakeWriter&) = delete;

    void Push(take::Table table, double t, std::string kind, std::string json);
    // A typed row, encoded on the writer thread (TakeFormat's Encode, so
    // the bytes are the ones an encode on the main thread gives): the main
    // thread's share of a row is building it and one queue push.
    void Push(take::InputRow row);
    void Push(take::DeltaRow row);
    void Push(take::CheckpointRow row);
    void Push(take::KeyframeRow row);
    void Push(Payload&& payload);
    void Push(Cursor&& cursor);
    // A params object, stored once by its hash (the caller dedupes).
    void PushParams(std::string hash, std::string json);
    bool Failed() const { return _failed.load(); }
    // The board landed at Path() (ok), or could not be written (`error`,
    // and the take fails). Once; false when no board waits.
    bool BoardReady(bool ok, const std::string& error);
    bool BoardPending() const;
    const std::string& Path() const { return _path; }
    // What the writer thread has done so far, one JSON object: row
    // transactions (commits), payload transactions (payloads), the rows and their bytes, the time it spent
    // writing (total and slowest), and the payload bytes stored.
    std::string StatsJson() const;

    // Ends the take on the writer thread; `done` runs there once the file
    // is finished (and moved). The writer takes nothing after it.
    void FinishAsync(FinishOptions options, std::function<void(const Finished&)> done);
    // Blocks until the finish is through (quit, tests) and returns it.
    const Finished& Wait();
    // A crash, for the recovery tests: the thread writes what is queued and
    // stops, nothing is finished, the take stays "recording".
    void Abandon();

    // The takes in `folder` a crash left "recording" (none a take of this
    // process still writes), each finished from its rows and moved beside
    // its board: state "recovered", ended at its last row. A take another
    // instance still writes is left alone: its writer holds "<take>.lock"
    // (an OS lock) from the reservation to the end (#1123). An empty file
    // whose lock is free, a reservation whose board never landed, goes.
    static std::vector<Finished> RecoverIn(const std::string& folder);
    // Tests: RecoverIn as another instance sees the folder, this process's
    // own takes judged by their locks alone.
    static std::vector<Finished> RecoverAsAnotherInstanceForTests(const std::string& folder);

    // Tests: payload chunks this size (0 restores the default), and every
    // write fails as on a full disk while `on`.
    static void SetChunkBytesForTests(size_t bytes);
    // The queue's cap (256 MB waiting for the disk); 0 restores it.
    static void SetQueueCapForTests(size_t bytes);
    static void FailWritesForTests(bool on);
    // The next payload's write fails as on a full disk.
    static void FailNextPayloadForTests();
    // Tests: a take as another build (or a damaged write) left it: a
    // take_meta value set, a row appended at the table's last time.
    static bool SetMetaForTests(const std::string& path, const std::string& key, const std::string& value);
    static bool AppendRowForTests(const std::string& path, take::Table table, const std::string& kind, const std::string& json);

private:
    static std::vector<Finished> Recover(const std::string& folder, bool skipOwn);
    explicit TakeWriter(OpenOptions options);
    bool Prepare();
    void Run();
    bool Queued(size_t bytes);
    struct QueuedRow;
    void PushRow(QueuedRow&& row, size_t bytes);
    void FailIfOverflowed();
    void Fail(const std::string& reason);

    struct Queue;

    ::sqlite3* _db = nullptr;
    std::string _path;
    OpenOptions _options;
    std::unique_ptr<Queue> _queue;
    std::atomic<bool> _failed{false};
    // The writer thread's own: the pasted files it could not read.
    std::vector<std::string> _lost;
    std::atomic<bool> _overflowed{false};
    // StatsJson's counters, written by the writer thread.
    std::atomic<uint64_t> _commits{0}, _payloadCommits{0}, _rowsWritten{0}, _rowBytes{0}, _payloadBytes{0};
    std::atomic<int64_t> _writeNs{0}, _writeMaxNs{0};
    // A punch-in's hold on its take (PunchLockPath), to the finish.
    std::unique_ptr<FileLock> _punchLock;
    std::string _punchLockPath;
};

} // namespace magerie
