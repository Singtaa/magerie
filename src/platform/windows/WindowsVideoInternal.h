// WindowsVideoInternal.h - what the Windows video engine's source files share
// (#819 item 6): the types more than one of them uses, and the functions one
// defines and another calls, all in magerie::winvideo. Not a public header:
// only src/platform/windows/WindowsVideo*.cpp include it, and each includes it
// first (it sets the Windows SDK version before any Windows header).
#pragma once

// MF frame-rotation + advanced video-processing attributes are gated Win8+ in
// the SDK headers; the project builds _WIN32_WINNT=0x0601 (Win7). Bump it for
// the video files only, which include this header first. Must precede every
// Windows header include.
#ifdef _WIN32_WINNT
#undef _WIN32_WINNT
#endif
#define _WIN32_WINNT 0x0A00
#ifdef WINVER
#undef WINVER
#endif
#define WINVER 0x0A00
#ifdef NTDDI_VERSION
#undef NTDDI_VERSION
#endif
#define NTDDI_VERSION 0x0A000000
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif

#include "fs/LongPath.h"          // OsWidePath / OsFsPath: every media path (#952)
#include "video/Descriptor.h"
#include "video/AudioReadLimit.h"
#include "video/FrameReadLimit.h"
#include "video/IVideoEngineTestHooks.h"
#include "video/IVideoEngine.h"
#include "video/LiveRetryClock.h"
#include "renderer/TextureRegistry.h"
#include "async/TaskQueue.h"
#include "async/MainThreadQueue.h"  // marshal proxy/export callbacks to the main thread
#include "runtime/MainLoop.h"           // a finished frame or a thread exit wakes the loop
#include "async/DecodedImage.h"
#include "platform/windows/D2DRenderer.h"  // GetD2DContext() + D2D1 bitmap types (Windows-side)
#include "platform/windows/WicFactory.h"
#include "platform/windows/Mp4AudioTiming.h"
#include "platform/windows/WindowsVideoEngine.h"

#include <windows.h>
#include <d3d11_4.h>      // dedicated MF decode device + ID3D11Multithread (DXVA hw decode)
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>
#include <propvarutil.h>
#include <wrl/client.h>
#include <mmreg.h>        // WAVEFORMATEXTENSIBLE, WAVE_FORMAT_IEEE_FLOAT
#include <mmdeviceapi.h>  // IMMDeviceEnumerator (default render endpoint)
#include <audioclient.h>  // WASAPI shared-mode render (W2.5 audio mix)
#include <shlobj.h>       // SHGetKnownFolderPath (proxy cache dir, W3)
#include <wincodec.h>     // WIC: PNG-sequence + animated-GIF export (#449 leg 2)
#include <atomic>
#include <mutex>
#include <optional>
#include <thread>
#include <tuple>
#include <unordered_map>


