#pragma once

// Record Mode's player (docs/design/record-mode.md section 4, phase 2): a
// take's raw input fed back through the App's own input doors, from the frame
// loop, at the times it was recorded. Not the test injectors: those exist only
// under --test. Hovers, drags, menus and previews happen for real.
//
// Pastes read the take's clipboard, never the person's: while a take plays,
// the window's clipboard bindings read `Clipboard()`, which holds what the
// next paste in the take read (its text, flavours, the files and the image,
// extracted from take_payloads).
//
// Main thread only. Times are take time, ms from Record.

#include "clipboard/Clipboard.h"
#include "input/ExternalDrag.h"
#include "input/KeyboardEvent.h"
#include "input/PointerEvent.h"
#include "record/TakeRecorder.h"

#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

namespace magerie {

// The doors the player feeds: App's, set by app/AppRecord.cpp.
struct TakePlayerDoors {
    std::function<void(const PointerEvent&)> pointer;
    std::function<void(const KeyboardEvent&)> key;
    std::function<void(uint32_t modifiers)> modifiers;
    std::function<void(float dx, float dy, float x, float y, bool wheel)> scroll;
    std::function<void(float magnification, float x, float y)> magnify;
    std::function<void(const std::vector<std::string>& files, float x, float y)> drop;
    // A drag from another app, its images decoded from the take.
    std::function<void(const ExternalDrag& drag)> drag;
    std::function<void(TakeTextKind kind, const std::string& text)> text;
    std::function<void()> captureLost;  // App::NotifyPointerCaptureLost
    std::function<void(int w, int h)> window;  // App::ResizeWindow: the take's window size
    // The largest window content the screen holds, in points (App::
    // ScreenRoom); false when the platform does not say.
    std::function<bool(int& w, int& h)> room;
    // The app's JS timers on take time while a take plays (JSRuntime::
    // SetTimerClockMs): pushed before each row and once a frame, so a timer
    // the take's input set fires where the take had it; a gate's hold holds
    // them too. clockOff hands them back to real time (a pause, the end).
    std::function<void(double takeMs)> clock;
    std::function<void()> clockOff;
};

// The take's answer to a dialog the app asked for while it plays
// (TakePlayer::AskDialog). Every path is in the replay's work folder.
struct TakeDialogAnswer {
    int button = -1;                 // alert: the button's index; -1 none
    std::vector<std::string> paths;  // open: the files picked; none, cancelled
    std::string path;                // save: where to save; "" cancelled
    std::string color;               // eyedropper: "#rrggbb"; "" cancelled
    // A Webpage render (AskWebRender): ok with `path` (the take's PNG in the
    // work folder) and what the take's render said of the page; else
    // `error`.
    bool ok = false;
    std::string error;
    int cssHeight = 0;
    std::string title;
    bool timedOut = false, capped = false;
};

class FileLock;

class TakePlayer {
public:
    TakePlayer();
    ~TakePlayer();
    TakePlayer(const TakePlayer&) = delete;
    TakePlayer& operator=(const TakePlayer&) = delete;

    void SetDoors(TakePlayerDoors doors) { _doors = std::move(doors); }

    // Read the take's input and pastes from the .mgr (read-only). Pasted
    // files and images are written under `workDir`. False with `error` set
    // when the file is not a take.
    bool Load(const std::string& mgrPath, const std::string& workDir, std::string* error);
    bool IsLoaded() const { return _loaded; }
    // The .mgr Load read; "" when none is loaded.
    const std::string& TakePath() const { return _takePath; }
    void Unload();
    // The replay's hold on its take (TakeFold.h, HoldTakeOpen), kept while
    // the window shows it: through a Load again, until null.
    void Hold(std::unique_ptr<FileLock> hold);

