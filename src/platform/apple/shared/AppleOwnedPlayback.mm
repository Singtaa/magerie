// Owned playback sessions (#762): see AppleOwnedPlayback.h.
//
// The picture. Each session decodes its composed frames with an
// AVAssetReaderVideoCompositionOutput (the same composition, compositor and
// live services that export uses) on its own serial
// queue, a few frames ahead of its clock, and Tick shows the newest frame at
// or before the clock.
//
// The sound. An AVAssetReaderAudioMixOutput (the composition's audio mix:
// volumes, envelopes, fades) decodes float PCM on a second queue, stamped on
// the timeline like the frames, into an AVSampleBufferAudioRenderer on the
// session's AVSampleBufferRenderSynchronizer, so the clock is the sound's.
// Every start (play, resume, a seek while playing, leaving the clock
// override) flushes the renderer, reads from the start point again with a
// 5 ms ramp in on the first samples (by their own time: #762's resume click
// was a cut into the middle of a wave), and starts the clock only once sound
// is queued past it: the clock waits for the sound, never the other way.
//
// Timeline. The clock runs on across loop passes: pass k covers [k*D, (k+1)*D)
// and its frames are stamped there, so a wrap is only the next frame. A seek
// puts the clock back in pass 0. Without looping the session stops at `endAt`,
// the end of the pass it is in: D after a seek, (k+1)*D when looping is turned
// off in pass k.

#include "platform/apple/shared/AppleOwnedPlayback.h"
#include "platform/apple/shared/AppleOwnedAudioFeed.h"
#include "platform/apple/shared/AppleOwnedClockSound.h"
#include "platform/apple/shared/AppleOwnedVideoFeed.h"
#include "platform/apple/shared/AppleAudioOutput.h"
#include "platform/apple/shared/AppleVideoTrace.h"
#include "runtime/TestConfig.h"
#include "video/AudioReadLimit.h"
#include "video/IVideoEngine.h"
#include "video/LiveRetryClock.h"
#include "runtime/MainLoop.h"

#import <AVFoundation/AVFoundation.h>
#import <CoreAudio/CoreAudio.h>
#import <CoreMedia/CoreMedia.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <mutex>
#include <utility>
#include <vector>

namespace magerie {
namespace avf {

namespace {

// The sound

// The app's own output (Go). Until the app's audio IO runs on the device a
// start is heard late: the synchronizer allows for the output's latency but
// not for the IO's own start, which on a Bluetooth headset takes 200-350 ms
// warm and 350-850 ms idle (#904, macOS 26.5; under a muted tap against the
// device's output time, heard +230 ms after the clock started on the warm
// headset, +490 ms idle with the start dropped, and +9 ms on either with
// the app's own output already running); the built-in speakers take tens
// of ms. So a start first runs a silent output of the app's own on the
// device and waits for its first IO cycle, at most kOwnWaitSec, looking
// every kOwnPollSec. It runs on while the session plays and kOwnKeepSec
// after a pause, a stop or a pass's end, so a resume in that time goes at
// once and in sync (editing is play and pause); then it goes, and the
// device with it once nothing else plays (the renderer alone holds the
// output 7.4 s after a pause), so a headset is not held open.
constexpr double kOwnWaitSec = 2.0;
constexpr double kOwnPollSec = 0.004;
constexpr double kOwnKeepSec = 10.0;
constexpr double kOwnLogSec = 0.1;   // a wait this long or longer is logged
// #1043: a session that has never drawn a frame holds its play until its first
// frame lands, so a clip played as it opens starts picture and sound together:
// at most kFirstFrameHoldSec after the create, so a frame that never comes
// cannot hold the sound for good. A start waits on this and on the app's own
// output at once (WaitToGo), so a play pressed as the session opens waits at
// most kOwnWaitSec in all.
constexpr double kFirstFrameHoldSec = 2.0;

// TEST ONLY (StallSessionOpenForTests): the next session to open waits this
// long before it opens its first video reader.
std::atomic<int> g_openStallMsForTests{0};

}  // namespace

struct OwnedPlayback::Session {
    ParsedComposition comp;
    BuiltComposition built;
    double duration = 0;
    double fps = 30;
    bool hasVideo = false;
    bool hasAudio = false;
    bool loop = false;
    double endAt = 0;                 // where it stops when not looping (timeline)
    AVSampleBufferRenderSynchronizer* sync = nil;
    dispatch_queue_t queue = nil;
    std::shared_ptr<VideoFeed> feed = std::make_shared<VideoFeed>();
    SessionTexture tex;

    // The sound (hasAudio): its renderer joins `sync` when the composition
    // first has audio and stays for the session's life.
    AVSampleBufferAudioRenderer* audio = nil;
    dispatch_queue_t audioQueue = nil;
    std::shared_ptr<AudioFeed> audioFeed = std::make_shared<AudioFeed>();
    id flushObserver = nil;
    float volume = 1.0f;
    bool starting = false;            // a start waits for its sound (reads as playing)
    double startT = 0;                // timeline: where it starts
    double startHost = -1;            // host seconds it goes at, once its sound is queued
    double traceLastT = -1;           // TRACE ONLY (#1000): the last running timebase read
    uint64_t ownWait = 0;             // the start waiting for the app's own output to run (Go), by count
    uint64_t soundWait = 0;           // the start whose sound wait is bounded (BoundSoundWait), by count
    bool soundStuckLogged = false;    // the read stuck past the bound is logged (SoundFailure)
    std::shared_ptr<OwnOutput> own;   // the app's own silent output (Go)
    uint64_t ownRelease = 0;          // its release kOwnKeepSec after the sound stops, by count
    double prerollT = -1;             // timeline: paused here with its sound read ahead (Preroll)
    uint64_t prerollGen = 0;          // the audio feed generation that read it
    std::shared_ptr<bool> alive = std::make_shared<bool>(true);
    long long composeCount = 0;
    double firstFrameHoldUntil = -1;  // host seconds a play waits until for the first frame (#1043); -1 none
    double shownT = -1;               // timeline time of the frame in the texture
    uint64_t shownGen = UINT64_MAX;   // feed generation it was decoded in