#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <condition_variable>
#include <deque>
#include <future>
#include <iostream>
#include <memory>
#include <mutex>
#include <string>
#include <filesystem>
#include <thread>
#include <unordered_map>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace magerie {
namespace winvideo {

// ── COM apartment scope for a worker / decode thread ─────────────────────
struct ComMtaScope {
    bool held = false;
    ComMtaScope() {
        HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
        held = SUCCEEDED(hr);
    }
    ~ComMtaScope() { if (held) CoUninitialize(); }
    ComMtaScope(const ComMtaScope&) = delete;
    ComMtaScope& operator=(const ComMtaScope&) = delete;
};

bool FileExistsW(const std::wstring& wpath);
// A media path for Win32 and Media Foundation is OsWidePath (fs/LongPath.h):
// the \\?\ form past MAX_PATH (#952). These open one in either form.
HRESULT OpenSourceReader(const std::wstring& wpath, IMFAttributes* attrs, IMFSourceReader** out);
HRESULT OpenSinkWriter(const std::wstring& wpath, IMFAttributes* attrs, IMFSinkWriter** out);
// The folder that will hold utf8Path, made at any depth (SHCreateDirectoryExW
// stops at MAX_PATH).
void MakeParentDirs(const std::string& utf8Path);
std::string Narrow(const std::wstring& wide);
double ReadDurationSecWithFallback(IMFSourceReader* reader, const std::wstring& wpath);
// TEST ONLY (#901): the next `n` container duration scans fail at open.
void SetDurationScanFailuresForTests(int n);
VideoSourceInfo ProbeSync(const std::string& path);
std::vector<uint8_t> Rotate4(const std::vector<uint8_t>& src, int& w, int& h, int rotation);

std::vector<uint8_t> ResampleBoxRGBA(const std::vector<uint8_t>& src, int sw, int sh,
                                     int dw, int dh);

std::vector<uint8_t> ResampleBilinear4(const std::vector<uint8_t>& src, int sw, int sh,
                                       int dw, int dh);

IMFDXGIDeviceManager* GetVideoDxgiManager();
// The manager's current device (null: no hardware device); a device loss swaps it.
ComPtr<ID3D11Device> GetVideoD3DDevice();
void DisableReaderVideoProcessorFrc(IMFSourceReader* reader);

ComPtr<IMFSourceReader> CreateRgb32VideoReader(const std::wstring& wpath, int& rotationOut,
                                               int targetW = 0, int targetH = 0,
                                               bool allowDxva = false);

// HW decoders misbehave below their minimum resolutions (the 64x48 pixel-e2e
// fixtures came back wrong under DXVA on real hardware) and small streams
// decode fine on CPU — only sources at/above this area get the D3D manager.
static constexpr uint64_t kDxvaMinArea = 640ull * 360ull;

bool ProbeNativeVideoSize(const std::wstring& wpath, UINT32& w, UINT32& h, int& rotation);

// Decoded RGB32 frame as opaque BGRA (RGB32 stores B,G,R,X; we force A=255).
struct BgraFrame {
    std::vector<uint8_t> bgra;  // w*h*4, top-down BGRA
    int w = 0, h = 0;
};

bool ReadNextBgra(IMFSourceReader* reader, BgraFrame& out, double& ptsSec);
ComPtr<IMFSample> ReadNextSample(IMFSourceReader* reader, double& ptsSec);
// The reader's RGB32 output size and stride (negative: bottom-up rows).
bool ReaderFrameGeometry(IMFSourceReader* reader, int& w, int& h, LONG& stride);
bool ExtractBgraFromSample(IMFSourceReader* reader, IMFSample* sample, BgraFrame& out);
DecodedImage ThumbnailSync(const std::string& path, double timeSec, int maxDim);

// One strip of `tileCount` frames composed left-to-right into a single RGBA
// buffer (timeline clip-pill filmstrips). Tiles sample the source uniformly:
// times[i] = duration * (i + 0.5) / count. Mirrors AppleVideoEngine::FilmstripSync.
struct FilmstripImage {
    DecodedImage strip;
    int tileWidth = 0;
    int tileCount = 0;
};

FilmstripImage FilmstripSync(const std::string& path, int count, int tileHeight,
                             const std::atomic<bool>* alive = nullptr);

struct ClipSpec {
    std::string path;          // resolved source (proxy preferred), existed at parse
    double timelineStart = 0;
    double duration = 0;
    double sourceIn = 0;
    double speed = 1;
    int trackIndex = 0;
    // Transforms / fit / fades (#419 V1). Defaults reproduce today's aspect-fit +
    // identity + full-opacity + no-fade behavior, so a clip without these fields
    // composites byte-identically (BlitFit is kept for that exact path).
    std::string fit = "fit";   // "fit" | "fill" | "stretch" | "source"
    double tx = 0.0;           // raster-fraction x offset from fitted position
    double ty = 0.0;           // raster-fraction y offset
    double scale = 1.0;        // scale relative to fitted size
    double rotation = 0.0;     // degrees, clockwise
    double opacity = 1.0;      // 0..1, multiplies the fade ramps
    double fadeInSec = 0.0;    // opacity ramp 0->1 over the first N sec
    double fadeOutSec = 0.0;   // opacity ramp ->0 over the last N sec
    // Transitions (#446, #456) arrive lowered by the core. Set on the lowered TAIL clip of a custom-transition pair: per frame in
    // [transitionStart, transitionStart + transitionDur) the compositor serves
    // {conformed tail frame, conformed incoming frame, progress} through the
    // 2-input live service and, when served, draws the blended output at the
    // tail's z and SKIPS the incoming clip's own draw. A miss renders the pair
    // as lowered (opaque tail + incoming fade-in) = plain-dissolve fallback.
    std::string transitionGraphRef;
    double transitionStart = 0.0;
    double transitionDur = 0.0;
    int transitionIncomingClipId = -1;
    // Pairs a custom-transition tail with its incoming clip: the clip's index
    // in the core's lowered video list (ParseDescriptor).
    int clipId = -1;
    // Two-stream alpha (#419 V2b): path of the clip's LUMA-MATTE sibling (an
    // ordinary opaque H.264 whose luma IS the alpha; the color stream is
    // straight RGB per the bake). Empty = opaque clip, byte-identical path.
    std::string mattePath;
    // Transform keyframes (#448 L1b): [t, x, y, scale, rotationDeg, opacity]
    // full snapshots, clip-relative seconds, sorted by t. Non-empty REPLACES
    // the static tx/ty/scale/rotation/opacity (fit still frames the base rect);
    // the compositor interpolates per frame and FORCES the transform path (no
    // BlitFit fast path). Mirrors AppleVideoEngine's ParsedClip.transformKeys.
    std::vector<std::array<double, 6>> transformKeys;
    // Live clip filters (#455 / #419 V3a): opaque JS token = the enabled-only
    // filter refs newline-joined (the engine never interprets refs). Non-empty
    // routes the clip through the live frame service each frame (like keys).
    std::string liveFilter;
};

// A clip that sounds (W2.5): an audio-kind clip, or a video-kind clip's
// embedded audio, as the core lowered it. `gain` is the final linear gain
// (volume clamped to 0..2, muted folded in). Track mute/solo are baked into
// these per-clip values upstream by the executor.
struct AudioClipSpec {
    std::string path;
    double timelineStart = 0;
    double duration = 0;
    double sourceIn = 0;
    double speed = 1;
    float gain = 1.0f;
    double fadeInSec = 0.0;    // gain ramp 0->gain over the first N sec (#419 V1)
    double fadeOutSec = 0.0;   // gain ramp ->0 over the last N sec
    // Volume envelope (#448 L1a): clip-relative (t, v) points, sorted, v in
    // [0, 2]. Non-empty REPLACES the flat `gain`; fades still MULTIPLY on top.
    std::vector<std::pair<double, double>> volumeRamps;
};

struct ParsedComposition {
    bool ok = false;
    std::string error;
    int width = 0;
    int height = 0;
    double fps = 30;
    double duration = 0;
    int trackCount = 0;         // total tracks (video + audio) — index space for compositing
    std::vector<ClipSpec> videoClips;       // decodable video clips (compositing)
    std::vector<AudioClipSpec> audioClips;  // audible clips (WASAPI mix, W2.5)
    // A video clip was dropped because its source file did not exist. Lets
    // export fail with a source-class message instead of silently writing a
    // black video when the only source is missing (#449 leg 3 taxonomy).
    bool droppedMissingSource = false;
    // #419 V2n: the in-node Video Render PREVIEW session sets this so the
    // compositor clears TRANSPARENT (alpha survives to a checkerboard behind
    // the preview Image). Timeline monitors + export never set it (opaque
    // black - honest, encodable). Mirrors the Apple engine's flag.
    bool previewTransparent = false;
    bool cpuCompositor = false;   // __cpuCompositor (test only, #1052): never the GPU compositor
};

ParsedComposition ParseDescriptor(const std::string& json, bool useProxies);
LoweredComposition LowerParsedForTests(const ParsedComposition& comp);

// One clip's audio reads on a thread of their own, each bounded (#1094: see
// video/AudioReadLimit.h). The mix hands a read over and waits at most
// audioread::LimitMs(); past that the read fails, and every later one at once.
// The stuck read thread is let go: it holds its reader and an MfWorkerToken
// until the call returns, if it ever does, so the engine's bounded wait leaves
// Media Foundation up rather than shut it down under the read. The token is
// taken on the mix thread, which engine teardown waits for before it counts.
class BoundedAudioReads {
public:
    BoundedAudioReads();
    ~BoundedAudioReads();
    BoundedAudioReads(const BoundedAudioReads&) = delete;
    BoundedAudioReads& operator=(const BoundedAudioReads&) = delete;
    // reader->ReadSample on the first audio stream, made on the read thread.
    // False at the bound, and from then on.
    bool Read(IMFSourceReader* reader, HRESULT& hr, DWORD& flags, LONGLONG& ts, ComPtr<IMFSample>& sample);
    // What the reader whose read hit the bound had last done (its role, last
    // seek, reads since it), for the stall's log line: which call MF stops
    // answering after is #1094's open question. Mix thread only.
    std::string stallTrace;
private:
    struct State;
    std::shared_ptr<State> _state;
    std::thread _thread;
};

// Decoded float audio placed by PRESENTATION time, from a CreateFloatAudioReader
// reader. Media Foundation stamps every decoded buffer, and the stamps, not
// the arrival order, say where it belongs: after an open or a seek the first
// buffer is the AAC decoder's warm-up, stamped at the seek point and then
// overlapped by the real audio, whose stamp is earlier (that overlap is also
// how MF applies an edit list's priming skip). Reading in arrival order
// played the warm-up as ~23 ms of silence at every start, seek and loop wrap,
// and an iTunSMPB file's priming (which MF ignores) as ~48 ms more. This
// reader holds one buffer back so a later, overlapping one can cut it,
// applies the file's Mp4AudioTiming (start offset, end before the padding),
// and hands out non-overlapping chunks at presentation frames.
// TEST ONLY (#1094): seeks a clip's own reader made into its file's last
// 100 ms (IVideoEngineTestHooks::JoinHeadStatsForTests::clipTailSeeks).
extern std::atomic<int64_t> g_clipTailSeeksForTests;

struct PlacedAudioReader {
    ComPtr<IMFSourceReader> reader;
    Mp4AudioTiming timing;
    int rate = 48000;
    int channels = 2;
    // A failed ReadSample: Next ends as at EOF, so a caller that must not take
    // a cut-short read as the whole file checks this (#901).
    HRESULT readError = S_OK;
    // A playing session's reads go through `bounded` (#1094); null reads in
    // place (an export, peaks). `stalled`: a read passed the bound, so the
    // decoder is stuck inside it; the reader is never touched again and reads
    // as ended, across every later Seek.
    std::shared_ptr<BoundedAudioReads> bounded;
    bool stalled = false;
    // For the stall's log line (#1094): which reader this is, where it last
    // sought, and how far it read since.
    const char* role = "clip";
    // A clip's own reader counts its seeks into the file's last 100 ms
    // (g_clipTailSeeksForTests); the readers beside it do not.
    bool countsTailSeeks = true;
    double lastSeekSec = -1;
    HRESULT lastSeekHr = S_OK;
    int readsSinceSeek = 0;
    double lastSampleSec = -1;

    void Open(ComPtr<IMFSourceReader> r, const Mp4AudioTiming& t, int sampleRate, int ch) {
        reader = std::move(r);
        timing = t;
        rate = sampleRate;
        channels = ch;
        endFrame = std::isfinite(timing.endSec) ? (int64_t)std::llround(timing.endSec * rate) : INT64_MAX;
        Restart(0);
    }

    // Read from presentation frame `frame` on. The seek lands a little early:
    // the first buffer after it is the decoder's warm-up, and it must end
    // before `frame` or be cut by the real audio's overlap.
    void Seek(int64_t frame) {
        if (frame < 0) frame = 0;
        if (countsTailSeeks && endFrame != INT64_MAX && frame >= endFrame - (int64_t)std::llround(0.1 * rate)) {
            g_clipTailSeeksForTests.fetch_add(1, std::memory_order_relaxed);
        }
        if (stalled) { Restart(frame); return; }
        const double sec = (double)frame / rate + timing.startOffsetSec - kSeekPrerollSec;
        PROPVARIANT pv;
        PropVariantInit(&pv);
        pv.vt = VT_I8;
        pv.hVal.QuadPart = (LONGLONG)std::llround(std::max(0.0, sec) * 1e7);
        lastSeekHr = reader->SetCurrentPosition(GUID_NULL, pv);
        lastSeekSec = (double)pv.hVal.QuadPart / 1e7;
        readsSinceSeek = 0;
        PropVariantClear(&pv);
        Restart(frame);
    }

    // The frame the file's sound ends at (its Mp4AudioTiming end), or
    // INT64_MAX where the file does not say.
    int64_t EndFrame() const { return endFrame; }

    // The next chunk of audio at or after the read position, interleaved, at
    // presentation frame `frame`. Chunks never overlap; a gap between two is
    // a gap in the file. False once the audio has ended (EOF or the
    // signalled end).
    bool Next(std::vector<float>& out, int64_t& frame) {
        for (;;) {
            if (done) return false;
            int64_t pos = 0;
            const bool got = !eos && ReadBuffer(incoming, pos);
            if (!got) {
                eos = true;
                done = true;
                return hasHeld && Emit(out, frame);
            }
            if (hasHeld) {
                const int64_t heldEnd = heldFrame + Frames(held);
                // Consecutive stamps round to within a frame or two of each
                // other: that is contiguous, not a gap or an overlap.
                if (std::llabs(pos - heldEnd) <= kContiguousFrames) pos = heldEnd;
                else if (pos < heldEnd) held.resize((size_t)std::max<int64_t>(0, pos - heldFrame) * channels);
            }
            const bool hadHeld = hasHeld;
            const bool emitted = hadHeld && Emit(out, frame);
            held.swap(incoming);
            heldFrame = pos;
            hasHeld = true;
            if (emitted) return true;
        }
    }

private:
    static constexpr double kSeekPrerollSec = 0.05;   // two AAC frames at 44.1 kHz and then some
    static constexpr int64_t kContiguousFrames = 4;
    int64_t floorFrame = 0;
    int64_t endFrame = INT64_MAX;
    std::vector<float> held, incoming;
    int64_t heldFrame = 0;
    bool hasHeld = false;
    bool eos = false;
    bool done = false;