    // Play from `fromMs`. `rate` 1 is real time; <= 0 plays every row as soon
    // as the frame loop gets to it (a scrub's catch-up).
    bool Play(double fromMs, double rate);
    void Pause();
    // Go on from where Pause left it, at `rate` (< 0: the same rate).
    bool Resume(double rate = -1);
    // Pause by itself on reaching take time `ms` (< 0: never), once every
    // row up to it has run and the gate is past it: a scrub's catch-up.
    // Play and Resume clear it.
    void SetUntil(double ms) { _untilMs = ms; }
    bool IsPlaying() const { return _playing; }
    // The last stop was a person's click or key (PersonInput), not a call or
    // the end.
    bool PausedByPerson() const { return _pausedByPerson; }
    // The gate: the player does not pass take time `ms`. Its clock waits
    // there, and goes on from there once the gate moves; < 0 lifts it. A
    // replay's check sets it at the next change the board has yet to show,
    // so input after a change never runs ahead of it. Play lifts it.
    void SetGate(double ms);

    // A person's input while a take plays (not the player's own, which comes
    // through the same doors): true when the App must drop it. A press or a
    // key pauses the take (a replay is read-only while it plays); input over
    // the Recorder panel (SetPanelRect) is the panel's and passes.
    bool PersonInput(bool pauses, float x, float y, bool hasPoint);
    void SetPanelRect(float x, float y, float w, float h) {
        _panelX = x;
        _panelY = y;
        _panelW = w;
        _panelH = h;
    }
    double Gate() const { return _gateMs; }

    // A dialog the app asks for while the take plays (magerie.dialog,
    // "alert" / "open" / "save" / "eyedropper"): none shows. The take's answer reaches
    // `answer` when its clock gets to it, the files an open picked as the
    // take's copies and a save's path in the work folder, so a replay never
    // reads or writes the person's files. A take that gets to an answer
    // before the app asked waits there (its clock too) up to
    // kDialogWaitMs, then goes on without it and counts it missed. An ask
    // with no answer ahead of it is cancelled at the end, and by a play from
    // elsewhere or Unload. Whether one is asked or not: AnswersDialogs.
    using DialogAnswerFn = std::function<void(const TakeDialogAnswer&)>;
    // A take from before dialogs were kept (no "dialogs" meta, no dialog
    // row) answers none: its dialogs show, as they always did.
    bool AnswersDialogs() const { return _loaded && _playing && _answersDialogs; }
    void AskDialog(const std::string& kind, DialogAnswerFn answer);
    // A Webpage node's render of `url` while a take plays (magerie.webpage):
    // the page is never loaded. The take's next render of that address (its
    // `web` ui note and payload) answers it at the take's time, as a
    // dialog's answer does. With none ahead it is answered at once, with an
    // error. Its id for CancelAsk (never one the renderer hands out); 0 when
    // answered already.
    bool AnswersWebRenders() const { return _loaded && _playing; }
    uint64_t AskWebRender(const std::string& url, DialogAnswerFn answer);
    // The video posters the take's board showed (`webPoster` ui notes):
    // [{key, poster, path}], `poster` the oEmbed's words as recorded, `path`
    // its thumbnail in the work folder ("" when the take has no bytes).
    std::string PostersJson() const;
    // A render the app cancels (magerie.webpage.cancel): it is answered
    // "Cancelled" at once, as the renderer answers a cancel.
    void CancelAsk(uint64_t id);
    // Ids AskWebRender hands out start here: a renderer's are small counts,
    // and JS holds an id as a double.
    static constexpr uint64_t kAskIdBase = 1ull << 50;
    static constexpr double kDialogWaitMs = 2000;
    // Tests only: another wait (< 0: kDialogWaitMs again).
    void SetDialogWaitForTests(double ms) { _dialogWaitMs = ms < 0 ? kDialogWaitMs : ms; }
    // The take's dialog answers, for the chips a replay and an export show:
    // [[t, kind, name, more, label], ...] in take order; name is the first
    // file an open picked, the name a save gave or the colour sampled, more
    // how many other files the open picked, label an alert's button.
    std::string DialogsJson() const;
    // Take time now: where the player is.
    double NowMs() const;
    // Where the last Play or Resume started the take, its time then: an
    // export's video starts there, not where its first frame finds the
    // player (#1252).
    double PlayStartMs() const { return _playStartMs; }
    // A stepped clock (a headless export, TakeExport::Stepping): take time
    // moves by Step alone, never by the wall, so a frame takes as long as it
    // takes and each step is one frame of the video. Off: the wall's again,
    // going on from where the steps left it.
    void SetSteppedClock(bool on);
    bool SteppedClock() const { return _stepped; }
    void Step(double ms);
    // An on-screen export's pace (TakeExport::FramePaceMs): a frame moves
    // take time by at most `ms` (<= 0: no bound). The window capture keeps
    // only what a frame draws, so a frame that came late (the main thread
    // stalled) would otherwise run every row due since in one go, and the
    // states between (a hover's cursor, a button's highlight) would be in no
    // frame of the video (#1166). The rest of the wait is a hold, which the
    // video leaves out (TakeFrameClock).
    void SetFramePace(double ms) { _paceMs = ms; }
    // Frames so far this play that the pace held back.
    uint64_t PacedFrames() const { return _cost.paced; }
    double EndMs() const { return _endMs; }
    // The display's backing scale the take was recorded at (its state row;
    // 0 when it has none). Input is in points, so another scale lays out the
    // same; a replay says so, as text and pixels round differently.
    float RecordedScale() const { return _recordedScale; }
    // The window to the size the take had at `ms` (its state row, then its
    // window rows): Play does it before going on from there, and an export
    // before its capture starts, which fixes the video's size then.
    void SizeWindowFor(double ms);
    // The take's window at its start, points; false for a take with no size.
    bool StartSize(int& w, int& h) const;
    // The take's largest window against the screen's room (doors.room): a
    // take that does not fit does not play (Play refuses), as the window
    // could not take its size and its input would land on another layout.
    // Fits when the platform does not say.
    struct ScreenFit {
        int takeW = 0, takeH = 0;  // the take's largest window, points
        int roomW = 0, roomH = 0;  // 0 x 0: the platform did not say
        bool fits = true;
    };
    ScreenFit Fit() const;
    // Tests only: the screen's room in points instead of the platform's;
    // 0 x 0 hands it back.
    void SetScreenRoomForTests(int w, int h) {
        _roomForTestsW = w;
        _roomForTestsH = h;
    }

