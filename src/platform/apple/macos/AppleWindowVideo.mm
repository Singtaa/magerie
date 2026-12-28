// AppleWindowVideo: ScreenCaptureKit on the app's own window into
// AVAssetWriter (docs/design/record-mode.md section 5). One run a capture,
// all of its state on its own serial queue; the main thread only starts,
// marks and stops it, and hears back through MainThreadQueue.
//
// The video has a constant frame rate on the take's clock: frame k shows at
// k / fps of take time, the newest captured frame at or before it
// (TakeFrameClock.h places them), and a window that did not change repeats
// its last frame (ScreenCaptureKit sends a frame only when the window
// changed). A gate's hold makes no frames, and the sound heard in it is
// left out, so the video is as long as the take. H.264 at about 0.1 bit a
// pixel, the app's sound as AAC in its own track.

#import "platform/apple/macos/AppleWindowVideo.h"

#import <AVFoundation/AVFoundation.h>
#import <AppKit/AppKit.h>
#import <CoreMedia/CoreMedia.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>

#include "async/MainThreadQueue.h"
#include "record/TakeFrameClock.h"
#include "record/TakeSoundJoin.h"

#include <atomic>
#include <cmath>
#include <cstddef>
#include <deque>
#include <memory>
#include <string>
#include <utility>
#include <vector>

using magerie::IWindowVideoCapture;
using magerie::WindowVideoResult;
using magerie::WindowVideoSettings;

