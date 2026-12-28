#pragma once

// Its own header (#926 A14), so a file that uses one Canvas does not compile
// the registry. Defined in CanvasRegistry.cpp.

#include "canvas/Canvas.h"

namespace magerie {

// CanvasRegistry: owns every Canvas in the App; one instance per
// `App`. JS reaches it via `magerie.canvas.*` (the binding resolves
// CanvasIds to native pointers). Cross-canvas operations (lasso
// spanning nodes, V-drag between Image nodes) iterate the registry.
//
// Holds borrowed pointers to the renderer + texture registry so it
// can construct Canvases on demand. Both must outlive the registry
// (App owns all three).
class CanvasRegistry {
public:
    // `taskQueue` is optional and borrowed: it carries the timelapse PNG
    // encode off the main thread (#492 item 2). It must outlive every
    // canvas, OR be released via DetachTaskQueue() first - App destroys
    // its queue before this registry, so App::Shutdown calls that.
    CanvasRegistry(IRenderer& renderer, TextureRegistry& textureRegistry,
                   TaskQueue* taskQueue = nullptr);
    ~CanvasRegistry();

    // Drop the borrowed task queue from every live canvas's recorder and
    // from this registry. Any in-flight encode is cancelled; subsequent
    // encodes run synchronously. Call before destroying the TaskQueue. It
    // drops the history lane too.
    void DetachTaskQueue();
    // Paint history's own worker lane (#920, App's): its encodes and spill
    // writes, so they never queue ahead of image loads on `taskQueue`.
    // Borrowed like `taskQueue`; without one they run inline.
    void SetHistoryLane(TaskQueue* lane);

    CanvasRegistry(const CanvasRegistry&) = delete;
    CanvasRegistry& operator=(const CanvasRegistry&) = delete;

    // Production factory: generates a unique id, constructs the
    // canvas, registers, returns a borrowed pointer (the registry
    // retains ownership).
    Canvas* CreateCanvas(uint32_t width, uint32_t height);

    // Get resolves subgraph-instance ids to their source canvas
    // automatically (matches the JS `instanceOf` redirect semantics).
    Canvas* Get(const CanvasId& id);

    // Pixel-content revision of whichever live canvas layer owns `textureId`
    // (#493), or -1 if no layer does. The save / autosave bakes hold texture
    // ids and no canvas id, so they resolve through here. -1 means "assume
    // dirty" - never treat it as a comparable revision.
    int64_t ContentRevisionForTexture(const std::string& textureId) const;
    const Canvas* Get(const CanvasId& id) const;
    bool    Release(const CanvasId& id);

    // Called with a canvas's id once Release has destroyed it (#820). App
    // drops the lasso masks cached for that canvas here, so no release
    // path on either side of the boundary has to remember it.
    void    SetReleaseListener(std::function<void(const CanvasId&)> listener);

    void    ForEach(const std::function<void(Canvas&)>& fn);

    size_t  Size() const;

    // #488 P2b: materialize at most ONE queued timelapse capture across
    // all canvases (GPU readback + PNG encode). Called once per frame
    // from App::Update. While any canvas has a stroke in flight, only a
    // SMALL front patch may materialize (#554 D5: dab recording queues
    // ~1 crop per frame mid-stroke, so the queue must drain then too; a
    // small readback is cheap and the encode is on the worker). Large
    // patches keep the stroke-free gate — a full-canvas readback on
    // canvas B still stalls the stroke on canvas A, the #488 class. The
    // gate binds only a SYNCHRONOUS read: an async one (#766) costs the
    // main thread nothing, whatever its size.
    bool DrainOneTimelapseCapture();
    // True while any canvas has a timelapse capture on its way into the log
    // (#766). The drain must keep being called, so the app keeps ticking
    // while this holds: HasPendingFrameWork ORs it in, so App::WantsFrame
    // keeps frames coming (runtime/MainLoop.h).
    bool HasPendingTimelapseWork() const;

