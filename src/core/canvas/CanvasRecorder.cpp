#include "canvas/CanvasRecorder.h"
#include "canvas/CanvasRecorderInternal.h"

#include "canvas/CanvasTextureOps.h"
#include "canvas/TimelapseSegments.h"
#include "fs/FileSystem.h"
#include "renderer/PngEncoder.h"
#include "renderer/TextureRegistry.h"
#include "storage/BlobStore.h"
#include "storage/Sha256.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <optional>
#include <thread>
#include <utility>
#include <variant>

namespace magerie {

// The switches and counters the mirror (CanvasRecorderMirror.cpp) shares.
namespace recorder {
std::atomic<bool>     g_maskedPatches{true};
std::atomic<bool>     g_mirrorOffMain{true};
std::atomic<uint64_t> g_mainTileHashes{0};
std::atomic<uint64_t> g_refusedTileSeeds{0};
std::atomic<uint64_t> g_tileCopies{0};
std::atomic<uint64_t> g_tileCopyBytes{0};
std::atomic<uint64_t> g_mainMirrorWrites{0};
std::atomic<uint64_t> g_mainMirrorBytes{0};
} // namespace recorder

using namespace recorder;

// A picture offered as a recording's possible first frame (store-once), and
// the read that brings its file into the segment folder. Whoever needs the
// file first reads it: the offer's own task, or an encode that got there
// before it. A caller that finds the read running waits for it, and the
// reader is running, never queued, so the wait always ends.
struct TimelapseSourcePicture {
    std::string hash;
    std::string docPath;    // "" = the file is in the folder already
    std::string assetId;
    enum class State { Idle, Reading, Ready, Failed };

    explicit TimelapseSourcePicture(std::string h, std::string path = {}, std::string id = {})
        : hash(std::move(h)), docPath(std::move(path)), assetId(std::move(id)),
          _state(docPath.empty() ? State::Ready : State::Idle) {}

