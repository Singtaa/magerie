#pragma once

// The sound of an owned playback session (#762, AppleOwnedPlayback.h): an
// AVAssetReaderAudioMixOutput reading the composition's audio mix as float
// PCM on the session's audio queue, stamped on the timeline, ramped in at a
// start, into the session's AVSampleBufferAudioRenderer. The session owns
// one AudioFeed; the main thread sets its fields under `mx` and the audio
// queue reads them.

#import <AVFoundation/AVFoundation.h>

#include <atomic>
#include <cstdint>
#include <limits>
#include <memory>
#include <mutex>

namespace magerie {
namespace avf {

constexpr double kNever = std::numeric_limits<double>::infinity();

// TEST ONLY (#1336, OwnedPlayback::LiveAudioFeedsForTests): feeds alive,
// process-wide. A session's feed goes with the session.
inline std::atomic<int> g_liveAudioFeedsForTests{0};

struct AudioFeed {
    AudioFeed() { g_liveAudioFeedsForTests++; }
    ~AudioFeed() { g_liveAudioFeedsForTests--; }

    std::mutex mx;
    uint64_t gen = 0;                        // bumped by every restart
    bool done = false;                       // the last pass is read out (not looping)
    bool loop = false;
    int pass = 0;                            // pass the next reader reads
    double startFrom = 0;                    // composition time the next reader starts at
    double rampAt = -1;                      // timeline: silent before, ramps in from here
    double startAt = -1;                     // timeline: a start waits for sound queued past here
    double endAt = kNever;                   // timeline: no sound from here (not looping)
    // How far the renderer holds sound of generation queuedGen (timeline).
    // Proof a read-ahead landed: the renderer's own "enough data" may still
    // count sound from before its flush (the flush runs on the audio queue).
    uint64_t queuedGen = 0;
    double queuedTo = -1;
    // A restart is in flight: reading waits for its flush (RestartAudio).
    bool restarting = false;
    AVMutableComposition* asset = nil;
    AVAudioMix* audioMix = nil;
    double duration = 0;
    void (^onReady)(uint64_t gen) = nil;     // run on main: a waiting start can go
    // Host seconds the read in progress started, -1 between reads (#1099): a
    // read past audioread::LimitMs() is a stuck decoder, and the session
    // says so (soundFailure). Its sound joins whenever the read returns.
    double readSince = -1;

    // Queue only.
    AVAssetReader* reader = nil;
    AVAssetReaderAudioMixOutput* output = nil;
    uint64_t readerGen = 0;
    int readerPass = 0;
    bool requesting = false;                 // the renderer's request block is armed
};

// Close the feed's reader. Audio queue.
void CloseAudioReader(AudioFeed& f);
// Enqueue while the renderer takes more, and let a waiting start go once the
// sound is queued past it (or there is no more). Audio queue.
void PumpAudio(const std::shared_ptr<AudioFeed>& f, AVSampleBufferAudioRenderer* ar);
// Ask the renderer for more on `q` (once), then pump. Audio queue.
void ArmAudio(const std::shared_ptr<AudioFeed>& f, AVSampleBufferAudioRenderer* ar, dispatch_queue_t q);

}  // namespace avf
}  // namespace magerie
