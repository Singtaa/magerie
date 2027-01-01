// WindowsVideoAudioOut.cpp - the session's sound: the mix-ahead thread, the
// WASAPI output thread, and waveform peaks. Split out of
// WindowsVideoEngine.cpp (#819 item 6).

#include "platform/windows/WindowsVideoInternal.h"

#include <avrt.h>  // AvSetMmThreadCharacteristicsW: MMCSS for the sound threads (#776)

namespace magerie {
namespace winvideo {

// ── WASAPI audio mix (W2.5) ──────────────────────────────────────────────
// Per-session audio, two threads. The MIX thread (MixAhead below) decodes
// every audible clip to float and mixes it honoring #415 per-clip gain, up
// to half a second ahead of the output. The OUTPUT thread (AudioLoop) only
// copies mixed frames to WASAPI shared-mode, about 40 ms ahead of the
// device, so a decode that stalls for tens of ms on a loaded machine (an MF
// read, the seek at a loop wrap) never reaches the speaker. CPU + WASAPI
// only - neither touches D3D/D2D (same discipline as the decode thread).
// While the output loop is live it MASTERS the session clock (#418): each
// buffer publishes the session time at the DAC via audioDacMicros, and
// ComputeTime follows that instead of steady_clock, so video chases the audio
// hardware and long clips never drift out of A/V sync. Video-only sessions
// (or an unavailable device) fall back to steady_clock.
//
// The sound never cuts: a pause, a seek or a teardown fades the content out
// over 5 ms, lets the short queue play out and only then stops WASAPI
// (Stop/Reset, which drops whatever is queued at whatever sample it is on);
// anything starting (play, resume, after a seek) fades in over 5 ms. So a
// pause sounds up to ~45 ms past the frame it stops on, and a resume replays
// those ms. A loop wrap is NOT a seek: the mix writes the next pass straight
// on and the DAC time wraps with the audio itself, so the wrap has no gap
// (Tick's rewind is only for sessions this loop does not master).

namespace {

bool DeviceIsFloat(const WAVEFORMATEX* f) {
    if (f->wFormatTag == WAVE_FORMAT_IEEE_FLOAT) return true;
    if (f->wFormatTag == WAVE_FORMAT_EXTENSIBLE && f->cbSize >= 22) {
        // KSDATAFORMAT_SUBTYPE_IEEE_FLOAT's Data1 is WAVE_FORMAT_IEEE_FLOAT
        // (avoids pulling <ksmedia.h>).
        auto* ext = reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(f);
        return ext->SubFormat.Data1 == WAVE_FORMAT_IEEE_FLOAT;
    }
    return false;
}

// Both sound threads run at MMCSS priority (#776), as WASAPI render threads
// do. At normal priority, under heavy CPU load (a build, a big export, many
// nodes re-running) the output thread woke up to tens of ms late against its
// 10 ms period, and a late wake past its ~30 ms of queued audio is a
// dropout. The output thread is "Pro Audio"; the mix thread is "Audio", a
// step below, so a long decode never holds the output off. Both block on an
// event or a condition variable between short bursts, and the MMCSS service
// keeps a share of every period for everything else. The mix's reads also
// wait on Media Foundation's own platform work queues, which therefore run at
// MMCSS too while an output pass is open (MfPlatformMmcssHold, below).
// MAGERIE_AUDIO_MMCSS=0 leaves all of it at normal priority, =output
// registers the output thread only and =threads both threads but not MF's
// queues: the A/B arms of a load measurement on one build.
enum class SoundThread { Output, Mix, MfQueues };

bool MmcssWanted(SoundThread which) {
    const char* e = std::getenv("MAGERIE_AUDIO_MMCSS");
    if (!e || !*e) return true;
    if (std::strcmp(e, "0") == 0) return false;
    if (std::strcmp(e, "output") == 0) return which == SoundThread::Output;
    if (std::strcmp(e, "threads") == 0) return which != SoundThread::MfQueues;
    return true;
}

// Media Foundation's platform work queues at MMCSS "Audio" while any
// session's output pass is open, paused or playing (#776). The mix's reads
// wait on MF's own work for the source (its file reads and parsing) on those
// queues, at normal priority: under a 32-thread CPU hog a 10 ms mix chunk
// took up to ~350 ms to mix and the device ran dry, whatever the sound
// threads' priority; with the queues registered no chunk took over 1 ms.
// The registration takes effect some time after the call returns (30-40 us):
// taken at the sound's start, the first chunk after it took 100-150 ms under
// the hog. So it is taken when the pass opens, before the sources do, and a
// play finds it settled. The registration is process-wide, counted by output
// passes: the first to open registers the queues, the last to end
// unregisters them. While it is held, MF work beside the session (the video's
// decode, a proxy, an export) runs boosted too: an export beside a paused
// session took 1% longer.
std::mutex g_mfMmcssMtx;
int g_mfMmcssHolds = 0;
std::atomic<bool> g_mfMmcssOn{false};

// The QPC clock in microseconds, the time base of the MAGERIE_AUDIO_TRACE
// stamps.
int64_t QpcNowUs() {
    LARGE_INTEGER now, freq;
    QueryPerformanceCounter(&now);
    QueryPerformanceFrequency(&freq);
    return (int64_t)((double)now.QuadPart * 1e6 / (double)freq.QuadPart);
}

void CountMfPlatformMmcss(bool take) {
    std::lock_guard<std::mutex> lk(g_mfMmcssMtx);
    const auto t0 = std::chrono::steady_clock::now();
    HRESULT hr = S_FALSE;   // nothing called
    if (take) {
        if (g_mfMmcssHolds++ == 0) {
            DWORD taskId = 0;
            hr = MFRegisterPlatformWithMMCSS(L"Audio", &taskId, 0);
            g_mfMmcssOn.store(SUCCEEDED(hr));
        }
    } else if (g_mfMmcssHolds > 0 && --g_mfMmcssHolds == 0) {
        if (g_mfMmcssOn.exchange(false)) hr = MFUnregisterPlatformFromMMCSS();
    }
    // MAGERIE_AUDIO_TRACE: what each register / unregister cost.
    if (hr != S_FALSE && std::getenv("MAGERIE_AUDIO_TRACE")) {
        char b[200];
        snprintf(b, sizeof(b), "[video-audio] mf-queues-mmcss %s hr=0x%08lx us=%lld qpcUs=%lld\n", take ? "on" : "off",
                 (unsigned long)hr, (long long)std::chrono::duration_cast<std::chrono::microseconds>(
                     std::chrono::steady_clock::now() - t0).count(), (long long)QpcNowUs());
        std::cerr << b;
        std::cerr.flush();
    }
}

// One output pass's share, held for the pass's whole life.
class MfPlatformMmcssHold {
public:
    MfPlatformMmcssHold() : _held(MmcssWanted(SoundThread::MfQueues)) {
        if (_held) CountMfPlatformMmcss(true);
    }
    MfPlatformMmcssHold(const MfPlatformMmcssHold&) = delete;
    MfPlatformMmcssHold& operator=(const MfPlatformMmcssHold&) = delete;
    ~MfPlatformMmcssHold() {
        if (_held) CountMfPlatformMmcss(false);
    }
private:
    const bool _held;
};

// The calling thread at MMCSS priority for the scope's life; `On()` false
// when it is not (not wanted, or the MMCSS service refused).
class MmcssScope {
public:
    explicit MmcssScope(SoundThread which) {
        if (!MmcssWanted(which)) return;
        DWORD taskIndex = 0;
        _task = AvSetMmThreadCharacteristicsW(which == SoundThread::Output ? L"Pro Audio" : L"Audio", &taskIndex);
    }
    ~MmcssScope() { if (_task) AvRevertMmThreadCharacteristics(_task); }
    MmcssScope(const MmcssScope&) = delete;
    MmcssScope& operator=(const MmcssScope&) = delete;
    bool On() const { return _task != nullptr; }
private:
    HANDLE _task = nullptr;
};

}  // namespace

struct BoundedAudioReads::State {
    std::mutex mtx;
    std::condition_variable cv;
    ComPtr<IMFSourceReader> reader;   // the pending read's
    bool hasReq = false, hasResp = false;
    bool quit = false;                // the owner went, or gave up on a read
    bool stalled = false;             // a read passed the bound
    HRESULT hr = S_OK;
    DWORD flags = 0;
    LONGLONG ts = 0;
    ComPtr<IMFSample> sample;
    std::thread worker;               // the owner's alone: joined or let go before it drops the State
};

BoundedAudioReads::BoundedAudioReads() : _state(std::make_shared<State>()) {
    _state->worker = std::thread([st = _state, tok = std::make_shared<MfWorkerToken>()]() {
        (void)tok;   // #683: dropped after the reader, when the thread ends
        ComMtaScope com;
        const MmcssScope mmcss(SoundThread::Mix);   // the mix's decode, at the mix's priority (#776)
        for (;;) {
            ComPtr<IMFSourceReader> reader;
            {
                std::unique_lock<std::mutex> lk(st->mtx);
                st->cv.wait(lk, [&] { return st->hasReq || st->quit; });
                if (st->quit) return;
                reader = st->reader;
            }
            audioread::WaitOutStallForTests([&] {
                std::lock_guard<std::mutex> lk(st->mtx);
                return st->quit;
            });
            DWORD actual = 0, flags = 0;
            LONGLONG ts = 0;
            ComPtr<IMFSample> sample;
            HRESULT hr = S_OK;
            {
                std::lock_guard<std::mutex> lk(st->mtx);
                if (st->quit) return;   // given up on during a test stall
            }
            hr = reader->ReadSample((DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, &actual, &flags, &ts, &sample);
            std::lock_guard<std::mutex> lk(st->mtx);
            st->reader.Reset();
            if (st->quit) return;   // given up on at the bound meanwhile
            st->hr = hr;
            st->flags = flags;
            st->ts = ts;
            st->sample = std::move(sample);
            st->hasReq = false;
            st->hasResp = true;
            st->cv.notify_all();
        }
    });
}

BoundedAudioReads::~BoundedAudioReads() {
    bool stalled;
    {
        std::lock_guard<std::mutex> lk(_state->mtx);
        _state->quit = true;
        stalled = _state->stalled;
    }
    _state->cv.notify_all();
    // Idle unless stalled (Read waits for every answer), so the join is
    // instant; a stalled thread may never come back.
    if (stalled) _state->worker.detach();
    else _state->worker.join();
}

bool BoundedAudioReads::Read(IMFSourceReader* reader, HRESULT& hr, DWORD& flags, LONGLONG& ts,
                             ComPtr<IMFSample>& sample) {
    State& st = *_state;
    std::unique_lock<std::mutex> lk(st.mtx);
    if (st.stalled) return false;
    st.reader = reader;
    st.hasReq = true;
    st.hasResp = false;
    st.cv.notify_all();
    if (!st.cv.wait_for(lk, std::chrono::milliseconds(audioread::LimitMs()), [&] { return st.hasResp; })) {
        st.stalled = true;
        st.quit = true;   // the thread leaves if the read ever returns
        st.hasReq = false;
        st.cv.notify_all();
        audioread::CountTimedOut();
        return false;
    }
    st.hasResp = false;
    hr = st.hr;
    flags = st.flags;
    ts = st.ts;
    sample = std::move(st.sample);
    return true;
}

bool MfPlatformMmcssOnForTests() { return g_mfMmcssOn.load(); }

// Mix `n` frames of the session from session frame `sessionStart` into `dst`
// (`devCh` interleaved floats per frame): the clips' gains, fades and
// envelopes.
void MixSessionFrames(std::vector<AudioClipSource>& sources, int rate, int devCh,
                      float* dst, int64_t sessionStart, UINT32 n) {
    for (auto& src : sources) {
        // A volume envelope carries the audible curve, so a clip with ramps
        // is kept even when its flat gain is 0 (#448 L1a). Muted / disabled
        // clips have empty ramps + gain 0, so they still skip here exactly.
        if (src.spec.gain <= 0.0f && src.spec.volumeRamps.empty()) continue;
        const bool hasEnv = !src.spec.volumeRamps.empty();
        const double clipEnd = src.spec.timelineStart + src.spec.duration;
        for (UINT32 i = 0; i < n; i++) {
            const double tlt = (double)(sessionStart + (int64_t)i) / rate;
            if (tlt < src.spec.timelineStart - 1e-9 || tlt >= clipEnd) continue;
            float l = 0, r = 0;
            if (!src.Sample(src.spec.sourceIn + (tlt - src.spec.timelineStart) * src.spec.speed, l, r)) continue;
            // #419 V1: linear fadeIn (0->gain) / fadeOut (gain->0) ramps,
            // evaluated per sample from the timeline time so the ramp is smooth
            // and the interior stays the stepped gain. Same math as the video
            // ClipOpacityAt so A/V fades match.
            double fadeMul = 1.0;
            if (src.spec.fadeInSec > 1e-6) {
                const double local = tlt - src.spec.timelineStart;
                if (local < src.spec.fadeInSec) fadeMul = std::min(fadeMul, std::max(0.0, local / src.spec.fadeInSec));
            }
            if (src.spec.fadeOutSec > 1e-6) {
                const double fromEnd = clipEnd - tlt;
                if (fromEnd < src.spec.fadeOutSec) fadeMul = std::min(fadeMul, std::max(0.0, fromEnd / src.spec.fadeOutSec));
            }
            // #448 L1a: a non-empty envelope REPLACES the flat gain; fades
            // still MULTIPLY. gain(t) = envelope(tClipRel) * fadeMul. Empty
            // ramps keep the flat src.spec.gain * fadeMul path byte-for-byte.
            const float baseGain = hasEnv
                ? (float)VolumeEnvelopeAt(src.spec.volumeRamps, tlt - src.spec.timelineStart)
                : src.spec.gain;
            const float g = baseGain * (float)fadeMul;
            const float L = l * g;
            const float R = r * g;
            float* frame = &dst[(size_t)i * devCh];
            if (devCh == 1) {
                frame[0] += 0.5f * (L + R);
            } else {
                frame[0] += L;
                frame[1] += R;
            }
        }
    }
}

namespace {

// A run of mixed frames: `count` frames from position `pos` (a mixed-frame
// index for MixAhead, a stream position for the output) carrying the session
// from `session` on. A loop wrap starts a new run (`passStart`), which is how
// a frame maps back to the right pass.
struct MixedRun { int64_t pos; int64_t session; int64_t count; bool passStart; };

// Mixed audio between the two threads: the mix thread appends, the output
// thread takes from the front. Frame indices count every frame ever mixed,
// so they survive a reset.
struct MixAhead {
    std::mutex mtx;
    std::condition_variable room;  // the mix thread waits here for space, a reset or quit
    std::condition_variable filled; // the output waits here for frames it needs (a fade)
    std::vector<float> frames;     // interleaved; unread from `head` (in floats)
    size_t head = 0;
    std::deque<MixedRun> runs;     // unread runs (the front one may be partly read)
    int64_t readPos = 0;           // mixed-frame index of the first unread frame
    uint64_t generation = 0;       // a reset: the mix starts over at resetFrame
    int64_t resetFrame = 0;
    bool quit = false;
    // TEST ONLY (HoldOutputMixAtFadeForTests): mixed frames held back from
    // the output until `stalledUntil`, with their runs: a mix that much
    // behind. Handed on when the stall ends, by the mix thread or by a fade
    // waiting for them, whichever runs first; the mix goes on after them.
    std::vector<float> stalledForTests;
    std::deque<MixedRun> stalledRunsForTests;
    std::chrono::steady_clock::time_point stalledUntil;

    // Hands the held frames on. The caller holds `mtx`.
    void ReleaseStallForTests() {
        frames.insert(frames.end(), stalledForTests.begin(), stalledForTests.end());
        runs.insert(runs.end(), stalledRunsForTests.begin(), stalledRunsForTests.end());
        stalledForTests.clear();
        stalledRunsForTests.clear();
        filled.notify_all();
    }
};

// The mix thread: keeps `aheadFrames` mixed frames queued in `ahead`, from
// the session frame of the last reset on, wrapping a looping session's passes.
// Opens the clips' decoders itself (MF readers stay on the thread that reads
// them); `opened` says whether any clip has audio.
void MixAheadLoop(WinVideoSession* s, MixAhead* ahead, int rate, int devCh, int64_t aheadFrames,
                  std::promise<bool> opened) {
    ComMtaScope com;
    const MmcssScope mmcss(SoundThread::Mix);
    const bool trace = std::getenv("MAGERIE_AUDIO_TRACE") != nullptr;
    {
        std::lock_guard<std::mutex> lk(s->outputStatsMtx);
        s->outputStats.mmcssMix = mmcss.On();
    }
    // One decoder per audible clip (stereo float at the device rate). A clip
    // whose source has no audio stream yields a null reader -> contributes 0.
    std::vector<AudioClipSource> sources;
    for (const AudioClipSpec& spec : s->audioSpecs) {
        AudioClipSource src;
        if (!src.Open(spec, rate)) continue;
        src.in.bounded = std::make_shared<BoundedAudioReads>();   // #1094
        sources.push_back(std::move(src));
    }
    // A clip whose read passed the bound has stopped; the first one says so.
    bool soundFailed = false;
    auto noteStalled = [&] {
        if (soundFailed) return;
        for (const auto& src : sources) {
            if (!src.in.stalled) continue;
            soundFailed = true;
            const std::string why = audioread::StallMessage(audioread::LimitMs());
            fprintf(stderr, "[video] %s: %s for %s; its sound stops here (#1094); %s\n", s->id.c_str(), why.c_str(),
                    src.spec.path.c_str(), src.in.bounded && !src.in.bounded->stallTrace.empty() ? src.in.bounded->stallTrace.c_str() : "no trace");
            std::lock_guard<std::mutex> lk(s->soundFailureMtx);
            s->soundFailure = why;
            return;
        }
    };
    // The loop join's head (#800) for every clip that covers the pass, before
    // the output can start: RunAudioPass waits on `opened`. A second reader's
    // open, seek and short decode (about 2-11 ms warm, 94 ms measured cold) is
    // paid here, as a start delay, not on the mix at the first wrap, where it
    // sat inside a 10 ms chunk. Loaded whether or not the session loops now:
    // loop can be switched on later.
    {
        double passSec;
        {
            std::lock_guard<std::mutex> lk(s->clockMtx);
            passSec = s->duration;
        }
        const auto t0 = std::chrono::steady_clock::now();
        int loaded = 0;
        for (auto& src : sources) {
            if (src.CoversPass(passSec)) { src.PreloadJoinHead(); loaded++; }
        }
        if (loaded > 0) {
            const int64_t us = (int64_t)std::chrono::duration_cast<std::chrono::microseconds>(
                std::chrono::steady_clock::now() - t0).count();
            g_joinHeadPreloadLastUsForTests.store(us, std::memory_order_relaxed);
            int64_t prev = g_joinHeadPreloadMaxUsForTests.load(std::memory_order_relaxed);
            while (us > prev && !g_joinHeadPreloadMaxUsForTests.compare_exchange_weak(prev, us)) {}
            if (std::getenv("MAGERIE_AUDIO_TRACE")) {
                char b[160];
                snprintf(b, sizeof(b), "[video-audio] join-head-preload %s clips=%d us=%lld\n", s->id.c_str(),
                         loaded, (long long)us);
                std::cerr << b;
                std::cerr.flush();
            }
        }
        // Every clip's tail too, looping or not: a read reaching it then
        // opens no reader on the mix thread (#1094).
        for (auto& src : sources) src.PreloadTail();
    }
    noteStalled();
    opened.set_value(!sources.empty());
    if (sources.empty()) return;

    // 10 ms a step, so a reset or a quit lands within one.
    const UINT32 kChunk = (UINT32)(rate / 100);
    std::vector<float> chunk;
    std::vector<MixedRun> chunkRuns;
    uint64_t generation = ~0ull;
    int64_t content = 0;       // the next session frame to mix
    int64_t mixedPos = 0;      // its mixed-frame index
    bool passStart = false;
    for (;;) {
        double duration;
        bool loop;
        {
            std::lock_guard<std::mutex> lk(s->clockMtx);
            loop = s->loop;
            duration = s->duration;
        }
        const int64_t durFrames = (int64_t)std::llround(duration * rate);
        {
            std::unique_lock<std::mutex> lk(ahead->mtx);
            if (ahead->quit || !s->alive->load()) return;
            if (generation != ahead->generation) {
                generation = ahead->generation;
                content = ahead->resetFrame;
                mixedPos = ahead->readPos;
                passStart = false;
                for (auto& src : sources) { src.positioned = false; src.afterWrap = false; }
            }
            // Loop switched off with the next pass already mixed: drop that
            // pass, so playback runs to the end and stops there.
            if (!loop) {
                for (size_t i = 0; i < ahead->runs.size(); i++) {
                    const MixedRun r = ahead->runs[i];
                    if (!r.passStart || r.pos < ahead->readPos) continue;
                    ahead->frames.resize(ahead->head + (size_t)(r.pos - ahead->readPos) * devCh);
                    ahead->runs.erase(ahead->runs.begin() + (std::ptrdiff_t)i, ahead->runs.end());
                    mixedPos = r.pos;
                    content = durFrames;
                    passStart = false;
                    break;
                }
            }
            if (!ahead->stalledForTests.empty()) {
                if (std::chrono::steady_clock::now() < ahead->stalledUntil) {
                    ahead->room.wait_until(lk, ahead->stalledUntil);
                    continue;
                }
                ahead->ReleaseStallForTests();
                continue;
            }
            const int64_t unread = (int64_t)((ahead->frames.size() - ahead->head) / devCh);
            if (unread >= aheadFrames) {
                ahead->room.wait_for(lk, std::chrono::milliseconds(20));
                continue;
            }
        }

        // Mix one chunk outside the lock: this is where decoding happens
        // (MixAcrossWraps: a looping session's next pass starts on the very
        // next frame).
        chunk.assign((size_t)kChunk * devCh, 0.0f);
        chunkRuns.clear();
        const auto mixT0 = std::chrono::steady_clock::now();
        bool wrapped = false;
        MixAcrossWraps(sources, rate, devCh, chunk.data(), kChunk, content, passStart, loop, duration,
            [&](UINT32 offset, int64_t at, int64_t frames, bool start) {
                if (start) wrapped = true;   // a wrap in this chunk, or at its first frame
                chunkRuns.push_back({mixedPos + (int64_t)offset, at, frames, start});
            });
        const int64_t mixUs = (int64_t)std::chrono::duration_cast<std::chrono::microseconds>(
            std::chrono::steady_clock::now() - mixT0).count();
        noteStalled();
        if (wrapped) {
            // TEST ONLY (#800): the slowest chunk that mixed across a wrap.
            int64_t prev = g_wrapChunkMaxUsForTests.load(std::memory_order_relaxed);
            while (mixUs > prev && !g_wrapChunkMaxUsForTests.compare_exchange_weak(prev, mixUs)) {}
        }
        {
            // TEST ONLY (GetOutputStatsForTests, #776): the slowest chunk, and
            // the chunks that took longer to mix than the 10 ms they hold.
            std::lock_guard<std::mutex> lk(s->outputStatsMtx);
            s->outputStats.mixChunkMaxUs = std::max(s->outputStats.mixChunkMaxUs, mixUs);
            if (mixUs > 10000) s->outputStats.mixChunksSlow++;
        }
        if (trace && mixUs > 10000) {
            // MAGERIE_AUDIO_TRACE: a chunk slower than the 10 ms it holds,
            // stamped when it finished.
            char b[200];
            snprintf(b, sizeof(b), "[video-audio] slow-mix %s us=%lld wrap=%d qpcUs=%lld\n", s->id.c_str(),
                     (long long)mixUs, wrapped ? 1 : 0, (long long)QpcNowUs());
            std::cerr << b;
            std::cerr.flush();
        }

        std::lock_guard<std::mutex> lk(ahead->mtx);
        if (generation != ahead->generation) continue;  // reset while mixing: start over
        if (ahead->head > (size_t)rate * devCh) {  // compact the read part away
            ahead->frames.erase(ahead->frames.begin(), ahead->frames.begin() + (std::ptrdiff_t)ahead->head);
            ahead->head = 0;
        }
        // Held back meanwhile (test only): this chunk follows those frames.
        std::vector<float>& into = ahead->stalledForTests.empty() ? ahead->frames : ahead->stalledForTests;
        std::deque<MixedRun>& intoRuns = ahead->stalledForTests.empty() ? ahead->runs : ahead->stalledRunsForTests;
        into.insert(into.end(), chunk.begin(), chunk.end());
        intoRuns.insert(intoRuns.end(), chunkRuns.begin(), chunkRuns.end());
        mixedPos += kChunk;
        ahead->filled.notify_all();
    }
}

// Silent output (MAGERIE_MUTE_OUTPUT, set by every --test run and by the
// golden path): each output stream plays at this stream volume, -160 dB,
// under one step of a 24-bit device, so nothing reaches the speakers or the
// headphones. A process-loopback capture of the app (the golden path's
// record-output-audio.ps1) is taken AFTER the stream volume and reads the
// sound scaled by exactly this (measured on Windows 11: a 0.05 tone read
// 5.0e-10), so it still shows that the app played. Not the session's mute or
// volume (ISimpleAudioVolume): a session mute empties that capture too, and
// Windows keeps a session's volume in the registry for the next launch of
// the same exe. A stream's volume is its own and ends with it.
constexpr float kMutedStreamVolume = 1e-8f;

bool OutputMuted() {
    const char* e = std::getenv("MAGERIE_MUTE_OUTPUT");
    return e && *e && std::strcmp(e, "0") != 0;
}

// The engine's output tap (MAGERIE_AUDIO_TAP=<file>, the golden path's step
// 1b): every frame an output stream hands WASAPI, before the device's stream
// volume, appended in record-output-audio.ps1's packet layout with the rate
// in the flags slot: int64 position, int32 frame count, int32 rate, then that
// many float32 mono samples (the channels averaged). Positions are frames on
// the QueryPerformanceCounter clock at that rate, anchored when a stream
// starts and counted on from there, so a stream's frames are contiguous and a
// pause reads as the silence it was. Packets that overlap (two sessions
// playing) add. Test-only: it writes from the output thread.
const char* OutputTapPath() {
    const char* p = std::getenv("MAGERIE_AUDIO_TAP");
    return p && *p ? p : nullptr;
}

void WriteOutputTap(int64_t pos, const float* frames, UINT32 n, int devCh, int rate) {
    struct Tap { std::mutex m; FILE* f = nullptr; bool opened = false; std::vector<float> mono; };
    static Tap* tap = new Tap();   // leaked: written until the process exits
    std::lock_guard<std::mutex> lk(tap->m);
    if (!tap->opened) {
        tap->opened = true;
        if (const char* p = OutputTapPath()) tap->f = _wfopen(OsWidePath(p).c_str(), L"ab");
    }
    if (!tap->f || n == 0 || devCh <= 0) return;
    tap->mono.resize(n);
    for (UINT32 i = 0; i < n; i++) {
        float sum = 0;
        for (int c = 0; c < devCh; c++) sum += frames[(size_t)i * devCh + c];
        tap->mono[i] = sum / (float)devCh;
    }
    const int32_t head[2] = {(int32_t)n, (int32_t)rate};
    fwrite(&pos, sizeof(pos), 1, tap->f);
    fwrite(head, sizeof(head), 1, tap->f);
    fwrite(tap->mono.data(), sizeof(float), n, tap->f);
    fflush(tap->f);
}

}  // namespace

// TEST ONLY (#762, WindowsVideoEngine.h): a lost output device and a machine
// with no default output, without touching the real ones. Each output pass
// notes the invalidation count when it opens; a later bump makes its stream
// report AUDCLNT_E_DEVICE_INVALIDATED from then on, as a removed device does.
std::atomic<uint64_t> g_outputInvalidationsForTests{0};
std::atomic<bool> g_outputDeviceMissingForTests{false};
// TEST ONLY (IVideoEngineTestHooks::HoldOutputMixAtFadeForTests): the frames a fade
// finds mixed ahead (-1: as mixed), and whether each fade is recorded.
std::atomic<int> g_outputMixHeldAtFadeForTests{-1};
std::atomic<bool> g_recordOutputFadesForTests{false};

namespace {

// How one output pass (one opened WASAPI stream) ended.
enum class AudioPass {
    Exit,       // teardown, nothing audible, or a stream this machine cannot play: no more sound
    Stale,      // a system sleep or wake: the device is read afresh at the next play
    Lost,       // the device went away under the stream: open the default one again now
    NoDevice,   // no output could be opened: try again at the next play
};

// One WASAPI stream on the default render endpoint, from its open to the end
// of its usefulness (AudioPass). AudioLoop, below, opens the next.
AudioPass RunAudioPass(WinVideoSession* s) {
    // The stream's volume is reported only while it is open.
    struct VolumeOff { WinVideoSession* s; ~VolumeOff() { s->outputVolume.store(-1.0f); } } volumeOff{s};
    const uint64_t invalidationsAtOpen = g_outputInvalidationsForTests.load();

    ComPtr<IMMDeviceEnumerator> enumr;
    if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                                IID_PPV_ARGS(&enumr))) || !enumr) return AudioPass::NoDevice;
    ComPtr<IMMDevice> device;
    if (g_outputDeviceMissingForTests.load() ||
        FAILED(enumr->GetDefaultAudioEndpoint(eRender, eConsole, &device)) || !device) return AudioPass::NoDevice;
    ComPtr<IAudioClient> client;
    if (FAILED(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                                reinterpret_cast<void**>(client.GetAddressOf()))) || !client) return AudioPass::NoDevice;

