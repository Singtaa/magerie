#include "app/App.h"
#include "app/SpikeLog.h"
#include "renderer/RenderProfile.h"
#include "runtime/AgentRuntimeFile.h"
#include "runtime/BoardNames.h"

#include <atomic>
#include "runtime/AgentLog.h"
#include "os/Process.h"
#include <random>
#include "runtime/AgentShellToken.h"
#include "runtime/TestConfig.h"
#include "power/LongJob.h"
#include "power/UserActivity.h"
#include "renderer/IRenderer.h"
#include "elements/Element.h"
#include <yoga/Yoga.h>
#include "scripting/ScriptLoader.h"
#include "scripting/JSRuntime.h"
#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/BlobStoreBindings.h"
#include "scripting/bindings/CanvasBindings.h"
#include "canvas/Canvas.h"
#include "canvas/CanvasRegistry.h"
#include "graph/GraphCore.h"
#include "scripting/bindings/GraphBindings.h"
#include "actions/ActionLog.h"
#include "scripting/bindings/ActionLogBindings.h"
#include "session/Session.h"
#include "scripting/bindings/SessionBindings.h"
#include "scripting/bindings/SettingsBindings.h"
#include "scripting/bindings/ProgressBindings.h"
#include "scripting/bindings/UpdaterBindings.h"
#include "scripting/bindings/DocumentBindings.h"
#include "storage/DocumentOwner.h"
#include "storage/WorkingCopy.h"
#include "runtime/AppDataDir.h"
#include "scripting/bindings/DialogBindings.h"
#include "pipeline/Pipeline.h"
#include "pipeline/ExecutorRegistry.h"
#include "scripting/bindings/PipelineBindings.h"
#include "async/MainThreadQueue.h"
#include "canvas/LassoState.h"
#include "video/IVideoEngine.h"
#include "terminal/TerminalEngine.h"
#include "sheet/SheetRegistry.h"
#include "mesh/MeshRegistry.h"
#include "effect/Effect.h"
#include "scene/Scene.h"
#include "scene/SceneView.h"
#include "elements/MeshViewElement.h"
#include "webvideo/WebVideoHost.h"
#include "scripting/bindings/FileSystemBindings.h"
#include "scripting/bindings/HTTPBindings.h"
#include "scripting/bindings/MCPBindings.h"
#include "scripting/bindings/WebSocketBindings.h"
#include "http/HTTPServer.h"
#include "scripting/bindings/ColorBindings.h"
#include "scripting/bindings/EnumBindings.h"
#include <iostream>
#include <algorithm>
#include <cstring>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>

