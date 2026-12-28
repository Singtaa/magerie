#pragma once

// CanvasRecorder: the timelapse recording log (#458, #461).
//
// Append-only, composite-space event log for the whole session. Each
// pixel-visible Canvas mutation (stroke commit, undo, redo, layer op, resize,
// history seek) = a bbox patch of the composited canvas, PNG on the CPU
// (EncodeRGBAToPng). Holds no GPU memory. (The undo stack is bounded by the
// history budget, HistoryStore.h; this log is not.)
//
// Segments (#766, docs/archive/design/timelapse-segments-design.md):
// - Newest events keep their bytes in RAM (the tail).
// - Tail reaches TimelapseSegments::SegmentBytes(): sealed into one immutable
//   segment, hashed, written on a worker, dropped from RAM.
// - Each event keeps metadata + (segment, offset, length), ~40 bytes. RAM =
//   one tail + segments still writing. Replay reads sealed bytes from file.
//
// Composite space: records what the user saw (visibility, opacity, order
// baked in), so replay = one scratch texture, exact-replace patches in order.
// Replay is "as drawn" (undos visible). No "final path only" mode: layer-op
// patches between a stroke and its undo embed the stroke, so dropping the
// pair is not pixel-exact.
//
// Interactive cost (#461, #488, #492, #766):
// - LayerOp capture deferred: OnMutation sets a flag; one coalesced patch from
//   the pre-mutation composite at the next boundary (mutation, replay,
//   serialize). One event per gesture, no per-tick GPU work.
// - Mutation time only crops (GPU blit, no sync) and queues. Readback + PNG
//   encode come later, one patch per frame (CanvasRegistry::
//   DrainOneTimelapseCapture from App::Update), never during a stroke. FIFO
//   keeps log order. FrameCount, RenderFrame, Serialize and Stop flush first.
//   ByteSize counts materialized patches only.
// - Encode on a TaskQueue worker, one in flight: the single slot keeps log
//   order (private section).
// - Readback async (IRenderer::BeginReadback, behind the commit in GPU order):
//   the drain polls, the worker encodes from staging. Bytes in flight capped
//   at kMaxReadbackBytesInFlight (one patch may exceed it); over the cap a
//   crop waits in the FIFO. Nothing waits on the main thread, nothing skipped.
//   A failed readback flags the log for a Bridge, like a failed crop. Sync
//   read only at flush boundaries, without async readback, or without a
//   TaskQueue (unit tests).
// - Stop never destroys data: mutations while stopped mark the log stale; the
//   next Start() appends a full-canvas Bridge (a jump-cut) instead of purging.
//
// Alpha: patches are premultiplied (ReadTextureData, #206), PNG-lossless.
// Opaque composites replay byte-exact; translucent ones depend on the
// platform decoder not re-premultiplying.
//
// Masked patches (design doc, "Masked patches"): a patch may hold only the
// pixels that differ from the recording's previous frame, plus a mask PNG;
// replay places exactly those (RestoreMaskedIntoTexture). The recording's
// last frame = the mirror: a CPU copy each capture lands in, in log order (a
// lost capture never reaches it). The copying runs on the encode workers
// (MirrorLane, #1141); the main thread only queues it.
//
// Manifest: names the last frame by hash. A resume drops its Base only on a
// hash match. A log with content and no mirror (Load, Start after Stop)
// founds one from the canvas: silent on a hash match, a Bridge otherwise. A
// flag says the canvas shows the last frame; the hash proves it.
//
// Ownership: created lazily by Canvas::StartTimelapseRecording, owned by
// CanvasImpl. Canvas hooks call PrepareCapture / OnMutation; everything else
// goes through Canvas's *Timelapse* forwarding surface.

#include <condition_variable>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <vector>

#include "async/TaskQueue.h"
#include "canvas/TimelapseShed.h"
#include "renderer/IRenderer.h"

namespace magerie {

class BlobStore;
class TextureRegistry;
class TimelapseSegments;
struct TimelapseSourcePicture;   // CanvasRecorder.cpp

class CanvasRecorder {
public:
    // Timing (#554 Phase A): every event carries `timeMs` — capture time in
    // milliseconds relative to the log's start, stamped at the CROP (mutation
    // time), never at materialize time, so the deferred encode cannot skew
    // pacing. Time 0 is the first captured event (the Base); times are
    // monotonic non-decreasing. Start() and Load() re-anchor the clock at the
    // last recorded stamp, so stopped/closed gaps collapse instead of
    // inflating the timeline (the Bridge is the pixel-side jump-cut, the
    // re-anchor is the time-side one). Consumed by the "As drawn" bake
    // pacing (#554 Phase B).

    // Serialized as u8 — append-only, never renumber.
    enum class EventKind : uint8_t {
        Base    = 0,  // full-canvas snapshot the replay starts from
        Stroke  = 1,  // paint / flood / transfer / clone / transform commit
        Undo    = 2,
        Redo    = 3,
        LayerOp = 4,  // visibility / opacity / blend / order / remove (deferred)
        Resize  = 5,  // dims change; full-canvas patch at the NEW dims
        Bridge  = 6,  // jump-cut: seekHistory fast path, or the gap left by
                      // mutations made while recording was stopped
        DabDelta = 7, // #554 Phase C: frame-paced intra-stroke patch — the
                      // union of composited dab footprints since the last
                      // captured tick ("record brush motion", opt-in)
    };

    // `taskQueue` is optional: when null every encode runs synchronously on
    // the calling thread (the unit-test path, and any context without an
    // App). When present the PNG encode moves to a worker (#492 item 2).
    // `segmentFolder`: the window's segment folder (its CanvasRegistry's);
    // null uses TimelapseSegments::Shared().
    explicit CanvasRecorder(TextureRegistry* registry, TaskQueue* taskQueue = nullptr,
                            std::shared_ptr<TimelapseSegments> segmentFolder = nullptr);
    ~CanvasRecorder();

    // Swap the borrowed queue. Passing nullptr cancels any in-flight encode
    // and returns this recorder to synchronous encoding — call it before the
    // queue is destroyed.
    void SetTaskQueue(TaskQueue* taskQueue);

