#pragma once

// Export a replay as a video (docs/design/record-mode.md section 5, phase 3):
// the platform's window capture (WindowVideo.h) follows the take's player.
// The video starts at the first frame the player plays (its time 0 is the
// play's start) and ends when the player stops: at the take's end, or a
// person's click or key, which pauses a replay. JS starts the capture,
// then the play once the capture runs, and hears how it went. Main thread.
//
// The video is on the take's clock: each frame the player's time goes to
// the capture (NoteTake), which places its frames by it (TakeFrameClock.h),
// so a gate's hold (the board catching up) adds nothing and a 0:37 take
// makes a 0:37 video, one narrated over the take plays in step.

#include "record/BackgroundTakeExport.h"
#include "record/ExportCursor.h"
#include "record/OffscreenTakeVideo.h"
#include "record/WindowVideo.h"

#include <functional>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace magerie {

class TakePlayer;
namespace longjob {
class Hold;
}

class TakeExport {
public:
    // One JSON object an event (main thread):
    //   {"type":"started"}: frames come; play the take now.
    //   {"type":"finished","ok","path","error","endedBy","seconds","takeMs",
    //    "frames","newFrames","dropped","width","height","audioFrames"}:
    //   endedBy "end" (the take's end), "press" (a person's click or key),
    //   "pause" (paused by a call), "stop" (Stop), "failed" (the capture).
    //   A background export's (a take too big for the screen,
    //   BackgroundTakeExport.h) carry "background":true and add
    //   {"type":"progress","takeMs","endMs"} between; its "started" asks for
    //   no play: the take plays in the child.
    using Events = std::function<void(const std::string& json)>;

    TakeExport();
    ~TakeExport();
    TakeExport(const TakeExport&) = delete;
    TakeExport& operator=(const TakeExport&) = delete;

    // The window's capture, borrowed (App owns it); null where the platform
    // has none.
    void SetCapture(IWindowVideoCapture* capture) { _capture = _platformCapture = capture; }
    // No window to capture (a headless app): the app's own frames, stepped
    // (OffscreenTakeVideo.h). The host then runs App::StepFrame while
    // Stepping().
    void UseOffscreenCapture();
    bool Available() const { return _capture != nullptr; }
    // An export runs on the stepped capture: the take plays a frame a step.
    // A capture that failed or stopped takes no more steps.
    bool Stepping() const { return !_background && _capture && _capture->Stepped() && _capture->IsRunning() && _phase != Phase::Idle; }
    // The stepped capture while Stepping(), else null.
    OffscreenTakeVideo* SteppedCapture() { return Stepping() ? _offscreen.get() : nullptr; }

    // Start capturing for a play that follows, from the take's start. The
    // window goes to the take's size at its start first (`player`'s), as a
    // capture fixes its size when it starts: the video is the take's points
    // times the display's scale, whatever the window was. False with
    // `error` when no capture is here or one runs already. A take bigger
    // than the screen holds exports in the background instead: a headless
    // Magerie at its size (SetBackground), the window untouched.
    bool Start(const WindowVideoSettings& settings, TakePlayer* player, Events events, std::string* error);
    // End the video now (endedBy "stop"); a capture never marked writes no
    // file.
    void Stop();
    bool IsRunning() const { return _phase != Phase::Idle; }
    // The take's clock moves at most this much a frame while an on-screen
    // capture runs: two of the video's frames, so a frame a little late
    // makes no hold, and a stall cannot run past what its frames show
    // (TakePlayer::SetFramePace, #1166). -1 otherwise: a stepped capture's
    // clock is its steps, and a background export's is its child's.
    double FramePaceMs() const {
        return !_background && _capture && !_capture->Stepped() && (_phase == Phase::Armed || _phase == Phase::Running) ? _paceMs : -1;
    }
    // The app draws the replayed cursor in its frames (ExportCursor.h):
    // from the capture's start to the stop, when the settings ask for it.
    bool DrawsCursor() const { return _cursor && !_background && _phase != Phase::Idle && _phase != Phase::Finishing; }

    // Where a background export starts from: this app's executable and the
    // folder its jobs go in (App's). No executable: a too-big take does not
    // export.
    void SetBackground(std::string exe, std::string jobRoot) {
        _exe = std::move(exe);
        _jobRoot = std::move(jobRoot);
    }
    // A take too big for the screen exports here (in the background).
    bool BackgroundAvailable() const { return !_exe.empty(); }
    // Tests only: as on a platform with no headless export (off), or back.
    void HideBackgroundForTests(bool hide) {
        if (hide && !_exe.empty()) _hiddenExe = std::exchange(_exe, std::string());
        if (!hide && !_hiddenExe.empty()) _exe = std::exchange(_hiddenExe, std::string());
    }
    // The background export's events and its child's end; App calls it from
    // the frame loop (Tick) and its service pass. True when an event went out.
    bool TickBackground();
    bool InBackground() const { return _background != nullptr; }
    // A background child to read: one exporting, or one finished and not
    // gone yet.
    bool PollsBackground() const { return _background || !_spent.empty(); }
    // This app is a background export's child (--export-job): each event is
    // also a `magerie-export: {json}` line on stdout, progress among them.
    void SetStatusOut(bool on) { _statusOut = on; }
    // A child's end before its file is done (its parent went, SIGTERM): the
    // writer cancels, no file. Nothing posts after it.
    void Abort(const std::string& why);

