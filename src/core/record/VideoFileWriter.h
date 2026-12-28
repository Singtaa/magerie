#pragma once

// A video file written frame by frame, offline: a headless export's frames
// (OffscreenTakeVideo.h) go to the platform's encoder as fast as the app
// draws them, and the encoder never drops one (it waits instead). macOS:
// AVAssetWriter, H.264 in an .mp4 (platform/apple/macos/
// AppleVideoFileWriter.mm), its frames drawn by the GPU into the encoder's
// own buffers (FrameBuffer, AppendBuffer), and the sound of what played
// as an AAC track beside it (AppendAudio, Headless H3). Windows has none
// yet. Main thread.

#include <cstdint>
#include <functional>
#include <memory>
#include <string>

namespace magerie {

struct VideoFileSpec {
    std::string path;  // the .mp4, written beside itself and renamed there at the end
    int width = 0;     // even
    int height = 0;    // even
    int fps = 60;
    int audioRate = 0; // the sound's sample rate, stereo, as AAC; 0: no sound track
};

class IVideoFileWriter {
public:
    using Done = std::function<void(bool ok, const std::string& error)>;

    virtual ~IVideoFileWriter() = default;

    // Begin the file. False with `error` when it cannot be made.
    virtual bool Open(const VideoFileSpec& spec, std::string* error) = 0;
    // Frame `index`, shown at index / fps: BGRA8 rows `stride` bytes apart,
    // the spec's width and height. Waits for the encoder. False with `error`
    // when the encoder failed.
    virtual bool Append(int64_t index, const uint8_t* bgra, int stride, std::string* error) = 0;
    // A buffer of the encoder's own for a frame the GPU draws into
    // (IRenderer::CaptureNextFrame): on the Mac a CVPixelBufferRef, BGRA8,
    // IOSurface-backed, Metal-compatible, the spec's size, released with the
    // pointer. Null where the writer has none, or before Open: the frame's
    // bytes go to Append instead.
    virtual std::shared_ptr<void> FrameBuffer() { return nullptr; }
    // Frame `index` from a FrameBuffer buffer the GPU has finished drawing.
    // One buffer can be appended again (a frame held over several). Waits
    // for the encoder, as Append does.
    virtual bool AppendBuffer(int64_t index, const std::shared_ptr<void>& buffer, std::string* error) {
        (void)index;
        (void)buffer;
        if (error) *error = "The video encoder takes no GPU frames";
        return false;
    }
    // The sound's sample frames from `first` (at first / audioRate), stereo
    // float32 interleaved, `frames` of them. In order, after the frames
    // before them, as the video's go. False with `error` when the encoder
    // failed, or the spec has no sound track.
    virtual bool AppendAudio(int64_t first, const float* stereo, int frames, std::string* error) {
        (void)first;
        (void)stereo;
        (void)frames;
        if (error) *error = "The video encoder takes no sound";
        return false;
    }
    // The sound is complete: no more after this. The encoder flushes what
    // it holds back (AAC keeps about 43 ms), so call it before the video's
    // last frames: the writer interleaves the two, and holds a frame past
    // the sound it has (the last frames once waited 10 s for it).
    virtual void FinishAudio() {}
    // End the file at frame `frames` (its length); done on the main thread
    // once it is written and renamed into place.
    virtual void Finish(int64_t frames, Done done) = 0;
    // Drop the file, written or not.
    virtual void Cancel() = 0;
};

// The platform's writer; null where it has none.
std::unique_ptr<IVideoFileWriter> CreateVideoFileWriter();

}  // namespace magerie