namespace {

// H.264's largest frame at level 5.2.
constexpr int kMaxWidth = 4096;
constexpr int kMaxHeight = 2304;

int Even(double v) {
    const int n = static_cast<int>(std::lround(v));
    return std::max(2, n - (n & 1));
}

int64_t HostNs(CMTime t) {
    return CMTimeConvertScale(t, 1000000000, kCMTimeRoundingMethod_Default).value;
}

int64_t HostNowNs() {
    return HostNs(CMClockGetTime(CMClockGetHostTimeClock()));
}

// The app's sound reaches the capture a little after it plays: the capture
// runs on this long past the stop, so the take's last sound is in.
constexpr int64_t kAudioTailNs = 250 * 1000 * 1000;

// A PCM sample buffer's samples as float planes, one a channel (into
// `planes`); its sample count, or -1 when it is not float or 16-bit PCM.
int64_t ReadPlanes(CMSampleBufferRef sample, std::vector<std::vector<float>>& planes) {
    CMAudioFormatDescriptionRef format = CMSampleBufferGetFormatDescription(sample);
    const AudioStreamBasicDescription* asbd = format ? CMAudioFormatDescriptionGetStreamBasicDescription(format) : nullptr;
    if (!asbd || asbd->mFormatID != kAudioFormatLinearPCM || asbd->mChannelsPerFrame == 0) return -1;
    const bool isFloat = (asbd->mFormatFlags & kAudioFormatFlagIsFloat) && asbd->mBitsPerChannel == 32;
    const bool isInt16 = !(asbd->mFormatFlags & kAudioFormatFlagIsFloat) && asbd->mBitsPerChannel == 16;
    if (!isFloat && !isInt16) return -1;
    const int64_t count = CMSampleBufferGetNumSamples(sample);
    size_t listSize = 0;
    if (CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(sample, &listSize, nullptr, 0, nullptr, nullptr, 0, nullptr) != noErr || listSize == 0) return -1;
    std::vector<uint8_t> list(listSize);
    auto* in = reinterpret_cast<AudioBufferList*>(list.data());
    CMBlockBufferRef block = nullptr;
    if (CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(sample, nullptr, in, listSize, kCFAllocatorDefault, kCFAllocatorDefault,
                                                                kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment, &block) != noErr) {
        return -1;
    }
    const UInt32 channels = asbd->mChannelsPerFrame;
    const bool planar = (asbd->mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0;
    planes.resize(channels);
    bool ok = true;
    for (UInt32 c = 0; c < channels && ok; c++) {
        const AudioBuffer& b = in->mBuffers[planar ? std::min(c, in->mNumberBuffers - 1) : 0];
        const UInt32 stride = planar ? 1 : channels, offset = planar ? 0 : c;
        const size_t need = static_cast<size_t>(count) * stride * (isFloat ? 4 : 2);
        ok = b.mData && b.mDataByteSize >= need;
        if (!ok) break;
        planes[c].resize(static_cast<size_t>(count));
        for (int64_t i = 0; i < count; i++) {
            const size_t k = static_cast<size_t>(i) * stride + offset;
            planes[c][i] = isFloat ? static_cast<const float*>(b.mData)[k] : static_cast<const int16_t*>(b.mData)[k] / 32768.0f;
        }
    }
    if (block) CFRelease(block);
    return ok ? count : -1;
}

// Float planes as a sample buffer of `format` (float, non-interleaved) at
// `pts`; null when it cannot be made.
CMSampleBufferRef MakeAudio(CMAudioFormatDescriptionRef format, const std::vector<const float*>& planes, int64_t count, CMTime pts) {
    std::vector<uint8_t> list(offsetof(AudioBufferList, mBuffers) + sizeof(AudioBuffer) * std::max<size_t>(1, planes.size()));
    auto* out = reinterpret_cast<AudioBufferList*>(list.data());
    out->mNumberBuffers = static_cast<UInt32>(planes.size());
    for (size_t c = 0; c < planes.size(); c++) {
        out->mBuffers[c].mNumberChannels = 1;
        out->mBuffers[c].mDataByteSize = static_cast<UInt32>(count * sizeof(float));
        out->mBuffers[c].mData = const_cast<float*>(planes[c]);
    }
    CMSampleBufferRef part = nullptr;
    if (CMAudioSampleBufferCreateWithPacketDescriptions(kCFAllocatorDefault, nullptr, false, nullptr, nullptr, format, static_cast<CMItemCount>(count), pts,
                                                        nullptr, &part) != noErr) {
        return nullptr;
    }
    // Copies the samples into the buffer's own block.
    if (CMSampleBufferSetDataBufferFromAudioBufferList(part, kCFAllocatorDefault, kCFAllocatorDefault, 0, out) != noErr) {
        CFRelease(part);
        return nullptr;
    }
    return part;
}

std::string Describe(NSError* error) {
    NSString* s = error.localizedDescription ?: @"unknown error";
    return std::string(s.UTF8String ?: "unknown error");
}

}  // namespace

@interface MagerieWindowVideoRun : NSObject <SCStreamOutput, SCStreamDelegate>
- (instancetype)initWithSettings:(const WindowVideoSettings&)settings
                         started:(IWindowVideoCapture::Started)started
                        finished:(IWindowVideoCapture::Finished)finished;
- (void)startWithWindowNumber:(CGWindowID)windowNumber;
- (void)mark;
- (void)noteTake:(double)takeMs;
- (void)stop;
- (BOOL)running;
@end

@implementation MagerieWindowVideoRun {
    WindowVideoSettings _settings;
    IWindowVideoCapture::Started _started;
    IWindowVideoCapture::Finished _finished;
    std::atomic<bool> _running;
    dispatch_queue_t _queue;
    std::unique_ptr<magerie::TakeFrameClock> _clock;  // its own lock: noted from the main thread
    // Everything below is the queue's.
    SCStream* _stream;
    AVAssetWriter* _writer;
    AVAssetWriterInput* _videoIn;
    AVAssetWriterInputPixelBufferAdaptor* _adaptor;
    AVAssetWriterInput* _audioIn;
    NSURL* _tmpURL;
    CVPixelBufferRef _last;  // the newest frame before the mark, retained
    // The frames the clock may still show (retained), by its ids.
    std::deque<std::pair<uint64_t, CVPixelBufferRef>> _held;
    uint64_t _nextId;
    std::deque<CMSampleBufferRef> _audioQueued;  // retained, waiting for the take's time
    std::unique_ptr<magerie::TakeSoundJoin> _join;  // the sound cut and joined at the holds
    CMAudioFormatDescriptionRef _audioFormat;       // the joined sound's: float, one buffer a channel
    std::vector<std::vector<float>> _planes;
    CMTime _interval;
    CMTime _markTime;        // invalid until marked
    int64_t _nextSlot;       // the next frame's index from the mark
    BOOL _stopping;
    BOOL _audioClosed;
    BOOL _done;
    std::string _stopError;  // why the stream stopped by itself
    WindowVideoResult _result;
}

- (instancetype)initWithSettings:(const WindowVideoSettings&)settings
                         started:(IWindowVideoCapture::Started)started
                        finished:(IWindowVideoCapture::Finished)finished {
    if ((self = [super init])) {
        _settings = settings;
        if (_settings.fps <= 0) _settings.fps = 60;
        _started = std::move(started);
        _finished = std::move(finished);
        _running = true;
        _queue = dispatch_queue_create("com.magerie.window-video", DISPATCH_QUEUE_SERIAL);
        _interval = CMTimeMake(1, _settings.fps);
        _clock = std::make_unique<magerie::TakeFrameClock>(_settings.fps);
        _markTime = kCMTimeInvalid;
        _result.path = settings.path;
    }
    return self;
}

- (void)dealloc {
    [self releaseFrames];
}

- (void)releaseFrames {
    if (_last) CVPixelBufferRelease(_last);
    _last = nullptr;
    for (auto& held : _held) CVPixelBufferRelease(held.second);
    _held.clear();
    for (CMSampleBufferRef sample : _audioQueued) CFRelease(sample);
    _audioQueued.clear();
    if (_audioFormat) CFRelease(_audioFormat);
    _audioFormat = nullptr;
}

- (BOOL)running {
    return _running.load();
}

// Main thread, from Start.
- (void)startWithWindowNumber:(CGWindowID)windowNumber {
    [SCShareableContent getCurrentProcessShareableContentWithCompletionHandler:^(SCShareableContent* content, NSError* error) {
        dispatch_async(self->_queue, ^{
            [self setUpWithContent:content error:error windowNumber:windowNumber];
        });
    }];
}

- (void)postStarted:(bool)ok error:(const std::string&)error {
    auto started = _started;
    magerie::MainThreadQueue::Post([started, ok, error] {
        if (started) started(ok, error);
    });
}

- (void)setUpWithContent:(SCShareableContent*)content error:(NSError*)error windowNumber:(CGWindowID)windowNumber {
    if (_stopping) {
        [self finishWithError:"Stopped before the capture started"];
        return;
    }
    if (!content) {
        [self failStart:"This window cannot be captured: " + Describe(error)];
        return;
    }
    SCWindow* window = nil;
    for (SCWindow* w in content.windows) {
        if (w.windowID == windowNumber) {
            window = w;
            break;
        }
    }
    if (!window) {
        [self failStart:"This window cannot be captured (is it on screen?)"];
        return;
    }
    SCContentFilter* filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:window];
    const double scale = _settings.fullDetail ? std::max(1.0f, filter.pointPixelScale) : 1.0;
    double w = filter.contentRect.size.width * scale, h = filter.contentRect.size.height * scale;
    if (w > kMaxWidth || h > kMaxHeight) {
        const double fit = std::min(kMaxWidth / w, kMaxHeight / h);
        w *= fit;
        h *= fit;
    }
    const int width = Even(w), height = Even(h);
    _result.width = width;
    _result.height = height;

