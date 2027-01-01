// WindowsVideoAudioDecode.cpp - per-clip audio decode and resampling for the
// mix and the export. Split out of WindowsVideoEngine.cpp (#819 item 6).

#include "platform/windows/WindowsVideoInternal.h"

namespace magerie {
namespace winvideo {

// ── Audio decode (WASAPI mix, W2.5) ──────────────────────────────────────

namespace {

// A SourceReader for the file's first audio stream, decoding to interleaved
// float32 at `rate` Hz / `channels` channels (MF resamples + downmixes for us).
// A `rate` of 0 or less asks for the file's own rate and is set to it, so
// nothing resamples (the mix does, AudioClipSource::Sample). Returns nullptr
// when the source has no audio stream (a video clip without embedded audio
// just contributes nothing to the mix) or a step fails; `why` says which.
ComPtr<IMFSourceReader> CreateFloatAudioReader(const std::wstring& wpath, int& rate, int channels,
                                               AudioOpenFailure& why) {
    auto fail = [&](const char* step, HRESULT hr) {
        why.step = step;
        why.hr = hr;
        return nullptr;
    };
    ComPtr<IMFSourceReader> reader;
    HRESULT hr = OpenSourceReader(wpath, nullptr, &reader);
    if (FAILED(hr) || !reader) return fail("open", hr);
    reader->SetStreamSelection((DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
    hr = reader->SetStreamSelection((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, TRUE);
    if (hr == MF_E_INVALIDSTREAMNUMBER) {
        why.noAudioStream = true;
        return nullptr;
    }
    if (FAILED(hr)) return fail("select audio stream", hr);
    if (rate <= 0) {
        // The stream's own rate. An HE-AAC stream that signals only its core
        // rate decodes at twice it; MF then resamples to what was asked, which
        // still sounds right (only that case keeps MF's resampler).
        ComPtr<IMFMediaType> native;
        UINT32 nativeRate = 0;
        if (SUCCEEDED(reader->GetNativeMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, &native)) && native) {
            native->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &nativeRate);
        }
        if (nativeRate == 0) return fail("native rate", E_FAIL);
        rate = (int)nativeRate;
    }
    ComPtr<IMFMediaType> t;
    hr = MFCreateMediaType(&t);
    if (FAILED(hr)) return fail("media type", hr);
    t->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
    t->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_Float);
    t->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, (UINT32)rate);
    t->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, (UINT32)channels);
    t->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 32);
    t->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, (UINT32)(channels * 4));
    t->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, (UINT32)(rate * channels * 4));
    hr = reader->SetCurrentMediaType((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, nullptr, t.Get());
    if (FAILED(hr)) return fail("float output", hr);
    return reader;
}

}  // namespace

// CreateFloatAudioReader plus the file's presentation timing, positioned at
// the start (`rate` 0: the file's own, then out.rate). False when the file
// has no audio stream or will not decode (`why`, nullable, says which).
bool OpenPlacedAudio(const std::string& path, int rate, int channels, PlacedAudioReader& out,
                     AudioOpenFailure* why) {
    const std::wstring wpath = OsWidePath(path);
    AudioOpenFailure local;
    ComPtr<IMFSourceReader> reader = CreateFloatAudioReader(wpath, rate, channels, why ? *why : local);
    if (!reader) return false;
    out.path = path;
    out.Open(std::move(reader), ReadMp4AudioTiming(wpath), rate, channels);
    return true;
}

