// A headless export's video file (core/record/VideoFileWriter.h): AVAssetWriter,
// H.264 in an .mp4, fed offline. The input does not expect real time, so
// AVFoundation paces it, and the writer waits for the encoder rather than
// drop a frame. The settings are the window capture's (AppleWindowVideo.mm),
// so both exports make the same kind of file. Its buffers come from the
// adaptor's pool, IOSurface-backed and Metal-compatible, so a headless
// export's frames are blitted into them on the GPU and never read back.
//
// Frames go to the encoder on the writer's own queue, in order, the finish
// last: the app draws the next frame while the encoder takes this one. At
// most kQueued wait (27 MB each at 3456 x 2000); past that an append waits
// for a place. A queue failure is the next call's answer. The sound
// (Headless H3): AAC, the window capture's settings, its PCM on a queue of
// its own. Two offline inputs interleave, and the writer can hold one until
// the other gives more, so neither wait may stand in front of the other's
// data: the sound input says it is real time, so no frame waits for sound
// (a menu opening in a take stalled it for good); the video stays offline.
// The sound is marked finished once complete (FinishAudio), before the
// video's last frames: until then the AAC encoder holds about 43 ms back
// and the writer holds a frame past it (last frames once waited
// 10 s). The finish goes after both.

#import <AVFoundation/AVFoundation.h>
#import <CoreVideo/CoreVideo.h>
#import <Foundation/Foundation.h>

#include "async/MainThreadQueue.h"
#include "record/VideoFileWriter.h"

#include <algorithm>
#include <chrono>
#include <cstring>
#include <memory>
#include <mutex>
#include <thread>

namespace magerie {

namespace {

std::string Describe(NSError* error) {
    if (!error) return "unknown error";
    return error.localizedDescription.UTF8String ?: "unknown error";
}

// How long a frame waits for the encoder before the writer calls it failed.
constexpr auto kEncoderWait = std::chrono::seconds(10);
// Frames waiting for the encoder at most: two keep it busy while the app
// draws.
constexpr long kQueued = 2;

// What the queue tells the main thread: the first failure.
struct QueueState {
    std::mutex mutex;
    std::string error;
    bool cancelled = false;
    std::string Error() {
        std::lock_guard<std::mutex> lock(mutex);
        return error;
    }
    void Failed(const std::string& why) {
        std::lock_guard<std::mutex> lock(mutex);
        if (error.empty()) error = why;
    }
    bool Stopped() {
        std::lock_guard<std::mutex> lock(mutex);
        return cancelled || !error.empty();
    }
};

class AppleVideoFileWriter final : public IVideoFileWriter {
public:
    ~AppleVideoFileWriter() override { Cancel(); }

