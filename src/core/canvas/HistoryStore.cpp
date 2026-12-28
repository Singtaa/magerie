#include "canvas/HistoryStore.h"

#include "runtime/ProcessCacheDir.h"
#include "canvas/Canvas.h"
#include "fs/FileSystem.h"
#include "fs/LongPath.h"
#include "renderer/TextureRegistry.h"

#include <webp/decode.h>
#include <webp/encode.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <climits>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <system_error>
#include <thread>

namespace magerie {

namespace {
std::atomic<bool> g_counting{false};
std::thread::id g_countedThread;   // written before g_counting is set
std::atomic<uint64_t> g_countedEncodes{0};
std::atomic<uint64_t> g_countedSyncReadbacks{0};
std::atomic<uint64_t> g_countedWaits{0};
std::atomic<uint64_t> g_copies{0};
std::atomic<uint64_t> g_peakGpu{0};
std::atomic<uint64_t> g_peakPendingEncode{0};
std::atomic<uint32_t> g_encodeDelayMs{0};
bool OnCountedThread() { return g_counting.load() && std::this_thread::get_id() == g_countedThread; }
}

void HistoryStore::CountThreadWorkForTests(bool on) {
    g_counting = false;
    g_countedEncodes = 0;
    g_countedSyncReadbacks = 0;
    g_countedWaits = 0;
    g_countedThread = std::this_thread::get_id();
    g_counting = on;
}

HistoryStore::CountedWork HistoryStore::CountedWorkForTests() {
    return { g_countedEncodes.load(), g_countedSyncReadbacks.load(), g_countedWaits.load() };
}

void HistoryStore::CountSyncReadback() {
    if (OnCountedThread()) g_countedSyncReadbacks++;
}

HistoryStore::Stats HistoryStore::StatsForTests() {
    return { g_copies.load(), g_peakGpu.load(), g_peakPendingEncode.load() };
}

void HistoryStore::ResetStatsForTests() {
    g_copies = 0;
    g_peakGpu = 0;
    g_peakPendingEncode = 0;
}

void HistoryStore::CountCopy() { g_copies++; }

void HistoryStore::SetEncodeDelayForTests(uint32_t ms) { g_encodeDelayMs = ms; }

// Codec

static bool EncodeRows(const uint8_t* px, int w, int h, size_t rowBytes, bool bgra, std::vector<uint8_t>& out) {
    if (OnCountedThread()) g_countedEncodes++;
    out.clear();
    if (!px || w <= 0 || h <= 0 || rowBytes < static_cast<size_t>(w) * 4) return false;
    WebPConfig config;
    if (!WebPConfigInit(&config)) return false;
    config.lossless = 1;
    config.exact = 1;        // keep RGB under zero alpha: premultiplied bytes round-trip
    config.method = 0;       // fastest; measured ~4.8x on painted layers
    config.quality = 25;
    WebPPicture pic;
    if (!WebPPictureInit(&pic)) return false;
    pic.use_argb = 1;
    pic.width = w;
    pic.height = h;
    WebPMemoryWriter writer;
    WebPMemoryWriterInit(&writer);
    pic.writer = WebPMemoryWrite;
    pic.custom_ptr = &writer;
    const int stride = static_cast<int>(rowBytes);
    bool ok = (bgra ? WebPPictureImportBGRA(&pic, px, stride) : WebPPictureImportRGBA(&pic, px, stride))
        && WebPEncode(&config, &pic);
    if (ok) out.assign(writer.mem, writer.mem + writer.size);
    WebPPictureFree(&pic);
    WebPMemoryWriterClear(&writer);
    return ok;
}

bool EncodeHistoryPixels(const uint8_t* rgba, int w, int h, std::vector<uint8_t>& out) {
    return EncodeRows(rgba, w, h, static_cast<size_t>(w) * 4, false, out);
}

bool EncodeHistoryPixels(const IRenderer::ReadbackView& px, std::vector<uint8_t>& out) {
    return EncodeRows(px.data, px.width, px.height, px.rowBytes,
                      px.format == IRenderer::ReadbackFormat::BGRA8, out);
}

IRenderer::ReadbackView HistoryPixelsView(std::vector<uint8_t> rgba, int w, int h) {
    auto bytes = std::make_shared<const std::vector<uint8_t>>(std::move(rgba));
    IRenderer::ReadbackView v;
    v.data = bytes->data();
    v.rowBytes = static_cast<size_t>(w) * 4;
    v.width = w;
    v.height = h;
    v.owner = std::move(bytes);
    return v;
}

bool DecodeHistoryPixels(const uint8_t* data, size_t n, int w, int h, std::vector<uint8_t>& out) {
    if (!data || n == 0 || w <= 0 || h <= 0) return false;
    int dw = 0, dh = 0;
    if (!WebPGetInfo(data, n, &dw, &dh) || dw != w || dh != h) return false;
    out.resize(static_cast<size_t>(w) * static_cast<size_t>(h) * 4);
    // MODE_RGBA: the stored bytes as they are (no premultiply on decode).
    return WebPDecodeRGBAInto(data, n, out.data(), out.size(), w * 4) != nullptr;
}

// Spill file

HistorySpill::HistorySpill() {
    // <temp>/magerie-history/<pid>; a dead process's folder is pruned here.
    _folder = ProcessCacheDir::For(GetFileSystem().TempDir(), "magerie-history");
    RefreshFreeBytes();
}

void HistorySpill::RefreshFreeBytes() {
    if (_folder.empty()) return;
    std::error_code ec;
    const std::filesystem::space_info info = std::filesystem::space(OsFsPath(_folder), ec);
    _freeBytes = ec ? UINT64_MAX : static_cast<uint64_t>(info.available);
}

HistorySpill::~HistorySpill() {
    if (_folder.empty()) return;
    std::error_code ec;
    std::filesystem::remove_all(OsFsPath(_folder), ec);
}

std::string HistorySpill::SegmentPath(uint32_t index) const {
    return _folder + "/seg-" + std::to_string(index) + ".bin";
}

bool HistorySpill::Reserve(uint32_t length, Range& out) {
    if (_folder.empty() || length == 0) return false;
    if (_segments.empty() || !_segments.back().open ||
        _segments.back().size + length > kSegmentBytes) {
        if (!_segments.empty()) {
            _segments.back().open = false;
            MaybeDelete(static_cast<uint32_t>(_segments.size() - 1));
        }
        // Create the file now (main thread), so a worker only ever opens
        // an existing one for an in-place write.
        std::ofstream create(OsFsPath(SegmentPath(static_cast<uint32_t>(_segments.size()))),
                             std::ios::binary | std::ios::trunc);
        if (!create) return false;
        _segments.push_back(Segment{});
        RefreshFreeBytes();
    }
    Segment& seg = _segments.back();
    out.segment = static_cast<uint32_t>(_segments.size() - 1);
    out.offset = seg.size;
    out.length = length;
    seg.size += length;
    seg.live += length;
    _liveBytes += length;
    return true;
}

bool HistorySpill::Write(const Range& r, const uint8_t* data, size_t n) const {
    if (_folder.empty() || !data || n != r.length) return false;
    std::fstream f(OsFsPath(SegmentPath(r.segment)), std::ios::binary | std::ios::in | std::ios::out);
    if (!f) return false;
    f.seekp(static_cast<std::streamoff>(r.offset));
    f.write(reinterpret_cast<const char*>(data), static_cast<std::streamsize>(n));
    f.flush();
    return static_cast<bool>(f);
}

bool HistorySpill::Read(const Range& r, std::vector<uint8_t>& out) const {
    if (_folder.empty()) return false;
    std::ifstream f(OsFsPath(SegmentPath(r.segment)), std::ios::binary);
    if (!f) return false;
    f.seekg(static_cast<std::streamoff>(r.offset));
    out.resize(r.length);
    f.read(reinterpret_cast<char*>(out.data()), static_cast<std::streamsize>(r.length));
    return static_cast<bool>(f);
}

void HistorySpill::BeginWrite(const Range& r) {
    if (r.segment < _segments.size()) _segments[r.segment].writes++;
}

void HistorySpill::EndWrite(const Range& r) {
    if (r.segment >= _segments.size()) return;
    _segments[r.segment].writes--;
    MaybeDelete(r.segment);
}

void HistorySpill::Free(const Range& r) {
    if (r.segment >= _segments.size()) return;
    Segment& seg = _segments[r.segment];
    seg.live -= std::min<uint64_t>(seg.live, r.length);
    _liveBytes -= std::min<uint64_t>(_liveBytes, r.length);
    MaybeDelete(r.segment);
}

void HistorySpill::MaybeDelete(uint32_t index) {
    Segment& seg = _segments[index];
    // The open segment keeps taking writes; a closed one goes as soon as
    // nothing in it is live (history frees oldest first, so segments empty
    // in the order they filled).
    if (seg.open || seg.live > 0 || seg.writes > 0 || seg.size == 0) return;
    std::error_code ec;
    std::filesystem::remove(OsFsPath(SegmentPath(index)), ec);
    seg.size = 0;
}

// Stored pixels

StoredHistoryPixels::~StoredHistoryPixels() {
    if (onDisk && spill) spill->Free(range);
}

size_t StoredHistoryPixels::MemoryBytes() const {
    return RawBytes() + (encoded ? encoded->size() : 0);
}

bool StoredHistoryPixels::Pixels(std::vector<uint8_t>& out) const {
    if (raw.data) {
        out.resize(static_cast<size_t>(raw.width) * raw.height * 4);
        TextureRegistry::CopyReadbackToRGBA(raw, out.data());
        return true;
    }
    if (encoded) return DecodeHistoryPixels(encoded->data(), encoded->size(), w, h, out);
    if (onDisk && spill) {
        std::vector<uint8_t> bytes;
        if (!spill->Read(range, bytes)) return false;
        return DecodeHistoryPixels(bytes.data(), bytes.size(), w, h, out);
    }
    return false;
}

// Store

HistoryStore::HistoryStore(ForEachCanvas forEachCanvas)
    : _forEachCanvas(std::move(forEachCanvas)) {}

HistoryStore::~HistoryStore() = default;

uint64_t HistoryStore::EffectiveDiskBudget() const {
    if (!_spill || _spill->FreeBytes() == UINT64_MAX) return _budgets.disk;
    const uint64_t volume = _spill->FreeBytes() + _spill->LiveBytes();
    return std::min(_budgets.disk, volume / 4);
}

std::shared_ptr<HistorySpill> HistoryStore::Spill() {
    if (!_spill) _spill = std::make_shared<HistorySpill>();
    return _spill;
}

bool HistoryStore::Step(bool inlineWork, bool gpuOnly) {
    if (!_forEachCanvas) return false;
    // The push lands copies once, before its steps (AfterPush).
    bool landed = false;
    if (!gpuOnly) {
        _forEachCanvas([&](Canvas& c) { if (c.LandHistoryCopies(*this, inlineWork, inlineWork)) landed = true; });
    }
    uint64_t gpu = 0, copying = 0, memory = 0, disk = 0, pendingEncode = 0;
    Canvas* demote = nullptr; uint64_t demoteStamp = UINT64_MAX;
    Canvas* spill  = nullptr; uint64_t spillStamp  = UINT64_MAX;
    Canvas* drop   = nullptr; uint64_t dropStamp   = UINT64_MAX;
    _forEachCanvas([&](Canvas& c) {
        const Canvas::HistoryTierUsage u = c.HistoryTiers();
        gpu += u.gpuBytes; copying += u.copyingBytes; memory += u.memoryBytes; disk += u.diskBytes;
        pendingEncode += u.pendingEncodeBytes;
        if (u.oldestGpuStamp < demoteStamp)    { demoteStamp = u.oldestGpuStamp;    demote = &c; }
        if (u.oldestMemoryStamp < spillStamp)  { spillStamp  = u.oldestMemoryStamp; spill  = &c; }
        if (u.oldestUndoStamp < dropStamp)     { dropStamp   = u.oldestUndoStamp;   drop   = &c; }
    });
    // A copy on its way already counts as gone from the GPU tier.
    if (gpu - copying > _budgets.gpu && demote) {
        if (inlineWork) {
            if (demote->DemoteOldestHistoryEntry(*this, /* inlineEncode */ true)) return true;
        } else if (copying + pendingEncode <= kMaxPendingEncodeBytes) {
            if (demote->QueueOldestHistoryCopy()) return true;
            // Not one it can copy: read it back here, never in a commit.
            if (!gpuOnly && demote->DemoteOldestHistoryEntry(*this, /* inlineEncode */ false)) return true;
        }
    }
    if (gpuOnly) return landed;
    if (memory > _budgets.memory && spill) {
        if (spill->SpillOldestHistoryEntry(*this, inlineWork)) return true;
        // No spill folder (or the write failed): memory is the last tier.
        if (drop) return drop->DropOldestHistoryEntry();
    }
    if (disk > EffectiveDiskBudget() && drop) return drop->DropOldestHistoryEntry();
    return landed;
}

bool HistoryStore::DrainStep() {
    const bool did = Step(/* inlineWork */ false);
    _lastStepDidWork = did;
    _pushedSinceDrain = false;
    _laneSignal->landed = false;
    return did;
}

bool HistoryStore::WantsStep() const {
    if (_pushedSinceDrain || _lastStepDidWork || _laneSignal->landed) return true;
    bool copies = false;
    if (_forEachCanvas) _forEachCanvas([&](Canvas& c) { if (c.HasHistoryCopies()) copies = true; });
    return copies;
}

void HistoryStore::Settle() {
    if (_forEachCanvas) _forEachCanvas([this](Canvas& c) {
        c.LandHistoryCopies(*this, /* wait */ true, /* inlineEncode */ true);
        c.FinishPendingHistoryEncodes();
    });
    // Each step moves or drops one entry, so this ends; the bound is a
    // backstop against a canvas that keeps reporting an unmovable entry.
    for (int i = 0; i < 1 << 20 && Step(true); i++) {}
}

HistoryStore::Usage HistoryStore::MeasureGpu() const {
    Usage u;
    if (_forEachCanvas) _forEachCanvas([&](Canvas& c) {
        const Canvas::HistoryTierUsage t = c.HistoryTiers();
        u.gpu += t.gpuBytes;
        u.movable += t.gpuBytes - t.resizeBytes;
        u.copying += t.copyingBytes;
        u.pendingEncode += t.pendingEncodeBytes;
    });
    g_peakGpu = std::max(g_peakGpu.load(), u.gpu);
    g_peakPendingEncode = std::max(g_peakPendingEncode.load(), u.pendingEncode);
    return u;
}

void HistoryStore::AfterPush() {
    _pushedSinceDrain = true;
    MeasureGpu();   // the peaks, with the new entry and every copy still on the GPU
    // Encodes and spill writes the lane finished (pointer swaps), and the
    // copies that are done.
    if (_tasks) _tasks->ProcessCompletions(0);
    if (_forEachCanvas) _forEachCanvas([this](Canvas& c) { c.LandHistoryCopies(*this, false, false); });
    for (int i = 0; i < 1 << 20 && Step(/* inlineWork */ false, /* gpuOnly */ true); i++) {}
    // Resize entries never leave the GPU, so they are not what this bounds.
    bool waited = false;
    while (MeasureGpu().movable > 2 * _budgets.gpu && WaitForLane()) {
        if (!waited && OnCountedThread()) g_countedWaits++;
        waited = true;
        for (int i = 0; i < 1 << 20 && Step(false, true); i++) {}
    }
}

bool HistoryStore::WaitForLane() {
    if (!_forEachCanvas) return false;
    bool copies = false;
    _forEachCanvas([&](Canvas& c) { if (c.HasHistoryCopies()) copies = true; });
    if (copies) {
        // Waiting consumes every copy, landed or stale: progress either way.
        _forEachCanvas([this](Canvas& c) { c.LandHistoryCopies(*this, /* wait */ true, /* inlineEncode */ false); });
        return true;
    }
    if (!_tasks || MeasureGpu().pendingEncode == 0) return false;
    uint64_t seen = 0;
    {
        std::lock_guard<std::mutex> lock(_laneSignal->mutex);
        seen = _laneSignal->finished;
    }
    const uint64_t before = MeasureGpu().pendingEncode;
    _tasks->ProcessCompletions(0);
    if (MeasureGpu().pendingEncode < before) return true;
    // An encode that finished after `seen` has its completion queued (or
    // about to be): wake on it, land it, and let the caller look again.
    std::unique_lock<std::mutex> lock(_laneSignal->mutex);
    const bool woke = _laneSignal->cv.wait_for(lock, std::chrono::seconds(5),
        [&] { return _laneSignal->finished != seen; });
    lock.unlock();
    _tasks->ProcessCompletions(0);
    return woke;
}

void HistoryStore::Encode(const std::shared_ptr<StoredHistoryPixels>& s, bool inlineEncode) {
    if (!s || !s->raw.data) return;
    if (inlineEncode || !_tasks) {
        auto out = std::make_shared<std::vector<uint8_t>>();
        if (EncodeHistoryPixels(s->raw, *out)) {
            s->encoded = std::move(out);
            s->raw = IRenderer::ReadbackView{};
        }
        s->encoding = false;
        return;
    }
    s->encoding = true;
    std::weak_ptr<StoredHistoryPixels> weak = s;
    const IRenderer::ReadbackView raw = s->raw;   // keeps the pixels alive for the worker
    std::shared_ptr<LaneSignal> signal = _laneSignal;
    _tasks->Submit<std::shared_ptr<std::vector<uint8_t>>>(
        [raw, signal]() {
            // In slices, so setting the delay back to 0 lets a held encode go.
            const auto held = std::chrono::steady_clock::now();
            while (std::chrono::steady_clock::now() - held < std::chrono::milliseconds(g_encodeDelayMs.load())) {
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
            }
            auto out = std::make_shared<std::vector<uint8_t>>();
            if (!EncodeHistoryPixels(raw, *out)) out.reset();
            {
                std::lock_guard<std::mutex> lock(signal->mutex);
                signal->finished++;
            }
            signal->cv.notify_all();
            return out;
        },
        [weak, owner = raw.owner, signal](std::shared_ptr<std::vector<uint8_t>> out) {
            signal->landed = true;
            auto live = weak.lock();
            // Only while these pixels are still what the entry holds: an
            // inline settle may have encoded (and spilled) them since.
            if (!live || live->raw.owner != owner) return;
            live->encoding = false;
            if (!out) return;   // the raw pixels stay
            live->encoded = std::move(out);
            live->raw = IRenderer::ReadbackView{};
        },
        nullptr, "history-encode");
}

} // namespace magerie
