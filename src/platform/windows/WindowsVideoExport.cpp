// WindowsVideoExport.cpp - proxy transcode, composition export and the graph
// bake (frame export). Split out of WindowsVideoEngine.cpp (#819 item 6).

#include "platform/windows/WindowsVideoInternal.h"
#include "platform/windows/WindowsVideoGpu.h"

#include "fs/FileSystem.h"
#include "video/ExportSettings.h"
#include "video/FrameSequence.h"
#include "video/ProxyCache.h"

namespace magerie {
namespace winvideo {

namespace {

// Put a finished temp file in place (#872): one replace through the fs layer,
// never a delete first, so a render whose destination another program holds
// is kept beside it rather than thrown away. The path it is at, "" only when
// the temp file is gone.
std::string PublishExport(const std::string& tmpPath, const std::string& outPath) {
    auto published = GetFileSystem().PublishFile(tmpPath, outPath);
    const auto* p = std::get_if<PublishOutcome>(&published);
    return p ? p->path : std::string();
}

}  // namespace

// ── Proxy transcode + composition export (W3) ────────────────────────────

namespace {

// The least a film is written at, a bitrate somebody picked included. An
// NVIDIA encoder writes H.264 at 128 kbit/s or less as level 9 (1b) when the
// film fits in it: at most 99 blocks of 16x16 a frame (176x144) and 1485 a
// second. Windows' own decoder (10 and 11) gives no picture of a level 9 film,
// and no error (#1533), so those few are lifted clear of it. Measured at
// 100 kbit/s on both: 64x36 and 160x90 at 8 fps and 176x144 at 15 fps came out
// as level 9, 160x90 at 30 fps and 192x144 at 8 fps as level 11.
constexpr UINT32 kLowestVideoBitrate = 100000;
constexpr UINT32 kLowestLevel9Bitrate = 200000;

constexpr UINT32 LowestVideoBitrate(bool hevc, int w, int h, UINT32 fpsNum, UINT32 fpsDen) {
    const uint64_t blocks = (uint64_t)((w + 15) / 16) * (uint64_t)((h + 15) / 16);
    const bool level9 = !hevc && blocks <= 99 && blocks * fpsNum <= (uint64_t)1485 * (fpsDen ? fpsDen : 1);
    return level9 ? kLowestLevel9Bitrate : kLowestVideoBitrate;
}
static_assert(LowestVideoBitrate(false, 64, 36, 8, 1) == kLowestLevel9Bitrate);
static_assert(LowestVideoBitrate(false, 160, 90, 8, 1) == kLowestLevel9Bitrate);
static_assert(LowestVideoBitrate(false, 176, 144, 15000, 1001) == kLowestLevel9Bitrate);
static_assert(LowestVideoBitrate(false, 176, 144, 15, 1) == kLowestLevel9Bitrate);
static_assert(LowestVideoBitrate(false, 160, 90, 30, 1) == kLowestVideoBitrate);
static_assert(LowestVideoBitrate(false, 192, 144, 8, 1) == kLowestVideoBitrate);
static_assert(LowestVideoBitrate(true, 160, 90, 8, 1) == kLowestVideoBitrate);

// Add an H.264 / HEVC video stream to the sink. `allIntra` = 1-frame keyframe
// spacing (proxy scrub). Returns the stream index or -1 (e.g. no HEVC encoder).
int AddVideoStream(IMFSinkWriter* sink, bool hevc, int w, int h,
                   UINT32 fpsNum, UINT32 fpsDen, UINT32 bitrate, bool allIntra) {
    ComPtr<IMFMediaType> outType;
    if (FAILED(MFCreateMediaType(&outType))) return -1;
    outType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    outType->SetGUID(MF_MT_SUBTYPE, hevc ? MFVideoFormat_HEVC : MFVideoFormat_H264);
    outType->SetUINT32(MF_MT_AVG_BITRATE, std::max(bitrate, LowestVideoBitrate(hevc, w, h, fpsNum, fpsDen)));
    outType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    MFSetAttributeSize(outType.Get(), MF_MT_FRAME_SIZE, (UINT32)w, (UINT32)h);
    MFSetAttributeRatio(outType.Get(), MF_MT_FRAME_RATE, fpsNum, fpsDen ? fpsDen : 1);
    MFSetAttributeRatio(outType.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    if (allIntra) outType->SetUINT32(MF_MT_MAX_KEYFRAME_SPACING, 1);
    DWORD idx = 0;
    if (FAILED(sink->AddStream(outType.Get(), &idx))) return -1;
    return (int)idx;
}

// `stride` (bytes per row, signed) is set as MF_MT_DEFAULT_STRIDE when non-zero
// so the sink knows the row orientation. A POSITIVE stride declares top-down
// rows; RGB32 defaults to BOTTOM-UP in MF, so the export path (which composites
// top-down BGRA) MUST pass +w*4 or the output is upside down (#418). The proxy
// (NV12 passthrough from the reader) passes 0 and keeps MF's native orientation.
bool SetVideoInput(IMFSinkWriter* sink, int idx, const GUID& subtype, int w, int h,
                   UINT32 fpsNum, UINT32 fpsDen, LONG stride = 0) {
    ComPtr<IMFMediaType> inType;
    if (FAILED(MFCreateMediaType(&inType))) return false;
    inType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
    inType->SetGUID(MF_MT_SUBTYPE, subtype);
    inType->SetUINT32(MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive);
    MFSetAttributeSize(inType.Get(), MF_MT_FRAME_SIZE, (UINT32)w, (UINT32)h);
    MFSetAttributeRatio(inType.Get(), MF_MT_FRAME_RATE, fpsNum, fpsDen ? fpsDen : 1);
    MFSetAttributeRatio(inType.Get(), MF_MT_PIXEL_ASPECT_RATIO, 1, 1);
    if (stride != 0) inType->SetUINT32(MF_MT_DEFAULT_STRIDE, (UINT32)stride);
    return SUCCEEDED(sink->SetInputMediaType((DWORD)idx, inType.Get(), nullptr));
}

// Export and extract audio (#991): 48 kHz, as YouTube asks. 192 kbps is the
// most Media Foundation's AAC encoder takes (96/128/160/192).
constexpr UINT32 kExportAudioRate = 48000;
constexpr UINT32 kExportAacBytesPerSec = 192000 / 8;

// AAC output stream + PCM16 input. Returns stream index or -1.
int AddAacStream(IMFSinkWriter* sink, UINT32 sampleRate, UINT32 channels, UINT32 bitrateBytesPerSec) {
    ComPtr<IMFMediaType> outType;
    if (FAILED(MFCreateMediaType(&outType))) return -1;
    outType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
    outType->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_AAC);
    outType->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, sampleRate);
    outType->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, channels);
    outType->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
    outType->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, bitrateBytesPerSec);
    DWORD idx = 0;
    if (FAILED(sink->AddStream(outType.Get(), &idx))) return -1;
    return (int)idx;
}

bool SetPcm16Input(IMFSinkWriter* sink, int idx, UINT32 sampleRate, UINT32 channels) {
    ComPtr<IMFMediaType> inType;
    if (FAILED(MFCreateMediaType(&inType))) return false;
    inType->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
    inType->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
    inType->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, sampleRate);
    inType->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, channels);
    inType->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
    inType->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, channels * 2);
    inType->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, sampleRate * channels * 2);
    return SUCCEEDED(sink->SetInputMediaType((DWORD)idx, inType.Get(), nullptr));
}

// Wrap a contiguous byte payload as an IMFSample at (ptsHns, durHns).
ComPtr<IMFSample> MakeSample(const uint8_t* data, size_t len, LONGLONG ptsHns, LONGLONG durHns) {
    ComPtr<IMFMediaBuffer> buf;
    if (FAILED(MFCreateMemoryBuffer((DWORD)len, &buf)) || !buf) return nullptr;
    BYTE* dst = nullptr;
    DWORD maxLen = 0;
    if (FAILED(buf->Lock(&dst, &maxLen, nullptr))) return nullptr;
    std::memcpy(dst, data, len);
    buf->Unlock();
    buf->SetCurrentLength((DWORD)len);
    ComPtr<IMFSample> sample;
    if (FAILED(MFCreateSample(&sample)) || !sample) return nullptr;
    sample->AddBuffer(buf.Get());
    sample->SetSampleTime(ptsHns);
    sample->SetSampleDuration(durHns);
    return sample;
}