    int64_t Frames(const std::vector<float>& v) const { return (int64_t)(v.size() / channels); }

    // "the clip's reader: last sought to 1.950 s (hr 0x00000000), 2 reads
    // since, last sample at 1.997 s, the file's sound ends at 2.000 s".
    std::string Trace() const {
        char buf[256];
        snprintf(buf, sizeof buf, "the %s reader: last sought to %.3f s (hr 0x%08lX), %d read(s) since, last sample at %.3f s, the file's sound ends at %.3f s",
                 role, lastSeekSec, (unsigned long)lastSeekHr, readsSinceSeek, lastSampleSec,
                 std::isfinite(timing.endSec) ? timing.endSec : -1.0);
        return buf;
    }

    void Restart(int64_t frame) {
        floorFrame = frame;
        held.clear();
        hasHeld = false;
        eos = false;
        done = false;
        readError = S_OK;
    }

    // One decoded buffer and its presentation frame. Stream ticks (gaps)
    // deliver no sample; one that never resumes reads as the end.
    bool ReadBuffer(std::vector<float>& into, int64_t& pos) {
        for (int guard = 0; guard < 64; guard++) {
            DWORD actual = 0, flags = 0;
            LONGLONG ts = 0;
            ComPtr<IMFSample> sample;
            HRESULT hr = S_OK;
            if (stalled || (bounded && !bounded->Read(reader.Get(), hr, flags, ts, sample))) {
                if (!stalled && bounded && bounded->stallTrace.empty()) bounded->stallTrace = Trace();
                stalled = true;
                readError = HRESULT_FROM_WIN32(ERROR_TIMEOUT);
                return false;
            }
            if (!bounded) hr = reader->ReadSample((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0,
                                                  &actual, &flags, &ts, &sample);
            if (FAILED(hr)) { readError = hr; return false; }
            if (flags & MF_SOURCE_READERF_ENDOFSTREAM) return false;
            if (!sample) continue;
            ComPtr<IMFMediaBuffer> buffer;
            if (FAILED(sample->ConvertToContiguousBuffer(&buffer)) || !buffer) continue;
            BYTE* data = nullptr;
            DWORD maxLen = 0, curLen = 0;
            // CURRENT length, never the capacity (#535).
            if (FAILED(buffer->Lock(&data, &maxLen, &curLen)) || !data) continue;
            const float* f = reinterpret_cast<const float*>(data);
            const size_t n = (curLen / sizeof(float)) / channels * channels;
            into.assign(f, f + n);
            buffer->Unlock();
            pos = (int64_t)std::llround(((double)ts / 1e7 - timing.startOffsetSec) * rate);
            readsSinceSeek++;
            lastSampleSec = (double)ts / 1e7;
            return true;
        }
        return false;
    }

    // Hand out the held buffer, cut to [floorFrame, endFrame). False when
    // nothing of it is left.
    bool Emit(std::vector<float>& out, int64_t& frame) {
        hasHeld = false;
        int64_t a = std::max(heldFrame, floorFrame);
        int64_t b = std::min(heldFrame + Frames(held), endFrame);
        if (heldFrame >= endFrame) done = true;  // past the end: nothing later counts
        if (b <= a) return false;
        out.assign(held.begin() + (size_t)(a - heldFrame) * channels,
                   held.begin() + (size_t)(b - heldFrame) * channels);
        frame = a;
        floorFrame = b;
        return true;
    }
};

// Why OpenPlacedAudio said false: no audio stream, or the step that failed.
struct AudioOpenFailure {
    bool noAudioStream = false;
    const char* step = "";
    HRESULT hr = S_OK;
};

bool OpenPlacedAudio(const std::string& path, int rate, int channels, PlacedAudioReader& out,
                     AudioOpenFailure* why = nullptr);

// The mix's resampler (AudioClipSource::Sample): a Kaiser-windowed sinc,
// `half` taps each side, tabulated at kSincPhases fractions of a source frame
// (neighbouring rows interpolated). Its passband runs to 0.9 of the lower of
// the two Nyquists and its stopband starts at it, ~77 dB down: a 44.1 kHz
// sweep read at 48 kHz is within the 16-bit floor to 15 kHz and -80 dB at
// 19.5 kHz, where linear interpolation was -27 dB at 5 kHz.
//
// Why the mix resamples at all: Media Foundation's resampler restarts at every
// seek, at an AAC packet boundary, with its output placed at whole device
// frames, so a pass mixed from a resume sat a fraction of a sample off one
// mixed from the start, and the next loop wrap (an exact reposition to 0)
// jumped: a click, 11.5x the tone's own step (2026-10-11). Read at its own
// rate a clip is placed exactly by its stamps, and the mix reads it at the
// absolute source position, wherever its decode began. The Mac does the
// same: AVSampleBufferAudioRenderer converts once, continuously.
constexpr int kSincPhases = 256;

struct SincKernel {
    int half = 0;
    double cutoff = 1;          // of the source's Nyquist
    std::vector<float> rows;    // kSincPhases + 1 rows of 2 * half weights, each summing to 1
};

std::shared_ptr<const SincKernel> SincKernelFor(double step);
extern std::atomic<int64_t> g_joinHeadLoadsAtOpenForTests;
extern std::atomic<int64_t> g_joinHeadLoadsInMixForTests;
extern std::atomic<int64_t> g_joinHeadPreloadLastUsForTests;
extern std::atomic<int64_t> g_joinHeadPreloadMaxUsForTests;
extern std::atomic<int64_t> g_wrapChunkMaxUsForTests;

struct AudioClipSource {
    PlacedAudioReader in;
    AudioClipSpec spec;
    int channels = 2;
    int rate = 48000;               // the file's own
    int outRate = 48000;            // the mix's
    std::shared_ptr<const SincKernel> kernel;
    bool exact = false;             // one source frame per output frame: no filter on the grid
    std::vector<float> fifo;        // interleaved, channels floats per frame
    std::vector<float> chunk;
    int64_t fifoStartFrame = 0;
    bool positioned = false;
    bool ended = false;
    // The read has reached the clip's tail, which plays from `tailPcm` (#797).
    bool onTail = false;
    // The clip's last kTailSec, from TailFrame to its end (gaps as silence),
    // decoded once through TailFrame's own seek on a reader of its own
    // (LoadTail) and played from here at every pass. The clip's reader is
    // never sought back from near its end: the first read after that seek is
    // where Media Foundation's source stopped answering (#1094).
    std::vector<float> tailPcm;
    bool tailLoaded = false;
    // The loop join (MixAcrossWraps sets both). loopJoin: the session loops
    // and this clip covers the whole pass. afterWrap: the pass being mixed
    // began at a wrap, so the pass before it is its history; cleared when the
    // mix restarts (a seek, a play, a resume).
    bool loopJoin = false;
    bool afterWrap = false;
    // The frames the loop plays around the join, `channels` floats each:
    // the clip's head, decoded once through the very Seek a pass start makes
    // (LoadJoinHead), and its tail, copied from the FIFO as a pass reads
    // through its end.
    std::vector<float> joinHead, joinTail;
    int64_t joinHeadStart = 0, joinTailStart = 0;
    bool joinHeadLoaded = false, joinTailValid = false;

    int64_t fifoFrames() const { return (int64_t)(fifo.size() / channels); }
    double Speed() const { return spec.speed > 0 ? spec.speed : 1.0; }
    // The clip's span in source frames: [ClipIn, ClipOut).
    double ClipIn() const { return spec.sourceIn * rate; }
    double ClipOut() const { return (spec.sourceIn + spec.duration * Speed()) * rate; }
    // The clip fills a pass of `passSec` from its first frame to its last.
    bool CoversPass(double passSec) const {
        return spec.timelineStart <= 1e-6 && spec.timelineStart + spec.duration >= passSec - 1e-6;
    }

    // Read at `sampleRate` (the mix's). False when the clip's file has no
    // audio stream.
    bool Open(const AudioClipSpec& s, int sampleRate) {
        spec = s;
        outRate = sampleRate;
        channels = 2;
        if (!OpenPlacedAudio(spec.path, 0, channels, in)) return false;
        rate = in.rate;
        const double step = Speed() * rate / outRate;
        exact = std::fabs(step - 1.0) < 1e-12;
        kernel = SincKernelFor(step);
        joinHeadLoaded = joinTailValid = false;
        tailLoaded = false;
        tailPcm.clear();
        return true;
    }