namespace magerie {

void App::SetTitlebarModeCallback(TitlebarModeCallback callback) {
    _titlebarModeCallback = std::move(callback);
}

void App::SetNativeTitlebar(bool useNative) {
    // Snapshot before invoking. A callback that re-enters JS land can
    // cause `_titlebarModeCallback` to be replaced or cleared while we're
    // still inside the lambda body, freeing its captured state and
    // leaving the active call dereferencing freed memory. Holding a
    // local std::function copy keeps the lambda alive for this call.
    // The same pattern is applied to every `_xxxCallback(...)` site
    // below; do not invoke a callback member in-place.
    if (auto cb = _titlebarModeCallback) cb(useNative);
}

void App::SetWindowMinimizeCallback(WindowOpCallback callback) {
    _windowMinimizeCallback = std::move(callback);
}
void App::SetWindowMaximizeToggleCallback(WindowOpCallback callback) {
    _windowMaximizeToggleCallback = std::move(callback);
}
void App::SetWindowCloseCallback(WindowOpCallback callback) {
    _windowCloseCallback = std::move(callback);
}
void App::RequestWindowMinimize() {
    if (auto cb = _windowMinimizeCallback) cb();
}
void App::RequestWindowMaximizeToggle() {
    if (auto cb = _windowMaximizeToggleCallback) cb();
}
void App::RequestWindowClose() {
    if (auto cb = _windowCloseCallback) cb();
}

void App::SetFullScreenChangeCallback(FullScreenChangeCallback callback) {
    _fullScreenChangeCallback = std::move(callback);
}

void App::NotifyFullScreenChange(bool isFullScreen) {
    if (auto cb = _fullScreenChangeCallback) cb(isFullScreen);
}

void App::SetPenEndChangeCallback(PenEndChangeCallback callback) {
    _penEndChangeCallback = std::move(callback);
}

void App::SetFileDropCallback(FileDropCallback callback) {
    _fileDropCallback = std::move(callback);
}

void App::OnFileDrop(const std::vector<std::string>& files, float x, float y) {
    if (_takePlayer && _takePlayer->PersonInput(true, x, y, false)) return;
    const TakeInputHold takeClock(_takeRecorder.get());
    if (_takeRecorder) _takeRecorder->OnFileDrop(files, x, y);
    EndExternalDrag();
    if (auto cb = _fileDropCallback) {
        RunInputDispatch(InputDispatch::FileDrop, [&] { cb(files, x, y); });
    }
}

void App::SetCursorChangeCallback(CursorChangeCallback callback) {
    _cursorChangeCallback = std::move(callback);
}

void App::SetDocumentSaveRequestCallback(DocumentSaveRequestCallback callback) {
    _documentSaveRequestCallback = std::move(callback);
}

void App::RequestDocumentSave(const std::string& savePath, std::function<void(bool)> completion) {
    _pendingSaveCompletion = std::move(completion);
    // See SetNativeTitlebar for why we snapshot. This is the call site
    // the WAL/DELETE journal save flow surfaced as a UAF: the JS
    // `onSaveRequested` useEffect re-registered on every render, which
    // replaced `_documentSaveRequestCallback` while the previous lambda
    // was still on the stack. Local copy keeps that lambda alive
    // through the call.
    if (auto cb = _documentSaveRequestCallback) {
        cb(savePath);
    } else if (auto pending = std::move(_pendingSaveCompletion)) {
        // `std::move` already drains `_pendingSaveCompletion` per the
        // std::function post-move guarantee; no explicit reset needed.
        pending(false);
    }
}

void App::CompleteDocumentSave(bool success) {
    if (_pendingSaveCompletion) {
        auto completion = std::move(_pendingSaveCompletion);
        _pendingSaveCompletion = nullptr;
        completion(success);
    }
}

void App::SetDocumentFilePath(const std::string& path) {
    _documentFilePath = path;
}

App::App() {
    // "w1", "w2", ... in the order this process's windows opened.
    static std::atomic<int> s_agentWindows{0};
    _agentWindowId = "w" + std::to_string(++s_agentWindows);
    AgentRuntimeFile::NoteBoard(this, _agentWindowId);
    // #760 phase 0: MAGERIE_STALE_FRAME_CHECK=1 reads back every rendered
    // frame and logs [STALE-FRAME] when an idle frame does not match
    // the scene. Diagnostic: each rendered frame then waits on the GPU.
    if (const char* env = std::getenv("MAGERIE_STALE_FRAME_CHECK"); env && *env && *env != '0') {
        _staleCheck = true;
        _staleCheckAuto = true;
    }
    // #1116: MAGERIE_RETAIN_CHECK=1 (or =eager) compares every frame a retained layer's
    // picture stood in for its subtree with the same scene drawn in full, and
    // logs [RETAIN-CHECK] on a difference (RenderRetainCheck).
    // =eager keeps a picture after every quiet draw, so far more frames are
    // compared (and retain counts differ from a normal run's).
    if (const char* env = std::getenv("MAGERIE_RETAIN_CHECK"); env && *env && *env != '0') {
        _retainCheck = true;
        Element::s_retainEager = std::string(env) == "eager";
    }
}

App::~App() {
    AgentRuntimeFile::ForgetBoard(this);
    BoardNames::Forget(this);
    Shutdown();
}

void App::Initialize(IRenderer* renderer, ITextEngine* textEngine) {
    _initStartTime = std::chrono::high_resolution_clock::now();
    _renderer = renderer;
    _textEngine = textEngine;
    _sceneRenderer = std::make_unique<SceneRenderer>(renderer, textEngine);
    _textureRegistry = std::make_unique<TextureRegistry>(renderer);
    // A write into an existing texture marks the frame (#932), as a painted
    // element setter does (Element::SetRenderDirtyHook, below).
    _textureRegistry->SetContentChangedHook([this] { SetRenderDirty(); });
    // Built before the canvas registry so it can borrow the queue for the
    // timelapse PNG encode (#492 item 2). TaskQueue has no dependencies, so
    // hoisting it here is free; Shutdown detaches it from the canvases
    // before destroying it (the queue is torn down first, deliberately).
    _taskQueue = std::make_unique<TaskQueue>();
    _canvasRegistry = std::make_unique<CanvasRegistry>(*renderer, *_textureRegistry,
                                                       _taskQueue.get());
    _historyLane = std::make_unique<TaskQueue>();
    _canvasRegistry->SetHistoryLane(_historyLane.get());
    _lassoState     = std::make_unique<LassoState>(*_textureRegistry);
    // A released canvas takes its cached lasso masks with it (#820).
    _canvasRegistry->SetReleaseListener([this](const CanvasId& id) {
        if (_lassoState) _lassoState->InvalidateCanvasCache(id);
    });
    _graphRegistry  = std::make_unique<GraphRegistry>();
    _actionLogRegistry = std::make_unique<ActionLogRegistry>();
    _sessionManagerRegistry = std::make_unique<SessionManagerRegistry>();
    _pipelineRegistry = std::make_unique<PipelineRegistry>();
    _executorRegistry = std::make_unique<ExecutorRegistry>();
    RegisterBuiltinNativeExecutors(*_executorRegistry);
    _animationController = std::make_unique<AnimationController>();
    _sharedValueRegistry = std::make_unique<AnimatedValueRegistry>();
    _evalLane = std::make_unique<TaskQueue>(1);  // single-worker eval lane (AGR P3.1)
    _videoEngine = CreateVideoEngine(renderer, _textureRegistry.get());
    _terminalEngine = CreateTerminalEngine();
    _sheetRegistry = std::make_unique<SheetRegistry>();
    _meshRegistry = std::make_unique<mesh::MeshRegistry>();
    _sceneViewRegistry = std::make_unique<scene::SceneViewRegistry>();
    _sceneRegistry = std::make_unique<scene::SceneRegistry>();
    _effectRegistry = std::make_unique<effect::Registry>();
    _webVideo = std::make_unique<WebVideoHost>(std::move(_pendingWebVideoPlayer));
    _webVideo->SetRootGetter([this] { return _root; });
    InitTakeRecorder();
    // Every service exists now: the bindings see them all from here.
    FillBindingServices(renderer, textEngine);
    // The terminal, sheet and mesh elements reach their services.
    WireHostedElements();

    // Set text engine for TextElement and TextInputElement measurement.
    // Static pointer — re-claimed each frame in Update() for multi-window safety.
    TextElement::SetTextEngine(textEngine);
    TextInputElement::SetTextEngine(textEngine);
    // A painted element setter marks this App frame dirty (#760 phase 2).
    // Frame-only: the element's mark scopes itself to the kept pictures above
    // it (#1116).
    Element::SetRenderDirtyHook([](void* app) { static_cast<App*>(app)->_renderDirty = true; }, this);

    // Set Yoga pixel grid to match display scale (e.g. 2.0 on retina).
    // Without this, Yoga rounds positions to whole points (1px resolution),
    // causing up to 1 device pixel centering error for text depending on
    // whether (ascent+descent) maps to an even or odd pixel count.
    float displayScale = textEngine->GetContentScale();
    if (displayScale > 0) {
        SetLayoutPointScale(displayScale);
    }

    if (_useJavaScript) {
        InitializeJavaScript();
    } else {
        BuildDemoScene();
    }
}

void App::Shutdown() {
    // Clear static text engine pointers if they point to our engine
    // (prevents surviving windows from using our soon-to-be-destroyed engine)
    if (TextElement::GetTextEngine() == _textEngine) {
        TextElement::SetTextEngine(nullptr);
    }
    if (TextInputElement::GetTextEngine() == _textEngine) {
        TextInputElement::SetTextEngine(nullptr);
    }
    Release(_textEngine, _services.textEngine);
    Element::ClearRenderDirtyHook(this);

    // Stop session managers BEFORE destroying the task queue: each running
    // manager owns an autosave loop thread that submits ticks through a raw
    // TaskQueue* — destroying the queue first leaves those threads
    // submitting into freed memory until the registry reset far below.
    // Stop() also gives dirty documents their PreShutdown backup while the
    // JS runtime is still alive, and is a no-op if JS already stopped the
    // session. (#287 item 15)
    if (_sessionManagerRegistry) {
        _sessionManagerRegistry->ForEach([](SessionManager& m) { m.Stop(); });
    }

    // Stop terminal sessions BEFORE the task queues die: each session owns a
    // PTY reader thread; StopAll() closes the PTYs (unblocking the reads) and
    // joins the threads (#561). Also clear the element-facing static pointers
    // so a surviving window can't render through a dead engine.
    UnwireHostedElements();
    if (_terminalEngine) {
        _terminalEngine->StopAll();
    }

    // Abort any in-flight HTTP request BEFORE joining the task queue. A request
    // parked in a network wait (e.g. a slow model-addon download) blocks its
    // worker until the response or timeout arrives; without this, the worker
    // join below hangs the quit. CancelAll() closes the native request so the
    // worker returns promptly. The dropped completion is safe: ProcessCompletions
    // does not run past here, so ~TaskQueue destroys the completion without invoking it
    // (no SafeJSCall into the soon-to-be-torn-down JS context). #346
    HTTPBindings::CancelAll(_jsRuntime.get());

    // Canvases borrow the task queue for their timelapse PNG encode (#492
    // item 2) and outlive it (the registry is reset further down), so hand
    // it back before the queue dies. Any encode in flight is cancelled.
    if (_canvasRegistry) _canvasRegistry->DetachTaskQueue();

    // Destroy task queue first: joins workers before JS/elements are destroyed
    Release(_taskQueue, _services.tasks);
    Release(_evalLane, _services.evalLane);
    _historyLane.reset();

    // A copy-back under way finishes its rename or stops at its next block
    // (the share as it was, the working folder for recovery) before the
    // owner files go: none lands after another machine could claim it.
    if (_workingCopies) _workingCopies->Stop();
    // Owner files go once no worker can still beat them (a beat in flight
    // would otherwise land after the delete). Bounded: a read and a delete
    // each, on the main thread.
    ReleaseDocumentOwnersNow(true);

    _root.reset();
    TearDownJavaScript();
    // The window's stores closed with the JS: the working folders whose last
    // commit the share holds go; the rest stay for recovery.
    if (_workingCopies) _workingCopies->ForgetAll();
    Release(_workingCopies, _services.workingCopies);
    // The players' views go with the JS that opened them.
    Release(_webVideo, _services.webVideo);
    Release(_animationController, _services.animation);
    Release(_sharedValueRegistry, _services.sharedValues);
    // LassoState and CanvasRegistry both hold the TextureRegistry and release
    // textures back to it in their destructors, so they MUST be torn down before
    // it. Reset LassoState here, not in ~App() member destruction: that runs
    // AFTER this Shutdown() frees _textureRegistry, and ~LassoState would release
    // cached mask textures through a dangling registry pointer and abort the
    // quit (when a selection has a rasterized mask). #346
    Release(_lassoState, _services.lasso);
    // Video sessions release their output textures back to the registry,
    // so the engine must go before TextureRegistry too.
    Release(_videoEngine, _services.video);
    // CanvasRegistry must release before TextureRegistry — Canvas
    // destructors release their layer textures back to the registry.
    Release(_canvasRegistry, _services.canvases);
    ShutdownTakeRecorder();
    Release(_graphRegistry, _services.graphs);
    Release(_actionLogRegistry, _services.actionLogs);
    Release(_sessionManagerRegistry, _services.sessions);
    Release(_pipelineRegistry, _services.pipelines);
    Release(_sheetRegistry, _services.sheets);
    Release(_effectRegistry, _services.effects);
    Release(_sceneRegistry, _services.scenes);
    Release(_sceneViewRegistry, _services.sceneViews);
    Release(_meshRegistry, _services.meshes);
    Release(_textureRegistry, _services.textures);
    _sceneRenderer.reset();
    _hoverPath.clear();
    _pressedElement = nullptr;
    _focusedElement = nullptr;
    _capturedElement = nullptr;
    // The renderer and the dialog window are the platform's, and the executor
    // registry, the terminal engine and App itself live to ~App: the bindings' view of them goes
    // once no JS runs.
    _services.renderer = nullptr;
    _services.executors = nullptr;
    _services.terminals = nullptr;
    _services.renderDirty = nullptr;
    _services.renderDirtyContext = nullptr;
    _services.dialogParentWindow = nullptr;
    // Every service went through Release: a field added to BindingServices
    // that Shutdown never releases prints this on every quit, and the golden
    // path fails on it (scripts/golden-path.mjs, SHUTDOWN_FAULT).
    if (!_services.Empty()) {
        std::fprintf(stderr, "[App] Shutdown left a BindingServices field set (release it with App::Release)\n");
    }
}

void App::SetWebVideoPlayer(std::unique_ptr<IWebVideoPlayer> player) {
    _pendingWebVideoPlayer = std::move(player);
}

bool App::RecreateVideoEngineForTests() {
    if (!_videoEngine || !_renderer) return false;
    Release(_videoEngine, _services.video);
    Set(_videoEngine, CreateVideoEngine(_renderer, _textureRegistry.get()), _services.video);
    return _videoEngine != nullptr;
}

void App::OnSystemSleep() {
    if (_videoEngine) _videoEngine->OnSystemSleep();
}

void App::OnSystemWake() {
    if (_videoEngine) _videoEngine->OnSystemWake();
}

bool App::PostSystemSleepForTests(bool sleep) {
    if (!_postSystemSleepForTests) return false;
    _postSystemSleepForTests(sleep);
    return true;
}

void App::SetWindowSize(int width, int height) {
    if (_windowWidth != width || _windowHeight != height) {
        _windowWidth = width;
        _windowHeight = height;
        if (_takeRecorder) _takeRecorder->OnWindowSize(width, height);
        // Note: Platform code (WinMain/macOS) is responsible for calling renderer->Resize()
        // with the correct physical pixel dimensions
        // Update root element size to match window (logical pixels)
        if (_root) {
            _root->SetWidth(static_cast<float>(width));
            _root->SetHeight(static_cast<float>(height));
        }
        _layoutDirty = true;
        MarkPaintChanged();
    }
}

void App::ToggleFPSDisplay() {
    if (!_renderer) return;
    auto mode = _renderer->GetDebugMode();
    if (hasFlag(mode, DebugMode::ShowFPS)) {
        // Turn off FPS display
        mode = static_cast<DebugMode>(static_cast<uint32_t>(mode) & ~static_cast<uint32_t>(DebugMode::ShowFPS));
    } else {
        // Turn on FPS display
        mode = mode | DebugMode::ShowFPS;
    }
    _renderer->SetDebugMode(mode);
    SetDirty();
}

void App::Update() {
    _updateCount++;
    // Drain the element graveyard first: elements unmounted since the last
    // tick (possibly mid-pointer-dispatch) get destroyed here, where no
    // event dispatch is ever on the stack. See ElementBindingState::
    // pendingRelease for the full story. (#287 item 16)
    ElementBindings::ReleaseUnmounted(_jsRuntime.get());

    // Spike-detector instrumentation: time each phase, stash to per-phase
    // accumulators, and dump a per-phase breakdown to stderr when the
    // total exceeds a threshold. Gated on env MAGERIE_UPDATE_SPIKE_US so
    // production runs stay quiet; default 500 µs. Lets "stutter every few
    // seconds" be attributed to a specific Update phase (timer callback,
    // animation tick, layout recalc, hover walk) without sprinkling
    // ad-hoc fprintf around the function. Phase timings are sub-µs each
    // when nothing happens — the overhead with the env var unset is one
    // env lookup at startup (SpikeLog.h).
    const int64_t s_spikeThresholdUs = SpikeThresholdUs();
    const bool s_spikeLog = s_spikeThresholdUs > 0;
    auto updateStart = std::chrono::high_resolution_clock::now();
    int64_t phaseTextEngineUs = 0, phaseTaskQueueUs = 0, phaseMcpUs = 0;
    int64_t phaseAnimCtrlUs = 0, phaseSharedValUs = 0, phaseRAFUs = 0;
    int64_t phaseTimersUs = 0, phasePipelineUs = 0, phaseCursorBlinkUs = 0, phaseLayoutUs = 0;
    int64_t phaseHoverUs = 0, phaseResolveCursorUs = 0, phaseCanvasDrainUs = 0;
    auto phaseT0 = updateStart;
    auto markPhase = [&](int64_t& out) {
        if (!s_spikeLog) return;
        auto t = std::chrono::high_resolution_clock::now();
        out = std::chrono::duration_cast<std::chrono::microseconds>(t - phaseT0).count();
        phaseT0 = t;
    };

    // Re-claim static text engine pointer for this window's frame.
    // In multi-window, another window's shutdown may have cleared or invalidated it.
    if (_textEngine) {
        TextElement::SetTextEngine(_textEngine);
        TextInputElement::SetTextEngine(_textEngine);
    }
    markPhase(phaseTextEngineUs);

    // Calculate delta time for animations. The JS clock (setTimeout's, and
    // the rAF timestamp) moves here too, at the top of the pass, so all JS
    // the pass runs sees its time (AdvanceJSClock).
    const double deltaTime = AdvanceClock();
    AdvanceJSClock(deltaTime);

    // Process completed async tasks (image loads, etc.)
    // Time-budgeted drain: a burst of completions (several decoded images
    // whose UploadTexture completions land together, or an autosave tick)
    // must not run unbounded on the main thread — a single 118ms drain
    // measured 2026-06 on Windows reads as a ~1s dip in the rolling-average
    // FPS overlay. The remainder defers, in order, to subsequent Updates.
    // A completion marks no frame itself (#940), as a timer marks none
    // (#932): what it changes marks it (a setter, a commit, a texture write,
    // Yoga), so an idle board's autosave ticks and owner beats draw nothing.
    constexpr int64_t kTaskCompletionBudgetUs = 3000;
    if (_taskQueue) _taskQueue->ProcessCompletions(kTaskCompletionBudgetUs);
    markPhase(phaseTaskQueueUs);

    // Drain eval-lane completions (AGR P3.1): epoch slice done/trampoline
    // settlements land here. 0 = drain all (completions are fast).
    if (_evalLane) _evalLane->ProcessCompletions(0);
    // History's encodes and spill writes (#920): pointer swaps.
    if (_historyLane) _historyLane->ProcessCompletions(0);
    markPhase(phaseMcpUs);   // eval lane; the MCP pump below adds to it

    // #554 Phase C: frame-paced dab capture — stroke-in-flight canvases
    // with "record brush motion" armed queue one DabDelta crop (GPU blit
    // only; the expensive half rides the drain below).
    if (_canvasRegistry) _canvasRegistry->TickTimelapseDabCaptures();

    // #317: the autosave's layer readbacks that have landed go to the task
    // queue (PNG encode, hash, write); none pending is a no-op.
    if (_canvasRegistry) _canvasRegistry->TickLayerFileReadbacks();

    // #1308: input histograms that have landed go to their JS callbacks.
    if (_textureRegistry) _textureRegistry->TickHistograms();
    // Async readbacks that landed go to their callbacks: Color Palette's
    // downsample (#1307), the key-region verdict (#1306), Color Drop's map (#1392).
    if (_textureRegistry) _textureRegistry->TickReadbacks();

    // #488 P2b: materialize at most one deferred timelapse capture (bbox
    // readback + PNG encode) per frame — restricted to SMALL patches while
    // any stroke is in flight (#554 D5), so the heavy cost never lands on
    // the stroke path.
    if (_canvasRegistry) _canvasRegistry->DrainOneTimelapseCapture();

    // #766: one paint-history tier step (GPU -> encoded memory -> spill
    // file, or a drop past the disk budget) while no stroke is in flight.
    if (_canvasRegistry) _canvasRegistry->DrainHistoryTiers();
    markPhase(phaseCanvasDrainUs);   // dab tick + timelapse capture + history tier step

    // Video playback frame pump: sessions pull their newest decoded frame
    // into their output textures. Only redraw-worthy when a frame landed.
    if (_videoEngine && _videoEngine->Tick()) {
        MarkPaintChanged();
    }

    // Terminal frame pump (#561): drain a bounded slice of pending PTY bytes
    // into each session's parser. True only when visible content changed
    // (respects DEC 2026 synchronized-output holds).
    if (_terminalEngine && _terminalEngine->Tick()) {
        MarkPaintChanged();
    }

    if (TickRecord()) _renderDirty = true;

    // End the agent activity hold once it lapses (the agent server's
    // pre-dispatch hook begins it).
    useractivity::Tick();
    // Match the long-job hold to its count (a job's hold can be released on
    // a worker, #941).
    longjob::Tick();
    // Retry a runtime-file write a reader blocked (#857).
    AgentRuntimeFile::Tick();
    // Owner-file heartbeats (core/storage/DocumentOwner.h).
    ServiceDocumentOwners();

    // Process pending MCP HTTP requests (queued from server thread → main thread)
    {
        if (MCPBindings::ProcessPending(_jsRuntime.get())) {
            _layoutDirty = true;
            MarkPaintChanged();
            _agentRequestUpdates++;
        }
    }
    { int64_t rest = 0; markPhase(rest); phaseMcpUs += rest; }

    // Tick element-bound animations, off the HOST clock when one is installed
    // (#676): a demo take spends 40-70 ms of wall per 16.67 ms of shot, so
    // `deltaTime` made a fade's phase depend on render speed.
    // ConsumeAnimationDeltaSec returns 0 until the host pushes the next frame, so
    // the #669 settle pump's extra updates advance nothing. The loop idles between
    // frames (runtime/MainLoop.h): after a pause, an animation started since gets
    // one nominal frame, not the whole pause.
    constexpr double kFirstAnimStepSec = 1.0 / 60.0;
    const double wallAnimDelta = _animatingAfterUpdate ? deltaTime : std::min(deltaTime, kFirstAnimStepSec);
    const double animDelta = _animationClockInstalled ? ConsumeAnimationDeltaSec() : wallAnimDelta;
    if (_animationController && _animationController->Tick(animDelta)) {
        _layoutDirty = true;
        MarkPaintChanged();
    }
    markPhase(phaseAnimCtrlUs);

    // Tick shared value animations (same clock: they leak identically).
    if (_sharedValueRegistry && _sharedValueRegistry->Tick(animDelta)) {
        MarkPaintChanged();
    }
    markPhase(phaseSharedValUs);
    _animatingAfterUpdate =
        (_animationController && _animationController->HasActiveAnimations()) ||
        (_sharedValueRegistry && _sharedValueRegistry->HasActiveAnimations());

    // Fire requestAnimationFrame callbacks (before timers, aligned with display link)
    if (_jsRuntime && _jsRuntime->FireFrameCallbacks()) {
        _renderDirty = true;  // JS: its paint changes come through element marks
    }
    markPhase(phaseRAFUs);

    // Tick JavaScript timers (setTimeout, setInterval); the clock moved at the
    // top of the pass. A fired timer marks nothing itself (#932): what its
    // callback changes marks the frame (a commit, a painted setter, a texture
    // write, Yoga dirtied), so an idle timer draws no frame.
    if (_jsRuntime) _jsRuntime->TickTimers(0.0);
    // magerie.setRealTimeout (#708): wall time, whatever the clock above does
    // (a headless export's steps included).
    if (_jsRuntime) _jsRuntime->TickRealTimers();
    markPhase(phaseTimersUs);

    // Eval-thread → main marshaling (AGR P3.1, spec C2 crossing 2):
    // pipeline events and settle batches produced off-main post here.
    // Cross-platform drain. Windows' frame loop also drains, which
    // is harmless (FIFO; whichever runs first delivers). Before the
    // tick so this frame's deliveries precede this frame's slice.
    MainThreadQueue::Drain();

    // Native pipeline scheduler tick (AGR P2.5): one scheduling decision
    // and at most one budget-bounded execute slice per pipeline per
    // frame. Executor JS runs inside via SafeJSCall, exactly like the
    // timer-driven path this replaced; settles mark dirty through the
    // reconciler/batch-delivery path, so no blanket flag is needed here.
    if (_pipelineRegistry) {
        _pipelineRegistry->ForEach([](Pipeline& p) { p.Tick(); });
    }
    // Attribute the MainThreadQueue drain + pipeline execute slice to their
    // own phase. Unmarked, they fall into phaseCursorBlinkUs (the next
    // markPhase), and a heavy composite slice on doc-open reads as a
    // multi-ms "cursorBlink" in the UPDATE-SPIKE log.
    markPhase(phasePipelineUs);

    // Check if text input cursor blink needs update. The clock is decided HERE
    // rather than inside the element (#675): normally the wall clock, and the
    // take's own clock while a host has installed one, so a recorded frame
    // draws the same caret no matter how long the machine took to get to it.
    TickCaret();
    // The renderer's own deadline (IRenderer::NextDeadline): Service answers
    // it with no frame due, and a tick that only updates does too (#1279).
    if (_renderer) _renderer->ServiceDeadline();
    // The microtask checkpoint (HasPendingScriptJobs): continuations queued
    // by anything above after the timers' own checkpoint (a MainThreadQueue
    // completion, an executor slice) run here, before layout, so the state
    // they set is laid out and drawn in this frame.
    if (_jsRuntime) _jsRuntime->ExecutePendingJobs();
    markPhase(phaseCursorBlinkUs);

    // Update layout if dirty. The reconciler marks layout for structure and
    // changed layout keys only (#760 phase 1); a change that reaches Yoga by
    // another way (a measured text re-measuring) dirties the Yoga tree itself.
    bool layoutRan = false;
    if (!_layoutDirty && _root && _root->IsLayoutDirty()) _layoutDirty = true;
    if (_layoutDirty && _root) {
        auto layoutStart = std::chrono::high_resolution_clock::now();
        _root->CalculateLayout(static_cast<float>(_windowWidth), static_cast<float>(_windowHeight));
        _layoutPasses++;
        _root->UpdateLayoutRects(0, 0);
        auto layoutEnd = std::chrono::high_resolution_clock::now();
        _lastLayoutTimeUs = std::chrono::duration_cast<std::chrono::microseconds>(layoutEnd - layoutStart).count();
        // Layout is clean now; the fresh rects still need a paint. The layout
        // phase OWNS clearing this flag — Render() clearing it blind (the old
        // contract) let a caller that rendered without a preceding Update()
        // consume the flag and paint stale rects, with no later pass to fix it
        // (the Windows wheel handler hit exactly that: timeline wheel-zoom
        // committed new widths that never got laid out until the next click).
        _layoutDirty = false;
        _renderDirty = true;  // moved rects and re-measured text marked themselves (#1116)
        layoutRan = true;
    } else if (_root && _root->LayoutRectsStale()) {
        // An input to the rects changed with Yoga's layout clean (a static
        // transform's value, a hit slop; #1001): a rects-only pass, which
        // visits the stale paths alone, so hit-testing sees it this frame.
        _root->UpdateLayoutRects(0, 0);
    }
    markPhase(phaseLayoutUs);
    // Players follow their nodes' rects, pan and zoom included.
    if (_webVideo) _webVideo->Follow();

    // A React commit can change hit-testing inputs (pointerEvents, layout)
    // without a mouseMoved:, leaving the hover stale: re-run hit testing so the
    // cursor resolves against what is under it now. Skipped during pointer
    // capture.
    // `_viewportInteracting` suppresses only the LAYOUT-driven catch-up (#326):
    // a pan or zoom marks layout dirty every frame and this walk is O(viewport);
    // SetViewportInteracting(false) re-arms _hoverDirty for one settle walk.
    // It never suppresses an EXPLICIT invalidation (#677): `_hoverDirty` comes
    // from discrete events (pointerEvents changed, capture ended), one walk each.
    // A recorded take drives the camera every frame, so suppressing it left a wire
    // drag's hover stale (the source port lit) until the next move.
    const bool hoverWalkWanted = _hoverDirty || (layoutRan && !_viewportInteracting);
    if (_root && !_capturedElement && hoverWalkWanted) {
        if (DispatchHoverUpdate(_mouseX, _mouseY)) {
            MarkPaintChanged();
        }
        _hoverDirty = false;
        RefreshPressTarget();
    }
    markPhase(phaseHoverUs);

    // Re-resolve cursor against the current hover path. Catches the case
    // where React swaps a hovered element's `style.cursor` (e.g. activating
    // the lasso input layer) — without this, the cursor only updates on
    // the next mouseMoved:.
    ResolveCursorFromHover();
    markPhase(phaseResolveCursorUs);

    // Stale-frame check on idle frames (#760 phase 0, MAGERIE_STALE_FRAME_CHECK).
    // Twice a second at most, and only on a frame nothing marked dirty.
    if (_staleCheckAuto && _staleCheck && !_layoutDirty && !_renderDirty) {
        auto now = std::chrono::steady_clock::now();
        if (now - _lastStaleCheck >= std::chrono::milliseconds(500)) {
            _lastStaleCheck = now;
            StaleFrameResult r = CheckStaleFrame();
            if (r.stale) {
                fprintf(stderr, "[STALE-FRAME] %d px differ (max delta %d) in [%d,%d]-[%d,%d] of %dx%d\n",
                    r.diffPixels, r.maxDelta, r.minX, r.minY, r.maxX, r.maxY, r.width, r.height);
                fflush(stderr);
            }
            if (r.residentPixels > 0) {
                fprintf(stderr, "[STALE-FRAME] the read-back changed at rest: %d px (max delta %d) in [%d,%d]-[%d,%d], nothing drawn since (the GPU or its driver)\n",
                    r.residentPixels, r.residentMaxDelta, r.residentMinX, r.residentMinY, r.residentMaxX, r.residentMaxY);
                fflush(stderr);
            }
        }
    }

    if (s_spikeLog) {
        auto updateEnd = std::chrono::high_resolution_clock::now();
        int64_t totalUs = std::chrono::duration_cast<std::chrono::microseconds>(
            updateEnd - updateStart).count();
        if (totalUs >= s_spikeThresholdUs) {
            fprintf(stderr,
                "[UPDATE-SPIKE] total=%lldus  textEngine=%lld taskQueue=%lld mcp=%lld "
                "animCtrl=%lld sharedVal=%lld RAF=%lld timers=%lld pipeline=%lld cursorBlink=%lld "
                "layout=%lld hover=%lld resolveCursor=%lld canvasDrain=%lld\n",
                static_cast<long long>(totalUs),
                static_cast<long long>(phaseTextEngineUs),
                static_cast<long long>(phaseTaskQueueUs),
                static_cast<long long>(phaseMcpUs),
                static_cast<long long>(phaseAnimCtrlUs),
                static_cast<long long>(phaseSharedValUs),
                static_cast<long long>(phaseRAFUs),
                static_cast<long long>(phaseTimersUs),
                static_cast<long long>(phasePipelineUs),
                static_cast<long long>(phaseCursorBlinkUs),
                static_cast<long long>(phaseLayoutUs),
                static_cast<long long>(phaseHoverUs),
                static_cast<long long>(phaseResolveCursorUs),
                static_cast<long long>(phaseCanvasDrainUs));
            fflush(stderr);
        }
    }
}

void App::TickCaret() {
    if (!_focusedElement) return;
    if (auto* textInput = dynamic_cast<TextInputElement*>(_focusedElement)) {
        const double caretNowMs = _caretClockInstalled
            ? _caretClockMs
            : std::chrono::duration<double, std::milli>(
                  std::chrono::high_resolution_clock::now().time_since_epoch()).count();
        if (textInput->UpdateCursorBlink(caretNowMs)) {
            textInput->MarkRenderDirty();  // the caret's own element (#1116)
        }
    }
}

void App::AdvanceJSClock(double deltaTime) {
    // Called at the top of the pass, before the rAF callbacks: moved only in
    // TickTimers (late in the pass), every frame callback, and any JS an agent
    // request or a task completion ran before it, sees the PREVIOUS pass's
    // time. After an idle pause and a key press handled outside any pass, the
    // first frame would carry the time from before the pause and the second
    // jump the whole pause, so an ease that starts on its first frame (a node
    // fit, a setView transition) lands in two steps.
    if (_jsRuntime) _jsRuntime->BeginPass(deltaTime, !_clockStepped);
}

double App::AdvanceClock() {
    const auto now = std::chrono::high_resolution_clock::now();
    _clockStepped = false;
    if (_firstUpdate) {
        _firstUpdate = false;
        _lastUpdateTime = now;
        return 0.0;
    }
    // A headless export's steps are the clock: animations, transitions and
    // the rAF time move a frame of the video a step, however long it took.
    const auto duration = std::chrono::duration_cast<std::chrono::microseconds>(now - _lastUpdateTime);
    _lastUpdateTime = now;
    if (_takePlayer && _takePlayer->SteppedClock()) {
        const double step = _stepSec;
        _stepSec = 0;
        _clockStepped = true;
        return step;
    }
    return duration.count() / 1000000.0;
}

void App::Service() {
    _serviceCount++;
    // Elements a timer or request unmounted since the last pass (see Update).
    ElementBindings::ReleaseUnmounted(_jsRuntime.get());
    // A timer callback can commit React work that measures text (see Update).
    if (_textEngine) {
        TextElement::SetTextEngine(_textEngine);
        TextInputElement::SetTextEngine(_textEngine);
    }

    const double deltaTime = AdvanceClock();
    AdvanceJSClock(deltaTime);   // as in Update

    // As in Update: budgeted, and a completion marks no frame itself (#940).
    constexpr int64_t kTaskCompletionBudgetUs = 3000;
    if (_taskQueue) _taskQueue->ProcessCompletions(kTaskCompletionBudgetUs);
    if (_evalLane) _evalLane->ProcessCompletions(0);
    if (_historyLane) _historyLane->ProcessCompletions(0);

    if (_terminalEngine && _terminalEngine->Tick()) MarkPaintChanged();
    // A background export's events come with no frame due (the window plays
    // nothing): its progress and its end.
    if (_takeExport && _takeExport->TickBackground()) {
        _layoutDirty = true;
        MarkPaintChanged();
    }

    ServiceDocumentOwners();
    useractivity::Tick();
    longjob::Tick();
    AgentRuntimeFile::Tick();
    {
        if (MCPBindings::ProcessPending(_jsRuntime.get())) {
            _layoutDirty = true;
            MarkPaintChanged();
            _agentRequestUpdates++;
        }
    }

    // As in Update: a fired timer marks nothing itself (#932).
    if (_jsRuntime) _jsRuntime->TickTimers(0.0);
    if (_jsRuntime) _jsRuntime->TickRealTimers();

    MainThreadQueue::Drain();

    // The caret is a deadline (NextDeadline), so its toggle runs here too:
    // without it, a due blink deadline that only Service answers stays due,
    // and the loop spins on it with the caret frozen.
    TickCaret();
    // The renderer's own deadline, as in Update (#1279).
    if (_renderer) _renderer->ServiceDeadline();

    // The microtask checkpoint (HasPendingScriptJobs): a completion the drain
    // above delivered resolves its Promise here, not at the next timer.
    if (_jsRuntime) _jsRuntime->ExecutePendingJobs();

    // A cursor style a timer set applies now, not at the next frame.
    ResolveCursorFromHover();
}

bool App::HasPendingScriptJobs() const {
    return _jsRuntime && _jsRuntime->HasPendingJobs();
}

const char* App::WantsFrameReason() const {
    // A gesture (drag, pan, paint) frames as it always did: its handlers
    // poll the live pointer per frame (#488) and expect a steady cadence.
    if (_capturedElement) return "pointerCapture";
    // An explicit hover invalidation waits for Update's hover walk.
    if (_hoverDirty) return "hover";
    // A layout setter dirties Yoga only; Update lays it out and draws it.
    if (_root && _root->IsLayoutDirty()) return "layout";
    if (_animationController && _animationController->HasActiveAnimations()) return "animation";
    if (_sharedValueRegistry && _sharedValueRegistry->HasActiveAnimations()) return "sharedValue";
    if (_jsRuntime && _jsRuntime->HasFrameCallbacks()) return "rAF";
    if (_pipelineRegistry) {
        bool any = false;
        _pipelineRegistry->ForEach([&](Pipeline& p) { if (!any && p.WantsTick()) any = true; });
        if (any) return "pipeline";
    }
    if (_canvasRegistry && _canvasRegistry->HasPendingFrameWork()) return "canvas";
    // Polled per Update (TickHistograms), so frames come until they land.
    if (_textureRegistry && _textureRegistry->HasPendingHistograms()) return "histogram";
    if (_textureRegistry && _textureRegistry->HasPendingReadbacks()) return "readback";
    if (_videoEngine && _videoEngine->WantsTick()) return "video";
    if (_terminalEngine && _terminalEngine->HasPending()) return "terminal";
    if (_takePlayer && _takePlayer->IsPlaying()) return "replay";
    // The stale-frame diagnostic compares rendered frames, so it keeps them.
    if (_staleCheckAuto && _staleCheck) return "staleCheck";
    return nullptr;
}

DocumentOwnerRegistry& App::GetDocumentOwners() {
    if (!_documentOwners) {
        std::random_device rd;
        char window[17];
        snprintf(window, sizeof window, "%08x%08x", rd(), rd());
        _documentOwners = std::make_unique<DocumentOwnerRegistry>(DocumentOwnerIdentity{
            GetFileSystem().MachineName(),
            os::CurrentProcessId(), window});
    }
    return *_documentOwners;
}

WorkingCopies& App::GetWorkingCopies() {
    if (!_workingCopies) {
        IFileSystem& fs = GetFileSystem();
        Set(_workingCopies, std::make_unique<WorkingCopies>(fs, AppData::WorkingRoot(fs)), _services.workingCopies);
    }
    return *_workingCopies;
}

void App::ServiceDocumentOwners() {
    if (!_documentOwners || !_taskQueue) return;
    for (std::shared_ptr<DocumentOwnerRegistry::Slot>& slot :
         _documentOwners->TakeDue(DocumentOwnerRegistry::Clock::now())) {
        const DocumentOwnerIdentity me = _documentOwners->Identity();
        _taskQueue->Submit<DocumentBeat>(
            [slot, me]() { return DocumentOwnerRegistry::Beat(*slot, me); },
            [this, slot](DocumentBeat beat) {
                if (!_documentOwners) return;
                _documentOwners->BeatDone(slot.get(), DocumentOwnerRegistry::Clock::now());
                if (beat.outcome != DocumentBeatOutcome::Lost || !_documentOwners->DropIf(slot.get())) return;
                {
                    // Another window has it now: this one never touches the file again.
                    std::lock_guard<std::mutex> lock(slot->fileMutex);
                    slot->live = false;
                }
                DocumentBindings::NotifyOwnerLost(*this, slot->docPath, beat.holder);
            },
            nullptr, "document-owner-beat");
    }
}

void App::ReleaseDocumentOwnersNow(bool workersJoined) {
    if (!_documentOwners) return;
    const DocumentOwnerIdentity me = _documentOwners->Identity();
    for (std::shared_ptr<DocumentOwnerRegistry::Slot>& slot : _documentOwners->DropAll()) {
        DocumentOwnerRegistry::Release(*slot, me);
    }
    // A claim still queued when the workers joined ran to its end there, and
    // its completion never will: a file it made is ours, and goes too. (While
    // the workers live, DropAll cancelled them, and each completion lets go
    // of what its claim made.)
    if (!workersJoined) return;
    for (const std::string& docPath : _documentOwners->TakePendingClaims()) {
        DocumentOwnerRegistry::Slot unheld;
        unheld.docPath = docPath;
        DocumentOwnerRegistry::Release(unheld, me);
    }
}

std::optional<mainloop::Clock::time_point> App::NextDeadline() const {
    using mainloop::Clock;
    std::optional<Clock::time_point> next;
    auto take = [&](Clock::time_point t) { if (!next || t < *next) next = t; };
    const auto now = Clock::now();

    // JS timers run on the runtime's clock, which the top of each pass moves
    // by real time since the last: due = last pass + time left on that clock.
    // The real-time list (magerie.setRealTimeout) reads the wall clock, so its
    // time left is from now. Under a host timer clock (#708) the main list
    // reports only what is already due.
    if (_jsRuntime && !_firstUpdate) {
        const double sinceLast = std::chrono::duration<double>(
            std::chrono::high_resolution_clock::now() - _lastUpdateTime).count();
        const auto takeIn = [&](double left) {
            take(now + std::chrono::duration_cast<Clock::duration>(
                std::chrono::duration<double>(left > 0 ? left : 0)));
        };
        if (const double in = _jsRuntime->NextTimerInSec(); in >= 0) takeIn(in - sinceLast);
        if (const double in = _jsRuntime->NextRealTimerInSec(); in >= 0) takeIn(in);
    } else if (_jsRuntime && _jsRuntime->HasPendingTimers()) {
        take(now);
    }

    // The caret blinks on the wall clock; a take's clock is host-driven.
    if (_focusedElement && !_caretClockInstalled) {
        if (auto* textInput = dynamic_cast<TextInputElement*>(_focusedElement)) {
            const double nowMs = std::chrono::duration<double, std::milli>(
                std::chrono::high_resolution_clock::now().time_since_epoch()).count();
            const double inMs = textInput->NextBlinkInMs(nowMs);
            if (inMs >= 0) {
                take(now + std::chrono::duration_cast<Clock::duration>(
                    std::chrono::duration<double, std::milli>(inMs)));
            }
        }
    }

    if (auto t = MCPBindings::NextDeadline(_jsRuntime.get())) take(*t);
    // The renderer's: the mesh pass's targets after a pass larger than the
    // window (#1279).
    if (_renderer) {
        if (auto t = _renderer->NextDeadline()) take(*t);
    }
    // The agent activity hold ends on a deadline, so an idle loop wakes once to end it.
    if (auto t = useractivity::Deadline()) take(*t);
    // A runtime-file write waiting for its retry.
    if (auto t = AgentRuntimeFile::Deadline()) take(*t);
    // A background export's child is read ten times a second.
    if (_takeExport && _takeExport->PollsBackground()) take(now + std::chrono::milliseconds(100));
    // The next owner-file heartbeat.
    if (_documentOwners) {
        if (auto t = _documentOwners->NextDeadline()) take(*t);
    }

    if (_useJavaScript && ScriptLoader::IsDebugMode()) {
        take(_lastHotReloadCheck + std::chrono::seconds(1));
    }
    return next;
}

void App::RequestScriptReload() {
    _scriptReloadRequested = true;
    mainloop::Wake();
}

bool App::MaybeCheckHotReload() {
    if (!_useJavaScript) return false;
    if (_capturedElement) return false;   // deferred mid-gesture, checked on release
    if (_scriptReloadRequested) {
        _scriptReloadRequested = false;
        std::cout << "Hot reload: Reloading JavaScript (requested)..." << std::endl;
        ReloadJavaScript();
        std::cout << "Hot reload: Done!" << std::endl;
        SetDirty();
        return true;
    }
    if (!ScriptLoader::IsDebugMode()) return false;
    const auto now = mainloop::Clock::now();
    if (now - _lastHotReloadCheck < std::chrono::seconds(1)) return false;
    _lastHotReloadCheck = now;
    if (!CheckAndReloadScript()) return false;
    SetDirty();
    return true;
}

void App::ResolveCursorFromHover() {
    if (!_cursorOverride.empty()) return;

    std::string resolvedCursor;
    for (int i = static_cast<int>(_hoverPath.size()) - 1; i >= 0; --i) {
        const auto& style = _hoverPath[i]->GetCursorStyle();
        if (!style.empty()) {
            resolvedCursor = style;
            break;
        }
    }
    if (resolvedCursor != _currentCursorStyle) {
        _currentCursorStyle = resolvedCursor;
        if (_takeRecorder) _takeRecorder->OnCursorStyle(_currentCursorStyle, false);
        if (auto cb = _cursorChangeCallback) cb(_currentCursorStyle);
    }
}

void App::Render() {
    _renderCount++;
    if ((_layoutDirty || _renderDirty) && _sceneRenderer && _root) {
        // Defensive: _layoutDirty here means a caller skipped Update() (its
        // layout phase normally runs + clears it). Never paint stale rects —
        // run the pending layout now instead of silently discarding it.
        if (_layoutDirty) {
            _root->CalculateLayout(static_cast<float>(_windowWidth), static_cast<float>(_windowHeight));
            _layoutPasses++;
            _root->UpdateLayoutRects(0, 0);
            _layoutDirty = false;
        }
        Element::SetViewportSize(static_cast<float>(_windowWidth), static_cast<float>(_windowHeight));
        auto renderStart = std::chrono::high_resolution_clock::now();
        // The checks need a renderer whose pixels are a function of the scene
        // alone (IRenderer::SetExactRendering), switched here, between frames:
        // the stale check (#760) and the retain check (#1116) each compare
        // two draws of one scene; so does a test comparing renders (#1171).
        if (const bool exact = _staleCheck || _retainCheck || _exactForTests; _renderer && _rendererExact != exact) {
            _renderer->SetExactRendering(exact);
            _rendererExact = exact;
        }
        if (_staleCheck && _renderer) _renderer->RequestReadback();
        // A texture that joined or left the registry changes what an element
        // looking it up by id draws, with no setter to mark it (#1116).
        if (const uint64_t g = _textureRegistry ? _textureRegistry->MembershipGeneration() : 0; g != _textureMembershipSeen) {
            _textureMembershipSeen = g;
            Element::MarkAllPaintDirty();
        }
        if (_renderer) {
            for (uint64_t key : Element::TakeReleasedRetainKeys()) _renderer->ReleaseRetainedLayer(key);
            // The 3D editor's viewports render their own pass before the walk.
            MeshViewElement::PrepareAll(*_renderer);
        }
        if (_retainCheck && _renderer && Element::RetainLayerCount() > 0 && !_inStaleCheck) RenderRetainCheck();
        else if (_exportCursorOn && _takeExport) _sceneRenderer->Render(_root, [this](IRenderer& r) { DrawExportCursor(r); });
        else _sceneRenderer->Render(_root);
        auto renderEnd = std::chrono::high_resolution_clock::now();
        _lastRenderTimeUs = std::chrono::duration_cast<std::chrono::microseconds>(renderEnd - renderStart).count();
        if (const int64_t spikeUs = SpikeThresholdUs(); spikeUs > 0 && _lastRenderTimeUs >= spikeUs) {
            fprintf(stderr, "[RENDER-SPIKE] render=%lldus\n", static_cast<long long>(_lastRenderTimeUs));
            fflush(stderr);
        }
        if (renderprofile::Enabled() && _renderer && _lastRenderTimeUs >= SpikeThresholdUs()) renderprofile::Print(_lastRenderTimeUs, _renderer->GetRenderStats());
        _renderDirty = false;
        if (!_inStaleCheck) _framesRendered++;
        if (_staleCheck) _staleBaseline = true;
    }
}

void App::RefreshHoverState() {
    // Re-run hover detection with current mouse position
    // Useful after layout changes to detect hover on newly created elements
    if (_root) {
        // Ensure layout is up to date
        if (_layoutDirty) {
            _root->CalculateLayout(static_cast<float>(_windowWidth), static_cast<float>(_windowHeight));
            _layoutPasses++;
            _root->UpdateLayoutRects(0, 0);
        }

        if (DispatchHoverUpdate(_mouseX, _mouseY)) {
            _layoutDirty = true; MarkPaintChanged();
        }
    }
}

float App::SetLayoutPointScale(float scale) {
    auto config = const_cast<YGConfigRef>(YGConfigGetDefault());
    float previous = YGConfigGetPointScaleFactor(config);
    YGConfigSetPointScaleFactor(config, scale);
    return previous;
}

void App::RefreshFontScale() {
    if (!_textEngine) return;

    float oldScale = _textEngine->GetFontScaleFactor();
    _textEngine->RefreshFontScale();
    float newScale = _textEngine->GetFontScaleFactor();

    if (std::abs(newScale - oldScale) > 0.001f) {
        // Scale changed - mark all text elements dirty for re-measurement
        std::function<void(Element*)> markTextDirty = [&](Element* elem) {
            if (auto* text = dynamic_cast<TextElement*>(elem)) {
                text->MarkDirty();
            } else if (auto* input = dynamic_cast<TextInputElement*>(elem)) {
                input->MarkDirty();
            }
            for (auto& child : elem->GetChildren()) {
                markTextDirty(child.get());
            }
        };

        if (_root) {
            markTextDirty(_root.get());
        }
        _layoutDirty = true; MarkPaintChanged();
    }
}

bool App::IsTextInputFocused() const {
    return _focusedElement && _focusedElement->IsTextInput();
}

void App::SetFocus(Element* element) {
    if (_focusedElement == element) return;
    // The blur and the focus are one dispatch (#784).
    RunInputDispatch(InputDispatch::Focus, [&] {
        // Notify previous element it lost focus
        if (_focusedElement) {
            _focusedElement->OnBlur();
        }
        _focusedElement = element;
        // Notify new element it gained focus
        if (_focusedElement) {
            _focusedElement->OnFocus();
        }
    });
}

Element* App::FocusHeirOnRemoval(const Element* removed, Element* parent) const {
    bool inside = false;
    for (const Element* e = _focusedElement; e; e = e->GetParent()) {
        if (e == removed) { inside = true; break; }
    }
    if (!inside) return nullptr;
    // Only an ancestor still in the window: a parent in a subtree already
    // taken off would hand the keys to nothing anyone sees.
    Element* heir = nullptr;
    const Element* top = parent;
    for (Element* e = parent; e; e = e->GetParent()) {
        if (!heir && e->IsFocusable()) heir = e;
        top = e;
    }
    return top == _root.get() ? heir : nullptr;
}

void App::InheritFocus(Element* heir) {
    // Only where the removal left focus on nothing: a handler that focused
    // something else meanwhile keeps it.
    if (_focusedElement || !heir) return;
    _focusedElement = heir;
}

void App::RunInputDispatch(InputDispatch kind, const std::function<void()>& dispatch) {
    ElementBindings::RunInputDispatch(this, kind, dispatch);
}

bool App::DispatchHoverUpdate(float x, float y) {
    bool changed = false;
    RunInputDispatch(InputDispatch::Hover, [&] {
        changed = HitTesting::UpdateHoverState(_root, x, y, _hoverPath, x, y);
    });
    return changed;
}

void App::SetPointerCapture(Element* element) {
    _capturedElement = element;
}

void App::EndPointerCapture() {
    if (!_capturedElement) return;
    _capturedElement = nullptr;
    // Hover is NOT maintained while an element holds capture (see the
    // `!_capturedElement` guard in Update), so the path is stale the moment
    // capture ends: whatever was pressed still believes the cursor is on it.
    // Nothing re-armed it, so the stale hover survived until the next MOVE
    // event - or until an unrelated layout pass happened to run first, which
    // is real-time luck. Visible in the app as a port that stays lit after
    // you drop a wire on it until you move the mouse, and in a recorded take
    // as frames that depend on how fast the machine rendered (#677).
    _hoverDirty = true;
}

void App::ReleasePointerCapture(Element* element) {
    if (_capturedElement == element) {
        EndPointerCapture();
    }
}

void App::NotifyPointerCaptureLost() {
    // Called by the platform layer when the OS steals pointer capture
    // (window deactivation, alt+tab, modal dialog, etc.).
    // Fires a LostCapture event on the captured element so it can clean up state.
    if (!_capturedElement) return;
    Element* lost = _capturedElement;
    EndPointerCapture();
    if (_takeRecorder) _takeRecorder->OnCaptureLost();

    PointerEvent event;
    event.type = PointerEventType::LostCapture;
    // Event coordinates are meaningless for capture loss — zero them out.
    // The handler should reset state unconditionally, not inspect coordinates.
    RunInputDispatch(InputDispatch::LostCapture, [&] { lost->DispatchPointerEvent(event); });
}

void App::OnWindowFocus(bool focused) {
    if (focused == _windowFocused) return;
    _windowFocused = focused;
    if (_takeRecorder) _takeRecorder->OnWindowFocus(focused);
    if (auto cb = _windowFocusCallback) cb(focused);
}

void App::SetBackingScale(float scale) {
    if (scale <= 0 || scale == _backingScale) return;
    _backingScale = scale;
    if (_takeRecorder) _takeRecorder->OnBackingScale(scale);
}

void App::BuildDemoScene() {
    // Simplified test: Just boxes with flex layout, no text
    // This will help identify if the issue is with flex layout or text rendering

    auto root = std::make_shared<BoxElement>();
    root->SetBackgroundColor(Color::FromHex("#1a1a2e"));
    root->SetFlexDirection(FlexDirection::Column);
    root->SetPadding(Edge::All, 20);
    root->SetWidth(static_cast<float>(_windowWidth));
    root->SetHeight(static_cast<float>(_windowHeight));

    // Header - fixed height
    auto header = std::make_shared<BoxElement>();
    header->SetBackgroundColor(Color::FromHex("#16213e"));
    header->SetCornerRadius(8);
    header->SetHeight(60);
    header->SetMargin(Edge::Bottom, 16);

    // Content area - flex grow to fill remaining space
    auto content = std::make_shared<BoxElement>();
    content->SetBackgroundColor(Color::FromHex("#1f4068"));
    content->SetCornerRadius(8);
    content->SetFlexGrow(1);
    content->SetPadding(Edge::All, 16);
    content->SetFlexDirection(FlexDirection::Column);
    content->SetJustifyContent(Justify::FlexEnd);

    // Button row at bottom of content
    auto buttonRow = std::make_shared<BoxElement>();
    buttonRow->SetFlexDirection(FlexDirection::Row);
    buttonRow->SetGap(12);
    buttonRow->SetHeight(40);

    // Primary button
    auto primaryBtn = std::make_shared<BoxElement>();
    primaryBtn->SetBackgroundColor(Color::FromHex("#e94560"));
    primaryBtn->SetCornerRadius(6);
    primaryBtn->SetWidth(120);
    primaryBtn->SetHeight(40);

    // Secondary button
    auto secondaryBtn = std::make_shared<BoxElement>();
    secondaryBtn->SetBackgroundColor(Color::FromHex("#0f3460"));
    secondaryBtn->SetCornerRadius(6);
    secondaryBtn->SetBorderColor(Color::FromHex("#e94560"));
    secondaryBtn->SetBorderWidth(2);
    secondaryBtn->SetWidth(140);
    secondaryBtn->SetHeight(40);

    buttonRow->AddChild(primaryBtn);
    buttonRow->AddChild(secondaryBtn);
    content->AddChild(buttonRow);

    // Footer - fixed height
    auto footer = std::make_shared<BoxElement>();
    footer->SetBackgroundColor(Color::FromHex("#16213e"));
    footer->SetCornerRadius(8);
    footer->SetHeight(50);
    footer->SetMargin(Edge::Top, 16);

    root->AddChild(header);
    root->AddChild(content);
    root->AddChild(footer);

    _root = root;
    _layoutDirty = true; MarkPaintChanged();
}

bool App::CheckAndReloadScript() {
    if (!_useJavaScript || !ScriptLoader::IsDebugMode()) {
        return false;
    }

    if (ScriptLoader::CheckForChanges()) {
        std::cout << "Hot reload: Reloading JavaScript..." << std::endl;
        ReloadJavaScript();
        std::cout << "Hot reload: Done!" << std::endl;
        return true;
    }
    return false;
}

bool App::IsPointInWindowDraggableRegion(float x, float y) {
    if (!_root) return false;

    // Get the element at this point
    Element* hitElement = HitTesting::HitTest(_root, x, y);
    if (!hitElement) return false;

    // Walk up the tree from hit element to root
    // - If we find a click handler FIRST -> don't drag (interactive element)
    // - If we find windowDraggable FIRST -> do drag
    // This ensures clicking on text inside a button doesn't drag,
    // because the button's click handler is found before any drag region
    Element* current = hitElement;
    while (current) {
        if (current->HasClickHandler()) {
            return false;  // Interactive element takes priority
        }
        if (current->IsWindowDraggable()) {
            return true;   // Draggable region found
        }
        current = current->GetParent();
    }

    return false;
}

// Tear down this App's JS side: one path for a window closing (Shutdown) and
// a hot reload (ReloadJavaScript), so the two cannot drift (#748).
//
// 1. Native owners that outlive the binding states drop their callbacks,
//    which capture binding-state pointers.
// 2. The element tree under the root goes (the root stays for the next
//    script): its event handlers hold the old script's functions, and one
//    left alive keeps the whole runtime (#1092). ElementBindings::Cleanup
//    then frees the element wrappers and prototypes.
// 3. EVERY binding state goes while the context is still alive. A state's
//    destructor frees the JS values it holds and unhooks itself from the
//    process-wide owners that call it (the updater, Settings, file watches,
//    the progress registry, in-flight HTTP, open dialogs), so after this
//    nothing calls into, or frees on, this runtime. A new binding state is
//    reset here, not in Shutdown or ReloadJavaScript. The runtime's ledger
//    (bindings/RuntimeLedger.h) goes next to last: it releases every texture
//    reference, graph, pipeline and action log the script still held (#1092).
// 4. The runtime.
//
// What survives a reload: the session managers, which the next script takes
// over by id (document/session.ts) so autosave and recovery carry on, and
// what the app rather than a script holds. The next script creates its own
// graphs, pipelines and action logs, so the old script's would only pile up.
void App::TearDownJavaScript() {
    // Graphs hold `std::function` change callbacks captured by value over
    // a `GraphBindingState*`, and that state goes below, before the ledger
    // releases the old script's graphs; a native mutation in between would
    // dereference freed memory. Clear the callbacks here, first.
    if (_graphRegistry) {
        _graphRegistry->ForEach([](GraphCore& g) { g.ClearChangeCallback(); });
    }
    // Same UAF class for the other registries: their stored callbacks
    // capture the binding-state pointers destroyed below. Session managers
    // keep their autosave threads RUNNING across the reload (the next
    // script takes them over by id), but a tick with the callbacks cleared
    // is a no-op (DoAutoSaveTick returns without a backup callback) instead
    // of a call into freed SessionBindingState. JS re-registers every one
    // of these callbacks on boot. (#287 item 15)
    if (_sessionManagerRegistry) {
        _sessionManagerRegistry->ForEach([](SessionManager& m) {
            m.SetBackupCallback({});
            m.SetOnChange({});
            m.SetLockReleasedHookForTests({});
        });
    }
    if (_actionLogRegistry) {
        _actionLogRegistry->ForEach([](ActionLog& l) { l.SetOnChange({}); });
    }
    if (_pipelineRegistry) {
        _pipelineRegistry->ForEach([](Pipeline& p) {
            p.SetExecutorCallback({});
            p.SetOnChange({});
        });
    }
    _hoverPath.clear();
    _pressedElement = nullptr;
    _focusedElement = nullptr;
    // Steps 2 and 3, the binding states in BindingStates.cpp's reverse order
    // (js/tests/binding-state-teardown pins it).
    if (_jsRuntime) ElementBindings::Unregister(*_jsRuntime, _root.get());
    _jsRuntime.reset();
    // What is still registered once the old script is gone (#1092). Each
    // count should come back to the same number reload after reload: one
    // that climbs is something nobody will release or reuse.
    size_t sessions = 0, logs = 0;
    if (_sessionManagerRegistry) _sessionManagerRegistry->ForEach([&](SessionManager&) { ++sessions; });
    if (_actionLogRegistry) _actionLogRegistry->ForEach([&](ActionLog&) { ++logs; });
    fprintf(stderr, "[js-teardown] %zu textures still registered; %zu graphs, %zu pipelines, %zu session managers, %zu action logs\n",
            _textureRegistry ? _textureRegistry->GetTextureCount() : 0,
            _graphRegistry ? _graphRegistry->Size() : 0, _pipelineRegistry ? _pipelineRegistry->Size() : 0, sessions, logs);
}

void App::ReloadJavaScript() {
    // The running script hands its board to the next (#1028): it bakes it
    // into an archive and returns where, with the dirty state and the path.
    SetReloadHandoff(DocumentBindings::CollectReloadHandoff(*this));

    // A dialog still up keeps running under the reload; its answer then
    // calls nothing (#748).
    TearDownJavaScript();

    // The reloaded script claims its document again; what it held before
    // would be held for good.
    ReleaseDocumentOwnersNow(false);
    // And opens its own working copy: the old ones go if the share holds
    // them, and stay for recovery if not.
    if (_workingCopies) _workingCopies->ForgetAll();

    // Re-initialize JavaScript (the teardown cleared the tree under the root)
    InitializeJavaScript();
}

void App::InitializeJavaScript() {
    // Announce this process to shells outside the app (H2): the file says the
    // agent server is off until it starts. Once per process (the first
    // window); never under --test, whose tests point it at a scratch dir.
    // Nor in a background export's child, which is no instance of the
    // person's (BackgroundTakeExport.h).
    if (!g_testConfig.testMode && !g_testConfig.ExportWorker()) AgentRuntimeFile::EnableDefault();
    AgentLog::Start();  // the instance's log ring takes stderr from here (runtime/AgentLog.h)

    // Create JS runtime
    _jsRuntime = std::make_unique<JSRuntime>();
    _jsRuntime->Initialize();
    _jsRuntime->SetAppContext(this);
    _jsRuntime->SetServices(&_services);

    // Register native bindings
    ElementBindings::Register(*_jsRuntime);

    // Create or reuse root element for React to render into
    std::shared_ptr<BoxElement> root;
    if (_root) {
        // Reuse existing root (hot reload case)
        root = std::dynamic_pointer_cast<BoxElement>(_root);
    }
    if (!root) {
        // Create new root
        root = std::make_shared<BoxElement>();
        _root = root;
    }
    root->SetWidth(static_cast<float>(_windowWidth));
    root->SetHeight(static_cast<float>(_windowHeight));

    // Wrap root element for JS
    JSValue jsRoot = ElementBindings::WrapElement(*_jsRuntime, root);

    // Load JS bundle (timed for startup profiling)
    auto bundleLoadStart = std::chrono::high_resolution_clock::now();
    std::string bundle = ScriptLoader::LoadBundle();
    auto bundleLoadEnd = std::chrono::high_resolution_clock::now();
    if (bundle.empty()) {
        std::cerr << "Failed to load JS bundle, falling back to C++ demo scene" << std::endl;
        TearDownJavaScript();
        BuildDemoScene();
        return;
    }

    // Expose native startup timing on the magerie global before JS eval.
    // JS reads these in logStartupTiming() to build a unified timeline.
    {
        auto nativeInitMs = std::chrono::duration_cast<std::chrono::milliseconds>(
            bundleLoadStart - _initStartTime).count();
        auto bundleLoadMs = std::chrono::duration_cast<std::chrono::milliseconds>(
            bundleLoadEnd - bundleLoadStart).count();

        JSValue global = _jsRuntime->GetGlobal();
        JSValue magerieObj = global.GetProperty("magerie");
        magerieObj.SetProperty("_nativeInitMs", _jsRuntime->NewNumber(static_cast<double>(nativeInitMs)));
        magerieObj.SetProperty("_bundleLoadMs", _jsRuntime->NewNumber(static_cast<double>(bundleLoadMs)));
    }

    JSValue result = ScriptLoader::LastLoadWasBytecode()
        ? _jsRuntime->EvaluateBinary(bundle)
        : _jsRuntime->Evaluate(bundle, "bundle.js");
    // Evaluation prints and consumes the exception. The result still marks
    // failure, so the test runner can exit before it waits for a bootstrap.
    if (g_testConfig.testMode && JS_IsException(result.Raw())) {
        g_testConfig.RequestExit(2);
        return;
    }
    if (_jsRuntime->HasException()) {
        std::cerr << "JS evaluation error: " << _jsRuntime->GetExceptionString() << std::endl;
        _jsRuntime->ClearException();
        TearDownJavaScript();
        BuildDemoScene();
        return;
    }

    // Get the bootstrap function and call it with the root element
    JSValue global = _jsRuntime->GetGlobal();
    JSValue bootstrap = global.GetProperty("bootstrap");

    if (!bootstrap.IsFunction()) {
        std::cerr << "bootstrap function not found in JS bundle" << std::endl;
        TearDownJavaScript();
        BuildDemoScene();
        return;
    }

    // Call bootstrap(root)
    JSContext* ctx = _jsRuntime->GetContext();
    ::JSValue jsRootRaw = jsRoot.Release();
    ::JSValue callResult = JS_Call(ctx, bootstrap.Raw(), JS_UNDEFINED, 1, &jsRootRaw);
    JS_FreeValue(ctx, jsRootRaw);

    if (JS_IsException(callResult)) {
        std::cerr << "bootstrap() error: " << _jsRuntime->GetExceptionString() << std::endl;
        _jsRuntime->ClearException();
        JS_FreeValue(ctx, callResult);
        TearDownJavaScript();
        BuildDemoScene();
        return;
    }
    JS_FreeValue(ctx, callResult);

    // Execute any pending microtasks
    _jsRuntime->ExecutePendingJobs();

    _layoutDirty = true; MarkPaintChanged();
}

// Board control for Terminal-node shells (#618). Called by the MCP bindings
// with the bound port (0 = stopped / failed). Every string here is native:
// the port the HTTP server actually bound and the bundle's Resources dir.
void App::SetMCPEndpointPort(int port) {
    // The per-process runtime file names the live server for shells OUTSIDE
    // the app (H2): on / off plus the bound port.
    AgentRuntimeFile::NoteEndpoint(this, port);
    if (!_terminalEngine) return;
    TerminalBoardControl bc;
    if (port > 0) {
        std::string res = GetFileSystem().BundleResourceDir();
        // An address, never `localhost` (H1, docs/agent-access-research.md):
        // mirrors MCP_LOOPBACK_HOST in js/src/mcp/types.ts.
        bc.mcpUrl = "http://127.0.0.1:" + std::to_string(port) + "/mcp";
        bc.appPid = std::to_string(os::CurrentProcessId());
        bc.windowId = _agentWindowId;
        bc.shellToken = AgentShellToken::Get();
        if (!res.empty()) {
#ifdef _WIN32
            bc.binDir = res + "\\bin";
            // The .cmd twin (#618 P3): both harnesses hand the helper to
            // cmd.exe on Windows, which cannot run the POSIX sh file.
            bc.helperPath = bc.binDir + "\\magerie-mcp-auth.cmd";
            bc.agentsDir = bc.binDir + "\\agents";
#else
            bc.binDir = res + "/bin";
            bc.helperPath = bc.binDir + "/magerie-mcp-auth";
            bc.agentsDir = bc.binDir + "/agents";
            bc.shellDir = res + "/shell";
#endif
        }
    }
    _terminalEngine->SetBoardControl(bc);
}

} // namespace magerie