// D3D11 surfaces in (#1052). With the video device's manager on the sink
// writer, its video processor converts BGRA to NV12 and the hardware encoder
// reads it on the GPU, so a frame drawn on the GPU never comes back to the
// CPU. The encoder holds a sample past WriteSample, so each frame goes
// through a slot it gives back (IMFTrackedSample): no slot is drawn over
// while the encoder still reads it.
class SurfacePool {
public:
    // false: no video device, or a texture would not allocate.
    bool Init(IMFDXGIDeviceManager* mgr, int w, int h, int slots) {
        HANDLE dh = nullptr;
        if (!mgr || FAILED(mgr->OpenDeviceHandle(&dh))) return false;
        const HRESULT hr = mgr->GetVideoService(dh, IID_PPV_ARGS(&_device));
        mgr->CloseDeviceHandle(dh);
        if (FAILED(hr) || !_device) return false;
        _device->GetImmediateContext(&_context);
        D3D11_TEXTURE2D_DESC d = {};
        d.Width = (UINT)w; d.Height = (UINT)h; d.MipLevels = 1; d.ArraySize = 1;
        d.Format = DXGI_FORMAT_B8G8R8A8_UNORM; d.SampleDesc.Count = 1; d.Usage = D3D11_USAGE_DEFAULT;
        d.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
        for (int i = 0; i < slots; i++) {
            ComPtr<ID3D11Texture2D> tex;
            if (FAILED(_device->CreateTexture2D(&d, nullptr, &tex)) || !tex) return false;
            _state->textures.push_back(tex);
            _state->busy.push_back(false);
        }
        _w = w;
        return true;
    }
    // A free slot, waiting up to `timeoutMs` for the encoder to give one back; -1: none came.
    int Acquire(DWORD timeoutMs) {
        std::unique_lock<std::mutex> lk(_state->mtx);
        int slot = -1;
        _state->freed.wait_for(lk, std::chrono::milliseconds(timeoutMs), [&] {
            for (size_t i = 0; i < _state->busy.size(); i++) if (!_state->busy[i]) { slot = (int)i; return true; }
            return false;
        });
        if (slot >= 0) _state->busy[(size_t)slot] = true;
        return slot;
    }
    ID3D11Texture2D* Texture(int slot) const { return _state->textures[(size_t)slot].Get(); }
    // Top-down BGRA rows into the slot.
    void Upload(int slot, const uint8_t* bgra) {
        _context->UpdateSubresource(_state->textures[(size_t)slot].Get(), 0, nullptr, bgra, (UINT)_w * 4, 0);
    }
    // The slot as a sample at (pts, dur); it frees once the encoder lets go of
    // the sample. Null (and the slot freed): the sample would not build.
    ComPtr<IMFSample> Sample(int slot, LONGLONG ptsHns, LONGLONG durHns) {
        ComPtr<IMFMediaBuffer> buf;
        ComPtr<IMF2DBuffer> buf2;
        DWORD len = 0;
        ComPtr<IMFTrackedSample> tracked;
        ComPtr<IMFSample> sample;
        if (FAILED(MFCreateDXGISurfaceBuffer(__uuidof(ID3D11Texture2D), _state->textures[(size_t)slot].Get(), 0, FALSE, &buf)) || !buf
            || FAILED(buf.As(&buf2)) || FAILED(buf2->GetContiguousLength(&len))
            || FAILED(MFCreateTrackedSample(&tracked)) || FAILED(tracked.As(&sample))) {
            Free(_state, slot);
            return nullptr;
        }
        buf->SetCurrentLength(len);
        ComPtr<IMFAsyncCallback> back;
        back.Attach(new SlotReturn(_state, slot));
        if (FAILED(tracked->SetAllocator(back.Get(), nullptr))) {
            Free(_state, slot);
            return nullptr;
        }
        sample->AddBuffer(buf.Get());
        sample->SetSampleTime(ptsHns);
        sample->SetSampleDuration(durHns);
        return sample;
    }

private:
    struct State {
        std::mutex mtx;
        std::condition_variable freed;
        std::vector<ComPtr<ID3D11Texture2D>> textures;
        std::vector<bool> busy;
    };
    static void Free(const std::shared_ptr<State>& s, int slot) {
        { std::lock_guard<std::mutex> lk(s->mtx); s->busy[(size_t)slot] = false; }
        s->freed.notify_one();
    }
    // Gives its slot back when the sample's last reference goes.
    class SlotReturn final : public IMFAsyncCallback {
    public:
        SlotReturn(std::shared_ptr<State> s, int slot) : _s(std::move(s)), _slot(slot) {}
        STDMETHODIMP QueryInterface(REFIID iid, void** out) override {
            if (!out) return E_POINTER;
            if (iid == __uuidof(IUnknown) || iid == __uuidof(IMFAsyncCallback)) {
                *out = static_cast<IMFAsyncCallback*>(this);
                AddRef();
                return S_OK;
            }
            *out = nullptr;
            return E_NOINTERFACE;
        }
        STDMETHODIMP_(ULONG) AddRef() override { return ++_refs; }
        STDMETHODIMP_(ULONG) Release() override { const ULONG n = --_refs; if (n == 0) delete this; return n; }
        STDMETHODIMP GetParameters(DWORD*, DWORD*) override { return E_NOTIMPL; }
        STDMETHODIMP Invoke(IMFAsyncResult*) override { Free(_s, _slot); return S_OK; }
    private:
        std::shared_ptr<State> _s;
        int _slot;
        std::atomic<ULONG> _refs{1};
    };

    std::shared_ptr<State> _state = std::make_shared<State>();
    ComPtr<ID3D11Device> _device;
    ComPtr<ID3D11DeviceContext> _context;
    int _w = 0;
};

// Enough slots for a hardware encoder's lookahead; one not back in 5 s means
// the encoder stalled.
constexpr int kSurfaceSlots = 6;
constexpr DWORD kSurfaceWaitMs = 5000;

std::atomic<bool> g_exportMemoryInputForTests{false};
std::atomic<int64_t> g_exportSurfaceFrames{0};
std::atomic<int64_t> g_exportGpuFrames{0};

}  // namespace

void SetExportMemoryInputForTests(bool memory) { g_exportMemoryInputForTests.store(memory); }
int64_t ExportSurfaceFramesForTests() { return g_exportSurfaceFrames.load(); }
int64_t ExportGpuFramesForTests() { return g_exportGpuFrames.load(); }

namespace {

static constexpr size_t kFrameExportMaxQueued = 8;

// How long a writer may take no frame from its full queue before the export
// fails as stalled (#845 W1): the bound Mac's append waits for its writer
// (AppleVideoEngine.mm, SubmitExportBufferAt). A frame of a 4096 x 4096 bake
// encodes in well under a second.
static constexpr auto kFrameExportStallLimit = std::chrono::seconds(10);
std::atomic<int> g_frameExportStallLimitMsForTests{0};
std::atomic<int> g_frameExportWriteDelayMsForTests{0};   // SetFrameExportWriteDelayMsForTests

std::chrono::steady_clock::duration FrameExportStallLimit() {
    const int ms = g_frameExportStallLimitMsForTests.load(std::memory_order_relaxed);
    if (ms > 0) return std::chrono::milliseconds(ms);
    return kFrameExportStallLimit;
}

// Whether the writer has stalled: the queue full, and full for the stall
// limit, so the writer has taken no frame meanwhile. The caller holds `mtx`.
bool FrameExportStalledLocked(const WinFrameExport& fx) {
    return fx.queue.size() >= kFrameExportMaxQueued
        && std::chrono::steady_clock::now() - fx.fullSince >= FrameExportStallLimit();
}

// Fail a stalled export the way a failed write does, from the producer's side:
// appends are refused from here on and what is queued is dropped. The worker
// may be stuck inside a write for good, so nothing after this waits on it
// (Cancel and Finish check `stalled`). The caller holds `mtx`.
void FailStalledExportLocked(WinFrameExport& fx) {
    fx.stalled = true;
    fx.writerFailed = true;
    fx.queue.clear();
    fx.cv.notify_all();
}

}  // namespace

void SetFrameExportStallLimitMsForTests(int ms) {
    g_frameExportStallLimitMsForTests.store(ms > 0 ? ms : 0, std::memory_order_relaxed);
}

void SetFrameExportWriteDelayMsForTests(int ms) {
    g_frameExportWriteDelayMsForTests.store(ms);
}

// Build the logical-size (w x h) BGRA frame the export worker queues, from the
// RGBA readback bytes at (tw x th) (Windows ReadTextureData normalizes to RGBA,
// the #206 seam; MF's RGB32 wants BGRA, so R<->B swaps here). Size-tolerant
// (#419 V2t, mirrors the Mac 41c46bf5 fix): copies min(tw, w) x min(th, h) with
// SOURCE-order stride and zero-pads any deficit, so a content-sized (odd)
// source - a Text texture, typically - still feeds the even/>=48 writer.
std::vector<uint8_t> BuildExportFrameBgra(const std::vector<uint8_t>& rgba, int tw, int th,
                                          int w, int h, ExportFrameMode mode) {
    std::vector<uint8_t> bgra((size_t)w * h * 4, 0);   // deficit stays zeroed
    const int copyW = w < tw ? w : tw;
    const int copyH = h < th ? h : th;
    for (int y = 0; y < copyH; y++) {
        const uint8_t* srow = rgba.data() + (size_t)y * tw * 4;
        uint8_t* drow = bgra.data() + (size_t)y * w * 4;
        for (int x = 0; x < copyW; x++) {
            const uint8_t* s = srow + (size_t)x * 4;
            uint8_t* d = drow + (size_t)x * 4;
            const uint8_t a = s[3];
            switch (mode) {
                case ExportFrameMode::Passthrough:
                    d[0] = s[2]; d[1] = s[1]; d[2] = s[0]; d[3] = a;
                    break;
                case ExportFrameMode::Color: {
                    int r = s[0], g = s[1], b = s[2];
                    if (a > 0) {
                        const float inv = 255.0f / (float)a;
                        r = (int)std::lround(r * inv); if (r > 255) r = 255;
                        g = (int)std::lround(g * inv); if (g > 255) g = 255;
                        b = (int)std::lround(b * inv); if (b > 255) b = 255;
                    } else {
                        r = g = b = 0;   // fully transparent: the matte zeroes it anyway
                    }
                    d[0] = (uint8_t)b; d[1] = (uint8_t)g; d[2] = (uint8_t)r; d[3] = 255;
                    break;
                }
                case ExportFrameMode::Matte:
                    d[0] = d[1] = d[2] = a; d[3] = 255;
                    break;
            }
        }
    }
    return bgra;
}

