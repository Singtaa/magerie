#pragma once

// A video of the app's own window (docs/design/record-mode.md section 5),
// the platform's: macOS captures it with ScreenCaptureKit into AVAssetWriter
// (platform/apple/macos/AppleWindowVideo.mm), H.264 video and the app's
// sound as an AAC track in one .mp4. Windows captures it with
// Windows.Graphics.Capture into a Media Foundation sink writer, the same
// .mp4 (platform/windows/WindowsWindowVideo.cpp).
//
// TakeExport (TakeExport.h) drives it for a replay: callers outside record/
// never do.

#include <cstdint>
#include <functional>
#include <string>

namespace magerie {

struct WindowVideoSettings {
    std::string path;      // the .mp4, written beside itself and renamed there at the end
    bool fullDetail = true;  // window points x the display's scale; else window points
    int fps = 60;          // a constant frame rate on the take's clock (TakeFrameClock.h)
    bool audio = true;     // the app's sound, its own track
    bool cursor = true;    // the app draws the replayed cursor in its frames (ExportCursor.h)
    bool keys = true;      // the keys pressed, drawn by the app (JS); a background export passes it on
};

struct WindowVideoResult {
    bool ok = false;
    std::string path, error;
    double seconds = 0;       // the video's length: the take's, from the mark to the stop
    int64_t frames = 0;       // frames written, repeats included
    int64_t newFrames = 0;    // frames the window drew
    int64_t readBack = 0;     // of those, frames read back to memory (a headless export's go GPU to encoder where it can)
    int64_t dropped = 0;      // frames the encoder could not take in time
    int64_t videoLate = 0;    // a headless export's: video session frames a step drew without (its frame for the take's time had not landed)
    int width = 0, height = 0;
    int64_t audioFrames = 0;  // audio sample frames written (0: a silent take)
    int64_t audioDropped = 0; // the take's sample frames the encoder could not take
};

class IWindowVideoCapture {
public:
    // started(ok, error) once frames come (or it could not start);
    // finished(result) once the file is written or the capture failed. Both
    // on the main thread, through MainThreadQueue, never inside a call.
    using Started = std::function<void(bool ok, const std::string& error)>;
    using Finished = std::function<void(const WindowVideoResult&)>;

    virtual ~IWindowVideoCapture() = default;

    // Start capturing this window. Nothing is written before Mark. False
    // with `error` when it cannot start at all (one runs already); a later
    // failure comes through started or finished.
    virtual bool Start(const WindowVideoSettings& settings, Started started, Finished finished, std::string* error) = 0;
    // The video's time 0 is now, the take's 0: the frame on screen now is
    // its first.
    virtual void Mark() = 0;
    // The take's time now, in ms from the mark: each frame from the frame
    // loop, so the video follows the take's clock and not the wall's (a gate
    // hold makes no frames). Before Stop, the take's time at its end.
    virtual void NoteTake(double takeMs) = 0;
    // End the video now; finished follows once the file is written. A
    // capture never marked ends with no file (finished says so).
    virtual void Stop() = 0;
    virtual bool IsRunning() const = 0;
    // The frames come from the app's own steps, not a window's clock
    // (OffscreenTakeVideo.h): the take plays on a stepped clock while it runs.
    virtual bool Stepped() const { return false; }
};

}  // namespace magerie