    bool Open(const VideoFileSpec& spec, std::string* error) override {
        auto fail = [&](const std::string& why) {
            if (error) *error = why;
            Cancel();
            return false;
        };
        if (spec.width < 2 || spec.height < 2 || (spec.width & 1) || (spec.height & 1)) return fail("The video's size is not even");
        _spec = spec;
        if (_spec.fps <= 0) _spec.fps = 60;
        NSString* finalPath = @(spec.path.c_str());
        NSString* dir = finalPath.stringByDeletingLastPathComponent;
        _finalURL = [NSURL fileURLWithPath:finalPath];
        _tmpURL = [NSURL fileURLWithPath:[dir stringByAppendingPathComponent:[NSString stringWithFormat:@".%@.writing.mp4", finalPath.lastPathComponent.stringByDeletingPathExtension]]];
        [[NSFileManager defaultManager] removeItemAtURL:_tmpURL error:nil];
        NSError* werr = nil;
        _writer = [AVAssetWriter assetWriterWithURL:_tmpURL fileType:AVFileTypeMPEG4 error:&werr];
        if (!_writer) return fail("The video file could not be made: " + Describe(werr));
        const double bitrate = std::min(80e6, std::max(4e6, spec.width * static_cast<double>(spec.height) * _spec.fps * 0.1));
        NSDictionary* video = @{
            AVVideoCodecKey: AVVideoCodecTypeH264,
            AVVideoWidthKey: @(spec.width),
            AVVideoHeightKey: @(spec.height),
            AVVideoCompressionPropertiesKey: @{
                AVVideoAverageBitRateKey: @(bitrate),
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoExpectedSourceFrameRateKey: @(_spec.fps),
                AVVideoMaxKeyFrameIntervalKey: @(_spec.fps * 2),
            },
            AVVideoColorPropertiesKey: @{
                AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
                AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
            },
        };
        _input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:video];
        _input.expectsMediaDataInRealTime = NO;
        if (![_writer canAddInput:_input]) return fail("The video encoder refused the board's size");
        [_writer addInput:_input];
        NSDictionary* source = @{
            (id)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA),
            (id)kCVPixelBufferWidthKey: @(spec.width),
            (id)kCVPixelBufferHeightKey: @(spec.height),
            (id)kCVPixelBufferIOSurfacePropertiesKey: @{},
            (id)kCVPixelBufferMetalCompatibilityKey: @YES,
        };
        _adaptor = [AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:_input sourcePixelBufferAttributes:source];
        if (spec.audioRate > 0) {
            _audioIn = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeAudio
                                                          outputSettings:@{
                                                              AVFormatIDKey: @(kAudioFormatMPEG4AAC),
                                                              AVNumberOfChannelsKey: @2,
                                                              AVSampleRateKey: @(spec.audioRate),
                                                              AVEncoderBitRateKey: @192000,
                                                          }];
            _audioIn.expectsMediaDataInRealTime = YES;
            if (![_writer canAddInput:_audioIn]) return fail("The video encoder refused the sound track");
            [_writer addInput:_audioIn];
            AudioStreamBasicDescription pcm = {};
            pcm.mSampleRate = spec.audioRate;
            pcm.mFormatID = kAudioFormatLinearPCM;
            pcm.mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked;
            pcm.mBytesPerPacket = pcm.mBytesPerFrame = 2 * sizeof(float);
            pcm.mFramesPerPacket = 1;
            pcm.mChannelsPerFrame = 2;
            pcm.mBitsPerChannel = 32;
            CMAudioFormatDescriptionRef format = nullptr;
            if (CMAudioFormatDescriptionCreate(kCFAllocatorDefault, &pcm, 0, nullptr, 0, nullptr, nullptr, &format) != noErr || !format) {
                return fail("The sound's format could not be made");
            }
            _audioFormat = std::shared_ptr<const void>(format, [](const void* f) { CFRelease(f); });
        }
        if (![_writer startWriting]) return fail("The video file could not be started: " + Describe(_writer.error));
        [_writer startSessionAtSourceTime:kCMTimeZero];
        _queue = dispatch_queue_create("com.magerie.video-file-writer", DISPATCH_QUEUE_SERIAL);
        if (_audioIn) _audioQueue = dispatch_queue_create("com.magerie.video-file-writer.sound", DISPATCH_QUEUE_SERIAL);
        _places = dispatch_semaphore_create(kQueued);
        _state = std::make_shared<QueueState>();
        return true;
    }

    bool Append(int64_t index, const uint8_t* bgra, int stride, std::string* error) override {
        auto fail = [&](const std::string& why) {
            if (error) *error = why;
            return false;
        };
        if (!_writer) return fail("The video encoder failed: " + Describe(nil));
        if (const std::string queued = _state->Error(); !queued.empty()) return fail(queued);
        std::shared_ptr<void> buffer = FrameBuffer();
        if (!buffer) return fail("No frame buffer for the video encoder");
        CVPixelBufferRef pb = static_cast<CVPixelBufferRef>(buffer.get());
        CVPixelBufferLockBaseAddress(pb, 0);
        uint8_t* dst = static_cast<uint8_t*>(CVPixelBufferGetBaseAddress(pb));
        const size_t dstStride = CVPixelBufferGetBytesPerRow(pb);
        const size_t row = static_cast<size_t>(_spec.width) * 4;
        for (int y = 0; y < _spec.height; y++) std::memcpy(dst + y * dstStride, bgra + static_cast<size_t>(y) * stride, row);
        CVPixelBufferUnlockBaseAddress(pb, 0);
        return AppendBuffer(index, buffer, error);
    }

    std::shared_ptr<void> FrameBuffer() override {
        CVPixelBufferRef buffer = nullptr;
        if (!_adaptor.pixelBufferPool || CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, _adaptor.pixelBufferPool, &buffer) != kCVReturnSuccess || !buffer) {
            return nullptr;
        }
        CVBufferSetAttachment(buffer, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, kCVAttachmentMode_ShouldPropagate);
        CVBufferSetAttachment(buffer, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, kCVAttachmentMode_ShouldPropagate);
        CVBufferSetAttachment(buffer, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, kCVAttachmentMode_ShouldPropagate);
        return std::shared_ptr<void>(buffer, [](void* b) { CVPixelBufferRelease(static_cast<CVPixelBufferRef>(b)); });
    }

    bool AppendBuffer(int64_t index, const std::shared_ptr<void>& buffer, std::string* error) override {
        auto fail = [&](const std::string& why) {
            if (error) *error = why;
            return false;
        };
        if (!buffer) return fail("No frame buffer for the video encoder");
        if (!_writer) return fail("The video encoder failed: " + Describe(nil));
        if (const std::string queued = _state->Error(); !queued.empty()) return fail(queued);
        // A place on the queue: the encoder is at most kQueued frames behind.
        const int64_t waitNs = std::chrono::duration_cast<std::chrono::nanoseconds>(kEncoderWait).count();
        if (dispatch_semaphore_wait(_places, dispatch_time(DISPATCH_TIME_NOW, waitNs)) != 0) return fail("The video encoder stopped taking frames");
        AVAssetWriter* writer = _writer;
        AVAssetWriterInput* input = _input;
        AVAssetWriterInputPixelBufferAdaptor* adaptor = _adaptor;
        dispatch_semaphore_t places = _places;
        std::shared_ptr<QueueState> state = _state;
        std::shared_ptr<void> frame = buffer;
        const CMTime at = CMTimeMake(index, _spec.fps);
        dispatch_async(_queue, ^{
            // Offline: wait for the encoder, never drop.
            const auto until = std::chrono::steady_clock::now() + kEncoderWait;
            while (!state->Stopped() && !input.readyForMoreMediaData) {
                if (writer.status != AVAssetWriterStatusWriting) {
                    state->Failed("The video encoder failed: " + Describe(writer.error));
                    break;
                }
                if (std::chrono::steady_clock::now() > until) {
                    state->Failed("The video encoder stopped taking frames");
                    break;
                }
                std::this_thread::sleep_for(std::chrono::microseconds(200));
            }
            if (!state->Stopped() && ![adaptor appendPixelBuffer:static_cast<CVPixelBufferRef>(frame.get()) withPresentationTime:at]) {
                state->Failed("The video encoder refused a frame: " + Describe(writer.error));
            }
            dispatch_semaphore_signal(places);
        });
        return true;
    }

    bool AppendAudio(int64_t first, const float* stereo, int frames, std::string* error) override {
        auto fail = [&](const std::string& why) {
            if (error) *error = why;
            return false;
        };
        if (frames <= 0) return true;
        if (!_writer || !_audioIn || !_audioFormat || _audioFinished) return fail("The video encoder takes no sound");
        if (const std::string queued = _state->Error(); !queued.empty()) return fail(queued);
        // The PCM, copied: the sound's queue appends it after the sound before it.
        const size_t bytes = static_cast<size_t>(frames) * 2 * sizeof(float);
        CMBlockBufferRef block = nullptr;
        if (CMBlockBufferCreateWithMemoryBlock(kCFAllocatorDefault, nullptr, bytes, kCFAllocatorDefault, nullptr, 0, bytes,
                                               kCMBlockBufferAssureMemoryNowFlag, &block) != kCMBlockBufferNoErr || !block) {
            return fail("The sound could not be copied for the encoder");
        }
        CMBlockBufferReplaceDataBytes(stereo, block, 0, bytes);
        CMSampleBufferRef sound = nullptr;
        const OSStatus made = CMAudioSampleBufferCreateReadyWithPacketDescriptions(
            kCFAllocatorDefault, block, static_cast<CMAudioFormatDescriptionRef>(const_cast<void*>(_audioFormat.get())), frames,
            CMTimeMake(first, _spec.audioRate), nullptr, &sound);
        CFRelease(block);
        if (made != noErr || !sound) return fail("The sound could not be copied for the encoder");
        AVAssetWriter* writer = _writer;
        AVAssetWriterInput* input = _audioIn;
        std::shared_ptr<QueueState> state = _state;
        dispatch_async(_audioQueue, ^{
            const auto until = std::chrono::steady_clock::now() + kEncoderWait;
            while (!state->Stopped() && !input.readyForMoreMediaData) {
                if (writer.status != AVAssetWriterStatusWriting) {
                    state->Failed("The video encoder failed: " + Describe(writer.error));
                    break;
                }
                if (std::chrono::steady_clock::now() > until) {
                    state->Failed("The video encoder stopped taking sound");
                    break;
                }
                std::this_thread::sleep_for(std::chrono::microseconds(200));
            }
            if (!state->Stopped() && ![input appendSampleBuffer:sound]) {
                state->Failed("The video encoder refused the sound: " + Describe(writer.error));
            }
            CFRelease(sound);
        });
        return true;
    }

    void FinishAudio() override {
        if (!_writer || !_audioIn || _audioFinished) return;
        _audioFinished = true;
        AVAssetWriter* writer = _writer;
        AVAssetWriterInput* input = _audioIn;
        std::shared_ptr<QueueState> state = _state;
        // After the sound before it.
        dispatch_async(_audioQueue, ^{
            if (!state->Stopped() && writer.status == AVAssetWriterStatusWriting) [input markAsFinished];
        });
    }

    void Finish(int64_t frames, Done done) override {
        if (!_writer) {
            MainThreadQueue::Post([done] {
                if (done) done(false, "The video could not be written: " + Describe(nil));
            });
            return;
        }
        AVAssetWriter* writer = _writer;
        AVAssetWriterInput* input = _input;
        AVAssetWriterInput* audioIn = _audioFinished ? nil : _audioIn;
        NSURL* tmpURL = _tmpURL;
        NSURL* finalURL = _finalURL;
        std::shared_ptr<QueueState> state = _state;
        dispatch_queue_t audioQueue = _audioQueue;
        const CMTime end = CMTimeMake(std::max<int64_t>(1, frames), _spec.fps);
        _writer = nil;
        _input = nil;
        _audioIn = nil;
        _adaptor = nil;
        // After the sound before it (the video is finished by then).
        void (^close)(void) = ^{
            const std::string queued = state->Error();
            if (!queued.empty() || writer.status != AVAssetWriterStatusWriting) {
                const std::string why = "The video could not be written: " + (queued.empty() ? Describe(writer.error) : queued);
                if (writer.status == AVAssetWriterStatusWriting) [writer cancelWriting];
                [[NSFileManager defaultManager] removeItemAtURL:tmpURL error:nil];
                MainThreadQueue::Post([done, why] {
                    if (done) done(false, why);
                });
                return;
            }
            [audioIn markAsFinished];
            [writer endSessionAtSourceTime:end];
            Finished(writer, tmpURL, finalURL, done);
        };
        // After the frames before it: the video is done, so the sound left
        // waits for nothing of the video's.
        dispatch_async(_queue, ^{
            if (!state->Stopped() && writer.status == AVAssetWriterStatusWriting) [input markAsFinished];
            if (audioQueue) dispatch_async(audioQueue, close);
            else close();
        });
    }

    void Cancel() override {
        if (!_writer) return;
        AVAssetWriter* writer = _writer;
        NSURL* tmpURL = _tmpURL;
        if (_state) {
            std::lock_guard<std::mutex> lock(_state->mutex);
            _state->cancelled = true;
        }
        _writer = nil;
        _input = nil;
        _audioIn = nil;
        _adaptor = nil;
        void (^drop)(void) = ^{
            if (writer.status == AVAssetWriterStatusWriting) [writer cancelWriting];
            if (tmpURL) [[NSFileManager defaultManager] removeItemAtURL:tmpURL error:nil];
        };
        // After the frames and the sound on the queues, which skip their
        // appends now (an Open that failed has none).
        dispatch_queue_t audioQueue = _audioQueue;
        if (_queue) {
            dispatch_async(_queue, ^{
                if (audioQueue) dispatch_async(audioQueue, drop);
                else drop();
            });
        } else {
            drop();
        }
    }