    // Playback clock override (PlaybackClockOverrideMs): the clock is the
    // transport and the synchronizer stands still. `clockMode` is the mode the
    // state is anchored in, so a flip re-anchors instead of jumping.
    bool clockMode = false;
    bool clockPlaying = false;
    double clockAnchorT = 0;          // timeline
    double clockAnchorMs = 0;
    double clockLastT = 0;
    // The sound pulled for the clock (OwnedPlayback::MixClockSound).
    ClockSound clockSound;
    // Paused live-filter retry (core/video/LiveRetryClock.h).
    LiveRetryClock liveRetry;
};

namespace {

using Session = OwnedPlayback::Session;

void ClockAnchor(Session& s, double t) {
    s.clockAnchorT = t;
    s.clockAnchorMs = PlaybackClockNowMs();
}

void ReleaseOwnOutputLater(Session& s);

// The timeline position now. A session that is not looping stops at endAt.
double Now(Session& s) {
    double t;
    if (s.clockMode) {
        t = s.clockAnchorT;
        if (s.clockPlaying) t += std::max(0.0, PlaybackClockNowMs() - s.clockAnchorMs) / 1000.0;
        if (!s.loop && t >= s.endAt) {
            t = s.endAt;
            if (s.clockPlaying) { s.clockPlaying = false; ClockAnchor(s, t); }
        }
        return t;
    }
    if (s.starting) {
        // The clock stands at the start until the moment it goes.
        if (s.startHost < 0 || CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock())) < s.startHost) return s.startT;
        MAGERIE_VIDEO_STAGE("NOW go startT=%.4f tb=%.4f pastGo=%.1fms rate=%.2f", s.startT,
                            CMTimeGetSeconds(CMTimebaseGetTime(s.sync.timebase)),
                            (CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock())) - s.startHost) * 1000, s.sync.rate);
        s.starting = false;
        s.startHost = -1;
    }
    t = CMTimeGetSeconds(CMTimebaseGetTime(s.sync.timebase));
    if (!s.loop && t >= s.endAt) {
        t = s.endAt;
        if (s.sync.rate != 0) {
            [s.sync setRate:0 time:SecondsToTime(t)];
            ReleaseOwnOutputLater(s);
        }
    }
    if (VideoTraceOn()) {
        if (s.sync.rate == 0) s.traceLastT = -1;
        else {
            if (s.traceLastT >= 0 && t < s.traceLastT - 0.0005) {
                MAGERIE_VIDEO_STAGE("BACK %.4f -> %.4f startT=%.4f starting=%d", s.traceLastT, t, s.startT, s.starting ? 1 : 0);
            }
            s.traceLastT = t;
        }
    }
    return t;
}

// Playing, or starting (its sound still being queued).
bool Playing(const Session& s) { return s.clockMode ? s.clockPlaying : (s.sync.rate > 0 || s.starting); }

// Pass of timeline time t; at a non-looping session's end, the pass it ends.
// The pass timeline time t is in, and t in composition time, for a session
// of this duration, looping or ending at endAt.
int PassAt(double duration, bool loop, double endAt, double t) {
    if (duration <= 0) return 0;
    if (!loop && t >= endAt - 1e-9) return std::max(0, (int)std::llround(endAt / duration) - 1);
    return std::max(0, (int)std::floor(t / duration + 1e-9));
}

double CompAt(double duration, int pass, double t) {
    return std::max(0.0, std::min(duration, t - pass * duration));
}

int PassOf(const Session& s, double t) { return PassAt(s.duration, s.loop, s.endAt, t); }

double CompTime(const Session& s, double t) { return CompAt(s.duration, PassOf(s, t), t); }

// The frame for timeline time t has not landed yet: nothing has since the
// last seek or edit, a decoded frame due by t still waits for Tick, or the
// next frame is still decoding. Frames are the reader's, not a grid: an
// empty stretch of the timeline is one frame (at its start), so the frame
// shown is due exactly when no later one is.
bool FramePending(Session& s, double t) {
    if (!s.hasVideo) return false;
    std::lock_guard<std::mutex> lock(s.feed->mx);
    if (s.shownGen != s.feed->gen) return true;
    if (!s.feed->ring.empty()) return s.feed->ring.front().t <= t + 1e-6;
    return !s.feed->done && !s.feed->held;
}

// Tick can still change what the session shows: a decoded frame due by t
// waits in the ring, or the reader is still producing. Not FramePending: a
// restart whose frame never lands (unreadable media, a failed upload) keeps
// shownGen != gen for good, and Tick can do nothing about that, so asking for
// frames on it would hold the display link for as long as the board is open.
// Right after a Restart, done and held are false, so a
// seek or an open in flight is covered by the second arm.
bool TickHasFrameWork(Session& s, double t) {
    if (!s.hasVideo) return false;
    std::lock_guard<std::mutex> lock(s.feed->mx);
    if (!s.feed->ring.empty()) return s.feed->ring.front().t <= t + 1e-6;
    return !s.feed->done && !s.feed->held;
}

// Where a reader starts for composition time c: at c itself, so a paused
// seek shows the composite AT c, as an AVPlayer seek did (a frame-start
// floor showed a fade-in's t = 0 for a seek to 0.1, black). The end shows
// the last frame: half a frame before it.
double FrameStart(const Session& s, double c) {
    const double lastStart = std::max(0.0, s.duration - 0.5 / s.fps);
    return std::max(0.0, std::min(c, lastStart));
}

void Kick(Session& s) {
    if (!s.hasVideo) return;
    auto f = s.feed;
    uint64_t gen = 0;
    {
        std::lock_guard<std::mutex> lock(f->mx);
        if (f->busy || f->done || f->held || !f->asset || f->ring.size() >= kFramesAhead) return;
        f->busy = true;
        gen = f->gen;
    }
    dispatch_queue_t q = s.queue;
    dispatch_async(q, ^{ FillVideo(f, gen, q); });
}

// Decode from composition time c of `pass` again. `bounded` (paused): the
// frame at c and a few after it, then the feed holds until a play or the
// next restart.
void Restart(Session& s, int pass, double c, bool bounded) {
    auto f = s.feed;
    {
        std::lock_guard<std::mutex> lock(f->mx);
        f->gen++;
        f->ClearRingLocked();
        f->pass = pass;
        f->startFrom = FrameStart(s, c);
        f->frameDur = 1.0 / s.fps;
        f->bounded = bounded;
        f->boundEnd = f->startFrom + kFramesAhead * f->frameDur;
        f->held = false;
        f->nextPass = pass;
        f->nextFrom = f->startFrom;
        f->done = false;
        f->failedReads = 0;
        f->failure.clear();
        f->busy = false;
        f->loop = s.loop;
    }
    Kick(s);
}

// Recompose where the clock stands, without moving it: the frames keep its
// loop pass (a pass-0 restart in a later pass stamps every frame as due, and
// the next play runs them as fast as they decode).
void RestartAt(Session& s, double t, bool bounded) {
    Restart(s, PassOf(s, t), CompTime(s, t), bounded);
}