    // An AAC decoder's last frame decodes differently after a seek than in a
    // read from the start, and differently again from each seek point: up to
    // 19 LSB in a clip's last ~1.4 ms on Windows (#797). So a clip's last
    // kTailSec are always decoded from one seek, to TailFrame, once (LoadTail):
    // a read that reaches it, and one that starts inside it, plays that.
    // Every play, resume, wrap and export then has the same tail, and the
    // seam at TailFrame sits within the decoder's 1-2 LSB floor after a seek.
    // A file that does not say where it ends (a WAV) needs none of this.
    static constexpr double kTailSec = 0.05;
    int64_t TailFrame() const {
        const int64_t end = in.EndFrame();
        if (end == INT64_MAX) return INT64_MAX;
        return std::max<int64_t>(0, end - (int64_t)std::llround(kTailSec * rate));
    }

    void Reposition(int64_t srcFrame) {
        if (srcFrame < 0) srcFrame = 0;
        srcFrame = std::min(srcFrame, TailFrame());
        fifo.clear();
        fifoStartFrame = srcFrame;
        onTail = srcFrame == TailFrame();
        ended = false;
        if (onTail) PlayTail();
        else in.Seek(srcFrame);
    }

    // Append the next placed chunk to the FIFO; a gap in the file reads as
    // silence. A chunk that runs into the tail keeps only what is before it,
    // and the tail follows it.
    bool ReadMore() {
        int64_t frame = 0;
        if (!in.Next(chunk, frame)) { ended = true; return false; }
        const int64_t end = fifoStartFrame + fifoFrames();
        const int64_t tail = onTail ? INT64_MAX : TailFrame();
        const int64_t n = (int64_t)(chunk.size() / channels);
        if (frame + n > tail) {
            // Chunks start at or past the FIFO's end (PlacedAudioReader never
            // overlaps them), so: the gap up to the tail, then the chunk's
            // frames before it.
            const int64_t upTo = std::min(frame, tail);
            if (upTo > end) fifo.resize(fifo.size() + (size_t)(upTo - end) * channels, 0.0f);
            if (tail > frame) fifo.insert(fifo.end(), chunk.begin(), chunk.begin() + (size_t)(tail - frame) * channels);
            onTail = true;
            PlayTail();
            // Read on to the end as before, so the next pass's seek starts
            // from where it always has.
            while (in.Next(chunk, frame)) {}
            return true;
        }
        if (frame > end) fifo.resize(fifo.size() + (size_t)(frame - end) * channels, 0.0f);
        fifo.insert(fifo.end(), chunk.begin(), chunk.end());
        return true;
    }

    // Frames `from` to `to` as far as the file has them: a pointer to
    // `from`'s and, in `count`, how many follow from it (0 and nullptr: none).
    // Valid until the next call.
    const float* Reach(int64_t from, int64_t to, int64_t& count) {
        count = 0;
        if (from < 0) return nullptr;
        if (!positioned || from < fifoStartFrame) {
            Reposition(from);
            positioned = true;
        }
        // Trim frames well behind `from` so the FIFO stays bounded.
        const int64_t behind = from - fifoStartFrame;
        if (behind > rate) {  // > 1s of history
            const int64_t drop = behind - 8;
            if (drop > 0 && drop <= fifoFrames()) {
                fifo.erase(fifo.begin(), fifo.begin() + (size_t)drop * channels);
                fifoStartFrame += drop;
            }
        }
        while (to - fifoStartFrame + 1 > fifoFrames()) {
            if (ended || !ReadMore()) break;
        }
        const int64_t idx = from - fifoStartFrame;
        if (idx < 0 || idx >= fifoFrames()) return nullptr;  // past EOF
        count = std::min<int64_t>(fifoFrames() - idx, to - from + 1);
        return &fifo[(size_t)idx * channels];
    }

    // The clip's sound at `srcSec` seconds into its file, as the mix and the
    // export read it: band-limited, from the frames around it (SincKernel),
    // full width; outside the clip a tap is silence, or the loop's other end
    // across a join (see the struct). False where the file has none (before
    // its start, past its end).
    bool Sample(double srcSec, float& L, float& R) {
        const double x = srcSec * rate;
        const int64_t i0 = (int64_t)std::floor(x);
        if (i0 < 0) return false;
        const double frac = x - (double)i0;
        const int h = kernel->half;
        const int64_t from = std::max<int64_t>(0, i0 - h + 1);
        int64_t count = 0;
        const float* p = Reach(from, i0 + h, count);
        const int64_t at = i0 - from;   // i0's frame in p
        if (!p || at >= count) return false;
        const float* a = p + (size_t)at * channels;
        const double inF = ClipIn(), outF = ClipOut();
        if (exact && frac == 0.0) { L = a[0]; R = a[1]; return true; }
        if (loopJoin) NoteJoinTail(p, from, count, i0, h, outF);
        const double pos = frac * kSincPhases;
        const int j = std::min((int)pos, kSincPhases - 1);
        const float t = (float)(pos - j);
        const float* w0 = &kernel->rows[(size_t)j * 2 * h];
        const float* w1 = w0 + 2 * h;
        const int64_t first = i0 - h + 1;   // the kernel's first frame
        double l = 0, r = 0;
        if ((double)first >= inF && (double)(i0 + h) < outF && at - (h - 1) >= 0 && at + h < count) {
            // Every tap inside the clip and decoded: read the FIFO in place.
            const float* base = a - (size_t)(h - 1) * channels;
            for (int k = 0; k < 2 * h; k++) {
                const float w = w0[k] + (w1[k] - w0[k]) * t;
                l += w * base[(size_t)k * channels];
                r += w * base[(size_t)k * channels + 1];
            }
        } else {
            for (int k = 0; k < 2 * h; k++) {
                float tl = 0, tr = 0;
                TapAt(first + k, p, from, count, inF, outF, tl, tr);
                const float w = w0[k] + (w1[k] - w0[k]) * t;
                l += w * tl;
                r += w * tr;
            }
        }
        L = (float)l;
        R = (float)r;
        return true;
    }

    // Load the loop join's head now, not at the first wrap (#800).
    // MixAheadLoop calls it at open for each clip that covers the pass, so a
    // wrap never opens a reader on the mix thread. TapAt's lazy load stays
    // for a clip whose pass changes under a live session.
    void PreloadJoinHead() {
        if (joinHeadLoaded) return;
        g_joinHeadLoadsAtOpenForTests.fetch_add(1, std::memory_order_relaxed);
        LoadJoinHead(ClipIn());
    }

    // Load the tail at open too (#1094), for the same reason: MixAheadLoop
    // calls it for every clip, so a read reaching the tail never opens a
    // reader on the mix thread. PlayTail's lazy load serves the rest (an
    // export, a clip a live session's pass gained).
    void PreloadTail() {
        if (!tailLoaded) LoadTail();
    }

private:
    // The FIFO ends at TailFrame: append the tail. Nothing of the clip follows.
    void PlayTail() {
        if (!tailLoaded) LoadTail();
        fifo.insert(fifo.end(), tailPcm.begin(), tailPcm.end());
        ended = true;
    }

    // Decode the tail through TailFrame's own seek, on a second reader on the
    // clip's read thread and bound, the way LoadJoinHead decodes the head.
    void LoadTail() {
        tailLoaded = true;
        tailPcm.clear();
        const int64_t from = TailFrame();
        if (from == INT64_MAX) return;
        PlacedAudioReader r2;
        if (!OpenPlacedAudio(spec.path, 0, channels, r2)) return;
        r2.role = "tail";
        r2.countsTailSeeks = false;
        r2.bounded = in.bounded;   // the clip's read thread, and its bound (#1094)
        r2.stalled = in.stalled;
        r2.Seek(from);
        std::vector<float> c;
        int64_t frame = 0;
        // Chunks never overlap and come in order; a gap reads as silence.
        while (r2.Next(c, frame)) {
            const int64_t at = from + (int64_t)(tailPcm.size() / channels);
            if (frame > at) tailPcm.resize(tailPcm.size() + (size_t)(frame - at) * channels, 0.0f);
            tailPcm.insert(tailPcm.end(), c.begin(), c.end());
        }
    }

    // Source frame `f` as the mix hears it: the file's frame inside the
    // clip, the loop's other end across a join, silence anywhere else.
    void TapAt(int64_t f, const float* p, int64_t from, int64_t count, double inF, double outF, float& l, float& r) {
        l = r = 0;
        if ((double)f >= inF && (double)f < outF) {
            const int64_t k = f - from;
            if (k >= 0 && k < count) { l = p[(size_t)k * channels]; r = p[(size_t)k * channels + 1]; }
            return;   // past the file's end: silence
        }
        if (!loopJoin) return;
        const double period = outF - inF;
        if ((double)f >= outF) {
            if (!joinHeadLoaded) {
                g_joinHeadLoadsInMixForTests.fetch_add(1, std::memory_order_relaxed);
                LoadJoinHead(inF);
            }
            JoinFrameAt(joinHead, joinHeadStart, (double)f - period, l, r);
        } else if (afterWrap && joinTailValid) {
            JoinFrameAt(joinTail, joinTailStart, (double)f + period, l, r);
        }
    }