    WAVEFORMATEX* mixFmt = nullptr;
    if (FAILED(client->GetMixFormat(&mixFmt)) || !mixFmt) return AudioPass::NoDevice;
    const int rate = (int)mixFmt->nSamplesPerSec;
    const int devCh = (int)mixFmt->nChannels;
    const bool isFloat = DeviceIsFloat(mixFmt);
    if (!isFloat) {
        // Shared-mode is almost always float32; bail quietly on the rare int
        // device rather than ship wrong-format noise (video still plays).
        fprintf(stderr, "[video] audio: device mix format is not float; audio disabled for %s\n", s->id.c_str());
        CoTaskMemFree(mixFmt);
        return AudioPass::NoDevice;
    }

    // 200 ms of capacity, but the output writes only leadFrames ahead of the
    // device (below), woken by the engine's period event rather than a timer.
    const REFERENCE_TIME kBufDur = 2000000;
    if (FAILED(client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                                  kBufDur, 0, mixFmt, nullptr))) {
        CoTaskMemFree(mixFmt);
        return AudioPass::NoDevice;
    }
    UINT32 bufFrames = 0;
    if (FAILED(client->GetBufferSize(&bufFrames)) || bufFrames == 0) { CoTaskMemFree(mixFmt); return AudioPass::NoDevice; }
    ComPtr<IAudioRenderClient> render;
    if (FAILED(client->GetService(IID_PPV_ARGS(&render))) || !render) { CoTaskMemFree(mixFmt); return AudioPass::NoDevice; }
    CoTaskMemFree(mixFmt);
    mixFmt = nullptr;
    // The stream's volume, muted first when asked (kMutedStreamVolume), then
    // read back. A stream that cannot be muted plays nothing: no sound
    // rather than sound aloud.
    {
        const bool mute = OutputMuted();
        ComPtr<IAudioStreamVolume> vol;
        UINT32 nch = 0;
        bool ok = SUCCEEDED(client->GetService(IID_PPV_ARGS(&vol))) && vol &&
                  SUCCEEDED(vol->GetChannelCount(&nch)) && nch > 0;
        for (UINT32 c = 0; ok && mute && c < nch; c++) ok = SUCCEEDED(vol->SetChannelVolume(c, kMutedStreamVolume));
        float loudest = 0.0f;
        for (UINT32 c = 0; ok && c < nch; c++) {
            float v = 1.0f;
            ok = SUCCEEDED(vol->GetChannelVolume(c, &v));
            loudest = std::max(loudest, v);
        }
        if (mute && (!ok || loudest > kMutedStreamVolume)) {
            fprintf(stderr, "[video] audio: the output stream could not be muted (MAGERIE_MUTE_OUTPUT); audio disabled for %s\n", s->id.c_str());
            return AudioPass::Exit;
        }
        if (ok) s->outputVolume.store(loudest);
    }
    const bool tapOn = OutputTapPath() != nullptr;
    // MAGERIE_AUDIO_TRACE: stamp each stream start (its tap anchor) and stop.
    const bool streamDbg = std::getenv("MAGERIE_AUDIO_TRACE") != nullptr;
    int64_t tapAnchor = 0;
    bool tapAnchored = false;
    struct EventHandle {
        HANDLE h = CreateEventW(nullptr, FALSE, FALSE, nullptr);
        ~EventHandle() { if (h) CloseHandle(h); }
    } wake;
    if (!wake.h || FAILED(client->SetEventHandle(wake.h))) return AudioPass::NoDevice;
    REFERENCE_TIME enginePeriod = 0, minPeriod = 0;
    if (FAILED(client->GetDevicePeriod(&enginePeriod, &minPeriod)) || enginePeriod <= 0) enginePeriod = 100000;
    const DWORD waitMs = (DWORD)(2 * enginePeriod / 10000 + 5);

    // How far ahead of the device the output writes: four engine periods
    // (~40 ms on a 10 ms engine). Audio once handed to WASAPI cannot be
    // changed, only dropped, so this is how far a pause or a seek sounds on.
    const UINT32 leadFrames = std::min<UINT32>(bufFrames, (UINT32)((int64_t)rate * 4 * enginePeriod / 10000000));
    // The edge fades: 5 ms, linear.
    const UINT32 kFadeFrames = (UINT32)(rate / 200);
    const auto kDrainLimit = std::chrono::milliseconds(300);
    const auto kFirstMixLimit = std::chrono::milliseconds(150);
    const auto kPassMixLimit = std::chrono::milliseconds(400);

    // MF's queues at MMCSS for the whole pass, from before the mix thread
    // opens the sources: their opens and the join-head preload run boosted,
    // and the registration has settled by the time the sound starts. Declared
    // before the mix thread, so it is given back after the join.
    const MfPlatformMmcssHold mfQueues;

    // The mix thread, half a second ahead. Joined on every way out of here.
    MixAhead ahead;
    std::promise<bool> openedPromise;
    std::future<bool> opened = openedPromise.get_future();
    std::thread mixThread(MixAheadLoop, s, &ahead, rate, devCh, (int64_t)rate / 2, std::move(openedPromise));
    struct JoinMix {
        MixAhead& ahead;
        std::thread& t;
        ~JoinMix() {
            { std::lock_guard<std::mutex> lk(ahead.mtx); ahead.quit = true; }
            ahead.room.notify_all();
            if (t.joinable()) t.join();
        }
    } joinMix{ahead, mixThread};
    if (!opened.get()) return AudioPass::Exit;  // nothing audible

    const int sleepMs = 10;
    bool started = false;
    int64_t contentFrame = 0;   // the session frame after the last one written
    uint64_t lastEpoch = ~0ull;
    UINT32 fadedIn = kFadeFrames;
    bool fadedOut = false;
    std::chrono::steady_clock::time_point drainStart;
    // What each run of written frames carries, by stream position (frames
    // written since the last Start / Reset), so the frame at the DAC maps
    // back to its session frame, in whichever pass it was mixed.
    std::deque<MixedRun> runs;
    int64_t streamWritten = 0;

    // Start the mix over at session frame `frame`.
    auto resetMix = [&](int64_t frame) {
        {
            std::lock_guard<std::mutex> lk(ahead.mtx);
            ahead.generation++;
            ahead.resetFrame = frame;
            ahead.frames.clear();
            ahead.head = 0;
            ahead.runs.clear();
            ahead.stalledForTests.clear();
            ahead.stalledRunsForTests.clear();
        }
        ahead.room.notify_all();
    };
    auto mixedFrames = [&]() -> int64_t {
        std::lock_guard<std::mutex> lk(ahead.mtx);
        return (int64_t)((ahead.frames.size() - ahead.head) / devCh);
    };
    // Enough mixed to start the sound: a lead, and with `needPass` the start
    // of the next pass as well.
    auto mixReady = [&](bool needPass) -> bool {
        std::lock_guard<std::mutex> lk(ahead.mtx);
        if ((int64_t)((ahead.frames.size() - ahead.head) / devCh) < (int64_t)leadFrames) return false;
        if (!needPass) return true;
        for (const MixedRun& r : ahead.runs) if (r.passStart) return true;
        return false;
    };
    // Wait until `n` frames are mixed, for as long as the `queued` frames
    // still play less one engine period: waiting longer would run the
    // device dry, a gap of its own. Returns at once at a teardown (the mix
    // thread is leaving).
    auto awaitMixed = [&](UINT32 n, UINT32 queued) {
        const auto deadline = std::chrono::steady_clock::now()
            + std::chrono::microseconds((int64_t)queued * 1000000 / rate - enginePeriod / 10);
        std::unique_lock<std::mutex> lk(ahead.mtx);
        for (;;) {
            if (ahead.quit || !s->alive->load() || (int64_t)((ahead.frames.size() - ahead.head) / devCh) >= (int64_t)n) return;
            const auto now = std::chrono::steady_clock::now();
            // TEST ONLY: a stall from HoldOutputMixAtFadeForTests ends on
            // time even when the mix thread is not scheduled then (under a
            // CPU hog it was not, for longer than the queue): the wait hands
            // the frames on itself.
            if (!ahead.stalledForTests.empty() && now >= ahead.stalledUntil) {
                ahead.ReleaseStallForTests();
                continue;
            }
            if (now >= deadline) return;
            ahead.filled.wait_until(lk, ahead.stalledForTests.empty() ? deadline : std::min(deadline, ahead.stalledUntil));
        }
    };
    // TEST ONLY (HoldOutputMixAtFadeForTests): hold back all but `keep` of
    // the unread mixed frames, as a decode that stalled would: a mix behind
    // at a pause, by less than the `queued` frames cover. The stall is 10 ms
    // or half of what the fade may wait (awaitMixed's budget), whichever is
    // shorter. Under load the audio thread wakes late and the queue runs
    // short of its usual ~30 ms, and a fixed 10 ms stall could outlast it:
    // the fade then found nothing mixed and wrote no frames, the seam
    // failing rather than the fade (1 of 3 full 4-shard runs, 2026-10-11).
    auto holdMixForTests = [&](int64_t keep, UINT32 queued) {
        const auto budget = std::chrono::microseconds((int64_t)queued * 1000000 / rate - enginePeriod / 10);
        const auto stall = std::max(std::chrono::microseconds(0),
                                    std::min<std::chrono::microseconds>(std::chrono::milliseconds(10), budget / 2));
        std::lock_guard<std::mutex> lk(ahead.mtx);
        const int64_t unread = (int64_t)((ahead.frames.size() - ahead.head) / devCh);
        if (keep >= unread || !ahead.stalledForTests.empty()) return;
        const size_t at = ahead.head + (size_t)keep * devCh;
        ahead.stalledForTests.assign(ahead.frames.begin() + (std::ptrdiff_t)at, ahead.frames.end());
        ahead.frames.resize(at);
        const int64_t cut = ahead.readPos + keep;
        std::deque<MixedRun> kept;
        for (MixedRun r : ahead.runs) {
            if (r.pos + r.count <= cut) { kept.push_back(r); continue; }
            if (r.pos < cut) {
                kept.push_back({r.pos, r.session, cut - r.pos, r.passStart});
                r = {cut, r.session + (cut - r.pos), r.pos + r.count - cut, false};
            }
            ahead.stalledRunsForTests.push_back(r);
        }
        ahead.runs = std::move(kept);
        ahead.stalledUntil = std::chrono::steady_clock::now() + stall;
        // Parked in its idle wait, the mix thread would not see the stall
        // for up to 20 ms, and the stall would last that long.
        ahead.room.notify_all();
    };
    // TEST ONLY: the output's last mono frames (g_recordOutputFadesForTests),
    // 20 ms and a fade's worth.
    std::vector<float> recentForTests;

    // Hand up to `n` mixed frames to the device. `fadeOut` ramps them down to
    // silence (the last audio before a stop). Returns the frames written: fewer
    // than asked when the mix is behind.
    auto writeOut = [&](UINT32 n, bool fadeOut) -> UINT32 {
        BYTE* out = nullptr;
        if (tapOn && !tapAnchored) {
            // The stream's first frame plays once what is queued has played.
            UINT32 queued = 0;
            client->GetCurrentPadding(&queued);
            LARGE_INTEGER now, freq;
            QueryPerformanceCounter(&now);
            QueryPerformanceFrequency(&freq);
            tapAnchor = std::llround((double)now.QuadPart / (double)freq.QuadPart * rate) + (int64_t)queued - streamWritten;
            tapAnchored = true;
            if (streamDbg) {
                char b[200];
                snprintf(b, sizeof(b), "[video-audio] stream-anchor %s qpcUs=%lld anchor=%lld queued=%u written=%lld rate=%d\n", s->id.c_str(),
                         (long long)((double)now.QuadPart * 1e6 / (double)freq.QuadPart), (long long)tapAnchor, queued, (long long)streamWritten, rate);
                std::cerr << b;
                std::cerr.flush();
            }
        }
        {
            std::lock_guard<std::mutex> lk(ahead.mtx);
            n = (UINT32)std::min<int64_t>(n, (int64_t)((ahead.frames.size() - ahead.head) / devCh));
            if (n == 0 || FAILED(render->GetBuffer(n, &out)) || !out) return 0;
            std::memcpy(out, ahead.frames.data() + ahead.head, (size_t)n * devCh * sizeof(float));
            const int64_t from = ahead.readPos, to = from + n;
            for (const MixedRun& r : ahead.runs) {
                const int64_t a = std::max(r.pos, from), b = std::min(r.pos + r.count, to);
                if (b <= a) continue;
                runs.push_back({streamWritten + (a - from), r.session + (a - r.pos), b - a, r.passStart && a == r.pos});
                contentFrame = r.session + (b - r.pos);
            }
            while (!ahead.runs.empty() && ahead.runs.front().pos + ahead.runs.front().count <= to) ahead.runs.pop_front();
            ahead.head += (size_t)n * devCh;
            ahead.readPos = to;
        }
        ahead.room.notify_all();
        float* fout = reinterpret_cast<float*>(out);

        // The edge fades.
        for (UINT32 i = 0; i < n; i++) {
            float g = 1.0f;
            if (fadedIn < kFadeFrames) g = (float)fadedIn++ / (float)kFadeFrames;
            if (fadeOut) g *= 1.0f - (float)(i + 1) / (float)n;
            if (g != 1.0f) for (int c = 0; c < devCh; c++) fout[(size_t)i * devCh + c] *= g;
        }

        // Master playback volume (0..1), re-read per buffer so SetSessionVolume
        // takes effect within one buffer period like the per-clip #415 gains.
        const float masterVol = std::max(0.0f, std::min(1.0f, s->masterVolume.load()));

        // Apply master gain, clamp + RMS (debug verification hook).
        double sumSq = 0;
        const size_t nSamp = (size_t)n * devCh;
        for (size_t k = 0; k < nSamp; k++) {
            float v = fout[k] * masterVol;
            if (v > 1.0f) v = 1.0f; else if (v < -1.0f) v = -1.0f;
            fout[k] = v;
            sumSq += (double)v * v;
        }
        double rms = nSamp ? std::sqrt(sumSq / nSamp) : 0.0;
        s->lastMixRmsMilli.store((int)std::llround(rms * 1000.0));
        if (tapOn) WriteOutputTap(tapAnchor + streamWritten, fout, n, devCh, rate);
        if (g_recordOutputFadesForTests.load()) {
            for (UINT32 i = 0; i < n; i++) {
                float sum = 0;
                for (int c = 0; c < devCh; c++) sum += fout[(size_t)i * devCh + c];
                recentForTests.push_back(sum / (float)devCh);
            }
            const size_t keep = (size_t)(rate / 50 + kFadeFrames);
            if (recentForTests.size() > keep) recentForTests.erase(recentForTests.begin(), recentForTests.end() - (std::ptrdiff_t)keep);
        }

        render->ReleaseBuffer(n, 0);
        streamWritten += n;
        return n;
    };

    // Stop the sound without a click: fade out the content that comes next,
    // let what is queued play out, then stop. True once stopped; false while
    // the queue still plays (call again on the next wake).
    auto fadeAndStop = [&]() -> bool {
        if (!fadedOut) {
            UINT32 padding = 0;
            if (SUCCEEDED(client->GetCurrentPadding(&padding))) {
                const int held = g_outputMixHeldAtFadeForTests.load();
                if (held >= 0) holdMixForTests(held, padding);
                const bool record = g_recordOutputFadesForTests.load();
                const int64_t mixedAtFade = record ? mixedFrames() : -1;
                // The fade is always kFadeFrames long. Cut short to the frames
                // already mixed, its ramp is a step, and a step is a click (a
                // pause with 16 frames mixed ahead read 16.9x the tone's own
                // step). The mix runs half a second ahead, so it is short
                // only when it is behind (a decode stalled, a start or a
                // seek just now): the fade waits for it while the queue
                // plays.
                const UINT32 want = std::min(kFadeFrames, bufFrames - std::min(bufFrames, padding));
                awaitMixed(want, padding);
                const UINT32 wrote = writeOut(want, true);
                if (record) {
                    std::lock_guard<std::mutex> lk(s->fadeForTestsMtx);
                    s->lastFadeForTests = {true, (int)wrote, (int)kFadeFrames, rate, recentForTests,
                                           (int)mixedAtFade, (int)((int64_t)padding * 1000 / rate),
                                           s->lastFadeForTests.seq + 1};
                }
            }
            fadedOut = true;
            drainStart = std::chrono::steady_clock::now();
        }
        UINT32 padding = 0;
        if (SUCCEEDED(client->GetCurrentPadding(&padding)) && padding > 0 &&
            std::chrono::steady_clock::now() - drainStart < kDrainLimit) return false;
        if (streamDbg) {
            LARGE_INTEGER now, freq;
            QueryPerformanceCounter(&now);
            QueryPerformanceFrequency(&freq);
            char b[200];
            snprintf(b, sizeof(b), "[video-audio] stream-stop %s qpcUs=%lld written=%lld padding=%u drainMs=%lld\n", s->id.c_str(),
                     (long long)((double)now.QuadPart * 1e6 / (double)freq.QuadPart), (long long)streamWritten, padding,
                     (long long)std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - drainStart).count());
            std::cerr << b;
            std::cerr.flush();
        }
        client->Stop();
        client->Reset();
        started = false;
        fadedOut = false;
        return true;
    };

    // TEST ONLY (GetOutputStatsForTests, #776): one wake that fed a playing
    // stream. `lastFed` is the wake before it in the same steady run (none
    // after a start or during a fade), so a gap never spans a stop.
    std::chrono::steady_clock::time_point lastFed{};
    auto noteFedWake = [&](std::chrono::steady_clock::time_point woke, UINT32 padding, bool wroteBefore,
                           UINT32 asked, UINT32 wrote) {
        std::lock_guard<std::mutex> lk(s->outputStatsMtx);
        IVideoEngineTestHooks::OutputStatsForTests& st = s->outputStats;
        st.wakes++;
        st.periodUs = enginePeriod / 10;
        if (wroteBefore) {
            if (padding == 0) st.dryWakes++;
            const int64_t queuedUs = (int64_t)padding * 1000000 / rate;
            if (st.minQueuedUs < 0 || queuedUs < st.minQueuedUs) st.minQueuedUs = queuedUs;
        }
        if (wrote < asked) st.shortWrites++;
        if (lastFed != std::chrono::steady_clock::time_point{}) {
            const int64_t gapUs = std::chrono::duration_cast<std::chrono::microseconds>(woke - lastFed).count();
            st.maxGapUs = std::max(st.maxGapUs, gapUs);
            if (gapUs > 2 * st.periodUs) st.lateWakes++;
        }
        lastFed = woke;
    };

    // A stalled mix while the sound leads the clock (#1094): the device has
    // played everything mixed and the mix gives nothing more, so a clock that
    // follows the DAC stands, until the read bound names the stall (1.5 s and
    // more). After kStallHandOver of that, the clock goes on without the sound
    // (clockLeft); nothing is written until the mix has sound again, and then
    // the sound starts over at the clock and joins it, the way a play's sound
    // joins a clock that went on without it (#1099).
    const auto kStallHandOver = std::chrono::milliseconds(100);
    std::chrono::steady_clock::time_point dryFrom{};
    bool clockLeft = false;
    auto clockGoesOn = [&]() {
        {
            std::lock_guard<std::mutex> lk(s->clockMtx);
            const double now = ComputeTime(*s);
            // Re-anchored as a play whose sound wait is already spent: the
            // clock runs at once, and ComputeTime's join floor holds it from
            // stepping back when the DAC time lands again.
            s->playStartTime = now;
            s->playStartWall = std::chrono::steady_clock::now() - std::chrono::milliseconds(audioread::kSoundWaitMs);
            s->audioDacMicros.store(-1);
            s->soundJoinFloorMicros.store((int64_t)std::llround(now * 1e6));
            s->audioLive.store(true);
        }
        fprintf(stderr, "[video] %s: the sound stopped coming; the clock goes on without it, and the sound joins it again (#1094)\n",
                s->id.c_str());
        clockLeft = true;
        dryFrom = {};
    };

    AudioPass ending = AudioPass::Exit;
    while (s->alive->load()) {
        double t, duration;
        bool playing, loop;
        {
            std::lock_guard<std::mutex> lk(s->clockMtx);
            playing = s->playing;
            t = ComputeTime(*s);
            loop = s->loop;
            duration = s->duration;
        }
        const uint64_t epoch = s->seekEpoch.load();

        // A system sleep or wake since this stream opened: close it once it
        // is quiet, so the next play reads the default device afresh (#762).
        if (!started && s->outputStale.load()) {
            ending = AudioPass::Stale;
            break;
        }
        if (!started && !playing) {
            s->audioDacMicros.store(-1);
            s->lastMixRmsMilli.store(-1);
            std::this_thread::sleep_for(std::chrono::milliseconds(sleepMs));
            continue;
        }
        if (!started) {
            // Mix from the clock, and give the mix a moment to get ahead so
            // the first writes are not a trickle.
            contentFrame = (int64_t)std::llround(t * rate);
            resetMix(contentFrame);
            // Within a quarter second of the end of a looping pass, also wait
            // until the mix is into the next pass: its wrap repositions the
            // decoders (a seek and the AAC warm-up), which the half second the
            // mix normally runs ahead hides, and a lead of 40 ms does not (the
            // output ran dry ~70 ms after a resume near the end, under load).
            // The clock waits meanwhile (audioLive), so this costs only start
            // latency, and only for those resumes.
            const int64_t durFrames = (int64_t)std::llround(duration * rate);
            const bool needPass = loop && contentFrame < durFrames && durFrames - contentFrame <= rate / 4;
            const auto mixLimit = needPass ? kPassMixLimit : kFirstMixLimit;
            const auto waitStart = std::chrono::steady_clock::now();
            while (!mixReady(needPass) && s->alive->load() &&
                   std::chrono::steady_clock::now() - waitStart < mixLimit) {
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            // And for the session's first frame (#1043), so the sound starts
            // with the picture; the clock stands meanwhile (ComputeTime). The
            // hold ends by its own deadline if the frame never comes.
            while (s->alive->load() && FirstFrameHeld(*s, SteadyNowNs())) {
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            lastEpoch = epoch;
            lastFed = {};
            runs.clear();
            streamWritten = 0;
            recentForTests.clear();
            tapAnchored = false;
            fadedIn = 0;
            if (FAILED(client->Start())) {
                ending = AudioPass::Lost;
                break;
            }
            started = true;
        }

        // A pause, a seek, or large drift while steady_clock is mastering
        // stops the sound (fading it out) before anything else plays: up to
        // the lead of pre-seek audio is queued, and the padding-derived DAC
        // time would count those frames as new content (#418). Under the
        // audio-master clock the session time IS this loop's own output, so
        // the drift check is meaningless there (contentFrame - target ~=
        // the lead by construction) - seeks arrive via the epoch instead. The
        // next pass of the loop starts again from the clock, fading in.
        const bool audioMaster = s->audioDacMicros.load() >= 0;
        const int64_t targetFrame = (int64_t)std::llround(t * rate);
        if (clockLeft && playing && epoch == lastEpoch) {
            // Nothing to write until the mix has sound again; then stop the
            // (dry) stream, and the next start mixes from the clock.
            if (mixedFrames() < (int64_t)leadFrames || !fadeAndStop()) WaitForSingleObject(wake.h, waitMs);
            else clockLeft = false;
            continue;
        }
        if (!playing || epoch != lastEpoch ||
            (!audioMaster && std::llabs(contentFrame - targetFrame) > rate / 5)) {
            clockLeft = false;
            dryFrom = {};
            s->audioDacMicros.store(-1);
            lastFed = {};
            if (!fadeAndStop()) WaitForSingleObject(wake.h, waitMs);
            else if (!playing) s->lastMixRmsMilli.store(-1);
            continue;
        }

        const auto woke = std::chrono::steady_clock::now();
        UINT32 padding = 0;
        HRESULT hr = client->GetCurrentPadding(&padding);
        if (SUCCEEDED(hr) && g_outputInvalidationsForTests.load() != invalidationsAtOpen) hr = AUDCLNT_E_DEVICE_INVALIDATED;
        if (hr == AUDCLNT_E_DEVICE_INVALIDATED) {
            // The device went away (unplugged, disabled, or a sleep took it):
            // this stream is dead. AudioLoop opens the default device again.
            fprintf(stderr, "[video] audio: device invalidated; reopening the default output for %s\n", s->id.c_str());
            s->lastMixRmsMilli.store(-1);
            started = false;   // nothing to fade out on a dead stream
            ending = AudioPass::Lost;
            break;
        }
        if (FAILED(hr)) { std::this_thread::sleep_for(std::chrono::milliseconds(sleepMs)); continue; }
        // #418 audio-master clock: the DAC is currently playing the stream
        // frame written `padding` frames before this buffer (shared-mode
        // padding tracks the engine's real consumption, ~10ms granularity).
        // The runs map it to its session frame, in whichever pass it was
        // mixed. Published every wake so ComputeTime can follow the audio
        // hardware instead of steady_clock - quantized but DRIFT-FREE, which
        // is what long-clip A/V sync needs (video quantizes to frames anyway).
        const int64_t dacStream = std::max<int64_t>(0, streamWritten - (int64_t)padding);
        const bool wroteBefore = streamWritten > 0;
        const UINT32 asked = padding < leadFrames ? leadFrames - padding : 0;
        const UINT32 wrote = asked > 0 ? writeOut(asked, false) : 0;
        noteFedWake(woke, padding, wroteBefore, asked, wrote);
        if (!runs.empty()) {
            while (runs.size() > 1 && runs.front().pos + runs.front().count <= dacStream) runs.pop_front();
            const MixedRun& r = runs.front();
            const int64_t dacSession = r.session + std::min(std::max<int64_t>(0, dacStream - r.pos), r.count);
            s->audioDacMicros.store(dacSession * 1000000 / rate);
        }
        if (audioMaster && padding == 0 && wrote == 0) {
            if (dryFrom == std::chrono::steady_clock::time_point{}) dryFrom = woke;
            else if (woke - dryFrom >= kStallHandOver) clockGoesOn();
        } else {
            dryFrom = {};
        }
        WaitForSingleObject(wake.h, waitMs);
    }

    s->audioDacMicros.store(-1);
    // A session torn down mid-play (deleted, or replaced by a timeline edit)
    // stops like a pause, not with a cut.
    if (started) {
        while (!fadeAndStop()) WaitForSingleObject(wake.h, waitMs);
    }
    return ending;
}

// Hold the clock where it stands for a sound that is about to start (the
// clock waits at its anchor while audioLive is up), or hand it to
// steady_clock where it stands when no sound is coming (audioLive down).
// Paused, only the flag changes: a paused clock reads currentTime.
void ReanchorForSound(WinVideoSession* s, bool soundComing) {
    std::lock_guard<std::mutex> lk(s->clockMtx);
    if (s->playing) {
        s->playStartTime = ComputeTime(*s);
        s->playStartWall = std::chrono::steady_clock::now();
    }
    s->audioDacMicros.store(-1);
    s->soundJoinFloorMicros.store(-1);
    s->audioLive.store(soundComing);
}

}  // namespace