    // From the frame loop: every row due by now, in order. True when any was
    // dispatched. At the end it stops by itself.
    bool Tick();

    // While a take plays, the clipboard the window's paste reads; null
    // otherwise.
    IClipboard* Clipboard();

    // A JSON object: loaded, playing, nowMs, endMs, dispatched, rows, pastes,
    // and the costs since Play: loadMs (the open's read), ticks, ownUsMean /
    // ownUsMax (a frame's tick less the app's handlers) and doorsMs (those
    // handlers, all told).
    std::string StatusJson() const;
    // The loaded take's key presses, for the keys drawn in an export's
    // frames: [[t, key, code, modifiers], ...] in take order, each key down
    // but a held key's repeats.
    std::string KeysJson() const;

    // Every row kind the take's input holds, for the tests and the replay
    // report: one entry per row dispatched since Play, "<kind>:<event>".
    const std::vector<std::string>& DispatchedForTests() const { return _dispatchedLog; }

private:
    std::unique_ptr<FileLock> _hold;
    struct Row;
    struct Paste;
    class ReplayClipboard;

    void Dispatch(const Row& row);
    // The dialog asks waiting for their answer, oldest first.
    struct DialogAsk {
        std::string key;  // the dialog's kind; "web " + url for a render
        DialogAnswerFn answer;
        uint64_t id = 0;
    };
    uint64_t _askSeq = 0;
    // What the asks came to since Play, dialogs and renders apart.
    struct AskCounts {
        int answered = 0, missed = 0, cancelled = 0, refused = 0;
    };
    AskCounts _dialogCounts, _webCounts;
    static bool IsWebKey(const std::string& key) { return key.rfind("web ", 0) == 0; }
    AskCounts& CountsFor(const std::string& key) { return IsWebKey(key) ? _webCounts : _dialogCounts; }
    std::vector<DialogAsk> _asks;
    // A dialog row whose ask has not come: the clock holds at its time from
    // _dialogWaitNs (the wall's, steps or not) up to kDialogWaitMs.
    double _dialogHoldMs = -1;
    double _dialogWaitMs = kDialogWaitMs;
    bool _answersDialogs = false;
    int64_t _dialogWaitNs = 0;
    // True with the row's answer handed to its ask, or the row given up on
    // (the wait is over); false while it waits.
    bool AnswerDialog(const Row& row);
    // What a dialog or render row answers.
    static TakeDialogAnswer AnswerOf(const Row& row);
    // A render's answer reached before the replay asked for it (`_rows`
    // indexes): it never holds the clock (a render the take saw start before
    // Record has no ask), and an ask within the dialog wait of take time
    // takes it at once; past that it counts missed.
    std::vector<size_t> _parkedWeb;
    struct Poster {
        std::string key, posterJson, path;
    };
    std::vector<Poster> _posters;
    void DropParkedWeb(double beforeMs);
    // The take time a parked answer ages by: the row being handled, else the
    // later of the clock and the last row handled (as fast as it can go, the
    // clock is not a time: the last row is).
    double ParkedClockMs() const;
    void ReleaseDialogHold();
    void CancelDialogs();
    // The clock's hold: the gate's or a dialog's, whichever is first; < 0
    // none.
    double HoldMs() const;
    void PreparePasteFor(double t);
    // A catch-up row the app must have had a frame before (a press, a key
    // down, a drop, a resize), and the rows a catch-up frame holds at most.
    static bool StartsFrame(const Row& row);
    static constexpr size_t kCatchUpRows = 64;
    // The JS timers' clock (TakePlayerDoors::clock): on take time while
    // playing, handed back when the play stops.
    void PushClock(double ms);
    void ClockOff();
    bool _clockOn = false;
    // The row Dispatch hands the app, its time (NowMs while it is handled).
    double _dispatchMs = 0;