    // Recording
    // Arm recording. The Base frame is NOT captured here — sessions are
    // armed before bootstrap pixels land, so the base is captured lazily
    // by PrepareCapture() at the first mutation's ENTRY (pre-mutation
    // state). Returns true when the caller must record a BRIDGE event
    // (the log has content but mutations happened while stopped).
    bool Start();
    void Stop();
    bool IsRecording() const { return _recording; }
    // A layer-op patch is deferred to the next boundary (see the header).
    // Canvas::StopTimelapseRecording lands it first: a stopped recorder
    // never materializes it, while FrameCount counts it.
    bool HasPendingLayerOp() const { return _pendingLayerOp; }
    // True while mutations made since the last Stop() are missing from
    // the log (cleared by the Bridge on the next Start, or by Purge).
    bool IsStale() const { return _stale; }

    // Called at the ENTRY of every mutating Canvas op, BEFORE pixels
    // change, with the up-to-date composite: (1) captures the full-canvas
    // Base if the log is empty; (2) when `materializeLayerOp`, flushes a
    // pending deferred LayerOp patch (the pre-mutation composite is
    // exactly the gesture's settled state). LayerOp entries themselves
    // pass false — a prop tick must NOT flush the previous tick's pending
    // flag, or a drag degenerates back to one capture per tick.
    void PrepareCapture(const std::string& compositeTexId, uint32_t canvasW, uint32_t canvasH,
                        bool materializeLayerOp = true);
    // Cheap pre-check so the Canvas wrapper can skip building the
    // composite when PrepareCapture would no-op (the common case). A
    // pending (queued, un-materialized) capture counts as content — a
    // queued Base must not be re-captured (#488 P2b).
    bool NeedsPrepare(bool materializeLayerOp = true) const {
        return LogEmpty() || !_held.empty() || (materializeLayerOp && _pendingLayerOp) || NeedsFounding();
    }

    // Held captures (#766)
    // A mutation whose pixels the composite does not show yet: a layer
    // filter runs in the pipeline, and its output for the new pixels lands
    // on the canvas (Canvas::SetLayerFilterTexture) a few frames later. The
    // mutation is held with its kind, rect and stamp, in log order, and
    // ResolveHeld captures it from the composite once it is current: when
    // the filter lands, at the next mutation's entry (PrepareCapture), at a
    // flush, or after kMaxHoldMs (a filter that errors never lands). The
    // first held event is captured full-canvas, since a filter's reach is
    // not the stroke's rect. While anything is held every later mutation
    // holds too, and dab ticks skip, so no capture can overtake one.
    // False when there is nothing to hold onto (not recording: the log is
    // marked stale; an empty log: the caller founds it directly).
    bool HoldMutation(EventKind kind, int32_t x, int32_t y, int32_t w, int32_t h);
    bool HasHeld() const { return !_held.empty(); }
    EventKind HeldFrontKind() const { return _held.front().kind; }   // requires HasHeld()
    double HeldAgeMs() const;
    void ResolveHeld(const std::string& compositeTexId, uint32_t canvasW, uint32_t canvasH);
    static constexpr double kMaxHoldMs = 1500.0;

    // Dab capture (#554 Phase C)
    // Opt-in intra-stroke recording: while a stroke is in flight the
    // Canvas ticks once per app frame with the dirty union of composited
    // dab footprints since the last CAPTURED tick. Skipping a tick is
    // ALWAYS pixel-safe (the union keeps growing; the commit-time Stroke
    // event is the exact backstop), so pacing/pressure rules only skip,
    // never inline-materialize (D5: the overflow backstop in CaptureEvent
    // must never fire from a dab tick).
    void SetDabCapture(bool on) { _dabCapture = on; }
    bool DabCaptureEnabled() const { return _dabCapture; }
    // Rate-paced (kDabCaptureFps base, halving under queue-depth pressure;
    // hard skip at the pending cap, while a bridge is owed, or where the
    // capture memory would leave the commit no room, #766). Returns
    // true when a DabDelta was queued — the caller resets its dirty union.
    bool TickDabCapture(const std::string& compositeTexId,
                        uint32_t canvasW, uint32_t canvasH,
                        int32_t x, int32_t y, int32_t w, int32_t h);
    // Unpaced DabDelta — the CancelStroke revert patch (mid-stroke deltas
    // already landed; the cancel restored pre-stroke pixels and no history
    // entry will ever cover that region).
    bool CaptureDabDelta(const std::string& compositeTexId,
                         uint32_t canvasW, uint32_t canvasH,
                         int32_t x, int32_t y, int32_t w, int32_t h);

    // Deferred capture drain (#488 P2b)
    // Materialize ONE queued capture (GPU readback + PNG encode + append).
    // Called once per frame from App::Update via CanvasRegistry. While a
    // stroke is in flight anywhere the registry passes a small `maxArea`
    // (#554 D5): only a small FRONT patch materializes (its readback is
    // cheap and the encode is on the worker) — a large front blocks the
    // queue until pen-up, preserving FIFO. Returns true when a patch
    // materialized (even a dedup-dropped one consumed its slot).
    bool DrainOnePendingCapture(size_t maxArea = SIZE_MAX);
    bool HasPendingCaptures() const { return !_pending.empty(); }
    // Anything still on its way into the log: queued crops, readbacks on
    // the GPU, an encode on the worker. The app must keep ticking while
    // this is true (#766: the display link's wants-frames predicate reads
    // it through CanvasRegistry::HasPendingTimelapseWork).
    // A shed region counts: an idle frame takes it (#921).
    bool HasPendingWork() const { return !_pending.empty() || !_encoding.empty() || !_held.empty() || OwesShed(); }
    // Captures shed at the ceiling (#921) left a region for the next capture.
    bool OwesShed() const { return _recording && !_shed.Empty() && !LogEmpty(); }
    // Take the oldest shed region as one patch if it fits under the ceiling
    // (always, with nothing in flight). True when taken. No stroke in flight.
    bool SettleShed(const std::string& compositeTexId, uint32_t canvasW, uint32_t canvasH);

