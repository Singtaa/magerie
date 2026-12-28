// The picture of an owned playback session: see AppleOwnedVideoFeed.h.

#include "platform/apple/shared/AppleOwnedVideoFeed.h"
#include "platform/apple/shared/AppleVideoInternal.h"
#include "platform/apple/shared/AppleVideoTrace.h"
#include "runtime/MainLoop.h"

#import <CoreMedia/CoreMedia.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <thread>

namespace magerie {
namespace avf {

namespace {

// A reader that fails (AVAssetReaderStatusFailed, or one that will not open)
// is made again where it stood: kReadTries in all without a frame between
// them, the waits before the second and the third in kReadRetryMs. Then the
// feed gives up and says why (#1476).
constexpr int kReadTries = 3;
constexpr int kReadRetryMs[kReadTries - 1] = {100, 400};

// TEST ONLY (FailSessionReadsForTests): how many reads to fail, < 0 every one.
std::atomic<int> g_failReadsForTests{0};

// One of them, for the feed's read of `gen`. A read a restart or a closed
// session left behind takes none: its answer is dropped.
bool TakeReadFailureForTests(VideoFeed& f, uint64_t gen) {
    int n = g_failReadsForTests.load();
    if (n == 0) return false;
    std::lock_guard<std::mutex> lock(f.mx);
    if (f.gen != gen) return false;
    while (n > 0 && !g_failReadsForTests.compare_exchange_weak(n, n - 1)) {}
    return n != 0;
}

std::string ErrorText(NSError* err) {
    const char* s = err.localizedDescription.UTF8String;
    return s ? s : "unknown";
}

enum class Opened { Yes, Empty, Failed };   // Empty: no time in the range

// Open a reader of `asset`'s composed frames from `fromSec` to `toSec`.
// Failed: `why` says what the system said.
Opened OpenReader(VideoFeed& f, double fromSec, double toSec, std::string& why) {
    if (f.openStallMsForTests > 0) {
        std::this_thread::sleep_for(std::chrono::milliseconds(f.openStallMsForTests));
        f.openStallMsForTests = 0;
    }
    const CMTime from = SecondsToTime(fromSec);
    const CMTime end = SecondsToTime(std::min(toSec, f.duration));
    if (CMTimeCompare(from, end) >= 0) return Opened::Empty;
    NSError* err = nil;
    AVAssetReader* reader = [AVAssetReader assetReaderWithAsset:f.asset error:&err];
    if (!reader) {
        why = "reader init failed: " + ErrorText(err);
        return Opened::Failed;
    }
    reader.timeRange = CMTimeRangeFromTimeToTime(from, end);
    NSArray<AVAssetTrack*>* tracks = [f.asset tracksWithMediaType:AVMediaTypeVideo];
    AVAssetReaderVideoCompositionOutput* out =
        [AVAssetReaderVideoCompositionOutput assetReaderVideoCompositionOutputWithVideoTracks:tracks
            videoSettings:@{
                (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
                (id)kCVPixelBufferMetalCompatibilityKey: @YES,
            }];
    out.videoComposition = f.videoComposition;
    out.alwaysCopiesSampleData = NO;
    if (![reader canAddOutput:out]) {
        why = "reader cannot add the composition output";
        return Opened::Failed;
    }
    [reader addOutput:out];
    if (![reader startReading]) {
        why = "startReading failed: " + ErrorText(reader.error);
        return Opened::Failed;
    }
    f.reader = reader;
    f.output = out;
    f.readerTo = CMTimeGetSeconds(end);
    return Opened::Yes;
}

// The reader has read pass `pass` out: go on to the next pass when looping,
// else the feed is done. False when the fill stops (it has cleared busy).
bool EndOfPassLocked(VideoFeed& f, int pass) {
    if (f.loop) {
        f.pass = pass + 1;
        f.startFrom = 0;
        // A wrap replays the composition: no live-serve cooldown from the
        // last pass holds over (#456).
        if (f.videoComposition) ClearLiveCooldowns(f.videoComposition);
        return true;
    }
    f.done = true;
    f.busy = false;
    return false;
}

// The reader failed (already closed) with the feed standing at `from`: the
// ms to wait before it is made again there, or -1 when the fill stops (it has
// cleared busy). A failed reader answers as one that read its range out does,
// with no sample; taken for that, the frame asked for never came and nothing
// asked again (#1476).
int ReaderFailedLocked(VideoFeed& f, uint64_t gen, double from, const std::string& why) {
    f.startFrom = from;
    if (f.held) { f.busy = false; return -1; }   // paused since: a play reads on from here
    f.failedReads++;
    fprintf(stderr, "[video] owned: %s, at %.3f s, try %d of %d\n", why.c_str(), from, f.failedReads, kReadTries);
    if (f.failedReads < kReadTries) return kReadRetryMs[f.failedReads - 1];
    f.failedReads = 0;
    f.busy = false;
    if (f.bounded && f.decodedGen == gen) {
        // Paused with its frame in hand: only the read ahead failed, and a
        // play tries again.
        f.held = true;
        return -1;
    }
    f.done = true;
    char at[32];
    snprintf(at, sizeof(at), "%.2f", from);
    f.failure = std::string("the video frame at ") + at + " s could not be read: " + why;
    return -1;
}

// Fill again after `ms`, still busy: a restart in the meantime takes over (a
// newer gen), and its queue keeps running.
void FillLater(const std::shared_ptr<VideoFeed>& f, uint64_t gen, dispatch_queue_t queue, int ms) {
    std::shared_ptr<VideoFeed> feed = f;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)ms * (int64_t)NSEC_PER_MSEC), queue, ^{ FillVideo(feed, gen, queue); });
}

}  // namespace