    TakePlayerDoors _doors;
    bool _loaded = false;
    bool _playing = false;
    std::vector<Row> _rows;
    std::vector<Paste> _pastes;
    // The take's window sizes: (t, w, h), the state row's first.
    struct Size {
        double t;
        int w, h;
    };
    // The take's window at `ms`; null for a take with no size.
    const Size* SizeAt(double ms) const;
    std::vector<Size> _sizes;
    std::string _takePath;
    int _roomForTestsW = 0, _roomForTestsH = 0;
    float _recordedScale = 0;
    std::unique_ptr<ReplayClipboard> _clipboard;
    size_t _next = 0;
    size_t _nextPaste = 0;
    size_t _shownPaste = static_cast<size_t>(-1);
    double _endMs = 0;
    double _fromMs = 0;
    double _playStartMs = 0;
    double _rate = 1;
    double _gateMs = -1;
    double _untilMs = -1;
    bool _dispatching = false;
    bool _pausedByPerson = false;
    float _panelX = 0, _panelY = 0, _panelW = 0, _panelH = 0;
    // Take time from the wall clock (or the steps), the gate aside.
    double ClockMs() const;
    int64_t ClockNs() const;
    bool _stepped = false;
    int64_t _stepBaseNs = 0;
    double _steppedMs = 0;
    int64_t _startNs = 0;
    double _lastMs = 0;
    uint64_t _dispatched = 0;
    double _paceMs = -1;
    // The clock at the last tick, for the pace (< 0: none since the play).
    double _tickClockMs = -1;
    struct Cost {
        double loadMs = 0;
        uint64_t ticks = 0;
        int64_t ownNs = 0;
        int64_t ownMaxNs = 0;
        int64_t doorsNs = 0;
        uint64_t paced = 0;
    } _cost;
    std::vector<std::string> _dispatchedLog;
};

} // namespace magerie