    // A parked recording's segments, copied from the saved document at
    // `docPath` into this session's segment folder (#766 P2-5). A reopen
    // copies nothing: the recordings stay in the document until something
    // asks for one. The first autosave of an edited board needs them in the
    // folder (its archive keeps only the manifest), so it calls this for each
    // recording still parked and defers until every copy is Done. The copy
    // runs on the task queue through a read-only second connection to the
    // .mage, so neither the main thread nor the open document is touched
    // (that connection takes no locks, so the copy hashes every segment: one
    // a concurrent save tore fails the copy instead of landing);
    // `extraFolder` is ImportSegments' fallback (a recovered archive's
    // crashed session). Starts a copy the first time a (path, node) is asked
    // for (once, until ResetTimelapseSegmentCopies: a failure stays failed);
    // returns where it stands. Without a task
    // queue it copies inline. A failure leaves the caller its inline copy
    // from the open document (the file moved, or the read was refused).
    // `manifestHash` (the open document's): a copy whose manifest hashes
    // otherwise read a file the document does not match now, and is Failed,
    // not Done. Empty: not checked.
    enum class SegmentCopy { Running, Done, Failed };
    SegmentCopy CopyTimelapseSegments(const std::string& docPath, const std::string& nodeId,
                                      const std::string& extraFolder, const std::string& manifestHash = {});
    // Bring a parked recording into canvas `canvasId`, whose recorder began
    // resuming it under `token` (the first paint never reads the document).
    // It joins the (path, node) copy when one is running, or
    // starts it; a copy that is Done already left the segments in the
    // folder, and one of its own reads the manifest. The copy reads the
    // manifest too and hashes it: when it lands with every segment and a
    // manifest hashing to `manifestHash` (the document's), the canvas puts
    // it ahead of its new log (Canvas::FinishTimelapseResume); anything else
    // leaves the resume Waiting, for the next save to settle it inline.
    // Failed (nothing started) when the (path, node) copy failed before.
    SegmentCopy ResumeTimelapse(const CanvasId& canvasId, uint64_t token, const std::string& docPath,
                                const std::string& nodeId, const std::string& extraFolder,
                                const std::string& manifestHash);
    // The manifest a Done copy of (path, node) read, when it hashes to
    // `manifestHash`; null otherwise. The copy put the segments in the
    // folder, so with this nothing of the recording is read from the
    // document (for the autosave). Kept until a session resumes
    // the recording or the next document opens (ResetTimelapseSegmentCopies).
    std::shared_ptr<const std::vector<uint8_t>> CopiedTimelapseManifest(
        const std::string& docPath, const std::string& nodeId, const std::string& manifestHash) const;
    // Forget every copy's state (a document opened: its recordings start
    // parked). A copy still running lands for the resumes that joined it
    // only: the next ask starts a copy of its own.
    void ResetTimelapseSegmentCopies();
    // This window's timelapse segment folder (#766 P1-4): each window's
    // session is its own instance, so each registry has its own folder,
    // pointed at <instance>/timelapse by the app.
    TimelapseSegments& TimelapseSegmentFolder();

    // A document saved before store-once (leg 4)
    // It kept a dropped picture's unpainted layer as a second PNG of the
    // picture, and its recording's first frame as a third. Both decode on
    // the calling thread (main), once per document: the save that compacts
    // it.
    //
    // Asset `id` (an Image layer's file) becomes one more name for the blob
    // `fromId` names (the import it started from) when the two decode to
    // exactly the same pixels, byte for byte; one channel of one pixel off
    // keeps its own file. True when `id` names that blob afterwards (it
    // already did, or does now). Keeps `id`'s type.
    bool AliasSamePicture(BlobStore& store, const std::string& id, const std::string& fromId);
    // A recording with no recorder (parked) in `store`: its leading frames
    // that ARE one of these pictures become references to it
    // (CanvasRecorder::ReferenceStoredSources). How many did, or -1 when the
    // write failed.
    int ReferenceStoredTimelapseSources(BlobStore& store, const std::string& nodeId,
                                        const std::vector<std::string>& sourceAssetIds);