    SCStreamConfiguration* config = [[SCStreamConfiguration alloc] init];
    config.width = width;
    config.height = height;
    config.minimumFrameInterval = _interval;
    config.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange;
    config.colorMatrix = kCGDisplayStreamYCbCrMatrix_ITU_R_709_2;
    config.colorSpaceName = kCGColorSpaceSRGB;
    config.showsCursor = NO;
    config.queueDepth = 6;
    config.scalesToFit = YES;
    config.ignoreShadowsSingleWindow = YES;
    config.shouldBeOpaque = YES;
    config.presenterOverlayPrivacyAlertSetting = SCPresenterOverlayAlertSettingNever;
    config.capturesAudio = _settings.audio;
    config.excludesCurrentProcessAudio = NO;
    config.sampleRate = 48000;
    config.channelCount = 2;

    // Written beside the file, renamed over it at the end: a capture cut
    // short never leaves half a video under the take's name.
    NSString* finalPath = @(_settings.path.c_str());
    NSString* dir = finalPath.stringByDeletingLastPathComponent;
    [[NSFileManager defaultManager] createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:nil error:nil];
    _tmpURL = [NSURL fileURLWithPath:[dir stringByAppendingPathComponent:[NSString stringWithFormat:@".%@.writing.mp4", finalPath.lastPathComponent.stringByDeletingPathExtension]]];
    [[NSFileManager defaultManager] removeItemAtURL:_tmpURL error:nil];
    NSError* werr = nil;
    _writer = [AVAssetWriter assetWriterWithURL:_tmpURL fileType:AVFileTypeMPEG4 error:&werr];
    if (!_writer) {
        [self failStart:"The video file could not be made: " + Describe(werr)];
        return;
    }
    const double bitrate = std::min(80e6, std::max(4e6, width * static_cast<double>(height) * _settings.fps * 0.1));
    NSDictionary* video = @{
        AVVideoCodecKey: AVVideoCodecTypeH264,
        AVVideoWidthKey: @(width),
        AVVideoHeightKey: @(height),
        AVVideoCompressionPropertiesKey: @{
            AVVideoAverageBitRateKey: @(bitrate),
            AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
            AVVideoExpectedSourceFrameRateKey: @(_settings.fps),
            AVVideoMaxKeyFrameIntervalKey: @(_settings.fps * 2),
        },
        AVVideoColorPropertiesKey: @{
            AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
            AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
            AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
        },
    };
    _videoIn = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:video];
    _videoIn.expectsMediaDataInRealTime = YES;
    if (![_writer canAddInput:_videoIn]) {
        [self failStart:"The video encoder refused the window's size"];
        return;
    }
    [_writer addInput:_videoIn];
    _adaptor = [AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:_videoIn sourcePixelBufferAttributes:nil];
    if (_settings.audio) {
        _audioIn = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeAudio
                                                      outputSettings:@{
                                                          AVFormatIDKey: @(kAudioFormatMPEG4AAC),
                                                          AVNumberOfChannelsKey: @2,
                                                          AVSampleRateKey: @48000,
                                                          AVEncoderBitRateKey: @192000,
                                                      }];
        _audioIn.expectsMediaDataInRealTime = YES;
        if ([_writer canAddInput:_audioIn]) [_writer addInput:_audioIn];
        else _audioIn = nil;
    }
    if (![_writer startWriting]) {
        [self failStart:"The video file could not be written: " + Describe(_writer.error)];
        return;
    }

    _stream = [[SCStream alloc] initWithFilter:filter configuration:config delegate:self];
    NSError* oerr = nil;
    if (![_stream addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:_queue error:&oerr]) {
        [self failStart:"The window capture could not start: " + Describe(oerr)];
        return;
    }
    if (_audioIn && ![_stream addStreamOutput:self type:SCStreamOutputTypeAudio sampleHandlerQueue:_queue error:&oerr]) {
        [_writer cancelWriting];
        _audioIn = nil;
        [self failStart:"The app's sound could not be captured: " + Describe(oerr)];
        return;
    }
    [_stream startCaptureWithCompletionHandler:^(NSError* serr) {
        dispatch_async(self->_queue, ^{
            if (serr) {
                self->_stream = nil;
                [self failStart:"The window capture could not start: " + Describe(serr)];
                return;
            }
            [self postStarted:true error:""];
        });
    }];
}

