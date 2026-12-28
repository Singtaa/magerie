// The sequential frame reader (#440): a forward-only AVAssetReader that hands
// a bake the frame showing at each time it asks for. Private to the Apple
// video engine, which keeps the readers by id (AppleVideoEngine.mm,
// IVideoEngine::CreateFrameReader). Decodes run off the main thread, one at a
// time per reader, each bounded (#1091); see ReadFrameUpTo.

#include "platform/apple/shared/AppleVideoFrameReader.h"

#include "async/DecodedImage.h"
#include "async/TaskQueue.h"
#include "renderer/TextureRegistry.h"
#include "video/FrameReadLimit.h"

#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <deque>
#include <utility>

namespace magerie {
namespace avf {

namespace {

// Convert a decoded BGRA CVPixelBuffer to a straight RGBA DecodedImage, optionally
// downscaled so the longest edge fits maxDim (0 = full res). CoreGraphics handles
// the BGRA->RGBA swap + the scale in one draw (same target format as ThumbnailSync
// / CreateTextureFromRGBABytes). Runs on the reader's decode queue.
DecodedImage PixelBufferToRGBA(CVPixelBufferRef pb, int maxDim) {
    DecodedImage img;
    if (!pb) return img;
    CVPixelBufferLockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
    void* base = CVPixelBufferGetBaseAddress(pb);
    const size_t srcW = CVPixelBufferGetWidth(pb);
    const size_t srcH = CVPixelBufferGetHeight(pb);
    const size_t stride = CVPixelBufferGetBytesPerRow(pb);
    if (base && srcW > 0 && srcH > 0) {
        CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();
        // Source: 32BGRA pixels = little-endian 32-bit with alpha first.
        CGContextRef srcCtx = CGBitmapContextCreate(
            base, srcW, srcH, 8, stride, cs,
            (CGBitmapInfo)kCGImageAlphaPremultipliedFirst | (CGBitmapInfo)kCGBitmapByteOrder32Little);
        CGImageRef cgSrc = srcCtx ? CGBitmapContextCreateImage(srcCtx) : nullptr;
        int tw = (int)srcW, th = (int)srcH;
        if (maxDim > 0 && ((int)srcW > maxDim || (int)srcH > maxDim)) {
            const double s = (double)maxDim / (double)std::max(srcW, srcH);
            tw = std::max(1, (int)llround(srcW * s));
            th = std::max(1, (int)llround(srcH * s));
        }
        img.width = tw;
        img.height = th;
        img.pixels.resize((size_t)tw * th * 4);
        CGContextRef dstCtx = CGBitmapContextCreate(
            img.pixels.data(), tw, th, 8, (size_t)tw * 4, cs,
            (CGBitmapInfo)kCGImageAlphaPremultipliedLast | (CGBitmapInfo)kCGBitmapByteOrder32Big);
        if (dstCtx && cgSrc) {
            CGContextDrawImage(dstCtx, CGRectMake(0, 0, tw, th), cgSrc);
        } else {
            img.pixels.clear();
            img.width = img.height = 0;
        }
        if (dstCtx) CGContextRelease(dstCtx);
        if (cgSrc) CGImageRelease(cgSrc);
        if (srcCtx) CGContextRelease(srcCtx);
        CGColorSpaceRelease(cs);
    }
    CVPixelBufferUnlockBaseAddress(pb, kCVPixelBufferLock_ReadOnly);
    return img;
}

}  // namespace

struct PendingFrameRead {
    double timeSec = 0;
    std::function<void(const std::string&, int, int)> onDone;
};

// Main-thread fields and the decode's fields: a decode reads and writes the
// frame state only on the reader's decode queue, one at a time.
struct FrameReader {
    AVAssetReader* reader = nil;
    AVAssetReaderOutput* output = nil;        // track OR video-composition output
    CVPixelBufferRef currentFrame = nullptr;  // retained: the frame showing
    double currentPts = -1.0;
    // One decoded frame of lookahead (retained): the reader only knows the
    // current frame has ended when it sees the next one start.
    CVPixelBufferRef nextFrame = nullptr;
    double nextPts = -1.0;
    int maxDim = 0;                           // 0 = full res
    bool eof = false;
    std::atomic<bool> closed{false};          // set by CloseFrameReader (main)
    // Main thread only: a read is on a worker, and the reads issued behind
    // it, started in order by each completion (#827).
    bool reading = false;
    std::deque<PendingFrameRead> queued;
    // The reader's decodes run here, one at a time, off the TaskQueue
    // (#1091): a TaskQueue worker waits for one with a bound, so a decode
    // stuck in AVFoundation holds this queue's thread, never a worker.
    dispatch_queue_t decodeQueue = dispatch_queue_create("magerie.framereader", DISPATCH_QUEUE_SERIAL);
    // Main thread: why the reader failed ("" while it serves). A read passed
    // the bound, so its decode is stuck (#1091), or the system failed the
    // AVAssetReader (#1494); every later read answers with no frame at once.
    std::string failure;
    ~FrameReader() {
        @autoreleasepool {
            if (reader) [reader cancelReading];
            reader = nil;
            output = nil;
        }
        if (currentFrame) CVBufferRelease(currentFrame);
        if (nextFrame) CVBufferRelease(nextFrame);
    }
};

namespace {

// TEST ONLY: the frames still to decode before every read fails, < 0 off.
std::atomic<int> g_failAfterFrames{-1};

// Decode queue. Whether a test has this sample fail; a frame let through
// counts down.
bool TakeReadFailureForTests() {
    int n = g_failAfterFrames.load();
    while (n > 0 && !g_failAfterFrames.compare_exchange_weak(n, n - 1)) {}
    return n == 0;
}

struct Decoded {
    DecodedImage img;
    std::string failure;   // why the system failed the reader, "" when it did not
};

// Worker. Forward-only, each source frame decoded once: the frame SHOWING
// at timeSec, i.e. the last one starting at or before it (#766 P2-2; the
// first at/after it is a frame early on a constant-rate source and a whole
// held state early on a variable-rate one: a timelapse bake, phone
// footage). The tolerance absorbs time-to-tick rounding (a
// frame time a hair under its tick still shows that frame). A closed
// reader stops at its next frame with no image. No sample means the file
// ended, and its last frame holds, or that the system failed the reader
// (#1494): then the frame at timeSec is unknown, and the read says why.
Decoded DecodeFrameUpTo(FrameReader& reader, double timeSec) {
    @autoreleasepool {
        const double showAt = timeSec + 1e-4;
        for (;;) {
            if (reader.closed.load()) return {};
            if (!reader.nextFrame) {
                if (reader.eof) break;
                frameread::WaitOutStallForTests([&] { return reader.closed.load(); });
                if (reader.closed.load()) return {};
                CMSampleBufferRef sb = [reader.output copyNextSampleBuffer];
                if (sb && TakeReadFailureForTests()) {
                    CFRelease(sb);
                    return { {}, "failed by a test" };
                }
                if (!sb && reader.reader.status == AVAssetReaderStatusFailed) {
                    NSString* why = reader.reader.error.localizedDescription;
                    return { {}, why.length ? why.UTF8String : "unknown error" };
                }
                if (!sb) { reader.eof = true; break; }
                frameread::CountFrameDecoded();
                CVImageBufferRef pb = CMSampleBufferGetImageBuffer(sb);
                if (pb) {
                    reader.nextFrame = (CVPixelBufferRef)CVBufferRetain(pb);
                    reader.nextPts = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sb));
                }
                CFRelease(sb);
                continue;
            }
            // Before the first frame starts, the first frame shows.
            if (reader.currentFrame && reader.nextPts > showAt) break;
            if (reader.currentFrame) CVBufferRelease(reader.currentFrame);
            reader.currentFrame = reader.nextFrame;
            reader.currentPts = reader.nextPts;
            reader.nextFrame = nullptr;
        }
        return { PixelBufferToRGBA(reader.currentFrame, reader.maxDim), "" };
    }
}

// Main thread: a read passed the bound (#1091; counted), or the system failed
// the reader (#1494). Said on stderr, and kept as the reader's failure for the
// node to show.
void FailFrameReader(FrameReader& fr, double timeSec, bool timedOut, const std::string& why) {
    if (timedOut) {
        frameread::CountTimedOut();
        fr.failure = frameread::StallMessage(frameread::LimitMs());
    } else {
        char at[32];
        snprintf(at, sizeof(at), "%.2f", timeSec);
        fr.failure = std::string("the source video could not be read at ") + at + " s: " + why;
    }
    fprintf(stderr, "[video] frame read at %.3f s: %s; the reader answers no frame from here\n",
            timeSec, fr.failure.c_str());
    fr.reading = false;
}

// Main thread. The worker holds a shared_ptr, so a close during the read
// keeps the reader and its AVFoundation objects alive until it finishes.
//
// Bounded (#1091): copyNextSampleBuffer waits on the out-of-process
// VideoToolbox decoder with no deadline (a semaphore for the next frame,
// a synchronous XPC round trip when it tears down at the end). So the
// decode runs on the reader's own queue and the worker waits for it at
// most frameread::LimitMs(). Past that the read answers with no frame,
// the reads behind it too, and the reader fails for good with a reason
// (FrameReaderFailure). The stuck decode is left where it is: nothing
// can make it return. Until it does it holds one GCD thread, the reader
// and its decoder session; closed is set, so if it ever comes back it
// stops at its next frame and lets them go. cancelReading is not called:
// AVAssetReader is not documented safe to message beside a decode in
// flight (the #827 rule).
void StartFrameRead(std::shared_ptr<FrameReader> fr, double timeSec,
                           std::function<void(const std::string&, int, int)> onDone,
                           TaskQueue* queue, TextureRegistry* textures) {
    fr->reading = true;
    struct Read { Decoded decoded; bool timedOut = false; };
    queue->Submit<std::shared_ptr<Read>>(
        [fr, timeSec]() -> std::shared_ptr<Read> {
            auto r = std::make_shared<Read>();
            auto decoded = std::make_shared<Decoded>();
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            std::shared_ptr<FrameReader> decoding = fr;
            dispatch_async(fr->decodeQueue, ^{
                *decoded = DecodeFrameUpTo(*decoding, timeSec);
                dispatch_semaphore_signal(done);
            });
            const int64_t limitNs = (int64_t)frameread::LimitMs() * (int64_t)NSEC_PER_MSEC;
            if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, limitNs)) != 0) {
                fr->closed.store(true);   // a decode that comes back stops at its next frame
                r->timedOut = true;
                return r;
            }
            r->decoded = std::move(*decoded);
            return r;
        },
        [fr, queue, textures, timeSec, onDone = std::move(onDone)](std::shared_ptr<Read> r) {
            if (r->timedOut || !r->decoded.failure.empty()) {
                FailFrameReader(*fr, timeSec, r->timedOut, r->decoded.failure);
                if (onDone) onDone("", 0, 0);
                std::deque<PendingFrameRead> queued;
                queued.swap(fr->queued);
                for (PendingFrameRead& q : queued) if (q.onDone) q.onDone("", 0, 0);
                return;
            }
            DecodedImage& img = r->decoded.img;
            if (onDone) {
                if (!img.valid()) onDone("", 0, 0);
                else {
                    std::string id = textures->CreateTextureFromRGBABytes(img.pixels.data(), img.width, img.height);
                    onDone(id, img.width, img.height);
                }
            }
            fr->reading = false;
            if (fr->queued.empty()) return;
            PendingFrameRead next = std::move(fr->queued.front());
            fr->queued.pop_front();
            StartFrameRead(fr, next.timeSec, std::move(next.onDone), queue, textures);
        },
        nullptr, "video-framereader");
}

}  // namespace