    // The autosave's layer files (#778, docs/archive/design/layer-references-design.md): a
    // painted layer's PNG lives once in LayerFiles(), named by its
    // SHA-256, so an autosave archive names it instead of carrying its bytes.
    // The hash and the (atomic) write run on the task queue, off the main
    // thread; without a task queue they run inline. Returns a job id for
    // TakeLayerFileResult.
    uint32_t WriteLayerFile(std::vector<uint8_t> png);
    // This registry's layer folder: per window, since each window's session
    // is its own instance (`<instance>/layers`). A process-wide folder let
    // the last window to set it receive every window's files.
    ContentFolder& LayerFiles();
    struct LayerFileJob {
        enum class State { Running, Done, Failed, Unknown };
        State state = State::Unknown;
        std::string hash;   // Done only
    };
    // Where job `id` stands. A finished job is handed out once, then
    // forgotten (Unknown).
    LayerFileJob TakeLayerFileResult(uint32_t id);
    // WriteLayerFile from a texture, with nothing on the main thread but
    // starting the copy (#317): the readback is queued behind the GPU work
    // already submitted (IRenderer::BeginReadback, no stall), collected by
    // TickLayerFileReadbacks on a later frame, and the PNG encode, the hash
    // and the write run on the task queue. The PNG is the one
    // gpu.encodeTextureToPng gives for the texture now. Returns a job id for
    // TakeLayerFileResult, or 0 when this cannot (no task queue, unknown
    // texture, a format with no async readback): the caller encodes on the
    // main thread as before.
    uint32_t WriteLayerFileFromTexture(const std::string& textureId);
    // Collect the layer readbacks that have landed and hand each to the task
    // queue. Once per frame from App::Update; cheap with none pending.
    void TickLayerFileReadbacks();
    // Tests: readbacks WriteLayerFileFromTexture started.
    uint64_t LayerFileReadbacks() const;
    // A texture's PNG encoded off the main thread and handed back (#843):
    // WriteLayerFileFromTexture's readback and encode, without the hash and
    // the write. Returns a job id for TakePngResult, or 0 when this cannot
    // (no task queue, unknown texture, a format with no async readback):
    // the caller encodes on the main thread.
    uint32_t EncodePngFromTexture(const std::string& textureId);
    struct PngJob {
        enum class State { Running, Done, Failed, Unknown };
        State state = State::Unknown;
        std::vector<uint8_t> png;   // Done only
    };
    // Where job `id` stands. A finished job is handed out once, its bytes
    // moved out, then forgotten (Unknown).
    PngJob TakePngResult(uint32_t id);
    // TakePngResult once job `id` has finished, waiting for it up to
    // `timeoutMs` (Running past that): a paste that needs a clipboard copy
    // still encoding (#894). The readbacks still on the GPU are collected
    // first, all of them, so the encodes run side by side on the workers;
    // the wait takes the worker's bytes directly and runs no completions,
    // so no JS is re-entered.
    PngJob WaitPngResult(uint32_t id, int timeoutMs);
    // The archives that name layer files (#778): `archivePath` names
    // `hashes` (a later note for the same path replaces it). The sweep
    // keeps every file an archive still on disk names.
    void NoteArchiveLayerFiles(const std::string& archivePath, std::vector<std::string> hashes);
    std::vector<std::pair<std::string, std::vector<std::string>>> ArchiveLayerFiles() const;
    // The sweep (#778, the retention rule): delete every file in the
    // current layer folder that no archive on disk names and `keep` (the
    // live layers' current files) does not hold. An archive is on disk
    // while its .mage exists; one rotation deleted leaves the index here.
    // Main thread, before a tick chooses its files, never while a layer
    // file write is in flight (the caller waits them out). Returns the
    // number of files deleted.
    size_t SweepLayerFiles(const std::vector<std::string>& keep);
    // Recovery's half (#778): turn every `canvasDataRef` asset of `store`
    // (an autosave archive copied to a draft) into a `canvasData` asset
    // under the same id, read from `folder` (the crashed instance's layer
    // folder). The reference is the file's SHA-256, and the bytes must hash
    // to it. A missing or mismatched file drops its reference, so that layer
    // opens empty; the rest of the document recovers.
    struct RefImport { size_t converted = 0; size_t missing = 0; };
    RefImport ImportLayerFiles(BlobStore& store, const std::string& folder);
    // The same for each `timelapseRef` (a parked recording's manifest, by
    // hash) into a `timelapse` asset, from `<folder>/<hash>.tlman` (the
    // crashed instance's timelapse folder). A missing or damaged file drops
    // that recording; the rest of the document recovers.
    RefImport ImportTimelapseManifests(BlobStore& store, const std::string& folder);
    // An autosave archive's half: asset `assetId` names parked manifest
    // `hash` (`timelapseRef`). False when this window's timelapse folder
    // lacks it; the caller writes the manifest instead.
    bool NameTimelapseManifest(BlobStore& store, const std::string& assetId, const std::string& hash);
    // A person's save (#317): write layer file `hash` into `store` as the
    // `canvasData` asset `assetId`, natively: the bytes never cross into
    // JS, and the store takes the file's name as its SHA-256 (this session
    // wrote it under that name). False when no layer folder has the file.
    bool ImportLayerFileAsset(BlobStore& store, const std::string& assetId, const std::string& hash);