    // Test hooks (#766 async capture)
    // Process-wide counters of how patches were read back.
    struct CaptureStats {
        uint64_t syncReadbacks = 0;
        uint64_t asyncReadbacks = 0;
        uint64_t failedReadbacks = 0;
        // Readbacks the main thread had to WAIT for (a flush with captures
        // on their way): the frame-path cost the count reads must not pay.
        uint64_t waitedReadbacks = 0;
        // Times a Base or founding waited for the encoders because capture
        // memory was at its ceiling, and the most capture memory ever held.
        uint64_t ceilingWaits = 0;
        // Captures shed at the ceiling instead (#921): their regions ride on a later one.
        uint64_t ceilingSheds = 0;
        uint64_t peakCaptureBytes = 0;
        // PNG encodes run on the main thread (only without a TaskQueue).
        uint64_t inlineEncodes = 0;
        // Mirror tiles hashed on the main thread for a frame hash: tiles no
        // encode worker seeded (MirrorHash).
        uint64_t mainTileHashes = 0;
        // Worker tile digests refused at landing: a later capture wrote the tile.
        uint64_t refusedTileSeeds = 0;
        // Mirror tiles copied on the main thread for encode workers, and bytes.
        uint64_t tileCopies = 0;
        uint64_t tileCopyBytes = 0;
        // Mirror writes run on the main thread, and their patch bytes (#1141:
        // with a TaskQueue, none; the encode workers run them).
        uint64_t mainMirrorWrites = 0;
        uint64_t mainMirrorBytes = 0;
    };
    static CaptureStats StatsForTests();
    static void ResetStatsForTests();
    // false = every patch reads back synchronously, the pre-#766 path (for
    // the byte-identical comparison). Process-wide; tests restore it.
    static void SetAsyncReadbackForTests(bool on);
    static bool AsyncReadbackEnabled();
    // The next `n` async readbacks report Failed (the lost-capture path).
    static void FailReadbacksForTests(int n);
    // Override the capture-memory ceiling (0 = the default). Process-wide.
    static void SetCaptureCeilingForTests(size_t bytes);
    static size_t CaptureCeiling();
    // false = every patch whole (the twin a masked log is compared with).
    // Process-wide; tests restore it.
    static void SetMaskedPatchesForTests(bool on);
    // false = each capture writes the mirror on the main thread as it lands,
    // the pre-#1141 path (the twin an off-main log is compared with).
    // Process-wide; tests restore it.
    static void SetMirrorOffMainForTests(bool on);
    // false = manifests name no last frame, as a build before C3 wrote them
    // (the reader cannot prove a resume's Base). Process-wide.
    static void SetLastFrameHashForTests(bool on);
    // Synchronous full drain. RenderFrame/Stop call this internally;
    // Canvas wrappers call it before Serialize (const) and FrameCount
    // reads so those surfaces always see the materialized log.
    void FlushPendingCaptures();

    // Called AFTER a mutation completed, with the freshly-composited
    // canvas and the affected bbox (clamped internally). LayerOp events
    // defer (see header notes). When stopped, marks the log stale.
    void OnMutation(EventKind kind, const std::string& compositeTexId,
                    uint32_t canvasW, uint32_t canvasH,
                    int32_t x, int32_t y, int32_t w, int32_t h,
                    const uint32_t* timeMsOverride = nullptr);

    // Replay
    // Frames == events (a pending deferred LayerOp counts as one);
    // frame i = state after events[i] (frame 0 = Base).
    size_t FrameCount() const { return _events.size() + (_pendingLayerOp ? 1 : 0); }
    // The log's length once every capture on its way lands (#766 P1-5):
    // materialized + the encode in flight + queued crops. NEVER flushes, so
    // it is safe on every UI render; FrameCount via the Canvas wrapper
    // flushes, which put a synchronous readback + encode (50-75 ms average
    // at 4096^2, up to 370 ms) on the frame after every commit while a
    // Timelapse node was on the board. An upper bound: a queued patch can
    // still be dropped as a repeat still, and a founding when it proves the
    // log's last frame (PrepareCapture).
    size_t QueuedFrameCount() const {
        return FrameCount() + _pending.size() + _encoding.size() + _held.size();
    }
    // EventTimesMs with the queued captures' stamps in log order (each is
    // stamped at crop time), index-aligned with QueuedFrameCount.
    std::vector<uint32_t> QueuedEventTimesMs() const;

    // Capture timestamps, index-aligned with FrameCount()/RenderFrame()
    // (a pending deferred LayerOp contributes its gesture's settled-tick
    // stamp as the last entry). Like FrameCount, reflects only the
    // materialized log — callers wanting the full truth flush first, which
    // the Canvas wrapper does. All zeros for a log loaded from a v1 blob
    // ("no timing data" — the UI keeps As-drawn pacing off for those).
    std::vector<uint32_t> EventTimesMs() const;

    // Replays into a recorder-owned scratch texture and returns its id
    // ("" on failure). The caller (Canvas) must PrepareCapture() first so
    // a pending LayerOp is materialized. Monotonic access is O(1 patch)
    // per step (the bake's walk); backward or random access rebuilds from
    // the Base. The id is stable while the frame dims are unchanged;
    // callers must not release it or hold it across a Purge.
    std::string RenderFrame(size_t index);
    // Frees the replay scratch (one full-canvas texture) and its read
    // cache once a walk ends; the next RenderFrame rebuilds from the Base.
    void EndReplay() { ReleaseScratch(); }

    // Source pictures (store-once)
    // A picture this canvas may show exactly as it is: the import its
    // bottom layer started from, or a layer's saved PNG. Its bytes are put
    // in the segment folder under their SHA-256 (the store already hashed
    // them), and from then on a whole-canvas capture whose pixels decode
    // to exactly this picture's is recorded as a reference to it: a
    // segment whose bytes ARE the picture's file, not a re-encode of it.
    // The save then writes that segment as one more name for the blob the
    // document already holds (BlobStore::AliasBlob), so a recording's
    // first frame costs nothing. The check is exact (decoded pixels equal
    // byte for byte, on the encoder's worker); anything else is encoded
    // as before. False when `assetId` is not in `store` or the folder
    // write failed. Main thread; it reads the picture inline, so it is for
    // the save (ReferenceTimelapseSources), never the first paint.
    bool AddSourcePicture(BlobStore& store, const std::string& assetId);
    // The same at the first paint, reading nothing there:
    // `hash` is the asset's as the open document lists it. The picture's
    // bytes come into the segment folder on a worker, read from the file
    // at `docPath` as the segment copy reads it, and go in only when they
    // hash to `hash` (a save may have written under the read). An encode
    // that needs the picture first waits for that read, on its worker; one
    // that fails leaves the frame encoded as before. False while resuming
    // or on a malformed argument. Main thread.
    bool OfferSourcePicture(const std::string& docPath, const std::string& assetId,
                            const std::string& hash);
    size_t SourcePictureCount() const { return _sourcePictures.size(); }

