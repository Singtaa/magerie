#pragma once

// Paint history off the GPU (#766).
//
// Undo keeps every step of a session (there is no step setting).
// What bounds it is one budget shared by every canvas, in three tiers:
//
//   GPU     the newest entries, as textures: undo / redo is a blit.
//   memory  older entries read back and encoded LOSSLESSLY (WebP, exact
//           RGBA, so a restore is byte for byte) on a worker thread.
//   disk    older still: the encoded bytes in a per-session spill file under
//           the temp folder, freed as the entries go and deleted with the
//           session (a crashed session's folder is pruned on the next run).
//
// Past the disk budget the oldest undo steps are dropped, and the canvas
// counts them so the History popover can say so.
//
// Nothing of this runs on the main thread past a pointer swap (#920). A
// push queues a GPU copy of each entry leaving the GPU (IRenderer::
// BeginReadback); the entry keeps its texture until the copy lands, and is
// encoded from the copy's staging memory on history's own worker lane, so
// image loads never queue behind it. The registry runs one Step() a frame
// while no stroke is in flight, landing the copies that are done. Entries
// are reached through the canvases, oldest first by a process-wide use
// stamp, so the tiers are LRU across canvases.

#include "async/TaskQueue.h"
#include "renderer/IRenderer.h"

#include <condition_variable>
#include <cstdint>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

namespace magerie {

class Canvas;

// The spill file: fixed-size segments under a per-process folder. Ranges
// are reserved on the main thread and written on a worker; a segment file
// is deleted once nothing in it is live and no write to it is in flight.
class HistorySpill {
public:
    struct Range { uint32_t segment = 0; uint64_t offset = 0; uint32_t length = 0; };

    HistorySpill();
    ~HistorySpill();   // deletes every segment and the folder

    bool Reserve(uint32_t length, Range& out);                     // main thread
    bool Write(const Range& r, const uint8_t* data, size_t n) const; // any thread
    bool Read(const Range& r, std::vector<uint8_t>& out) const;      // main thread
    void BeginWrite(const Range& r);                                 // main thread
    void EndWrite(const Range& r);                                   // main thread
    void Free(const Range& r);                                       // main thread
    uint64_t LiveBytes() const { return _liveBytes; }
    const std::string& Folder() const { return _folder; }
    // Free space on the spill folder's volume, read when the spill starts
    // and whenever a segment opens (not per write). UINT64_MAX if unknown.
    uint64_t FreeBytes() const { return _freeBytes; }

    static constexpr uint64_t kSegmentBytes = 256ull * 1024 * 1024;

private:
    struct Segment { uint64_t size = 0; uint64_t live = 0; int writes = 0; bool open = true; };
    std::string SegmentPath(uint32_t index) const;
    void MaybeDelete(uint32_t index);

    void RefreshFreeBytes();

    std::string _folder;
    std::vector<Segment> _segments;
    uint64_t _liveBytes = 0;
    uint64_t _freeBytes = UINT64_MAX;
};

// One history entry's pixels off the GPU. Lives on the main thread; the
// worker only ever sees the immutable byte buffers.
struct StoredHistoryPixels {
    int w = 0, h = 0;
    // Read back, not encoded yet: a landed copy's staging memory, or a
    // synchronous readback's bytes. Readable from any thread.
    IRenderer::ReadbackView raw;
    bool encoding = false;   // `raw`'s encode is on the lane
    std::shared_ptr<const std::vector<uint8_t>> encoded;  // lossless WebP, in memory
    std::shared_ptr<HistorySpill> spill;                  // set once on disk
    HistorySpill::Range range;
    bool onDisk = false;
    bool spilling = false;   // write in flight; `encoded` stays until it lands

    ~StoredHistoryPixels();
    // `raw`'s pixels, w*h*4 like an entry's byteSize: not the staging's
    // pitch, which a bigger pooled item widens (ReadbackStagingPool.h, #1141).
    size_t RawBytes() const {
        return raw.data ? static_cast<size_t>(raw.width) * static_cast<size_t>(raw.height) * 4 : 0;
    }
    size_t MemoryBytes() const;
    size_t DiskBytes() const { return onDisk ? range.length : 0; }
    // The RGBA8 pixels, whichever tier holds them. Main thread.
    bool Pixels(std::vector<uint8_t>& out) const;
};

// Lossless WebP with `exact`, so premultiplied RGBA round-trips byte for
// byte (method 0: ~150 MB/s encode, ~4.8x on painted layers, measured).
bool EncodeHistoryPixels(const uint8_t* rgba, int w, int h, std::vector<uint8_t>& out);
// The same from a view's own rows and channel order (BGRA staging encodes
// to the same bytes as its RGBA conversion).
bool EncodeHistoryPixels(const IRenderer::ReadbackView& px, std::vector<uint8_t>& out);
// Tightly packed RGBA8 bytes as a view that owns them.
IRenderer::ReadbackView HistoryPixelsView(std::vector<uint8_t> rgba, int w, int h);
bool DecodeHistoryPixels(const uint8_t* data, size_t n, int w, int h, std::vector<uint8_t>& out);

class HistoryStore {
public:
    // Measured at 4096^2 (#766, Apple M-series): a typical stroke's entry is
    // ~2.1 MB on the GPU and ~0.4 MB encoded (5.5x); a whole-canvas edit is
    // 64 MB and ~9.5 MB. So the GPU tier holds the last ~120 typical
    // strokes at that size (undo is a blit), memory the next ~600 (undo
    // decodes in ~1 ms), and the 4 GB disk budget ~10,000 more (undo reads
    // and decodes in ~1 ms; ~160 ms for a whole-canvas entry). The disk
    // budget is also never more than a quarter of the volume's free space.
    struct Budgets {
        uint64_t gpu    = 256ull * 1024 * 1024;
        uint64_t memory = 256ull * 1024 * 1024;
        uint64_t disk   = 4ull * 1024 * 1024 * 1024;
    };