// A pause at timeline time t: read no further. When the frame covering t
// is in hand (shown, or decoded and waiting for Tick) the feed holds where
// its reader stands and the ring keeps what it has; otherwise a bounded
// reader composes it, so the paused picture (and the clock override's
// clockPending) always lands.
void HoldAt(Session& s, double t) {
    if (!s.hasVideo) return;
    auto f = s.feed;
    uint64_t gen = 0;
    bool inHand = false;
    {
        std::lock_guard<std::mutex> lock(f->mx);
        gen = f->gen;
        inHand = s.shownGen == f->gen && f->failure.empty()   // a feed that gave up tries again
            && (!f->ring.empty() || f->done || f->nextPass * f->duration + f->nextFrom > t + 1e-6);
        if (inHand) {
            f->bounded = true;
            f->held = true;
        }
    }
    if (!inHand) {
        RestartAt(s, t, /*bounded=*/true);
        return;
    }
    // On the queue, after any fill still running: the reader closes, and the
    // feed reads on from just past its last frame. A play before this runs
    // keeps the reader as it is.
    dispatch_async(s.queue, ^{
        {
            std::lock_guard<std::mutex> lock(f->mx);
            if (f->gen != gen || !f->held) return;
            f->pass = f->nextPass;
            f->startFrom = f->nextFrom;
        }
        CloseVideoReader(*f);
    });
}

// A play at timeline time t from a paused (bounded or held) feed: read on
// past the bound, or again from t when the feed gave up on its readers.
void Unbound(Session& s, double t) {
    bool failed = false;
    {
        std::lock_guard<std::mutex> lock(s.feed->mx);
        failed = !s.feed->failure.empty();
        if (!s.feed->bounded && !failed) return;
        s.feed->bounded = false;
        s.feed->held = false;
    }
    if (failed) RestartAt(s, t, /*bounded=*/false);
    else Kick(s);
}

// Why the picture stopped, "" while it reads: its reader failed every try
// (#1476). A seek, an edit, a play or a pause tries again.
std::string FrameFailure(Session& s) {
    if (!s.hasVideo) return "";
    std::lock_guard<std::mutex> lock(s.feed->mx);
    return s.feed->failure;
}

// Read the sound again from timeline time t, ramping in there; with
// `waitStart`, a start waits for it (StartPlayback). The flush runs on the
// audio queue, so nothing read before it can be enqueued after it.
//
// The new generation reads only once the flush has run, on the audio queue:
// enabled here at once, the renderer's request block could read and enqueue
// it before the flush (it runs on that queue too), the flush then dropped
// it, and that sound counted as landed and its ramp as used: a start went
// on an empty renderer (a silent resume) or a re-read without the ramp (a
// click). Until then the feed reads nothing (done), and a start waits.
void RestartAudio(Session& s, double t, bool waitStart) {
    if (!s.hasAudio || !s.audio) return;
    auto f = s.audioFeed;
    uint64_t gen = 0;
    {
        std::lock_guard<std::mutex> lock(f->mx);
        gen = ++f->gen;
        f->queuedTo = -1;
        f->restarting = true;
        f->done = true;
        f->startAt = waitStart ? t : -1;
        f->endAt = s.endAt;
        f->loop = s.loop;
    }
    const int pass = PassOf(s, t);
    const double from = CompTime(s, t);
    AVSampleBufferAudioRenderer* ar = s.audio;
    dispatch_queue_t q = s.audioQueue;
    dispatch_async(q, ^{
        CloseAudioReader(*f);
        [ar flush];
        {
            std::lock_guard<std::mutex> lock(f->mx);
            if (f->gen != gen) return;   // a later restart (or a stop) took over
            f->pass = pass;
            f->startFrom = from;
            f->rampAt = t;
            f->done = false;
            f->restarting = false;
        }
        ArmAudio(f, ar, q);
        PumpAudio(f, ar);
    });
}

// Read the sound again at the running clock, ramping in one output latency
// ahead of it (StartLeadSec), the way a renderer flush rejoins it
// (WatchAutoFlush). The time is the clock's when the read starts on the audio
// queue, not now: a stuck read ahead of it on the queue (#1099) would leave a
// start that is in the past by then, its ramp dropped as late and the sound
// coming in mid-wave.
void RejoinAudio(Session& s) {
    if (!s.hasAudio || !s.audio) return;
    auto f = s.audioFeed;
    uint64_t gen = 0;
    {
        std::lock_guard<std::mutex> lock(f->mx);
        gen = ++f->gen;
        f->queuedTo = -1;
        f->restarting = true;
        f->done = true;
        f->startAt = -1;
        f->endAt = s.endAt;
        f->loop = s.loop;
    }
    const double lead = StartLeadSec(s.audio.audioOutputDeviceUniqueID);
    const double duration = s.duration, endAt = s.endAt;
    const bool loop = s.loop;
    AVSampleBufferRenderSynchronizer* sync = s.sync;
    AVSampleBufferAudioRenderer* ar = s.audio;
    dispatch_queue_t q = s.audioQueue;
    dispatch_async(q, ^{
        CloseAudioReader(*f);
        [ar flush];
        const double t = CMTimeGetSeconds(CMTimebaseGetTime(sync.timebase)) + lead;
        {
            std::lock_guard<std::mutex> lock(f->mx);
            if (f->gen != gen) return;   // a later restart (or a stop) took over
            f->restarting = false;
            if (!loop && t >= endAt) return;   // past the end: nothing to read (done)
            const int pass = PassAt(duration, loop, endAt, t);
            f->pass = pass;
            f->startFrom = CompAt(duration, pass, t);
            f->rampAt = t;
            f->done = false;
        }
        ArmAudio(f, ar, q);
        PumpAudio(f, ar);
    });
}

void StopOwnOutput(Session& s) {
    if (!s.own) return;
    std::shared_ptr<OwnOutput> o = std::move(s.own);
    s.own = nullptr;
    dispatch_async(OwnOutputQueue(), ^{
        if (!o->proc) return;
        AudioDeviceStop(o->dev, o->proc);
        AudioDeviceDestroyIOProcID(o->dev, o->proc);
        o->proc = nullptr;
    });
}

// Stop the app's own output kOwnKeepSec from now, unless a start comes first.
void ReleaseOwnOutputLater(Session& s) {
    if (!s.own) return;
    Session* raw = &s;
    std::shared_ptr<bool> alive = s.alive;
    const uint64_t release = ++s.ownRelease;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kOwnKeepSec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (*alive && raw->ownRelease == release) StopOwnOutput(*raw);
    });
}

// Run the app's own silent output on dev (OwnOutput), unless it runs there;
// a release still pending is called off.
void StartOwnOutput(Session& s, AudioDeviceID dev) {
    s.ownRelease++;
    if (s.own && s.own->dev == dev) return;
    StopOwnOutput(s);
    auto o = std::make_shared<OwnOutput>();
    NoteSoundOutputOpened();
    o->dev = dev;
    s.own = o;
    dispatch_async(OwnOutputQueue(), ^{
        AudioDeviceIOProcID proc = nullptr;
        if (AudioDeviceCreateIOProcID(o->dev, SilentOutput, o.get(), &proc) != noErr || !proc) {
            o->failed = true;
            return;
        }
        if (AudioDeviceStart(o->dev, proc) != noErr) {
            AudioDeviceDestroyIOProcID(o->dev, proc);
            o->failed = true;
            return;
        }
        o->proc = proc;
    });
}

