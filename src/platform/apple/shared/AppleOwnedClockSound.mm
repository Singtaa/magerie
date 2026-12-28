// A playback session's sound pulled for the playback clock: see
// AppleOwnedClockSound.h.

#include "platform/apple/shared/AppleOwnedClockSound.h"
#include "platform/apple/shared/AppleVideoInternal.h"

#import <CoreMedia/CoreMedia.h>

#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {
namespace avf {

namespace {

bool OpenAt(ClockSound& cs, AVAsset* asset, AVAudioMix* mix, double duration, int rate, double fromSec) {
    CloseClockSound(cs);
    cs.asset = asset;
    cs.mix = mix;
    cs.rate = rate;
    cs.readSec = fromSec;
    if (!asset || fromSec >= duration) return false;
    NSError* err = nil;
    AVAssetReader* reader = [AVAssetReader assetReaderWithAsset:asset error:&err];
    if (!reader) {
        fprintf(stderr, "[video] clock sound: reader init failed: %s\n", err.localizedDescription.UTF8String ?: "unknown");
        return false;
    }
    reader.timeRange = CMTimeRangeFromTimeToTime(SecondsToTime(fromSec), SecondsToTime(duration));
    NSArray<AVAssetTrack*>* tracks = [asset tracksWithMediaType:AVMediaTypeAudio];
    if (tracks.count == 0) return false;
    // The export's rate and stereo: the mix output converts.
    AVAssetReaderAudioMixOutput* out = [AVAssetReaderAudioMixOutput assetReaderAudioMixOutputWithAudioTracks:tracks
        audioSettings:@{
            AVFormatIDKey: @(kAudioFormatLinearPCM),
            AVSampleRateKey: @(rate),
            AVNumberOfChannelsKey: @2,
            AVLinearPCMBitDepthKey: @32,
            AVLinearPCMIsFloatKey: @YES,
            AVLinearPCMIsNonInterleaved: @NO,
            AVLinearPCMIsBigEndianKey: @NO,
        }];
    out.audioMix = mix;
    out.alwaysCopiesSampleData = NO;
    if (![reader canAddOutput:out]) return false;
    [reader addOutput:out];
    if (![reader startReading]) {
        fprintf(stderr, "[video] clock sound: startReading failed: %s\n", reader.error.localizedDescription.UTF8String ?: "unknown");
        return false;
    }
    cs.reader = reader;
    cs.output = out;
    return true;
}

// Reads the next buffer onto `held`, placed at readSec: a buffer that starts
// earlier loses its head, one that starts later is joined by silence. False
// when the reader has nothing more.
bool ReadMore(ClockSound& cs) {
    if (!cs.reader || cs.reader.status != AVAssetReaderStatusReading) return false;
    CMSampleBufferRef sb = [cs.output copyNextSampleBuffer];
    if (!sb) return false;
    const CMItemCount n = CMSampleBufferGetNumSamples(sb);
    const double at = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sb));
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sb);
    const size_t bytes = block ? CMBlockBufferGetDataLength(block) : 0;
    const size_t frameBytes = 2 * sizeof(float);
    if (n > 0 && bytes >= static_cast<size_t>(n) * frameBytes) {
        std::vector<float> pcm(static_cast<size_t>(n) * 2);
        if (CMBlockBufferCopyDataBytes(block, 0, static_cast<size_t>(n) * frameBytes, pcm.data()) == kCMBlockBufferNoErr) {
            const long long offset = std::llround((at - cs.readSec) * cs.rate);
            if (offset > 0) cs.held.insert(cs.held.end(), static_cast<size_t>(offset) * 2, 0.0f);
            const size_t skip = offset < 0 ? std::min(static_cast<size_t>(-offset), static_cast<size_t>(n)) : 0;
            cs.held.insert(cs.held.end(), pcm.begin() + static_cast<long>(skip) * 2, pcm.end());
            cs.readSec = at + static_cast<double>(n) / cs.rate;
        }
    }
    CFRelease(sb);
    return true;
}

}  // namespace

void CloseClockSound(ClockSound& cs) {
    if (cs.reader && cs.reader.status == AVAssetReaderStatusReading) [cs.reader cancelReading];
    cs.reader = nil;
    cs.output = nil;
    cs.asset = nil;
    cs.mix = nil;
    cs.expectSec = -1;
    cs.held.clear();
}

void MixClockSound(ClockSound& cs, AVAsset* asset, AVAudioMix* mix, double duration, bool loop, double fromSec,
                   int rate, int frames, float gain, float* out) {
    if (frames <= 0 || !asset || duration <= 0 || rate <= 0) return;
    // Where the last ask left off, through the same composition and mix, or
    // a reader opened here.
    const bool continues = cs.reader && cs.asset == asset && cs.mix == mix && cs.rate == rate && cs.expectSec >= 0 &&
                           std::fabs(cs.expectSec - fromSec) <= 1.5 / rate;
    if (!continues) {
        OpenAt(cs, asset, mix, duration, rate, fromSec);
    }
    int filled = 0;
    bool fresh = !continues;  // nothing read since the reader opened
    while (filled < frames) {
        size_t have = cs.held.size() / 2;
        while (have < static_cast<size_t>(frames - filled) && ReadMore(cs)) have = cs.held.size() / 2;
        const int take = static_cast<int>(std::min(have, static_cast<size_t>(frames - filled)));
        for (int i = 0; i < take * 2; i++) out[filled * 2 + i] += cs.held[static_cast<size_t>(i)] * gain;
        cs.held.erase(cs.held.begin(), cs.held.begin() + take * 2);
        filled += take;
        if (take > 0) fresh = false;
        if (filled >= frames) break;
        // Read out: the composition's end. A loop goes on from its start,
        // unless a reader just opened gave nothing (it never will).
        if (!loop || fresh) break;
        if (!OpenAt(cs, asset, mix, duration, rate, 0)) break;
        fresh = true;
    }
    // The next ask carries on from the first sample not mixed yet.
    cs.expectSec = cs.readSec - static_cast<double>(cs.held.size() / 2) / rate;
}

}  // namespace avf
}  // namespace magerie
