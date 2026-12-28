#pragma once

// A replay's video from the app's own frames, with no window to capture
// (docs/design/record-mode.md, "Headless export"): the headless app steps
// the take one frame of the video at a time (App::StepFrame) and draws it;
// the GPU copies the frame straight into one of the encoder's buffers
// (ArmGpuFrame, IRenderer::CaptureNextFrame), or where it cannot, the app
// reads it back and hands its bytes here (Frame). The step does not wait for
// the copy: the next step's frame waits for it, so the GPU draws one frame
// while the app updates the next. Its frames are on the take's clock, as a
// window capture's are (TakeFrameClock.h): output frame n, at n / fps of
// take time, is the newest frame drawn at or before it, so a gate's hold
// (the board catching up) adds none. Faster or slower than real time, the
// video is the same. Its sound (Headless H3, with the settings' `audio`)
// is what the app's sessions played over each step's take time, mixed by
// the app and handed here (Sound), on the same clock.
//
// TakeExport drives it as it drives a window capture; Stepped() tells it
// the frames come from the steps. Main thread.

#include "record/VideoFileWriter.h"
#include "record/WindowVideo.h"

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace magerie {

class IRenderer;

class OffscreenTakeVideo final : public IWindowVideoCapture {
public:
    using MakeWriter = std::function<std::unique_ptr<IVideoFileWriter>()>;
    explicit OffscreenTakeVideo(MakeWriter makeWriter);
    ~OffscreenTakeVideo() override;

    bool Start(const WindowVideoSettings& settings, Started started, Finished finished, std::string* error) override;
    void Mark() override;
    void NoteTake(double takeMs) override;
    void Stop() override;
    bool IsRunning() const override { return _running; }
    bool Stepped() const override { return true; }

    // The frames' size the take needs (its window points x scale, even): a
    // board drawn at another size fails the export, saying so.
    void Expect(int width, int height) {
        _expectWidth = width;
        _expectHeight = height;
    }
    // A step's length, take time: one frame of the video.
    double StepMs() const { return 1000.0 / _fps; }
    // The frame the app drew this step (BGRA8 rows, tightly packed,
    // physical pixels), at the take time last noted. Before the mark, and
    // after the stop, it is not the video's.
    void Frame(const uint8_t* bgra, int width, int height);
    // The step about to draw: its frame goes from the GPU into an encoder
    // buffer, with no readback. `width`, `height`: the frame the renderer
    // draws, in pixels. False where the writer or the renderer has none (the
    // step reads its frame back for Frame).
    bool ArmGpuFrame(IRenderer& renderer, int width, int height);
    // The armed step drew its frame (`drawn`), at the take time last noted,
    // or drew none (the held frame stays). Before the mark it is not the
    // video's.
    void GpuFrameDrawn(bool drawn);
    // A step that could not make its frame (it threw, or the readback
    // failed): the export ends as failed, saying why, and the app stops
    // stepping.
    void Abort(const std::string& error) { Fail(error); }
    // A step drew without `sessions` video sessions' frames for its time.
    void NoteVideoLate(int sessions) { _result.videoLate += sessions; }
    // The sound's sample rate (stereo).
    static constexpr int kSoundRate = 48000;
    // Sample frames of sound the video needs now, to the take time last
    // noted: what the steps since the last Sound played. 0 before the mark,
    // before the file opens, and with no sound track.
    int SoundFramesDue() const;
    // That sound, stereo float32 interleaved: the next `frames` of the
    // track.
    void Sound(const float* stereo, int frames);

private:
    // A frame drawn into an encoder buffer, complete when the GPU says so
    // (on its own thread). In the .cpp.
    struct GpuFrame;

    // The writer open at the frames' size (even), the first time; false
    // (the export failed, saying why) when it cannot be.
    bool OpenAt(int w, int h);
    // The held GPU frame complete and the export's size; false (the export
    // failed) when it is not.
    bool HeldGpuReady();
    // The video's length once the held frame shows to `takeMs` (at least
    // one frame, with `atLeastOne`): WriteHeldTo writes to it.
    int64_t FramesTo(double takeMs, bool atLeastOne) const;
    void WriteHeldTo(double takeMs, bool atLeastOne);
    void Fail(const std::string& error);
    void Post(const WindowVideoResult& result);

    MakeWriter _makeWriter;
    std::unique_ptr<IVideoFileWriter> _writer;
    WindowVideoSettings _settings;
    Finished _finished;
    int _fps = 60;
    bool _running = false;
    bool _marked = false;
    bool _opened = false;
    double _takeMs = 0;
    // The newest frame, shown until a later one's take time: its bytes
    // (read back) or its encoder buffer (drawn by the GPU).
    std::vector<uint8_t> _held;
    std::shared_ptr<GpuFrame> _heldGpu;
    std::shared_ptr<GpuFrame> _armed;  // this step's, until it has drawn
    int _heldWidth = 0, _heldHeight = 0;
    int _expectWidth = 0, _expectHeight = 0;
    WindowVideoResult _result;
    // The writer's callback holds a weak copy.
    std::shared_ptr<int> _alive;
};

}  // namespace magerie