- (void)failStart:(const std::string&)error {
    if (_writer && _writer.status == AVAssetWriterStatusWriting) [_writer cancelWriting];
    if (_tmpURL) [[NSFileManager defaultManager] removeItemAtURL:_tmpURL error:nil];
    _done = YES;
    _running = false;
    [self postStarted:false error:error];
}

// Main thread.
- (void)mark {
    // ScreenCaptureKit's sample times are on the host clock.
    const CMTime now = CMClockGetTime(CMClockGetHostTimeClock());
    const int64_t nowNs = HostNs(now);
    _clock->Note(nowNs, 0);
    dispatch_async(_queue, ^{
        if (self->_done || self->_stopping || CMTIME_IS_VALID(self->_markTime) || !self->_writer) return;
        self->_markTime = now;
        [self->_writer startSessionAtSourceTime:now];
        self->_nextSlot = 0;
        // The window as it is at the mark is the first frame.
        if (self->_last) {
            [self queueFrame:self->_last at:nowNs];
            CVPixelBufferRelease(self->_last);
            self->_last = nullptr;
        }
        [self place];
    });
}

// Main thread, each frame of the play.
- (void)noteTake:(double)takeMs {
    _clock->Note(HostNowNs(), takeMs);
    dispatch_async(_queue, ^{
        if (self->_done || self->_stopping || !CMTIME_IS_VALID(self->_markTime)) return;
        [self place];
    });
}

