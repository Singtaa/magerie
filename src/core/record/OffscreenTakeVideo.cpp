#include "record/OffscreenTakeVideo.h"

#include "async/MainThreadQueue.h"
#include "renderer/IRenderer.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstring>
#include <mutex>

namespace magerie {

namespace {

// A frame drawn within this of an output frame's time is that frame's: the
// steps' take times round to the nanosecond.
constexpr double kAtMs = 0.01;

// How long a frame waits for its GPU copy before the export calls it failed
// (a frame's copy takes well under a millisecond).
constexpr auto kGpuWait = std::chrono::seconds(10);

}  // namespace

struct OffscreenTakeVideo::GpuFrame {
    enum class State { Pending, Done, Failed };
    std::shared_ptr<void> buffer;
    std::mutex mutex;
    std::condition_variable changed;
    State state = State::Pending;
    int width = 0, height = 0;
};

OffscreenTakeVideo::OffscreenTakeVideo(MakeWriter makeWriter) : _makeWriter(std::move(makeWriter)), _alive(std::make_shared<int>(0)) {}

OffscreenTakeVideo::~OffscreenTakeVideo() {
    _alive.reset();
    if (_writer) _writer->Cancel();
}

bool OffscreenTakeVideo::Start(const WindowVideoSettings& settings, Started started, Finished finished, std::string* error) {
    if (_running) {
        if (error) *error = "A capture runs already";
        return false;
    }
    _writer = _makeWriter ? _makeWriter() : nullptr;
    if (!_writer) {
        if (error) *error = "Video files cannot be written here yet";
        return false;
    }
    _settings = settings;
    _fps = settings.fps > 0 ? settings.fps : 60;
    _finished = std::move(finished);
    _running = true;
    _marked = _opened = false;
    _takeMs = 0;
    _held.clear();
    _heldGpu.reset();
    _armed.reset();
    _heldWidth = _heldHeight = 0;
    _result = WindowVideoResult();
    _result.path = settings.path;
    MainThreadQueue::Post([started = std::move(started)] {
        if (started) started(true, "");
    });
    return true;
}

void OffscreenTakeVideo::Mark() {
    if (!_running || _marked) return;
    _marked = true;
    _takeMs = 0;
}

void OffscreenTakeVideo::NoteTake(double takeMs) {
    if (_running && _marked) _takeMs = std::max(_takeMs, takeMs);
}

void OffscreenTakeVideo::Frame(const uint8_t* bgra, int width, int height) {
    if (!_running || !_marked || !bgra || width < 2 || height < 2) return;
    // H.264 wants even sides: the odd last column or row is left out.
    const int w = width - (width & 1);
    const int h = height - (height & 1);
    if (!OpenAt(w, h)) return;
    // The frames before this one's time show the one before it.
    WriteHeldTo(_takeMs, false);
    if (!_running) return;
    _heldGpu.reset();
    _held.resize(static_cast<size_t>(w) * h * 4);
    for (int y = 0; y < h; y++) {
        std::memcpy(_held.data() + static_cast<size_t>(y) * w * 4, bgra + static_cast<size_t>(y) * width * 4, static_cast<size_t>(w) * 4);
    }
    _heldWidth = w;
    _heldHeight = h;
    _result.newFrames++;
    _result.readBack++;
}

bool OffscreenTakeVideo::ArmGpuFrame(IRenderer& renderer, int width, int height) {
    _armed.reset();
    // Before the mark too: the step that plays the take's first frame marks
    // it as it updates, after this.
    if (!_running || width < 2 || height < 2) return false;
    if (!OpenAt(width - (width & 1), height - (height & 1))) return false;
    std::shared_ptr<void> buffer = _writer->FrameBuffer();
    if (!buffer) return false;
    auto frame = std::make_shared<GpuFrame>();
    frame->buffer = std::move(buffer);
    const bool armed = renderer.CaptureNextFrame(frame->buffer.get(), [frame](bool ok, int w, int h) {
        {
            std::lock_guard<std::mutex> lock(frame->mutex);
            frame->state = ok ? GpuFrame::State::Done : GpuFrame::State::Failed;
            frame->width = w - (w & 1);
            frame->height = h - (h & 1);
        }
        frame->changed.notify_all();
    });
    if (!armed) return false;
    _armed = std::move(frame);
    return true;
}

void OffscreenTakeVideo::GpuFrameDrawn(bool drawn) {
    std::shared_ptr<GpuFrame> frame = std::move(_armed);
    if (!frame || !drawn || !_running || !_marked) return;
    {
        // One that could not be copied says so now, not a frame later.
        std::lock_guard<std::mutex> lock(frame->mutex);
        if (frame->state == GpuFrame::State::Failed) {
            Fail("The board's frame could not be drawn into the video");
            return;
        }
    }
    // The frames before this one's time show the one before it.
    WriteHeldTo(_takeMs, false);
    if (!_running) return;
    _held.clear();
    _heldGpu = std::move(frame);
    _heldWidth = _result.width;
    _heldHeight = _result.height;
    _result.newFrames++;
}

bool OffscreenTakeVideo::HeldGpuReady() {
    GpuFrame& frame = *_heldGpu;
    std::unique_lock<std::mutex> lock(frame.mutex);
    const bool settled = frame.changed.wait_for(lock, kGpuWait, [&] { return frame.state != GpuFrame::State::Pending; });
    const GpuFrame::State state = frame.state;
    const bool sized = frame.width == _result.width && frame.height == _result.height;
    lock.unlock();
    if (!settled || state != GpuFrame::State::Done) {
        Fail("The board's frame could not be drawn into the video");
        return false;
    }
    if (!sized) {
        Fail("The board's size changed during the export");
        return false;
    }
    return true;
}

bool OffscreenTakeVideo::OpenAt(int w, int h) {
    if (!_opened) {
        if (_expectWidth > 0 && (w != _expectWidth || h != _expectHeight)) {
            Fail("The board is drawn at " + std::to_string(w) + " x " + std::to_string(h) + ", the take needs " + std::to_string(_expectWidth) + " x " +
                 std::to_string(_expectHeight) + ". Start Magerie at the take's size: magerie export-take does.");
            return false;
        }
        VideoFileSpec spec;
        spec.path = _settings.path;
        spec.width = w;
        spec.height = h;
        spec.fps = _fps;
        spec.audioRate = _settings.audio ? kSoundRate : 0;
        std::string error;
        if (!_writer->Open(spec, &error)) {
            Fail(error.empty() ? "The video file could not be made" : error);
            return false;
        }
        _opened = true;
        _result.width = w;
        _result.height = h;
    } else if (w != _result.width || h != _result.height) {
        Fail("The board's size changed during the export");
        return false;
    }
    return true;
}

int64_t OffscreenTakeVideo::FramesTo(double takeMs, bool atLeastOne) const {
    int64_t n = _result.frames;
    while ((n * 1000.0 / _fps < takeMs - kAtMs) || (atLeastOne && n == 0)) n++;
    return n;
}

void OffscreenTakeVideo::WriteHeldTo(double takeMs, bool atLeastOne) {
    if (_held.empty() && !_heldGpu) return;
    const int64_t to = FramesTo(takeMs, atLeastOne);
    if (_heldGpu && _result.frames < to && !HeldGpuReady()) return;
    while (_result.frames < to) {
        std::string error;
        const bool ok = _heldGpu ? _writer->AppendBuffer(_result.frames, _heldGpu->buffer, &error)
                                 : _writer->Append(_result.frames, _held.data(), _heldWidth * 4, &error);
        if (!ok) {
            Fail(error.empty() ? "The video encoder failed" : error);
            return;
        }
        _result.frames++;
    }
}

int OffscreenTakeVideo::SoundFramesDue() const {
    if (!_running || !_marked || !_opened || !_settings.audio) return 0;
    const int64_t due = static_cast<int64_t>(std::llround(_takeMs * kSoundRate / 1000.0)) - _result.audioFrames;
    return static_cast<int>(std::max<int64_t>(0, due));
}

void OffscreenTakeVideo::Sound(const float* stereo, int frames) {
    if (!_running || !_opened || !_settings.audio || frames <= 0) return;
    std::string error;
    if (!_writer->AppendAudio(_result.audioFrames, stereo, frames, &error)) {
        Fail(error.empty() ? "The video encoder failed" : error);
        return;
    }
    _result.audioFrames += frames;
}

void OffscreenTakeVideo::Stop() {
    if (!_running) return;
    if (!_marked || !_opened || (_held.empty() && !_heldGpu)) {
        Fail("Stopped before the take played");
        return;
    }
    // The sound runs to the video's end, and is complete before its last
    // frames go in (IVideoFileWriter::FinishAudio): the last step's, which
    // the stop came in before the app mixed, is silence.
    if (_settings.audio) {
        const int64_t frames = FramesTo(_takeMs, true);
        const int64_t end = static_cast<int64_t>(std::llround(static_cast<double>(frames) * kSoundRate / _fps));
        if (end > _result.audioFrames) {
            std::vector<float> silence(static_cast<size_t>(end - _result.audioFrames) * 2, 0.0f);
            Sound(silence.data(), static_cast<int>(end - _result.audioFrames));
            if (!_running) return;
        }
        _writer->FinishAudio();
    }
    // The video runs to the take's last noted time: the last frame shows
    // to it.
    WriteHeldTo(_takeMs, true);
    if (!_running) return;
    _running = false;
    _held.clear();
    _heldGpu.reset();
    _armed.reset();
    _result.seconds = static_cast<double>(_result.frames) / _fps;
    std::weak_ptr<int> alive = _alive;
    _writer->Finish(_result.frames, [this, alive](bool ok, const std::string& error) {
        if (!alive.lock()) return;
        WindowVideoResult r = _result;
        r.ok = ok;
        if (!ok) r.error = error.empty() ? "The video could not be written" : error;
        _writer.reset();
        Post(r);
    });
}

void OffscreenTakeVideo::Fail(const std::string& error) {
    if (!_running) return;
    _running = false;
    _held.clear();
    _heldGpu.reset();
    _armed.reset();
    if (_writer) _writer->Cancel();
    _writer.reset();
    WindowVideoResult r = _result;
    r.ok = false;
    r.error = error;
    Post(r);
}

void OffscreenTakeVideo::Post(const WindowVideoResult& result) {
    // Never inside a call, as a platform capture's.
    MainThreadQueue::Post([finished = _finished, result] {
        if (finished) finished(result);
    });
}

}  // namespace magerie
