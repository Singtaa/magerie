// The sound of an owned playback session: see AppleOwnedAudioFeed.h.

#include "platform/apple/shared/AppleOwnedAudioFeed.h"
#include "platform/apple/shared/AppleVideoInternal.h"
#include "video/AudioReadLimit.h"

#import <CoreMedia/CoreMedia.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <vector>

namespace magerie {
namespace avf {

namespace {

constexpr double kRampInSec = 0.005;       // a start's ramp in

bool OpenAudioReader(AudioFeed& f, double fromSec) {
    NSError* err = nil;
    AVAssetReader* reader = [AVAssetReader assetReaderWithAsset:f.asset error:&err];
    if (!reader) {
        fprintf(stderr, "[video] owned: audio reader init failed: %s\n", err.localizedDescription.UTF8String ?: "unknown");
        return false;
    }
    const CMTime from = SecondsToTime(fromSec);
    const CMTime end = SecondsToTime(f.duration);
    if (CMTimeCompare(from, end) >= 0) return false;
    reader.timeRange = CMTimeRangeFromTimeToTime(from, end);
    NSArray<AVAssetTrack*>* tracks = [f.asset tracksWithMediaType:AVMediaTypeAudio];
    if (tracks.count == 0) return false;
    AVAssetReaderAudioMixOutput* out = [AVAssetReaderAudioMixOutput assetReaderAudioMixOutputWithAudioTracks:tracks
        // The sources' own rate and channels: a rate conversion here ends each
        // pass short (a 44.1 kHz pass came out 17 samples under 2 s at 48 kHz,
        // a click at every wrap). The renderer converts, once, continuously.
        audioSettings:@{
            AVFormatIDKey: @(kAudioFormatLinearPCM),
            AVLinearPCMBitDepthKey: @32,
            AVLinearPCMIsFloatKey: @YES,
            AVLinearPCMIsNonInterleaved: @NO,
            AVLinearPCMIsBigEndianKey: @NO,
        }];
    out.audioMix = f.audioMix;
    out.alwaysCopiesSampleData = NO;
    if (![reader canAddOutput:out]) {
        fprintf(stderr, "[video] owned: audio reader cannot add the mix output\n");
        return false;
    }
    [reader addOutput:out];
    if (![reader startReading]) {
        fprintf(stderr, "[video] owned: audio startReading failed: %s\n",
                reader.error.localizedDescription.UTF8String ?: "unknown");
        return false;
    }
    f.reader = reader;
    f.output = out;
    return true;
}

// `sb` (composition time) on the timeline: moved by `offset`, and if it
// reaches into the ramp, a copy with the ramp applied (silent before `rampAt`,
// up to full over kRampInSec from it). +1, or nullptr.
CMSampleBufferRef ToTimeline(CMSampleBufferRef sb, double offset, double rampAt) {
    const AudioStreamBasicDescription* asbd =
        CMAudioFormatDescriptionGetStreamBasicDescription(CMSampleBufferGetFormatDescription(sb));
    if (!asbd || asbd->mSampleRate <= 0 || asbd->mChannelsPerFrame == 0) return nullptr;
    const int32_t rate = (int32_t)std::llround(asbd->mSampleRate);
    const UInt32 channels = asbd->mChannelsPerFrame;
    const CMTime pts0 = CMSampleBufferGetPresentationTimeStamp(sb);
    const CMTime pts = CMTimeAdd(pts0, CMTimeMake((int64_t)std::llround(offset * rate), rate));
    const CMItemCount n = CMSampleBufferGetNumSamples(sb);
    const double start = CMTimeGetSeconds(pts);
    if (rampAt < 0 || start >= rampAt + kRampInSec) {
        CMSampleTimingInfo timing = {CMTimeMake(1, rate), pts, kCMTimeInvalid};
        CMSampleBufferRef out = nullptr;
        if (CMSampleBufferCreateCopyWithNewTiming(kCFAllocatorDefault, sb, 1, &timing, &out) != noErr) return nullptr;
        return out;
    }
    // The ramp: copy the PCM (float32, interleaved) and scale it.
    CMBlockBufferRef src = CMSampleBufferGetDataBuffer(sb);
    const size_t bytes = src ? CMBlockBufferGetDataLength(src) : 0;
    const size_t frameBytes = channels * sizeof(float);
    if (bytes < (size_t)n * frameBytes) return nullptr;
    std::vector<float> pcm((size_t)n * channels);
    if (CMBlockBufferCopyDataBytes(src, 0, (size_t)n * frameBytes, pcm.data()) != kCMBlockBufferNoErr) return nullptr;
    for (CMItemCount i = 0; i < n; i++) {
        const double ts = start + (double)i / rate;
        const float g = ts < rampAt ? 0.0f : (float)std::min(1.0, (ts - rampAt) / kRampInSec);
        for (UInt32 c = 0; c < channels; c++) pcm[(size_t)i * channels + c] *= g;
    }
    CMBlockBufferRef block = nullptr;
    if (CMBlockBufferCreateWithMemoryBlock(kCFAllocatorDefault, nullptr, (size_t)n * frameBytes, kCFAllocatorDefault,
                                           nullptr, 0, (size_t)n * frameBytes, kCMBlockBufferAssureMemoryNowFlag,
                                           &block) != kCMBlockBufferNoErr) return nullptr;
    CMBlockBufferReplaceDataBytes(pcm.data(), block, 0, (size_t)n * frameBytes);
    CMSampleBufferRef out = nullptr;
    const OSStatus st = CMAudioSampleBufferCreateReadyWithPacketDescriptions(
        kCFAllocatorDefault, block, CMSampleBufferGetFormatDescription(sb), n, pts, nullptr, &out);
    CFRelease(block);
    return st == noErr ? out : nullptr;
}

// The next buffer of the sound on the timeline (+1), or nullptr when the
// feed is read out or restarted. Audio queue.
CMSampleBufferRef NextAudio(AudioFeed& f, uint64_t gen) {
    for (;;) {
        double from = 0, duration = 0, rampAt = -1, endAt = kNever;
        int pass = 0;
        {
            std::lock_guard<std::mutex> lock(f.mx);
            if (f.gen != gen || f.done || !f.asset) return nullptr;
            from = f.startFrom;
            pass = f.pass;
            duration = f.duration;
            rampAt = f.rampAt;
            endAt = f.endAt;
        }
        if (pass * duration >= endAt - 1e-9) {
            std::lock_guard<std::mutex> lock(f.mx);
            if (f.gen == gen) f.done = true;
            return nullptr;
        }
        if (!f.reader || f.readerGen != gen || f.readerPass != pass) {
            CloseAudioReader(f);
            if (!OpenAudioReader(f, from)) {
                std::lock_guard<std::mutex> lock(f.mx);
                if (f.gen == gen) f.done = true;
                return nullptr;
            }
            f.readerGen = gen;
            f.readerPass = pass;
        }
        {
            std::lock_guard<std::mutex> lock(f.mx);
            f.readSince = CMTimeGetSeconds(CMClockGetTime(CMClockGetHostTimeClock()));
        }
        audioread::WaitOutStallForTests([&f, gen] {
            std::lock_guard<std::mutex> lock(f.mx);
            return f.gen != gen;
        });
        CMSampleBufferRef sb = [f.output copyNextSampleBuffer];
        {
            std::lock_guard<std::mutex> lock(f.mx);
            f.readSince = -1;
        }
        if (!sb) {
            if (f.reader.status == AVAssetReaderStatusFailed) {
                fprintf(stderr, "[video] owned: audio reading failed: %s\n",
                        f.reader.error.localizedDescription.UTF8String ?: "unknown");
            }
            CloseAudioReader(f);
            std::lock_guard<std::mutex> lock(f.mx);
            if (f.gen != gen) return nullptr;
            if (f.loop) { f.pass = pass + 1; f.startFrom = 0; continue; }
            f.done = true;
            return nullptr;
        }
        CMSampleBufferRef out = ToTimeline(sb, pass * duration, rampAt);
        CFRelease(sb);
        if (!out) continue;
        const double end = CMTimeGetSeconds(CMTimeAdd(CMSampleBufferGetPresentationTimeStamp(out), CMSampleBufferGetDuration(out)));
        std::lock_guard<std::mutex> lock(f.mx);
        if (f.gen != gen) { CFRelease(out); return nullptr; }
        if (f.rampAt >= 0 && end >= f.rampAt + kRampInSec) f.rampAt = -1;   // ramped in
        return out;
    }
}

}  // namespace

void CloseAudioReader(AudioFeed& f) {
    if (f.reader) [f.reader cancelReading];
    f.reader = nil;
    f.output = nil;
}

void PumpAudio(const std::shared_ptr<AudioFeed>& f, AVSampleBufferAudioRenderer* ar) {
    @autoreleasepool {
        uint64_t gen = 0;
        { std::lock_guard<std::mutex> lock(f->mx); gen = f->gen; }
        double queuedTo = -1;
        bool more = true;
        while (ar.isReadyForMoreMediaData) {
            CMSampleBufferRef sb = NextAudio(*f, gen);
            if (!sb) { more = false; break; }
            queuedTo = CMTimeGetSeconds(CMTimeAdd(CMSampleBufferGetPresentationTimeStamp(sb), CMSampleBufferGetDuration(sb)));
            [ar enqueueSampleBuffer:sb];
            CFRelease(sb);
            std::lock_guard<std::mutex> lock(f->mx);
            if (f->gen != gen) break;
            f->queuedGen = gen;
            f->queuedTo = queuedTo;
            // A waiting start goes as soon as the renderer has enough.
            if (f->startAt >= 0 && queuedTo > f->startAt && ar.hasSufficientMediaDataForReliablePlaybackStart) break;
        }
        void (^ready)(uint64_t) = nil;
        {
            std::lock_guard<std::mutex> lock(f->mx);
            if (f->gen != gen) return;
            const bool landed = f->queuedGen == gen && f->queuedTo > f->startAt;
            if (f->startAt >= 0 && !f->restarting && (!more || (landed && ar.hasSufficientMediaDataForReliablePlaybackStart))) {
                f->startAt = -1;
                ready = f->onReady;
            }
            if (!more && f->requesting && !f->restarting && (f->done || !f->asset)) {
                [ar stopRequestingMediaData];
                f->requesting = false;
            }
        }
        if (ready) dispatch_async(dispatch_get_main_queue(), ^{ ready(gen); });
    }
}

void ArmAudio(const std::shared_ptr<AudioFeed>& f, AVSampleBufferAudioRenderer* ar, dispatch_queue_t q) {
    if (!f->requesting) {
        f->requesting = true;
        // A copy: a block captures a C++ reference as a reference.
        std::shared_ptr<AudioFeed> feed = f;
        [ar requestMediaDataWhenReadyOnQueue:q usingBlock:^{ PumpAudio(feed, ar); }];
    }
    PumpAudio(f, ar);
}

}  // namespace avf
}  // namespace magerie