    // `frames` at source position `y` (between two frames when the loop's
    // period is not a whole number of them, the common case is exact).
    void JoinFrameAt(const std::vector<float>& frames, int64_t start, double y, float& l, float& r) const {
        const int64_t i = (int64_t)std::floor(y);
        const float f = (float)(y - (double)i);
        const int64_t n = (int64_t)(frames.size() / channels);
        auto at = [&](int64_t k, int c) { return k >= 0 && k < n ? frames[(size_t)k * channels + c] : 0.0f; };
        const int64_t k = i - start;
        l = at(k, 0) + (f != 0 ? (at(k + 1, 0) - at(k, 0)) * f : 0.0f);
        r = at(k, 1) + (f != 0 ? (at(k + 1, 1) - at(k, 1)) * f : 0.0f);
    }

    // Copy the clip's last frames before its out point while the FIFO holds
    // them: the loop's history at the next wrap, as this pass played it.
    void NoteJoinTail(const float* p, int64_t from, int64_t count, int64_t i0, int h, double outF) {
        const int64_t end = (int64_t)std::ceil(outF);   // the first frame past the clip
        const int64_t n = h + 3;
        const int64_t start = end - n;
        if (i0 < end - h - 1 || start < from || end > from + count) return;
        joinTail.assign(p + (size_t)(start - from) * channels, p + (size_t)(end - from) * channels);
        joinTailStart = start;
        joinTailValid = true;
    }

    // The clip's first frames after its in point, decoded the way the next
    // pass will decode them: a second reader, sought to the frame a pass
    // start's Reach repositions to.
    void LoadJoinHead(double inF) {
        joinHeadLoaded = true;
        joinHead.clear();
        const int h = kernel->half;
        const int64_t head = (int64_t)std::floor(inF);
        const int64_t n = h + 3;
        PlacedAudioReader r2;
        if (!OpenPlacedAudio(spec.path, 0, channels, r2)) return;
        r2.role = "join head";
        r2.countsTailSeeks = false;
        r2.bounded = in.bounded;   // the clip's read thread, and its bound (#1094)
        r2.stalled = in.stalled;
        r2.Seek(std::max<int64_t>(0, head - h + 1));
        joinHead.assign((size_t)n * channels, 0.0f);
        joinHeadStart = head;
        std::vector<float> c;
        int64_t frame = 0;
        while (r2.Next(c, frame) && frame < head + n) {
            for (int64_t k = 0; k < (int64_t)(c.size() / channels); k++) {
                const int64_t d = frame + k - head;
                if (d < 0 || d >= n) continue;
                for (int ch = 0; ch < channels; ch++) joinHead[(size_t)d * channels + ch] = c[(size_t)k * channels + ch];
            }
        }
    }
};

struct GpuFrame;

// A decode cursor over one source's SourceReader (opened on a decode thread).
// Clips whose time ranges never overlap share one (a looped clip's segments),
// and a session's next generation takes them over (#1053).
struct DecodeCursor {
    ComPtr<IMFSourceReader> reader;
    std::string path;
    std::string mattePath;
    int nativeW = 0, nativeH = 0, nativeRotation = 0;   // the probe's, for the next build
    int decodeW = 0, decodeH = 0;                       // the reader's output size
    bool dxva = false;
    int rotation = 0;
    // Frames stay on the decoder (a DXVA surface stays on the GPU) until a
    // composite copies one off (HeldFrame, #1052): frames read through on the
    // way to a time never are.
    double heldPts = -1e9;
    ComPtr<IMFSample> heldSample;
    bool hasHeld = false;
    uint64_t heldSerial = 0;    // bumps with each new held frame
    BgraFrame held;             // heldSample's pixels once copied; the buffer is reused
    bool heldCopied = false;
    std::shared_ptr<GpuFrame> gpu;   // the held frame as a texture (WindowsVideoGpu)
    // One frame of lookahead (#687): the frame after `held`, its pts past the
    // last requested time. `held` shows until it starts.
    ComPtr<IMFSample> nextSample;
    double nextPts = 0;
    bool hasNext = false;
    // The reader ran out since the last seek: the newest frame is the last.
    bool eof = false;
    // Running totals (GetLaneCostForTests): samples read, ms in those reads,
    // frames copied off the decoder.
    int64_t reads = 0, copies = 0;
    double readMs = 0;
    // Two-stream alpha (#419 V2b): a matted source carries a SECOND cursor over
    // its luma-matte sibling. Null for opaque clips, so the common case pays
    // nothing.
    std::unique_ptr<DecodeCursor> matte;
};

using CursorPool = std::vector<std::shared_ptr<DecodeCursor>>;

struct ClipDecoder {
    ClipSpec spec;
    std::shared_ptr<DecodeCursor> cursor;
};

// A retired generation's cursors, handed to the next one (#1053).
struct CursorHandoff {
    std::mutex mtx;
    std::condition_variable cv;
    bool given = false;
    CursorPool cursors;
    void Give(CursorPool c) {
        { std::lock_guard<std::mutex> lk(mtx); cursors = std::move(c); given = true; }
        cv.notify_all();
    }
    // Waits for the retired generation, bounded: past it the taker opens its own.
    CursorPool Take(std::chrono::milliseconds bound) {
        std::unique_lock<std::mutex> lk(mtx);
        cv.wait_for(lk, bound, [this] { return given; });
        return std::move(cursors);
    }
};

struct SharedFrame;   // WindowsVideoShare.h

struct WinVideoSession {
    std::string id;
    std::string textureId;
    int rasterW = 0;
    int rasterH = 0;
    double duration = 0;
    double fps = 30;
    int trackCount = 0;

    std::vector<ClipSpec> clipSpecs;         // built on the main thread; consumed by the decode thread
    std::vector<AudioClipSpec> audioSpecs;   // audible clips; consumed by the audio thread
    // #1053: a video-only SetDescriptor hands new clips to the running decode
    // loop (it keeps its readers); a full swap hands the cursors to the next
    // generation instead. handoffOut is set before alive goes false.
    std::mutex specMtx;
    std::vector<ClipSpec> pendingSpecs;
    std::atomic<bool> specsPending{false};
    // IVideoEngine::RecomposeLive: the decode loop asks its live frames again.
    std::atomic<bool> recomposeLive{false};
    std::shared_ptr<CursorHandoff> handoffIn;
    std::shared_ptr<CursorHandoff> handoffOut;
    // #419 V2n: preview sessions composite over TRANSPARENT instead of opaque
    // black (checkerboard shows through matted bakes). Set before the decode
    // thread starts (CreateSession / SetDescriptor), read-only after.
    bool previewTransparent = false;
    bool cpuCompositor = false;   // ParsedComposition's; set like previewTransparent

    // Session clock (guarded by clockMtx).
    std::mutex clockMtx;
    double currentTime = 0;
    bool playing = false;
    std::chrono::steady_clock::time_point playStartWall;
    double playStartTime = 0;
    // Playback clock override (PlaybackClockOverrideMs, core/video/IVideoEngine.h).
    // clockMode is the mode the running anchor was taken in: on the clock,
    // ComputeTime reads playStartTime + (clock - playStartClockMs) / 1000 and
    // never the DAC. Tick re-anchors at the current time when the override
    // flips, so the flip never jumps. Guarded by clockMtx like the rest.
    bool clockMode = false;
    double playStartClockMs = 0;
    // Native auto-loop (#419 V2i): when set, Tick's end-of-composition branch
    // wraps the clock to 0 and keeps playing instead of stopping.
    bool loop = false;
    std::atomic<uint64_t> seekEpoch{0};

    // Decode + audio threads.
    std::shared_ptr<std::atomic<bool>> alive = std::make_shared<std::atomic<bool>>(true);
    std::thread decodeThread;
    std::thread audioThread;
    // #681: raised by each thread's own lambda once its loop has returned, on
    // every exit path, so the main thread can reap a retired session with a
    // join that is instant instead of one that waits. A session with no audio
    // thread never starts one, so its flag starts raised.
    std::atomic<bool> decodeExited{false};
    std::atomic<bool> audioExited{true};

    // Debug-only: RMS of the last mixed audio buffer (W2.5 verification hook,
    // read via MAGERIE_VIDEO_DEBUG since audio output can't be asserted).
    std::atomic<int> lastMixRmsMilli{-1};  // RMS * 1000, or -1 = no audio
    // The output stream's volume as WASAPI reads it back (1 = full), or -1
    // while no stream is open. getStatus reports it (outputVolume).
    std::atomic<float> outputVolume{-1.0f};
    std::atomic<float> masterVolume{1.0f}; // playback output gain 0..1 (#415 A3, SetSessionVolume)