// Stop the sound where it stands: no start waits, nothing more is read.
void StopAudio(Session& s) {
    s.starting = false;
    s.startHost = -1;
    ReleaseOwnOutputLater(s);
    if (!s.audio) return;
    auto f = s.audioFeed;
    std::lock_guard<std::mutex> lock(f->mx);
    f->gen++;
    f->startAt = -1;
    f->restarting = false;   // a restart still in flight is dropped (its gen is gone)
    f->done = true;   // read nothing more until the next start
}

double HostNow() { return CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock())); }

// The clock starts at startT one output latency from now, when the start's
// first sample (the ramp) can play.
void GoNow(Session& s) {
    const CMTime hostNow = CMClockGetTime(CMClockGetHostTimeClock());
    const CMTime hostGo = CMTimeAdd(hostNow, CMTimeMakeWithSeconds(StartLeadSec(s.audio.audioOutputDeviceUniqueID), 1000000));
    s.startHost = CMTimeGetSeconds(hostGo);
    [s.sync setRate:1.0f time:SecondsToTime(s.startT) atHostTime:hostGo];
    MAGERIE_VIDEO_STAGE("GONOW startT=%.4f lead=%.1fms tbAfter=%.4f", s.startT,
                        (CMTimeGetSeconds(hostGo) - CMTimeGetSeconds(hostNow)) * 1000, CMTimeGetSeconds(CMTimebaseGetTime(s.sync.timebase)));
}

// A play waits for the session's first frame (#1043): the session has a
// picture, has drawn nothing yet, and its hold has not run out.
bool FirstFrameHeld(const Session& s) {
    return !s.clockMode && s.firstFrameHoldUntil >= 0 && s.composeCount == 0 && HostNow() < s.firstFrameHoldUntil;
}

// A waiting start goes: with sound at its output latency (GoNow), without at once.
void GoReady(Session& s) {
    if (s.hasAudio && s.audio) {
        GoNow(s);
        return;
    }
    s.starting = false;
    [s.sync setRate:1.0f time:SecondsToTime(s.startT)];
}

// Look again in kOwnPollSec: once the app's own output runs (or will not, or
// its wait runs out; `own` false: no output to wait for) and the session's
// first frame is up (or its hold has run out), the clock goes; a start that
// went, stopped or was taken over, nothing. The two waits run at once.
void WaitToGo(Session& s, uint64_t wait, double since, bool own) {
    Session* raw = &s;
    std::shared_ptr<bool> alive = s.alive;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kOwnPollSec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (!*alive || !raw->starting || raw->startHost >= 0 || raw->ownWait != wait) return;
        const double waited = HostNow() - since;
        const bool ran = own && raw->own && raw->own->running.load(std::memory_order_acquire);
        const bool failed = own && (!raw->own || raw->own->failed.load());
        if ((own && !ran && !failed && waited < kOwnWaitSec) || FirstFrameHeld(*raw)) {
            WaitToGo(*raw, wait, since, own);
            return;
        }
        if (own && !ran) {
            fprintf(stderr, "[video] owned: the sound output %s; the clock goes without it\n",
                    failed ? "would not start" : "did not run in 2 s");
        } else if (own && waited >= kOwnLogSec) {
            fprintf(stderr, "[video] owned: the sound output ran %.0f ms after the play\n", waited * 1000);
        }
        if (!raw->clockMode && raw->firstFrameHoldUntil >= 0 && raw->composeCount == 0) {
            fprintf(stderr, "[video] owned: the first frame did not come in %.0f s; the clock goes without it\n",
                    kFirstFrameHoldSec);
            raw->firstFrameHoldUntil = -1;
        }
        GoReady(*raw);
    });
}

// A waiting start goes once the app's own output runs on the device
// (OwnOutput, #904) and the session's first frame is up (#1043): the clock
// stands at the start until then.
void Go(Session& s) {
    const AudioDeviceID dev = OutputDevice(s.audio.audioOutputDeviceUniqueID);
    if (dev) StartOwnOutput(s, dev);
    const bool ownRuns = !dev || s.own->running.load(std::memory_order_acquire);
    MAGERIE_VIDEO_STAGE("GO ownRuns=%d held=%d", ownRuns ? 1 : 0, FirstFrameHeld(s) ? 1 : 0);
    if (ownRuns && !FirstFrameHeld(s)) {
        GoNow(s);
        return;
    }
    WaitToGo(s, ++s.ownWait, HostNow(), /*own=*/!ownRuns);
}

// A start waits for its sound audioread::kSoundWaitMs at most (#1099): past
// it the clock goes without the sound (still after the first frame, #1043),
// and the sound rejoins at the clock (RejoinAudio) once its read returns. A
// sound that landed is Go's to start, with its own bounded waits. Two things
// it does as Go does (#1000): it starts the app's own output (without it the
// device stopped after the play, and the next resume waited 300-700 ms for it
// to start again), and the clock goes one output latency from now (GoNow).
// The renderer may already hold sound from the start (a loop's next pass
// still opening past the wait, its own pass queued), which plays one output
// latency from now whatever the clock says: a clock set going at once was
// pulled back to it by the synchronizer, 180 ms behind, 20 ms later.
void BoundSoundWait(Session& s, uint64_t wait, double delaySec) {
    Session* raw = &s;
    std::shared_ptr<bool> alive = s.alive;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delaySec * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (!*alive || raw->soundWait != wait || !raw->starting || raw->startHost >= 0 || raw->clockMode) return;
        {
            std::lock_guard<std::mutex> lock(raw->audioFeed->mx);
            if (raw->audioFeed->startAt < 0) return;   // landed (onReady, Go)
        }
        if (FirstFrameHeld(*raw)) {
            BoundSoundWait(*raw, wait, kOwnPollSec);
            return;
        }
        fprintf(stderr, "[video] owned: the sound did not start in %d ms; the clock goes, and the sound joins it\n",
                audioread::kSoundWaitMs);
        MAGERIE_VIDEO_STAGE("BOUND startT=%.4f tbBefore=%.4f", raw->startT, CMTimeGetSeconds(CMTimebaseGetTime(raw->sync.timebase)));
        if (const AudioDeviceID dev = OutputDevice(raw->audio.audioOutputDeviceUniqueID)) StartOwnOutput(*raw, dev);
        GoNow(*raw);
        RejoinAudio(*raw);
    });
}

// Why the session's sound is not playing, "" while it can: a read stuck past
// audioread::LimitMs() (#1099). The sound joins if the read returns, so this
// reads the read in progress each time; it is logged once a read.
std::string SoundFailure(Session& s) {
    if (!s.hasAudio || !s.audio) return "";
    double since = -1;
    {
        std::lock_guard<std::mutex> lock(s.audioFeed->mx);
        since = s.audioFeed->readSince;
    }
    const int limitMs = audioread::LimitMs();
    if (since < 0 || HostNow() - since <= limitMs / 1000.0) {
        if (since < 0) s.soundStuckLogged = false;
        return "";
    }
    std::string why = audioread::StallMessage(limitMs);
    if (!s.soundStuckLogged) {
        s.soundStuckLogged = true;
        fprintf(stderr, "[video] owned: %s; the picture plays on, and the sound joins if the read returns (#1099)\n", why.c_str());
    }
    return why;
}