    // A recording saved before store-once (leg 4)
    // It kept its first frame as a fresh PNG of the picture it started
    // from. The leading events of the open tail that are whole-canvas
    // pictures decoding to exactly a source picture's pixels become
    // references to it, as AppendReference records them now; the first
    // event that is not one ends the walk. The compare is exact (decoded
    // RGBA, byte for byte), so a frame one pixel off keeps its PNG. Decodes
    // on the calling thread: once per document, at the save that compacts
    // it. Returns how many events became references. Main thread.
    size_t ReferenceLeadingSources();
    // The same for a recording in `store` that has no recorder (parked):
    // a manifest with no sealed segment, so the whole recording is its
    // inline tail, under the seal size. It loads into a recorder of its own
    // and is written back with SaveTo when an event became a reference.
    // Returns how many did, or -1 when the write failed (the store keeps
    // the manifest it had). No manifest, sealed segments or an older
    // single-blob format: 0, untouched.
    static int ReferenceStoredSources(TextureRegistry& registry, std::shared_ptr<TimelapseSegments> folder,
                                      BlobStore& store, const std::string& nodeId,
                                      const std::vector<std::string>& sourceAssetIds);

    // Bookkeeping
    size_t ByteSize() const;   // sum of stored (compressed) patch bytes, sealed or not
    // What the log holds in RAM (#766 P1-4): tail patch bytes plus sealed
    // segments whose file is not written yet.
    size_t ResidentBytes() const;
    // GPU bytes held by queued, un-materialized crops (RGBA8). ByteSize does
    // not count them: they are not recording bytes yet.
    size_t PendingCropBytes() const;
    // The mirror (masked patches): a canvas-size RGBA8 buffer while it
    // records. The paint-session budget weighs it (#804 zombieBytes).
    size_t MirrorBytes() const { return _mirrorW ? static_cast<size_t>(_mirrorW) * _mirrorH * 4 : 0; }
    size_t SegmentCount() const { return _segments.size(); }
    // Segments whose file is written (their bytes have left RAM).
    size_t WrittenSegmentCount() const;
    // Seal the tail now, whatever its size (Load, and the native save).
    void SealTail();
    // A crash backup names segments, not the tail's bytes: seal a tail of
    // 1/32 segment or more (256 KB at the shipped size). The segment writes
    // still in flight (SegmentWritesInFlight), which the backup waits for.
    size_t SealForBackup();
    size_t SegmentWritesInFlight();
    // Block until every sealed segment's file is written (tests, save).
    void FinishSegmentWrites();
    void   Purge();            // drop all events + scratch; keeps the armed flag
    // Monotonic content revision: bumps on every append, purge, and load.
    // The save flow's dirty gate and the UI's refresh key read this
    // instead of hashing the log.
    uint64_t Revision() const { return _revision; }

    // Persistence (#461 / resolves #390 M7 as wire-don't-delete)
    // The whole log in one self-contained manifest (every payload inline,
    // no segment list), which Load takes as it takes a document's. Empty
    // when there is nothing to persist. Caller must PrepareCapture() first. Load
    // replaces the current log (returns false on malformed input, leaving
    // the log purged so the caller can re-park the bytes).
    std::vector<uint8_t> Serialize() const;
    bool Load(const uint8_t* data, size_t length);

    // Resuming a parked recording
    // The first paint on a canvas whose recording is parked in its
    // document records at once: the recording comes into the segment
    // folder off the main thread (CanvasRegistry::ResumeTimelapse) and then
    // goes AHEAD of what was recorded meanwhile, so the first stroke never
    // waits on reading the document. Until then the log is the new part
    // alone, and it neither seals (the parked part, sealed or not, must
    // stay its prefix) nor takes a source picture, and SaveTo,
    // SaveManifestTo and Serialize refuse it: whatever saves or bakes the
    // whole recording settles it first (FinishResume with the bytes read
    // inline).
    enum class ResumeState : uint8_t {
        None,      // none began, or Purge / Load dropped it with the log
        Running,   // the copy is on its way
        Waiting,   // the copy failed: the next save settles it inline
        Done,      // the parked log is ahead of the new part
    };
    // Begin one; returns its token (the current one when one is on its way
    // already). 0 when the log has content: there is nothing for the parked
    // log to go ahead of, so the caller loads it.
    uint64_t BeginResume();
    ResumeState GetResumeState() const { return _resume; }
    bool IsResuming() const { return _resume == ResumeState::Running || _resume == ResumeState::Waiting; }
    // Put the parked log (any format Load takes) ahead of the new part.
    // `token` is BeginResume's; a landing for an older one is ignored, and
    // 0 takes whichever is on its way (the inline settle). The new part
    // began with a full-canvas Base taken at its first mutation's entry: it
    // is dropped when it is the parked log's last frame (the log not stale,
    // and its hash the one the manifest names), or else kept as the Bridge
    // a Start() would have recorded. False,
    // still resuming and nothing changed, on bytes that do not load (a
    // malformed blob, a segment not in the folder). `*bridgeOwed`: the
    // parked log is stale, the recorder is armed and nothing new followed,
    // so the caller records the Bridge, as after Start().
    bool FinishResume(uint64_t token, const uint8_t* data, size_t length, bool* bridgeOwed);
    // The copy failed: Waiting, for the next save to settle it inline.
    void ResumeCopyFailed(uint64_t token);
    // Give the parked part up (it would not load inline either): the new
    // part stands alone, as a fresh log.
    void CancelResume();

