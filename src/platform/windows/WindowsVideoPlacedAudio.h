#pragma once

// The video engine's sound, read by presentation time (PlacedAudioReader), and
// its reads bounded (BoundedAudioReads). Every sound the engine reads by time
// goes through here. Part of WindowsVideoInternal.h, which includes it.

#include "platform/windows/Mp4TrackTiming.h"
#include "video/EditListStamps.h"

#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>
#include <propvarutil.h>
#include <wrl/client.h>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <memory>
#include <optional>
#include <string>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace magerie {
namespace winvideo {

// A track's first stamp that fits nothing its edit list says (#1536): one line
// per file and track, and its stamps stay as they are.
void LogUnknownStamps(const std::string& path, const char* track, double firstStampSec, const editlist::Edits& edits);

// TEST ONLY (#1094): seeks a clip's own reader made into its file's last
// 100 ms (IVideoEngineTestHooks::JoinHeadStatsForTests::clipTailSeeks).
extern std::atomic<int64_t> g_clipTailSeeksForTests;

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
};

// Decoded float audio placed by PRESENTATION time, from a CreateFloatAudioReader
// reader. Media Foundation stamps every decoded buffer, and the stamps, not
// the arrival order, say where it belongs: after an open or a seek the first
// buffer is the AAC decoder's warm-up, stamped at the seek point and then
// overlapped by the real audio, whose stamp is earlier (that overlap is also
// how MF applies an edit list's priming skip on Windows 11; Windows 10 stamps
// it the wrong way, #1536, LearnStamps). Reading in arrival order
// played the warm-up as ~23 ms of silence at every start, seek and loop wrap,
// and an iTunSMPB file's priming (which MF ignores) as ~48 ms more. This
// reader holds one buffer back so a later, overlapping one can cut it,
// applies the file's Mp4AudioTiming (start offset, end before the padding),
// and hands out non-overlapping chunks at presentation frames.
struct PlacedAudioReader {
    ComPtr<IMFSourceReader> reader;
    std::string path;   // for the log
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
        // Not read from yet: the first piece is still the file's first.
        if (!stalled && !stampsLearned) {
            int64_t pos = 0;
            ReadBuffer(incoming, pos);
            stampsLearned = true;
        }
        if (stalled) { Restart(frame); return; }
        double sec = (double)frame / rate + timing.startOffsetSec - kSeekPrerollSec;
        // With a delay AND a skip Media Foundation lands one delay too far, on
        // Windows 10 and 11 (#1536).
        if (timing.edits.skipSec > 0) sec -= timing.edits.emptySec;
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

    // Another reader of the same file has learned it already.
    void ShareStamps(const PlacedAudioReader& other) {
        if (!other.stampsLearned) return;
        stampOffsetSec = other.stampOffsetSec;
        soundStart = other.soundStart;
        stampsLearned = true;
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
    bool stampsLearned = false;
    // What comes off every stamp. Not part of a seek's target: Windows 10 seeks
    // by where a piece lies in the file, so with it added the read would land
    // too late to warm the decoder up.
    double stampOffsetSec = 0.0;
    int64_t soundStart = 0;

    // The file's very first stamp says what Media Foundation did with the edit
    // list (video/EditListStamps.h). One that fits nothing changes nothing.
    void LearnStamps(double firstStampSec) {
        stampsLearned = true;
        const std::optional<double> off = editlist::StampOffsetSec(firstStampSec, timing.edits);
        if (!off) LogUnknownStamps(path, "sound", firstStampSec, timing.edits);
        stampOffsetSec = off.value_or(0.0);
        // Moved, a file's lead-in reaches into the delay before its sound.
        soundStart = stampOffsetSec > 0 ? (int64_t)std::llround(timing.edits.emptySec * rate) : 0;
        floorFrame = std::max(floorFrame, soundStart);
    }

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
        floorFrame = std::max(frame, soundStart);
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
            if (!stampsLearned) LearnStamps((double)ts / 1e7);
            pos = (int64_t)std::llround(((double)ts / 1e7 - timing.startOffsetSec - stampOffsetSec) * rate);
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

}  // namespace winvideo
}  // namespace magerie