    // #418 audio-master session clock: the WASAPI mix loop publishes the
    // session time currently at the DAC (contentFrame minus the in-flight
    // buffer padding, in microseconds; -1 = not driving). While playing and
    // valid, ComputeTime follows the DAC instead of steady_clock, so video
    // chases the audio hardware and long clips never drift out of A/V sync.
    // Every clock re-anchor (play / seek / loop-wrap / descriptor swap)
    // stores -1 FIRST so a stale DAC time can't fight the fresh anchor; the
    // mix loop repositions via seekEpoch and republishes once its first
    // buffer is out, and the clock waits for that (audioLive, below).
    std::atomic<int64_t> audioDacMicros{-1};
    // The session's sound is on its way: an AudioLoop that can play it is
    // running. While it is and no DAC time is published yet (a play, a seek
    // or a restart, before the first buffer reaches the device), the clock
    // WAITS at its anchor (kSoundWaitMs at most, #1099, below) instead of
    // running on steady_clock: the sound starts from the anchor, so a clock
    // that ran ahead would step back when the DAC took over, and one that ran
    // past the end would wrap by a seek, which restarts the sound (a 25-75 ms
    // gap at a resume near the end of a loop).
    // Raised with the audio thread, lowered on every way out of AudioLoop.
    std::atomic<bool> audioLive{false};
    // Waiting at most audioread::kSoundWaitMs (#1099): past it the clock runs
    // on steady_clock, and each read stores where it stood (session micros).
    // Once the DAC time lands it is behind that (the sound starts from the
    // clock, then the mix fills and the output starts), so the clock holds
    // there until the DAC passes it: the picture never steps back. -1: no
    // clock ran ahead. Cleared by every re-anchor.
    mutable std::atomic<int64_t> soundJoinFloorMicros{-1};
    // A system sleep or wake since the output stream opened (#762): the
    // stream closes once quiet and the next play opens the default device.
    std::atomic<bool> outputStale{false};
    // Plays (Play / SeekAndPlay starting the clock) since the session opened.
    // After no output could be opened, AudioLoop tries again at the next one,
    // which a pause and a play inside one of its polls would otherwise hide.
    std::atomic<uint64_t> plays{0};
    // Why the session's sound stopped for good (#1094: a clip's audio read
    // passed audioread's bound); "" while it plays. Set by the mix thread.
    std::mutex soundFailureMtx;
    std::string soundFailure;
    // TEST ONLY: the last fade-out, once HoldOutputMixAtFadeForTests has
    // started recording them.
    mutable std::mutex fadeForTestsMtx;
    IVideoEngineTestHooks::OutputFadeForTests lastFadeForTests;
    // TEST ONLY (GetOutputStatsForTests, #776): how the output has kept its
    // device fed while playing, and whether both sound threads run at MMCSS
    // priority.
    std::mutex outputStatsMtx;
    IVideoEngineTestHooks::OutputStatsForTests outputStats;
    // TEST ONLY (GetLaneCostForTests, #1052): the decode loop's composites.
    std::mutex laneCostMtx;
    IVideoEngineTestHooks::ComposeCostForTests laneCost;

    // Single finished-frame mailbox: the decode thread composites all tracks
    // (CPU) into `frameBgra` ATOMICALLY per session-time, so Tick only ever
    // sees a complete frame (never a partial multi-track composite). Tick (main
    // thread) swaps it out and uploads via CopyFromMemory (the only GPU op).
    // Both sides SWAP rather than copy (#475): three buffers (decode local,
    // mailbox, uploadScratch) rotate roles, so publishing costs a pointer swap
    // instead of two full-raster memcpys per frame. frameDirty is the validity
    // signal - a swapped-out buffer's stale content is never read.
    // A GPU composite skips the bytes (#1052 b2): `frameShared` holds it, drawn
    // into a frame both devices open and on the renderer's turn to read, and
    // Tick copies it into the session's texture on the GPU. While frameDirty,
    // Tick takes frameShared when it is set, else the bytes.
    std::mutex frameMtx;
    std::vector<uint8_t> frameBgra;  // rasterW*rasterH*4 BGRA, ready to upload
    std::shared_ptr<SharedFrame> frameShared;
    bool frameDirty = false;
    std::vector<uint8_t> uploadScratch;  // Tick-side swap partner (main thread only)
    // Output-frame index (FrameIdxAt, as the decode loop gates on) of the
    // frame in the mailbox (frameMtx) and of the one last uploaded (main
    // thread). The playback clock override's clockPending compares the
    // uploaded one against the clock.
    int64_t mailboxFrameIdx = INT64_MIN;
    int64_t uploadedFrameIdx = INT64_MIN;

    // Frames landed in the session's TEXTURE since it opened (GetStatus;
    // the contract in magerie-video.d.ts, and what the Mac counts): bumped by
    // Tick after its upload, never by the decode thread's composite, which a
    // pixel read before the next Tick would find still blank. #475 pins
    // composites/sec <= composition fps with it.
    std::atomic<uint64_t> composeCount{0};
    // Frames this session's decode loop has composited into the mailbox since
    // it opened (IVideoEngine::ClockPendingSessions' `decoded`).
    std::atomic<uint64_t> composites{0};