    // Document persistence in segments (#766 P1-4)
    // Write this log into `store` for Image node `nodeId`: each sealed
    // segment as asset tlseg-<nodeId>-<sha256> (type "timelapseSegment")
    // unless the store has it already, then the MANIFEST as
    // timelapse-<nodeId> (type "timelapse", TLRC v4: the event index, the
    // segment list and the tail's bytes inline), LAST, so a manifest never
    // names a segment the store lacks. Then deletes this node's segment
    // assets the manifest does not name. False when any write failed
    // (the store keeps its previous manifest). The caller flushes first.
    bool SaveTo(BlobStore& store, const std::string& nodeId);
    // The manifest alone, as SaveTo writes it.
    std::vector<uint8_t> SerializeManifest() const;
    // An autosave archive (#766 P1-4): the manifest only. Its segments stay
    // in the segment folder, which lives in the session dir as long as the
    // archive does; recovery imports them from there (ImportSegments'
    // extraFolder). The index plus the tail (under the seal size) per
    // autosave, instead of the whole recording.
    bool SaveManifestTo(BlobStore& store, const std::string& nodeId);
    // Before a manifest can Load, its segments must be in the segment
    // folder. Copy each one the folder lacks from `store` (asset
    // tlseg-<nodeId>-<hash>), or else from `extraFolder`/<hash>.tlseg (a
    // crashed session's folder, for recovery). Returns how many segments
    // are still missing (0 = Load will find them all). A v1/v2 blob or a
    // missing manifest returns 0: nothing to import. `verifyHashes`: hash
    // every segment read instead of trusting the store's hash (#766 P2-5:
    // the background copy reads through a lock-free connection, which a
    // concurrent save could tear; a torn segment then counts as missing).
    // What a parked recording says about its log, without loading it
    // (#766 P2-7): FrameCount, ByteSize, IsStale and EventTimesMs as a Load
    // of it would report, so the Timelapse node of a canvas with no session
    // yet shows the recording (and its bake's hash matches) without copying
    // a segment. Any format Load takes: a v3/v4 manifest (a document's), or a
    // v1/v2 blob (an unmount's parking, an old document's). Reads the event
    // headers only, stepping over inline bytes. nullopt when malformed.
    struct Peek {
        size_t frames = 0;
        size_t byteSize = 0;
        bool stale = false;
        std::vector<uint32_t> timesMs;
    };
    static std::optional<Peek> PeekBytes(const uint8_t* data, size_t length);
    // The same, from the manifest asset of `nodeId` in `store`.
    static std::optional<Peek> PeekIn(BlobStore& store, const std::string& nodeId);
    // `manifestOut`: the manifest bytes it read (left empty when there are none).
    static size_t ImportSegments(TimelapseSegments& folder, BlobStore& store, const std::string& nodeId,
                                 const std::string& extraFolder = "", bool verifyHashes = false,
                                 std::vector<uint8_t>* manifestOut = nullptr);
    // A recording that has no recorder yet (parked: the node was not painted
    // since the document opened or was recovered) saved from its manifest
    // bytes, as SaveTo / SaveManifestTo would: the segments `store` lacks
    // from the segment folder (unless manifestOnly), then the manifest. A
    // recovered document holds the manifest only, so without this its next
    // save named segments it did not contain. False if a segment cannot be
    // read or a write fails; `manifest` must be a v3 or v4 manifest.
    static bool SaveParkedTo(TimelapseSegments& folder, BlobStore& store, const std::string& nodeId,
                             const uint8_t* manifest, size_t length, bool manifestOnly);
    // Asset ids (shared with the JS reachability rule).
    static std::string ManifestAssetId(const std::string& nodeId) { return "timelapse-" + nodeId; }
    static std::string SegmentAssetId(const std::string& nodeId, const std::string& hash) {
        return "tlseg-" + nodeId + "-" + hash;
    }

private:
    // How an event's payload holds its patch. Serialized as u8 in the byte
    // that was a png flag (0/1), so append-only, never renumber.
    enum class PatchEncoding : uint8_t {
        Raw    = 0,   // RGBA8, premultiplied (the encoder failed)
        Png    = 1,   // the whole patch
        Masked = 2,   // u32 patch PNG length, the patch PNG (changed pixels,
                      // transparent elsewhere), the mask PNG (opaque where changed)
    };
    struct Event {
        EventKind kind = EventKind::Stroke;
        PatchEncoding encoding = PatchEncoding::Png;
        int32_t   x = 0, y = 0, w = 0, h = 0;   // patch placement, canvas coords
        uint32_t  canvasW = 0, canvasH = 0;      // canvas dims AFTER this event
        uint32_t  timeMs = 0;                    // capture time, ms since log start (#554)
        std::vector<uint8_t> bytes;              // the payload (see PatchEncoding); tail only
        // Sealed events (#766 P1-4): `bytes` is empty and the payload is
        // [offset, offset + length) of _segments[segment].
        int32_t   segment = -1;                  // -1 = in the tail
        uint32_t  offset = 0;
        uint32_t  length = 0;                    // payload length, tail or sealed
    };