namespace {

constexpr int kSincZeroCrossings = 48;  // taps each side when not downsampling
constexpr double kSincBeta = 7.5;
constexpr double kSincCutoff = 0.95;    // of the lower Nyquist: the transition's centre
constexpr double kSincMaxStep = 8;      // past 8x down, it aliases rather than grow

double BesselI0(double x) {
    double sum = 1, term = 1;
    for (int k = 1; k < 64; k++) {
        term *= (x / (2 * k)) * (x / (2 * k));
        sum += term;
        if (term < sum * 1e-12) break;
    }
    return sum;
}

// The weight of a source frame `x` frames from the read position, in a
// kernel `half` frames each side with `cutoff` (of the source's Nyquist).
double SincTap(double x, double cutoff, int half) {
    constexpr double kPi = 3.14159265358979323846;
    const double u = x / half;
    if (std::fabs(u) >= 1.0) return 0.0;
    const double a = kPi * cutoff * x;
    const double sinc = std::fabs(a) < 1e-12 ? 1.0 : std::sin(a) / a;
    return cutoff * sinc * BesselI0(kSincBeta * std::sqrt(1.0 - u * u)) / BesselI0(kSincBeta);
}

}  // namespace

// The kernel for reading `step` source frames per output frame, shared by
// every source reading at that step while any does.
std::shared_ptr<const SincKernel> SincKernelFor(double step) {
    step = std::min(kSincMaxStep, std::max(1.0, step));   // upsampling filters at the source's Nyquist
    static std::mutex mx;
    static std::unordered_map<int64_t, std::weak_ptr<const SincKernel>> cache;
    const int64_t key = std::llround(step * 1e6);
    std::lock_guard<std::mutex> lk(mx);
    if (auto k = cache[key].lock()) return k;
    auto k = std::make_shared<SincKernel>();
    k->half = (int)std::ceil(kSincZeroCrossings * step);
    k->cutoff = kSincCutoff / step;
    const int taps = 2 * k->half;
    k->rows.resize((size_t)(kSincPhases + 1) * taps);
    for (int j = 0; j <= kSincPhases; j++) {
        const double frac = (double)j / kSincPhases;
        float* row = &k->rows[(size_t)j * taps];
        double sum = 0;
        for (int t = 0; t < taps; t++) sum += SincTap((t - k->half + 1) - frac, k->cutoff, k->half);
        for (int t = 0; t < taps; t++) row[t] = (float)(SincTap((t - k->half + 1) - frac, k->cutoff, k->half) / sum);
    }
    cache[key] = k;
    return k;
}

// Sequential float audio decoder for one clip with a random-access-ish cache:
// a FIFO of decoded frames at the file's own rate starting at
// `fifoStartFrame` (source-frame index, in presentation time). Reach(from, to)
// returns the frames from `from` on, extending the FIFO forward (decoding
// more) or repositioning on a backward jump; nothing past the end. The FIFO
// front is trimmed so it stays bounded. Sample() reads it at a source time,
// resampled to `outRate`.
//
// The kernel is always full width. A clip is silence before its in point and
// after its out point (and past its file's end), so taps there read 0; it
// used to narrow toward the frames there were, which near an edge is about
// nearest-neighbour: the first and last ms of every clip read up to half a
// source frame off, and a loop wrap stepped (#787, 9.3x the tone's own on
// golden-path's clip, 3.8x on a seamless tone that should read 1x). One
// exception: while the session loops and the clip covers the whole pass,
// the loop plays the clip's end straight into its start, so the taps across
// that join read the loop's other end (loopJoin, afterWrap).
//
// TEST ONLY (IVideoEngineTestHooks::GetJoinHeadStatsForTests, #800): where the loop
// join's head was loaded, at the mix's open (PreloadJoinHead) or lazily from
// inside the mix (TapAt), and what the open's preload cost.
std::atomic<int64_t> g_joinHeadLoadsAtOpenForTests{0};
std::atomic<int64_t> g_joinHeadLoadsInMixForTests{0};
std::atomic<int64_t> g_joinHeadPreloadLastUsForTests{-1};
std::atomic<int64_t> g_joinHeadPreloadMaxUsForTests{-1};
std::atomic<int64_t> g_wrapChunkMaxUsForTests{-1};
std::atomic<int64_t> g_clipTailSeeksForTests{0};

}  // namespace winvideo
}  // namespace magerie