std::shared_ptr<FrameReader> OpenFrameReader(const std::string& path, int maxDim) {
    @autoreleasepool {
        NSString* nsPath = @(path.c_str());
        if (![[NSFileManager defaultManager] fileExistsAtPath:nsPath]) return nullptr;
        AVURLAsset* asset = [AVURLAsset URLAssetWithURL:[NSURL fileURLWithPath:nsPath] options:nil];
        NSArray<AVAssetTrack*>* vts = [asset tracksWithMediaType:AVMediaTypeVideo];
        if (vts.count == 0) return nullptr;
        NSError* err = nil;
        AVAssetReader* reader = [AVAssetReader assetReaderWithAsset:asset error:&err];
        if (!reader) return nullptr;
        NSDictionary* settings = @{ (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA) };

        // Prefer a video-composition output: it applies the display transform
        // (so ROTATED phone videos decode UPRIGHT via this fast sequential path
        // instead of falling back to the slow per-frame seek) AND lets the GPU
        // compositor downscale to renderSize. Fall back to a raw track output
        // only if a composition can't be built.
        AVAssetReaderOutput* output = nil;
        AVMutableVideoComposition* vc = [AVMutableVideoComposition videoCompositionWithPropertiesOfAsset:asset];
        if (vc && vc.renderSize.width > 0 && vc.renderSize.height > 0) {
            int rw = (int)llround(vc.renderSize.width), rh = (int)llround(vc.renderSize.height);
            if (maxDim > 0 && (rw > maxDim || rh > maxDim)) {
                const double s = (double)maxDim / (double)std::max(rw, rh);
                rw = std::max(2, ((int)llround(rw * s)) & ~1);
                rh = std::max(2, ((int)llround(rh * s)) & ~1);
                vc.renderSize = CGSizeMake(rw, rh);
            }
            AVAssetReaderVideoCompositionOutput* vco =
                [AVAssetReaderVideoCompositionOutput assetReaderVideoCompositionOutputWithVideoTracks:vts videoSettings:settings];
            vco.videoComposition = vc;
            output = vco;
        } else {
            output = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:vts[0] outputSettings:settings];
        }
        output.alwaysCopiesSampleData = NO;
        if (![reader canAddOutput:output]) return nullptr;
        [reader addOutput:output];
        if (![reader startReading]) return nullptr;
        auto fr = std::make_shared<FrameReader>();
        fr->reader = reader;
        fr->output = output;
        // The composition already rendered at renderSize; keep maxDim so the
        // RGBA conversion downscales as a no-op fallback (raw-track path only).
        fr->maxDim = maxDim;
        return fr;
    }
}