// Push a built frame into an export's bounded queue, so a long HD bake never
// buffers every frame. A bake loop asks ExportRoom before each frame and so
// never finds the queue full here; a caller that does not waits for the
// encoder, and at most the stall limit (#845 W1): the export then fails as
// stalled instead of holding the main thread for as long as the writer hangs.
bool QueueExportFrame(const std::shared_ptr<WinFrameExport>& fx, std::vector<uint8_t>&& bgra, int frames) {
    std::unique_lock<std::mutex> lk(fx->mtx);
    if (fx->cancelled || fx->finishing || fx->writerFailed) return false;
    const auto ready = [&]{ return fx->queue.size() < kFrameExportMaxQueued || fx->cancelled || fx->writerFailed; };
    if (!fx->cv.wait_until(lk, fx->fullSince + FrameExportStallLimit(), ready)) FailStalledExportLocked(*fx);
    if (fx->cancelled || fx->writerFailed) return false;
    fx->queue.push_back(QueuedExportFrame{ std::move(bgra), frames < 1 ? 1 : frames });
    if (fx->queue.size() >= kFrameExportMaxQueued) fx->fullSince = std::chrono::steady_clock::now();
    lk.unlock();
    fx->cv.notify_all();
    return true;
}

IVideoEngine::FrameExportRoom ExportRoom(const std::shared_ptr<WinFrameExport>& fx) {
    std::lock_guard<std::mutex> lk(fx->mtx);
    if (fx->cancelled || fx->finishing || fx->writerFailed) return IVideoEngine::FrameExportRoom::Failed;
    if (fx->queue.size() < kFrameExportMaxQueued) return IVideoEngine::FrameExportRoom::Room;
    if (FrameExportStalledLocked(*fx)) {
        FailStalledExportLocked(*fx);
        return IVideoEngine::FrameExportRoom::Failed;
    }
    return IVideoEngine::FrameExportRoom::Full;
}

// Whether an export still takes frames. Append checks it BEFORE the GPU
// readback, so a dead writer costs nothing per frame (#699).
bool ExportAcceptsFrames(const std::shared_ptr<WinFrameExport>& fx) {
    std::lock_guard<std::mutex> lk(fx->mtx);
    return !fx->cancelled && !fx->finishing && !fx->writerFailed;
}