// The session's sound: one output pass after another on the default render
// endpoint. The device is read when a pass opens, so a sleep, a wake or a
// lost device is followed by a fresh read (#762): a stale stream closes once
// quiet and the next play opens the default device; a lost device is
// replaced at once; when no device can be opened the clock runs on
// steady_clock and the next play tries again.
void AudioLoop(WinVideoSession* s) {
    ComMtaScope com;
    const MmcssScope mmcss(SoundThread::Output);
    {
        std::lock_guard<std::mutex> lk(s->outputStatsMtx);
        s->outputStats.mmcssOutput = mmcss.On();
    }
    // No sound on the way once this returns (nothing audible, a teardown):
    // the clock runs on steady_clock again.
    struct LiveOff {
        WinVideoSession* s;
        ~LiveOff() { s->audioLive.store(false); }
    } liveOff{s};

    // Wait until the session is playing; false on teardown.
    auto waitPlaying = [s]() -> bool {
        while (s->alive->load()) {
            {
                std::lock_guard<std::mutex> lk(s->clockMtx);
                if (s->playing) return true;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        return false;
    };
    // Wait for a play after the `seen`-th; false on teardown.
    auto waitNextPlay = [s](uint64_t seen) -> bool {
        while (s->alive->load()) {
            if (s->plays.load() != seen) return true;
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        return false;
    };

    // MAGERIE_AUDIO_TRACE: stamp each output pass (each read of the default
    // device) with its QPC time, to line a sound event up against it
    // (MAGERIE_VIDEO_DEBUG also logs every Tick, which perturbs the timing).
    const bool dbg = std::getenv("MAGERIE_AUDIO_TRACE") != nullptr;
    auto stamp = [&](const char* what) {
        if (!dbg) return;
        LARGE_INTEGER now, freq;
        QueryPerformanceCounter(&now);
        QueryPerformanceFrequency(&freq);
        char b[160];
        snprintf(b, sizeof(b), "[video-audio] %s %s qpcUs=%lld\n", what, s->id.c_str(),
                 (long long)((double)now.QuadPart * 1e6 / (double)freq.QuadPart));
        std::cerr << b;
        std::cerr.flush();
    };
    static const char* kPassEnd[] = { "pass-exit", "pass-stale", "pass-lost", "pass-nodevice" };

    auto lastLost = std::chrono::steady_clock::time_point{};
    while (s->alive->load()) {
        s->outputStale.store(false);
        stamp("pass-open");
        const AudioPass pass = RunAudioPass(s);
        stamp(kPassEnd[static_cast<int>(pass)]);
        if (pass == AudioPass::Exit) return;
        if (pass == AudioPass::Lost) {
            // Replace the device at once, unless the last replacement was
            // lost too within a second: then wait for a play like NoDevice.
            const auto now = std::chrono::steady_clock::now();
            const bool again = now - lastLost < std::chrono::seconds(1);
            lastLost = now;
            if (!again) {
                ReanchorForSound(s, true);
                continue;
            }
        }
        if (pass == AudioPass::Stale) {
            if (!waitPlaying()) return;
            ReanchorForSound(s, true);
            continue;
        }
        // NoDevice (or a device lost twice in a row): no sound until the
        // next play, which tries again.
        const uint64_t plays = s->plays.load();
        ReanchorForSound(s, false);
        if (!waitNextPlay(plays)) return;
        ReanchorForSound(s, true);
    }
}

// A failed audio read (#901): logged with its step, never cached.
static IVideoEngine::AudioRead AudioReadFailed(const char* what, const char* step,
                                               const std::string& path, HRESULT hr) {
    std::cerr << "[video] " << what << ": " << step << " failed for " << path << ": hr=0x"
              << std::hex << (unsigned long)hr << std::dec << "\n";
    return std::nullopt;
}

// The file opened for a mono read at `rate`: false with the answer in `out`
// (no audio track: []; a failure: nullopt, logged).
static bool OpenAudioRead(const char* what, const std::string& path, int rate, PlacedAudioReader& in,
                          IVideoEngine::AudioRead& out) {
    const std::wstring wpath = OsWidePath(path);
    if (wpath.empty() || !FileExistsW(wpath)) {
        out = AudioReadFailed(what, "file", path, HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND));
        return false;
    }
    AudioOpenFailure why;
    if (OpenPlacedAudio(path, rate, 1, in, &why)) return true;   // mono downmix
    out = why.noAudioStream ? IVideoEngine::AudioRead(std::vector<float>{}) : AudioReadFailed(what, why.step, path, why.hr);
    return false;
}

// Decode the file's audio to a normalized peak envelope: `maxBins` floats in
// [0,1], mono max-abs per bin (#415 A3). Mirrors AppleVideoEngine's
// DecodeAudioPeaks exactly: MF SourceReader -> mono float32 PCM, bin on the fly
// using duration*rate as the estimated total sample count. Empty when no audio.
// Runs on a worker thread (its own MTA COM scope). `alive` (nullable) is the
// engine's alive flag: a teardown clears it and the decode stops at the next
// buffer, so the destructor's MFShutdown wait is short (#683).
IVideoEngine::AudioRead DecodeAudioPeaksWin(const std::string& path, int maxBins,
                                            const std::atomic<bool>* alive) {
    if (maxBins <= 0) return std::vector<float>{};
    if (maxBins > 2048) maxBins = 2048;
    ComMtaScope com;
    const int rate = 44100;
    PlacedAudioReader in;
    IVideoEngine::AudioRead unopened;
    if (!OpenAudioRead("audio peaks", path, rate, in, unopened)) return unopened;

    double durationSec = ReadDurationSecWithFallback(in.reader.Get(), OsWidePath(path));
    if (in.timing.fromItunSmpb) durationSec = in.timing.endSec;  // MF counts priming + padding
    long long totalSamples = (long long)std::llround(durationSec * rate);
    // An audio track with no duration: the scan failed, not silence.
    if (totalSamples <= 0) return AudioReadFailed("audio peaks", "duration", path, E_FAIL);

    // Samples are binned by presentation frame, so priming never shifts the
    // envelope (PlacedAudioReader).
    std::vector<float> peaks(maxBins, 0.0f);
    const double samplesPerBin = (double)totalSamples / (double)maxBins;
    std::vector<float> chunk;
    int64_t frame = 0;
    while (in.Next(chunk, frame)) {
        if (alive && !alive->load()) return std::nullopt;   // engine teardown (#683)
        for (size_t i = 0; i < chunk.size(); i++) {
            long long bin = (long long)((double)(frame + (int64_t)i) / samplesPerBin);
            if (bin < 0) bin = 0;
            if (bin >= maxBins) bin = maxBins - 1;
            float a = std::fabs(chunk[i]);
            if (a > peaks[(size_t)bin]) peaks[(size_t)bin] = a;
        }
    }
    if (FAILED(in.readError)) return AudioReadFailed("audio peaks", "read", path, in.readError);
    for (float& p : peaks) { if (p > 1.0f) p = 1.0f; }
    return peaks;
}

// Decode a WINDOW of a file's audio into `hz` samples per second over
// [startSec, startSec + durationSec): mode 0 = peak (max-abs per slice),
// mode 1 = RMS. Values in [0,1]. Empty when no audio; nullopt on failure. Runs on a
// worker thread (its own MTA COM scope). Mirrors AppleVideoEngine's
// DecodeAudioEnvelope: the windowed, rated sibling of DecodeAudioPeaksWin
// above, kept as a separate free function so the peaks path (clip-pill hot
// path, pinned by the waveform tests) is untouched. (docs/signal-design.md)
//
// The WINDOW is placed by presentation time (PlacedAudioReader: MF's per-buffer
// timestamps plus the file's priming) rather than by a running sample counter
// (Apple's way, which its AVAssetReader.timeRange makes exact):
// SetCurrentPosition lands at-or-before the request, so the pre-window samples
// it delivers have to be rejected by time, not by arrival order.
// (js/tests/signal-audio-e2e.test.tsx, "a window starts where it says it does")
// `alive` (nullable): same teardown stop as DecodeAudioPeaksWin (#683).
IVideoEngine::AudioRead DecodeAudioEnvelopeWin(const std::string& path, double startSec,
                                               double durationSec, double hz, int mode,
                                               const std::atomic<bool>* alive) {
    if (hz <= 0 || durationSec <= 0) return std::vector<float>{};
    long long binCount = (long long)std::ceil(durationSec * hz);
    if (binCount <= 0) return std::vector<float>{};
    if (binCount > IVideoEngine::kMaxEnvelopeSamples) binCount = IVideoEngine::kMaxEnvelopeSamples;
    ComMtaScope com;
    const int rate = 44100;
    PlacedAudioReader in;
    IVideoEngine::AudioRead unopened;
    if (!OpenAudioRead("audio envelope", path, rate, in, unopened)) return unopened;

    // Seek to the window start. Unlike the video path, an audio seek does not
    // need a forward-advance to a keyframe: the reader hands out audio from
    // the window start on, placed by presentation time, and the per-sample
    // time below is derived from that placement.
    const int64_t startFrame = (int64_t)std::floor(startSec * rate);
    if (startFrame > 0) in.Seek(startFrame);

    std::vector<float> acc((size_t)binCount, 0.0f);
    std::vector<double> sums((size_t)binCount, 0.0);
    std::vector<long long> counts((size_t)binCount, 0);
    const double endSec = startSec + durationSec;
    std::vector<float> chunk;
    int64_t frame = 0;
    while (in.Next(chunk, frame)) {
        if (alive && !alive->load()) return std::nullopt;   // engine teardown (#683)
        const double bufStart = (double)frame / rate;
        if (bufStart > endSec) break;   // past the window: nothing further can land in it
        for (size_t i = 0; i < chunk.size(); i++) {
            const double t = bufStart + (double)i / (double)rate;
            // std::floor, NOT a bare cast: a C cast truncates toward ZERO, so
            // every sample in the bin-width immediately BEFORE the window maps
            // to bin 0 instead of -1 and slips past the guard below. The start
            // frame is floored, so a sample just before the window does
            // arrive. Peak mode hides it - a max is unmoved by the extra quiet
            // samples - while RMS divides by counts[] and reads exactly
            // 1/sqrt(2) low in bin 0 when the leading band is silent.
            const long long bin = (long long)std::floor((t - startSec) * hz);
            if (bin < 0 || bin >= binCount) continue;
            const float v = chunk[i];
            if (mode == 1) { sums[(size_t)bin] += (double)v * (double)v; counts[(size_t)bin]++; }
            else { float a = std::fabs(v); if (a > acc[(size_t)bin]) acc[(size_t)bin] = a; }
        }
    }
    if (FAILED(in.readError)) return AudioReadFailed("audio envelope", "read", path, in.readError);   // not a cut-short envelope
    if (mode == 1) {
        for (size_t i = 0; i < acc.size(); i++) {
            acc[i] = counts[i] > 0 ? (float)std::sqrt(sums[i] / (double)counts[i]) : 0.0f;
        }
    }
    for (float& v : acc) { if (v > 1.0f) v = 1.0f; }
    return acc;
}

}  // namespace winvideo
}  // namespace magerie