// Paused at timeline time t: read the sound ahead from t, ramping in there,
// so a play from t only waits for the output (StartPlayback). Reading it at
// the play instead (open a reader, decode, fill) cost ~50 ms a press.
void Preroll(Session& s, double t) {
    s.prerollT = -1;
    if (!s.hasAudio || !s.audio || s.clockMode) return;
    RestartAudio(s, t, /*waitStart=*/false);
    s.prerollT = t;
    std::lock_guard<std::mutex> lock(s.audioFeed->mx);
    s.prerollGen = s.audioFeed->gen;
}

// Play from timeline time t: without sound at once, or once the session's
// first frame is up (#1043); with sound, once it is queued past t (the clock
// waits for the sound, and in Go for the first frame).
void StartPlayback(Session& s, double t) {
    if (!s.hasAudio || !s.audio) {
        if (!FirstFrameHeld(s)) {
            [s.sync setRate:1.0f time:SecondsToTime(t)];
            return;
        }
        [s.sync setRate:0 time:SecondsToTime(t)];
        s.starting = true;
        s.startT = t;
        s.startHost = -1;
        WaitToGo(s, ++s.ownWait, HostNow(), /*own=*/false);
        return;
    }
    // A --test run outside test.sh's muted tap plays nothing (TestConfig.h).
    const bool silenced = TestAudioSilenced();
    s.audio.muted = silenced;
    if (silenced) NoteSilencedAudioStart();
    [s.sync setRate:0 time:SecondsToTime(t)];
    s.starting = true;
    s.startT = t;
    s.startHost = -1;
    BoundSoundWait(s, ++s.soundWait, audioread::kSoundWaitMs / 1000.0);
    // Read ahead while paused here, and enough of it: go now. The paused
    // clock reads back up to ~0.1 ms off the time it was stopped at, so a
    // read-ahead within 1 ms counts, and the clock starts at ITS time: the
    // sound and the clock start together (a frame moves by under 1 ms).
    bool ready = false;    // this read-ahead is the feed's current one
    bool landed = false;   // and the renderer holds it past the start
    if (s.prerollT >= 0 && std::abs(s.prerollT - t) < 1e-3) {
        std::lock_guard<std::mutex> lock(s.audioFeed->mx);
        ready = s.audioFeed->gen == s.prerollGen;
        landed = ready && s.audioFeed->queuedGen == s.prerollGen && s.audioFeed->queuedTo > s.prerollT;
    }
    if (ready) {
        s.startT = s.prerollT;
        [s.sync setRate:0 time:SecondsToTime(s.startT)];
    }
    s.prerollT = -1;
    MAGERIE_VIDEO_STAGE("PLAY t=%.4f preroll=%.4f ready=%d landed=%d sufficient=%d", t, s.startT, ready ? 1 : 0, landed ? 1 : 0,
                        s.audio.hasSufficientMediaDataForReliablePlaybackStart ? 1 : 0);
    if (landed && s.audio.hasSufficientMediaDataForReliablePlaybackStart) {
        Go(s);
        return;
    }
    if (ready) {
        // Read ahead, not yet landed or not enough: the pump says when
        // (onReady). It runs after any flush still queued, so it sees the
        // read-ahead's own sound.
        auto f = s.audioFeed;
        { std::lock_guard<std::mutex> lock(f->mx); f->startAt = s.startT; }
        AVSampleBufferAudioRenderer* ar = s.audio;
        dispatch_async(s.audioQueue, ^{ PumpAudio(f, ar); });
        return;
    }
    RestartAudio(s, t, /*waitStart=*/true);
}

// Put the clock at composition time c in pass 0, keeping the play state.
void Place(Session& s, double c) {
    c = std::max(0.0, std::min(c, s.duration));
    // A seek back is a replay: it clears the live-serve cooldowns; a forward
    // one keeps them (#455 hysteresis, #456).
    if (s.hasVideo && s.built.videoComposition && c < CompTime(s, Now(s)) - 1e-4) {
        ClearLiveCooldowns(s.built.videoComposition);
    }
    s.endAt = s.loop ? kNever : s.duration;
    const bool playing = !s.clockMode && Playing(s);
    if (s.clockMode) ClockAnchor(s, c);
    else {
        StopAudio(s);
        [s.sync setRate:0 time:SecondsToTime(c)];
    }
    // Bounded only when nothing plays: in clock mode `playing` is false (the
    // synchronizer stays stopped) while the clock itself may run.
    Restart(s, 0, c, /*bounded=*/!(playing || (s.clockMode && s.clockPlaying)));
    if (playing) StartPlayback(s, c);
    else Preroll(s, c);
}

void Install(Session& s, const ParsedComposition& comp) {
    s.comp = comp;
    InvalidateLiveRequests(s.built.videoComposition);   // #768: the old composition is going
    s.built = BuildComposition(comp);
    s.duration = comp.duration;
    s.fps = comp.fps > 0 ? comp.fps : 30.0;
    s.hasVideo = s.built.videoComposition != nil;
    if (s.hasVideo) {
        ShareLiveDegradeState(s.built.videoComposition);
        AttachLiveRetrySignal(s.built.videoComposition);
        LiveFailedRefs::Get().Clear(&s);
        s.liveRetry = LiveRetryClock{};   // a new composition counts its misses from 0
    }
    s.hasAudio = [s.built.composition tracksWithMediaType:AVMediaTypeAudio].count > 0;
    {
        auto f = s.feed;
        std::lock_guard<std::mutex> lock(f->mx);
        f->asset = s.built.composition;
        f->videoComposition = s.built.videoComposition;
        f->duration = s.duration;
    }
    // A headless Magerie opens no output (TestConfig.h, SoundOutputAllowed):
    // with no renderer, the session plays as one with no sound does.
    if (s.hasAudio && !s.audio && SoundOutputAllowed()) {
        NoteSoundOutputOpened();
        s.audio = [[AVSampleBufferAudioRenderer alloc] init];
        s.audio.volume = s.volume;
        s.audio.muted = TestAudioSilenced();
        s.audioQueue = dispatch_queue_create("com.magerie.video.owned.audio", DISPATCH_QUEUE_SERIAL);
        [s.sync addRenderer:s.audio];
    }
    {
        auto f = s.audioFeed;
        std::lock_guard<std::mutex> lock(f->mx);
        f->gen++;   // a reader of the old composition reads no more
        f->restarting = false;
        f->done = true;   // until the next start (RestartAudio)
        f->asset = s.hasAudio ? s.built.composition : nil;
        f->audioMix = s.built.audioMix;
        f->duration = s.duration;
    }
    if (s.audio && !s.hasAudio) {
        AVSampleBufferAudioRenderer* ar = s.audio;
        auto f = s.audioFeed;
        dispatch_async(s.audioQueue, ^{ CloseAudioReader(*f); [ar flush]; });
    }
}