    // #554 Phase C: give every stroke-in-flight canvas its per-frame
    // dab-capture tick. Called once per frame from App::Update (before
    // the drain). Cheap no-op for canvases without an armed recording.
    void TickTimelapseDabCaptures();

    // Paint history tiers (#766): one HistoryStore step per frame while no
    // stroke is in flight anywhere (a copy queued mid-stroke would share
    // the stroke's GPU queue). SettleHistory runs it to completion inline
    // (tests).
    bool DrainHistoryTiers();
    // Main thread: any per-frame canvas drain above still has work (a stroke
    // in flight for the dab-capture tick, queued timelapse captures, history
    // tier steps). App::WantsFrame keeps the main loop ticking while true.
    bool HasPendingFrameWork() const;
    void SettleHistory();
    HistoryStore& History();

    // Cross-canvas operations (native-orchestrated)
    //
    // V-drag, lasso transform commit, and similar operations affect
    // both source and destination canvases — texture mutation, undo
    // entry on each, layer-changed callback on each. The registry
    // performs the GPU work via the renderer AND records the
    // bilateral history entry. Raw `gpu.blitTextureAffine` from JS
    // would skip this bookkeeping; cross-canvas pixel work goes
    // through this surface instead.

    // Full-layer copy from `srcLayerId` of canvas `srcCanvasId` to
    // `dstLayerId` of `dstCanvasId`. Pushes an undo entry on the
    // destination canvas (the source is unchanged). Returns false
    // when either canvas is mid-stroke, either layer is missing, or
    // the GPU op fails.
    //
    // `pushHistory = false` performs the copy WITHOUT recording a
    // history entry (and therefore without clearing the destination's
    // redo stack). For transient swaps that will be balanced out
    // before the gesture commits — the lasso float cut/cancel-restore
    // pair. A history-free write on the FINAL state of a gesture
    // would make it un-undoable; only use for intermediate states
    // whose net effect is recorded (or nulled) by the gesture's
    // commit/cancel.
    bool ClonePixels(const CanvasId& srcCanvasId, const LayerId& srcLayerId,
                     const CanvasId& dstCanvasId, const LayerId& dstLayerId,
                     bool pushHistory = true);

private:
    // A layer file job has finished: Done with `hash`, Failed when empty.
    void LandLayerFileJob(uint32_t job, const std::string& hash);
    // Hand the layer readbacks that have landed to the task queue; with
    // `waitForPng`, wait for every PNG job's readback to land first.
    void CollectLayerReadbacks(bool waitForPng);
    // A PNG job's encode has finished on the worker: Done, or Failed when
    // its bytes are empty. A no-op once WaitPngResult took them.
    void LandPngJob(uint32_t job);
    // The (path, node) segment copy `job` on the task queue (inline without
    // one), landing for the resumes waiting on `job`. `ownsKey`: its result
    // is the copy's state CopyTimelapseSegments reports; a resume's copy
    // after a Done one only feeds its waiters. `manifestHash`: an owning
    // copy whose manifest hashes otherwise is Failed (empty: not checked).
    SegmentCopy SubmitSegmentCopy(const std::string& docPath, const std::string& nodeId,
                                  const std::string& extraFolder, bool ownsKey, uint64_t job,
                                  const std::string& manifestHash);

    struct Impl;
    std::unique_ptr<Impl> _impl;
};

} // namespace magerie
