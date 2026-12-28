#pragma once

// The picture of an owned playback session (#762, AppleOwnedPlayback.h): an
// AVAssetReaderVideoCompositionOutput reading the composition's composed
// frames on the session's queue, stamped on the timeline, a few ahead of the
// clock. The session owns one VideoFeed; the main thread restarts, bounds and
// holds it under `mx` and takes its frames, and the queue fills it.

#import <AVFoundation/AVFoundation.h>

#include <cstddef>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>

namespace magerie {
namespace avf {

// Decoded frames held ahead of the clock: enough to ride over opening the
// next pass's reader at a wrap, few enough to keep memory to a handful of
// frames at any raster.
constexpr size_t kFramesAhead = 4;

// The picture side of a session. Fields under `mx` are shared between the
// main thread and the session's queue; the reader fields are the queue's.
struct VideoFeed {
    struct Frame {
        double t;                            // timeline seconds (pass offset included)
        CVPixelBufferRef pb;                 // +1
    };

    std::mutex mx;
    std::deque<Frame> ring;                  // ascending t, all ahead of the shown frame
    uint64_t gen = 0;                        // bumped by every restart
    uint64_t decoded = 0;                    // frames pushed since the session opened
    uint64_t decodedGen = UINT64_MAX;        // the gen of the last frame pushed
    bool busy = false;                       // a fill is queued or running
    bool done = false;                       // the last pass is read out (not looping)
    bool loop = false;
    int pass = 0;                            // pass the next reader reads
    double startFrom = 0;                    // composition time the next reader starts at
    // Paused: a reader stops at boundEnd (composition time of `pass`), and
    // then the feed is `held`: it reads nothing, not the next pass either,
    // until a play unbounds it or a seek restarts it. The ring bounds what we
    // pull, not what a reader composes: AVAssetReaderVideoCompositionOutput
    // composes ahead through its whole timeRange on its own, and a paused
    // session's reader ran through the rest of the clip, a live request per
    // frame (#762).
    bool bounded = false;
    double boundEnd = 0;
    bool held = false;
    // Where the reader stands: just past the last frame pushed, so a held
    // feed reads on from there (no frame composed twice).
    int nextPass = 0;
    double nextFrom = 0;
    double frameDur = 1.0 / 30;
    // Readers that failed since the last frame, and why the feed gave up on
    // them ("" while it reads). A restart clears both.
    int failedReads = 0;
    std::string failure;
    uint64_t readersOpened = 0;              // tries to open one, since the session opened
    AVMutableComposition* asset = nil;
    AVVideoComposition* videoComposition = nil;
    double duration = 0;

    // Queue only.
    int openStallMsForTests = 0;             // TEST ONLY: the first open waits this long (#1043)
    AVAssetReader* reader = nil;
    AVAssetReaderVideoCompositionOutput* output = nil;
    uint64_t readerGen = 0;
    int readerPass = 0;
    double readerTo = 0;                     // composition time the reader stops at

    void ClearRingLocked() {
        for (Frame& f : ring) CVPixelBufferRelease(f.pb);
        ring.clear();
    }
    ~VideoFeed() { ClearRingLocked(); }
};

// Close the feed's reader. Session queue.
void CloseVideoReader(VideoFeed& f);
// Decode until kFramesAhead frames wait, the last pass is read out, the
// feed is held, its reader failed every try (#1476), or it is restarted (a
// newer `gen`). Session queue.
void FillVideo(const std::shared_ptr<VideoFeed>& f, uint64_t gen, dispatch_queue_t queue);
// TEST ONLY (#1476, OwnedPlayback::FailSessionReadsForTests).
void FailVideoReadsForTests(int n);

}  // namespace avf
}  // namespace magerie