    // #1043: a session that has never drawn a frame holds its play (the clock
    // stands, the sound waits) until its first frame lands, so a clip played
    // as it opens starts picture and sound together. The hold ends at this
    // steady_clock time (SteadyNowNs): the first upload brings it in to then,
    // and it is never later than kFirstFrameHoldSec after the create, so a
    // frame that never comes cannot hold the sound for good. INT64_MIN: no
    // hold (no picture to wait for, or a frame already drawn).
    std::atomic<int64_t> firstFrameHoldEndNs{INT64_MIN};
    bool firstFrameHoldLogged = false;   // main thread
};

// #1043: the longest a play waits for the session's first frame, counted from
// the create. Matches the Mac's wait for its sound output (kOwnWaitSec).
constexpr double kFirstFrameHoldSec = 2.0;
int64_t SteadyNowNs();
int64_t SteadyNs(std::chrono::steady_clock::time_point t);
// True while a play is held for the session's first frame (#1043).
inline bool FirstFrameHeld(const WinVideoSession& s, int64_t nowNs) {
    return nowNs < s.firstFrameHoldEndNs.load(std::memory_order_acquire);
}
// TEST ONLY (IVideoEngineTestHooks::StallSessionOpenForTests): the next
// session decode loop to start waits this long before opening its readers.
extern std::atomic<int> g_openStallMsForTests;

double ComputeTime(const WinVideoSession& s);
void AnchorPlayLocked(WinVideoSession& s, double t);
int64_t SessionFrameIdx(const WinVideoSession& s, double t);
extern std::atomic<int64_t> g_clipDecodeSeeksForTests;
extern std::atomic<int64_t> g_clipReaderOpensForTests;

std::vector<ClipDecoder> BuildClipDecoders(const std::vector<ClipSpec>& specs, const std::string& logTag,
                                           int rasterW = 0, int rasterH = 0, CursorPool* reuse = nullptr);
CursorPool CursorsOf(const std::vector<ClipDecoder>& decoders);

double VolumeEnvelopeAt(const std::vector<std::pair<double, double>>& pts, double t);
std::vector<std::string> LiveFrameDegradedRefs(double windowSec);
void LiveFrameSetRegistry(TextureRegistry* textures, D2DRenderer* renderer);
void LiveFrameSetProvider(std::function<void(uint64_t, const std::string&, const std::string&, double, int, int)> p);
void LiveTransitionSetProvider(std::function<void(uint64_t, const std::string&, const std::string&, const std::string&, double, double, int, int)> p);
void LiveFrameComplete(uint64_t requestId, const std::string& outputTextureId);

void LiveFrameShutdown();

// Composite `active` at composition time `t`, routing a live-filtered clip
// (#455) through the frame service first. ClipClock: the filter subgraph sees
// SOURCE time = (t - timelineStart) * speed + sourceIn, so trims trim the
// animation and speed ramps it.
//
// `realtime` selects the service policy (both mirror AppleVideoEngine):
// - PLAYBACK (realtime=true): a 66ms per-frame timeout + DEGRADE HYSTERESIS - a
//   miss parks this ref on a 0.5s composition-time cooldown (skip the service,
//   render unfiltered, retry after; a served frame clears it). Load-bearing: it
//   kills a user-visible flicker. `cooldown` is the caller's per-compositor map.
// - EXPORT (realtime=false): NO realtime budget, so every frame must be served -
//   a long wait, no cooldown (preview == export by construction). A genuine
//   provider failure ("") still degrades that one frame; the next retries.
// A realtime composite's live budget timeouts, for the paused retry
// (core/video/LiveRetryClock.h): how many, and the filter refs that missed (a
// transition has none: its fallback is the lowered dissolve).
struct LiveMissReport {
    int timeouts = 0;
    std::vector<std::string> filterRefs;
};

using ComposeCost = IVideoEngineTestHooks::ComposeCostForTests;

class FramePool;

// A source for the service: BGRA bytes (borrowed for the call) or a frame
// both devices share, the reader's turn next (#1052 c).
struct LiveSource {
    const uint8_t* bgra = nullptr;
    std::shared_ptr<SharedFrame> shared;
};
// An answer: BGRA bytes, or a shared frame on the video device's turn to read.
struct LiveFrame {
    BgraFrame bytes;
    std::shared_ptr<SharedFrame> shared;
    bool Empty() const { return bytes.bgra.empty() && !shared; }
};
// A filter has one source; a transition two, raster-conformed (outgoing,
// incoming). With a `pool` the answer comes back shared, else as bytes.
struct LiveAsk {
    std::string ref;
    bool transition = false;
    LiveSource src[2];
    double time = 0;          // filter: clip time; transition: progress in [0, 1]
    double durationSec = 0;   // transition
    int w = 0, h = 0;
    std::shared_ptr<FramePool> pool;
};
// A composite's terms with the service (see above).
struct LiveServe {
    std::unordered_map<std::string, double>* cooldown = nullptr;
    bool realtime = true;
    LiveMissReport* report = nullptr;
    int budgetMs = -1;   // < 0: the preview budget
    std::shared_ptr<std::atomic<bool>> owner;
};

// A live filter or a custom transition among the clips.
bool HasLiveClips(const std::vector<ClipDecoder>& decoders);
// False while a realtime miss cools the ask's ref down at t.
bool LiveDue(const LiveServe& serve, const LiveAsk& ask, double t);
// Asks, waits within the budget, keeps the cooldown and the misses. False:
// degrade (the unfiltered frame; a transition's lowered dissolve).
bool ServeLive(LiveServe& serve, LiveAsk ask, double t, LiveFrame& out, ComposeCost* cost = nullptr);
// The bare request: no cooldown, no miss kept.
bool RequestLive(LiveAsk ask, LiveFrame& out, int timeoutMs, bool* outTimedOut,
                 std::shared_ptr<std::atomic<bool>> ownerAlive, ComposeCost* cost = nullptr);

void CompositeTracksAt(std::vector<uint8_t>& buf, int rasterW, int rasterH,
                       std::vector<ClipDecoder>& decoders, int trackCount, double t,
                       std::unordered_map<std::string, double>& cooldown, bool realtime,
                       LiveMissReport* report = nullptr, int budgetMs = -1,
                       const std::shared_ptr<std::atomic<bool>>& owner = nullptr,
                       ComposeCost* cost = nullptr);

// Shared by the CPU and GPU compositors.
ClipDecoder* ActiveClipAt(std::vector<ClipDecoder>& decoders, int track, double t);
void DecodeClipAt(ClipDecoder& c, double srcTime);
double ClipOpacityAt(const ClipSpec& c, double t);
void KeyedTransformAt(const ClipSpec& c, double t, double out[5]);   // [x, y, scale, rotationDeg, opacity]
struct CursorTotals { int64_t reads = 0, copies = 0; double readMs = 0; };
CursorTotals TotalsOf(const DecodeCursor& c);   // a matte's included
void AddLaneCost(ComposeCost& cost, int track, const CursorTotals& before, const CursorTotals& after, double blitMs);
// The clip a custom transition hands over to while t is inside `tail`; else null.
ClipDecoder* TransitionIncoming(std::vector<ClipDecoder>& decoders, const ClipDecoder& tail, double t);
// The transition's ask at t, its sources left to the caller.
LiveAsk TransitionAsk(const ClipDecoder& tail, double t, int rasterW, int rasterH);

void DecodeLoop(WinVideoSession* s);

void MixSessionFrames(std::vector<AudioClipSource>& sources, int rate, int devCh,
                      float* dst, int64_t sessionStart, UINT32 n);

// Mix `n` frames of a session from session frame `content` on into `dst`. A
// looping session's next pass starts on the very next frame: at `durFrames`
// (`passSec` at `rate`) the content wraps to 0. Only a cursor that reaches
// the end from inside the composition wraps; one already past it (loop
// switched on after the end) mixes on, silence, until Tick's rewind
// repositions it like a seek. The sources learn whether the loop plays a
// clip's end into its start (#787: their kernel reads across the join).
// onRun(offset, content, frames, passStart) for each stretch mixed.
template <class OnRun>
void MixAcrossWraps(std::vector<AudioClipSource>& sources, int rate, int devCh, float* dst, UINT32 n,
                    int64_t& content, bool& passStart, bool loop, double passSec, OnRun&& onRun) {
    const int64_t durFrames = (int64_t)std::llround(passSec * rate);
    const bool wraps = loop && durFrames > 0;
    for (auto& src : sources) src.loopJoin = wraps && src.CoversPass(passSec);
    for (UINT32 done = 0; done < n;) {
        int64_t k = (int64_t)(n - done);
        const bool inside = wraps && content < durFrames;
        if (inside) k = std::min(k, durFrames - content);
        onRun(done, content, k, passStart);
        passStart = false;
        MixSessionFrames(sources, rate, devCh, dst + (size_t)done * devCh, content, (UINT32)k);
        done += (UINT32)k;
        content += k;
        if (inside && content == durFrames) {
            content = 0;
            passStart = true;
            for (auto& src : sources) src.afterWrap = true;
        }
    }
}

extern std::atomic<uint64_t> g_outputInvalidationsForTests;
extern std::atomic<bool> g_outputDeviceMissingForTests;
extern std::atomic<int> g_outputMixHeldAtFadeForTests;
extern std::atomic<bool> g_recordOutputFadesForTests;
void AudioLoop(WinVideoSession* s);
// TEST ONLY (#776): MF's platform work queues are registered with MMCSS (a
// session's sound plays).
bool MfPlatformMmcssOnForTests();

// IVideoEngine::AudioRead's three answers; nullopt logs the failed step.
IVideoEngine::AudioRead DecodeAudioPeaksWin(const std::string& path, int maxBins,
                                            const std::atomic<bool>* alive = nullptr);
IVideoEngine::AudioRead DecodeAudioEnvelopeWin(const std::string& path, double startSec,
                                               double durationSec, double hz, int mode,
                                               const std::atomic<bool>* alive = nullptr);

// ── Frame export: graph -> video bake (Video Render node, #419 V2) ───────────
// One queued writer frame: BGRA bytes and how many frame periods it lasts
// (#766 P2-2: a held timelapse state is ONE sample lasting its run).
struct QueuedExportFrame {
    std::vector<uint8_t> bgra;
    int frames = 1;
};

// Shared state for one bake. The IMFSinkWriter lives ENTIRELY on the worker
// thread (FrameExportWorker): the app's STA main thread cannot instantiate the
// H.264 encoder / RGB32->NV12 color-converter MFTs (SetInputMediaType fails),
// while every other MF path in this engine already runs on an MTA worker. So the
// main thread only reads the GPU frame back (single-threaded per #308), swaps it
// to BGRA, and hands the bytes to the worker through this bounded queue; the
// worker streams them to the encoder. Bounded so a slow encoder applies
// backpressure instead of buffering the whole (possibly HD) bake in RAM.
struct WinFrameExport {
    int w = 0, h = 0;          // logical size: the textures Append reads back
    int encW = 0, encH = 0;    // encode size: >= the encoder min, content padded up
    double fps = 30.0;
    std::string tmpPath, outPath;
    std::mutex mtx;
    std::condition_variable cv;
    std::deque<QueuedExportFrame> queue;   // BGRA frames awaiting encode
    bool finishing = false;   // FinishFrameExport: drain the queue then finalize
    bool cancelled = false;   // CancelFrameExport / engine teardown: abort
    bool tmpGone = false;     // the aborted worker closed and deleted tmpPath
    bool writerFailed = false;
    // When the queue last filled up (#845 W1). Only the producer fills it, so
    // while it stays full this is fixed: a writer that takes no frame from a
    // full queue for the stall limit has stalled (FrameExportStalledLocked).
    std::chrono::steady_clock::time_point fullSince;
    // Failed by the stall limit, from the producer's side, not by a write: the
    // worker may never come back, so Cancel and Finish do not wait for it.
    bool stalled = false;
    std::function<void(const std::string&)> onDone;   // set by FinishFrameExport
    // TEST ONLY (#699): FailFrameExportForTests asks the worker to end its sink
    // underneath the open export; the worker answers +1 (ended, and a write
    // against it failed) or -1 (could not simulate it).
    bool failRequestedForTests = false;
    int failForTestsResult = 0;
};

// How a readback frame is transformed into a writer frame (#419 V2q):
// Passthrough = the opaque append (premul bytes as-is); Color = straight
// (un-premultiplied) RGB with alpha forced 255; Matte = alpha replicated to
// opaque grayscale. Color/Matte mirror unpremultiplyColor / alphaToMatte in
// js/src/video/alphaSplit.ts (the unit-tested reference).
enum class ExportFrameMode { Passthrough, Color, Matte };

std::vector<uint8_t> BuildExportFrameBgra(const std::vector<uint8_t>& rgba, int tw, int th,
                                          int w, int h, ExportFrameMode mode);

bool QueueExportFrame(const std::shared_ptr<WinFrameExport>& fx, std::vector<uint8_t>&& bgra, int frames = 1);
bool ExportAcceptsFrames(const std::shared_ptr<WinFrameExport>& fx);
// Room / Full / Failed for the next append (IVideoEngine::FrameExportRoomFor,
// #845 W1); fails a stalled export.
IVideoEngine::FrameExportRoom ExportRoom(const std::shared_ptr<WinFrameExport>& fx);
// TEST ONLY (#845 W1): the stall limit in ms, process-wide; 0 = the default.
void SetFrameExportStallLimitMsForTests(int ms);
// TEST ONLY (#845 W1): every frame export's writer, process-wide, so a test
// can release one after Finish or Cancel let go of its export: > 0 each
// write first waits this long (a slow writer); < 0 a write waits until this
// is set back to 0 (a stuck one, a minute at most); 0 normal.
void SetFrameExportWriteDelayMsForTests(int ms);

// The MS H.264 encoder MFT rejects frames shorter/narrower than 48px
// (SetInputMediaType fails; measured: 48x32 fails, 48x48 works). Real bakes use
// the canvas raster (far larger); only tiny rasters hit this. Pad the content up
// to this minimum with black rather than fail the bake. (AVFoundation has no such
// floor, so Mac encodes the exact size - a small, bake-local raster difference.)
static constexpr int kMinH264Dim = 48;

void FrameExportWorker(std::shared_ptr<WinFrameExport> fx, std::shared_ptr<std::atomic<bool>> alive);

std::string TranscodeProxySync(const std::string& source, const std::string& tmpPath,
                               const std::string& finalPath, int targetHeight,
                               std::shared_ptr<std::atomic<bool>> cancel,
                               std::shared_ptr<std::atomic<bool>> alive,
                               std::function<void(double)> onProgress);

std::string ExportCompositionSync(const std::string& descriptorJson,
                                  const std::string& settingsJson,
                                  const std::string& outPath,
                                  std::shared_ptr<std::atomic<bool>> cancel,
                                  std::shared_ptr<std::atomic<bool>> alive,
                                  std::function<void(double)> onProgress,
                                  std::string& errorOut);
// TEST ONLY (#1052, IVideoEngineTestHooks): the next exports' video input,
// and the frames the last one wrote as D3D11 surfaces.
void SetExportMemoryInputForTests(bool memory);
int64_t ExportSurfaceFramesForTests();
int64_t ExportGpuFramesForTests();

// ── Sequential frame reader (baking, #440) ──────────────────────────────────
//
// A STATEFUL forward-only decoder for baking a whole clip frame-by-frame. The
// thumbnail path random-seeks per frame (re-decodes from the preceding keyframe
// every call) - fine for one poster, O(frames x GOP) = hours for a long bake.
// This reads IN ORDER so each source frame decodes exactly once.
//
// MF SourceReaders have thread affinity, and there is no persistent process MTA
// (the main thread is STA; TaskQueue workers CoInitialize/CoUninitialize per
// job, so a reader shared across the pool would have its MTA - and itself - torn
// down between reads). So the reader lives on ONE dedicated MTA thread for its
// whole life, driven by a request mailbox, mirroring the per-session decode
// thread + the detached FrameExport worker. Only the DECODE stays on that thread;
// ReadFrameUpTo hands the request over from a TaskQueue worker (which blocks for
// the decoded frame) so the register + JS callback still ride the TaskQueue
// completion on the main thread, exactly like GenerateThumbnail.
struct PendingFrameRead {
    double timeSec = 0;
    std::function<void(const std::string&, int, int)> onDone;
};

struct WinFrameReader {
    std::string path;
    int maxDim = 0;                      // 0 = natural size; else caps the longest edge
    std::mutex mtx;
    std::condition_variable cv;          // one cv, notify_all; predicates distinguish waiters
    bool openDone = false;               // decode thread finished its open attempt
    bool openOk = false;                 // reader opened (CreateFrameReader waits on this)
    bool hasReq = false;                 // a read request is pending for the decode thread
    double reqTime = 0;
    bool hasResp = false;                // the decode thread produced a response
    DecodedImage respImg;                // upright RGBA frame (empty = EOF-before-any / decode fail)
    bool cancelled = false;              // CloseFrameReader / engine teardown: exit the loop
    // Main thread only (#827): a read is on a TaskQueue worker, and the reads
    // issued behind it. The mailbox holds ONE request, so two workers in it
    // at once overwrote each other's; StartFrameRead keeps one in flight and
    // starts the next, in order, from each completion.
    bool reading = false;
    std::deque<PendingFrameRead> queued;
    // Main thread (#1091): why the reader failed ("" while it serves). A
    // read passed the bound, so the decode thread is stuck; every later read
    // answers with no frame at once. The stuck decode thread keeps the
    // reader and its SourceReader until it comes back (it then sees
    // cancelled and leaves); the TaskQueue worker is let go at the bound.
    std::string failure;