void ReadFrameUpTo(const std::shared_ptr<FrameReader>& fr, double timeSec, TaskQueue& queue,
                   TextureRegistry* textures, std::function<void(const std::string&, int, int)> onDone) {
    // One read at a time per reader, in the order issued (#827): two
    // workers on one reader raced on its frame state, and a later time
    // served first would leave the earlier read the later frame. A read
    // issued while one is in flight waits here; the completion starts it.
    if (!fr->failure.empty()) { if (onDone) onDone("", 0, 0); return; }
    if (fr->reading) { fr->queued.push_back({ timeSec, std::move(onDone) }); return; }
    StartFrameRead(fr, timeSec, std::move(onDone), &queue, textures);
}

// Close never touches the reader's Objective-C members: a decode in flight
// may be using them (#827). It marks the reader closed, so that decode stops
// at its next frame and answers with no image; the engine then drops its
// ref, and ~FrameReader cancels and releases them on whichever thread lets
// go last (the decode, or main when none is in flight). Reads still queued
// behind it answer with no image as the chain drains (a closed reader
// decodes nothing). The Windows twin cancels under its reader's lock.
void CloseFrameReader(FrameReader& fr) {
    fr.closed.store(true);
}

std::string FrameReaderFailure(const FrameReader& fr) {
    return fr.failure;
}

void FailFrameReadsForTests(int afterFrames) {
    g_failAfterFrames.store(afterFrames < 0 ? -1 : afterFrames);
}

}  // namespace avf
}  // namespace magerie