// A captured frame for the clock to place (retained here until released).
- (void)queueFrame:(CVPixelBufferRef)buffer at:(int64_t)hostNs {
    CVPixelBufferRetain(buffer);
    const uint64_t id = _nextId++;
    _held.emplace_back(id, buffer);
    _clock->Frame(hostNs, id);
}

- (CVPixelBufferRef)heldFrame:(uint64_t)id {
    for (auto& held : _held) {
        if (held.first == id) return held.second;
    }
    return nullptr;
}

- (void)releaseFrame:(uint64_t)id {
    for (auto it = _held.begin(); it != _held.end(); ++it) {
        if (it->first != id) continue;
        CVPixelBufferRelease(it->second);
        _held.erase(it);
        return;
    }
}

// Write the output frames the take's clock has reached, and the sound.
- (void)place {
    __unsafe_unretained MagerieWindowVideoRun* run = self;
    _clock->Place([run](uint64_t id, int64_t count) { [run showFrame:id count:count]; },
                  [run](uint64_t id) { [run releaseFrame:id]; });
    [self placeAudio];
}

- (void)showFrame:(uint64_t)id count:(int64_t)count {
    CVPixelBufferRef buffer = [self heldFrame:id];
    if (!buffer) {
        _nextSlot += count;
        _result.dropped += count;
        return;
    }
    for (int64_t i = 0; i < count; i++) [self appendBuffer:buffer];
}

- (CMTime)slotTime:(int64_t)slot {
    return CMTimeAdd(_markTime, CMTimeMultiply(_interval, static_cast<int32_t>(slot)));
}

- (void)appendBuffer:(CVPixelBufferRef)buffer {
    const CMTime at = [self slotTime:_nextSlot];
    _nextSlot++;
    if (!_videoIn.readyForMoreMediaData || ![_adaptor appendPixelBuffer:buffer withPresentationTime:at]) {
        _result.dropped++;
        return;
    }
    _result.frames++;
}

- (void)stream:(SCStream*)stream didOutputSampleBuffer:(CMSampleBufferRef)sample ofType:(SCStreamOutputType)type {
    if (_done || !CMSampleBufferIsValid(sample)) return;
    if (type == SCStreamOutputTypeAudio) {
        [self takeAudio:sample];
        return;
    }
    if (type != SCStreamOutputTypeScreen) return;
    CFArrayRef infos = CMSampleBufferGetSampleAttachmentsArray(sample, false);
    if (!infos || CFArrayGetCount(infos) == 0) return;
    NSDictionary* info = (__bridge NSDictionary*)CFArrayGetValueAtIndex(infos, 0);
    const SCFrameStatus status = static_cast<SCFrameStatus>([info[SCStreamFrameInfoStatus] integerValue]);
    if (status != SCFrameStatusComplete && status != SCFrameStatusStarted) return;
    CVPixelBufferRef buffer = CMSampleBufferGetImageBuffer(sample);
    if (!buffer) return;
    if (_stopping) return;
    if (CMTIME_IS_VALID(_markTime)) {
        _result.newFrames++;
        [self queueFrame:buffer at:HostNs(CMSampleBufferGetPresentationTimeStamp(sample))];
        [self place];
        return;
    }
    // Before the mark only the newest frame counts: the video's first.
    CVPixelBufferRetain(buffer);
    if (_last) CVPixelBufferRelease(_last);
    _last = buffer;
}

- (void)takeAudio:(CMSampleBufferRef)sample {
    if (!_audioIn || !CMTIME_IS_VALID(_markTime) || _audioClosed) return;
    // A block from before the mark: the clock holds its part before the
    // take's start (no sound goes in from before it).
    CFRetain(sample);
    _audioQueued.push_back(sample);
    [self placeAudio];
}

// The sound the take's clock has reached: the samples heard while it moved,
// each at its take time (a hold's are left out).
- (void)placeAudio {
    [self placeAudioEnding:NO];
}