namespace {

// Turn off frame-rate conversion in the video processor the sink writer put
// on `stream` (its RGB32 -> NV12 converter), so a sample's duration reaches
// the encoder as written. Call after SetInputMediaType, before BeginWriting.
void DisableVideoProcessorFrc(IMFSinkWriter* sink, DWORD stream) {
    ComPtr<IMFSinkWriterEx> ex;
    if (FAILED(sink->QueryInterface(IID_PPV_ARGS(&ex)))) return;
    for (DWORD i = 0;; i++) {
        GUID category = GUID_NULL;
        ComPtr<IMFTransform> transform;
        if (FAILED(ex->GetTransformForStream(stream, i, &category, &transform))) return;
        ComPtr<IMFAttributes> attrs;
        if (category == MFT_CATEGORY_VIDEO_PROCESSOR && SUCCEEDED(transform->GetAttributes(&attrs)) && attrs) {
            attrs->SetUINT32(MF_XVP_DISABLE_FRC, TRUE);
        }
    }
}

// Drain `stream`'s encoder and wait (2 s at most) until the sink has taken
// every sample the writer received, so Finalize has nothing left to flush
// (#970). Without it the writer still holds every sample of a short export at
// Finalize (a still is two, none encoded yet), and one finish in 350 to 1,700
// (measured) closes the MP4 with none of them: MF_E_SINK_NO_SAMPLES_PROCESSED
// and no file. The coded samples are the same either way: a bake's video packets are
// byte-identical with and without the drain.
void DrainBeforeFinalize(IMFSinkWriter* sink, DWORD stream) {
    if (FAILED(sink->NotifyEndOfSegment(stream))) return;
    MF_SINK_WRITER_STATISTICS st = {};
    st.cb = sizeof(st);
    const auto giveUp = std::chrono::steady_clock::now() + std::chrono::seconds(2);
    while (SUCCEEDED(sink->GetStatistics(stream, &st))
           && (st.qwNumSamplesEncoded < st.qwNumSamplesReceived || st.qwNumSamplesProcessed < st.qwNumSamplesEncoded)
           && std::chrono::steady_clock::now() < giveUp) {
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
}

}  // namespace

// Owns the writer for one bake: build it (software H.264 - apartment-agnostic and
// fine for a non-realtime bake), stream queued BGRA frames (padded up to the encode
// size) with sequential PTS, then finalize (tmp+rename) or abort. onDone fires once
// on the main thread on the finish path (Cancel fires nothing, matching Apple).
void FrameExportWorker(std::shared_ptr<WinFrameExport> fx, std::shared_ptr<std::atomic<bool>> alive) {
    ComMtaScope com;
    ComPtr<IMFSinkWriter> sink;
    ComPtr<IMFAttributes> attrs;
    if (SUCCEEDED(MFCreateAttributes(&attrs, 1))) attrs->SetUINT32(MF_SINK_WRITER_DISABLE_THROTTLING, TRUE);
    int vStream = -1;
    bool ok = SUCCEEDED(OpenSinkWriter(OsWidePath(fx->tmpPath), attrs.Get(), &sink)) && sink;
    if (ok) {
        const UINT32 fpsNum = (UINT32)std::llround(fx->fps * 1000), fpsDen = 1000;
        long long bitrate = (long long)std::llround((double)fx->encW * (double)fx->encH * fx->fps * 0.20);  // 'high' bpp
        vStream = AddVideoStream(sink.Get(), /*hevc=*/false, fx->encW, fx->encH, fpsNum, fpsDen, (UINT32)bitrate, /*allIntra=*/false);
        // +encW*4 stride declares TOP-DOWN rows (RGB32 defaults bottom-up in MF, #418).
        ok = vStream >= 0
             && SetVideoInput(sink.Get(), vStream, MFVideoFormat_RGB32, fx->encW, fx->encH, fpsNum, fpsDen, (LONG)fx->encW * 4);
        // The RGB32 -> NV12 video processor the sink writer inserts converts
        // the frame rate by default: a held sample lasting N periods came out
        // as N coded frames (60 for a 3-state 2 s bake). With FRC off it
        // passes each sample through with its duration, so the file is
        // variable-rate as on the Mac (#766 P2-2).
        if (ok) DisableVideoProcessorFrc(sink.Get(), (DWORD)vStream);
        ok = ok && SUCCEEDED(sink->BeginWriting());
    }
    // Why the export failed, logged once at the end: the caller's onDone only
    // gets "" (#895 failed under a full suite's load with no trace of a cause).
    const char* failWhat = nullptr;
    HRESULT failHr = S_OK;
    if (!ok) {
        failWhat = "could not open the sink writer";
        std::lock_guard<std::mutex> lk(fx->mtx); fx->writerFailed = true; fx->cv.notify_all();
    }
    const bool pad = ok && (fx->encW != fx->w || fx->encH != fx->h);

    int64_t widx = 0;
    bool aborted = false;
    // Stream one encode-size BGRA frame at the next PTS. A failed write means the
    // writer is dead (encoder failure, disk full, a torn-down sink): the export
    // fails right there (#699). Producers are refused from the next Append on
    // instead of reading frames back for a writer that drops them, whatever is
    // queued is discarded, and Finish reports failure without finalizing, so a
    // bake with a hole in it is never published as a finished file. A frame
    // lasting `frames` periods is ONE sample (#766 P2-2, variable frame rate,
    // as the Mac writes it); its end is the next frame's start, so durations
    // never drift from the frame grid.
    auto writeFrame = [&](const std::vector<uint8_t>& bgra, int frames) -> HRESULT {
        // TEST ONLY (#845 W1): a slow writer, or one stuck inside the write
        // (no lock held, no answer to Cancel) until released, a minute at most.
        if (int delay = g_frameExportWriteDelayMsForTests.load(); delay > 0) {
            std::this_thread::sleep_for(std::chrono::milliseconds(delay));
        } else if (delay < 0) {
            const auto giveUp = std::chrono::steady_clock::now() + std::chrono::minutes(1);
            while (g_frameExportWriteDelayMsForTests.load() < 0 && std::chrono::steady_clock::now() < giveUp) {
                std::this_thread::sleep_for(std::chrono::milliseconds(5));
            }
        }
        const LONGLONG pts = (LONGLONG)std::llround((double)widx * 1e7 / fx->fps);
        const LONGLONG end = (LONGLONG)std::llround((double)(widx + frames) * 1e7 / fx->fps);
        ComPtr<IMFSample> s = MakeSample(bgra.data(), bgra.size(), pts, end - pts);
        const HRESULT hr = s ? sink->WriteSample((DWORD)vStream, s.Get()) : E_OUTOFMEMORY;
        if (SUCCEEDED(hr)) { widx += frames; return hr; }
        ok = false;
        failWhat = "a frame write failed";
        failHr = hr;
        sink.Reset();   // closes the tmp file so the finish path can delete it
        std::lock_guard<std::mutex> lk(fx->mtx);
        fx->writerFailed = true;
        fx->queue.clear();
        fx->cv.notify_all();   // wakes a producer blocked on a full queue
        return hr;
    };
    for (;;) {
        std::vector<uint8_t> frame;
        int frameCount = 1;
        bool doFinish = false, doFailForTests = false;
        {
            std::unique_lock<std::mutex> lk(fx->mtx);
            fx->cv.wait(lk, [&]{ return !fx->queue.empty() || fx->finishing || fx->cancelled || fx->failRequestedForTests; });
            if (fx->cancelled) aborted = true;
            else if (!fx->queue.empty()) {
                frame = std::move(fx->queue.front().bgra);
                frameCount = fx->queue.front().frames;
                fx->queue.pop_front();
                fx->cv.notify_all();
            }
            else if (fx->failRequestedForTests) { fx->failRequestedForTests = false; doFailForTests = true; }
            else doFinish = true;   // finishing, queue drained
        }
        if (aborted) break;
        if (doFailForTests) {
            // TEST ONLY (#699): end the sink the way a mid-bake encoder or disk
            // failure leaves it, then hit it with a write through the normal
            // path, so the failure is DISCOVERED the way a real one is.
            bool ended = false;
            if (ok) {
                sink->Finalize();
                const std::vector<uint8_t> probe((size_t)fx->encW * fx->encH * 4, 0);
                ended = FAILED(writeFrame(probe, 1));
            }
            std::lock_guard<std::mutex> lk(fx->mtx);
            fx->failForTestsResult = ended ? 1 : -1;
            fx->cv.notify_all();
            continue;
        }
        if (!frame.empty()) {
            if (ok) {
                if (pad) {
                    // Copy the w x h content into the top-left of an encW x encH
                    // opaque-black BGRA frame (bottom/right stay black).
                    std::vector<uint8_t> padded((size_t)fx->encW * fx->encH * 4, 0);
                    for (size_t i = 3; i < padded.size(); i += 4) padded[i] = 255;
                    for (int y = 0; y < fx->h; y++)
                        std::memcpy(&padded[(size_t)y * fx->encW * 4], &frame[(size_t)y * fx->w * 4], (size_t)fx->w * 4);
                    frame.swap(padded);
                }
                writeFrame(frame, frameCount);
            }
            continue;
        }
        if (doFinish) break;
    }

    std::string result;
    if (aborted) {
        // Abort without finalizing (the file is thrown away): releasing the
        // sink closes the tmp file, so the delete can't meet an open handle.
        sink.Reset();
        DeleteFileW(OsWidePath(fx->tmpPath).c_str());
        std::lock_guard<std::mutex> lk(fx->mtx);
        fx->tmpGone = true;
        fx->cv.notify_all();   // CancelFrameExport waits for this
    } else {
        // An export failed from the producer's side while this worker was
        // stuck in a write (#845 W1) has holes: never publish it.
        {
            std::lock_guard<std::mutex> lk(fx->mtx);
            if (fx->stalled) {
                ok = false;
                if (!failWhat) failWhat = "the writer stalled past the stall limit";
            }
        }
        const bool wroteAny = widx > 0;
        if (ok && wroteAny) DrainBeforeFinalize(sink.Get(), (DWORD)vStream);
        const HRESULT hr = ok ? sink->Finalize() : E_FAIL;
        if (ok && wroteAny && SUCCEEDED(hr)) {
            sink.Reset();   // close the temp file before it moves
            result = PublishExport(fx->tmpPath, fx->outPath);
            if (result.empty()) failWhat = "could not move the file into place";
        } else {
            if (!failWhat) failWhat = !wroteAny ? "no frame was written" : "Finalize failed";
            if (ok && FAILED(hr)) failHr = hr;
            DeleteFileW(OsWidePath(fx->tmpPath).c_str());
        }
        if (result.empty()) {
            char b[64];
            snprintf(b, sizeof(b), " (hr=0x%08lX)", (unsigned long)failHr);
            std::cerr << "[video] frame export to " << fx->outPath << " failed: " << (failWhat ? failWhat : "unknown")
                      << (FAILED(failHr) ? b : "") << "\n";
            std::cerr.flush();
        }
    }
    sink.Reset();
    if (!aborted) {
        auto onDone = fx->onDone;
        MainThreadQueue::Post([alive, onDone, result]() { if (alive->load() && onDone) onDone(result); });
    }
}

// Each failed step of a proxy says so: a proxy that silently came back empty
// hid #1085 from every log.
static void ProxyStepFailed(const char* step, HRESULT hr) {
    fprintf(stderr, "[video] proxy: %s failed (hr=0x%08lx)\n", step, (unsigned long)hr);
    fflush(stderr);
}

// Transcode `source` into a low-res all-intra H.264 + AAC proxy at tmpPath, then
// rename tmp -> finalPath on success. Mirrors AppleVideoEngine::TranscodeProxySync
// (own thread, cancel/alive atomics, tmp-then-rename, interleaved A/V, >=1%
// progress throttle marshaled to the main thread). Returns "" on failure/cancel.
std::string TranscodeProxySync(const std::string& source, const std::string& tmpPath,
                               const std::string& finalPath, int targetHeight,
                               std::shared_ptr<std::atomic<bool>> cancel,
                               std::shared_ptr<std::atomic<bool>> alive,
                               std::function<void(double)> onProgress) {
    ComMtaScope com;
    const std::wstring wsource = OsWidePath(source);

    // Enable hardware decode + encode MFTs (#418 perf). Apple's proxy is also
    // all-intra (AVVideoMaxKeyFrameIntervalKey:@1) but VideoToolbox runs it on the
    // GPU; without HARDWARE_TRANSFORMS the MF SinkWriter falls back to the software
    // H.264 encoder, which is ~60x slower on a 100MB source. Advanced video
    // processing stays on (the reader downscales to the proxy size).
    ComPtr<IMFAttributes> attrs;
    if (SUCCEEDED(MFCreateAttributes(&attrs, 3))) {
        attrs->SetUINT32(MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING, TRUE);
        attrs->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);
        // DXVA decode for the proxy transcode's read side too (the sink
        // writer's HW encoder manages its own device). SAME size gate as
        // every other decode path — doubly important here because a proxy is
        // a PERSISTED artifact playback then prefers: baking small-source
        // DXVA misbehavior into it would outlive the session.
        UINT32 pw = 0, ph = 0;
        int pRot = 0;
        if (ProbeNativeVideoSize(wsource, pw, ph, pRot) && (uint64_t)pw * ph >= kDxvaMinArea) {
            if (IMFDXGIDeviceManager* mgr = GetVideoDxgiManager()) {
                attrs->SetUnknown(MF_SOURCE_READER_D3D_MANAGER, mgr);
            }
        }
    }
    VideoReader picture;
    ComPtr<IMFSourceReader>& reader = picture.reader;
    if (FAILED(OpenSourceReader(wsource, attrs.Get(), &reader)) || !reader) return "";