    // True once the file is in `folder`. Reads the document on the calling
    // thread the first time: a worker, except at a compacting save.
    bool Ensure(TimelapseSegments& folder) {
        {
            std::unique_lock<std::mutex> lock(_m);
            _cv.wait(lock, [&] { return _state != State::Reading; });
            if (_state != State::Idle) return _state == State::Ready;
            _state = State::Reading;
        }
        bool ok = folder.HasInCurrent(hash);
        if (!ok) {
            // Immutable, as the segment copy opens it: only bytes that hash
            // to the name the document gave go in.
            std::unique_ptr<BlobStore> store = BlobStore::OpenReadOnly(docPath);
            const std::optional<std::vector<uint8_t>> bytes = store ? store->ReadAsset(assetId) : std::nullopt;
            ok = bytes && Sha256::Compute(*bytes) == hash && folder.WriteNamed(hash, *bytes);
        }
        {
            std::lock_guard<std::mutex> lock(_m);
            _state = ok ? State::Ready : State::Failed;
        }
        _cv.notify_all();
        return ok;
    }

private:
    std::mutex _m;
    std::condition_variable _cv;
    State _state;
};

namespace {

// #492 item 2 scoping: env-gated split of MaterializeCapture's cost into
// readback vs encode. Set MAGERIE_ENCODE_DIAG=1 to print one line per
// materialized patch. Off by default (one getenv at first use).
bool EncodeDiagEnabled() {
    static const bool on = [] {
        const char* v = std::getenv("MAGERIE_ENCODE_DIAG");
        return v && v[0] && v[0] != '0';
    }();
    return on;
}

// Fault injection for the capture-failure recovery path (#534), which is
// otherwise unreachable from a test: MAGERIE_TIMELAPSE_FAIL_NTH=N makes
// every Nth CaptureEvent fail as if the crop allocation had. Off by
// default (one getenv at first use), same convention as MAGERIE_ENCODE_DIAG.
int CaptureFailEveryNth() {
    static const int n = [] {
        const char* v = std::getenv("MAGERIE_TIMELAPSE_FAIL_NTH");
        return v && v[0] ? std::atoi(v) : 0;
    }();
    return n;
}

// Async readback (#766) switches and counters, process-wide (test hooks).
std::atomic<bool>     g_asyncReadback{true};
std::atomic<bool>     g_lastFrameHashes{true};
std::atomic<int>      g_failReadbacks{0};
std::atomic<uint64_t> g_syncReadbacks{0};
std::atomic<uint64_t> g_asyncReadbacks{0};
std::atomic<uint64_t> g_failedReadbacks{0};
std::atomic<uint64_t> g_waitedReadbacks{0};
std::atomic<uint64_t> g_ceilingWaits{0};
std::atomic<uint64_t> g_ceilingSheds{0};
std::atomic<uint64_t> g_peakCaptureBytes{0};
std::atomic<uint64_t> g_inlineEncodes{0};
// Capture memory ceiling (#766 burst): 256 MB holds about four whole-canvas
// patches at 4096^2 in flight. 0 = the default.
constexpr size_t kDefaultCaptureCeiling = size_t(256) << 20;
std::atomic<size_t>   g_captureCeiling{0};

// The patch as tightly packed RGBA8: a synchronous read as is, a Ready view
// in place when it already is (RGBA8, no row padding), else repacked into
// `tmp`. Any thread.
const uint8_t* PackedRGBA(const std::vector<uint8_t>& rgba, const IRenderer::ReadbackView& view,
                          int w, int h, std::vector<uint8_t>& tmp) {
    if (!view.data) return rgba.empty() ? nullptr : rgba.data();
    if (view.format == IRenderer::ReadbackFormat::RGBA8
        && view.rowBytes == static_cast<size_t>(w) * 4) {
        return view.data;
    }
    tmp.resize(PatchBytes(w, h));
    TextureRegistry::CopyReadbackToRGBA(view, tmp.data());
    return tmp.data();
}

// The masked payload of `after` over `under` (both w x h packed RGBA8):
// u32 patch PNG length, the changed pixels' PNG (transparent elsewhere), the
// mask's PNG (EncodeMaskToPng). Empty, for the whole patch, when an encode
// failed. `changedOut`: how many pixels changed. Any thread.
std::vector<uint8_t> EncodeMaskedPatch(const uint8_t* after, const uint8_t* under, int w, int h,
                                       size_t& changedOut) {
    const size_t n = static_cast<size_t>(w) * static_cast<size_t>(h);
    std::vector<uint8_t> patch(n * 4, 0);
    std::vector<uint8_t> mask(n, 0);
    size_t changed = 0;
    for (size_t p = 0; p < n; p++) {
        if (std::memcmp(after + p * 4, under + p * 4, 4) == 0) continue;
        std::memcpy(patch.data() + p * 4, after + p * 4, 4);
        mask[p] = 1;
        changed++;
    }
    changedOut = changed;
    const std::vector<uint8_t> patchPng = EncodeRGBAToPng(patch.data(), w, h);
    std::vector<uint8_t>().swap(patch);
    const std::vector<uint8_t> maskPng = EncodeMaskToPng(mask.data(), w, h);
    if (patchPng.empty() || maskPng.empty() || patchPng.size() > UINT32_MAX) return {};
    std::vector<uint8_t> out;
    out.reserve(4 + patchPng.size() + maskPng.size());
    const uint32_t len = static_cast<uint32_t>(patchPng.size());
    for (int k = 0; k < 4; k++) out.push_back(static_cast<uint8_t>(len >> (8 * k)));
    out.insert(out.end(), patchPng.begin(), patchPng.end());
    out.insert(out.end(), maskPng.begin(), maskPng.end());
    return out;
}

// The source picture (CanvasRecorder::AddSourcePicture) whose decode is
// exactly `rgba`, w x h, or "" with none. A source's file is read and
// decoded here, on the calling thread (an encode worker): a whole-canvas
// capture is rare (the first frame, a layer op), so nothing is cached. An
// offered picture still on its way is waited for here (Ensure).
std::string MatchSourcePicture(const std::vector<std::shared_ptr<TimelapseSourcePicture>>& sources,
                               TimelapseSegments& folder, const TextureRegistry& registry,
                               const uint8_t* rgba, int w, int h, uint32_t& outLength) {
    std::vector<uint8_t> file;
    for (const std::shared_ptr<TimelapseSourcePicture>& source : sources) {
        const std::string& hash = source->hash;
        if (!source->Ensure(folder) || !folder.Read(hash, file) || file.size() > UINT32_MAX) continue;
        const DecodedImage img = registry.DecodeImageFromData(file.data(), file.size());
        if (img.width != w || img.height != h || img.pixels.size() != PatchBytes(w, h)) continue;
        if (std::memcmp(img.pixels.data(), rgba, img.pixels.size()) != 0) continue;
        outLength = static_cast<uint32_t>(file.size());
        return hash;
    }
    return {};
}

double NowMs() {
    using namespace std::chrono;
    return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

// Serialization formats (little-endian). Load takes every one of them.
//
// v1/v2, the single blob (read only: documents from before segments):
//   header: magic 'TLRC' (u32), version (u32), flags (u32, bit0 = stale),
//           eventCount (u32)
//   event:  kind (u8), encoding (u8), reserved (u16),
//           x (i32), y (i32), w (i32), h (i32),
//           canvasW (u32), canvasH (u32),
//           timeMs (u32, v2 only — #554),
//           byteLen (u32), bytes...
// v1 has no timeMs field; its events load with time 0 = "no timing data".
//
// v4 is the MANIFEST of a segmented log (#766 P1-4), what SaveTo writes, and
// what Serialize writes with every payload inline and no segment:
//   header:  magic, version (u32) = 4, flags (u32), eventCount (u32),
//            segmentCount (u32), lastFrame (64 bytes, reserved: zeros)
//   segment: hash (64 ASCII hex bytes), byteLen (u32)
//   event:   kind (u8), encoding (u8), reserved (u16), x, y, w, h (i32),
//            canvasW, canvasH, timeMs (u32), segment (i32, -1 = inline),
//            offset (u32), length (u32), then `length` bytes when inline
// Sealed events point into their segment's bytes, which live elsewhere (a
// document's tlseg-* assets, or the segment folder); the tail is inline.
// v3 (read only) is v4 without lastFrame. The version went up for masked
// patches (encoding 2): a build that reads v3 only took the byte for a png
// flag and would paint a masked patch as a whole one, so it must refuse.
constexpr uint32_t kMagic   = 0x434C5254;  // 'TLRC' in LE byte order
constexpr uint32_t kManifestVersionV3 = 3;
constexpr uint32_t kManifestVersion = 4;
// Fixed bytes per serialized event record, excluding the patch payload.
// Bounds a plausibility check on the file-controlled event count.
constexpr size_t kEventHeaderBytesV1 = 32;
constexpr size_t kEventHeaderBytesV2 = 36;
constexpr size_t kEventHeaderBytesV3 = 44;
constexpr size_t kSegmentRecordBytes = 68;
constexpr size_t kHashChars = 64;

bool IsManifestVersion(uint32_t version) {
    return version == kManifestVersionV3 || version == kManifestVersion;
}

struct Writer {
    std::vector<uint8_t> out;
    void U8(uint8_t v)   { out.push_back(v); }
    void U16(uint16_t v) { out.push_back(v & 0xff); out.push_back((v >> 8) & 0xff); }
    void U32(uint32_t v) {
        out.push_back(v & 0xff); out.push_back((v >> 8) & 0xff);
        out.push_back((v >> 16) & 0xff); out.push_back((v >> 24) & 0xff);
    }
    void I32(int32_t v)  { U32(static_cast<uint32_t>(v)); }
    void Bytes(const std::vector<uint8_t>& b) { out.insert(out.end(), b.begin(), b.end()); }
};

struct Reader {
    const uint8_t* p;
    size_t remaining;
    bool ok = true;
    uint8_t U8()   { if (remaining < 1) { ok = false; return 0; } remaining -= 1; return *p++; }
    uint16_t U16() { if (remaining < 2) { ok = false; return 0; } uint16_t v = p[0] | (p[1] << 8); p += 2; remaining -= 2; return v; }
    uint32_t U32() {
        if (remaining < 4) { ok = false; return 0; }
        uint32_t v = static_cast<uint32_t>(p[0]) | (static_cast<uint32_t>(p[1]) << 8)
                   | (static_cast<uint32_t>(p[2]) << 16) | (static_cast<uint32_t>(p[3]) << 24);
        p += 4; remaining -= 4; return v;
    }
    int32_t I32() { return static_cast<int32_t>(U32()); }
    bool Bytes(std::vector<uint8_t>& outBytes, size_t n) {
        if (remaining < n) { ok = false; return false; }
        outBytes.assign(p, p + n);
        p += n; remaining -= n;
        return true;
    }
    bool Skip(size_t n) {
        if (remaining < n) { ok = false; return false; }
        p += n; remaining -= n;
        return true;
    }
};

// A masked payload's two PNGs: u32 patch length, the patch, then the mask.
// False unless both are there.
bool SplitMaskedPayload(const uint8_t* data, size_t size,
                        const uint8_t*& patch, size_t& patchSize,
                        const uint8_t*& mask, size_t& maskSize) {
    Reader r{data, size};
    const uint32_t n = r.U32();
    if (!r.ok || n == 0 || n >= r.remaining) return false;
    patch = r.p;
    patchSize = n;
    mask = r.p + n;
    maskSize = r.remaining - n;
    return true;
}

} // namespace

CanvasRecorder::CanvasRecorder(TextureRegistry* registry, TaskQueue* taskQueue,
                               std::shared_ptr<TimelapseSegments> segmentFolder)
    : _registry(registry), _taskQueue(taskQueue),
      // Shared() lives for the process: a non-owning pointer to it.
      _segmentFolder(segmentFolder ? std::move(segmentFolder)
                                   : std::shared_ptr<TimelapseSegments>(std::shared_ptr<TimelapseSegments>{}, &TimelapseSegments::Shared())),
      _timeOrigin(NowMs()) {}

CanvasRecorder::~CanvasRecorder() {
    // Teardown with captures still on their way (#766): drop them with a
    // line, never wait (a readback on the GPU or an encode on the worker
    // could hold quit). A saved log was flushed by the save itself.
    if (!_pending.empty() || !_encoding.empty()) {
        fprintf(stderr, "[CanvasRecorder] teardown dropped %zu queued capture(s) and %zu encode(s)\n",
                _pending.size(), _encoding.size());
    }
    // The queued completion captures `this`; cancelling makes TaskQueue skip
    // it. The worker itself only touches the shared_ptr slot (and the
    // readback lease, which keeps its staging memory alive), so it is safe
    // to let it finish on its own after we are gone.
    CancelEncodes();
    CancelSegmentWrites();
    ReleasePending();
    ReleaseScratch();
}

void CanvasRecorder::SetTaskQueue(TaskQueue* taskQueue) {
    if (_taskQueue == taskQueue) return;
    // The encodes in flight run on the OLD queue, which is still alive here
    // (callers swap before destroying it): land them rather than lose them
    // (#766: a cancel at shutdown would drop that event).
    WaitAllEncodes();
    // Same for segment writes: their completions would never run. The
    // bytes stay in RAM (`pending`) and are rewritten on the new queue.
    CancelSegmentWrites();
    _taskQueue = taskQueue;
    for (size_t i = 0; i < _segments.size(); i++) {
        if (_segments[i].pending && _segments[i].hash.empty() && !_segments[i].failed) WriteSegment(i);
    }
}

void CanvasRecorder::ReleaseScratch() {
    if (_registry && !_scratchId.empty()) {
        _registry->ReleaseTexture(_scratchId);
    }
    _scratchId.clear();
    _scratchW = _scratchH = 0;
    _cursor = SIZE_MAX;
    ReleaseReadCache();
}

void CanvasRecorder::ReleaseReadCache() const {
    _readCacheHash.clear();
    std::vector<uint8_t>().swap(_readCache);
}

// Segments (#766 P1-4)

void CanvasRecorder::SealIfFull() {
    if (_tailBytes >= TimelapseSegments::SegmentBytes()) SealTail();
}

size_t CanvasRecorder::SealForBackup() {
    if (_tailBytes >= TimelapseSegments::SegmentBytes() / 32) SealTail();
    return SegmentWritesInFlight();
}

size_t CanvasRecorder::SegmentWritesInFlight() {
    LandFinishedSegmentWrites();
    size_t writing = 0;
    for (const Segment& seg : _segments) if (seg.slot) writing++;
    return writing;
}

void CanvasRecorder::SealTail() {
    // Resuming: the parked log, tail and all, goes ahead of these events.
    if (IsResuming()) return;
    SealRange(_tailStart, _events.size());
}

void CanvasRecorder::SealRange(size_t begin, size_t end) {
    if (begin != _tailStart || end <= begin || end > _events.size()) return;
    size_t total = 0;
    for (size_t i = begin; i < end; i++) total += _events[i].bytes.size();
    if (total > UINT32_MAX) return;   // unreachable at the seal threshold
    auto buf = std::make_shared<std::vector<uint8_t>>();
    buf->reserve(total);
    const int32_t index = static_cast<int32_t>(_segments.size());
    for (size_t i = begin; i < end; i++) {
        Event& e = _events[i];
        e.segment = index;
        e.offset  = static_cast<uint32_t>(buf->size());
        e.length  = static_cast<uint32_t>(e.bytes.size());
        buf->insert(buf->end(), e.bytes.begin(), e.bytes.end());
        std::vector<uint8_t>().swap(e.bytes);   // release, not just clear
        _tailBytes -= e.length;
    }
    Segment seg;
    seg.bytes = static_cast<uint32_t>(total);
    seg.pending = std::move(buf);
    _segments.push_back(std::move(seg));
    _tailStart = end;
    WriteSegment(static_cast<size_t>(index));
}

void CanvasRecorder::WriteSegment(size_t index) {
    Segment& seg = _segments[index];
    if (!seg.pending || !seg.hash.empty()) return;
    if (!_taskQueue) {
        OnSegmentWritten(index, _segmentFolder->Write(*seg.pending));
        return;
    }
    // Hashing and writing a segment is tens of ms: never on the main
    // thread. The worker only reads the immutable buffer it shares, and
    // posts its result to the slot as well as to the completion.
    seg.cancel = MakeCancelToken();
    seg.slot = std::make_shared<SegmentWriteSlot>();
    std::shared_ptr<const std::vector<uint8_t>> data = seg.pending;
    std::shared_ptr<SegmentWriteSlot> slot = seg.slot;
    std::shared_ptr<TimelapseSegments> folder = _segmentFolder;
    _taskQueue->Submit<std::string>(
        [data, slot, folder]() -> std::string {
            std::string hash = folder->Write(*data);
            {
                std::lock_guard<std::mutex> lock(slot->m);
                slot->hash = hash;
                slot->done = true;
            }
            slot->cv.notify_all();
            return hash;
        },
        [this, index](std::string hash) { OnSegmentWritten(index, hash); },
        seg.cancel,
        "timelapse-segment-write");
}

void CanvasRecorder::OnSegmentWritten(size_t index, const std::string& hash) {
    if (index >= _segments.size()) return;
    Segment& seg = _segments[index];
    seg.slot.reset();
    seg.cancel.reset();
    if (hash.empty()) {
        // Disk full or folder gone: keep the bytes in RAM rather than lose
        // the recording. Say so once per segment.
        if (!seg.failed) {
            fprintf(stderr, "[CanvasRecorder] segment %zu (%u bytes) not written; kept in memory\n",
                    index, seg.bytes);
        }
        seg.failed = true;
        return;
    }
    seg.hash = hash;
    seg.failed = false;
    seg.pending.reset();
}

void CanvasRecorder::CancelSegmentWrites() {
    for (auto& seg : _segments) {
        if (seg.cancel) seg.cancel->store(true);
        seg.cancel.reset();
        seg.slot.reset();
    }
}

void CanvasRecorder::LandFinishedSegmentWrites() {
    for (size_t i = 0; i < _segments.size(); i++) {
        Segment& seg = _segments[i];
        if (!seg.pending || !seg.hash.empty() || !seg.slot) continue;
        std::string hash;
        {
            std::lock_guard<std::mutex> lock(seg.slot->m);
            if (!seg.slot->done) continue;
            hash = seg.slot->hash;
        }
        if (seg.cancel) seg.cancel->store(true);   // the queued completion has nothing left to do
        seg.cancel.reset();
        OnSegmentWritten(i, hash);
    }
}

void CanvasRecorder::FinishSegmentWrites() {
    for (size_t i = 0; i < _segments.size(); i++) {
        Segment& seg = _segments[i];
        if (!seg.pending || !seg.hash.empty()) continue;
        // A worker write is queued or running: wait for its result rather
        // than hash the bytes again, and land it here (the queued
        // completion is skipped). Otherwise (no queue, or a failed write
        // being retried) write inline.
        std::string hash;
        if (std::shared_ptr<SegmentWriteSlot> slot = seg.slot) {
            {
                std::unique_lock<std::mutex> lock(slot->m);
                slot->cv.wait(lock, [&] { return slot->done; });
                hash = slot->hash;
            }
        } else {
            hash = _segmentFolder->Write(*seg.pending);
        }
        if (seg.cancel) seg.cancel->store(true);
        seg.cancel.reset();
        OnSegmentWritten(i, hash);
    }
}

size_t CanvasRecorder::WrittenSegmentCount() const {
    size_t n = 0;
    for (const auto& seg : _segments) if (!seg.hash.empty()) n++;
    return n;
}

CanvasRecorder::PayloadView CanvasRecorder::Payload(const Event& e) const {
    if (e.segment < 0) return { e.bytes.data(), e.bytes.size() };
    if (static_cast<size_t>(e.segment) >= _segments.size()) return {};
    const Segment& seg = _segments[static_cast<size_t>(e.segment)];
    const std::vector<uint8_t>* src = nullptr;
    if (seg.pending) {
        src = seg.pending.get();
    } else {
        if (_readCacheHash != seg.hash) {
            ReleaseReadCache();
            if (!_segmentFolder->Read(seg.hash, _readCache)) {
                fprintf(stderr, "[CanvasRecorder] segment %s missing or unreadable\n", seg.hash.c_str());
                ReleaseReadCache();
                return {};
            }
            _readCacheHash = seg.hash;
        }
        src = &_readCache;
    }
    if (static_cast<uint64_t>(e.offset) + e.length > src->size()) return {};
    return { src->data() + e.offset, e.length };
}

bool CanvasRecorder::Start() {
    _recording = true;
    // Re-anchor the log clock at the last stamp: the stopped gap collapses
    // (the Bridge below is the pixel-side jump-cut, this is the time-side
    // one). On an empty log this is just "origin = now", and the first
    // capture re-zeroes anyway.
    _timeOrigin = NowMs() - static_cast<double>(_lastTimeMs);
    if (_stale && !_events.empty()) {
        // Mutations happened while stopped: the caller records a Bridge
        // event (full-canvas jump-cut) so the log stays continuous WITHOUT
        // destroying what was recorded before the pause.
        _stale = false;
        return true;
    }
    _stale = false;
    return false;
}

void CanvasRecorder::Stop() {
    // Materialize queued captures so a stopped log is complete on disk
    // even if the app never reaches another flush boundary (#488 P2b).
    FlushPendingCaptures();
    _recording = false;
    // The Bridge a restart records after a stopped mutation founds it again;
    // with none, the founding proves itself by this hash.
    LastFrameHash();
    ReleaseMirror();
}

void CanvasRecorder::Purge() {
    CancelEncodes();   // their events would land into a purged log
    CancelSegmentWrites();    // and a segment completion into a reused index
    _events.clear();
    _events.shrink_to_fit();
    // Segment FILES stay: an autosave manifest may still name them, and the
    // folder goes with the session (TimelapseSegments.h).
    _segments.clear();
    _segments.shrink_to_fit();
    _tailBytes = 0;
    _tailStart = 0;
    ReleasePending();
    _pendingLayerOp = false;
    _pendingLayerOpTimeMs = 0;
    _held.clear();
    _stale = false;
    _needsBridge = false;   // a purged log has nothing to bridge back to
    _shed.Clear();
    _timeOrigin = NowMs();  // a fresh log starts its clock over
    _lastTimeMs = 0;
    _resume = ResumeState::None;   // the parked part goes with the log
    _resumeBaseAtEntry = false;
    _dropResumeBase = false;
    _resumeBaseHash.clear();
    _resumeParkedHash.clear();
    _lastFrameHash.clear();
    _revision++;
    ReleaseScratch();
    ReleaseMirror();
}

uint32_t CanvasRecorder::StampTimeMs(const uint32_t* timeMsOverride) {
    uint32_t t;
    if (timeMsOverride) {
        t = *timeMsOverride;
    } else {
        const double elapsed = NowMs() - _timeOrigin;
        t = elapsed <= 0.0 ? 0u
            : elapsed >= static_cast<double>(UINT32_MAX) ? UINT32_MAX
            : static_cast<uint32_t>(elapsed);
    }
    // Monotone floor. steady_clock cannot run backward, but the override
    // path and a re-anchor bug would; the clamp makes non-decreasing a
    // structural guarantee instead of a hope.
    if (t < _lastTimeMs) t = _lastTimeMs;
    _lastTimeMs = t;
    return t;
}

bool CanvasRecorder::HoldMutation(EventKind kind, int32_t x, int32_t y, int32_t w, int32_t h) {
    if (!_recording) {
        _stale = true;
        return true;
    }
    if (LogEmpty()) return false;
    if (_held.empty()) _heldSinceMs = NowMs();
    _held.push_back({kind, x, y, w, h, StampTimeMs(nullptr)});
    return true;
}

double CanvasRecorder::HeldAgeMs() const {
    return _held.empty() ? 0.0 : NowMs() - _heldSinceMs;
}

void CanvasRecorder::ResolveHeld(const std::string& compositeTexId,
                                 uint32_t canvasW, uint32_t canvasH) {
    if (_held.empty()) return;
    std::vector<HeldCapture> held;
    held.swap(_held);
    // Each keeps its own stamp. Holding advanced the monotone floor to the
    // last of them, which would lift every earlier one onto it; nothing has
    // been logged since the first (every capture held behind it), so the
    // floor may drop back to it. A LayerOp tick stamped meanwhile is still
    // pending, later than all of them, and lands after.
    const uint32_t floor = _lastTimeMs;
    _lastTimeMs = std::min(_lastTimeMs, held.front().timeMs);
    for (size_t i = 0; i < held.size(); i++) {
        const HeldCapture& h = held[i];
        if (i == 0) {
            OnMutation(h.kind, compositeTexId, canvasW, canvasH, 0, 0,
                       static_cast<int32_t>(canvasW), static_cast<int32_t>(canvasH), &h.timeMs);
        } else {
            OnMutation(h.kind, compositeTexId, canvasW, canvasH, h.x, h.y, h.w, h.h, &h.timeMs);
        }
    }
    _lastTimeMs = std::max(_lastTimeMs, floor);
}

void CanvasRecorder::PrepareCapture(const std::string& compositeTexId,
                                    uint32_t canvasW, uint32_t canvasH,
                                    bool materializeLayerOp) {
    if (!_recording) return;
    // Held captures first: they are older than this mutation and than any
    // LayerOp tick still pending, and the pre-mutation composite is the
    // best the canvas will ever show of them.
    ResolveHeld(compositeTexId, canvasW, canvasH);
    if (LogEmpty()) {   // a QUEUED Base counts as content (#488 P2b)
        _pendingLayerOp = false;   // nothing recorded yet — the base covers it
        _resumeBaseAtEntry = IsResuming();
        CaptureEvent(EventKind::Base, compositeTexId, canvasW, canvasH,
                     0, 0, static_cast<int32_t>(canvasW), static_cast<int32_t>(canvasH));
        return;
    }
    if (materializeLayerOp && _pendingLayerOp) {
        // Materialize the coalesced layer-op patch from the CURRENT
        // (pre-next-mutation) composite: the settled state of the whole
        // gesture, one event, zero per-tick GPU work. The stamp is the
        // gesture's settled tick, not now — nothing can have been captured
        // in between (every capture path materializes this first), so
        // monotonicity holds.
        _pendingLayerOp = false;
        const uint32_t gestureTime = _pendingLayerOpTimeMs;
        CaptureEvent(EventKind::LayerOp, compositeTexId, canvasW, canvasH,
                     0, 0, static_cast<int32_t>(canvasW), static_cast<int32_t>(canvasH),
                     &gestureTime);
    }
    // A log with content and no mirror (a Load, a Start after Stop): the
    // canvas before this mutation founds one. It leaves the log when its hash
    // is the log's last frame's, else it lands as the Bridge.
    if (NeedsFounding()) {
        CaptureEvent(EventKind::Bridge, compositeTexId, canvasW, canvasH,
                     0, 0, static_cast<int32_t>(canvasW), static_cast<int32_t>(canvasH),
                     nullptr, /* founding */ true);
    }
}

void CanvasRecorder::OnMutation(EventKind kind, const std::string& compositeTexId,
                                uint32_t canvasW, uint32_t canvasH,
                                int32_t x, int32_t y, int32_t w, int32_t h,
                                const uint32_t* timeMsOverride) {
    if (!_recording) {
        _stale = true;
        return;
    }
    // No base yet means PrepareCapture never fired for this op (or base
    // capture failed) — an event without a base can't replay; found the
    // log on a full-canvas patch of the post-state instead. A queued
    // (un-materialized) Base counts (#488 P2b).
    if (LogEmpty()) {
        _resumeBaseAtEntry = false;
        CaptureEvent(EventKind::Base, compositeTexId, canvasW, canvasH,
                     0, 0, static_cast<int32_t>(canvasW), static_cast<int32_t>(canvasH));
        return;
    }
    if (kind == EventKind::LayerOp) {
        // Deferred: see the interactive-cost rules in the header. A drag's
        // dozens of prop ticks coalesce into this one flag. Each tick
        // re-stamps the time — last tick wins = the gesture's settled time.
        _pendingLayerOp = true;
        _pendingLayerOpTimeMs = StampTimeMs(nullptr);
        return;
    }
    // Recovery after a dropped capture (#534): promote this event to a
    // full-canvas Bridge so replay jump-cuts back onto the real pixels
    // instead of carrying the divergence forward forever.
    if (_needsBridge) {
        const bool ok = CaptureEvent(EventKind::Bridge, compositeTexId, canvasW, canvasH,
                                     0, 0, static_cast<int32_t>(canvasW), static_cast<int32_t>(canvasH),
                                     timeMsOverride);
        if (ok) _needsBridge = false;
        return;
    }
    if (!CaptureEvent(kind, compositeTexId, canvasW, canvasH, x, y, w, h, timeMsOverride)) {
        // The mutation happened but its frame didn't record. Flag it so the
        // NEXT capture bridges; warn once per run so the failure is
        // diagnosable instead of silently corrupting the replay.
        if (!_needsBridge) {
            fprintf(stderr, "[CanvasRecorder] capture FAILED (kind=%d, %dx%d) — timelapse will jump-cut at the next event\n",
                    static_cast<int>(kind), static_cast<int>(canvasW), static_cast<int>(canvasH));
        }
        _needsBridge = true;
    }
}

bool CanvasRecorder::CaptureEvent(EventKind kind, const std::string& compositeTexId,
                                  uint32_t canvasW, uint32_t canvasH,
                                  int32_t x, int32_t y, int32_t w, int32_t h,
                                  const uint32_t* timeMsOverride, bool founding) {
    if (!_registry || compositeTexId.empty() || canvasW == 0 || canvasH == 0) return false;
    // First capture of an empty log: re-zero the clock so the Base lands at
    // time 0 no matter how long the session sat armed before the first
    // mutation (a pre-work stare is not a recorded pause).
    if (LogEmpty()) {
        _timeOrigin = NowMs();
        _lastTimeMs = 0;
    }
    // Stamped at ENTRY — mutation time — not after the crop below: the
    // first crop of a run pays GPU pipeline warm-up (measured ~100ms),
    // which must not leak into the log's pacing. A failed capture leaves
    // the advanced monotone floor behind, which is harmless — no event
    // carries the stamp.
    const uint32_t stampedTimeMs = StampTimeMs(timeMsOverride);
    if (const int nth = CaptureFailEveryNth()) {
        // Simulate a crop-allocation failure (see CaptureFailEveryNth).
        // Never fails a Base/Bridge: those are the recovery frames.
        _captureAttempts++;
        if (kind != EventKind::Base && kind != EventKind::Bridge
            && (_captureAttempts % nth) == 0) {
            return false;
        }
    }

    // Clamp the bbox to the canvas.
    const int32_t cw = static_cast<int32_t>(canvasW);
    const int32_t ch = static_cast<int32_t>(canvasH);
    int32_t x0 = std::max<int32_t>(0, x);
    int32_t y0 = std::max<int32_t>(0, y);
    int32_t x1 = std::min<int32_t>(cw, x + w);
    int32_t y1 = std::min<int32_t>(ch, y + h);
    if (x1 <= x0 || y1 <= y0) return false;
    // Shed regions (#921) this capture overlaps ride on it: its patch grows
    // to cover them, so the replay resyncs there exactly. Regions elsewhere
    // stay owed. Not a Base or a founding, whole-canvas already.
    const bool canShed = kind != EventKind::Base && !founding;
    TimelapseShed::Rect box{x0, y0, x1, y1};
    if (canShed) {
        _shed.Grow(box);
        x0 = std::max<int32_t>(0, box.x0);
        y0 = std::max<int32_t>(0, box.y0);
        x1 = std::min<int32_t>(cw, box.x1);
        y1 = std::min<int32_t>(ch, box.y1);
    }
    const int32_t pw = x1 - x0, ph = y1 - y0;

    // The memory ceiling (#766), checked before the crop (GPU memory too).
    // A capture that would cross it with others in flight is shed, never
    // waited for on the stroke path (#921): its region joins the shed
    // regions, which a later capture over them covers (or an idle frame,
    // SettleShed). The replay coalesces those strokes and stays exact. A Base or a founding waits for the encoders instead.
    // With nothing in flight any capture goes, even one over the ceiling.
    const size_t newBytes = PatchBytes(pw, ph) * 2;   // the crop + its readback staging
    // Land what finished first: a burst runs no frames, and a shed returns
    // before the Pump below, so memory would never free inside the burst.
    if (CaptureBytes() > 0 && CaptureBytes() + newBytes > CaptureCeiling()) Pump();
    if (CaptureBytes() > 0 && CaptureBytes() + newBytes > CaptureCeiling()) {
        static bool logged = false;
        if (!logged) {
            fprintf(stderr, "[CanvasRecorder] capture memory at its ceiling (%zu MB): captures coalesce into the next that fits\n",
                    CaptureCeiling() >> 20);
            logged = true;
        }
        if (canShed) {
            g_ceilingSheds++;
            _shed.Add(box);
            _revision++;   // the canvas moved on: the save flow's dirty gate reads it
            return true;
        }
        g_ceilingWaits++;
        while (CaptureBytes() + newBytes > CaptureCeiling() && WaitForProgress()) {}
    }

    // #488 P2b: only the CROP happens here (GPU blit, no readback, no
    // queue drain) — this runs on the stroke-commit path. The readback is
    // queued right behind it (#766) and the encode goes to a worker.
    const double c0 = EncodeDiagEnabled() ? NowMs() : 0.0;
    std::string crop = CaptureTextureRegion(*_registry, compositeTexId, x0, y0, pw, ph);
    if (crop.empty()) return false;
    if (EncodeDiagEnabled()) {
        fprintf(stderr, "[TL-MAIN] capture kind%d%s asked %dx%d at %d,%d -> %dx%d at %d,%d crop=%.2fms\n",
                static_cast<int>(kind), founding ? " founding" : "", w, h, x, y, pw, ph, x0, y0, NowMs() - c0);
    }

    PendingCapture cap;
    cap.kind = kind;
    cap.cropTexId = std::move(crop);
    cap.x = x0; cap.y = y0; cap.w = pw; cap.h = ph;
    cap.canvasW = canvasW; cap.canvasH = canvasH;
    cap.timeMs = stampedTimeMs;
    cap.founding = founding;
    _pending.push_back(std::move(cap));
    if (x0 == 0 && y0 == 0 && x1 == cw && y1 == ch) _shed.Clear();
    else if (canShed) _shed.DropWithin(box);
    // #766: queue the readback now, right behind this crop in GPU order,
    // and move earlier captures on (a burst has no frames to do it).
    Pump();
    NotePeakBytes();
    // Content changed now (the save flow's dirty gate reads Revision);
    // the append after materialize bumps again — harmless. A founding
    // changes the log only if it lands, and that bumps.
    if (!founding) _revision++;
    return true;
}

bool CanvasRecorder::MaterializeCapture(PendingCapture cap) {
    if (!_registry) return false;
    const bool diag = EncodeDiagEnabled();
    const double t0 = diag ? NowMs() : 0.0;
    PatchPixels px;
    bool read = false;
    if (cap.readback) {
        // Its copy is already queued: wait for that one (a flush boundary or
        // the pending-cap backstop) rather than reading a second time.
        read = CollectReadback(cap, /*wait*/ true, px.view) == IRenderer::ReadbackState::Ready;
    } else {
        int rbW = 0, rbH = 0;
        read = _registry->ReadTextureData(cap.cropTexId, px.rgba, rbW, rbH)
            && rbW == cap.w && rbH == cap.h;
        g_syncReadbacks++;
    }
    _registry->ReleaseTexture(cap.cropTexId);
    if (diag) {
        fprintf(stderr, "[ENCODE-DIAG] recorder readback(%s) %dx%d %.2fms\n",
                px.view.data ? "async, waited" : "sync", cap.w, cap.h, NowMs() - t0);
    }
    if (!read) {
        MarkCaptureLost(cap, "readback failed");
        return false;
    }
    return EncodeAndAppend(cap, std::move(px));
}

bool CanvasRecorder::EncodeAndAppend(const PendingCapture& cap, PatchPixels pixels) {
    const bool diag = EncodeDiagEnabled();
    Event e;
    e.kind = cap.kind;
    e.x = cap.x; e.y = cap.y; e.w = cap.w; e.h = cap.h;
    e.canvasW = cap.canvasW; e.canvasH = cap.canvasH;
    e.timeMs = cap.timeMs;
    const int w = cap.w, h = cap.h;
    // A capture whose landing its hash decides (a founding, a resume's Base)
    // takes its pixels' frame hash along.
    const bool hashIt = cap.founding || (cap.kind == EventKind::Base && (IsResuming() || _dropResumeBase));
    // A founding with no encode ahead of it (nothing lands before it to
    // change the log's last frame; the queued crops are all behind it) that
    // hashes to that frame leaves the log: no encode.
    const std::string skipIfHash = cap.founding && _encoding.empty() ? _lastFrameHash : std::string{};
    // In log order, before the encode: the next capture's pixels under it
    // are this one's.
    const uint64_t seqBefore = _mirrorSeq;
    // Shared with its MirrorWrite, which reads the pixels and fills `under`
    // and the tile copies (#1141).
    const std::shared_ptr<PatchPixels> pxp = std::make_shared<PatchPixels>(std::move(pixels));
    PatchPixels& px = *pxp;
    uint64_t mirrorTicket = 0;
    const bool masked = TakeIntoMirror(cap, pxp, mirrorTicket);
    // Only a whole-canvas capture can be a source picture, and a founding is
    // never the first frame one decides.
    const bool wholeCanvas = cap.x == 0 && cap.y == 0
        && static_cast<uint32_t>(w) == cap.canvasW && static_cast<uint32_t>(h) == cap.canvasH;
    std::vector<std::shared_ptr<TimelapseSourcePicture>> sources = wholeCanvas && _registry && !cap.founding
        ? _sourcePictures : std::vector<std::shared_ptr<TimelapseSourcePicture>>{};
    // The mirror write its tile digests describe; a founding and a resume's
    // Base are whole-canvas, so their tiles are their frame's.
    const uint64_t mirrorSeq = _mirrorSeq != seqBefore ? _mirrorSeq : 0;
    const size_t gridTiles = _tileWrite.size();

    // Async path (#492 item 2, #766): hand the encode to a worker; it lands
    // in submission order (see the header). With every slot busy, wait for
    // the oldest to land: callers reach here with slots full only from the
    // flush and the ceiling backpressure, which may wait.
    if (_taskQueue) {
        while (RunningEncodes() >= EncodeSlots()) WaitFrontEncode();
        auto slot = std::make_shared<EncodeSlot>();
        InFlightEncode f;
        f.slot = slot;
        f.cancel = MakeCancelToken();
        f.meta = e;                       // meta only; `bytes` fills on completion
        // What its MirrorWrite adds: the pixels under a masked patch and the
        // copy of each tile it crosses but does not cover.
        f.pixelBytes = PatchBytes(w, h) + (masked ? PatchBytes(w, h) : 0);
        for (const TileJob& j : px.tiles) {
            if (!(j.ox0 > j.x || j.oy0 > j.y || j.ox1 < j.x + j.w || j.oy1 < j.y + j.h)) continue;
            f.pixelBytes += PatchBytes(static_cast<int32_t>(j.w), static_cast<int32_t>(j.h))
                - PatchBytes(static_cast<int32_t>(j.ox1 - j.ox0), static_cast<int32_t>(j.oy1 - j.oy0));
        }
        f.founding = cap.founding;
        f.mirrorSeq = mirrorSeq;
        _encoding.push_back(std::move(f));
        CancelToken cancel = _encoding.back().cancel;

        std::shared_ptr<TimelapseSegments> folder = _segmentFolder;
        const TextureRegistry* registry = _registry;
        const double submitted = diag ? NowMs() : 0.0;
        _taskQueue->Submit<bool>(
            [slot, pxp, lane = _mirrorLane, mirrorTicket, x = cap.x, y = cap.y, w, h, gridTiles, diag, hashIt,
             skipIfHash, sources = std::move(sources), folder, registry, submitted]() mutable -> bool {
                const double e0 = diag ? NowMs() : 0.0;
                // This capture's mirror write, and any before it still owed,
                // in log order: the main thread copies no pixels (#1141).
                if (mirrorTicket) lane->RunThrough(mirrorTicket, /*onMain*/ false);
                const double eMirror = diag ? NowMs() : 0.0;
                PatchPixels& px = *pxp;
                std::vector<uint8_t> packed;
                const uint8_t* rgba = PackedRGBA(px.rgba, px.view, w, h, packed);
                const double ePack = diag ? NowMs() : 0.0;
                const uint32_t uw = static_cast<uint32_t>(w), uh = static_cast<uint32_t>(h);
                std::vector<std::string> tiles = rgba && !px.tiles.empty()
                    ? DigestTiles(rgba, x, y, w, px.tiles, gridTiles) : std::vector<std::string>{};
                std::string frameHash = hashIt && !tiles.empty() ? CombineTileDigests(uw, uh, tiles) : std::string{};
                const double eDigest = diag ? NowMs() : 0.0;
                if (!skipIfHash.empty() && frameHash == skipIfHash) {
                    px = PatchPixels{};
                    {
                        std::lock_guard<std::mutex> lock(slot->m);
                        slot->frameHash = std::move(frameHash);
                        slot->tileDigests = std::move(tiles);
                        slot->done = true;
                    }
                    slot->cv.notify_all();
                    return true;
                }
                uint32_t sourceLength = 0;
                const std::string source = rgba && !sources.empty()
                    ? MatchSourcePicture(sources, *folder, *registry, rgba, w, h, sourceLength) : std::string{};
                const double eSource = diag ? NowMs() : 0.0;
                if (!source.empty()) {
                    px = PatchPixels{};
                    {
                        std::lock_guard<std::mutex> lock(slot->m);
                        slot->frameHash = std::move(frameHash);
                        slot->tileDigests = std::move(tiles);
                        slot->sourceHash = source;
                        slot->sourceLength = sourceLength;
                        slot->done = true;
                    }
                    slot->cv.notify_all();
                    return true;
                }
                PatchEncoding encoding = PatchEncoding::Png;
                bool unchanged = false;
                std::vector<uint8_t> png;
                if (rgba && !px.under.empty()) {
                    size_t changed = 0;
                    png = EncodeMaskedPatch(rgba, px.under.data(), w, h, changed);
                    if (!png.empty()) encoding = PatchEncoding::Masked;
                    unchanged = changed == 0;
                }
                if (png.empty() && rgba) png = EncodeRGBAToPng(rgba, w, h);
                if (diag) {
                    // #1141: the parts, and how long the task sat queued.
                    const double e1 = NowMs();
                    fprintf(stderr, "[ENCODE-DIAG] recorder(async) %dx%d (%.1f MP) encode=%.2fms out=%zuKB"
                            " (queued=%.2f mirror=%.2f pack=%.2f digest=%.2f source=%.2f png=%.2f ms)\n",
                            w, h, (static_cast<double>(w) * h) / 1.0e6, e1 - e0, png.size() / 1024,
                            e0 - submitted, eMirror - e0, ePack - eMirror, eDigest - ePack, eSource - eDigest, e1 - eSource);
                }
                std::vector<uint8_t> raw;
                if (png.empty() && rgba) {
                    // Encoder unavailable/failed — keep the raw pixels
                    // rather than dropping the event.
                    raw.assign(rgba, rgba + PatchBytes(w, h));
                }
                // The staging memory goes back to the renderer's pool now,
                // not when the task object is destroyed.
                px = PatchPixels{};
                {
                    std::lock_guard<std::mutex> lock(slot->m);
                    slot->unchanged = unchanged;
                    slot->frameHash = std::move(frameHash);
                    slot->tileDigests = std::move(tiles);
                    if (png.empty()) {
                        slot->encoding = PatchEncoding::Raw;
                        slot->bytes = std::move(raw);
                    } else {
                        slot->encoding = encoding;
                        slot->bytes = std::move(png);
                    }
                    slot->done = true;
                }
                slot->cv.notify_all();
                return true;
            },
            [this](bool) { Pump(); },
            cancel,
            "timelapse-png-encode");
        return true;
    }

    // Synchronous path: no task queue (unit tests / no App). Nothing can
    // be in flight then, so the log order holds.
    g_inlineEncodes++;

    const double e0 = diag ? NowMs() : 0.0;
    std::vector<uint8_t> packed;
    const uint8_t* rgba = PackedRGBA(px.rgba, px.view, w, h, packed);
    if (!rgba) {
        MarkCaptureLost(cap, "no pixels");
        return false;
    }
    if (!sources.empty()) {
        uint32_t sourceLength = 0;
        const std::string source = MatchSourcePicture(sources, *_segmentFolder, *_registry, rgba, w, h, sourceLength);
        if (!source.empty()) return AppendReference(std::move(e), source, sourceLength);
    }
    Landing landing;
    landing.founding = cap.founding;
    if (!px.tiles.empty()) {
        const std::vector<std::string> tiles = DigestTiles(rgba, cap.x, cap.y, w, px.tiles, gridTiles);
        if (hashIt) landing.frameHash = CombineTileDigests(static_cast<uint32_t>(w), static_cast<uint32_t>(h), tiles);
        SeedTileDigests(mirrorSeq, tiles);
    }
    if (!skipIfHash.empty() && landing.frameHash == skipIfHash) return AppendEncoded(std::move(e), landing);
    if (!px.under.empty()) {
        size_t changed = 0;
        e.bytes = EncodeMaskedPatch(rgba, px.under.data(), w, h, changed);
        if (!e.bytes.empty()) e.encoding = PatchEncoding::Masked;
        landing.unchanged = changed == 0;
    }
    if (e.bytes.empty()) e.bytes = EncodeRGBAToPng(rgba, w, h);
    if (diag) {
        fprintf(stderr, "[ENCODE-DIAG] recorder(sync) kind=%d %dx%d (%.1f MP) encode=%.2fms out=%zuKB\n",
                static_cast<int>(cap.kind), w, h, (static_cast<double>(w) * h) / 1.0e6,
                NowMs() - e0, e.bytes.size() / 1024);
    }
    if (e.bytes.empty()) {
        // Encoder unavailable/failed — keep the raw pixels rather than
        // dropping the event (larger, but the log stays truthful).
        e.encoding = PatchEncoding::Raw;
        e.bytes.assign(rgba, rgba + PatchBytes(w, h));
    }
    return AppendEncoded(std::move(e), landing);
}

void CanvasRecorder::StartReadbacks() {
    if (!_registry || !_taskQueue || !g_asyncReadback.load()) return;
    for (PendingCapture& cap : _pending) {
        if (cap.readback || cap.readbackTried) continue;
        const size_t bytes = PatchBytes(cap.w, cap.h);
        // Past the cap the crop waits here, on the GPU, until an earlier
        // readback lands (FIFO: never start a later one past it). One patch
        // larger than the cap may still go alone.
        if (_readbackBytesInFlight > 0 && _readbackBytesInFlight + bytes > kMaxReadbackBytesInFlight) return;
        cap.readbackTried = true;
        cap.readback = _registry->BeginReadback(cap.cropTexId);
        if (cap.readback) _readbackBytesInFlight += bytes;
    }
}

IRenderer::ReadbackState CanvasRecorder::CollectReadback(PendingCapture& cap, bool wait,
                                                         IRenderer::ReadbackView& view) {
    if (wait) g_waitedReadbacks++;
    IRenderer::ReadbackState st = wait ? _registry->WaitReadback(cap.readback, view)
                                       : _registry->PollReadback(cap.readback, view);
    if (st == IRenderer::ReadbackState::Pending) return st;
    const size_t bytes = PatchBytes(cap.w, cap.h);
    _readbackBytesInFlight -= std::min(_readbackBytesInFlight, bytes);
    cap.readback = 0;
    if (st == IRenderer::ReadbackState::Ready
        && (!view.data || view.width != cap.w || view.height != cap.h)) {
        st = IRenderer::ReadbackState::Failed;
    }
    if (st == IRenderer::ReadbackState::Ready && g_failReadbacks.load() > 0) {
        g_failReadbacks--;
        st = IRenderer::ReadbackState::Failed;
    }
    if (st == IRenderer::ReadbackState::Ready) {
        g_asyncReadbacks++;
    } else {
        g_failedReadbacks++;
        view = IRenderer::ReadbackView{};
    }
    return st;
}

void CanvasRecorder::MarkCaptureLost(const PendingCapture& cap, const char* why) {
    if (!_needsBridge) {
        fprintf(stderr, "[CanvasRecorder] capture lost (%s, kind=%d, %dx%d) — timelapse will jump-cut at the next event\n",
                why, static_cast<int>(cap.kind), static_cast<int>(cap.w), static_cast<int>(cap.h));
    }
    _needsBridge = true;
}

CanvasRecorder::CaptureStats CanvasRecorder::StatsForTests() {
    CaptureStats s;
    s.syncReadbacks = g_syncReadbacks.load();
    s.asyncReadbacks = g_asyncReadbacks.load();
    s.failedReadbacks = g_failedReadbacks.load();
    s.waitedReadbacks = g_waitedReadbacks.load();
    s.ceilingWaits = g_ceilingWaits.load();
    s.ceilingSheds = g_ceilingSheds.load();
    s.peakCaptureBytes = g_peakCaptureBytes.load();
    s.inlineEncodes = g_inlineEncodes.load();
    s.mainTileHashes = g_mainTileHashes.load();
    s.refusedTileSeeds = g_refusedTileSeeds.load();
    s.tileCopies = g_tileCopies.load();
    s.tileCopyBytes = g_tileCopyBytes.load();
    s.mainMirrorWrites = g_mainMirrorWrites.load();
    s.mainMirrorBytes = g_mainMirrorBytes.load();
    return s;
}

void CanvasRecorder::ResetStatsForTests() {
    g_syncReadbacks = 0;
    g_asyncReadbacks = 0;
    g_failedReadbacks = 0;
    g_waitedReadbacks = 0;
    g_ceilingWaits = 0;
    g_ceilingSheds = 0;
    g_peakCaptureBytes = 0;
    g_inlineEncodes = 0;
    g_mainTileHashes = 0;
    g_refusedTileSeeds = 0;
    g_tileCopies = 0;
    g_tileCopyBytes = 0;
    g_mainMirrorWrites = 0;
    g_mainMirrorBytes = 0;
}

void CanvasRecorder::SetAsyncReadbackForTests(bool on) { g_asyncReadback = on; }
bool CanvasRecorder::AsyncReadbackEnabled() { return g_asyncReadback.load(); }
void CanvasRecorder::FailReadbacksForTests(int n) { g_failReadbacks = n < 0 ? 0 : n; }
void CanvasRecorder::SetCaptureCeilingForTests(size_t bytes) { g_captureCeiling = bytes; }
void CanvasRecorder::SetMaskedPatchesForTests(bool on) { g_maskedPatches = on; }
void CanvasRecorder::SetMirrorOffMainForTests(bool on) { g_mirrorOffMain = on; }
void CanvasRecorder::SetLastFrameHashForTests(bool on) { g_lastFrameHashes = on; }
size_t CanvasRecorder::CaptureCeiling() {
    const size_t c = g_captureCeiling.load();
    return c ? c : kDefaultCaptureCeiling;
}

size_t CanvasRecorder::EncodeSlots() {
    // The app's TaskQueue has min(4, cores / 2) workers; leave one for
    // image decodes, segment writes and the history tiers. 1..3.
    static const size_t n = [] {
        const size_t workers = std::max<size_t>(1, std::min<size_t>(4, std::thread::hardware_concurrency() / 2));
        return std::max<size_t>(1, std::min<size_t>(3, workers - 1));
    }();
    return n;
}

size_t CanvasRecorder::CaptureBytes() const {
    size_t bytes = 0;
    for (const auto& cap : _pending) bytes += PatchBytes(cap.w, cap.h) * (cap.readback ? 2 : 1);
    for (const auto& enc : _encoding) {
        // Running: the pixels the worker holds. Finished, waiting to land:
        // its encoded bytes.
        std::lock_guard<std::mutex> lock(enc.slot->m);
        bytes += enc.slot->done ? enc.slot->bytes.size() : enc.pixelBytes;
    }
    return bytes;
}

size_t CanvasRecorder::RunningEncodes() const {
    size_t n = 0;
    for (const auto& enc : _encoding) {
        std::lock_guard<std::mutex> lock(enc.slot->m);
        if (!enc.slot->done) n++;
    }
    return n;
}

void CanvasRecorder::NotePeakBytes() const {
    const uint64_t now = CaptureBytes();
    uint64_t prev = g_peakCaptureBytes.load();
    while (now > prev && !g_peakCaptureBytes.compare_exchange_weak(prev, now)) {}
}

void CanvasRecorder::LandFinishedEncodes() {
    while (!_encoding.empty()) {
        InFlightEncode& front = _encoding.front();
        Event e = front.meta;
        std::string sourceHash;
        uint32_t sourceLength = 0;
        Landing landing;
        landing.founding = front.founding;
        {
            std::lock_guard<std::mutex> lock(front.slot->m);
            if (!front.slot->done) return;   // the front holds the line: log order
            e.encoding = front.slot->encoding;
            landing.unchanged = front.slot->unchanged;
            landing.frameHash = std::move(front.slot->frameHash);
            SeedTileDigests(front.mirrorSeq, front.slot->tileDigests);
            e.bytes = std::move(front.slot->bytes);
            sourceHash = std::move(front.slot->sourceHash);
            sourceLength = front.slot->sourceLength;
        }
        if (front.cancel) front.cancel->store(true);   // its completion has nothing left to do
        _encoding.pop_front();
        if (!sourceHash.empty()) AppendReference(std::move(e), sourceHash, sourceLength);
        else AppendEncoded(std::move(e), landing);
    }
}

void CanvasRecorder::WaitFrontEncode() {
    if (_encoding.empty()) return;
    // MAGERIE_ENCODE_DIAG: a main-thread wait on a worker, named (#1141).
    const bool diag = EncodeDiagEnabled();
    const double w0 = diag ? NowMs() : 0.0;
    const Event& front = _encoding.front().meta;
    const int kind = static_cast<int>(front.kind), fw = front.w, fh = front.h;
    {
        auto slot = _encoding.front().slot;
        std::unique_lock<std::mutex> lock(slot->m);
        slot->cv.wait(lock, [&] { return slot->done; });
    }
    if (diag && NowMs() - w0 >= 1.0) {
        fprintf(stderr, "[TL-MAIN] waited %.2f ms for the front encode (kind%d %dx%d; %zu encoding, %zu pending)\n",
                NowMs() - w0, kind, fw, fh, _encoding.size(), _pending.size());
    }
    LandFinishedEncodes();
}

void CanvasRecorder::WaitAllEncodes() {
    while (!_encoding.empty()) WaitFrontEncode();
}

void CanvasRecorder::CancelEncodes() {
    for (auto& enc : _encoding) {
        if (enc.cancel) enc.cancel->store(true);
    }
    _encoding.clear();
}

void CanvasRecorder::Pump() {
    // MAGERIE_ENCODE_DIAG: the main thread's part of each step (#1141).
    const bool diag = EncodeDiagEnabled();
    double tLand = 0.0, tStart = 0.0, tCollect = 0.0, tEncode = 0.0;
    int lastW = 0, lastH = 0, lastKind = -1;
    double t = diag ? NowMs() : 0.0;
    const auto lap = [&](double& acc) {
        if (!diag) return;
        const double now = NowMs();
        acc += now - t;
        t = now;
    };
    LandFinishedEncodes();
    LandFinishedSegmentWrites();
    lap(tLand);
    StartReadbacks();
    lap(tStart);
    // Hand every Ready readback at the front to a free slot. Only async
    // fronts: a synchronous read is a GPU wait, which the per-frame drain
    // takes (DrainOnePendingCapture) and a capture never does.
    while (!_pending.empty() && _pending.front().readback && RunningEncodes() < EncodeSlots()) {
        IRenderer::ReadbackView view;
        const IRenderer::ReadbackState st = CollectReadback(_pending.front(), /*wait*/ false, view);
        lap(tCollect);
        if (st == IRenderer::ReadbackState::Pending) break;
        PendingCapture cap = std::move(_pending.front());
        _pending.pop_front();
        _registry->ReleaseTexture(cap.cropTexId);
        lastW = cap.w; lastH = cap.h; lastKind = static_cast<int>(cap.kind);
        if (st == IRenderer::ReadbackState::Ready) {
            PatchPixels px;
            px.view = std::move(view);
            EncodeAndAppend(cap, std::move(px));
        } else {
            MarkCaptureLost(cap, "async readback failed");
        }
        lap(tEncode);
        StartReadbacks();
        lap(tStart);
    }
    if (diag && tLand + tStart + tCollect + tEncode >= 0.1) {
        fprintf(stderr, "[TL-MAIN] pump land=%.2f startReadbacks=%.2f collect=%.2f encodeAppend=%.2f ms last=kind%d %dx%d\n",
                tLand, tStart, tCollect, tEncode, lastKind, lastW, lastH);
    }
}

bool CanvasRecorder::WaitForProgress() {
    Pump();
    // Every slot busy, or nothing queued behind them: the oldest encode is
    // what has to finish.
    if (!_encoding.empty() && (RunningEncodes() >= EncodeSlots() || _pending.empty())) {
        WaitFrontEncode();
        return true;
    }
    if (_pending.empty()) return false;
    // The oldest crop: wait for its readback (or read it synchronously) and
    // hand it to a free slot. MaterializeCapture never encodes on the main
    // thread while there is a TaskQueue.
    PendingCapture cap = std::move(_pending.front());
    _pending.pop_front();
    MaterializeCapture(std::move(cap));
    return true;
}

bool CanvasRecorder::AppendEncoded(Event e, const Landing& landing) {
    // A resume's Base FinishResume left on its way: it goes when it is the
    // parked log's last frame, by its hash, else it stays as the Bridge. The
    // first event to land settles it, whatever its kind: landings are in log
    // order, so that is the Base, unless the Base was lost (a lost capture
    // never lands), and then there is nothing to drop.
    if (_dropResumeBase) {
        _dropResumeBase = false;
        if (e.kind == EventKind::Base) {
            TrustMirror();
            if (!landing.frameHash.empty() && landing.frameHash == _resumeParkedHash) return true;
            e.kind = EventKind::Bridge;
        }
    }
    // A founding is the log's last frame already, or the Bridge onto the
    // canvas; either way the mirror is the log's last frame from here.
    if (landing.founding) {
        TrustMirror();
        if (!landing.frameHash.empty() && landing.frameHash == _lastFrameHash) return true;
        // Its encode was skipped as a match, and the hashes now differ: the
        // next capture bridges instead.
        if (e.bytes.empty()) {
            _needsBridge = true;
            return true;
        }
    }
    // FinishResume decides the new part's Base by this when it has landed.
    if (e.kind == EventKind::Base && IsResuming()) _resumeBaseHash = landing.frameHash;
    // Duplicate-still dedup: pipeline re-registration flows re-seed a
    // canvas with IDENTICAL pixels (clonePixels + clearHistory), which
    // would append a redundant frame per occurrence — per pipeline
    // execute in the worst case. A byte-identical patch at the same bbox
    // as the last event adds no visual information; drop it. (PNG is
    // deterministic per platform, so identical pixels give identical
    // bytes; the memcmp runs on the COMPRESSED bytes — cheap.)
    //
    // Stays an EXACT compare under async encode because only one encode is
    // ever in flight, so `_events.back()` is always fully materialized.
    //
    // Only a TAIL event is compared (#766 P1-4): a sealed one's bytes have
    // left RAM, and one redundant frame at a seal boundary costs nothing.
    //
    // A patch compared with the mirror (`unchanged`, whatever its encoding)
    // over the same bbox is the same still when it changed no pixel: the
    // last event wrote that whole bbox, so this one's pixels are its pixels,
    // and the whole patches' bytes would compare equal.
    if (!_events.empty() && _events.back().segment < 0) {
        const Event& last = _events.back();
        const bool sameRect = last.x == e.x && last.y == e.y && last.w == e.w && last.h == e.h
            && last.canvasW == e.canvasW && last.canvasH == e.canvasH;
        const bool still = landing.unchanged || (last.encoding == e.encoding && last.bytes == e.bytes);
        if (sameRect && still) return true;
    }
    e.segment = -1;
    e.length = static_cast<uint32_t>(e.bytes.size());
    _tailBytes += e.length;
    _events.push_back(std::move(e));
    _lastFrameHash.clear();
    _revision++;
    SealIfFull();
    return true;
}

bool CanvasRecorder::AppendReference(Event e, const std::string& hash, uint32_t length) {
    SealTail();
    const int32_t index = static_cast<int32_t>(_segments.size());
    Segment seg;
    seg.hash = hash;   // its file is already in the folder (AddSourcePicture)
    seg.bytes = length;
    _segments.push_back(std::move(seg));
    e.encoding = PatchEncoding::Png;
    std::vector<uint8_t>().swap(e.bytes);
    e.segment = index;
    e.offset = 0;
    e.length = length;
    _events.push_back(std::move(e));
    _lastFrameHash.clear();
    _tailStart = _events.size();
    _revision++;
    return true;
}

// Base dab-capture rate (#554 Phase C). 30/sec matches the bake's output
// clock — capturing faster records motion no 30fps video can show.
constexpr double kDabCaptureFps = 30.0;

bool CanvasRecorder::TickDabCapture(const std::string& compositeTexId,
                                    uint32_t canvasW, uint32_t canvasH,
                                    int32_t x, int32_t y, int32_t w, int32_t h) {
    if (!_recording || !_dabCapture) return false;
    // A partial patch cannot FOUND a log (replay would start from a
    // fragment on transparent scratch); the Base lands at BeginStroke's
    // entry hook — if that failed, wait for the commit to found it.
    if (LogEmpty()) return false;
    // A dropped non-dab capture is pending a Bridge (#534); deltas layered
    // onto diverged replay would show mixed states — let the next full
    // event jump-cut first. Safe: the dirty union keeps growing.
    if (_needsBridge) return false;
    // Nor while a shed region is owed (#921): the next commit covers it.
    if (!_shed.Empty()) return false;
    // Nor past a held capture (#766): it would land ahead of it.
    if (!_held.empty()) return false;
    // Hard skip at the cap — CaptureEvent's materialize-in-place overflow
    // backstop is the #488 slow-motion stall and must never fire from the
    // per-frame tick (D5). Skipping is pixel-safe (D4).
    if (_pending.size() >= kMaxPendingCaptures) return false;
    // Nor may it wait on the memory ceiling (#766): skip instead. And it
    // leaves the stroke's commit room under it (reviewer P2 #4): the commit
    // cannot skip, so ticks that fill the ceiling made the commit wait for
    // the encoders, on the stroke path. A large front read synchronously
    // waits for pen-up (the mid-stroke area gate), so mid-stroke nothing may
    // drain at all. The reserve is the largest commit, a full-canvas patch,
    // and never more than half the ceiling.
    const size_t reserve = std::min(PatchBytes(static_cast<int32_t>(canvasW), static_cast<int32_t>(canvasH)) * 2,
                                    CaptureCeiling() / 2);
    if (CaptureBytes() + PatchBytes(w, h) * 2 + reserve > CaptureCeiling()) return false;
    // Queue-depth pressure halves the rate before the cap is ever near:
    // the drain moves ~1 patch per frame, so a tick per frame only
    // balances when patches stay small — back off when they don't.
    double intervalMs = 1000.0 / kDabCaptureFps;
    if (_pending.size() > 40)      intervalMs *= 4.0;
    else if (_pending.size() > 24) intervalMs *= 2.0;
    const double now = NowMs();
    if (now - _lastDabTickMs < intervalMs) return false;
    if (!CaptureEvent(EventKind::DabDelta, compositeTexId, canvasW, canvasH, x, y, w, h)) {
        return false;   // crop failed: union stays, next tick covers it (D4)
    }
    _lastDabTickMs = now;
    return true;
}

bool CanvasRecorder::CaptureDabDelta(const std::string& compositeTexId,
                                     uint32_t canvasW, uint32_t canvasH,
                                     int32_t x, int32_t y, int32_t w, int32_t h) {
    if (!_recording || !_dabCapture) return false;
    if (LogEmpty()) return false;
    if (_needsBridge || !_held.empty()) return false;
    return CaptureEvent(EventKind::DabDelta, compositeTexId, canvasW, canvasH, x, y, w, h);
}

bool CanvasRecorder::SettleShed(const std::string& compositeTexId, uint32_t canvasW, uint32_t canvasH) {
    if (!OwesShed() || !_held.empty() || IsResuming()) return false;
    const TimelapseShed::Rect r = _shed.Oldest();
    const size_t before = _shed.Size();
    if (CaptureBytes() > 0 && CaptureBytes() + PatchBytes(r.x1 - r.x0, r.y1 - r.y0) * 2 > CaptureCeiling()) return false;
    OnMutation(EventKind::Bridge, compositeTexId, canvasW, canvasH, r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0);
    return _shed.Size() < before;
}

bool CanvasRecorder::DrainOnePendingCapture(size_t maxArea) {
    // #766: the per-frame turn of the pump (it also runs at every capture
    // and every encode completion).
    Pump();
    // A synchronous front (no async readback here): one per frame, and
    // only into a free slot. Mid-stroke area budget (#554 D5): only a small
    // FRONT patch may read back while a stroke is in flight. Never skip
    // past it — FIFO is what keeps the log ordered.
    if (!_pending.empty() && !_pending.front().readback && RunningEncodes() < EncodeSlots()) {
        const PendingCapture& front = _pending.front();
        const size_t area = static_cast<size_t>(front.w) * static_cast<size_t>(front.h);
        if (area <= maxArea) {
            PendingCapture cap = std::move(_pending.front());
            _pending.pop_front();
            MaterializeCapture(std::move(cap));
            return true;
        }
    }
    return false;
}

void CanvasRecorder::FlushPendingCaptures() {
    while (WaitForProgress()) {}
    WaitAllEncodes();
}

void CanvasRecorder::ReleasePending() {
    if (_registry) {
        for (auto& cap : _pending) {
            if (cap.readback) _registry->CancelReadback(cap.readback);
            if (!cap.cropTexId.empty()) _registry->ReleaseTexture(cap.cropTexId);
        }
    }
    _pending.clear();
    _readbackBytesInFlight = 0;
}

bool CanvasRecorder::ApplyEvent(const Event& e) {
    if (!_registry) return false;

    // Dims change (Base / Resize / Bridge after a resize): reallocate the
    // scratch at the event's dims. Such events always carry a full-canvas
    // patch, so the fresh transparent scratch is fully overwritten below.
    if (_scratchId.empty() || _scratchW != e.canvasW || _scratchH != e.canvasH) {
        if (!_scratchId.empty()) _registry->ReleaseTexture(_scratchId);
        _scratchId = _registry->CreateBlankTexture(
            static_cast<int>(e.canvasW), static_cast<int>(e.canvasH),
            0.0f, 0.0f, 0.0f, 0.0f);
        _scratchW = e.canvasW; _scratchH = e.canvasH;
        if (_scratchId.empty()) { _scratchW = _scratchH = 0; return false; }
    }

    // Decode the patch into a transient texture. A sealed event's bytes
    // come back from its segment (#766 P1-4).
    const PayloadView bytes = Payload(e);
    if (!bytes.data) return false;
    std::string patch, eraser;
    int pw = 0, phh = 0;
    switch (e.encoding) {
    case PatchEncoding::Png:
        patch = _registry->LoadImageFromData(bytes.data, bytes.size, pw, phh);
        break;
    case PatchEncoding::Masked: {
        const uint8_t* patchPng = nullptr;
        const uint8_t* maskPng = nullptr;
        size_t patchSize = 0, maskSize = 0;
        if (!SplitMaskedPayload(bytes.data, bytes.size, patchPng, patchSize, maskPng, maskSize)) return false;
        int mw = 0, mh = 0;
        eraser = _registry->LoadImageFromData(maskPng, maskSize, mw, mh);
        if (!eraser.empty() && mw == e.w && mh == e.h) {
            patch = _registry->LoadImageFromData(patchPng, patchSize, pw, phh);
        }
        break;
    }
    case PatchEncoding::Raw:
        if (bytes.size < static_cast<size_t>(e.w) * static_cast<size_t>(e.h) * 4) return false;
        patch = _registry->CreateTextureFromRGBABytes(bytes.data, e.w, e.h);
        pw = e.w; phh = e.h;
        break;
    }
    auto release = [&] {
        if (!patch.empty()) _registry->ReleaseTexture(patch);
        if (!eraser.empty()) _registry->ReleaseTexture(eraser);
    };
    if (patch.empty() || pw != e.w || phh != e.h) {
        release();
        return false;
    }

    // Exact replace at the bbox — shared with the undo restore path
    // (CanvasTextureOps.h) so the semantics can never diverge. A masked
    // patch replaces only its masked pixels.
    if (e.encoding == PatchEncoding::Masked) {
        RestoreMaskedIntoTexture(*_registry, _scratchId, patch, eraser, e.x, e.y);
    } else {
        RestoreIntoTexture(*_registry, _scratchId,
                           static_cast<int>(_scratchW), static_cast<int>(_scratchH),
                           patch, e.x, e.y);
    }
    release();
    return true;
}

std::string CanvasRecorder::RenderFrame(size_t index) {
    FlushPendingCaptures();   // replay must see the whole log (#488 P2b)
    if (!_registry || index >= _events.size()) return "";

    size_t from;
    if (_cursor != SIZE_MAX && !_scratchId.empty() && index == _cursor) {
        return _scratchId;
    } else if (_cursor != SIZE_MAX && !_scratchId.empty() && index > _cursor) {
        from = _cursor + 1;   // monotonic fast path: apply only the delta
    } else {
        ReleaseScratch();
        from = 0;             // backward / random seek: rebuild from Base
    }
    for (size_t i = from; i <= index; i++) {
        if (!ApplyEvent(_events[i])) {
            ReleaseScratch();
            return "";
        }
    }
    _cursor = index;
    return _scratchId;
}

size_t CanvasRecorder::ByteSize() const {
    size_t total = 0;
    for (const auto& e : _events) total += e.length;
    return total;
}

size_t CanvasRecorder::ResidentBytes() const {
    size_t total = _tailBytes;
    for (const auto& seg : _segments) if (seg.pending) total += seg.pending->size();
    return total;
}

size_t CanvasRecorder::PendingCropBytes() const {
    size_t total = 0;
    for (const auto& cap : _pending) {
        total += static_cast<size_t>(cap.w) * static_cast<size_t>(cap.h) * 4;
    }
    return total;
}

std::vector<uint32_t> CanvasRecorder::EventTimesMs() const {
    std::vector<uint32_t> out;
    out.reserve(_events.size() + (_pendingLayerOp ? 1 : 0));
    for (const auto& e : _events) out.push_back(e.timeMs);
    // Index-parity with FrameCount: the pending deferred LayerOp is the
    // last frame, at its gesture's settled-tick stamp.
    if (_pendingLayerOp) out.push_back(_pendingLayerOpTimeMs);
    return out;
}

std::vector<uint32_t> CanvasRecorder::QueuedEventTimesMs() const {
    std::vector<uint32_t> out;
    out.reserve(QueuedFrameCount());
    for (const auto& e : _events) out.push_back(e.timeMs);
    // Log order: the encodes in flight are older than every queued crop, and
    // the deferred LayerOp lands after all of them.
    for (const auto& enc : _encoding) out.push_back(enc.meta.timeMs);
    for (const auto& cap : _pending) out.push_back(cap.timeMs);
    for (const auto& h : _held) out.push_back(h.timeMs);
    if (_pendingLayerOp) out.push_back(_pendingLayerOpTimeMs);
    return out;
}

std::vector<uint8_t> CanvasRecorder::Serialize() const {
    if (_events.empty() || IsResuming()) return {};
    return WriteManifest(Inline::All);
}

bool CanvasRecorder::Load(const uint8_t* data, size_t length) {
    Purge();
    if (!ParseLog(data, length)) return false;
    AfterLoad();
    return true;
}

bool CanvasRecorder::ParseLog(const uint8_t* data, size_t length) {
    if (!data || length == 0) return false;
    Reader r{data, length};
    if (r.U32() != kMagic) return false;
    const uint32_t version = r.U32();
    if (IsManifestVersion(version)) return LoadManifest(data, length);
    // v1 blobs (pre-#554) carry no timeMs; their events load with time 0 =
    // "no timing data".
    if (version != 1 && version != 2) return false;
    const uint32_t flags = r.U32();
    const uint32_t count = r.U32();
    if (!r.ok) return false;
    // Plausibility: the count is file-controlled; each event costs at least
    // its fixed header. Without this a corrupt/crafted blob with count near
    // u32-max would make the reserve below throw instead of returning false.
    const size_t headerBytes = version >= 2 ? kEventHeaderBytesV2 : kEventHeaderBytesV1;
    if (count > r.remaining / headerBytes) return false;
    std::vector<Event> events;
    events.reserve(count);
    uint32_t prevTimeMs = 0;
    for (uint32_t i = 0; i < count; i++) {
        Event e;
        e.kind = static_cast<EventKind>(r.U8());
        const uint8_t encoding = r.U8();
        if (encoding > static_cast<uint8_t>(PatchEncoding::Masked)) return false;
        e.encoding = static_cast<PatchEncoding>(encoding);
        r.U16();
        e.x = r.I32(); e.y = r.I32(); e.w = r.I32(); e.h = r.I32();
        e.canvasW = r.U32(); e.canvasH = r.U32();
        if (version >= 2) e.timeMs = r.U32();
        // Sanitize: times are monotone non-decreasing by construction; a
        // crafted/corrupt blob must not smuggle a backward jump into the
        // pacing math.
        if (e.timeMs < prevTimeMs) e.timeMs = prevTimeMs;
        prevTimeMs = e.timeMs;
        const uint32_t len = r.U32();
        if (!r.ok || !r.Bytes(e.bytes, len)) return false;
        if (e.w <= 0 || e.h <= 0 || e.canvasW == 0 || e.canvasH == 0) return false;
        e.length = len;
        events.push_back(std::move(e));
    }
    _events = std::move(events);
    for (const Event& e : _events) _tailBytes += e.length;
    SealLoadedTail();
    _stale = (flags & 1u) != 0;
    _lastFrameHash.clear();   // a blob names no last frame
    return true;
}

void CanvasRecorder::SealLoadedTail() {
    // In segment-sized runs, as if it had been recorded in this session
    // (#766 P1-4): RAM keeps only the last partial run.
    const size_t limit = TimelapseSegments::SegmentBytes();
    size_t run = 0;
    for (size_t i = _tailStart; i < _events.size(); i++) {
        run += _events[i].length;
        if (run >= limit) {
            SealRange(_tailStart, i + 1);
            run = 0;
        }
    }
}

void CanvasRecorder::AfterLoad() {
    // Re-anchor the log clock so appended events continue after the loaded
    // log's last stamp (the closed-doc gap collapses, like Start()).
    _lastTimeMs = _events.empty() ? 0 : _events.back().timeMs;
    _timeOrigin = NowMs() - static_cast<double>(_lastTimeMs);
    _revision++;
}

// Resuming a parked recording

uint64_t CanvasRecorder::BeginResume() {
    if (IsResuming()) return _resumeToken;
    if (!LogEmpty() || !_segments.empty() || !_held.empty() || _pendingLayerOp) return 0;
    // A source picture only decides a first frame, and the parked log has one.
    _sourcePictures.clear();
    _resume = ResumeState::Running;
    _resumeToken = ++_resumeSeq;
    _resumeBaseAtEntry = false;
    _dropResumeBase = false;
    _resumeBaseHash.clear();
    _resumeParkedHash.clear();
    return _resumeToken;
}

void CanvasRecorder::ResumeCopyFailed(uint64_t token) {
    if (_resume == ResumeState::Running && token == _resumeToken) _resume = ResumeState::Waiting;
}

void CanvasRecorder::CancelResume() {
    if (!IsResuming()) return;
    _resume = ResumeState::None;
    _dropResumeBase = false;
    // The new part stands alone: its Base founded the mirror.
    TrustMirror();
    SealIfFull();
}

bool CanvasRecorder::FinishResume(uint64_t token, const uint8_t* data, size_t length, bool* bridgeOwed) {
    if (bridgeOwed) *bridgeOwed = false;
    if (!IsResuming() || (token != 0 && token != _resumeToken)) return false;
    // Nothing seals while resuming, so the new part is all tail.
    if (!_segments.empty()) return false;
    std::vector<Event> recent = std::move(_events);
    _events.clear();
    size_t recentBytes = _tailBytes;
    const bool recentStale = _stale;
    const std::string recentHash = _lastFrameHash;
    _tailBytes = 0;
    _tailStart = 0;
    ReleaseReadCache();
    if (!ParseLog(data, length)) {
        _events = std::move(recent);
        _tailBytes = recentBytes;
        _stale = recentStale;
        _lastFrameHash = recentHash;
        return false;
    }
    const bool parkedStale = _stale;
    const std::string parkedHash = _lastFrameHash;   // ParseLog read it
    const uint32_t shift = _events.empty() ? 0 : _events.back().timeMs;

    // The new part's first capture is its Base. It goes when it is the
    // parked log's last frame, so the log reads as a load at the first paint
    // would have left it: taken before any mutation, the parked log not
    // stale, and its hash the one the parked manifest names. The flags say
    // the canvas should show that frame; only the hash proves it (a save
    // inside a held capture's hold, a capture lost before a save, a log
    // recorded on the other platform). Otherwise it is the jump back onto the
    // canvas, the Bridge. It may still be on its way: then its landing
    // compares (AppendEncoded). Once decided, the mirror it founded is the
    // log's last frame.
    const bool baseMayGo = !parkedStale && _resumeBaseAtEntry && !parkedHash.empty();
    if (!recent.empty()) {
        if (recent.front().kind == EventKind::Base) {
            if (baseMayGo && _resumeBaseHash == parkedHash) {
                recentBytes -= recent.front().length;
                recent.erase(recent.begin());
            } else {
                recent.front().kind = EventKind::Bridge;
            }
            TrustMirror();
        }
    } else if (!_encoding.empty()) {
        if (_encoding.front().meta.kind == EventKind::Base) {
            if (baseMayGo) {
                _dropResumeBase = true;
                _resumeParkedHash = parkedHash;
            } else {
                _encoding.front().meta.kind = EventKind::Bridge;
                TrustMirror();
            }
        }
    } else if (!_pending.empty() && _pending.front().kind == EventKind::Base) {
        if (baseMayGo) {
            _dropResumeBase = true;
            _resumeParkedHash = parkedHash;
        } else {
            _pending.front().kind = EventKind::Bridge;   // it founds a trusted mirror as it materializes
        }
    }

    // The new part's clock continues the parked log's, as after a Load.
    auto later = [shift](uint32_t t) {
        return t > UINT32_MAX - shift ? UINT32_MAX : t + shift;
    };
    for (Event& e : recent) e.timeMs = later(e.timeMs);
    for (PendingCapture& cap : _pending) cap.timeMs = later(cap.timeMs);
    for (InFlightEncode& enc : _encoding) enc.meta.timeMs = later(enc.meta.timeMs);
    for (HeldCapture& h : _held) h.timeMs = later(h.timeMs);
    if (_pendingLayerOp) _pendingLayerOpTimeMs = later(_pendingLayerOpTimeMs);
    _lastTimeMs = later(_lastTimeMs);
    _timeOrigin -= static_cast<double>(shift);

    // The parked log's last frame is the log's while nothing new has landed.
    if (!recent.empty()) _lastFrameHash.clear();
    for (Event& e : recent) _events.push_back(std::move(e));
    _tailBytes += recentBytes;
    // A stale parked log is resolved by the new part's first frame; with
    // none, it stays stale, and an armed recorder owes the Bridge now.
    const bool fresh = !recent.empty() || !_pending.empty() || !_encoding.empty() || !_held.empty();
    _stale = recentStale || (parkedStale && !fresh);
    if (_stale && _recording && !fresh) {
        _stale = false;
        if (bridgeOwed) *bridgeOwed = true;
    }
    _resume = ResumeState::Done;
    _revision++;
    ReleaseScratch();
    SealIfFull();
    return true;
}

// Segmented persistence (#766 P1-4)

namespace {

bool IsHexHash(const std::string& h) {
    if (h.size() != kHashChars) return false;
    for (char ch : h) {
        if (!((ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f'))) return false;
    }
    return true;
}

// The segment list of a v3 manifest, read without loading its events.
// Empty when `data` is not a v3 manifest.
std::vector<std::pair<std::string, uint32_t>> ManifestSegments(const uint8_t* data, size_t length) {
    std::vector<std::pair<std::string, uint32_t>> out;
    if (!data) return out;
    Reader r{data, length};
    if (r.U32() != kMagic) return out;
    const uint32_t version = r.U32();
    if (!IsManifestVersion(version)) return out;
    r.U32();                                  // flags
    r.U32();                                  // eventCount
    const uint32_t segCount = r.U32();
    if (version == kManifestVersion) r.Skip(kHashChars);   // lastFrame
    if (!r.ok || segCount > r.remaining / kSegmentRecordBytes) return out;
    for (uint32_t i = 0; i < segCount; i++) {
        std::vector<uint8_t> h;
        if (!r.Bytes(h, kHashChars)) return {};
        const uint32_t bytes = r.U32();
        std::string hash(h.begin(), h.end());
        if (!r.ok || !IsHexHash(hash)) return {};
        out.emplace_back(std::move(hash), bytes);
    }
    return out;
}

} // namespace

bool CanvasRecorder::AddSourcePicture(BlobStore& store, const std::string& assetId) {
    // Resuming: the parked log decided the first frame, and reading the
    // picture would put a document read on the first paint.
    if (IsResuming()) return false;
    const std::optional<AssetMeta> meta = store.GetAsset(assetId);
    if (!meta || !IsHexHash(meta->hash)) return false;
    // Offered at the first paint: its file comes, or came, by its own read.
    if (HasSourcePicture(meta->hash)) return true;
    // In the current folder: an earlier one (a recovered session's) may go.
    if (!_segmentFolder->HasInCurrent(meta->hash)) {
        const std::optional<std::vector<uint8_t>> bytes = store.ReadAsset(assetId);
        if (!bytes || !_segmentFolder->WriteNamed(meta->hash, *bytes)) return false;
    }
    _sourcePictures.push_back(std::make_shared<TimelapseSourcePicture>(meta->hash));
    return true;
}

bool CanvasRecorder::OfferSourcePicture(const std::string& docPath, const std::string& assetId,
                                        const std::string& hash) {
    if (IsResuming() || docPath.empty() || assetId.empty() || !IsHexHash(hash)) return false;
    if (HasSourcePicture(hash)) return true;
    auto source = std::make_shared<TimelapseSourcePicture>(hash, docPath, assetId);
    _sourcePictures.push_back(source);
    // Read now, so the first frame's encode seldom waits. Without a queue
    // the first encode that needs it reads it (the synchronous path).
    if (_taskQueue) {
        std::shared_ptr<TimelapseSegments> folder = _segmentFolder;
        _taskQueue->Submit<bool>([source, folder]() { return source->Ensure(*folder); },
                                 [](bool) {}, nullptr, "timelapse-source-read");
    }
    return true;
}

bool CanvasRecorder::HasSourcePicture(const std::string& hash) const {
    return std::any_of(_sourcePictures.begin(), _sourcePictures.end(),
                       [&](const std::shared_ptr<TimelapseSourcePicture>& s) { return s->hash == hash; });
}

size_t CanvasRecorder::ReferenceLeadingSources() {
    if (_sourcePictures.empty() || !_registry || IsResuming()) return 0;
    size_t converted = 0;
    while (_tailStart < _events.size()) {
        Event& e = _events[_tailStart];
        const bool wholeCanvas = e.x == 0 && e.y == 0 && e.w > 0 && e.h > 0
            && static_cast<uint32_t>(e.w) == e.canvasW && static_cast<uint32_t>(e.h) == e.canvasH;
        if (e.encoding != PatchEncoding::Png || e.segment >= 0 || !wholeCanvas || e.bytes.empty()) break;
        const DecodedImage img = _registry->DecodeImageFromData(e.bytes.data(), e.bytes.size());
        if (img.width != e.w || img.height != e.h || img.pixels.size() != PatchBytes(e.w, e.h)) break;
        uint32_t length = 0;
        const std::string hash = MatchSourcePicture(_sourcePictures, *_segmentFolder, *_registry,
                                                    img.pixels.data(), e.w, e.h, length);
        if (hash.empty()) break;
        // Its own segment, last in the list: every sealed event comes
        // before the tail, so the order holds (AppendReference).
        Segment seg;
        seg.hash = hash;   // its file is in the folder (AddSourcePicture)
        seg.bytes = length;
        _tailBytes -= e.length;
        std::vector<uint8_t>().swap(e.bytes);
        e.segment = static_cast<int32_t>(_segments.size());
        e.offset = 0;
        e.length = length;
        _segments.push_back(std::move(seg));
        _tailStart++;
        converted++;
    }
    if (converted) _revision++;
    return converted;
}

int CanvasRecorder::ReferenceStoredSources(TextureRegistry& registry, std::shared_ptr<TimelapseSegments> folder,
                                           BlobStore& store, const std::string& nodeId,
                                           const std::vector<std::string>& sourceAssetIds) {
    if (nodeId.empty() || sourceAssetIds.empty()) return 0;
    const std::optional<std::vector<uint8_t>> manifest = store.ReadAsset(ManifestAssetId(nodeId));
    if (!manifest) return 0;
    Reader r{manifest->data(), manifest->size()};
    const uint32_t magic = r.U32(), version = r.U32();
    r.U32(); r.U32();   // flags, event count
    const uint32_t segments = r.U32();
    if (!r.ok || magic != kMagic || !IsManifestVersion(version) || segments != 0) return 0;
    CanvasRecorder rec(&registry, nullptr, std::move(folder));
    if (!rec.Load(manifest->data(), manifest->size())) return 0;
    for (const std::string& id : sourceAssetIds) rec.AddSourcePicture(store, id);
    const size_t converted = rec.ReferenceLeadingSources();
    if (converted == 0) return 0;
    return rec.SaveTo(store, nodeId) ? static_cast<int>(converted) : -1;
}

std::vector<uint8_t> CanvasRecorder::SerializeManifest() const {
    if (_events.empty()) return {};
    return WriteManifest(Inline::Tail);
}

std::vector<uint8_t> CanvasRecorder::WriteManifest(Inline mode) const {
    // Each segment's index in the manifest, -1 for one it does not name.
    std::vector<int32_t> named(_segments.size(), -1);
    int32_t namedCount = 0;
    for (size_t i = 0; i < _segments.size() && mode != Inline::All; i++) {
        if (mode == Inline::Tail || !_segments[i].hash.empty()) named[i] = namedCount++;
    }
    Writer w;
    w.U32(kMagic);
    w.U32(kManifestVersion);
    w.U32(_stale ? 1u : 0u);
    w.U32(static_cast<uint32_t>(_events.size()));
    w.U32(static_cast<uint32_t>(namedCount));
    const std::string lastFrame = g_lastFrameHashes.load() ? LastFrameHash() : std::string{};
    if (lastFrame.empty()) w.out.insert(w.out.end(), kHashChars, uint8_t{0});
    else w.out.insert(w.out.end(), lastFrame.begin(), lastFrame.end());
    for (size_t i = 0; i < _segments.size(); i++) {
        if (named[i] < 0) continue;
        const Segment& seg = _segments[i];
        // A segment whose file write failed has no hash yet: hash it here
        // (rare: disk full), from the bytes it still holds.
        std::string hash = seg.hash;
        if (hash.empty() && seg.pending) hash = Sha256::Compute(*seg.pending);
        if (!IsHexHash(hash)) return {};
        w.out.insert(w.out.end(), hash.begin(), hash.end());
        w.U32(seg.bytes);
    }
    for (const auto& e : _events) {
        const int32_t segment = e.segment >= 0 && static_cast<size_t>(e.segment) < named.size() ? named[e.segment] : -1;
        const bool inlined = segment < 0;
        PayloadView bytes{e.bytes.data(), e.bytes.size()};
        if (inlined && e.segment >= 0) {
            // A sealed event reads back from its segment. A missing segment
            // file makes the blob unwritable rather than silently short.
            bytes = Payload(e);
            if (!bytes.data && e.length > 0) {
                ReleaseReadCache();
                return {};
            }
        }
        w.U8(static_cast<uint8_t>(e.kind));
        w.U8(static_cast<uint8_t>(e.encoding));
        w.U16(0);
        w.I32(e.x); w.I32(e.y); w.I32(e.w); w.I32(e.h);
        w.U32(e.canvasW); w.U32(e.canvasH);
        w.U32(e.timeMs);
        w.I32(segment);
        w.U32(inlined ? 0 : e.offset);
        w.U32(inlined ? static_cast<uint32_t>(bytes.size) : e.length);
        if (inlined && bytes.size) w.out.insert(w.out.end(), bytes.data, bytes.data + bytes.size);
    }
    if (mode == Inline::All) ReleaseReadCache();
    return std::move(w.out);
}

bool CanvasRecorder::SaveTo(BlobStore& store, const std::string& nodeId) {
    // Resuming: written, it would replace the parked recording with the
    // new part alone, and delete the parked segments.
    if (nodeId.empty() || _events.empty() || IsResuming()) return false;
    // Hashes first: every segment written to the folder (or hashed in RAM).
    FinishSegmentWrites();
    const std::vector<uint8_t> manifest = SerializeManifest();
    if (manifest.empty()) return false;
    const auto segs = ManifestSegments(manifest.data(), manifest.size());
    if (segs.size() != _segments.size()) return false;

    // 1. Segments the store lacks. Content-addressed: one already there
    //    holds these exact bytes, so a repeat save writes only new ones.
    std::vector<uint8_t> bytes;
    for (size_t i = 0; i < segs.size(); i++) {
        const std::string id = SegmentAssetId(nodeId, segs[i].first);
        if (store.HasAsset(id)) continue;
        // Bytes the store already holds (a segment that IS an imported
        // picture): one more name for that blob, nothing read or written.
        if (store.AliasBlob(id, "timelapseSegment", segs[i].first)) continue;
        const Segment& seg = _segments[i];
        const std::vector<uint8_t>* src = seg.pending.get();
        if (!src) {
            if (!_segmentFolder->Read(segs[i].first, bytes)) {
                fprintf(stderr, "[CanvasRecorder] save: segment %s missing from the folder\n", segs[i].first.c_str());
                return false;
            }
            src = &bytes;
        }
        if (!store.WriteAsset(id, "timelapseSegment", *src)) return false;
    }
    std::vector<uint8_t>().swap(bytes);

    // 2. The manifest, last: it names only segments the store now has.
    if (!store.WriteAsset(ManifestAssetId(nodeId), "timelapse", manifest)) return false;

    // 3. This node's segments the manifest does not name (a purge, or a
    //    log replaced by a load). The id's tail must be exactly "-<hash>"
    //    so node "a" never matches node "a-b"'s segments.
    const std::string prefix = "tlseg-" + nodeId + "-";
    std::vector<std::string> keep;
    keep.reserve(segs.size());
    for (const auto& s : segs) keep.push_back(s.first);
    for (const AssetMeta& meta : store.ListAssets()) {
        if (meta.id.size() != prefix.size() + kHashChars) continue;
        if (meta.id.compare(0, prefix.size(), prefix) != 0) continue;
        const std::string hash = meta.id.substr(prefix.size());
        if (!IsHexHash(hash)) continue;
        if (std::find(keep.begin(), keep.end(), hash) == keep.end()) store.DeleteAsset(meta.id);
    }
    return true;
}

bool CanvasRecorder::SaveManifestTo(BlobStore& store, const std::string& nodeId) {
    if (nodeId.empty() || _events.empty() || IsResuming()) return false;
    // It names files only: each must exist first, and one whose write failed
    // goes inline (recovery finds no file to import).
    FinishSegmentWrites();
    const std::vector<uint8_t> manifest = WriteManifest(Inline::Unwritten);
    if (manifest.empty()) return false;
    if (!store.WriteAsset(ManifestAssetId(nodeId), "timelapse", manifest)) return false;
    TimelapseSegments::KillPointForTests("manifest-written");
    return true;
}

bool CanvasRecorder::SaveParkedTo(TimelapseSegments& folder, BlobStore& store, const std::string& nodeId,
                                  const uint8_t* manifest, size_t length, bool manifestOnly) {
    if (nodeId.empty() || !manifest || length < 20) return false;
    Reader header{manifest, length};
    if (header.U32() != kMagic || !IsManifestVersion(header.U32())) return false;
    const auto segs = ManifestSegments(manifest, length);
    if (!manifestOnly) {
        std::vector<uint8_t> bytes;
        for (const auto& [hash, size] : segs) {
            const std::string id = SegmentAssetId(nodeId, hash);
            if (store.HasAsset(id)) continue;
            if (store.AliasBlob(id, "timelapseSegment", hash)) continue;
            if (!folder.Read(hash, bytes) || bytes.size() != size) {
                fprintf(stderr, "[CanvasRecorder] parked recording %s: segment %s unreadable\n", nodeId.c_str(), hash.c_str());
                return false;
            }
            if (!store.WriteAsset(id, "timelapseSegment", bytes)) return false;
        }
    }
    const std::vector<uint8_t> bytes(manifest, manifest + length);
    if (!store.WriteAsset(ManifestAssetId(nodeId), "timelapse", bytes)) return false;
    if (manifestOnly) TimelapseSegments::KillPointForTests("manifest-written");
    return true;
}

size_t CanvasRecorder::ImportSegments(TimelapseSegments& folder, BlobStore& store, const std::string& nodeId,
                                      const std::string& extraFolder, bool verifyHashes,
                                      std::vector<uint8_t>* manifestOut) {
    auto manifest = store.ReadAsset(ManifestAssetId(nodeId));
    if (!manifest) return 0;
    const auto segs = ManifestSegments(manifest->data(), manifest->size());
    size_t missing = 0;
    for (const auto& [hash, size] : segs) {
        if (folder.HasInCurrent(hash)) continue;
        // From the document: the store hashed these bytes when it wrote
        // them (BlobStore is SHA-256 content-addressed), so a matching
        // stored hash is the segment's name already. No second hash: it
        // was ~1 s of a 2 s open for a 600 MB recording.
        const std::string id = SegmentAssetId(nodeId, hash);
        const std::optional<AssetMeta> meta = verifyHashes ? std::nullopt : store.GetAsset(id);
        if (meta && meta->hash == hash && meta->byteSize == size) {
            const std::optional<std::vector<uint8_t>> stored = store.ReadAsset(id);
            if (stored && stored->size() == size && folder.WriteNamed(hash, *stored)) continue;
        }
        std::optional<std::vector<uint8_t>> bytes = store.ReadAsset(id);
        if (!bytes && !extraFolder.empty()) {
            std::vector<uint8_t> fromFile;
            const std::string path = extraFolder + "/" + hash + ".tlseg";
            auto read = GetFileSystem().ReadFile(path);
            if (const auto* text = std::get_if<std::string>(&read)) {
                fromFile.assign(text->begin(), text->end());
                bytes = std::move(fromFile);
            }
        }
        // Content-addressed: bytes that do not hash to their name are not
        // that segment, whatever the store says.
        if (!bytes || bytes->size() != size || folder.Write(*bytes) != hash) {
            missing++;
            continue;
        }
    }
    if (manifestOut) *manifestOut = std::move(*manifest);
    return missing;
}

std::optional<CanvasRecorder::Peek> CanvasRecorder::PeekBytes(const uint8_t* data, size_t length) {
    if (!data) return std::nullopt;
    Reader r{data, length};
    if (r.U32() != kMagic) return std::nullopt;
    const uint32_t version = r.U32();
    if (version < 1 || version > kManifestVersion) return std::nullopt;
    const bool manifest = IsManifestVersion(version);
    const uint32_t flags = r.U32();
    const uint32_t count = r.U32();
    if (manifest) {
        const uint32_t segCount = r.U32();
        if (version == kManifestVersion) r.Skip(kHashChars);   // lastFrame
        if (!r.ok || segCount > r.remaining / kSegmentRecordBytes) return std::nullopt;
        r.p += segCount * kSegmentRecordBytes;
        r.remaining -= segCount * kSegmentRecordBytes;
    }
    const size_t headerBytes = manifest ? kEventHeaderBytesV3
        : version == 2 ? kEventHeaderBytesV2 : kEventHeaderBytesV1;
    if (!r.ok || count > r.remaining / headerBytes) return std::nullopt;
    Peek out;
    out.frames = count;
    out.stale = (flags & 1u) != 0;
    out.timesMs.reserve(count);
    uint32_t prevTimeMs = 0;
    for (uint32_t i = 0; i < count; i++) {
        // Load's / LoadManifest's event header, field for field.
        r.U8(); r.U8(); r.U16();
        r.I32(); r.I32(); r.I32(); r.I32();
        r.U32(); r.U32();
        uint32_t timeMs = version >= 2 ? r.U32() : 0;
        if (timeMs < prevTimeMs) timeMs = prevTimeMs;
        prevTimeMs = timeMs;
        int32_t segment = -1;
        if (manifest) { segment = r.I32(); r.U32(); }
        const uint32_t len = r.U32();
        if (!r.ok) return std::nullopt;
        if (segment < 0) {
            if (r.remaining < len) return std::nullopt;
            r.p += len;
            r.remaining -= len;
        }
        out.byteSize += len;
        out.timesMs.push_back(timeMs);
    }
    return out;
}

std::optional<CanvasRecorder::Peek> CanvasRecorder::PeekIn(BlobStore& store, const std::string& nodeId) {
    const auto manifest = store.ReadAsset(ManifestAssetId(nodeId));
    if (!manifest) return std::nullopt;
    return PeekBytes(manifest->data(), manifest->size());
}

bool CanvasRecorder::LoadManifest(const uint8_t* data, size_t length) {
    const auto segs = ManifestSegments(data, length);
    Reader r{data, length};
    r.U32();                                  // magic (checked by Load)
    const uint32_t version = r.U32();
    const uint32_t flags = r.U32();
    const uint32_t count = r.U32();
    const uint32_t segCount = r.U32();
    std::vector<uint8_t> lastFrame;   // v3 names none; zeros: none known
    if (version == kManifestVersion && !r.Bytes(lastFrame, kHashChars)) return false;
    if (!r.ok || segCount != segs.size()) return false;
    r.p += segCount * kSegmentRecordBytes;
    r.remaining -= segCount * kSegmentRecordBytes;
    // Every segment must be in the folder (ImportSegments put it there):
    // a missing one fails the whole load, which leaves the bytes parked
    // and the document's recording untouched, never a half log.
    for (const auto& s : segs) {
        if (!_segmentFolder->Has(s.first)) {
            fprintf(stderr, "[CanvasRecorder] load: segment %s missing\n", s.first.c_str());
            return false;
        }
    }
    if (count > r.remaining / kEventHeaderBytesV3) return false;
    std::vector<Event> events;
    events.reserve(count);
    uint32_t prevTimeMs = 0;
    size_t tailFrom = count;   // the first inline event: the tail
    for (uint32_t i = 0; i < count; i++) {
        Event e;
        e.kind = static_cast<EventKind>(r.U8());
        const uint8_t encoding = r.U8();
        if (encoding > static_cast<uint8_t>(PatchEncoding::Masked)) return false;
        e.encoding = static_cast<PatchEncoding>(encoding);
        r.U16();
        e.x = r.I32(); e.y = r.I32(); e.w = r.I32(); e.h = r.I32();
        e.canvasW = r.U32(); e.canvasH = r.U32();
        e.timeMs = r.U32();
        if (e.timeMs < prevTimeMs) e.timeMs = prevTimeMs;
        prevTimeMs = e.timeMs;
        e.segment = r.I32();
        e.offset = r.U32();
        e.length = r.U32();
        if (!r.ok) return false;
        if (e.w <= 0 || e.h <= 0 || e.canvasW == 0 || e.canvasH == 0) return false;
        if (e.segment < 0) {
            if (!r.Bytes(e.bytes, e.length)) return false;
            if (tailFrom == count) tailFrom = i;
        } else {
            // Sealed events come before the tail and stay inside their segment.
            if (tailFrom != count) return false;
            if (static_cast<size_t>(e.segment) >= segs.size()) return false;
            if (static_cast<uint64_t>(e.offset) + e.length > segs[static_cast<size_t>(e.segment)].second) return false;
        }
        events.push_back(std::move(e));
    }
    _events = std::move(events);
    for (const auto& s : segs) {
        Segment seg;
        seg.hash = s.first;
        seg.bytes = s.second;
        _segments.push_back(std::move(seg));
    }
    _tailStart = tailFrom == count ? _events.size() : tailFrom;
    for (size_t i = _tailStart; i < _events.size(); i++) _tailBytes += _events[i].length;
    SealLoadedTail();   // a Serialize blob is all tail
    _stale = (flags & 1u) != 0;
    const std::string named(lastFrame.begin(), lastFrame.end());
    _lastFrameHash = IsHexHash(named) ? named : std::string{};
    return true;
}

} // namespace magerie