// Ending: the take's clock is noted no more, so the sound up to its last
// note goes in and the rest is after the end.
- (void)placeAudioEnding:(BOOL)ending {
    const int64_t endNs = ending ? _clock->LastHostNs() : 0;
    __unsafe_unretained MagerieWindowVideoRun* run = self;
    const magerie::TakeSoundJoin::Out out = [run](const std::vector<const float*>& planes, int64_t count) { [run writeAudio:planes count:count]; };
    while (!_audioQueued.empty()) {
        CMSampleBufferRef sample = _audioQueued.front();
        const int64_t count = ReadPlanes(sample, _planes);
        if (count > 0 && ![self joinFor:sample]) {
            _result.audioDropped += count;
        } else if (count > 0 && _join->Channels() == static_cast<int>(_planes.size())) {
            std::vector<const float*> planes;
            for (const auto& p : _planes) planes.push_back(p.data());
            if (!_join->Add(*_clock, HostNs(CMSampleBufferGetPresentationTimeStamp(sample)), planes, count, out, endNs)) break;
        } else if (count != 0) {
            _result.audioDropped += std::max<int64_t>(0, CMSampleBufferGetNumSamples(sample));
        }
        _audioQueued.pop_front();
        CFRelease(sample);
    }
    if (ending && _join) _join->Finish(out);
}

// The joiner and the written sound's format, from the first block's.
- (BOOL)joinFor:(CMSampleBufferRef)sample {
    if (_join) return YES;
    const AudioStreamBasicDescription* in = CMAudioFormatDescriptionGetStreamBasicDescription(CMSampleBufferGetFormatDescription(sample));
    if (!in || in->mSampleRate <= 0 || in->mChannelsPerFrame == 0) return NO;
    AudioStreamBasicDescription asbd = {};
    asbd.mSampleRate = in->mSampleRate;
    asbd.mFormatID = kAudioFormatLinearPCM;
    asbd.mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked | kAudioFormatFlagIsNonInterleaved;
    asbd.mBytesPerPacket = asbd.mBytesPerFrame = sizeof(float);
    asbd.mFramesPerPacket = 1;
    asbd.mChannelsPerFrame = in->mChannelsPerFrame;
    asbd.mBitsPerChannel = 32;
    if (CMAudioFormatDescriptionCreate(kCFAllocatorDefault, &asbd, 0, nullptr, 0, nullptr, nullptr, &_audioFormat) != noErr) return NO;
    _join = std::make_unique<magerie::TakeSoundJoin>(static_cast<int>(in->mChannelsPerFrame), in->mSampleRate);
    return YES;
}

// The joined sound's next samples, at their place from the mark.
- (void)writeAudio:(const std::vector<const float*>&)planes count:(int64_t)count {
    const double rate = _join->Rate();
    const int64_t at = _join->Written();  // before these
    CMSampleBufferRef part = MakeAudio(_audioFormat, planes, count, CMTimeAdd(_markTime, CMTimeMake(at, static_cast<int32_t>(rate))));
    if (part && _audioIn.readyForMoreMediaData && [_audioIn appendSampleBuffer:part]) {
        _result.audioFrames += count;
    } else {
        _result.audioDropped += count;
    }
    if (part) CFRelease(part);
}

- (void)stream:(SCStream*)stream didStopWithError:(NSError*)error {
    dispatch_async(_queue, ^{
        if (self->_done || self->_stopping) return;
        // The window went away, or the system stopped the capture: what was
        // written is kept.
        self->_stopError = "The window capture stopped: " + Describe(error);
        self->_stream = nil;
        [self stopNow];
    });
}

// Main thread.
- (void)stop {
    dispatch_async(_queue, ^{
        [self stopNow];
    });
}

- (void)stopNow {
    if (_done || _stopping) return;
    _stopping = YES;
    if (!_writer) return;  // setUp is still to come: it ends the run
    SCStream* stream = _stream;
    _stream = nil;
    void (^finish)(void) = ^{
        dispatch_async(self->_queue, ^{
            [self finish];
        });
    };
    if (stream) {
        // The frames stop now; the sound runs on a moment for its tail.
        const int64_t tail = CMTIME_IS_VALID(_markTime) && _audioIn ? kAudioTailNs : 0;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, tail), _queue, ^{
            [stream stopCaptureWithCompletionHandler:^(NSError*) {
                finish();
            }];
        });
    } else {
        finish();
    }
}