    // A sealed segment. `pending` holds its bytes until the worker has
    // written the file and the completion has recorded `hash`; then it is
    // released. Reads go to `pending` while it is set, else to the file.
    // The worker's result, readable before its completion has run on the
    // main thread: FinishSegmentWrites waits on it instead of hashing the
    // bytes a second time (measured: 1.7 s for 17 segments of 32 MB, the first seal size).
    struct SegmentWriteSlot {
        std::mutex m;
        std::condition_variable cv;
        bool done = false;
        std::string hash;           // "" = the write failed
    };
    struct Segment {
        std::shared_ptr<const std::vector<uint8_t>> pending;
        std::string hash;           // "" until written
        uint32_t    bytes = 0;
        CancelToken cancel;
        std::shared_ptr<SegmentWriteSlot> slot;   // set while a worker write is queued
        bool        failed = false; // the write failed; the bytes stay in RAM
    };
    // The payload of `e`: its own bytes, a slice of a pending segment, or a
    // slice of the segment file (read whole, through a one-segment cache).
    // data == nullptr when a segment file is missing or short. Valid until
    // the next Payload call.
    struct PayloadView { const uint8_t* data = nullptr; size_t size = 0; };
    PayloadView Payload(const Event& e) const;
    void SealIfFull();
    // Seal events [begin, end) of the tail into one segment.
    void SealRange(size_t begin, size_t end);
    void WriteSegment(size_t index);
    void OnSegmentWritten(size_t index, const std::string& hash);
    // Land every segment write a worker has finished, without waiting: its
    // bytes leave RAM now, not at the next frame's completion (#766: a
    // burst has no frames). Main thread.
    void LandFinishedSegmentWrites();
    void CancelSegmentWrites();
    void ReleaseReadCache() const;
    // Load's body, onto an empty log (after Purge, or FinishResume's stash):
    // the events, segments and stale flag of `data`. False leaves the log
    // as it was.
    bool ParseLog(const uint8_t* data, size_t length);
    // ParseLog's manifest branch, v3 or v4 (the whole blob, header included).
    bool LoadManifest(const uint8_t* data, size_t length);
    // Seal a just-loaded tail in segment-sized runs.
    void SealLoadedTail();
    // Which payloads a manifest carries inline: the tail's (SerializeManifest,
    // every segment named); those of segments whose file is not written too
    // (SaveManifestTo); or every one, sealed ones read back (Serialize).
    enum class Inline { Tail, Unwritten, All };
    std::vector<uint8_t> WriteManifest(Inline mode) const;
    // Re-anchor the log clock after a load (shared by Load and LoadManifest).
    void AfterLoad();
    std::vector<Segment> _segments;
    size_t _tailBytes = 0;        // patch bytes held by tail events
    size_t _tailStart = 0;        // index of the first tail event
    // Replay's read cache: the last whole segment read from its file.
    mutable std::string _readCacheHash;
    mutable std::vector<uint8_t> _readCache;

    // Crop stage of a capture (#488 P2b): GPU crop + enqueue. The
    // expensive half lives in MaterializeCapture. `timeMsOverride` carries
    // a pre-recorded stamp (the deferred LayerOp's settled-tick time);
    // null = stamp with the current log clock.
    // `founding`: the whole canvas, to found the mirror (PrepareCapture).
    bool CaptureEvent(EventKind kind, const std::string& compositeTexId,
                      uint32_t canvasW, uint32_t canvasH,
                      int32_t x, int32_t y, int32_t w, int32_t h,
                      const uint32_t* timeMsOverride = nullptr, bool founding = false);

    // Monotone log clock: now relative to _timeOrigin (or the override),
    // clamped to never run backward past the last stamp. Updates
    // _lastTimeMs — every stamp flows through here.
    uint32_t StampTimeMs(const uint32_t* timeMsOverride);
    bool ApplyEvent(const Event& e);   // decode + exact-replace into _scratch
    void ReleaseScratch();

    // A cropped patch awaiting readback + encode. Owns cropTexId until
    // materialized / released.
    struct PendingCapture {
        EventKind   kind = EventKind::Stroke;
        std::string cropTexId;
        int32_t     x = 0, y = 0, w = 0, h = 0;
        uint32_t    canvasW = 0, canvasH = 0;
        uint32_t    timeMs = 0;   // stamped at crop time (#554)
        uint64_t    readback = 0; // async readback ticket (#766), 0 = none
        bool        readbackTried = false;  // tried and got 0: read synchronously
        // A Bridge that founds the mirror: it leaves the log when its hash
        // is the log's last frame's (AppendEncoded).
        bool        founding = false;
    };
    // A mirror tile a capture wrote, in canvas pixels, and the capture's part
    // of it (ox0..ox1, oy0..oy1). Hashed from the capture's own pixels; where
    // the capture does not cover the tile, `copy` holds the rest as written,
    // row by row.
    struct TileJob {
        uint32_t index = 0;
        uint32_t x = 0, y = 0, w = 0, h = 0;
        uint32_t ox0 = 0, oy0 = 0, ox1 = 0, oy1 = 0;
        std::vector<uint8_t> copy;
    };
    // A patch's texels on their way to the encoder: a synchronous read in
    // `rgba`, or a Ready async view the worker reads in place (#766).
    struct PatchPixels {
        std::vector<uint8_t> rgba;
        IRenderer::ReadbackView view;
        // The mirror's pixels under the patch, packed RGBA8: set when it is
        // to be encoded masked (its MirrorWrite).
        std::vector<uint8_t> under;
        // The mirror tiles it wrote, for its worker to hash (DigestTiles).
        // TakeIntoMirror sets their geometry, its MirrorWrite their copies.
        std::vector<TileJob> tiles;
    };
    // One capture's bytes into the mirror (#1141), in log order: its
    // pixels under the patch into `px->under` (masked), its pixels into the
    // mirror, and the rest of each tile it crosses into `px->tiles`. A whole
    // capture first sizes the buffer to the canvas. The encode worker of
    // capture n runs every write up to n before it reads `px`, so the main
    // thread copies no pixels; a write it finds already run was run by an
    // earlier capture's worker, or by MirrorHash.
    struct MirrorWrite {
        uint64_t ticket = 0;
        std::shared_ptr<PatchPixels> px;
        int32_t x = 0, y = 0, w = 0, h = 0;
        bool whole = false;
        bool masked = false;
    };
    // The mirror's bytes and the writes owed to them. Replaced, not cleared,
    // when the mirror is released: writes on their way finish into the old
    // one, which their encodes still hold.
    struct MirrorLane {
        std::mutex queueM;               // `writes`, `issued`: held briefly (the main thread pushes)
        std::deque<MirrorWrite> writes;
        uint64_t issued = 0;
        std::mutex bytesM;               // `bytes`, held while a write runs
        std::vector<uint8_t> bytes;
        uint32_t w = 0;                  // the canvas width: row stride / 4
        // Run every write up to `ticket` (0 = every one issued). Any thread;
        // `onMain` counts the writes it runs as the main thread's.
        void RunThrough(uint64_t ticket, bool onMain);
    };
    bool MaterializeCapture(PendingCapture cap);  // readback+encode+append; releases crop
    // At materialize, in log order: queue the capture's MirrorWrite, and set
    // `px->tiles`' geometry and the mirror's bookkeeping. A whole-canvas
    // capture founds it. True when the patch is to be encoded masked.
    // `ticket`: its write's, for its worker's RunThrough (0: none queued, the
    // mirror was released). Without a TaskQueue (or with off-main off) the
    // write runs here.
    bool TakeIntoMirror(const PendingCapture& cap, const std::shared_ptr<PatchPixels>& px, uint64_t& ticket);
    void ReleaseMirror();
    // A decided whole-canvas capture leaves the mirror the log's last frame.
    void TrustMirror() { _mirrorTrusted = _mirrorW != 0; }
    // A capture's tile digests by mirror tile ("" = not written), from its
    // pixels `rgba` (w wide, at x, y): worker-side.
    static std::vector<std::string> DigestTiles(const uint8_t* rgba, int x, int y, int w,
                                                const std::vector<TileJob>& jobs, size_t gridTiles);
    // Those digests, for the mirror tiles no capture has written since: the
    // next save need not rehash them on the main thread.
    void SeedTileDigests(uint64_t mirrorSeq, const std::vector<std::string>& digests);
    // The mirror's frame hash, rehashing only the tiles changed since the
    // last call.
    std::string MirrorHash() const;
    // A recording log with content and no mirror, and no whole-canvas
    // capture on its way to found one: the next mutation's entry founds it.
    bool NeedsFounding() const;
    // What the manifest names as the log's last frame: the hash it was
    // loaded with, or the mirror's when the mirror is the log's last frame;
    // "" when neither is known.
    std::string LastFrameHash() const;
    void ReleasePending();                        // drop queue, release crop textures
    // Queue async readbacks for crops that have none, in FIFO order, up to
    // the in-flight byte cap (#766). Main thread; never waits.
    void StartReadbacks();
    // Poll (or, with `wait`, block on) a crop's readback. A finished one
    // (Ready or Failed) clears the ticket and its in-flight bytes.
    IRenderer::ReadbackState CollectReadback(PendingCapture& cap, bool wait,
                                             IRenderer::ReadbackView& view);
    // Encode (on the worker when its slot is free, else inline) and append.
    // Shared by every path once the texels are in hand.
    bool EncodeAndAppend(const PendingCapture& cap, PatchPixels pixels);
    // A patch that could not be read: flag the log so the next event
    // bridges (#534) instead of dropping the patch silently.
    void MarkCaptureLost(const PendingCapture& cap, const char* why);
    // An in-flight encode is content too: a queued Base must not be
    // re-captured while its encode is still on the worker (#488 P2b's
    // invariant, extended for #492's async encode).
    bool LogEmpty() const {
        return _events.empty() && _pending.empty() && _encoding.empty();
    }