    using ForEachCanvas = std::function<void(const std::function<void(Canvas&)>&)>;
    explicit HistoryStore(ForEachCanvas forEachCanvas);
    ~HistoryStore();

    // History's own worker lane (App's, #920): encodes and spill writes.
    // Without one they run inline.
    void SetTaskQueue(TaskQueue* tasks) { _tasks = tasks; }
    TaskQueue* Tasks() const { return _tasks; }
    std::shared_ptr<HistorySpill> Spill();   // created on first use
    std::string SpillFolder() const { return _spill ? _spill->Folder() : std::string(); }
    uint64_t SpillLiveBytes() const { return _spill ? _spill->LiveBytes() : 0; }

    const Budgets& GetBudgets() const { return _budgets; }
    // The disk budget in force: Budgets::disk, or a quarter of the spill
    // volume's space (free + what the spill already holds) if less.
    uint64_t EffectiveDiskBudget() const;
    void SetBudgets(const Budgets& b) { _budgets = b; }   // tests

    // The per-frame drain's step, Step(false).
    bool DrainStep();
    // Whether the per-frame drain has work to pace: history was pushed since
    // the last drain step ran, the last step moved something (so another
    // probably can), a lane job landed since (an encode or spill write frees
    // room for the next step, #932), or a copy is on the GPU (it lands by
    // polling). App::WantsFrame, via CanvasRegistry::HasPendingFrameWork.
    bool WantsStep() const;
    // For a lane job's completion: marks it landed for WantsStep.
    std::function<void()> LandedNotifier() const { auto s = _laneSignal; return [s] { s->landed = true; }; }
    // Past this many bytes on their way to an encode (copies on the GPU and
    // landed pixels the lane has not encoded), no more copies start: the
    // rest waits on the GPU, so a burst holds at most ~0.5 s of the lane's
    // work in staging memory. One entry larger than this may still go alone.
    static constexpr uint64_t kMaxPendingEncodeBytes = 64ull * 1024 * 1024;

    // One tiering action, after landing the copies that are done (not with
    // `gpuOnly`: the push lands them once, before its steps): start a
    // copy of the oldest GPU entry (a synchronous readback when the renderer
    // cannot copy it, never with `gpuOnly`), else spill the oldest in-memory
    // one, else drop the oldest undo steps past the disk budget. False when
    // nothing moved. `gpuOnly` stops after the GPU tier (the push).
    // `inlineWork` reads back, encodes and writes inline (Settle).
    bool Step(bool inlineWork, bool gpuOnly = false);
    // Step with inline encode / write until every tier is within budget
    // (tests): copies on the GPU and pending lane encodes are finished
    // inline first.
    void Settle();
    // After a push: land the lane's finished work and the copies that are
    // done, then start copies until the GPU tier is back to its budget. The
    // hard bound: a burst that outruns the lane's encoders (pushes faster
    // than ~4 threads encode, so a script, never a person's strokes) waits
    // here for the lane while the GPU tier holds more than twice its budget
    // (CountedWorkForTests().waits). Never an encode or a readback here.
    void AfterPush();

    // Encode `s->raw` on the lane (inline without one, or with `inlineEncode`).
    void Encode(const std::shared_ptr<StoredHistoryPixels>& s, bool inlineEncode);

    // Tests (#920): the history work run on the thread that turned counting
    // on (the main thread), as BlobStore::CountThreadIoForTests counts I/O.
    // An encode or a synchronous readback there stalls whatever called it;
    // a wait is AfterPush's hard bound. Turning counting on resets them.
    struct CountedWork { uint64_t encodes = 0, syncReadbacks = 0, waits = 0; };
    static void CountThreadWorkForTests(bool on);
    static CountedWork CountedWorkForTests();
    static void CountSyncReadback();   // where history reads a texture back
    // Process-wide since the last reset: copies started, and the most the
    // GPU tier (copies on their way included) and the bytes waiting for an
    // encode reached after any push or drain step.
    struct Stats { uint64_t copies = 0, peakGpuBytes = 0, peakPendingEncodeBytes = 0; };
    static Stats StatsForTests();
    static void ResetStatsForTests();
    static void CountCopy();
    // Tests: every lane encode first sleeps this long, so a test can act
    // while landed pixels wait for theirs. 0 = none, and lets every held
    // encode go.
    static void SetEncodeDelayForTests(uint32_t ms);

private:
    // Also raises the peaks StatsForTests reports.
    struct Usage { uint64_t gpu = 0, movable = 0, copying = 0, pendingEncode = 0; };
    Usage MeasureGpu() const;
    // AfterPush's wait: land every copy (waiting on the GPU), else block until
    // the lane finishes an encode and land it. False when nothing is on its way.
    bool WaitForLane();
    // Counts the lane's finished encodes, for WaitForLane (any thread).
    struct LaneSignal {
        std::mutex mutex;
        std::condition_variable cv;
        uint64_t finished = 0;
        bool landed = false;   // main thread: a job landed since the last drain step
    };

    ForEachCanvas _forEachCanvas;
    TaskQueue* _tasks = nullptr;
    std::shared_ptr<LaneSignal> _laneSignal = std::make_shared<LaneSignal>();
    std::shared_ptr<HistorySpill> _spill;
    Budgets _budgets;
    bool _pushedSinceDrain = false;   // WantsStep
    bool _lastStepDidWork = false;    // WantsStep
};

} // namespace magerie