- (void)finish {
    if (_done) return;
    if (!CMTIME_IS_VALID(_markTime)) {
        [self finishWithError:"Stopped before the take played"];
        return;
    }
    // The video ends at the take's last noted time: the frames and sound
    // the notes reach go in, the rest came after the end.
    _audioClosed = YES;
    [self placeAudioEnding:YES];
    __unsafe_unretained MagerieWindowVideoRun* run = self;
    _clock->Finish(_clock->LastTakeMs(), [run](uint64_t id, int64_t count) { [run showFrame:id count:count]; },
                   [run](uint64_t id) { [run releaseFrame:id]; });
    _result.seconds = static_cast<double>(_nextSlot) / _settings.fps;
    [_videoIn markAsFinished];
    [_audioIn markAsFinished];
    [_writer endSessionAtSourceTime:[self slotTime:_nextSlot]];
    [_writer finishWritingWithCompletionHandler:^{
        dispatch_async(self->_queue, ^{
            [self wrote];
        });
    }];
}

- (void)wrote {
    if (_writer.status != AVAssetWriterStatusCompleted) {
        [self finishWithError:"The video could not be written: " + Describe(_writer.error)];
        return;
    }
    NSFileManager* fm = [NSFileManager defaultManager];
    NSURL* finalURL = [NSURL fileURLWithPath:@(_settings.path.c_str())];
    NSError* merr = nil;
    if ([fm fileExistsAtPath:finalURL.path]) [fm removeItemAtURL:finalURL error:nil];
    if (![fm moveItemAtURL:_tmpURL toURL:finalURL error:&merr]) {
        [self finishWithError:"The video could not be saved: " + Describe(merr)];
        return;
    }
    _result.ok = true;
    _result.error = _stopError;
    [self post];
}

- (void)finishWithError:(const std::string&)error {
    if (_writer && _writer.status == AVAssetWriterStatusWriting) [_writer cancelWriting];
    if (_tmpURL) [[NSFileManager defaultManager] removeItemAtURL:_tmpURL error:nil];
    _result.ok = false;
    _result.error = error;
    [self post];
}

- (void)post {
    _done = YES;
    _writer = nil;
    _videoIn = nil;
    _audioIn = nil;
    _adaptor = nil;
    [self releaseFrames];
    _running = false;
    auto finished = _finished;
    const WindowVideoResult result = _result;
    magerie::MainThreadQueue::Post([finished, result] {
        if (finished) finished(result);
    });
}

@end

namespace magerie {

namespace {

class AppleWindowVideo final : public IWindowVideoCapture {
public:
    explicit AppleWindowVideo(NSWindow* window) : _window(window) {}
    ~AppleWindowVideo() override {
        // The run finishes its file on its own queue; its callbacks are the
        // export's, which guards them.
        if (_run) [_run stop];
    }

    bool Start(const WindowVideoSettings& settings, Started started, Finished finished, std::string* error) override {
        if (_run && [_run running]) {
            if (error) *error = "A capture runs already";
            return false;
        }
        NSWindow* window = _window;
        if (!window || window.windowNumber <= 0) {
            if (error) *error = "This window cannot be captured";
            return false;
        }
        // AppKit's titlebar view (the traffic lights) goes while the capture
        // runs: on macOS 26 a captured window's traffic lights come out as
        // the system's sharing pill in the frames. The app draws its own
        // titlebar, which stays; the view comes back when the capture ends.
        __weak NSView* titlebar = [window standardWindowButton:NSWindowCloseButton].superview;
        const bool hid = titlebar && !titlebar.hidden;
        if (hid) titlebar.hidden = YES;
        auto restore = [titlebar, hid] {
            NSView* view = titlebar;
            if (hid && view) view.hidden = NO;
        };
        Started onStarted = [started = std::move(started), restore](bool ok, const std::string& e) {
            if (!ok) restore();
            if (started) started(ok, e);
        };
        Finished onFinished = [finished = std::move(finished), restore](const WindowVideoResult& r) {
            restore();
            if (finished) finished(r);
        };
        _run = [[MagerieWindowVideoRun alloc] initWithSettings:settings started:std::move(onStarted) finished:std::move(onFinished)];
        [_run startWithWindowNumber:static_cast<CGWindowID>(window.windowNumber)];
        return true;
    }
    void Mark() override { [_run mark]; }
    void NoteTake(double takeMs) override { [_run noteTake:takeMs]; }
    void Stop() override { [_run stop]; }
    bool IsRunning() const override { return _run && [_run running]; }

private:
    __weak NSWindow* _window;
    MagerieWindowVideoRun* _run = nil;
};

}  // namespace

std::unique_ptr<IWindowVideoCapture> MakeAppleWindowVideo(void* window) {
    return std::make_unique<AppleWindowVideo>((__bridge NSWindow*)window);
}

}  // namespace magerie
