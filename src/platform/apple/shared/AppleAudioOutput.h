// The output device a playback session plays on (#762, #904): the device a
// UID names, how far ahead of it a start goes, and the app's own silent
// output on it (OwnedPlayback runs one so a start is heard on time). Private
// to the Apple video engine.
#pragma once

#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>

#include <atomic>

namespace magerie {
namespace avf {

// The app's own silent output on a device: an IOProc writing zeros, made,
// started and stopped on OwnOutputQueue() (AudioDeviceStart waits for the
// device: 200-850 ms on a Bluetooth headset). `running` once its first IO
// cycle ran; `failed` if Core Audio would not run it.
struct OwnOutput {
    AudioDeviceID dev = 0;
    AudioDeviceIOProcID proc = nullptr;   // on the queue only
    std::atomic<bool> running{false};
    std::atomic<bool> failed{false};
};

dispatch_queue_t OwnOutputQueue();

// OwnOutput's IOProc; `client` is the OwnOutput.
OSStatus SilentOutput(AudioObjectID, const AudioTimeStamp*, const AudioBufferList*, const AudioTimeStamp*,
                      AudioBufferList* out, const AudioTimeStamp*, void* client);

// The renderer's output device: its UID's, or the default output (nil); 0
// when Core Audio has none.
AudioDeviceID OutputDevice(NSString* deviceUID);

// How far ahead a start goes (host time): the output's whole latency, so
// the first sample of the start, the ramp, plays exactly then. Too soon and
// the late samples are dropped and the sound starts mid-wave (the #762
// click); started at once, the clock also ran ahead of the sound and the
// synchronizer pulled it back ~50 ms (video-resume-clock). Read for the
// renderer's device at every start: the output can change between them.
double StartLeadSec(NSString* deviceUID);

}  // namespace avf
}  // namespace magerie