// Move the session between clock modes at its current position.
void SyncClockMode(Session& s) {
    const bool active = PlaybackClockActive();
    if (active == s.clockMode) return;
    if (active) {
        const double t = Now(s);
        const bool playing = Playing(s);
        StopAudio(s);   // the clock override plays no sound
        [s.sync setRate:0 time:SecondsToTime(t)];
        s.clockMode = true;
        s.clockPlaying = playing;
        ClockAnchor(s, t);
        return;
    }
    s.clockMode = false;
    const bool playing = s.clockPlaying;
    s.clockPlaying = false;
    [s.sync setRate:0 time:SecondsToTime(s.clockLastT)];
    if (playing) StartPlayback(s, s.clockLastT);
    else Preroll(s, s.clockLastT);
}

// The renderer flushed itself (an output device or format change): read the
// sound again while the clock runs on, ramping in one output latency ahead
// of the clock (StartLeadSec). From the flush time itself the samples were
// already late, the renderer dropped them, the ramp among them, and the
// sound came back mid-wave (229x at a device switch, 91x at a rate change).
void WatchAutoFlush(Session& s) {
    if (!s.audio || s.flushObserver) return;
    Session* raw = &s;
    std::shared_ptr<bool> alive = s.alive;
    s.flushObserver = [[NSNotificationCenter defaultCenter]
        addObserverForName:AVSampleBufferAudioRendererWasFlushedAutomaticallyNotification
                    object:s.audio
                     queue:[NSOperationQueue mainQueue]
                usingBlock:^(NSNotification* note) {
                    if (!*alive || raw->clockMode) return;
                    MAGERIE_VIDEO_STAGE("AUTOFLUSH starting=%d startHost=%d rate=%.2f", raw->starting ? 1 : 0, raw->startHost >= 0 ? 1 : 0, raw->sync.rate);
                    if (raw->starting && raw->startHost < 0) {
                        // A start still waiting for its sound, or for its
                        // output to run (Go): read it again.
                        RestartAudio(*raw, raw->startT, /*waitStart=*/true);
                        return;
                    }
                    if (raw->sync.rate == 0) {
                        // Paused with its sound read ahead: read it ahead again.
                        if (raw->prerollT >= 0) Preroll(*raw, raw->prerollT);
                        return;
                    }
                    const double t = Now(*raw) + StartLeadSec(raw->audio.audioOutputDeviceUniqueID);
                    fprintf(stderr, "[video] owned: the sound output flushed; reading again from %.3f\n", t);
                    RestartAudio(*raw, t, /*waitStart=*/false);
                }];
}

}  // namespace

OwnedPlayback::OwnedPlayback(const VideoGpu& gpu) : _gpu(gpu) {}

OwnedPlayback::~OwnedPlayback() {
    std::vector<std::string> ids;
    for (auto& [id, s] : _sessions) ids.push_back(id);
    for (const std::string& id : ids) Destroy(id);
}

OwnedPlayback::Session* OwnedPlayback::Find(const std::string& id) {
    auto it = _sessions.find(id);
    return it == _sessions.end() ? nullptr : it->second.get();
}

bool OwnedPlayback::Create(const std::string& id, const ParsedComposition& comp) {
    @autoreleasepool {
        auto s = std::make_unique<Session>();
        s->sync = [[AVSampleBufferRenderSynchronizer alloc] init];
        s->queue = dispatch_queue_create("com.magerie.video.owned", DISPATCH_QUEUE_SERIAL);
        Session* raw = s.get();
        std::shared_ptr<bool> alive = s->alive;
        // The feed holds this block, so the block holds the feed weakly: a
        // copy of the shared_ptr made a cycle, and every session with sound
        // kept its feed, composition and reader for good (#1336).
        std::weak_ptr<AudioFeed> weakFeed = s->audioFeed;
        s->audioFeed->onReady = ^(uint64_t gen) {
            // The sound is queued past the start: the clock goes.
            if (!*alive || !raw->starting || raw->startHost >= 0) return;
            std::shared_ptr<AudioFeed> af = weakFeed.lock();
            if (!af) return;
            { std::lock_guard<std::mutex> lock(af->mx); if (af->gen != gen) return; }
            MAGERIE_VIDEO_STAGE("READY gen=%llu", (unsigned long long)gen);
            Go(*raw);
        };
        s->feed->openStallMsForTests = g_openStallMsForTests.exchange(0);
        Install(*s, comp);
        // A play waits for the first frame (#1043), when there is a picture.
        if (s->hasVideo) s->firstFrameHoldUntil = HostNow() + kFirstFrameHoldSec;
        EnsureSessionTexture(_gpu, s->tex, comp.width, comp.height);
        s->clockMode = PlaybackClockActive();
        // The opening frame: decode from 0, paused.
        Place(*s, 0.0);
        WatchAutoFlush(*s);
        _sessions.emplace(id, std::move(s));
        return true;
    }
}

bool OwnedPlayback::SetDescriptor(const std::string& id, const ParsedComposition& comp) {
    Session* s = Find(id);
    if (!s) return false;
    @autoreleasepool {
        SyncClockMode(*s);
        const double keep = CompTime(*s, Now(*s));
        Install(*s, comp);
        // A first-frame hold (#1043) keeps its deadline; none once a frame is
        // drawn, or with no picture now.
        if (!s->hasVideo || s->composeCount > 0) s->firstFrameHoldUntil = -1;
        EnsureSessionTexture(_gpu, s->tex, comp.width, comp.height);
        // Hold position across timeline edits (clamped to the new length).
        Place(*s, std::min(keep, s->duration));
        WatchAutoFlush(*s);   // the composition may have its first sound
        return true;
    }
}

void OwnedPlayback::Destroy(const std::string& id) {
    auto it = _sessions.find(id);
    if (it == _sessions.end()) return;
    Session& s = *it->second;
    *s.alive = false;
    LiveFailedRefs::Get().Clear(&s);
    InvalidateLiveRequests(s.built.videoComposition);   // #768
    StopAudio(s);
    CloseClockSound(s.clockSound);
    StopOwnOutput(s);   // now, not after kOwnKeepSec: the session is going
    [s.sync setRate:0];
    if (s.flushObserver) [[NSNotificationCenter defaultCenter] removeObserver:s.flushObserver];
    s.flushObserver = nil;
    if (s.audio) {
        AVSampleBufferAudioRenderer* ar = s.audio;
        auto af = s.audioFeed;
        dispatch_async(s.audioQueue, ^{
            CloseAudioReader(*af);
            [ar stopRequestingMediaData];
            [ar flush];
        });
        [s.sync removeRenderer:ar atTime:kCMTimeInvalid completionHandler:nil];
    }
    auto f = s.feed;
    {
        std::lock_guard<std::mutex> lock(f->mx);
        f->gen++;
        f->ClearRingLocked();
        f->done = true;
    }
    dispatch_async(s.queue, ^{ CloseVideoReader(*f); });
    ReleaseSessionTexture(_gpu, s.tex);
    _sessions.erase(it);
}

