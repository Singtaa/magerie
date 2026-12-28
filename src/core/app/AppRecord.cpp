// Record Mode: App owns the take recorder (src/core/record/), wires it to
// every graph and reads its own input state for it. The taps sit at each
// input door (AppInput.cpp, the cursor and window setters).
#include "app/App.h"
#include "actions/ActionLog.h"
#include "elements/Element.h"
#include "elements/TerminalElement.h"
#include "elements/TextInputElement.h"
#include "fs/FileSystem.h"
#include "graph/GraphCore.h"
#include "mesh/MeshRegistry.h"
#include "os/Process.h"
#include "record/Record.h"
#include "runtime/ProcessCacheDir.h"
#include "runtime/TestConfig.h"
#include "runtime/TestTempDir.h"
#include "scripting/JSRuntime.h"
#include "terminal/TerminalEngine.h"
#include "video/IVideoEngine.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <stdexcept>
#include <string>
#include <thread>

namespace magerie {

void App::InitTakeRecorder() {
    _takeRecorder = std::make_unique<TakeRecorder>();
    // A Mesh node's content is its mesh, not its params: the board hash
    // folds the mesh's content hash in (docs/design/3d-mesh.md 4.4).
    if (_meshRegistry) {
        record::SetContentHasher("mesh", [this](const std::string& nodeId) -> std::string {
            const mesh::MeshEngine* e = _meshRegistry ? _meshRegistry->ForNode(nodeId) : nullptr;
            return e ? e->Hash() : std::string();
        });
    }
    _takeRecorder->SetGraphRegistry(_graphRegistry.get());
    // Every graph, subscribed from JS or not: the app's own graphs are pushed
    // from JS and never subscribed.
    _graphRegistry->SetObserver([this](const GraphId& id, const GraphChangeEvent& ev) {
        if (!_takeRecorder || !_takeRecorder->IsRecording()) return;
        if (const GraphCore* graph = _graphRegistry->Get(id)) _takeRecorder->OnGraphChange(id, ev, *graph);
    });
    // Every undo journal, subscribed from JS or not.
    _actionLogRegistry->SetObserver([this](const ActionLogId& id, const ActionLogEvent& ev) {
        if (!_takeRecorder || !_takeRecorder->IsRecording()) return;
        if (const ActionLog* log = _actionLogRegistry->Get(id)) _takeRecorder->OnAction(ev, *log);
    });
    // A terminal's output as its screen parsed it, one payload a drain, so
    // a replay plays it with no shell.
    if (_terminalEngine) {
        _terminalEngine->SetOutputTap([this](const std::string& id, const uint8_t* data, size_t size) {
            if (!_takeRecorder || !_takeRecorder->IsRecording() || _takeRecorder->IsLight()) return;
            _takeRecorder->AddPayload("terminal", id, "application/octet-stream", "",
                                      std::string(reinterpret_cast<const char*>(data), size));
        });
    }
    // The player feeds a take's input back through the same doors.
    _takePlayer = std::make_unique<TakePlayer>();
    TakePlayerDoors doors;
    doors.pointer = [this](const PointerEvent& e) { OnPointerEvent(e); };
    doors.key = [this](const KeyboardEvent& e) { OnKeyboardEvent(e); };
    doors.modifiers = [this](uint32_t m) { OnModifierChanged(m); };
    doors.scroll = [this](float dx, float dy, float x, float y, bool wheel) { OnScroll(dx, dy, x, y, wheel); };
    doors.magnify = [this](float mag, float x, float y) { OnMagnify(mag, x, y); };
    doors.drop = [this](const std::vector<std::string>& files, float x, float y) { OnFileDrop(files, x, y); };
    doors.drag = [this](const ExternalDrag& drag) { OnExternalDrag(drag); };
    doors.captureLost = [this] { NotifyPointerCaptureLost(); };
    doors.window = [this](int w, int h) { ResizeWindow(w, h); };
    doors.room = [this](int& w, int& h) { return ScreenRoom(w, h); };
    doors.clock = [this](double takeMs) {
        if (_jsRuntime && _jsRuntime->SetTimerClockMs(takeMs)) SetDirty();
    };
    doors.clockOff = [this] {
        if (_jsRuntime) _jsRuntime->ClearTimerClock();
    };
    // Typed text came from the platform's text input client into the
    // focused field, never through OnKeyboardEvent: it goes back there.
    doors.text = [this](TakeTextKind kind, const std::string& text) {
        auto* ti = dynamic_cast<TextInputElement*>(_focusedElement);
        if (!ti || ti->IsRendererMode()) return;
        RunInputDispatch(InputDispatch::TextInput, [ti, kind, &text] {
            if (kind == TakeTextKind::Insert) ti->InsertTextAtCursor(text);
            else if (kind == TakeTextKind::Mark) ti->SetMarkedText(text, text.size(), text.size());
            else ti->UnmarkText();
        });
    };
    _takePlayer->SetDoors(std::move(doors));
    // A replay's video export follows the player over the window's capture.
    _takeExport = std::make_unique<TakeExport>();
    _takeExport->SetCapture(_windowVideo.get());
    // No window to capture: a headless app's export draws its own frames,
    // a step at a time (DrivesFrames, StepFrame).
    if (!_windowVideo && g_testConfig.HeadlessApp()) _takeExport->UseOffscreenCapture();
    _takeExport->SetStepper([this] { StepFrame(); });
    if (g_testConfig.ExportWorker()) {
        // This app is a background export's child: its parent reads the
        // events on stdout (BackgroundTakeExport.h).
        _takeExport->SetStatusOut(true);
    } else if (BackgroundTakeExport::Available()) {
        // A take too big for the screen exports in a headless child of this
        // executable; its job folders go in this process's cache folder (a
        // test run's in its own, as magerie.fs.processCacheDir).
        const std::string base = g_testConfig.testMode ? TestTempDir::ForProcess() : GetFileSystem().TempDir();
        _takeExport->SetBackground(os::CurrentExecutablePath(), ProcessCacheDir::For(base, "magerie-exports"));
    }
    _takeExport->Cursor().SetSystemImages(_cursorImages);
    _takeExport->SetWindowProbe([this] { return TakeExport::WindowPixels{_windowWidth, _windowHeight, _backingScale}; });
    // Nothing typed into a terminal's password prompt is kept, nor into a
    // terminal that cannot say (Windows: ConPTY hides the child's mode). A
    // light take keeps nothing typed into any terminal.
    _takeRecorder->SetSecretInputProbe([this] {
        auto* term = dynamic_cast<TerminalElement*>(_focusedElement);
        if (!term || term->GetSessionId().empty() || !_terminalEngine) return false;
        return _takeRecorder->IsLight() || _terminalEngine->SecretInput(term->GetSessionId()) != 0;
    });
    _takeRecorder->SetInputStateProbe([this] {
        TakeInputState s;
        s.pointerX = _mouseX;
        s.pointerY = _mouseY;
        s.buttons = _lastPointerEvent.buttons;
        s.modifiers = _lastObservedModifiers;
        s.cursorStyle = _currentCursorStyle;
        s.cursorOverride = _cursorOverride;
        s.customCursor = _hasCustomCursor;
        s.focusedTestId = _focusedElement ? _focusedElement->GetTestId() : std::string();
        s.windowWidth = _windowWidth;
        s.windowHeight = _windowHeight;
        s.backingScale = _backingScale;
        s.windowFocused = _windowFocused;
        return s;
    });
}

// A take still running ends with the window: its file is finished before the
// window goes (the only wait on a take's writer). Before the graph registry
// goes.
bool App::TickRecord() {
    // The player: a take's input due by now, through the input doors
    // (docs/design/record-mode.md section 4).
    // The take's clock is the steps' while a headless export runs.
    if (_takePlayer && _takeExport && !_takeExport->Stepping()) {
        _takePlayer->SetSteppedClock(false);
        ReleaseExportVideoClock();
    }
    if (_takePlayer) _takePlayer->SetFramePace(_takeExport ? _takeExport->FramePaceMs() : -1);
    const bool played = _takePlayer && _takePlayer->Tick();
    // An export starts its video at the play's first frame and ends it when
    // the play stops.
    if (_takeExport && _takePlayer) _takeExport->Tick(*_takePlayer);
    // Its frames draw the replayed cursor: a frame when it would draw
    // another (it moved, its kind changed, the brush outline changed) and
    // one when the export ends, to take it off.
    const bool cursorOn = _takeExport && _takeExport->DrawsCursor();
    if (cursorOn) {
        ExportCursor& cursor = _takeExport->Cursor();
        const bool differs = _externalDrag.active
                                 ? cursor.Differs(ExportCursor::DragKind(_externalDrag.op), _externalDrag.x, _externalDrag.y)
                                 : cursor.Differs(ExportCursor::Resolve(_cursorOverride, _currentCursorStyle, _hasCustomCursor), _mouseX, _mouseY);
        if (differs) RequestFrame();
    } else if (_exportCursorOn) {
        RequestFrame();
    }
    if (cursorOn != _exportCursorOn && !cursorOn && _takeExport && _renderer) {
        // Its textures go with the export.
        _takeExport->Cursor().Release(*_renderer);
        _takeExport->Cursor().Forget();
    }
    _exportCursorOn = cursorOn;
    // The recorder's checkpoint, after activity only (it never asks for a
    // frame).
    if (_takeRecorder) _takeRecorder->Tick();
    return played;
}

// How long a step waits for a video session's frame before it draws without
// it. A session's open can take 1.6 s on a loaded machine (#975).
constexpr int kExportVideoBudgetMs = 2000;

void App::HoldExportVideoClock(double takeMs) {
    if (!_exportVideoClock) {
        _exportVideoClockWas = PlaybackClockOverrideMs().load(std::memory_order_relaxed);
        _exportVideoStalled.clear();
        _exportVideoClock = true;
    }
    // A session playing when this starts re-anchors where it stands.
    PlaybackClockOverrideMs().store(std::max(0.0, takeMs), std::memory_order_relaxed);
}

void App::ReleaseExportVideoClock() {
    if (!_exportVideoClock) return;
    _exportVideoClock = false;
    _exportVideoStalled.clear();
    PlaybackClockOverrideMs().store(_exportVideoClockWas, std::memory_order_relaxed);
}

// Ticks the engine until every session shows its frame for the take's time,
// up to the budget. A session still waiting then is given up on, and skipped
// on later steps until its decode moves. Returns the sessions whose frame the
// step draws without (given up on now, or skipped).
// What the step moved through ends at the clock now: the take time it noted
// is the clock's (the override is the take's, HoldExportVideoClock). A
// session played or edited in the step's Update sounds so from the step's
// start, a step early at most.
void App::MixExportSound(OffscreenTakeVideo& video) {
    const int due = video.SoundFramesDue();
    if (due <= 0) return;
    _exportSound.assign(static_cast<size_t>(due) * 2, 0.0f);
    if (_videoEngine && _exportVideoClock) {
        const double toMs = PlaybackClockOverrideMs();
        _videoEngine->MixClockSound(toMs - due * 1000.0 / OffscreenTakeVideo::kSoundRate, OffscreenTakeVideo::kSoundRate, due,
                                    _exportSound.data());
    }
    video.Sound(_exportSound.data(), due);
}

int App::SettleExportVideo() {
    if (!_videoEngine) return 0;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(kExportVideoBudgetMs);
    for (;;) {
        _videoEngine->Tick();
        std::vector<IVideoEngine::ClockPendingSession> waiting;
        int skipped = 0;
        for (auto& p : _videoEngine->ClockPendingSessions()) {
            auto stalled = _exportVideoStalled.find(p.id);
            if (stalled != _exportVideoStalled.end()) {
                if (stalled->second == p.decoded) { skipped++; continue; }
                _exportVideoStalled.erase(stalled);
            }
            waiting.push_back(std::move(p));
        }
        if (waiting.empty()) return skipped;
        if (std::chrono::steady_clock::now() >= deadline) {
            for (const auto& p : waiting) _exportVideoStalled[p.id] = p.decoded;
            return skipped + static_cast<int>(waiting.size());
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
}

bool App::DrivesFrames() const {
    return _takeExport && _takePlayer && _takeExport->Stepping();
}

void App::StepFrame() {
    OffscreenTakeVideo* video = _takeExport && _takePlayer ? _takeExport->SteppedCapture() : nullptr;
    if (!video) return;
    const double ms = video->StepMs();
    const TakeExport::StepFault fault = _takeExport->TakeStepFault();
    // A step that cannot make its frame ends the export as failed: the host
    // would otherwise step again at once, forever, holding the machine awake.
    try {
        if (fault == TakeExport::StepFault::Throw) throw std::runtime_error("a test's fault");
        _takePlayer->SetSteppedClock(true);
        _takePlayer->Step(ms);
        _stepSec = ms / 1000.0;
        // Video sessions play on the take's clock: a Play the take presses
        // this step anchors there, and each frame is the take's, however
        // fast or slow the steps (Headless H2).
        HoldExportVideoClock(_takePlayer->NowMs());
        // Every step draws. Its frame goes from the GPU straight into one of
        // the encoder's buffers, unwaited; where it cannot, it is read back
        // as it is drawn.
        bool gpu = false;
        if (_renderer && fault != TakeExport::StepFault::Readback && !_takeExport->ReadsBackForTests()) {
            const Size points = _renderer->GetFramebufferSize();
            const float scale = _renderer->GetDevicePixelRatio();
            const int pw = static_cast<int>(std::max(1.0f, std::round(points.width * scale)));
            const int ph = static_cast<int>(std::max(1.0f, std::round(points.height * scale)));
            gpu = video->ArmGpuFrame(*_renderer, pw, ph);
        }
        if (!video->IsRunning()) return;
        if (gpu && fault == TakeExport::StepFault::Capture) _renderer->DropFrameCapture();
        if (!gpu && _renderer) _renderer->RequestReadback();
        RequestFrame();
        Update();
        // The sessions' frames for this time land before the draw.
        if (const int late = SettleExportVideo()) video->NoteVideoLate(late);
        // The sound up to the take time this step noted (Headless H3).
        MixExportSound(*video);
        Render();
        if (gpu) {
            // Still armed: the step drew nothing.
            const bool undrawn = _renderer->DropFrameCapture();
            video->GpuFrameDrawn(!undrawn || fault == TakeExport::StepFault::Capture);
        } else {
            int width = 0, height = 0;
            const bool read = fault != TakeExport::StepFault::Readback && _renderer && _renderer->ReadbackFrame(_stepPixels, width, height);
            if (!read) {
                video->Abort("The board's frame could not be read back");
                return;
            }
            video->Frame(_stepPixels.data(), width, height);
        }
        // MAGERIE_EXPORT_STEP_DELAY_MS, a background export's child only:
        // each step takes at least that long, so a test can stop it, or go
        // as its parent goes, while it is mid-take.
        static const int delayMs = [] {
            const char* e = g_testConfig.ExportWorker() ? std::getenv("MAGERIE_EXPORT_STEP_DELAY_MS") : nullptr;
            return e ? std::max(0, std::min(1000, std::atoi(e))) : 0;
        }();
        if (delayMs > 0) std::this_thread::sleep_for(std::chrono::milliseconds(delayMs));
    } catch (const std::exception& e) {
        if (_renderer) _renderer->DropFrameCapture();
        video->Abort(std::string("An export step failed: ") + e.what());
    } catch (...) {
        if (_renderer) _renderer->DropFrameCapture();
        video->Abort("An export step failed");
    }
}

void App::DrawExportCursor(IRenderer& renderer) {
    if (_externalDrag.active) {
        _takeExport->Cursor().DrawDrag(renderer, _externalDrag.op, _externalDrag.count, _externalDrag.x, _externalDrag.y, _backingScale);
        return;
    }
    _takeExport->Cursor().Draw(renderer, ExportCursor::Resolve(_cursorOverride, _currentCursorStyle, _hasCustomCursor), _mouseX, _mouseY,
                               _backingScale);
}

void App::OnExternalDrag(const ExternalDrag& drag) {
    // A person's drag while a take plays is not the take's (the drop, if it
    // comes, pauses it as any drop does).
    if (_takePlayer && _takePlayer->PersonInput(false, drag.x, drag.y, true)) return;
    if (_takeRecorder) _takeRecorder->OnExternalDrag(drag);
    if (drag.phase == ExternalDrag::Phase::Exit) {
        EndExternalDrag();
        return;
    }
    if (drag.phase == ExternalDrag::Phase::Enter) {
        _externalDrag.count = drag.count;
        if (_takeExport) _takeExport->Cursor().SetDrag(&drag.images);
    }
    _externalDrag.active = true;
    _externalDrag.x = drag.x;
    _externalDrag.y = drag.y;
    _externalDrag.op = drag.op;
    if (_exportCursorOn) RequestFrame();
}

void App::EndExternalDrag() {
    if (!_externalDrag.active) return;
    _externalDrag = ExternalDragState();
    if (_takeExport) _takeExport->Cursor().SetDrag(nullptr);
    if (_exportCursorOn) RequestFrame();
}

void App::SetCursorImages(ExportCursor::SystemImages images) {
    _cursorImages = std::move(images);
    if (_takeExport) _takeExport->Cursor().SetSystemImages(_cursorImages);
}

void App::StopTakeExport() {
    if (_takeExport) _takeExport->Stop();
}

void App::ShutdownTakeRecorder() {
    // A background export's child ending before its file is done (its
    // parent went, SIGTERM): no file, rather than one cut short.
    if (_takeExport && g_testConfig.ExportWorker()) _takeExport->Abort("The export was stopped before its end");
    // Before the meshes go (Shutdown releases them after this).
    record::SetContentHasher("mesh", nullptr);
    if (_takeRecorder) {
        _takeRecorder->Stop(TakeStopVia::Call);
        _takeRecorder->FinishEnding();
    }
    if (_terminalEngine) _terminalEngine->SetOutputTap(nullptr);
    // An export running ends with the window; its capture finishes the file
    // on its own.
    if (_takeExport && _renderer) _takeExport->Cursor().Release(*_renderer);
    Release(_takeExport, _services.takeExport);
    _windowVideo.reset();
    Release(_takePlayer, _services.player);
    if (_graphRegistry) _graphRegistry->SetObserver(nullptr);
    if (_actionLogRegistry) _actionLogRegistry->SetObserver(nullptr);
    Release(_takeRecorder, _services.takes);
}

} // namespace magerie