    // Off-thread PNG encodes (#492 item 2, #766 burst)
    // Measured on an M-series Mac: encode is 7-25x the readback at every
    // size (4096^2 opaque: readback 12ms, encode 129ms; 2048^2: 3ms vs
    // 42ms), so encodes run on TaskQueue workers.
    //
    // Several encodes run at once (EncodeSlots(): from the core count,
    // capped, one worker left for the rest of the app), and they LAND in
    // submission order: `_encoding` is a FIFO and only its finished front
    // enters the log. So `_events.back()` is always the previous capture,
    // the duplicate-still dedup stays an exact byte compare, and the log is
    // in capture order no matter which worker finishes first. One encode at
    // a time, drained once per frame, could not keep up with an agent
    // drawing hundreds of strokes with no frame between (#766: 700 MB
    // queued, commits up to 300 ms); Pump() now runs at every capture,
    // every frame and every encode completion, so the encoders never wait
    // on the refresh rate.
    //
    // Memory has a hard ceiling (CaptureCeiling(): queued crops, their
    // readback staging and the pixels the encoders hold). A capture that
    // would cross it is shed into _shed, which a later capture over it covers
    // (#921); only a Base or a founding waits for the oldest work to move
    // on. Never an inline encode. A patch over the ceiling may go alone.
    struct EncodeSlot {
        std::mutex m;
        std::condition_variable cv;
        bool done = false;
        PatchEncoding encoding = PatchEncoding::Png;
        std::vector<uint8_t> bytes;
        bool unchanged = false;          // compared with the mirror: no pixel changed
        std::string frameHash;           // the pixels' frame hash, when asked
        std::vector<std::string> tileDigests;   // DigestTiles, for SeedTileDigests
        // Set instead of `bytes` when the capture is exactly a source
        // picture: its hash and file length (AppendReference).
        std::string sourceHash;
        uint32_t    sourceLength = 0;
    };
    struct InFlightEncode {
        std::shared_ptr<EncodeSlot> slot;
        CancelToken cancel;
        Event meta;                      // everything but `bytes`
        size_t pixelBytes = 0;           // what the worker holds until done
        bool founding = false;           // PendingCapture::founding
        uint64_t mirrorSeq = 0;          // the mirror write its tile digests describe
    };
    // What an encode brings to its landing besides the event.
    struct Landing {
        bool unchanged = false;          // compared with the mirror, no pixel changed
        bool founding = false;           // PendingCapture::founding
        std::string frameHash;           // its pixels' frame hash, when asked
    };
    // Dedup + append + revision bump. The one place an encoded patch enters
    // the log, shared by the sync and async paths.
    bool AppendEncoded(Event e, const Landing& landing);
    // Append `e` as the source picture `hash` (`length` bytes): a segment
    // of its own, already in the folder. The tail is sealed first, so the
    // sealed events stay a prefix of the log.
    bool AppendReference(Event e, const std::string& hash, uint32_t length);
    // Land every finished encode at the FRONT of `_encoding`, in order.
    // Main thread; never waits.
    void LandFinishedEncodes();
    // Block until the front encode finishes, then land what is finished.
    void WaitFrontEncode();
    // Block until every encode in flight has landed (flush boundaries).
    void WaitAllEncodes();
    // Drop the encodes in flight without landing them (Purge / Load / dtor).
    void CancelEncodes();
    // Move the pipeline on without waiting: land finished encodes, start
    // readbacks, hand Ready readbacks to free encode slots. Main thread.
    void Pump();
    // Move the OLDEST work one step, waiting if it must (the flush and the
    // ceiling backpressure). Never encodes on the main thread when there is
    // a TaskQueue. False when there was nothing to move.
    bool WaitForProgress();
    // Capture memory now: queued crops (+ their staging once a readback is
    // queued) and the pixels the encoders hold.
    size_t CaptureBytes() const;
    // Encodes still RUNNING on a worker. A finished one waiting behind the
    // front to land holds no worker, so it does not take a slot: a large
    // front encode must not idle the other slots (head-of-line blocking).
    size_t RunningEncodes() const;
    void NotePeakBytes() const;
    static size_t EncodeSlots();
    // The dab tick's pacing reads the queue depth; past this it skips (a
    // dab capture never waits on the ceiling).
    static constexpr size_t kMaxPendingCaptures = 64;
    // Async readback staging in flight (#766): one full 4096^2 patch.
    static constexpr size_t kMaxReadbackBytesInFlight = size_t(64) << 20;
    size_t _readbackBytesInFlight = 0;