void OwnedPlayback::Play(const std::string& id) {
    Session* s = Find(id);
    if (!s) return;
    ResetPausedLiveRetry(s->liveRetry, s->built.videoComposition, s);
    SyncClockMode(*s);
    const double t = Now(*s);
    // At the end of a non-looping pass it stays put.
    if (!s->loop && t >= s->endAt - 1e-6) return;
    if (s->clockMode) {
        if (s->clockPlaying) return;
        s->clockPlaying = true;
        ClockAnchor(*s, t);
        Unbound(*s, t);
        return;
    }
    if (Playing(*s)) return;
    StartPlayback(*s, t);
    Unbound(*s, t);
}

void OwnedPlayback::Pause(const std::string& id) {
    Session* s = Find(id);
    if (!s) return;
    SyncClockMode(*s);
    const double t = Now(*s);
    if (s->clockMode) {
        if (!s->clockPlaying) return;
        s->clockPlaying = false;
        ClockAnchor(*s, t);
        HoldAt(*s, t);
        return;
    }
    StopAudio(*s);
    [s->sync setRate:0 time:SecondsToTime(t)];
    HoldAt(*s, t);
    Preroll(*s, t);
}

void OwnedPlayback::SetLooping(const std::string& id, bool loop) {
    Session* s = Find(id);
    if (!s || s->loop == loop) return;
    SyncClockMode(*s);
    const double t = Now(*s);
    s->loop = loop;
    // Off: it plays to the end of the pass it is in. On: it plays on.
    s->endAt = loop ? kNever : (PassOf(*s, t) + 1) * s->duration;
    auto f = s->feed;
    {
        std::lock_guard<std::mutex> lock(f->mx);
        f->loop = loop;
        if (loop && f->done && f->failure.empty()) {
            // The last pass was read out: read the next one.
            f->done = false;
            f->pass = f->pass + 1;
            f->startFrom = 0;
        }
    }
    Kick(*s);
    if (s->audio) {
        auto af = s->audioFeed;
        {
            std::lock_guard<std::mutex> lock(af->mx);
            af->loop = loop;
            af->endAt = s->endAt;
            if (loop && af->done && !af->restarting) {
                af->done = false;
                af->pass = af->pass + 1;
                af->startFrom = 0;
            }
        }
        AVSampleBufferAudioRenderer* ar = s->audio;
        dispatch_queue_t q = s->audioQueue;
        const double endAt = s->endAt;
        dispatch_async(q, ^{
            // Off: the next pass's sound already queued never plays.
            if (!loop) [ar flushFromSourceTime:SecondsToTime(endAt) completionHandler:^(BOOL) {}];
            ArmAudio(af, ar, q);
        });
    }
}

void OwnedPlayback::Seek(const std::string& id, double timeSec) {
    Session* s = Find(id);
    if (!s) return;
    ResetPausedLiveRetry(s->liveRetry, s->built.videoComposition, s);
    SyncClockMode(*s);
    Place(*s, timeSec);
}

void OwnedPlayback::SeekAndPlay(const std::string& id, double timeSec) {
    Session* s = Find(id);
    if (!s) return;
    ResetPausedLiveRetry(s->liveRetry, s->built.videoComposition, s);
    SyncClockMode(*s);
    Place(*s, timeSec);
    Play(id);
}

void OwnedPlayback::SetVolume(const std::string& id, float volume01) {
    Session* s = Find(id);
    if (!s) return;
    s->volume = std::max(0.0f, std::min(1.0f, volume01));
    if (s->audio) s->audio.volume = s->volume;
}

VideoSessionStatus OwnedPlayback::GetStatus(const std::string& id) {
    VideoSessionStatus st;
    Session* s = Find(id);
    if (!s) return st;
    SyncClockMode(*s);
    const double t = Now(*s);
    st.ok = true;
    st.time = CompTime(*s, t);
    st.playing = Playing(*s);
    st.duration = s->duration;
    st.width = s->tex.w;
    st.height = s->tex.h;
    st.textureId = s->tex.id;
    st.composeCount = s->composeCount;
    st.clockPending = s->clockMode && FramePending(*s, t);
    st.soundFailure = SoundFailure(*s);
    st.frameFailure = FrameFailure(*s);
    st.reading = TickHasFrameWork(*s, t);
    return st;
}

void OwnedPlayback::PauseAll() {
    for (auto& [id, sp] : _sessions) Pause(id);
}

void OwnedPlayback::RecomposeLive() {
    for (auto& [id, sp] : _sessions) {
        Session& s = *sp;
        SyncClockMode(s);
        if (!s.hasVideo || s.clockMode || Playing(s)) continue;
        bool live = false;
        for (const ParsedTrack& track : s.comp.tracks) {
            for (const ParsedClip& clip : track.clips) {
                if (!clip.liveFilter.empty() || !clip.transitionGraphRef.empty()) { live = true; break; }
            }
            if (live) break;
        }
        if (!live) continue;
        // As a seek to where it stands: a fresh ask, not a parked cooldown.
        ResetPausedLiveRetry(s.liveRetry, s.built.videoComposition, &s);
        ClearLiveCooldowns(s.built.videoComposition);
        RestartAt(s, Now(s), /*bounded=*/true);
    }
}

bool OwnedPlayback::AnyClockPending() {
    for (auto& [id, sp] : _sessions) {
        Session& s = *sp;
        SyncClockMode(s);
        if (s.clockMode && FramePending(s, Now(s))) return true;
    }
    return false;
}

// Opening: no frame decoded since the reader last (re)started. Every gen
// bump restarts it (an open, a seek, an edit), and a new reader costs far
// more than a frame.
std::vector<IVideoEngine::ClockPendingSession> OwnedPlayback::ClockPendingSessions() {
    std::vector<IVideoEngine::ClockPendingSession> out;
    for (auto& [id, sp] : _sessions) {
        Session& s = *sp;
        SyncClockMode(s);
        if (!s.clockMode || !FramePending(s, Now(s))) continue;
        std::lock_guard<std::mutex> lock(s.feed->mx);
        out.push_back({id, s.feed->decodedGen != s.feed->gen, s.feed->decoded});
    }
    return out;
}