private:
    static void Finished(AVAssetWriter* writer, NSURL* tmpURL, NSURL* finalURL, Done done) {
        [writer finishWritingWithCompletionHandler:^{
            std::string why;
            bool ok = writer.status == AVAssetWriterStatusCompleted;
            if (!ok) {
                why = "The video could not be written: " + Describe(writer.error);
                [[NSFileManager defaultManager] removeItemAtURL:tmpURL error:nil];
            } else {
                NSFileManager* fm = [NSFileManager defaultManager];
                NSError* merr = nil;
                if ([fm fileExistsAtPath:finalURL.path]) [fm removeItemAtURL:finalURL error:nil];
                if (![fm moveItemAtURL:tmpURL toURL:finalURL error:&merr]) {
                    ok = false;
                    why = "The video could not be saved: " + Describe(merr);
                }
            }
            MainThreadQueue::Post([done, ok, why] {
                if (done) done(ok, why);
            });
        }];
    }

    VideoFileSpec _spec;
    AVAssetWriter* _writer = nil;
    AVAssetWriterInput* _input = nil;
    AVAssetWriterInputPixelBufferAdaptor* _adaptor = nil;
    AVAssetWriterInput* _audioIn = nil;
    std::shared_ptr<const void> _audioFormat;  // CMAudioFormatDescriptionRef, the PCM appended
    NSURL* _tmpURL = nil;
    NSURL* _finalURL = nil;
    dispatch_queue_t _queue = nil;
    dispatch_queue_t _audioQueue = nil;  // the sound's, with an AAC track
    bool _audioFinished = false;         // FinishAudio: the sound is complete
    dispatch_semaphore_t _places = nil;
    std::shared_ptr<QueueState> _state;
};

}  // namespace

std::unique_ptr<IVideoFileWriter> CreateVideoFileWriter() {
    return std::make_unique<AppleVideoFileWriter>();
}

}  // namespace magerie
