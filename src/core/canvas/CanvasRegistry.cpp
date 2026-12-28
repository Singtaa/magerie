#include "canvas/Canvas.h"
#include "canvas/CanvasRegistry.h"
#include "canvas/CanvasRecorder.h"
#include "canvas/ContentFolder.h"
#include "canvas/HistoryStore.h"
#include "canvas/TimelapseSegments.h"
#include "runtime/CrashKillPoint.h"
#include "async/TaskQueue.h"
#include "fs/FileSystem.h"
#include "renderer/TextureRegistry.h"
#include "renderer/IRenderer.h"
#include "renderer/PngEncoder.h"
#include "storage/BlobStore.h"
#include "storage/Sha256.h"
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <unordered_set>

namespace magerie {

struct CanvasRegistry::Impl {
    IRenderer*       renderer        = nullptr;
    TextureRegistry* textureRegistry = nullptr;
    TaskQueue*       taskQueue       = nullptr;   // borrowed; see DetachTaskQueue
    std::unordered_map<CanvasId, std::unique_ptr<Canvas>> canvases;
    // Subgraph-instance redirect map. Populated by future code (when
    // wrapDocumentAsSubgraph spawns a node instance that should share
    // its source's canvas). N1 leaves it empty; Get() still consults
    // it so the redirect is in place when N3+ uses it.
    std::unordered_map<CanvasId, CanvasId> instanceRedirects;
    uint64_t nextCanvasSeq = 1;
    std::function<void(const CanvasId&)> releaseListener;   // see SetReleaseListener
    // Paint history tiers shared by every canvas (#766).
    std::unique_ptr<HistoryStore> history;
    // This window's timelapse segment folder (#766): one per registry, so
    // per window, since each window's session is its own instance. Shared
    // with the segment writes and copies in flight.
    std::shared_ptr<TimelapseSegments> segmentFolder = std::make_shared<TimelapseSegments>();
    // Parked recordings' segment copies, by "<docPath>\n<nodeId>" (#766 P2-5).
    std::unordered_map<std::string, SegmentCopy> segmentCopies;
    // The manifest a Done copy read and hashed, by the same key: the autosave
    // writes it from here, not from the open document.
    struct CopiedManifest {
        std::string hash;
        std::shared_ptr<const std::vector<uint8_t>> bytes;
    };
    std::unordered_map<std::string, CopiedManifest> copiedManifests;
    // Resumes waiting on a copy, by the copy's job (ResumeTimelapse): a
    // resume takes only the landing of the copy it joined, never an older
    // one's that read the document before a save rewrote it.
    struct ResumeWaiter {
        CanvasId canvas;
        uint64_t token = 0;
        std::string manifestHash;
    };
    std::unordered_map<uint64_t, std::vector<ResumeWaiter>> resumeWaiters;
    // The job of each (path, node) copy that is running, for a resume to join.
    std::unordered_map<std::string, uint64_t> runningCopies;
    uint64_t nextCopyJob = 1;
    // Copies in flight that only feed waiters (SubmitSegmentCopy's !ownsKey).
    size_t resumeCopies = 0;
    // Layer file writes in flight or finished and not yet taken (#778).
    std::unordered_map<uint32_t, LayerFileJob> layerJobs;
    uint32_t nextLayerJob = 1;
    // PNG encodes in flight or finished and not yet taken (#843).
    std::unordered_map<uint32_t, PngJob> pngJobs;
    uint32_t nextPngJob = 1;
    // An encode on the task queue hands its bytes here as well, so
    // WaitPngResult can take them without the main thread's completions
    // (#894). Gone once the job lands or is waited for.
    struct PngSlot {
        std::mutex m;
        std::condition_variable cv;
        bool done = false;
        std::vector<uint8_t> png;
    };
    std::unordered_map<uint32_t, std::shared_ptr<PngSlot>> pngSlots;
    // Layer readbacks on the GPU for WriteLayerFileFromTexture (#317), and
    // for EncodePngFromTexture (`png`: the job is a PngJob).
    struct LayerReadback { uint32_t job = 0; uint64_t ticket = 0; bool png = false; };
    std::vector<LayerReadback> layerReadbacks;
    uint64_t layerReadbacksStarted = 0;
    // This window's layer folder (#778). Shared with the write jobs in
    // flight, which may outlive a teardown.
    std::shared_ptr<ContentFolder> layerFiles = std::make_shared<ContentFolder>("magerie-layers", ".png");
    // Archive path -> the layer files it names (#778).
    std::unordered_map<std::string, std::vector<std::string>> archiveLayerFiles;
};

CanvasRegistry::CanvasRegistry(IRenderer& renderer, TextureRegistry& textureRegistry,
                               TaskQueue* taskQueue)
    : _impl(std::make_unique<Impl>()) {
    _impl->renderer        = &renderer;
    _impl->textureRegistry = &textureRegistry;
    _impl->taskQueue       = taskQueue;
    Impl* impl = _impl.get();
    _impl->history = std::make_unique<HistoryStore>(
        [impl](const std::function<void(Canvas&)>& fn) {
            for (auto& kv : impl->canvases) if (kv.second) fn(*kv.second);
        });
}

void CanvasRegistry::SetHistoryLane(TaskQueue* lane) {
    if (_impl && _impl->history) _impl->history->SetTaskQueue(lane);
}

CanvasRegistry::~CanvasRegistry() = default;

int64_t CanvasRegistry::ContentRevisionForTexture(const std::string& textureId) const {
    if (!_impl || textureId.empty()) return -1;
    for (const auto& kv : _impl->canvases) {
        if (!kv.second) continue;
        const int64_t rev = kv.second->ContentRevisionForTexture(textureId);
        if (rev >= 0) return rev;
    }
    return -1;
}

void CanvasRegistry::DetachTaskQueue() {
    if (!_impl) return;
    _impl->taskQueue = nullptr;
    // Layer readbacks still on the GPU (#317) cannot be encoded off the
    // main thread now: drop them, and their jobs fail (the bake then
    // carries those layers' bytes).
    for (const auto& rb : _impl->layerReadbacks) {
        if (_impl->textureRegistry) _impl->textureRegistry->CancelReadback(rb.ticket);
        if (rb.png) _impl->pngJobs[rb.job].state = PngJob::State::Failed;
        else LandLayerFileJob(rb.job, "");
    }
    _impl->layerReadbacks.clear();
    if (_impl->history) _impl->history->SetTaskQueue(nullptr);
    for (auto& kv : _impl->canvases) {
        if (kv.second) kv.second->SetTimelapseTaskQueue(nullptr);
    }
}

Canvas* CanvasRegistry::CreateCanvas(uint32_t width, uint32_t height) {
    if (!_impl || !_impl->renderer || !_impl->textureRegistry) return nullptr;

    // Sequential id is fine — the registry survives JS hot reload, so
    // ids stay valid for the App's lifetime. Image nodes persist the
    // id they were given in their params and re-resolve via
    // `magerie.canvas.get(id)` after reload.
    CanvasId id = "canvas-" + std::to_string(_impl->nextCanvasSeq++);

    auto canvas = Canvas::Create(id, width, height,
                                 *_impl->renderer,
                                 *_impl->textureRegistry);
    if (!canvas) return nullptr;
    canvas->SetTimelapseTaskQueue(_impl->taskQueue);
    canvas->SetTimelapseSegmentFolder(_impl->segmentFolder);
    canvas->SetHistoryStore(_impl->history.get());

    Canvas* raw = canvas.get();
    _impl->canvases[id] = std::move(canvas);
    return raw;
}

Canvas* CanvasRegistry::Get(const CanvasId& id) {
    if (!_impl) return nullptr;
    // Follow at most one redirect — instance ids point at a source.
    // Source ids may not redirect anywhere; the lookup terminates.
    auto redirIt = _impl->instanceRedirects.find(id);
    const CanvasId& resolved = (redirIt != _impl->instanceRedirects.end())
        ? redirIt->second
        : id;
    auto it = _impl->canvases.find(resolved);
    return (it == _impl->canvases.end()) ? nullptr : it->second.get();
}

const Canvas* CanvasRegistry::Get(const CanvasId& id) const {
    if (!_impl) return nullptr;
    auto redirIt = _impl->instanceRedirects.find(id);
    const CanvasId& resolved = (redirIt != _impl->instanceRedirects.end())
        ? redirIt->second
        : id;
    auto it = _impl->canvases.find(resolved);
    return (it == _impl->canvases.end()) ? nullptr : it->second.get();
}

bool CanvasRegistry::Release(const CanvasId& id) {
    if (!_impl) return false;
    // Releasing a redirect source removes the underlying canvas;
    // instance redirects to it become stale. Get() on a stale instance
    // returns nullptr. Cleanup of the redirect map happens when the
    // instance node is removed (future work).
    auto it = _impl->canvases.find(id);
    if (it == _impl->canvases.end()) return false;
    // The map's key, not `id`: the caller's string may be the one erased.
    const CanvasId released = it->first;
    _impl->canvases.erase(it);
    if (_impl->releaseListener) _impl->releaseListener(released);
    return true;
}

void CanvasRegistry::SetReleaseListener(std::function<void(const CanvasId&)> listener) {
    if (_impl) _impl->releaseListener = std::move(listener);
}

void CanvasRegistry::ForEach(const std::function<void(Canvas&)>& fn) {
    if (!_impl || !fn) return;
    for (auto& kv : _impl->canvases) {
        if (kv.second) fn(*kv.second);
    }
}

size_t CanvasRegistry::Size() const {
    return _impl ? _impl->canvases.size() : 0;
}

bool CanvasRegistry::DrainOneTimelapseCapture() {
    if (!_impl) return false;
    // While a stroke is in flight ANYWHERE, only a SMALL front patch may
    // materialize (#554 D5): dab recording queues ~1 crop per frame
    // mid-stroke, so the queue must drain then too — its readback is
    // sub-millisecond at this size and the encode is on the worker. Large
    // patches keep the strict #488 P2b gate: a full-canvas readback on
    // canvas B still stalls the stroke on canvas A (main thread + shared
    // GPU queue — the slow-motion-strokes class).
    //
    // Not a stall (#766 review, settled): the gate holds only SYNCHRONOUS
    // fronts. Async readbacks are pumped every frame whatever their size
    // (CanvasRecorder::Pump); reads are synchronous only without a TaskQueue
    // or for a Windows bitmap with no backing texture. Behind a large
    // synchronous front the queue backs up until pen-up, and the stroke's
    // commit cannot be made to wait on that backlog: brush-motion ticks
    // leave it room under the capture ceiling (TickDabCapture).
    constexpr size_t kMidStrokeDrainMaxArea = 256 * 256;
    bool anyStroke = false;
    for (auto& kv : _impl->canvases) {
        if (kv.second && kv.second->IsStrokeInProgress()) { anyStroke = true; break; }
    }
    const size_t maxArea = anyStroke ? kMidStrokeDrainMaxArea : SIZE_MAX;
    // #766: every canvas pumps every frame (async readbacks and encodes cost
    // the main thread nothing); at most ONE synchronous read per frame across
    // all of them (maxArea 0 allows none).
    bool synced = false;
    for (auto& kv : _impl->canvases) {
        if (kv.second && kv.second->DrainOneTimelapseCapture(synced ? 0 : maxArea)) synced = true;
    }
    return synced;
}

bool CanvasRegistry::HasPendingTimelapseWork() const {
    if (!_impl) return false;
    for (const auto& kv : _impl->canvases) {
        if (kv.second && kv.second->HasPendingTimelapseWork()) return true;
    }
    // A segment copy lands through a task completion, which needs frames.
    for (const auto& kv : _impl->segmentCopies) {
        if (kv.second == SegmentCopy::Running) return true;
    }
    return _impl->resumeCopies > 0;
}

CanvasRegistry::SegmentCopy CanvasRegistry::CopyTimelapseSegments(const std::string& docPath,
                                                                  const std::string& nodeId,
                                                                  const std::string& extraFolder,
                                                                  const std::string& manifestHash) {
    if (!_impl || docPath.empty() || nodeId.empty()) return SegmentCopy::Failed;
    const std::string key = docPath + '\n' + nodeId;
    // Once per document and node until ResetTimelapseSegmentCopies (a new
    // document): a failed copy stays failed, left to the save, which loads
    // the recording inline from the open document. Starting it again on
    // every ask kept the autosave deferring on it and re-read the file
    // each tick.
    const auto found = _impl->segmentCopies.find(key);
    if (found != _impl->segmentCopies.end()) return found->second;
    return SubmitSegmentCopy(docPath, nodeId, extraFolder, /*ownsKey*/ true, _impl->nextCopyJob++, manifestHash);
}

CanvasRegistry::SegmentCopy CanvasRegistry::ResumeTimelapse(const CanvasId& canvasId, uint64_t token,
                                                            const std::string& docPath, const std::string& nodeId,
                                                            const std::string& extraFolder,
                                                            const std::string& manifestHash) {
    if (!_impl || token == 0 || docPath.empty() || nodeId.empty()) return SegmentCopy::Failed;
    const std::string key = docPath + '\n' + nodeId;
    const auto found = _impl->segmentCopies.find(key);
    const bool known = found != _impl->segmentCopies.end();
    // A failed copy stays failed (CopyTimelapseSegments): left to the save.
    if (known && found->second == SegmentCopy::Failed) return SegmentCopy::Failed;
    // Join the copy running for this (path, node), or start one: a copy
    // that is Done left the segments, and one of its own reads the manifest.
    const auto running = _impl->runningCopies.find(key);
    if (known && found->second == SegmentCopy::Running && running != _impl->runningCopies.end()) {
        _impl->resumeWaiters[running->second].push_back({canvasId, token, manifestHash});
        return SegmentCopy::Running;
    }
    const uint64_t job = _impl->nextCopyJob++;
    _impl->resumeWaiters[job].push_back({canvasId, token, manifestHash});
    return SubmitSegmentCopy(docPath, nodeId, extraFolder, /*ownsKey*/ !known, job, manifestHash);
}

namespace {

struct SegmentCopyResult {
    size_t missing = SIZE_MAX;
    std::shared_ptr<const std::vector<uint8_t>> manifest;
    std::string manifestHash;
};

}  // namespace

CanvasRegistry::SegmentCopy CanvasRegistry::SubmitSegmentCopy(const std::string& docPath,
                                                              const std::string& nodeId,
                                                              const std::string& extraFolder, bool ownsKey,
                                                              uint64_t job, const std::string& manifestHash) {
    const std::string key = docPath + '\n' + nodeId;
    // Worker side: only the file system and a store of its own.
    auto work = [docPath, nodeId, extraFolder, manifestHash, folder = _impl->segmentFolder]() -> SegmentCopyResult {
        SegmentCopyResult out;
        const std::unique_ptr<BlobStore> store = BlobStore::OpenReadOnly(docPath);
        if (!store) return out;
        // Lock-free (immutable) reads: a save on the main handle could tear
        // one, so every segment is hashed rather than trusted, and so is the
        // manifest a resume puts ahead of its log.
        std::vector<uint8_t> manifest;
        out.missing = CanvasRecorder::ImportSegments(*folder, *store, nodeId, extraFolder,
                                                     /*verifyHashes*/ true, &manifest);
        if (!manifest.empty()) {
            out.manifestHash = Sha256::Compute(manifest.data(), manifest.size());
            // Beside its segments, for the autosave archive to name.
            if (out.missing == 0 && (manifestHash.empty() || out.manifestHash == manifestHash)) {
                folder->WriteManifest(out.manifestHash, manifest);
            }
            out.manifest = std::make_shared<const std::vector<uint8_t>>(std::move(manifest));
        }
        return out;
    };
    // Main thread: the copy's state, while it is still the (path, node)'s
    // copy (a document open forgets them), then every resume waiting on it.
    auto land = [this, key, ownsKey, job, manifestHash](const SegmentCopyResult& r) {
        // Every segment, of the manifest the open document names: a file
        // that changed under it (another writer, a stale share copy) holds
        // another recording, and is left to the save like any failed copy.
        const bool named = manifestHash.empty() || r.manifestHash == manifestHash;
        const SegmentCopy state = r.missing == 0 && named ? SegmentCopy::Done : SegmentCopy::Failed;
        const auto current = _impl->runningCopies.find(key);
        if (ownsKey && current != _impl->runningCopies.end() && current->second == job) {
            _impl->runningCopies.erase(current);
            _impl->segmentCopies[key] = state;
            if (state == SegmentCopy::Done && r.manifest) _impl->copiedManifests[key] = {r.manifestHash, r.manifest};
        }
        const auto waiting = _impl->resumeWaiters.find(job);
        if (waiting == _impl->resumeWaiters.end()) return state;
        const std::vector<Impl::ResumeWaiter> waiters = std::move(waiting->second);
        _impl->resumeWaiters.erase(waiting);
        bool resumed = false;
        for (const Impl::ResumeWaiter& w : waiters) {
            const auto canvas = _impl->canvases.find(w.canvas);
            if (canvas == _impl->canvases.end() || !canvas->second) continue;   // released meanwhile
            const bool landed = r.missing == 0 && r.manifest && r.manifestHash == w.manifestHash
                && canvas->second->FinishTimelapseResume(w.token, r.manifest->data(), r.manifest->size());
            if (!landed) canvas->second->TimelapseResumeCopyFailed(w.token);
            resumed = resumed || landed;
        }
        // A session holds the recording now: no save asks for the manifest
        // again (up to a segment, 8 MB).
        if (resumed) _impl->copiedManifests.erase(key);
        return state;
    };
    if (ownsKey) _impl->runningCopies[key] = job;
    if (!_impl->taskQueue) return land(work());
    if (ownsKey) _impl->segmentCopies[key] = SegmentCopy::Running;
    else _impl->resumeCopies++;
    _impl->taskQueue->Submit<SegmentCopyResult>(work, [this, land, ownsKey](SegmentCopyResult r) {
        if (!ownsKey) _impl->resumeCopies--;
        land(r);
    }, nullptr, "timelapse-segment-copy");
    return SegmentCopy::Running;
}

namespace {

// Hash `png` and write it into `folder` as <hash>. "" on failure. Any thread.
std::string WriteLayerPng(ContentFolder& folder, const std::vector<uint8_t>& png) {
    if (png.empty()) return "";
    const std::string hash = Sha256::Compute(png);
    const ContentFolder::WriteOutcome wrote = folder.WriteNamed(hash, png);
    if (wrote == ContentFolder::WriteOutcome::Written) CrashKillPointForTests("layer-file-written");
    return wrote == ContentFolder::WriteOutcome::Failed ? "" : hash;
}

}  // namespace

void CanvasRegistry::LandLayerFileJob(uint32_t job, const std::string& hash) {
    LayerFileJob& j = _impl->layerJobs[job];
    j.state = hash.empty() ? LayerFileJob::State::Failed : LayerFileJob::State::Done;
    j.hash  = hash;
}

uint32_t CanvasRegistry::WriteLayerFile(std::vector<uint8_t> png) {
    if (!_impl) return 0;
    const uint32_t id = _impl->nextLayerJob++;
    auto work = [png = std::move(png), folder = _impl->layerFiles]() -> std::string {
        return WriteLayerPng(*folder, png);
    };
    if (!_impl->taskQueue) {
        LandLayerFileJob(id, work());
        return id;
    }
    _impl->layerJobs[id].state = LayerFileJob::State::Running;
    _impl->taskQueue->Submit<std::string>(std::move(work), [this, id](std::string hash) {
        LandLayerFileJob(id, hash);
    }, nullptr, "layer-file-write");
    return id;
}

uint32_t CanvasRegistry::WriteLayerFileFromTexture(const std::string& textureId) {
    if (!_impl || !_impl->taskQueue || !_impl->textureRegistry) return 0;
    const uint64_t ticket = _impl->textureRegistry->BeginReadback(textureId);
    if (!ticket) return 0;
    const uint32_t id = _impl->nextLayerJob++;
    _impl->layerJobs[id].state = LayerFileJob::State::Running;
    _impl->layerReadbacks.push_back({id, ticket});
    _impl->layerReadbacksStarted++;
    return id;
}

uint32_t CanvasRegistry::EncodePngFromTexture(const std::string& textureId) {
    if (!_impl || !_impl->taskQueue || !_impl->textureRegistry) return 0;
    const uint64_t ticket = _impl->textureRegistry->BeginReadback(textureId);
    if (!ticket) return 0;
    const uint32_t id = _impl->nextPngJob++;
    _impl->pngJobs[id].state = PngJob::State::Running;
    _impl->layerReadbacks.push_back({id, ticket, /*png*/ true});
    _impl->layerReadbacksStarted++;
    return id;
}

void CanvasRegistry::LandPngJob(uint32_t job) {
    if (!_impl) return;
    const auto found = _impl->pngSlots.find(job);
    if (found == _impl->pngSlots.end()) return;   // WaitPngResult took it
    std::shared_ptr<Impl::PngSlot> slot = found->second;
    _impl->pngSlots.erase(found);
    std::lock_guard<std::mutex> lock(slot->m);
    PngJob& j = _impl->pngJobs[job];
    j.state = slot->png.empty() ? PngJob::State::Failed : PngJob::State::Done;
    j.png = std::move(slot->png);
}

CanvasRegistry::PngJob CanvasRegistry::WaitPngResult(uint32_t id, int timeoutMs) {
    if (!_impl) return {};
    const auto job = _impl->pngJobs.find(id);
    if (job == _impl->pngJobs.end()) return {};
    if (job->second.state == PngJob::State::Running) {
        CollectLayerReadbacks(true);
        const auto found = _impl->pngSlots.find(id);
        if (found != _impl->pngSlots.end()) {
            std::shared_ptr<Impl::PngSlot> slot = found->second;
            std::unique_lock<std::mutex> lock(slot->m);
            if (!slot->cv.wait_for(lock, std::chrono::milliseconds(timeoutMs), [&] { return slot->done; })) {
                return {PngJob::State::Running, {}};
            }
            _impl->pngSlots.erase(found);
            PngJob& j = _impl->pngJobs[id];
            j.state = slot->png.empty() ? PngJob::State::Failed : PngJob::State::Done;
            j.png = std::move(slot->png);
        }
    }
    return TakePngResult(id);
}

CanvasRegistry::PngJob CanvasRegistry::TakePngResult(uint32_t id) {
    if (!_impl) return {};
    const auto found = _impl->pngJobs.find(id);
    if (found == _impl->pngJobs.end()) return {};
    if (found->second.state == PngJob::State::Running) return {PngJob::State::Running, {}};
    PngJob job = std::move(found->second);
    _impl->pngJobs.erase(found);
    return job;
}

void CanvasRegistry::TickLayerFileReadbacks() {
    CollectLayerReadbacks(false);
}

void CanvasRegistry::CollectLayerReadbacks(bool waitForPng) {
    if (!_impl || _impl->layerReadbacks.empty() || !_impl->textureRegistry) return;
    auto& pending = _impl->layerReadbacks;
    for (size_t i = 0; i < pending.size();) {
        IRenderer::ReadbackView view;
        const IRenderer::ReadbackState st = waitForPng && pending[i].png
            ? _impl->textureRegistry->WaitReadback(pending[i].ticket, view)
            : _impl->textureRegistry->PollReadback(pending[i].ticket, view);
        if (st == IRenderer::ReadbackState::Pending) { i++; continue; }
        const uint32_t job = pending[i].job;
        const bool png = pending[i].png;
        pending.erase(pending.begin() + static_cast<std::ptrdiff_t>(i));
        if (st != IRenderer::ReadbackState::Ready || !view.data || !_impl->taskQueue) {
            if (png) _impl->pngJobs[job].state = PngJob::State::Failed;
            else LandLayerFileJob(job, "");
            continue;
        }
        // The view owns its staging memory, readable from the worker; the
        // bytes it holds are ReadTextureData's, so the PNG is
        // gpu.encodeTextureToPng's.
        auto encode = [view]() -> std::vector<uint8_t> {
            const bool packed = view.format == IRenderer::ReadbackFormat::RGBA8
                && view.rowBytes == static_cast<size_t>(view.width) * 4;
            std::vector<uint8_t> tmp;
            if (!packed) {
                tmp.resize(static_cast<size_t>(view.width) * static_cast<size_t>(view.height) * 4);
                TextureRegistry::CopyReadbackToRGBA(view, tmp.data());
            }
            return EncodeRGBAToPng(packed ? view.data : tmp.data(), view.width, view.height);
        };
        if (png) {
            auto slot = std::make_shared<Impl::PngSlot>();
            _impl->pngSlots[job] = slot;
            auto work = [encode, slot]() -> bool {
                std::vector<uint8_t> bytes = encode();
                {
                    std::lock_guard<std::mutex> lock(slot->m);
                    slot->png = std::move(bytes);
                    slot->done = true;
                }
                slot->cv.notify_all();
                return true;
            };
            _impl->taskQueue->Submit<bool>(std::move(work), [this, job](bool) { LandPngJob(job); },
                                           nullptr, "png-encode");
            continue;
        }
        auto work = [encode, folder = _impl->layerFiles]() -> std::string {
            return WriteLayerPng(*folder, encode());
        };
        _impl->taskQueue->Submit<std::string>(std::move(work), [this, job](std::string hash) {
            LandLayerFileJob(job, hash);
        }, nullptr, "layer-file-encode");
    }
}

uint64_t CanvasRegistry::LayerFileReadbacks() const {
    return _impl ? _impl->layerReadbacksStarted : 0;
}

CanvasRegistry::LayerFileJob CanvasRegistry::TakeLayerFileResult(uint32_t id) {
    if (!_impl) return {};
    const auto found = _impl->layerJobs.find(id);
    if (found == _impl->layerJobs.end()) return {};
    LayerFileJob job = found->second;
    if (job.state != LayerFileJob::State::Running) _impl->layerJobs.erase(found);
    return job;
}

void CanvasRegistry::NoteArchiveLayerFiles(const std::string& archivePath, std::vector<std::string> hashes) {
    if (!_impl || archivePath.empty()) return;
    _impl->archiveLayerFiles[archivePath] = std::move(hashes);
}

std::vector<std::pair<std::string, std::vector<std::string>>> CanvasRegistry::ArchiveLayerFiles() const {
    std::vector<std::pair<std::string, std::vector<std::string>>> out;
    if (!_impl) return out;
    out.assign(_impl->archiveLayerFiles.begin(), _impl->archiveLayerFiles.end());
    return out;
}

size_t CanvasRegistry::SweepLayerFiles(const std::vector<std::string>& keep) {
    if (!_impl) return 0;
    std::unordered_set<std::string> pinned(keep.begin(), keep.end());
    for (auto it = _impl->archiveLayerFiles.begin(); it != _impl->archiveLayerFiles.end();) {
        if (!GetFileSystem().Exists(it->first)) {
            it = _impl->archiveLayerFiles.erase(it);
            continue;
        }
        pinned.insert(it->second.begin(), it->second.end());
        ++it;
    }
    ContentFolder& folder = *_impl->layerFiles;
    size_t deleted = 0;
    for (const std::string& hash : folder.List()) {
        if (pinned.count(hash)) continue;
        if (folder.Delete(hash)) deleted++;
        if (deleted == 1) CrashKillPointForTests("layer-file-swept");
    }
    return deleted;
}

ContentFolder& CanvasRegistry::LayerFiles() {
    return *_impl->layerFiles;
}

CanvasRegistry::RefImport CanvasRegistry::ImportTimelapseManifests(BlobStore& store, const std::string& folder) {
    RefImport result;
    if (!_impl) return result;
    for (const AssetMeta& meta : store.ListAssets()) {
        if (meta.type != "timelapseRef") continue;
        const std::optional<std::string> ref = store.ReadAssetText(meta.id);
        const std::string hash = ref ? *ref : std::string();
        std::vector<uint8_t> bytes;
        if (_impl->segmentFolder->ReadManifestIn(folder, hash, bytes)
            && store.WriteAssetHashed(meta.id, "timelapse", bytes, hash)) {
            result.converted++;
            continue;
        }
        fprintf(stderr, "[timelapse] %s: manifest %s missing or damaged in %s; the recording is lost\n",
                meta.id.c_str(), hash.c_str(), folder.c_str());
        store.DeleteAsset(meta.id);
        result.missing++;
    }
    return result;
}

bool CanvasRegistry::NameTimelapseManifest(BlobStore& store, const std::string& assetId, const std::string& hash) {
    if (!_impl || assetId.empty() || !_impl->segmentFolder->HasManifestInCurrent(hash)) return false;
    if (!store.WriteAssetText(assetId, "timelapseRef", hash)) return false;
    // The archive's manifest, by name, uncommitted (golden --crash C).
    TimelapseSegments::KillPointForTests("manifest-written");
    return true;
}

CanvasRegistry::RefImport CanvasRegistry::ImportLayerFiles(BlobStore& store, const std::string& folder) {
    RefImport result;
    if (!_impl) return result;
    for (const AssetMeta& meta : store.ListAssets()) {
        if (meta.type != "canvasDataRef") continue;
        const std::optional<std::string> ref = store.ReadAssetText(meta.id);
        const std::string hash = ref ? *ref : std::string();
        std::vector<uint8_t> bytes;
        if (ContentFolder::IsHash(hash) && _impl->layerFiles->ReadIn(folder, hash, bytes)
            && Sha256::Compute(bytes) == hash && store.WriteAsset(meta.id, "canvasData", bytes)) {
            result.converted++;
            continue;
        }
        fprintf(stderr, "[layer-files] %s: layer file %s missing or damaged in %s; the layer opens empty\n",
                meta.id.c_str(), hash.c_str(), folder.c_str());
        store.DeleteAsset(meta.id);
        result.missing++;
    }
    return result;
}

bool CanvasRegistry::ImportLayerFileAsset(BlobStore& store, const std::string& assetId, const std::string& hash) {
    if (!_impl || assetId.empty() || !ContentFolder::IsHash(hash)) return false;
    std::vector<uint8_t> bytes;
    if (!_impl->layerFiles->Read(hash, bytes) || bytes.empty()) return false;
    // A person's save reads its first layer file once its wait for them has
    // ended, before it writes into the document (golden --crash H).
    CrashKillPointForTests("save-layer-file-read");
    return store.WriteAssetHashed(assetId, "canvasData", bytes, hash);
}

TimelapseSegments& CanvasRegistry::TimelapseSegmentFolder() {
    return *_impl->segmentFolder;
}

bool CanvasRegistry::AliasSamePicture(BlobStore& store, const std::string& id, const std::string& fromId) {
    if (!_impl || !_impl->textureRegistry) return false;
    const std::optional<AssetMeta> layer = store.GetAsset(id);
    const std::optional<AssetMeta> source = store.GetAsset(fromId);
    if (!layer || !source) return false;
    if (layer->hash == source->hash) return true;
    const std::optional<std::vector<uint8_t>> a = store.ReadAsset(id);
    const std::optional<std::vector<uint8_t>> b = store.ReadAsset(fromId);
    if (!a || !b) return false;
    const DecodedImage pa = _impl->textureRegistry->DecodeImageFromData(a->data(), a->size());
    const DecodedImage pb = _impl->textureRegistry->DecodeImageFromData(b->data(), b->size());
    if (!pa.valid() || pa.width != pb.width || pa.height != pb.height || pa.pixels.size() != pb.pixels.size()) {
        return false;
    }
    if (std::memcmp(pa.pixels.data(), pb.pixels.data(), pa.pixels.size()) != 0) return false;
    return store.AliasAsset(id, layer->type, fromId);
}

int CanvasRegistry::ReferenceStoredTimelapseSources(BlobStore& store, const std::string& nodeId,
                                                    const std::vector<std::string>& sourceAssetIds) {
    if (!_impl || !_impl->textureRegistry) return 0;
    return CanvasRecorder::ReferenceStoredSources(*_impl->textureRegistry, _impl->segmentFolder, store, nodeId,
                                                  sourceAssetIds);
}

std::shared_ptr<const std::vector<uint8_t>> CanvasRegistry::CopiedTimelapseManifest(
    const std::string& docPath, const std::string& nodeId, const std::string& manifestHash) const {
    if (!_impl) return nullptr;
    const auto found = _impl->copiedManifests.find(docPath + '\n' + nodeId);
    if (found == _impl->copiedManifests.end() || found->second.hash != manifestHash) return nullptr;
    return found->second.bytes;
}

void CanvasRegistry::ResetTimelapseSegmentCopies() {
    if (!_impl) return;
    _impl->segmentCopies.clear();
    _impl->copiedManifests.clear();
    // A copy still running lands for its waiters only.
    _impl->runningCopies.clear();
}

bool CanvasRegistry::HasPendingFrameWork() const {
    if (!_impl) return false;
    for (const auto& kv : _impl->canvases) {
        if (!kv.second) continue;
        // A capture anywhere on its way into the log (#766): queued crops,
        // including large patches held by the stroke gate, readbacks and
        // encodes in flight. Its readbacks are polled, so frames must keep
        // coming while it is true.
        if (kv.second->IsStrokeInProgress() || kv.second->HasPendingTimelapseWork()) return true;
    }
    // The autosave's layer readbacks, polled per Update (TickLayerFileReadbacks).
    if (!_impl->layerReadbacks.empty()) return true;
    // Not a parked recording's segment copy (#766 P2-5): its completion push
    // wakes the loop, and Service() lands it without a frame.
    return _impl->history && _impl->history->WantsStep();
}

bool CanvasRegistry::DrainHistoryTiers() {
    if (!_impl || !_impl->history) return false;
    for (auto& kv : _impl->canvases) {
        if (kv.second && kv.second->IsStrokeInProgress()) return false;
    }
    return _impl->history->DrainStep();
}

void CanvasRegistry::SettleHistory() {
    if (_impl && _impl->history) _impl->history->Settle();
}

HistoryStore& CanvasRegistry::History() {
    return *_impl->history;
}

void CanvasRegistry::TickTimelapseDabCaptures() {
    if (!_impl) return;
    // #554 Phase C: per-frame dab-capture tick. Each canvas gates itself
    // (stroke in flight + recording + dab capture armed + dirty union
    // non-empty), so this is a cheap walk in the common case.
    for (auto& kv : _impl->canvases) {
        if (kv.second) kv.second->TickTimelapseDabCapture();
    }
}

// Cross-canvas pixel operations (N5)
//
// These methods wrap the GPU primitive AND push history on every
// canvas the op touches. JS callers that did raw `gpu.blitTextureAffine`
// + manual undo-tracking can collapse to a single native call.

bool CanvasRegistry::ClonePixels(const CanvasId& srcCanvasId, const LayerId& srcLayerId,
                                  const CanvasId& dstCanvasId, const LayerId& dstLayerId,
                                  bool pushHistory) {
    if (!_impl || !_impl->textureRegistry) return false;
    Canvas* src = Get(srcCanvasId);
    Canvas* dst = Get(dstCanvasId);
    if (!src || !dst) return false;
    if (src->IsStrokeInProgress() || dst->IsStrokeInProgress()) return false;

    const std::string srcTex = src->LayerTextureId(srcLayerId);
    const std::string dstTex = dst->LayerTextureId(dstLayerId);
    if (srcTex.empty() || dstTex.empty()) return false;
    if (src->Width() != dst->Width() || src->Height() != dst->Height()) {
        // Full-layer clone requires matching dimensions.
        return false;
    }

    // Timelapse Base (#461): pre-mutation state, before the clone lands.
    // Captured even for history-free writes — the timelapse wants the
    // true pre-mutation pixels regardless of undo bookkeeping.
    dst->EnsureTimelapseBase();

    // Snapshot the destination (the only side we mutate) before the
    // op so undo can restore it. History-free mode skips the snapshot
    // entirely: no entry will reference it, and the copy would clear
    // the destination's redo stack for nothing (the lasso-float
    // cancel-restore bug — a transient write must not eat redo land).
    std::string snapshot;
    if (pushHistory) {
        snapshot = _impl->textureRegistry->CopyTexture(dstTex);
        if (snapshot.empty()) return false;
    }

    // GPU op: clear dst, blit src onto dst.
    _impl->textureRegistry->ClearTexture(dstTex, 0, 0, 0, 0);
    _impl->textureRegistry->BlitTexture(
        dstTex, srcTex,
        0, 0, 0, 0,
        static_cast<int>(src->Width()),
        static_cast<int>(src->Height()),
        /* blendMode */ 0, /* opacity */ 1.0f
    );
    // Destination layer pixels changed — its composite cache is stale.
    dst->MarkCompositeDirty();

    if (pushHistory) {
        dst->PushPaintHistoryEntry(
            dstLayerId, std::move(snapshot),
            0, 0,
            static_cast<int32_t>(dst->Width()),
            static_cast<int32_t>(dst->Height())
        );
    } else {
        // The pixels changed even without an undo record, so the #493
        // bake-staleness revision MUST still move — a stale revision
        // lets the autosave bake cache the mid-gesture pixels under the
        // pre-gesture key and every later save serves them (on-disk
        // corruption from a cancelled lasso float). The timelapse
        // mutation hook stays history-gated on purpose: the recording
        // captures committed states, and the transient cut/restore pair
        // nets to zero.
        dst->BumpLayerContentRevision(dstLayerId);
    }
    return true;
}

} // namespace magerie