    // Source video geometry + fps.
    ComPtr<IMFMediaType> nativeV;
    if (FAILED(reader->GetNativeMediaType((DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, 0, &nativeV)) || !nativeV) return "";
    UINT32 srcW = 0, srcH = 0;
    MFGetAttributeSize(nativeV.Get(), MF_MT_FRAME_SIZE, &srcW, &srcH);
    if (srcW == 0 || srcH == 0) return "";
    UINT32 fpsNum = 30, fpsDen = 1;
    MFGetAttributeRatio(nativeV.Get(), MF_MT_FRAME_RATE, &fpsNum, &fpsDen);

    // Height caps at targetHeight (keep source if already smaller); width scales
    // to preserve aspect; both rounded down to even (H.264).
    int outW, outH;
    if ((int)srcH <= targetHeight) { outW = (int)srcW; outH = (int)srcH; }
    else { outH = targetHeight; outW = (int)std::llround((double)srcW * targetHeight / srcH); }
    outW &= ~1; outH &= ~1;
    if (outW < 2) outW = 2;
    if (outH < 2) outH = 2;

    // Decode video to NV12 at the output size (video processor scales).
    reader->SetStreamSelection((DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
    reader->SetStreamSelection((DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, TRUE);
    {
        ComPtr<IMFMediaType> nv12;
        if (FAILED(MFCreateMediaType(&nv12))) return "";
        nv12->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Video);
        nv12->SetGUID(MF_MT_SUBTYPE, MFVideoFormat_NV12);
        MFSetAttributeSize(nv12.Get(), MF_MT_FRAME_SIZE, (UINT32)outW, (UINT32)outH);
        if (FAILED(reader->SetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_VIDEO_STREAM, nullptr, nv12.Get()))) return "";
        DisableReaderVideoProcessorFrc(reader.Get());
    }
    picture.LearnStamps(wsource);
    // Audio as stereo 44100 when present, through the reader the mix uses: a
    // sample copied as Media Foundation stamps it kept the AAC lead-in, and on
    // Windows 10 the whole sound two lead-ins late (#1536).
    const UINT32 aRate = 44100, aCh = 2;
    PlacedAudioReader sound;
    sound.role = "proxy";
    sound.countsTailSeeks = false;
    bool hasAudio = OpenPlacedAudio(source, (int)aRate, (int)aCh, sound);

    // Sink writer -> tmp (mp4). HARDWARE_TRANSFORMS unlocks the HW H.264 encoder
    // MFT; DISABLE_THROTTLING lets it consume samples as fast as it can (offline
    // transcode, no realtime pacing needed). Both are the crux of the #418 fix.
    DeleteFileW(OsWidePath(tmpPath).c_str());
    ComPtr<IMFAttributes> sinkAttrs;
    if (SUCCEEDED(MFCreateAttributes(&sinkAttrs, 2))) {
        sinkAttrs->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);
        sinkAttrs->SetUINT32(MF_SINK_WRITER_DISABLE_THROTTLING, TRUE);
    }
    ComPtr<IMFSinkWriter> sink;
    if (FAILED(OpenSinkWriter(OsWidePath(tmpPath), sinkAttrs.Get(), &sink)) || !sink) return "";
    const UINT32 vBitrate = (UINT32)(outW * outH * 6);
    int vStream = AddVideoStream(sink.Get(), /*hevc=*/false, outW, outH, fpsNum, fpsDen, vBitrate, /*allIntra=*/true);
    if (vStream < 0) return "";
    if (!SetVideoInput(sink.Get(), vStream, MFVideoFormat_NV12, outW, outH, fpsNum, fpsDen)) return "";
    int aStream = -1;
    if (hasAudio) {
        aStream = AddAacStream(sink.Get(), aRate, aCh, 96000 / 8);
        if (aStream < 0 || !SetPcm16Input(sink.Get(), aStream, aRate, aCh)) { aStream = -1; hasAudio = false; }
    }
    if (FAILED(sink->BeginWriting())) return "";

    // For progress, and for how far silence is filled in: the copy loop below
    // runs to EOS regardless, so a fragmented source (attribute 0, scan
    // fallback) merely pays one extra demux pass.
    double durationSec = ReadDurationSecWithFallback(reader.Get(), wsource);

    // Interleaved copy (samples already in the encoder input format), in
    // timestamp order: each turn reads the stream that is behind (#1085). The
    // MP4 sink holds a video sample until the audio reaches its time, and with
    // DXVA decode each held sample pins one of the decoder's few surfaces. Read
    // one video then one audio per turn, the audio (about 21 ms of AAC a read)
    // fell behind the video (33 ms a frame) a little every turn, the sink held
    // ever more frames, and once the pool ran dry the read failed or blocked:
    // every clip at or above kDxvaMinArea with a sound track. Read by time, the
    // sink holds about one frame.
    bool vDone = false, aDone = !hasAudio, failed = false, cancelled = false;
    double vAt = 0;                // seconds the video has reached
    int64_t aAt = 0;               // frames of sound written
    std::vector<float> chunk;      // the sound read and not written yet
    int64_t chunkAt = 0;           // the frame it belongs at
    bool haveChunk = false;
    std::vector<int16_t> pcm;
    // `frames` of `chunk`, or that much silence.
    auto writeSound = [&](int64_t frames, bool silent) {
        pcm.assign((size_t)frames * aCh, 0);
        if (!silent) {
            for (size_t i = 0; i < pcm.size(); i++) {
                pcm[i] = (int16_t)std::lround(std::clamp(chunk[i], -1.0f, 1.0f) * 32767.0f);
            }
        }
        const LONGLONG at = aAt * 10000000 / aRate;
        aAt += frames;
        ComPtr<IMFSample> s = MakeSample(reinterpret_cast<const uint8_t*>(pcm.data()), pcm.size() * sizeof(int16_t),
                                         at, aAt * 10000000 / aRate - at);
        const HRESULT hr = s ? sink->WriteSample((DWORD)aStream, s.Get()) : E_OUTOFMEMORY;
        if (FAILED(hr)) { ProxyStepFailed("write audio (the proxy keeps the video)", hr); aDone = true; }
    };
    double lastReported = -1;
    while (!vDone || !aDone) {
        if (cancel->load()) { cancelled = true; break; }
        if (!vDone && (aDone || vAt <= (double)aAt / aRate)) {
            double pts = 0;
            ComPtr<IMFSample> s = picture.Next(pts);
            if (FAILED(picture.readError)) { ProxyStepFailed("read video", picture.readError); failed = true; break; }
            if (!s) { vDone = true; continue; }
            // A frame the edit list cuts, or cuts into.
            if (pts < 0) {
                LONGLONG dur = 0;
                s->GetSampleDuration(&dur);
                const LONGLONG end = std::llround(pts * 1e7) + dur;
                if (end <= 1000) continue;
                s->SetSampleTime(0);
                s->SetSampleDuration(end);
                pts = 0;
            }
            vAt = std::max(vAt, pts);
            const HRESULT hr = sink->WriteSample((DWORD)vStream, s.Get());
            if (FAILED(hr)) { ProxyStepFailed("write video", hr); failed = true; break; }
            if (durationSec > 0) {
                double frac = std::min(1.0, std::max(0.0, pts / durationSec));
                if (frac - lastReported >= 0.01) {
                    lastReported = frac;
                    MainThreadQueue::Post([alive, onProgress, frac]() { if (alive->load()) onProgress(frac); });
                }
            }
        } else {
            if (!haveChunk) {
                if (!sound.Next(chunk, chunkAt)) {
                    if (FAILED(sound.readError)) ProxyStepFailed("read audio (the proxy keeps the video)", sound.readError);
                    aDone = true;
                    continue;
                }
                // The silence up to where a broken file puts its sound could
                // fill the disk. Only silence stops it, and only a minute past
                // the stated length: that can be too short, and sound that
                // simply goes on is never cut.
                if (durationSec > 0 && aAt < chunkAt && (double)chunkAt / aRate > durationSec + 60) { aDone = true; continue; }
                haveChunk = true;
            }
            // A gap, or a sound that starts late: the encoder counts what it is
            // given, so the silence is written, a second a turn: a cancel and
            // the picture get theirs in between.
            if (aAt < chunkAt) {
                writeSound(std::min<int64_t>(aRate, chunkAt - aAt), true);
            } else {
                writeSound((int64_t)(chunk.size() / aCh), false);
                haveChunk = false;
            }
        }
    }

    if (cancelled || failed) {
        sink->Finalize();  // best-effort close before delete
        DeleteFileW(OsWidePath(tmpPath).c_str());
        return "";
    }
    if (HRESULT hr = sink->Finalize(); FAILED(hr)) {
        ProxyStepFailed("finish", hr);
        DeleteFileW(OsWidePath(tmpPath).c_str());
        return "";
    }

    // Atomic publish: tmp -> final (#872). A proxy kept beside its cache name
    // would never be found, so it goes, and the next request transcodes again.
    sink.Reset();
    const std::string published = PublishExport(tmpPath, finalPath);
    if (published != finalPath) {
        if (!published.empty()) DeleteFileW(OsWidePath(published).c_str());
        return "";
    }
    MainThreadQueue::Post([alive, onProgress]() { if (alive->load()) onProgress(1.0); });
    return finalPath;
}

namespace {
std::atomic<int> g_proxyWorkers{0};
std::atomic<int> g_proxyWorkersPeak{0};
}  // namespace

std::string MakeProxySync(const std::string& source, const std::string& dir, int targetHeight,
                          std::shared_ptr<std::atomic<bool>> cancel,
                          std::shared_ptr<std::atomic<bool>> alive,
                          std::function<void(double)> onProgress) {
    struct Counted {
        Counted() {
            const int now = ++g_proxyWorkers;
            int peak = g_proxyWorkersPeak.load();
            while (now > peak && !g_proxyWorkersPeak.compare_exchange_weak(peak, now)) {}
        }
        ~Counted() { --g_proxyWorkers; }
    } counted;
    const int height = proxycache::ClampHeight(targetHeight);
    // Filed under the source's key (#1086). An entry already there is the proxy.
    const std::string key = proxycache::KeyForSource(source, height);
    if (key.empty()) return "";
    if (const std::string found = proxycache::Find(dir, key, source); !found.empty()) return found;
    const std::string finalPath = proxycache::PathForKey(dir, key);
    // The tmp keeps a .mp4 extension so MFCreateSinkWriterFromURL infers the
    // MP4 container (".tmp" leaves it ambiguous).
    return TranscodeProxySync(source, finalPath + ".writing.mp4", finalPath, height, cancel, alive, onProgress);
}

IVideoEngineTestHooks::ProxyJobsForTests ProxyWorkersForTests(bool resetPeak, int waiting) {
    IVideoEngineTestHooks::ProxyJobsForTests s;
    s.supported = true;
    s.working = g_proxyWorkers.load();
    s.peak = resetPeak ? g_proxyWorkersPeak.exchange(s.working) : g_proxyWorkersPeak.load();
    s.waiting = waiting;
    return s;
}

// ── Image-sequence / GIF export (#449 leg 2, Windows half) ────────────────
// Mirrors AppleVideoEngine::ExportImageFramesSync. Runs the SAME headless
// compositor loop as ExportCompositionSync but writes a PNG sequence (format 1)
// or a single animated GIF (format 2) via WIC instead of feeding a sink writer.
// PNG sequence honours previewTransparent (straight-alpha PNGs); GIF is always
// opaque (matches Mac). Called from ExportCompositionSync when settings.format
// != 0, after the missing-source guard + decoder build, so `decoders` is ready.
namespace {

namespace {

constexpr long kGifMaxFrames = 900;

// The composited buffer is PREMULTIPLIED (BlitClipTransform's "over" is premul;
// an opaque BlitFit clip is a=255 so premul==straight). WIC 32bppBGRA is STRAIGHT
// alpha, so un-premultiply before writing a transparent PNG. Opaque frames are
// unchanged (a=255 -> identity).
void UnpremultiplyBgra(std::vector<uint8_t>& buf) {
    for (size_t k = 0; k + 3 < buf.size(); k += 4) {
        const unsigned a = buf[k + 3];
        if (a == 0) { buf[k] = buf[k + 1] = buf[k + 2] = 0; }
        else if (a < 255) {
            buf[k]     = (uint8_t)std::min<unsigned>(255, (buf[k]     * 255u + a / 2) / a);
            buf[k + 1] = (uint8_t)std::min<unsigned>(255, (buf[k + 1] * 255u + a / 2) / a);
            buf[k + 2] = (uint8_t)std::min<unsigned>(255, (buf[k + 2] * 255u + a / 2) / a);
        }
    }
}

// One straight-alpha 32bppBGRA PNG to a file path via WIC.
bool WriteBgraPngFile(IWICImagingFactory* wic, const std::wstring& pathW,
                      int W, int H, const uint8_t* bgra) {
    Microsoft::WRL::ComPtr<IWICStream> stream;
    if (FAILED(wic->CreateStream(&stream))) return false;
    if (FAILED(stream->InitializeFromFilename(pathW.c_str(), GENERIC_WRITE))) return false;
    Microsoft::WRL::ComPtr<IWICBitmapEncoder> enc;
    if (FAILED(wic->CreateEncoder(GUID_ContainerFormatPng, nullptr, &enc))) return false;
    if (FAILED(enc->Initialize(stream.Get(), WICBitmapEncoderNoCache))) return false;
    Microsoft::WRL::ComPtr<IWICBitmapFrameEncode> frame;
    if (FAILED(enc->CreateNewFrame(&frame, nullptr))) return false;
    if (FAILED(frame->Initialize(nullptr))) return false;
    if (FAILED(frame->SetSize((UINT)W, (UINT)H))) return false;
    WICPixelFormatGUID pf = GUID_WICPixelFormat32bppBGRA;
    if (FAILED(frame->SetPixelFormat(&pf))) return false;
    if (FAILED(frame->WritePixels((UINT)H, (UINT)W * 4, (UINT)W * H * 4,
                                  const_cast<uint8_t*>(bgra)))) return false;
    if (FAILED(frame->Commit())) return false;
    if (FAILED(enc->Commit())) return false;
    return true;
}

}  // namespace

} // namespace

namespace {

std::string ExportImageFramesWinSync(const ParsedComposition& comp,
                                     std::vector<ClipDecoder>& decoders,
                                     const ExportSettings& settings,
                                     const std::string& outPath,
                                     std::shared_ptr<std::atomic<bool>> cancel,
                                     std::shared_ptr<std::atomic<bool>> alive,
                                     std::function<void(double)> onProgress,
                                     std::string& errorOut) {
    const bool gif = settings.format == 2;
    const int W = comp.width, H = comp.height;
    const double fps = comp.fps > 0 ? comp.fps : 30;
    const double duration = comp.duration > 0 ? comp.duration : 0;
    const int totalFrames = std::max(1, (int)std::llround(duration * fps));
    const int trackCount = std::max(1, comp.trackCount);

    Microsoft::WRL::ComPtr<IWICImagingFactory> wic = ThreadWicFactory();
    if (!wic) {
        errorOut = "The image encoder could not be created.";
        return "";
    }
    MakeParentDirs(outPath);

    // PNG sequence: frames land as base_00001.png, written under temp names
    // and put in place only when the export finishes (#879).
    // previewTransparent -> straight-alpha PNGs.
    FrameSequence frames(outPath);
    const uint8_t clearA = (!gif && comp.previewTransparent) ? 0 : 255;
    const USHORT delayCs = (USHORT)std::max(2L, std::lround(100.0 / fps));  // GIF centiseconds

    // GIF encoder + NETSCAPE2.0 loop-forever, opened on a tmp file.
    const std::string tmpPath = outPath + ".tmp";
    Microsoft::WRL::ComPtr<IWICStream> gifStream;
    Microsoft::WRL::ComPtr<IWICBitmapEncoder> gifEnc;
    if (gif) {
        DeleteFileW(OsWidePath(tmpPath).c_str());
        if (FAILED(wic->CreateStream(&gifStream)) ||
            FAILED(gifStream->InitializeFromFilename(OsWidePath(tmpPath).c_str(), GENERIC_WRITE)) ||
            FAILED(wic->CreateEncoder(GUID_ContainerFormatGif, nullptr, &gifEnc)) ||
            FAILED(gifEnc->Initialize(gifStream.Get(), WICBitmapEncoderNoCache))) {
            errorOut = "The GIF could not be created. Check the destination folder and permissions.";
            return "";
        }
        Microsoft::WRL::ComPtr<IWICMetadataQueryWriter> emw;
        if (SUCCEEDED(gifEnc->GetMetadataQueryWriter(&emw))) {
            UCHAR netscape[] = { 'N','E','T','S','C','A','P','E','2','.','0' };
            PROPVARIANT app; PropVariantInit(&app);
            app.vt = VT_UI1 | VT_VECTOR; app.caub.cElems = 11; app.caub.pElems = netscape;
            emw->SetMetadataByName(L"/appext/Application", &app);
            UCHAR loopData[] = { 0x03, 0x01, 0x00, 0x00 };  // len=3, id=1, loop=0 (forever)
            PROPVARIANT data; PropVariantInit(&data);
            data.vt = VT_UI1 | VT_VECTOR; data.caub.cElems = 4; data.caub.pElems = loopData;
            emw->SetMetadataByName(L"/appext/Data", &data);
            // pElems point at stack buffers: do NOT PropVariantClear (would free them).
        }
    }

    std::vector<uint8_t> frameBgra((size_t)W * H * 4);
    long frameCount = 0;
    double lastReported = -1;
    bool cancelled = false, failed = false;
    std::unordered_map<std::string, double> liveCooldown;   // #455 export-local
    // The GPU compositor draws each frame and reads it back once, since WIC
    // encodes from memory (#1052); the CPU's only without one, or once the
    // device fails. Live terms as the sink path's.
    g_exportGpuFrames.store(0);
    std::unique_ptr<GpuCompositor> gpu;
    if (!comp.cpuCompositor && GpuDrawable(decoders)) gpu = std::make_unique<GpuCompositor>();
    LiveServe live{ &liveCooldown, /*realtime=*/false, nullptr, -1, nullptr };

    for (int i = 0; i < totalFrames; i++) {
        if (cancel->load()) { cancelled = true; break; }
        const double t = i / fps;

        // Compose the frame (same top-wins, aspect-fit compositor as the sink
        // path). Clear to previewTransparent alpha for PNG; opaque for GIF.
        if (gpu && gpu->ComposeAt(frameBgra, W, H, clearA == 0, decoders, trackCount, t, &live)) {
            g_exportGpuFrames.fetch_add(1);
        } else {
            gpu.reset();
            frameBgra.resize((size_t)W * H * 4);
            for (size_t k = 0; k < frameBgra.size(); k += 4) {
                frameBgra[k] = 0; frameBgra[k + 1] = 0; frameBgra[k + 2] = 0; frameBgra[k + 3] = clearA;
            }
            CompositeTracksAt(frameBgra, W, H, decoders, trackCount, t, liveCooldown, /*realtime=*/false);
        }

        if (gif) {
            if (frameCount >= kGifMaxFrames) {
                errorOut = "GIF export is limited to 900 frames. Lower the frame rate or shorten the timeline.";
                failed = true; break;
            }
            // Quantize this opaque frame to an 8bpp indexed palette (WIC GIF input).
            Microsoft::WRL::ComPtr<IWICBitmap> bmp;
            Microsoft::WRL::ComPtr<IWICPalette> pal;
            Microsoft::WRL::ComPtr<IWICFormatConverter> conv;
            Microsoft::WRL::ComPtr<IWICBitmapFrameEncode> frame;
            if (FAILED(wic->CreateBitmapFromMemory((UINT)W, (UINT)H, GUID_WICPixelFormat32bppBGRA,
                    (UINT)W * 4, (UINT)frameBgra.size(), frameBgra.data(), &bmp)) ||
                FAILED(wic->CreatePalette(&pal)) ||
                FAILED(pal->InitializeFromBitmap(bmp.Get(), 256, FALSE)) ||
                FAILED(wic->CreateFormatConverter(&conv)) ||
                FAILED(conv->Initialize(bmp.Get(), GUID_WICPixelFormat8bppIndexed,
                        WICBitmapDitherTypeErrorDiffusion, pal.Get(), 0.0, WICBitmapPaletteTypeCustom)) ||
                FAILED(gifEnc->CreateNewFrame(&frame, nullptr)) ||
                FAILED(frame->Initialize(nullptr)) ||
                FAILED(frame->SetSize((UINT)W, (UINT)H))) {
                errorOut = "Writing a GIF frame failed."; failed = true; break;
            }
            Microsoft::WRL::ComPtr<IWICMetadataQueryWriter> mw;
            if (SUCCEEDED(frame->GetMetadataQueryWriter(&mw))) {
                PROPVARIANT v; PropVariantInit(&v);
                v.vt = VT_UI2; v.uiVal = delayCs;
                mw->SetMetadataByName(L"/grctlext/Delay", &v);
                PropVariantClear(&v);
            }
            frame->SetPalette(pal.Get());
            if (FAILED(frame->WriteSource(conv.Get(), nullptr)) || FAILED(frame->Commit())) {
                errorOut = "Writing a GIF frame failed."; failed = true; break;
            }
        } else {
            std::vector<uint8_t> straight = frameBgra;
            UnpremultiplyBgra(straight);
            const std::string framePath = frames.NextTempPath();
            if (!WriteBgraPngFile(wic.Get(), OsWidePath(framePath), W, H, straight.data())) {
                errorOut = "Writing a PNG frame failed. The disk may be full or the destination read-only.";
                failed = true; break;
            }
        }
        frameCount++;

        if (duration > 0) {
            double frac = t / duration;
            if (frac < 0) frac = 0; if (frac > 1) frac = 1;
            if (frac - lastReported >= 0.01) {
                lastReported = frac;
                MainThreadQueue::Post([alive, onProgress, frac]() { if (alive->load()) onProgress(frac); });
            }
        }
    }

    if (cancelled || failed) {
        if (cancelled) errorOut.clear();  // cancel is not an error
        gifEnc.Reset(); gifStream.Reset();
        if (gif) DeleteFileW(OsWidePath(tmpPath).c_str());
        frames.Discard();
        return "";
    }

    if (frameCount == 0) { errorOut = "Nothing to export: the composition produced no frames."; return ""; }

    std::string written = outPath;
    if (gif) {
        if (FAILED(gifEnc->Commit())) {
            errorOut = "The GIF could not be written. The disk may be full.";
            gifEnc.Reset(); gifStream.Reset(); DeleteFileW(OsWidePath(tmpPath).c_str());
            return "";
        }
        gifEnc.Reset(); gifStream.Reset();   // close the file before renaming
        written = PublishExport(tmpPath, outPath);
        if (written.empty()) {
            errorOut = "The GIF could not be saved to the destination.";
            return "";
        }
    } else {
        const FrameSequence::Published published = frames.Publish();
        if (published.failed > 0) {
            errorOut = "Some PNG frames could not be saved to the destination.";
            return "";
        }
        // A frame kept beside its name is named, as a single file's would be.
        if (!published.firstKeptAside.empty()) written = published.firstKeptAside;
    }

    MainThreadQueue::Post([alive, onProgress]() { if (alive->load()) onProgress(1.0); });
    return written;
}

}  // namespace

// Export the descriptor to a self-contained file at outPath. Reuses the session
// compositor headless: parse (useProxies=FALSE, originals only), decode each
// clip, and for every output frame compose all tracks (top-wins, aspect-fit) at
// the raster fps, feeding an IMFSinkWriter H.264/HEVC video stream plus a mixed
// PCM->AAC audio stream honoring #415 gains. Mirrors AppleVideoEngine::
// ExportCompositionSync lifetime discipline (own thread, cancel/alive, tmp-then-
// rename, throttled main-thread progress). The MF SinkWriter has no QuickTime
// writer and no HEVC with alpha, so a MOV or HEVC (Alpha) request is refused
// with the reason (#887); the Video Exporter refuses it first.
std::string ExportCompositionSync(const std::string& descriptorJson,
                                  const std::string& settingsJson,
                                  const std::string& outPath,
                                  std::shared_ptr<std::atomic<bool>> cancel,
                                  std::shared_ptr<std::atomic<bool>> alive,
                                  std::function<void(double)> onProgress,
                                  std::string& errorOut) {
    ComMtaScope com;
    ParsedComposition comp = ParseDescriptor(descriptorJson, /*useProxies=*/false);
    if (!comp.ok) {
        errorOut = "Could not prepare the export: " + comp.error;
        fprintf(stderr, "[video] export: %s\n", comp.error.c_str());
        return "";
    }
    ExportSettings settings = ReadExportSettings(settingsJson);
    // MOV and HEVC (Alpha) are Mac only (videoExporterUnavailableReason):
    // refused, never written as MP4 / H.264 under the choice made (#887).
    if (settings.isMov || settings.hevcAlpha) {
        errorOut = settings.hevcAlpha
            ? "HEVC (Alpha) and MOV are not available on Windows. Use H.264 or HEVC in MP4, or a PNG Sequence to keep transparency."
            : "MOV is not available on Windows. Export as MP4.";
        fprintf(stderr, "[video] export: %s\n", errorOut.c_str());
        return "";
    }

    const int W = comp.width, H = comp.height;
    const double fps = comp.fps > 0 ? comp.fps : 30;
    const double duration = comp.duration > 0 ? comp.duration : 0;
    if (W <= 0 || H <= 0 || duration <= 0) {
        errorOut = "Nothing to export: the composition is empty. A source file may be missing or unreadable.";
        fprintf(stderr, "[video] export: empty composition\n");
        return "";
    }
    const int totalFrames = std::max(1, (int)std::llround(duration * fps));
    const int trackCount = std::max(1, comp.trackCount);

    // Video decoders (originals). Shared builder (#419 V2b): a matted clip gets
    // its matte reader here too, so per-pixel matte alpha rides through
    // BlitActiveClip and exported overlays match the preview (the
    // preview==export contract).
    // A missing source is dropped during descriptor parsing (ParseDescriptor
    // skips clips whose file does not exist). If that left NO video to composite
    // but a video clip WAS dropped for a missing file, fail up front with a
    // source-class message instead of silently exporting a black video (mirrors
    // the Mac error taxonomy, #449 leg 3). Checked before any output file is
    // created so nothing is left behind on failure. Audio-only compositions
    // legitimately have no video clips and are unaffected.
    if (comp.videoClips.empty() && comp.droppedMissingSource) {
        errorOut = "The export could not read its source video. A source file is missing or unreadable.";
        fprintf(stderr, "[video] export: no readable video source (dropped for missing file)\n");
        return "";
    }

    // Decode capped at the EXPORT raster × clip scale — output pixels can't
    // show more (same cap as playback; see MaxDisplayScale).
    std::vector<ClipDecoder> decoders = BuildClipDecoders(comp.videoClips, "export", W, H);

    // #449 leg 2: a PNG-sequence / GIF export reuses the compositor above but
    // writes image files via WIC instead of feeding a sink writer (no audio).
    if (settings.format != 0) {
        return ExportImageFramesWinSync(comp, decoders, settings, outPath, cancel, alive, onProgress, errorOut);
    }

    // Audio sources.
    const UINT32 aRate = kExportAudioRate, aCh = 2;
    std::vector<AudioClipSource> audio;
    for (const AudioClipSpec& spec : comp.audioClips) {
        if (spec.gain <= 0.0f) continue;
        AudioClipSource a;
        if (a.Open(spec, (int)aRate)) audio.push_back(std::move(a));
    }
    const bool hasAudio = !audio.empty();

    // Sink writer -> a .mp4 tmp (forces the MP4 container regardless of the
    // requested .mov extension); rename to outPath on success.
    const bool dbg = std::getenv("MAGERIE_VIDEO_DEBUG") != nullptr;
    auto logHr = [dbg](const char* label, HRESULT hr) {
        if (dbg) { char b[128]; snprintf(b, sizeof(b), "[vid-export] %s hr=0x%08lX\n", label, (unsigned long)hr); std::cerr << b; std::cerr.flush(); }
    };

    std::string tmpPath = outPath + ".writing.mp4";
    DeleteFileW(OsWidePath(tmpPath).c_str());
    MakeParentDirs(outPath);
    // Frames go in as D3D11 surfaces on the video device when it has one
    // (MAGERIE_EXPORT_MEMORY_INPUT=1: system memory, for an A/B).
    static const bool s_memoryInput = []() { const char* e = std::getenv("MAGERIE_EXPORT_MEMORY_INPUT"); return e && *e; }();
    g_exportSurfaceFrames.store(0);
    g_exportGpuFrames.store(0);
    IMFDXGIDeviceManager* videoMgr = s_memoryInput || g_exportMemoryInputForTests.load() ? nullptr : GetVideoDxgiManager();
    SurfacePool surfaces;
    const bool useSurfaces = videoMgr && surfaces.Init(videoMgr, W, H, kSurfaceSlots);
    // The GPU compositor draws straight into the slot. It holds the textures
    // it drew into, so it is declared after the pool and goes first. None:
    // the CPU composites.
    std::unique_ptr<GpuCompositor> gpu;
    if (useSurfaces && !comp.cpuCompositor && GpuDrawable(decoders)) gpu = std::make_unique<GpuCompositor>();
    // HW encoder MFT + no realtime throttling (#418 perf), same as the proxy path.
    ComPtr<IMFAttributes> sinkAttrs;
    if (SUCCEEDED(MFCreateAttributes(&sinkAttrs, 3))) {
        sinkAttrs->SetUINT32(MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, TRUE);
        sinkAttrs->SetUINT32(MF_SINK_WRITER_DISABLE_THROTTLING, TRUE);
        if (useSurfaces) sinkAttrs->SetUnknown(MF_SINK_WRITER_D3D_MANAGER, videoMgr);
    }
    ComPtr<IMFSinkWriter> sink;
    HRESULT hr = OpenSinkWriter(OsWidePath(tmpPath), sinkAttrs.Get(), &sink);
    if (FAILED(hr) || !sink) {
        errorOut = "The output file could not be created. Check the destination folder and permissions.";
        logHr("SinkWriterFromURL", hr);
        return "";
    }

    const UINT32 fpsNum = (UINT32)std::llround(fps * 1000), fpsDen = 1000;
    // Explicit bitrate (#449) overrides the quality ladder.
    long long bitrate = settings.bitrateKbps > 0
        ? settings.bitrateKbps * 1000
        : (long long)std::llround((double)W * H * fps * settings.bpp);
    int vStream = AddVideoStream(sink.Get(), settings.hevc, W, H, fpsNum, fpsDen, (UINT32)bitrate, /*allIntra=*/false);
    if (vStream < 0) {
        errorOut = settings.hevc ? "The HEVC encoder is not available on this system. Install the HEVC Video Extensions or use H.264."
                                 : "The H.264 encoder is not available on this system.";
        logHr("AddVideoStream(failed)", 0);
        if (settings.hevc) fprintf(stderr, "[video] export: HEVC encoder unavailable\n");
        return "";
    }
    // +W*4 stride declares our composited buffer as TOP-DOWN (RGB32 is bottom-up
    // by default in MF -> would export upside down, #418).
    if (!SetVideoInput(sink.Get(), vStream, MFVideoFormat_RGB32, W, H, fpsNum, fpsDen, (LONG)W * 4)) {
        errorOut = settings.hevc ? "The HEVC encoder is not available on this system. Install the HEVC Video Extensions or use H.264."
                                 : "The video encoder could not be set up.";
        logHr("SetVideoInput(RGB32 failed)", 0);
        if (settings.hevc) fprintf(stderr, "[video] export: HEVC encoder unavailable\n");
        return "";
    }
    int aStream = -1;
    if (hasAudio) {
        aStream = AddAacStream(sink.Get(), aRate, aCh, kExportAacBytesPerSec);
        if (aStream < 0 || !SetPcm16Input(sink.Get(), aStream, aRate, aCh)) { logHr("audio stream setup failed", 0); aStream = -1; }
    }
    hr = sink->BeginWriting();
    if (FAILED(hr)) {
        errorOut = "The output file could not be written. The disk may be full or the destination read-only.";
        logHr("BeginWriting", hr);
        return "";
    }

    std::vector<uint8_t> frameBgra((size_t)W * H * 4);
    const int audioPerFrame = (int)(aRate / fps);
    std::vector<int16_t> pcm((size_t)audioPerFrame * aCh);
    bool cancelled = false, failed = false;
    double lastReported = -1;
    std::unordered_map<std::string, double> liveCooldown;   // #455 export-local
    // The GPU compositor's live terms: the CPU path's below.
    LiveServe live{ &liveCooldown, /*realtime=*/false, nullptr, -1, nullptr };

    for (int i = 0; i < totalFrames; i++) {
        if (cancel->load()) { cancelled = true; break; }
        const double t = i / fps;

        // Compose the frame (opaque black, bottom-to-top so top wins). Same
        // compositor as playback: fit + user transform (bilinear) + opacity/
        // fade + matte alpha (#419 V2b), live filters (#455) and custom
        // transition pairs (#456) served with NO realtime budget (every frame
        // waits), so preview == export by construction.
        auto composeOnCpu = [&]() {
            for (size_t k = 0; k < frameBgra.size(); k += 4) {
                frameBgra[k] = 0; frameBgra[k + 1] = 0; frameBgra[k + 2] = 0; frameBgra[k + 3] = 255;
            }
            CompositeTracksAt(frameBgra, W, H, decoders, trackCount, t, liveCooldown, /*realtime=*/false);
        };
        const LONGLONG ptsHns = (LONGLONG)std::llround(t * 1e7);
        const LONGLONG durHns = (LONGLONG)std::llround(1.0 / fps * 1e7);
        ComPtr<IMFSample> vSample;
        if (useSurfaces) {
            const int slot = surfaces.Acquire(kSurfaceWaitMs);
            if (slot < 0) { logHr("surface slot (encoder stalled)", E_FAIL); failed = true; break; }
            if (gpu && gpu->ComposeInto(surfaces.Texture(slot), /*transparent=*/false, decoders, trackCount, t, &live)) {
                g_exportGpuFrames.fetch_add(1);
            } else {
                gpu.reset();   // the device failed: the CPU from here
                composeOnCpu();
                surfaces.Upload(slot, frameBgra.data());
            }
            vSample = surfaces.Sample(slot, ptsHns, durHns);
            if (vSample) g_exportSurfaceFrames.fetch_add(1);
        } else {
            composeOnCpu();
            vSample = MakeSample(frameBgra.data(), frameBgra.size(), ptsHns, durHns);
        }
        HRESULT vhr = vSample ? sink->WriteSample((DWORD)vStream, vSample.Get()) : E_FAIL;
        if (FAILED(vhr)) { logHr("WriteSample(video)", vhr); failed = true; break; }

        // Mix this frame's audio slice (float -> clamped int16) and write it.
        if (aStream >= 0) {
            std::fill(pcm.begin(), pcm.end(), (int16_t)0);
            const int64_t base = (int64_t)std::llround(t * aRate);
            for (auto& src : audio) {
                // #448 L1a: keep clips whose envelope carries the audible curve
                // even at flat gain 0; muted/disabled stay empty-ramp + gain 0.
                if (src.spec.gain <= 0.0f && src.spec.volumeRamps.empty()) continue;
                const bool hasEnv = !src.spec.volumeRamps.empty();
                const double clipEnd = src.spec.timelineStart + src.spec.duration;
                for (int f = 0; f < audioPerFrame; f++) {
                    const double tlt = (double)(base + f) / aRate;
                    if (tlt < src.spec.timelineStart - 1e-9 || tlt >= clipEnd) continue;
                    float l = 0, r = 0;
                    if (!src.Sample(src.spec.sourceIn + (tlt - src.spec.timelineStart) * src.spec.speed, l, r)) continue;
                    // #419 V1: per-sample linear fadeIn/fadeOut ramp, same math as
                    // playback + the video ClipOpacityAt.
                    double fadeMul = 1.0;
                    if (src.spec.fadeInSec > 1e-6) {
                        const double local = tlt - src.spec.timelineStart;
                        if (local < src.spec.fadeInSec) fadeMul = std::min(fadeMul, std::max(0.0, local / src.spec.fadeInSec));
                    }
                    if (src.spec.fadeOutSec > 1e-6) {
                        const double fromEnd = clipEnd - tlt;
                        if (fromEnd < src.spec.fadeOutSec) fadeMul = std::min(fadeMul, std::max(0.0, fromEnd / src.spec.fadeOutSec));
                    }
                    // #448 L1a: envelope REPLACES flat gain, fades MULTIPLY (same
                    // as playback so export == preview). Empty ramps = flat path.
                    const float baseGain = hasEnv
                        ? (float)VolumeEnvelopeAt(src.spec.volumeRamps, tlt - src.spec.timelineStart)
                        : src.spec.gain;
                    const float g = baseGain * (float)fadeMul;
                    const float L = l * g;
                    const float R = r * g;
                    auto clamp16 = [](float v) -> int16_t {
                        int iv = (int)std::lround(v * 32767.0f);
                        if (iv > 32767) iv = 32767; else if (iv < -32768) iv = -32768;
                        return (int16_t)iv;
                    };
                    int idx = f * aCh;
                    int lv = pcm[idx] + clamp16(L); if (lv > 32767) lv = 32767; else if (lv < -32768) lv = -32768;
                    int rv = pcm[idx + 1] + clamp16(R); if (rv > 32767) rv = 32767; else if (rv < -32768) rv = -32768;
                    pcm[idx] = (int16_t)lv; pcm[idx + 1] = (int16_t)rv;
                }
            }
            ComPtr<IMFSample> aSample = MakeSample(reinterpret_cast<const uint8_t*>(pcm.data()),
                                                   pcm.size() * sizeof(int16_t), ptsHns, durHns);
            if (aSample) sink->WriteSample((DWORD)aStream, aSample.Get());
        }

        double frac = (double)(i + 1) / totalFrames;
        if (frac - lastReported >= 0.01) {
            lastReported = frac;
            MainThreadQueue::Post([alive, onProgress, frac]() { if (alive->load()) onProgress(frac); });
        }
    }

    if (cancelled || failed) {
        if (failed && !cancelled && errorOut.empty())
            errorOut = "Encoding failed partway. The disk may be full or a source became unreadable.";
        sink->Finalize();
        DeleteFileW(OsWidePath(tmpPath).c_str());
        return "";
    }
    hr = sink->Finalize();
    if (FAILED(hr)) {
        errorOut = "Finalizing the file failed. The disk may be full.";
        logHr("Finalize", hr);
        DeleteFileW(OsWidePath(tmpPath).c_str());
        return "";
    }

    sink.Reset();   // close the temp file before it moves
    const std::string written = PublishExport(tmpPath, outPath);
    if (written.empty()) {
        errorOut = "The file could not be saved to the destination.";
        return "";
    }
    MainThreadQueue::Post([alive, onProgress]() { if (alive->load()) onProgress(1.0); });
    return written;
}

}  // namespace winvideo
}  // namespace magerie