// A session sounds from where its clock anchor stands (a Play this span
// starts it there) until its end, when it does not loop; its sound past the
// composition's end is the next pass. A Pause in the span (anchored, not
// playing) leaves the span silent: a step's length at most.
void OwnedPlayback::MixClockSound(double fromMs, int rate, int frames, float* outStereo) {
    if (frames <= 0 || rate <= 0 || !outStereo) return;
    for (auto& [id, sp] : _sessions) {
        Session& s = *sp;
        SyncClockMode(s);
        if (!s.clockMode || !s.clockPlaying || !s.hasAudio || s.duration <= 0) continue;
        const double startMs = std::max(fromMs, s.clockAnchorMs);
        const int skip = (int)std::llround((startMs - fromMs) * rate / 1000.0);
        if (skip >= frames) continue;
        const double t0 = s.clockAnchorT + (startMs - s.clockAnchorMs) / 1000.0;
        int n = frames - skip;
        if (!s.loop) n = std::min(n, (int)std::floor((s.endAt - t0) * rate + 1e-6));
        if (n <= 0) continue;
        avf::MixClockSound(s.clockSound, s.built.composition, s.built.audioMix, s.duration, true, CompTime(s, t0), rate, n,
                           s.volume, outStereo + (size_t)skip * 2);
    }
}

bool OwnedPlayback::ClockDiagForTests(const std::string& id, IVideoEngineTestHooks::ClockDiagForTests& out) {
    Session* s = Find(id);
    if (!s) return false;
    const double t = Now(*s);
    out = {{"clockT", t}, {"clockMode", s->clockMode ? 1.0 : 0.0}, {"pending", s->clockMode && FramePending(*s, t) ? 1.0 : 0.0},
           {"shownT", s->shownT}, {"composeCount", (double)s->composeCount}, {"hasVideo", s->hasVideo ? 1.0 : 0.0}};
    if (s->hasAudio && s->audio) {
        // The sound plays: this generation's sound is queued past the clock.
        std::lock_guard<std::mutex> lock(s->audioFeed->mx);
        const bool drives = !s->starting && s->audioFeed->queuedGen == s->audioFeed->gen && s->audioFeed->queuedTo > t;
        out.push_back({"soundDrives", drives ? 1.0 : 0.0});
        // The app's own output runs on the device (#904): a start then only
        // waits for the sound, not for the device to start (#1000).
        out.push_back({"ownRuns", s->own && s->own->running.load(std::memory_order_acquire) ? 1.0 : 0.0});
    }
    if (!s->hasVideo) return true;
    VideoFeed& f = *s->feed;
    std::lock_guard<std::mutex> lock(f.mx);
    out.push_back({"shownThisGen", s->shownGen == f.gen ? 1.0 : 0.0});
    out.push_back({"gen", (double)f.gen});
    out.push_back({"decoded", (double)f.decoded});
    out.push_back({"decodedThisGen", f.decodedGen == f.gen ? 1.0 : 0.0});
    out.push_back({"queued", (double)f.ring.size()});
    out.push_back({"queuedFirstT", f.ring.empty() ? -1.0 : f.ring.front().t});
    out.push_back({"queuedLastT", f.ring.empty() ? -1.0 : f.ring.back().t});
    out.push_back({"readFrom", f.startFrom});
    out.push_back({"pass", (double)f.pass});
    out.push_back({"busy", f.busy ? 1.0 : 0.0});
    out.push_back({"done", f.done ? 1.0 : 0.0});
    out.push_back({"held", f.held ? 1.0 : 0.0});
    out.push_back({"readersOpened", (double)f.readersOpened});
    return true;
}

void OwnedPlayback::StallSessionOpenForTests(int ms) {
    g_openStallMsForTests.store(std::max(0, ms));
}

void OwnedPlayback::FailSessionReadsForTests(int n) {
    FailVideoReadsForTests(n);
}

int OwnedPlayback::LiveAudioFeedsForTests() {
    return g_liveAudioFeedsForTests.load();
}

bool OwnedPlayback::WantsTick() {
    const bool clockActive = PlaybackClockActive();
    for (auto& [id, sp] : _sessions) {
        Session& s = *sp;
        if (s.clockMode != clockActive) return true;   // SyncClockMode has a flip to make
        if (Playing(s)) return true;
        if (!s.hasVideo) continue;
        // Paused, Now() has no side effects (they need a running clock).
        if (TickHasFrameWork(s, Now(s))) return true;
        if (!s.clockMode && s.liveRetry.Pending(LiveMissGen(s.built.videoComposition), true)) return true;
    }
    return false;
}

bool OwnedPlayback::Tick() {
    if (_sessions.empty()) return false;
    bool updated = false;
    @autoreleasepool {
        for (auto& [id, sp] : _sessions) {
            Session& s = *sp;
            SyncClockMode(s);
            const double t = Now(s);
            if (s.clockMode) s.clockLastT = t;
            if (!s.hasVideo) continue;
            // Paused live-filter retry (core/video/LiveRetryClock.h): the
            // frames decoded since the last miss missed their live budget, so
            // drop the cooldowns and decode from where it stands again. Never
            // on the playback clock: a Restart holds clockPending, which the
            // recorder waits on.
            if (StepPausedLiveRetry(s.liveRetry, s.built.videoComposition, !s.clockMode && !Playing(s),
                                    CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock())), &s)
                    == LiveRetryClock::Step::Retry) {
                RestartAt(s, t, /*bounded=*/true);
            }
            // The newest decoded frame at or before the clock.
            CVPixelBufferRef pick = nullptr;
            double pickT = -1;
            uint64_t pickGen = 0;
            {
                std::lock_guard<std::mutex> lock(s.feed->mx);
                pickGen = s.feed->gen;
                auto& ring = s.feed->ring;
                while (!ring.empty() && ring.front().t <= t + 1e-6) {
                    if (pick) CVPixelBufferRelease(pick);
                    pick = ring.front().pb;
                    pickT = ring.front().t;
                    ring.pop_front();
                }
                if (VideoTraceOn() && (Playing(s) || (s.clockMode && s.clockPlaying))) {
                    if (pick) MAGERIE_VIDEO_STAGE("S t=%.4f shown=%.4f depth=%zu busy=%d", t, pickT, ring.size(), (int)s.feed->busy);
                    else MAGERIE_VIDEO_STAGE("E t=%.4f next=%.4f depth=%zu busy=%d held=%d done=%d", t, ring.empty() ? -1.0 : ring.front().t, ring.size(), (int)s.feed->busy, (int)s.feed->held, (int)s.feed->done);
                }
            }
            if (pick) {
                // #646 audit switch: never upload a composed frame.
                if (!NeverComposeForAudit() && UploadPixelBuffer(_gpu, pick, s.tex)) {
                    s.composeCount++;
                    s.shownT = pickT;
                    s.shownGen = pickGen;
                    updated = true;
                }
                CVPixelBufferRelease(pick);
            }
            Kick(s);
        }
    }
    if (updated && _gpu.texCache) CVMetalTextureCacheFlush(_gpu.texCache, 0);
    return updated;
}

}  // namespace avf
}  // namespace magerie