    TextureRegistry* _registry = nullptr;
    TaskQueue*       _taskQueue = nullptr;  // null = encode synchronously
    // The offered pictures, each a file in _segmentFolder once its read
    // has landed (shared with the encodes and reads in flight).
    std::vector<std::shared_ptr<TimelapseSourcePicture>> _sourcePictures;
    bool HasSourcePicture(const std::string& hash) const;
    // This window's segment folder; shared with segment writes in flight.
    std::shared_ptr<TimelapseSegments> _segmentFolder;
    std::deque<InFlightEncode> _encoding;  // FIFO; lands in order (#766)
    std::vector<Event> _events;
    std::deque<PendingCapture> _pending;   // FIFO — preserves log order (#488 P2b)
    bool _recording = false;
    // Mutations happened while stopped — the log is missing them until a
    // Bridge event lands on the next Start(). Serialized so a paused-and-
    // saved log bridges after reload too.
    bool _stale = false;
    // A capture FAILED (crop alloc / readback) while recording, so the log
    // is missing a mutation it should have. Without recovery the replay
    // diverges from the canvas for the rest of the log (#534: agent-drawn
    // strokes burst hundreds of captures with no frame in between, and a
    // dropped one made the timelapse show a different drawing). The next
    // successful capture is promoted to a full-canvas Bridge jump-cut,
    // which resynchronizes replay at the cost of one bigger frame.
    bool _needsBridge = false;
    // Regions shed at the capture ceiling (#921).
    TimelapseShed _shed;
    // Counts CaptureEvent calls for MAGERIE_TIMELAPSE_FAIL_NTH injection.
    uint64_t _captureAttempts = 0;
    // A LayerOp mutation is waiting for its coalesced capture (see the
    // deferred-capture rule in the header comment).
    bool _pendingLayerOp = false;
    // The pending LayerOp's stamp — set on every prop tick (last tick wins
    // = the gesture's settled time), consumed as the override when the
    // patch materializes.
    uint32_t _pendingLayerOpTimeMs = 0;
    // Held captures (see HoldMutation), oldest first.
    struct HeldCapture {
        EventKind kind;
        int32_t x, y, w, h;
        uint32_t timeMs;
    };
    std::vector<HeldCapture> _held;
    double _heldSinceMs = 0.0;
    uint64_t _revision = 0;

    // Resume state (BeginResume)
    ResumeState _resume = ResumeState::None;
    uint64_t _resumeToken = 0;
    // The new part's Base, landed while resuming: its frame hash.
    std::string _resumeBaseHash;
    // The parked log's last frame, for a Base FinishResume left on its way
    // (_dropResumeBase).
    std::string _resumeParkedHash;
    uint64_t _resumeSeq = 0;
    // The new part's Base was taken at a mutation's ENTRY (PrepareCapture),
    // so it shows what the parked log ends on. One founded on a post-state
    // (OnMutation) carries its mutation and always stays.
    bool _resumeBaseAtEntry = false;
    // FinishResume ran before that Base landed: it goes when it lands.
    bool _dropResumeBase = false;

    // Dab capture state (#554 Phase C)
    bool   _dabCapture = false;
    // NowMs() of the last SUCCESSFUL dab tick — the pacing anchor.
    double _lastDabTickMs = 0.0;

    // Log clock (#554 Phase A)
    // NowMs() value corresponding to log time 0. Re-anchored: at
    // construction, at the first capture of an empty log (so the Base is
    // time 0 no matter how long the session sat armed), on Start() and
    // Load() (continuing after the last stamp — stopped/closed gaps
    // collapse), and on Purge().
    double   _timeOrigin = 0.0;
    // Last stamp handed out; the monotone floor for the next one.
    uint32_t _lastTimeMs = 0;

    // The mirror (masked patches)
    // The recording's last frame, RGBA8 premultiplied, _mirrorW x _mirrorH
    // (0 x 0: none), its bytes in the lane.
    std::shared_ptr<MirrorLane> _mirrorLane = std::make_shared<MirrorLane>();
    uint32_t _mirrorW = 0, _mirrorH = 0;
    // Patches may be masked over it: a whole-canvas capture founded it, and
    // not a resume's Base or a founding, which may yet go from the log, until
    // it is decided (FinishResume, AppendEncoded).
    bool _mirrorTrusted = false;
    // MirrorHash's tile digests, and which tiles changed since.
    mutable std::vector<std::string> _tileDigests;
    mutable std::vector<uint8_t> _tileDirty;
    // Per tile, the mirror write (_mirrorSeq) that last touched it.
    std::vector<uint64_t> _tileWrite;
    uint64_t _mirrorSeq = 0;
    // The log's last frame's frame hash, when known: loaded with the log, or
    // taken from the mirror (LastFrameHash, Stop). Cleared by every event
    // that enters the log.
    mutable std::string _lastFrameHash;

    // Replay state.
    std::string _scratchId;
    uint32_t    _scratchW = 0, _scratchH = 0;
    // Index of the last APPLIED event (frame the scratch shows); SIZE_MAX
    // = scratch invalid.
    size_t      _cursor = SIZE_MAX;
};

} // namespace magerie
