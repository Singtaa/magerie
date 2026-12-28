#include "platform/apple/shared/AppleAudioOutput.h"

#include <cstring>

namespace magerie {
namespace avf {

namespace {

// AVSampleBufferAudioRenderer's own pipeline latency, beyond the device's:
// a sample due sooner than this after a start is dropped as late. No API
// reports it, and the synchronizer does not cover it (its
// delaysRateChangeUntilHasSufficientMediaData waits for data, not for the
// pipeline). Measured (#762, macOS 26.5, golden path step 1b, resume click
// against the tone's own step; the AVPlayer path it replaced read 4-31x):
// with the clock started this far past Core Audio's whole device latency (27 ms on the
// built-in speakers at 48 kHz, 30 ms on a Bluetooth headset at 16 kHz),
// 0 ms clicked 9-231x on both, 60 ms clicked on about half the resumes,
// 90 ms on none (1.0-1.9x). The same on both devices: it is the renderer,
// not the device. Golden step 1b's click check fails if it grows past this.
constexpr double kRendererPipelineSec = 0.09;
constexpr double kStartMarginSec = 0.01;

}  // namespace

dispatch_queue_t OwnOutputQueue() {
    static dispatch_queue_t q = dispatch_queue_create("com.magerie.video.owned.output", DISPATCH_QUEUE_SERIAL);
    return q;
}

OSStatus SilentOutput(AudioObjectID, const AudioTimeStamp*, const AudioBufferList*, const AudioTimeStamp*,
                      AudioBufferList* out, const AudioTimeStamp*, void* client) {
    for (UInt32 i = 0; out && i < out->mNumberBuffers; i++) {
        if (out->mBuffers[i].mData) memset(out->mBuffers[i].mData, 0, out->mBuffers[i].mDataByteSize);
    }
    static_cast<OwnOutput*>(client)->running.store(true, std::memory_order_release);
    return noErr;
}

AudioDeviceID OutputDevice(NSString* deviceUID) {
    AudioDeviceID dev = 0;
    UInt32 size = sizeof dev;
    if (deviceUID) {
        CFStringRef uid = (__bridge CFStringRef)deviceUID;
        AudioObjectPropertyAddress t = {kAudioHardwarePropertyTranslateUIDToDevice, kAudioObjectPropertyScopeGlobal,
                                        kAudioObjectPropertyElementMain};
        if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &t, sizeof uid, &uid, &size, &dev) != noErr) dev = 0;
        return dev;
    }
    AudioObjectPropertyAddress a = {kAudioHardwarePropertyDefaultOutputDevice, kAudioObjectPropertyScopeGlobal,
                                    kAudioObjectPropertyElementMain};
    if (AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, nullptr, &size, &dev) != noErr) dev = 0;
    return dev;
}

double StartLeadSec(NSString* deviceUID) {
    constexpr double kFallback = 0.03;   // no device to ask: a typical device latency
    const AudioDeviceID dev = OutputDevice(deviceUID);
    if (!dev) return kFallback + kRendererPipelineSec + kStartMarginSec;
    auto u32 = [](AudioObjectID obj, AudioObjectPropertySelector sel, AudioObjectPropertyScope scope) -> UInt32 {
        AudioObjectPropertyAddress p = {sel, scope, kAudioObjectPropertyElementMain};
        UInt32 v = 0, n = sizeof v;
        return AudioObjectGetPropertyData(obj, &p, 0, nullptr, &n, &v) == noErr ? v : 0;
    };
    Float64 rate = 0;
    AudioObjectPropertyAddress r = {kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal,
                                    kAudioObjectPropertyElementMain};
    UInt32 size = sizeof rate;
    if (AudioObjectGetPropertyData(dev, &r, 0, nullptr, &size, &rate) != noErr || rate <= 0) {
        return kFallback + kRendererPipelineSec + kStartMarginSec;
    }
    UInt32 frames = u32(dev, kAudioDevicePropertyLatency, kAudioObjectPropertyScopeOutput)
                  + u32(dev, kAudioDevicePropertySafetyOffset, kAudioObjectPropertyScopeOutput)
                  + u32(dev, kAudioDevicePropertyBufferFrameSize, kAudioObjectPropertyScopeOutput);
    AudioObjectPropertyAddress sa = {kAudioDevicePropertyStreams, kAudioObjectPropertyScopeOutput,
                                     kAudioObjectPropertyElementMain};
    AudioStreamID streams[8];
    size = sizeof streams;
    if (AudioObjectGetPropertyData(dev, &sa, 0, nullptr, &size, streams) == noErr && size >= sizeof(AudioStreamID)) {
        frames += u32(streams[0], kAudioStreamPropertyLatency, kAudioObjectPropertyScopeGlobal);
    }
    return frames / rate + kRendererPipelineSec + kStartMarginSec;
}

}  // namespace avf
}  // namespace magerie
