#pragma once

// A playback session's sound, pulled for the playback clock (Headless H3,
// docs/design/record-mode.md). Under the clock override a session plays no
// sound of its own (AppleOwnedPlayback.mm, SyncClockMode); a headless export
// asks, each step, for the stretch of sound the clock moved through
// (IVideoEngine::MixClockSound). Each session keeps one reader of its
// composition's audio mix (the clips' volumes, envelopes and fades), carried
// from step to step and opened again on a jump, a wrap or a new composition
// (a clip's volume changed). Main thread.

#import <AVFoundation/AVFoundation.h>

#include <vector>

namespace magerie {
namespace avf {

struct ClockSound {
    AVAssetReader* reader = nil;
    AVAssetReaderAudioMixOutput* output = nil;
    AVAsset* asset = nil;       // what the reader reads: another one opens it again
    AVAudioMix* mix = nil;
    int rate = 0;
    double readSec = 0;         // composition time of the next sample the reader gives
    double expectSec = -1;      // composition time the next ask continues from; -1: none
    std::vector<float> held;    // decoded, not yet mixed (stereo frames), from expectSec
};

void CloseClockSound(ClockSound& cs);

// Adds `frames` stereo frames at `rate` of `asset`'s sound through `mix`,
// from composition time `fromSec`, times `gain`, into `out`. At the end of
// the composition (`duration`) it wraps to 0 when `loop`; otherwise what is
// left is silence (nothing added).
void MixClockSound(ClockSound& cs, AVAsset* asset, AVAudioMix* mix, double duration, bool loop, double fromSec,
                   int rate, int frames, float gain, float* out);

}  // namespace avf
}  // namespace magerie