void CloseVideoReader(VideoFeed& f) {
    if (f.reader) [f.reader cancelReading];
    f.reader = nil;
    f.output = nil;
}

void FillVideo(const std::shared_ptr<VideoFeed>& f, uint64_t gen, dispatch_queue_t queue) {
    @autoreleasepool {
        for (;;) {
            double from = 0, duration = 0, to = 0;
            int pass = 0;
            {
                std::lock_guard<std::mutex> lock(f->mx);
                if (f->gen != gen) return;   // a restart took over (it set busy)
                if (f->ring.size() >= kFramesAhead || f->done || f->held || !f->asset) { f->busy = false; return; }
                from = f->startFrom;
                pass = f->pass;
                duration = f->duration;
                to = f->bounded ? std::min(f->boundEnd, duration) : duration;
                // A bound or a hold that ended exactly at the pass end.
                if (from >= duration - 1e-9) {
                    if (!EndOfPassLocked(*f, pass)) return;
                    continue;
                }
            }
            if (!f->reader || f->readerGen != gen || f->readerPass != pass) {
                CloseVideoReader(*f);
                std::string why;
                const Opened opened = OpenReader(*f, from, to, why);
                int retryMs = -1;
                {
                    std::lock_guard<std::mutex> lock(f->mx);
                    f->readersOpened++;
                    if (opened != Opened::Yes) {
                        if (f->gen != gen) return;
                        if (opened == Opened::Empty) { f->done = true; f->busy = false; return; }
                        retryMs = ReaderFailedLocked(*f, gen, from, why);
                    }
                }
                if (opened == Opened::Failed) {
                    if (retryMs >= 0) FillLater(f, gen, queue, retryMs);
                    else mainloop::Wake();   // the session says so (FrameFailure)
                    return;
                }
                f->readerGen = gen;
                f->readerPass = pass;
            }
            const double readAt = VideoTraceOn() ? VideoTraceNowMs() : 0;
            CMSampleBufferRef sb = [f->output copyNextSampleBuffer];
            const double readMs = VideoTraceOn() ? VideoTraceNowMs() - readAt : 0;
            std::string why;
            if (sb && TakeReadFailureForTests(*f, gen)) {
                CFRelease(sb);
                sb = nullptr;
                why = "reading failed: a test made it fail";
            }
            if (!sb) {
                MAGERIE_VIDEO_STAGE("RE read=%.1fms qos=0x%x", readMs, VideoTraceQos());
                if (f->reader.status == AVAssetReaderStatusFailed) why = "reading failed: " + ErrorText(f->reader.error);
                const double endedAt = f->readerTo;
                CloseVideoReader(*f);
                std::unique_lock<std::mutex> lock(f->mx);
                if (f->gen != gen) return;
                // Just past the last frame this reader gave, or its start.
                const double standsAt = f->nextPass == pass ? std::max(from, f->nextFrom) : from;
                // One that failed past its last frame has nothing left to read.
                if (!why.empty() && standsAt < endedAt - 1e-6) {
                    const int retryMs = ReaderFailedLocked(*f, gen, standsAt, why);
                    lock.unlock();
                    if (retryMs >= 0) FillLater(f, gen, queue, retryMs);
                    else mainloop::Wake();
                    return;
                }
                // A bounded reader stops short of the pass end, or at it.
                // Still paused: hold there. Played since: read on.
                if (endedAt < duration - 1e-9 || f->bounded) {
                    f->startFrom = endedAt;
                    if (f->bounded) {
                        f->held = true;
                        f->busy = false;
                        return;
                    }
                    continue;
                }
                if (!EndOfPassLocked(*f, pass)) return;
                continue;
            }
            const double pts = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sb));
            const CMTime d = CMSampleBufferGetDuration(sb);
            const double dur = CMTIME_IS_NUMERIC(d) && CMTimeGetSeconds(d) > 0 ? CMTimeGetSeconds(d) : 0;
            CVPixelBufferRef pb = CMSampleBufferGetImageBuffer(sb);
            if (pb) CVPixelBufferRetain(pb);
            CFRelease(sb);
            if (!pb) continue;
            {
                std::lock_guard<std::mutex> lock(f->mx);
                if (f->gen != gen) { CVPixelBufferRelease(pb); return; }
                f->ring.push_back({pass * duration + pts, pb});
                f->decoded++;
                f->decodedGen = gen;
                f->failedReads = 0;
                MAGERIE_VIDEO_STAGE("R pts=%.4f pass=%d read=%.1fms qos=0x%x depth=%zu", pts, pass, readMs, VideoTraceQos(), f->ring.size());
                f->nextPass = pass;
                f->nextFrom = pts + (dur > 0 ? dur : f->frameDur);
            }
            // A frame landed (visible now the lock is released): Tick
            // uploads it, so wake the loop; a paused session asks for no
            // frames until TickHasFrameWork says so.
            mainloop::Wake();
        }
    }
}

void FailVideoReadsForTests(int n) {
    g_failReadsForTests.store(n);
}

}  // namespace avf
}  // namespace magerie