    // From the frame loop, after the player's tick: marks the video's start
    // at the player's first playing frame and stops it when the player stops.
    void Tick(const TakePlayer& player);

    // The cursor its frames draw, fed by the app's cursor calls.
    ExportCursor& Cursor() { return _cursorImage; }

    // {"available","running","phase","path","background",
    // "backgroundAvailable"}.
    std::string StatusJson() const;
    // Tests only: set over a background child's environment (its HOME).
    void SetBackgroundEnvForTests(std::vector<std::pair<std::string, std::string>> env) { _bgEnv = std::move(env); }
    // Tests only: the child's stdin closes, as when this app goes. False
    // with no background export.
    bool CloseBackgroundInputForTests() {
        if (!_background) return false;
        _background->CloseInputForTests();
        return true;
    }

    // Tests only: a capture with no window or file, one frame a NoteTake on
    // the steady clock, placed by TakeFrameClock as a platform's are; off
    // brings the platform's back. Its video is the window's size at Start
    // (the probe), as a platform's capture fixes it.
    void UseFakeCaptureForTests(bool on);
    // Tests only: the stepped capture in a windowed app, the test driving
    // the steps (App::StepFrame); off brings the platform's back.
    // `readBack`: every step reads its frame back, as where the GPU copy
    // cannot be made.
    void UseOffscreenCaptureForTests(bool on, bool readBack = false);
    bool ReadsBackForTests() const { return _readBackForTests; }
    // The app's step (App::StepFrame), which the host runs while
    // Stepping(); App hands it over so a test can run the steps as the
    // host does. RunStepsForTests runs up to n while Stepping(): the steps
    // run.
    void SetStepper(std::function<void()> step) { _step = std::move(step); }
    // Tests only: the next step throws ("throw"), its readback fails
    // ("readback": the step reads back, not the GPU copy) or its GPU copy
    // into the encoder fails ("capture"); TakeStepFault hands it to
    // App::StepFrame once.
    enum class StepFault { None, Throw, Readback, Capture };
    void FaultNextStepForTests(StepFault fault) { _stepFault = fault; }
    StepFault TakeStepFault() {
        const StepFault f = _stepFault;
        _stepFault = StepFault::None;
        return f;
    }
    int RunStepsForTests(int n) {
        int ran = 0;
        for (; _step && ran < n && Stepping(); ran++) _step();
        return ran;
    }
    struct WindowPixels {
        int width = 0, height = 0;  // points
        float scale = 1;            // the display's backing scale
    };
    using WindowProbe = std::function<WindowPixels()>;
    void SetWindowProbe(WindowProbe probe) { _windowProbe = std::move(probe); }

private:
    enum class Phase { Idle, Starting, Armed, Running, Finishing };
    void Emit(const std::string& json);
    void OnStarted(bool ok, const std::string& error);
    void OnFinished(const WindowVideoResult& result);
    bool StartBackground(const WindowVideoSettings& settings, const TakePlayer& player, std::string* error);

    IWindowVideoCapture* _capture = nullptr;
    IWindowVideoCapture* _platformCapture = nullptr;
    std::unique_ptr<IWindowVideoCapture> _fakeCapture;
    std::unique_ptr<OffscreenTakeVideo> _offscreen;
    std::function<void()> _step;
    StepFault _stepFault = StepFault::None;
    bool _readBackForTests = false;
    // An export is a long job: the machine stays out of idle sleep while it
    // runs (power/LongJob.h).
    std::shared_ptr<longjob::Hold> _hold;
    WindowProbe _windowProbe;
    Phase _phase = Phase::Idle;
    Events _events;
    std::string _path;
    std::string _endedBy;
    bool _cursor = true;
    ExportCursor _cursorImage;
    double _startTakeMs = 0;
    double _endTakeMs = 0;
    // The gates' holds the video leaves out, for the log: how many, how many
    // under 100 ms (the replay report counts only longer ones), wall ms.
    void NoteHold(bool holding);
    int64_t _holdStartNs = -1;
    int _holds = 0, _shortHolds = 0;
    double _heldMs = 0;
    double _paceMs = -1;
    uint64_t _paced = 0;  // the player's paced frames, for the log
    // The capture's callbacks hold a weak copy: a late one after this is
    // gone does nothing.
    std::shared_ptr<int> _alive;
    // A take too big for the screen: its export in a headless child, and
    // the ones finished whose child has not gone yet.
    std::unique_ptr<BackgroundTakeExport> _background;
    std::vector<std::unique_ptr<BackgroundTakeExport>> _spent;
    std::string _exe, _jobRoot, _hiddenExe;
    std::vector<std::pair<std::string, std::string>> _bgEnv;
    int _jobs = 0;
    bool _statusOut = false;
    int64_t _progressNs = 0;
};

}  // namespace magerie