    // Called on a TaskQueue worker: hand a forward read to the decode thread and
    // block for the decoded frame, at most frameread::LimitMs() (#1091: a
    // decode that never answered held the worker and every read behind it).
    // Returns an invalid image on cancel, and sets timedOut and cancels the
    // reader at the bound. Keeps the MF SourceReader confined to the decode
    // thread while the RESULT still rides the TaskQueue completion (so onDone
    // latency matches GenerateThumbnail).
    DecodedImage ReadUpToBlocking(double t, bool& timedOut) {
        std::unique_lock<std::mutex> lk(mtx);
        if (cancelled) return {};
        reqTime = t;
        hasReq = true;
        hasResp = false;
        cv.notify_all();
        if (!cv.wait_for(lk, std::chrono::milliseconds(frameread::LimitMs()), [&] { return hasResp || cancelled; })) {
            timedOut = true;
            cancelled = true;   // the decode thread leaves at its next request
            cv.notify_all();
            return {};
        }
        if (!hasResp) return {};
        DecodedImage img = std::move(respImg);
        respImg = DecodedImage{};
        hasResp = false;
        return img;
    }
};

void StartFrameRead(std::shared_ptr<WinFrameReader> fr, double timeSec,
                    std::function<void(const std::string&, int, int)> onDone,
                    TaskQueue* queue, TextureRegistry* textures);

void FrameReaderThreadMain(std::shared_ptr<WinFrameReader> fr);

// ── In-flight Media Foundation workers (#683) ──────────────────────────────
// Microsoft's contract is that MFShutdown comes after ALL Media Foundation use
// has finished. The engine's detached workers (filmstrip, audio peaks / envelope,
// proxy + export jobs, frame export, frame readers) can still be
// inside a SourceReader / SinkWriter when the destructor runs, so each one holds
// an MfWorkerToken for its whole life. The token is taken on the MAIN thread
// before the thread is spawned (a worker that has not started yet must already
// count) and released when the thread's callable is destroyed, after the MF
// objects it owned. Only the main thread ever takes a token, so once the
// destructor sees zero, nothing can start before its MFShutdown. One
// exception: a playing session's mix takes one per BoundedAudioReads, and the
// destructor waits for those threads before it counts, or (a session left
// running) leaves Media Foundation up.
// Leaked singleton: detached workers can outlive static destruction at exit.
struct MfWorkerTracker {
    std::mutex mtx;
    std::condition_variable cv;
    int inFlight = 0;
};

MfWorkerTracker& MfWorkers();

struct MfWorkerToken {
    MfWorkerToken() {
        auto& t = MfWorkers();
        std::lock_guard<std::mutex> lk(t.mtx);
        t.inFlight++;
    }
    ~MfWorkerToken() {
        auto& t = MfWorkers();
        {
            std::lock_guard<std::mutex> lk(t.mtx);
            t.inFlight--;
        }
        t.cv.notify_all();
    }
    MfWorkerToken(const MfWorkerToken&) = delete;
    MfWorkerToken& operator=(const MfWorkerToken&) = delete;
};

int MfWorkersInFlight();
bool WaitForMfWorkersIdle(std::chrono::milliseconds bound);

// How long teardown waits for in-flight workers before giving up on MFShutdown.
// The analysis workers check the engine's alive flag between samples / tiles and
// the jobs check their cancel flags, so they normally stop within one read.
constexpr std::chrono::milliseconds kMfTeardownWait{2000};

extern IVideoEngineTestHooks::TeardownStatsForTests g_teardownStats;

// The live request map stays private to WindowsVideoCompose.cpp; the engine's
// test reads go through these.
uint64_t LiveRequestsDroppedUnwanted();
int LiveRequestsQueuedFor(const std::string& ref);

}  // namespace winvideo
}  // namespace magerie
