#pragma once

#include "Types.h"
#include "elements/Element.h"
#include "elements/BoxElement.h"
#include "elements/TextElement.h"
#include "elements/TextInputElement.h"
#include "elements/MeshViewScenes.h"
#include "renderer/SceneRenderer.h"
#include "renderer/TextureRegistry.h"
#include "input/HitTesting.h"
#include "input/HoldKey.h"
#include "input/PointerEvent.h"
#include "input/KeyboardEvent.h"
#include "input/InputDispatch.h"
#include "input/ExternalDrag.h"
#include "animation/AnimationController.h"
#include "animation/AnimatedValueRegistry.h"
#include "async/TaskQueue.h"
#include "scripting/bindings/BindingServices.h"
#include "record/Record.h"
#include <map>
#include <memory>
#include <vector>
#include <chrono>
#include <functional>
#include <optional>
#include "runtime/MainLoop.h"
#include "runtime/PenLatencyStats.h"

namespace magerie {

// The window's content size, in logical px, when no saved frame applies: a
// first launch, and every --test run. ONE value for both platforms so a board
// sized on one opens the same on the other (architecture review 2026-10-06,
// R21b: Windows opened at 800x600 while the Mac opened at 1280x800). Read by
// MagerieWindowController.mm and WinMain.cpp; js/tests/test-viewport-parity
// pins the test window to it.
inline constexpr int kDefaultClientWidth  = 1280;
inline constexpr int kDefaultClientHeight = 800;

// Forward declarations for per-App binding state
class JSRuntime;

class CanvasRegistry;
class LassoState;
class GraphRegistry;
class ActionLogRegistry;
class SessionManagerRegistry;
class PipelineRegistry;
class ExecutorRegistry;
class DocumentOwnerRegistry;
class WorkingCopies;
class IVideoEngine;
class TerminalEngine;
class SheetRegistry;
namespace mesh { class MeshRegistry; }
namespace scene { class SceneViewRegistry; class SceneRegistry; }
namespace effect { class Registry; }
class WebVideoHost;
class IWebVideoPlayer;

// Callback type for window configuration changes
using TitlebarModeCallback = std::function<void(bool nativeTitlebar)>;
// Window-control hooks fired from JS-drawn min/max/close buttons (Windows
// custom chrome). No-op on platforms where the OS draws the buttons.
using WindowOpCallback = std::function<void()>;

// Callback type for fullscreen state changes
using FullScreenChangeCallback = std::function<void(bool isFullScreen)>;

// Callback type for the pen's end changing (#899): eraser = the eraser end
using PenEndChangeCallback = std::function<void(bool eraser)>;

// Callback type for file drop events
// Parameters: files (list of file paths), x, y (screen coordinates)
using FileDropCallback = std::function<void(const std::vector<std::string>& files, float x, float y)>;

// Callback type for cursor style changes
// Parameter: cursor style string ("pointer", "grab", "text", etc. — empty = default arrow)
using CursorChangeCallback = std::function<void(const std::string& cursorStyle)>;

// Callback type for custom cursor image (hardware cursor from RGBA pixel data)
// Parameters: rgba data, width, height, hotspot x, hotspot y
// Pass nullptr to clear custom cursor and revert to standard cursor
using CustomCursorCallback = std::function<void(const uint8_t* rgba, int width, int height, int hotspotX, int hotspotY)>;

// Callback type for document dirty state changes (JS → native)
using DocumentEditedCallback = std::function<void(bool edited)>;

// Callback type for document path changes (JS → native)
using DocumentPathCallback = std::function<void(const std::string& path)>;

// The board's name changed (JS → native): the OS window title follows it.
using DocumentNameCallback = std::function<void(const std::string& name)>;

// Callback type for document save requests (native → JS)
// Native calls this with the target save path; JS saves then calls App::CompleteDocumentSave(bool)
using DocumentSaveRequestCallback = std::function<void(const std::string& savePath)>;

// Callback type for the recent-documents list (JS → native). JS pushes the
// current recents (most-recent first) whenever they change; the platform layer
// rebuilds its native "Open Recent" menu from them.
using RecentDocumentsCallback = std::function<void(const std::vector<std::string>& paths)>;
// Platform document commands (File > Save, Save As to a chosen path), run the
// way the platform's own menu runs them. Dev/test injection only (the golden
// path drives the real save path through it). Returns false for a command the
// platform does not implement.
using DocumentCommandCallback = std::function<bool(const std::string& command, const std::string& path)>;
// Every command type the platform's menus and fixed shortcuts dispatch through
// the menu command bridge, read from the table they dispatch with. Test-only
// (listNativeMenuCommands, #922 H9): a test checks each one routes in JS.
using NativeMenuCommandsCallback = std::function<std::vector<std::string>()>;
// A menu item's key equivalent: the key ("z", "" for none) and its modifiers.
struct MenuShortcut {
    std::string key;
    bool command = false;
    bool shift = false;
    bool option = false;
    bool control = false;
};
// A command's live chord (JS -> native, magerie.setMenuCommandShortcut), shown
// on the platform menu's item that sends it. It labels the item; the chord
// itself still goes to the keybindings.
using MenuCommandShortcutCallback = std::function<void(const std::string& type, const MenuShortcut& shortcut)>;
// Hide or show the platform menu's item that sends a command (JS -> native,
// magerie.setMenuCommandHidden): a pair that toggles one state shows only
// the item that applies (Connect / Disconnect Claude Code).
using MenuCommandHiddenCallback = std::function<void(const std::string& type, bool hidden)>;
// A bridged menu item as the platform's menu would show it now, found by the
// command type it sends. Test-only (inspectNativeMenuItem): `enabled` is what
// the menu's own validation answers through the window's responder chain.
struct NativeMenuItemState {
    bool found = false;
    bool enabled = false;
    bool hidden = false;
    MenuShortcut shortcut;
    // Presses the keybindings passed on that the item refused.
    int keyRefusals = 0;
};
using NativeMenuItemCallback = std::function<NativeMenuItemState(const std::string& type)>;
// The window as the OS composites it, the platform's own frame and titlebar
// drawing included (readPixel sees only the app's framebuffer). Dev/test
// injection only (the golden path checks the window's top edge through it).
// The platform fills `out` (when non-null) with straight-alpha sRGB RGBA8 at
// device pixels, top row first, and writes a PNG when `pngPath` is non-empty.
// False when it could not capture, or the platform has no capture; when the
// window server is not drawing (a locked screen, a sleeping display) it also
// says so in `unavailable`, since every capture then comes back empty.
struct WindowCapture {
    int width = 0;
    int height = 0;
    std::vector<uint8_t> rgba;
    std::string unavailable;
    // The whole window is on one display, so the capture holds all of it
    // (only the part on a display is captured).
    bool wholeOnDisplay = false;
    // What the OS is told: nothing under the window shows through it. A Mac
    // window that says otherwise is blended with the desktop on every frame.
    bool opaque = true;
};
using WindowCaptureCallback = std::function<bool(const std::string& pngPath, WindowCapture* out)>;
// Test only: the test window's place on the desktop. A platform that can keep
// a test run off the screen (Windows: hidden from the compositor) does so by
// default, and a test that needs the window seen shows it for its run.
struct TestWindowState {
    bool hidden = false;
    bool forced = false;     // the run chose the placement itself (MAGERIE_TEST_WINDOW)
    int shows = 0;           // times a test showed it
    double shownMs = 0;      // how long it was shown, in all
    int activations = 0;     // times something activated it (WM_ACTIVATE), foreground or not
    int foregroundTakes = 0; // times it became the foreground window, so the keyboard's (each handed back)
    bool foreground = false; // it is the foreground window now
    bool noActivate = false; // nothing activates it (WS_EX_NOACTIVATE): never the foreground (#1432)
    bool taskbar = false;    // it has a taskbar button
};
// show: 1 shows it, 0 hides it, -1 only reads. False: no such window here.
using TestWindowCallback = std::function<bool(int show, TestWindowState* out)>;
// Test only: where a foreground the hidden test window took would go back to
// now. source: "tracked" (the last foreground window of another process),
// "z-order" (the topmost window another process shows, when that one is
// gone), "shell" (the desktop's), or "none". pid: that window's process.
struct ForegroundHandBack {
    std::string source = "none";
    int pid = 0;
    // "siblings" / "sibling-tracked" only: the helper processes started, each
    // holding a shown, cloaked window (a sibling shard's test window), and
    // whether every one of them was that.
    std::vector<int> siblings;
    bool siblingsCloaked = false;
};
// track: "" asks as things are; "gone" first tracks a real window and destroys
// it (a foreign window that closed mid-run); "shell" first tracks the
// desktop's window. "siblings" tracks the desktop's window, then has two
// other processes' cloaked windows come to the foreground in turn, through
// the foreground hook (#1137: four shards' hidden windows). "sibling-tracked"
// tracks one of those windows outright. The tracked window is restored
// after. False: no such window here.
using ForegroundHandBackCallback = std::function<bool(const std::string& track, ForegroundHandBack* out)>;
// Resize the real window to a logical client size, so the framebuffer grows too.
using WindowResizeCallback = std::function<void(int width, int height)>;
// The largest window content the window's screen holds, in points (its
// visible frame less the title bar); false when the platform cannot say.
using ScreenRoomCallback = std::function<bool(int& width, int& height)>;

// TEST ONLY (#709): deliver one native window message (Win32: msg / wParam /
// lParam) through the platform's real window procedure, synchronously. The
// platform layer registers it; false when it did not (the Mac).
using NativeMessageSender = std::function<bool(uint32_t msg, uint64_t wParam, int64_t lParam)>;
// TEST ONLY: the OS key path (docs/testing-api.md, "The OS Key Path"). One
// key half (`code` a KeyboardEvent.code, `modifiers` the Modifier bits) built
// as the OS builds it and sent through the platform's own key routing; and
// what switching apps away (false) and back (true) sends, with the modifiers
// the OS reports held as the window comes back (#1097: a test host never reads
// the real keyboard there). The platform layer registers both; false when it
// did not, or could not build the event.
using OSKeySender = std::function<bool(const std::string& code, uint32_t modifiers, bool down)>;
using OSFocusSender = std::function<bool(bool focused, uint32_t heldModifiers)>;
// TEST ONLY (#1112): the keyboard layout the OS key path types on, by the
// platform's id; empty restores the test host's own default. The Mac registers
// it (its key path builds the characters); false where none is registered.
using OSKeyLayoutSetter = std::function<bool(const std::string& layoutId)>;

// TEST ONLY (#911): the OS cursor the window would show right now, as its
// WM_SETCURSOR resolves it, plus the process's GDI / USER object counts so a
// test can pin that rapid custom-cursor changes leak no handles. `cursor` is
// "custom", "none" or a style name ("arrow", "crosshair", ...). The platform
// layer registers it: WindowsWindow.cpp, and Window.mm since #912 (the cursor its
// rect registers; the object counts stay -1).
struct CursorStateForTests {
    std::string cursor;
    int width = 0;   // the custom cursor's bitmap, device px; 0 otherwise
    int height = 0;
    int gdiObjects = -1;
    int userObjects = -1;
    // App's side, on every platform: the override set, the hover-path style
    // last applied, and whether a custom cursor is set.
    std::string cursorOverride;
    std::string hoverStyle;
    bool hasCustom = false;
    // Windows: the cursor the thread has now (GetCursor), named like `cursor`;
    // pins that WM_SETCURSOR reaches the resolver. Empty on the Mac.
    std::string current;
    // Windows: where the OS cursor is, logical client px (#966).
    bool hasAt = false;
    float atX = 0, atY = 0;
};
using CursorStateProbe = std::function<CursorStateForTests()>;

class App {
    std::shared_ptr<Element> _root;
    std::unique_ptr<SceneRenderer> _sceneRenderer;
    std::unique_ptr<TextureRegistry> _textureRegistry;
    std::unique_ptr<JSRuntime> _jsRuntime;
    std::unique_ptr<AnimationController> _animationController;
    std::unique_ptr<AnimatedValueRegistry> _sharedValueRegistry;
    std::unique_ptr<TaskQueue> _taskQueue;
    std::unique_ptr<TaskQueue> _evalLane;
    // Paint history's encodes and spill writes (#920): its own lane, so
    // they never queue ahead of image loads on _taskQueue.
    std::unique_ptr<TaskQueue> _historyLane;
    std::unique_ptr<CanvasRegistry> _canvasRegistry;
    std::unique_ptr<LassoState>     _lassoState;
    std::unique_ptr<GraphRegistry>     _graphRegistry;
    std::unique_ptr<ActionLogRegistry>     _actionLogRegistry;
    std::unique_ptr<SessionManagerRegistry> _sessionManagerRegistry;
    std::unique_ptr<PipelineRegistry>      _pipelineRegistry;
    std::unique_ptr<ExecutorRegistry>      _executorRegistry;
    // The owner files of the documents this window has open (core/storage/DocumentOwner.h).
    std::unique_ptr<DocumentOwnerRegistry> _documentOwners;
    // Local working copies of documents on a share (core/storage/WorkingCopy.h).
    std::unique_ptr<WorkingCopies>         _workingCopies;
    std::unique_ptr<SheetRegistry>         _sheetRegistry;
    std::unique_ptr<mesh::MeshRegistry>    _meshRegistry;
    std::unique_ptr<scene::SceneViewRegistry> _sceneViewRegistry;
    std::unique_ptr<scene::SceneRegistry> _sceneRegistry;
    std::unique_ptr<effect::Registry> _effectRegistry;
    // The registry as the scene-mode viewport reads it (AppSceneService.h).
    std::unique_ptr<MeshViewScenes>        _sceneService;
    std::unique_ptr<IVideoEngine>          _videoEngine;
    std::function<void(bool)>              _postSystemSleepForTests;
    std::unique_ptr<TerminalEngine>        _terminalEngine;
    // Live video players over the board (core/webvideo); the platform's
    // player arrives before Initialize (SetWebVideoPlayer).
    std::unique_ptr<WebVideoHost>          _webVideo;
    // Record Mode's take recorder (core/record): the input doors below tap it.
    std::unique_ptr<TakeRecorder>          _takeRecorder;
    std::unique_ptr<TakePlayer>            _takePlayer;
    // A replay's video export over the window's capture (the platform's,
    // set before Initialize; none on Windows yet).
    std::unique_ptr<IWindowVideoCapture>   _windowVideo;
    std::unique_ptr<TakeExport>            _takeExport;
    std::unique_ptr<IWebVideoPlayer>       _pendingWebVideoPlayer;
    IRenderer* _renderer = nullptr;
    // What the bindings read (JSRuntime::Services): the addresses of the
    // services above and below, kept current. A service goes only through
    // Release, which clears the field with its owner; Shutdown checks the
    // struct is empty at its end (#926 A6).
    BindingServices _services;
    void FillBindingServices(IRenderer* renderer, ITextEngine* textEngine);  // AppServices.cpp
    void InitTakeRecorder();      // AppRecord.cpp
    void WireHostedElements();    // AppHostedElements.cpp
    void UnwireHostedElements();  // AppHostedElements.cpp
    void ShutdownTakeRecorder();  // AppRecord.cpp
    template <class T>
    static void Release(std::unique_ptr<T>& owner, T*& field) { field = nullptr; owner.reset(); }
    template <class T>
    static void Release(T*& borrowed, T*& field) { field = nullptr; borrowed = nullptr; }
    // Every set after Initialize goes through Set (owner and field together),
    // so no set-point can forget the field. StaleBindingServicesForTests
    // checks each field against App (js/tests/binding-services).
    template <class T>
    static T& Set(std::unique_ptr<T>& owner, std::unique_ptr<T> value, T*& field) {
        owner = std::move(value);
        field = owner.get();
        return *owner;
    }
    template <class T>
    static void Set(T*& borrowed, T* value, T*& field) { borrowed = value; field = value; }
    ITextEngine* _textEngine = nullptr;

    bool _layoutDirty = true;
    bool _renderDirty = true;
    bool _lowLatencyInput = false;
    bool _useJavaScript = true;  // Set to false to use C++ demo scene
    int _windowWidth = kDefaultClientWidth;
    int _windowHeight = kDefaultClientHeight;
    float _backingScale = 1;
    bool _windowFocused = true;

    // Animation timing
    std::chrono::high_resolution_clock::time_point _lastUpdateTime;
    bool _firstUpdate = true;
    // A headless export's step (StepFrame): the next pass moves the clock by
    // it, and passes between steps by nothing.
    double _stepSec = 0;
    // This pass's delta was a headless export's step, not wall time: a JS
    // timer made later in the pass counts no wall time (JSRuntime::BeginPass).
    bool _clockStepped = false;
    std::vector<uint8_t> _stepPixels;
    // Headless H2: while an export steps, the video sessions play on the
    // take's clock (the engine's PlaybackClockOverrideMs), and each step
    // waits for their frames before it draws (SettleExportVideo). The
    // override the export found, put back when it ends; and the sessions
    // given up on, by the decode count they stalled at, skipped until they
    // decode again.
    bool _exportVideoClock = false;
    double _exportVideoClockWas = -1.0;
    std::map<std::string, uint64_t> _exportVideoStalled;
    void HoldExportVideoClock(double takeMs);
    void ReleaseExportVideoClock();
    int SettleExportVideo();
    // Headless H3: the sound the sessions made over the take time this step
    // moved through, into the export's sound track.
    std::vector<float> _exportSound;
    void MixExportSound(OffscreenTakeVideo& video);
    // Seconds since the previous Update() or Service(), which share one
    // clock so JS timers advance by real elapsed time on either path.
    double AdvanceClock();
    // Moves the JS clock (setTimeout, the rAF timestamp) by that delta, at the
    // top of each pass, so every callback the pass runs sees the pass's time;
    // a timer made later in the pass counts its delay from its call.
    void AdvanceJSClock(double deltaTime);
    // The focused text input's caret blink, on the wall clock or the take's
    // (#675). Update and Service both run it: its next toggle is a deadline.
    void TickCaret();
    // Whether animations were in flight at the end of the previous Update.
    // When not, the loop may have idled for seconds, so the first animation
    // tick after it is capped at one nominal frame (an explicit-Euler spring
    // fed a multi-second step overshoots).
    bool _animatingAfterUpdate = false;
    uint64_t _updateCount = 0;
    uint64_t _serviceCount = 0;
    uint64_t _renderCount = 0;
    mainloop::Clock::time_point _lastHotReloadCheck{};
    bool _scriptReloadRequested = false;

    // Host-driven animation clock (#676). While installed, element animations
    // advance ONLY by what the host pushes, never by wall time. See
    // SetAnimationClockMs.
    bool _animationClockInstalled = false;
    double _animationClockMs = 0.0;      // newest value the host pushed
    double _animationClockLastMs = 0.0;  // how much of it Update has consumed

    // Caret blink clock (#675). Separate from the animation clock above
    // because the caret is not an animation: it is an absolute phase, not a
    // delta to consume, so a repeated push must produce the SAME caret rather
    // than advancing it. See SetCaretClockMs.
    bool _caretClockInstalled = false;
    double _caretClockMs = 0.0;

    // Input state
    std::vector<Element*> _hoverPath;  // Path-based hover tracking for Enter/Leave events
    Element* _pressedElement = nullptr;
    Element* _focusedElement = nullptr;
    Element* _capturedElement = nullptr; // For pointer capture during drag
    // What a press at the pointer reached at the last pointer event or hover
    // walk (#912). Compared, never dereferenced: it may be gone.
    const Element* _lastPressTarget = nullptr;
    // The last pointer event, which a refresh at the still pointer repeats.
    PointerEvent _lastPointerEvent;
    // The last real press's down, which a pass-through replays (#1017).
    PointerEvent _lastDownEvent;
    // While a pass-through replays: the element whose subtree the hit tests
    // leave out. Compared, never dereferenced.
    const Element* _hitSkip = nullptr;
    bool _replayingPress = false;
    // A pass-through asked by an element not holding the press is logged once.
    bool _passThroughMisuseLogged = false;
    Element* _scrollCapturedElement = nullptr; // For scroll capture during momentum
    std::chrono::high_resolution_clock::time_point _lastScrollTime;
    std::chrono::high_resolution_clock::time_point _layoutChangeTime; // For scroll grace period
    float _mouseX = 0;
    float _mouseY = 0;
    std::string _currentCursorStyle;  // Currently applied cursor style (empty = arrow)
    bool _hoverDirty = false;  // Set when pointerEvents on any element changes; Update() refreshes hover
    bool _capturingShortcut = false;  // True while the UI is recording a keybinding (see IsCapturingShortcut)
    bool _viewportInteracting = false;  // True while the node-graph viewport is panning/zooming (see SetViewportInteracting, #326)

    // Hover enter/leave along the path at (x, y), as one input dispatch
    // (#784). Returns whether the hover state changed.
    bool DispatchHoverUpdate(float x, float y);
    bool OnScrollDispatch(float deltaX, float deltaY, float x, float y);

    // FPS tracking
    float _currentFPS = 60.0f;

    // Frame profiling
    int64_t _lastLayoutTimeUs = 0;
    int64_t _lastRenderTimeUs = 0;

    // Activity probe (#760): frames actually rendered since launch, and the
    // Updates that served an agent request (each marks the frame dirty, so
    // each may draw one frame).
    uint64_t _framesRendered = 0;
    uint64_t _agentRequestUpdates = 0;
    // The window's own changes the platform marked a frame for (#1112): a
    // screen or backing change, becoming key, full screen, the titlebar, a
    // resize. Each draws a frame however idle the board is, and most come
    // from outside the app (the person at the desk, the window server).
    uint64_t _windowEvents = 0;
    uint64_t _layoutPasses = 0;         // root CalculateLayout runs (#760 phase 1)

    // Stale-frame check (#760 phase 0). While on, every rendered frame is
    // read back, so the readback holds what the screen shows. A check then
    // re-renders the current scene WITHOUT an Update and compares: a scene
    // that changed while nothing marked the frame dirty shows as a
    // difference. Off by default (each rendered frame waits on the GPU).
    bool _staleCheck = false;
    bool _staleCheckAuto = false;       // MAGERIE_STALE_FRAME_CHECK: check on idle frames by itself
    bool _staleBaseline = false;        // a frame was read back since the check went on
    bool _rendererExact = false;        // what the renderer was last told (SetExactRendering)
    // A test comparing pixels across two renders of one scene (#1171): the
    // Mac's 4x MSAA flips edge samples on identical input, so it reads exact.
    bool _exactForTests = false;
    uint64_t _staleFramesFound = 0;
    uint64_t _staleChecksRun = 0;
    // True while CheckStaleFrame draws its comparison frame: that render is
    // the check's, not the app's, and is not counted in _framesRendered.
    bool _inStaleCheck = false;
    // The last check's redraw as read back, and _framesRendered then. With no
    // frame drawn since, the next check's read of the frame on screen reads
    // the same pixels again, so the two must match byte for byte (#760: on
    // the Windows box's RTX 3080 they did not). Held only while the check is
    // on: one frame of RGBA8.
    std::vector<uint8_t> _staleLastRedraw;
    int _staleLastRedrawW = 0, _staleLastRedrawH = 0;
    uint64_t _staleLastRedrawFrames = 0;
    std::chrono::steady_clock::time_point _lastStaleCheck{};

    // Retain check (#1116, MAGERIE_RETAIN_CHECK, AppFrameCheck.cpp). While on,
    // a frame with a retained layer renders twice: in full, then as the app
    // draws it; when a picture stood in for a subtree, the two read-backs are
    // compared, rendered exact (SetExactRendering). Off by default (each such
    // frame waits on the GPU twice).
    bool _retainCheck = false;
    uint64_t _retainChecksRun = 0;
    uint64_t _retainMismatches = 0;
    uint64_t _textureMembershipSeen = 0;  // TextureRegistry::MembershipGeneration at the last render
    void RenderRetainCheck();

    // Startup timing (set at the top of Initialize())
    std::chrono::high_resolution_clock::time_point _initStartTime;

public:
    App();
    ~App();

    void Initialize(IRenderer* renderer, ITextEngine* textEngine);
    void Shutdown();

    void SetWindowSize(int width, int height);
    // A change App or a binding makes names no element: every kept picture
    // (retainLayer, #1116) redraws too.
    void SetDirty() { _layoutDirty = true; MarkPaintChanged(); }
    void SetRenderDirty() { MarkPaintChanged(); }
    void MarkPaintChanged() { _renderDirty = true; Element::MarkAllPaintDirty(); }
    // A frame, and no paint change: kept pictures stand (#1116). A test's
    // forceRender, which must read what the app would show.
    void RequestFrame() { _renderDirty = true; }
    // A frame and a layout pass, no paint change: a binding whose element
    // setter marked the element itself (#1116).
    void RequestLayoutFrame() { _layoutDirty = true; _renderDirty = true; }
    void ClearScrollCapture() { _scrollCapturedElement = nullptr; }
    // Called from ElementBindings::UnregisterElementAndDescendants when React
    // unmounts an element, so focus / hover / capture state never dangles on a
    // detached (and soon freed) Element*.
    void ClearElementReferences(Element* elem) {
        if (_scrollCapturedElement == elem) _scrollCapturedElement = nullptr;
        if (_capturedElement == elem) _capturedElement = nullptr;
        if (_pressedElement == elem) _pressedElement = nullptr;
        if (_focusedElement == elem) _focusedElement = nullptr;
        // Remove from hover path
        _hoverPath.erase(
            std::remove(_hoverPath.begin(), _hoverPath.end(), elem),
            _hoverPath.end());
    }
    // A commit's layout change: a frame and a layout pass, no paint change.
    // What moved marks itself as the pass places it, and each setter of the
    // commit marked its element (#1116).
    void MarkLayoutChanged() {
        _layoutDirty = true;
        _renderDirty = true;
        _scrollCapturedElement = nullptr;
        _layoutChangeTime = std::chrono::high_resolution_clock::now();
    }
    // Signal that hit-testing inputs (pointerEvents, scene structure under
    // the cursor) may have changed without a mouse event firing. Update()
    // will re-run UpdateHoverState before resolving the cursor so a tool
    // toggling its overlay's pointerEvents picks up the new cursor style
    // without the user having to wiggle the mouse.
    void MarkHoverDirty() { _hoverDirty = true; }
    bool IsDirty() const { return _layoutDirty || _renderDirty; }

    // Low-latency input hint. The Windows main loop reads this every iteration
    // and (a) skips WM_MOUSEMOVE coalescing while set, so the JS spline gets
    // every queued sample instead of one-per-frame endpoints, and (b) treats
    // it as a strong signal that pump cadence matters more than usual. Set
    // from JS at stroke begin via `magerie.window.setLowLatencyInput(true)`
    // and cleared at stroke end. On macOS the JS binding additionally
    // switches NSEvent mouse coalescing off (ElementBindings.cpp), so move
    // events arrive at device rate during a stroke there too.
    void SetLowLatencyInput(bool enabled) { _lowLatencyInput = enabled; }
    bool IsLowLatencyInput() const { return _lowLatencyInput; }

    // Node-graph viewport pan/zoom gate (#326): JS sets it while the viewport
    // moves and debounce-clears it. Each viewport mutation marks layout dirty, and
    // Update's layout-driven hover catch-up is O(viewport) over large image nodes,
    // so it is skipped while set; clearing re-arms _hoverDirty for one settle walk.
    // Live mouseMoved hover is unaffected.
    void SetViewportInteracting(bool interacting) {
        _viewportInteracting = interacting;
        if (!interacting) _hoverDirty = true;
    }
    bool IsViewportInteracting() const { return _viewportInteracting; }

    // Cross-platform pointer-capture state: true while any element has captured
    // the pointer (drag, pan, paint, box-select). JS background timers (chat-label
    // refresh, debounced session backup) read it through
    // `magerie.window.isPointerCaptured()` and skip their work mid-gesture: a
    // 0.9 ms setState during a stroke can push a frame past the vblank.
    bool IsPointerCaptured() const { return _capturedElement != nullptr; }

    void Update();
    void Render();

    // A headless export steps the take a frame of its video at a time
    // (TakeExport::Stepping, docs/design/record-mode.md "Headless export").
    // While DrivesFrames, the host runs StepFrame once a run-loop turn, at
    // once, instead of pacing frames: MCP requests and signals are served
    // between steps. StepFrame moves the take and the app's clock on by one
    // frame, and the video sessions' with them, waits for those sessions'
    // frames, draws it, and hands the frame to the export.
    bool DrivesFrames() const;
    void StepFrame();
    // The export's video ends where the take is (a background export's
    // child, on its parent's `stop`).
    void StopTakeExport();

    // Frames only for drawing (runtime/MainLoop.h has the loop both platforms
    // run). Service() is the subset of Update() that is not paced by frames,
    // in Update()'s relative order: task-queue and eval-lane completions, the
    // terminal's PTY slice, MCP requests, JS timers due, MainThreadQueue.
    // A loop runs it on a wake or a deadline when it is not framing.
    void Service();
    // Paced work wants per-frame Updates: a captured pointer (a gesture),
    // a pending hover walk, animations or shared values in
    // flight, rAF callbacks queued, a pipeline with slices to pace, canvas
    // drains with work, a video session to pump, terminal bytes still
    // queued. A plain predicate, re-read after each Service()/Update().
    bool WantsFrame() const { return WantsFrameReason() != nullptr; }
    // A Promise continuation is queued and no pass has run it: a native
    // callback delivered on the main thread outside a pass (a GCD main-queue
    // block, an AppKit delegate, a window message) resolved a Promise. Work
    // due now, like a wake: a platform loop runs Service() for it, whose
    // checkpoint runs the job. Each pass ends with that checkpoint itself, so
    // this is false after any pass.
    bool HasPendingScriptJobs() const;
    // The first term above that holds, as a static name ("pointerCapture",
    // "pipeline", ...), or nullptr: WantsFrame is defined by it, so the two
    // never disagree. FRAME-DIAG prints it as wants=.
    const char* WantsFrameReason() const;
    // The earliest time work is due with no wake: the next JS timer, the
    // caret's next blink, the MCP server's timed work, the dev hot-reload
    // check. nullopt = nothing scheduled.
    std::optional<mainloop::Clock::time_point> NextDeadline() const;
    // The dev hot-reload check, at most once a second and never while the
    // pointer is captured (its stat lands as a ~700 us spike mid-drag).
    // Both platform loops call it once per iteration; true = reloaded.
    bool MaybeCheckHotReload();
    // A reload the dev UI asks for (`magerie ui reload`, a test-only
    // binding): it runs at the next MaybeCheckHotReload whatever the build's
    // hot-reload mode, so the golden path can reload a build that does not
    // watch its bundle (#1028).
    void RequestScriptReload();
    uint64_t GetUpdateCount() const { return _updateCount; }     // tests
    uint64_t GetServiceCount() const { return _serviceCount; }   // tests
    uint64_t GetRenderCount() const { return _renderCount; }     // tests

    // Pointer events — all platforms route mouse + touch + pen through here.
    void OnPointerEvent(PointerEvent event);
    // When the pointer moves a frame shows arrived, for the pen-to-screen
    // delay (MAGERIE_PEN_LATENCY, platform/apple/shared/PenLatency.h). Off
    // until a platform sets the clock; then a press and every move with a
    // button held stamp it, and the frame loop takes them once per frame.
    using PointerArrivals = penlat::PointerArrivals;
    void SetPointerArrivalClock(double (*now)()) { _arrivalClock = now; }
    PointerArrivals TakePointerArrivals() { const PointerArrivals a = _arrivals; _arrivals = {}; return a; }
    KeyDelivery OnKeyboardEvent(KeyboardEvent event);
    /** Fire the global modifier observer when the modifier mask changes.
     *  Called from `flagsChanged:` on macOS (modifier-only press/release that
     *  doesn't surface as keyDown) and as a side-effect of OnKeyboardEvent
     *  on every platform. Idempotent — no-op when the mask is unchanged. */
    void OnModifierChanged(uint32_t modifiers);
    // Returns true if a scroll handler consumed the event (a scrollable
    // element was under the cursor). Windows uses this to decide whether an
    // unconsumed mouse wheel should zoom the board instead of doing nothing.
    // wheel: a mouse wheel's notches, not a trackpad's continuous deltas.
    bool OnScroll(float deltaX, float deltaY, float x, float y, bool wheel = false);
    void OnMagnify(float magnification, float x, float y);

    // Run one native input dispatch to JS inside one React batch, so the
    // handlers it reaches render once, at its end (#784; the kinds and the
    // rule are in input/InputDispatch.h). The On* entry points above use it
    // per dispatch step. Platform code that hands input straight to an
    // element (IME, the macOS text input client) wraps that call in it too.
    // A dispatch inside another runs as part of it.
    void RunInputDispatch(InputDispatch kind, const std::function<void()>& dispatch);

    // Focus management
    void SetFocus(Element* element);
    Element* GetFocusedElement() const { return _focusedElement; }
    // A removal that takes the focused element hands focus to the nearest
    // focusable ancestor still in the tree, as a browser's document takes it:
    // a field that closes leaves the keys with the board it sat on, not with
    // nothing (hotkeys review 4.2.12). FocusHeirOnRemoval answers before the
    // removal (null: focus is not in `removed`, or no ancestor takes it);
    // InheritFocus gives it after, with no blur to the removed element (its
    // handlers must not run mid-unmount) and no focus event inside React's
    // commit.
    Element* FocusHeirOnRemoval(const Element* removed, Element* parent) const;
    void InheritFocus(Element* heir);

    // Keybinding capture. While the UI records a new shortcut, the platform
    // layer routes Cmd+key chords straight to the JS keybindings handler instead
    // of letting the native menu consume them first — so pressing e.g. Cmd+N
    // records that chord rather than firing "New Document". Set from JS via
    // magerie.setShortcutCaptureMode(); consulted in performKeyEquivalent:.
    void SetCapturingShortcut(bool capturing) { _capturingShortcut = capturing; }
    bool IsCapturingShortcut() const { return _capturingShortcut; }

    // True when a text-editing element holds focus. The macOS Edit menu uses
    // this to defer Cut/Copy/Paste/Select All to in-element text editing rather
    // than firing the graph commands. (Defined in App.cpp — Element is only
    // forward-declared here.)
    bool IsTextInputFocused() const;

    // Pointer capture - routes all pointer events to captured element until released
    void SetPointerCapture(Element* element);
    /** Drop pointer capture and re-arm the hover walk, because hover is not
     *  maintained while capture is held (#677). Every path that ends capture
     *  goes through here. */
    void EndPointerCapture();
    void ReleasePointerCapture(Element* element);
    bool HasPointerCapture(Element* element) const { return _capturedElement == element; }
    /** Fire LostCapture event on currently-captured element. Called by the
     *  platform layer when the OS steals capture (window deactivate, alt+tab). */
    void NotifyPointerCaptureLost();
    /** A key-up for every key still down, then no modifiers. Called by the
     *  platform layer when the window loses the keyboard: a release that
     *  happens in another app never reaches us, so a Space held through
     *  Cmd+Tab would otherwise stay held. */
    void ReleaseHeldKeys();
    /** The key held to talk, "" for none, and who is asked about it (input/HoldKey.h). */
    void SetHoldKey(std::string code, HoldKey::Ask ask);
    void SetHoldTakesEscape(bool on) { _holdKey.SetTakesEscape(on); }
    /** HoldKey::Offer: true, and the event goes nowhere else. OnKeyboardEvent
     *  offers every key; the platform does so itself where a text field types
     *  through the input method, with that way as `press`. */
    bool OfferHoldKey(const KeyboardEvent& event, std::function<void()> press);
    /** The window gained or lost key focus. Called by the platform layer
     *  first, before it releases capture and keys on a loss, so a take says
     *  why the drag and the keys ended. */
    void OnWindowFocus(bool focused);
    /** The display's backing scale (2 on Retina), each time the platform's
     *  renderer takes it. Kept for a take. */
    void SetBackingScale(float scale);

    // Re-query OS font scale factor and re-layout if changed
    void RefreshFontScale();

    // Yoga's pixel grid, in device pixels per point (the display scale). Set
    // at launch; a runtime change needs nothing else: the next layout pass
    // re-rounds every node (#793, YOGA_PATCHES.md). Returns the previous scale.
    float SetLayoutPointScale(float scale);

    std::shared_ptr<Element> GetRoot() const { return _root; }

    // Refresh hover state - call after layout changes to detect hover on new elements
    void RefreshHoverState();

    // JavaScript integration
    JSRuntime* GetJSRuntime() const { return _jsRuntime.get(); }
    void SetUseJavaScript(bool use) { _useJavaScript = use; }

    // Animation
    AnimationController* GetAnimationController() const { return _animationController.get(); }
    AnimatedValueRegistry* GetSharedValueRegistry() const { return _sharedValueRegistry.get(); }

    // Host-driven animation clock (#676). A demo take advances a virtual clock by
    // 1/fps per frame while spending far more wall time, so animations ticked by
    // both `advanceTime` and Update ran ahead by the render time. While a clock is
    // installed, Update advances animations by the difference between successive
    // pushes (the #669 settle pump's extra updates add nothing) and `advanceTime`
    // stops ticking them. ClearAnimationClock hands them back to the wall clock.
    void SetAnimationClockMs(double ms) {
        _animationClockInstalled = true;
        _animationClockMs = ms;
    }
    void ClearAnimationClock() {
        _animationClockInstalled = false;
        _animationClockMs = 0.0;
        _animationClockLastMs = 0.0;
    }
    bool HasAnimationClock() const { return _animationClockInstalled; }

    // magerie.setCaretClockMs(ms | null): blink the text caret on a clock the
    // host owns (#675). Without it, TextInputElement::UpdateCursorBlink reads the
    // raw wall clock, which neither `advanceTime` nor the animation clock
    // reaches, so a take's caret phase depends on how fast the machine draws.
    // ABSOLUTE, not a delta: the caret has a phase, so the same value pushed twice
    // (the #669 settle pump) leaves it where it was. No value hands it back to the
    // wall clock.
    void SetCaretClockMs(double ms) {
        _caretClockInstalled = true;
        _caretClockMs = ms;
    }
    void ClearCaretClock() {
        _caretClockInstalled = false;
        _caretClockMs = 0.0;
    }
    bool HasCaretClock() const { return _caretClockInstalled; }
    double CaretClockMs() const { return _caretClockMs; }
    /** Seconds of animation time owed since the last call. Zero when the host
     *  has not pushed a new value, which is what makes a captured frame
     *  independent of how many times it was rendered. */
    double ConsumeAnimationDeltaSec() {
        double deltaMs = _animationClockMs - _animationClockLastMs;
        _animationClockLastMs = _animationClockMs;
        return deltaMs > 0.0 ? deltaMs / 1000.0 : 0.0;
    }

    // The registries, the lasso state and the video engine have no getter:
    // bindings read them through BindingServices (#926 A6).
    // This window's owner-file registry, made on first use (its identity is
    // the machine's name, this process and a random id for this window).
    DocumentOwnerRegistry& GetDocumentOwners();
    // Heartbeats that are due, to a worker; a lost owner file reaches JS
    // through magerie.document.onOwnerLost. Main thread, every pass.
    void ServiceDocumentOwners();
    // Every owner file this window holds, released now (quit, a script reload).
    // `workersJoined` (quit): claims still in flight are let go of here too,
    // since their completions will never run.
    void ReleaseDocumentOwnersNow(bool workersJoined);
    // This window's working copies, made on first use, under
    // AppData::WorkingRoot.
    WorkingCopies& GetWorkingCopies();

    // Renderer access (needed for ImageElement to load images)
    IRenderer& GetRenderer() const { return *_renderer; }

    // Text engine access (font metrics binding, future text utilities)
    ITextEngine* GetTextEngine() const { return _textEngine; }

    // Task queue for async operations (image loading, etc.)
    TaskQueue& GetTaskQueue() { return *_taskQueue; }
    TaskQueue* GetEvalLane() const { return _evalLane.get(); }
    TaskQueue* GetHistoryLane() const { return _historyLane.get(); }

    // Texture registry access (for GPU pipeline operations)
    TextureRegistry* GetTextureRegistry() const { return _textureRegistry.get(); }

    // TEST ONLY (#683): run the engine's destructor mid-session, the way quit
    // does, and put a fresh engine in its place. False when there is none.
    bool RecreateVideoEngineForTests();
    // TEST ONLY (#926 A6): the BindingServices fields that do not hold what
    // App does (AppServices.cpp); empty when every one is current.
    std::vector<std::string> StaleBindingServicesForTests() const;
    // TEST ONLY: the element holding the press, or null.
    const Element* PressHolderForTests() const { return _pressedElement; }
    // The OS is about to sleep / has woken: the platform layer calls these
    // from the OS's own notifications (NSWorkspace on macOS,
    // WM_POWERBROADCAST on Windows); they reach IVideoEngine::OnSystemSleep.
    void OnSystemSleep();
    void OnSystemWake();
    // TEST ONLY: the platform layer sets this to deliver the OS's REAL sleep
    // (true) or wake (false) notification to itself, so a test runs the
    // shipped path. PostSystemSleepForTests is false when none is set.
    void SetPostSystemSleepForTests(std::function<void(bool)> post) { _postSystemSleepForTests = std::move(post); }
    bool PostSystemSleepForTests(bool sleep);
    TerminalEngine* GetTerminalEngine() const { return _terminalEngine.get(); }
    TakeRecorder* GetTakeRecorder() const { return _takeRecorder.get(); }
    TakePlayer* GetTakePlayer() const { return _takePlayer.get(); }
    // Record Mode's frame (AppRecord.cpp): App::Update and a test frame call
    // it. True when the player played input that needs a frame.
    bool TickRecord();
    // Text a platform's text input client gave the focused field (insert,
    // IME marked text): it never passes OnKeyboardEvent, so the take hears it here.
    // A key the platform routes past OnKeyboardEvent: the Mac menu and its key
    // equivalents (MetalView performKeyEquivalent:), heard before the
    // keybindings run it. A declined one reaches OnKeyboardEvent marked
    // shortcutDeclined, which the take skips.
    void NoteKeyEquivalent(const KeyboardEvent& event) {
        if (_takeRecorder) _takeRecorder->OnKey(event, TakeKeyDoor::Equivalent);
    }
    void NoteTextInput(TakeTextKind kind, const std::string& text) {
        if (_takeRecorder && _takeRecorder->IsRecording()) {
            _takeRecorder->OnText(kind, text, _focusedElement ? _focusedElement->GetTestId() : std::string());
        }
    }
    // Board control for Terminal-node shells (#618): the MCP bindings report
    // the bound port (0 = stopped/failed); App composes the spawn environment
    // from it plus the bundle's Resources/bin and hands it to the engine.
    void SetMCPEndpointPort(int port);

    // This board's id among the process's windows, "w1", "w2", ... in the
    // order they opened (never reused). The runtime file lists every window
    // under it and the CLI addresses one as <pid>/<id> (docs/design/
    // driving-magerie.md).
    const std::string& AgentWindowId() const { return _agentWindowId; }

    // Debug visualization toggle
    void ToggleDebugMode() { if (_renderer) _renderer->ToggleDebugMode(); SetDirty(); }

    // FPS display
    void SetCurrentFPS(float fps) { _currentFPS = fps; if (_renderer) _renderer->SetFPS(fps); }
    float GetCurrentFPS() const { return _currentFPS; }
    void ToggleFPSDisplay();

    // Frame profiling (microseconds)
    int64_t GetLastLayoutTimeUs() const { return _lastLayoutTimeUs; }
    int64_t GetLastWalkTimeUs() const { return _sceneRenderer ? _sceneRenderer->LastWalkUs() : 0; }
    int64_t GetLastRenderTimeUs() const { return _lastRenderTimeUs; }

    // Activity probe (#760).
    uint64_t GetFramesRendered() const { return _framesRendered; }
    uint64_t GetAgentRequestUpdates() const { return _agentRequestUpdates; }
    uint64_t GetWindowEvents() const { return _windowEvents; }
    // The platform's window changed (see _windowEvents): counts it and marks
    // the frame. NoteWindowEvent counts one the platform marks its own way.
    void MarkWindowChanged() { _windowEvents++; SetDirty(); }
    void NoteWindowEvent() { _windowEvents++; }
    uint64_t GetLayoutPasses() const { return _layoutPasses; }

    // Stale-frame check (#760 phase 0). See _staleCheck.
    struct StaleFrameResult {
        bool enabled = false;   // the check is on
        bool baseline = false;  // a presented frame has been read back to compare against
        bool pending = false;   // the frame is dirty: the next frame redraws anyway, nothing to judge
        bool stale = false;     // the screen differs from the current scene
        int width = 0, height = 0;       // physical pixels
        int diffPixels = 0, maxDelta = 0;
        int minX = 0, minY = 0, maxX = 0, maxY = 0;  // physical bounding box of the difference
        // The difference's pixels in both frames (#760 follow-up), filled
        // only when the caller asked (CheckStaleFrame(true)) and the frame is
        // stale: the box's top-left corner, at most kStaleBoxPixelsMax a
        // side, RGBA8 rows. Test-only: the check is off outside tests.
        int boxPixelsX = 0, boxPixelsY = 0, boxPixelsW = 0, boxPixelsH = 0;
        std::vector<uint8_t> boxShown, boxRedraw;
        // The read-back while it sat unwritten (#760): with no frame drawn
        // since the last check, the frame on screen is the last check's
        // redraw read back again. residentChecked: that comparison ran.
        // residentPixels > 0: the pixels changed with nothing writing them,
        // which drawing code cannot do (the GPU or its driver), in the
        // physical box residentMinX..residentMaxY.
        bool residentChecked = false;
        int residentPixels = 0, residentMaxDelta = 0;
        int residentMinX = 0, residentMinY = 0, residentMaxX = 0, residentMaxY = 0;
    };
    static constexpr int kStaleBoxPixelsMax = 32;
    void SetStaleFrameCheck(bool on);
    // Renders exact (IRenderer::SetExactRendering) from the next frame on,
    // check or no check (#1171).
    void SetExactRenderingForTests(bool on) { _exactForTests = on; }
    /** TEST ONLY: flips red bit 3 of one pixel of the last check's stored
     *  redraw, as the card does to a frame at rest, so the next check finds a
     *  resident change there. False when no redraw is held or (x, y) is
     *  outside it. */
    bool PlantResidentChangeForTests(int x, int y);
    bool IsStaleFrameCheckOn() const { return _staleCheck; }
    uint64_t GetStaleFramesFound() const { return _staleFramesFound; }
    /** Frames the check compared (a verdict, stale or not). */
    uint64_t GetStaleChecksRun() const { return _staleChecksRun; }
    StaleFrameResult CheckStaleFrame(bool boxPixels = false);
    /** Retain check (#1116): frames compared, and those that differed. */
    uint64_t GetRetainChecksRun() const { return _retainChecksRun; }
    uint64_t GetRetainMismatches() const { return _retainMismatches; }

    // Hot reload support
    // Check if JS bundle has changed and reload if needed
    // Returns true if reload occurred
    bool CheckAndReloadScript();

    // Custom titlebar support
    // Check if a point is in a window-draggable region
    bool IsPointInWindowDraggableRegion(float x, float y);

    // Titlebar mode configuration
    // Set callback that will be invoked when JS requests a titlebar mode change
    void SetTitlebarModeCallback(TitlebarModeCallback callback);
    // Called from JS bindings to request native titlebar mode
    void SetNativeTitlebar(bool useNative);

    // This App's native window (NSWindow* on macOS, HWND on Windows), not
    // owned: the platform layer sets it before Initialize, and the window
    // outlives its App. The dialogs this App asks for belong to it (#748,
    // dialogs/DialogProvider.h); null (headless) falls back to the key window.
    void SetDialogParentWindow(void* window) { Set(_dialogParentWindow, window, _services.dialogParentWindow); }
    // The window's video player views (macOS: AppleWebVideoPlayer). Before
    // Initialize; a platform with none leaves it unset.
    void SetWebVideoPlayer(std::unique_ptr<IWebVideoPlayer> player);
    // The window's own video capture, for a replay's export (macOS:
    // AppleWindowVideo). Before Initialize; a platform with none leaves it
    // unset and export says it is not available.
    void SetWindowVideoCapture(std::unique_ptr<IWindowVideoCapture> capture) { _windowVideo = std::move(capture); }

    // Window operations — JS-drawn min/max/close (Windows custom chrome).
    // Platform layer installs callbacks via the setters; if none installed
    // the Request* calls are silent no-ops, so e.g. macOS doesn't need to
    // care because the system buttons handle it.
    void SetWindowMinimizeCallback(WindowOpCallback callback);
    void SetWindowMaximizeToggleCallback(WindowOpCallback callback);
    void SetWindowCloseCallback(WindowOpCallback callback);
    void RequestWindowMinimize();
    void RequestWindowMaximizeToggle();
    void RequestWindowClose();

    // Window focus (the window key / active): what an animation pauses on.
    bool IsWindowFocused() const { return _windowFocused; }
    void SetWindowFocusCallback(std::function<void(bool)> callback) { _windowFocusCallback = std::move(callback); }

    // Fullscreen state
    void SetFullScreenChangeCallback(FullScreenChangeCallback callback);
    // Called from native code when fullscreen state changes
    void NotifyFullScreenChange(bool isFullScreen);

    // The pen's end (#899): OnPointerEvent fires this once per flip, when a
    // pen event's `eraser` differs from the last pen event's, before that
    // event is dispatched.
    void SetPenEndChangeCallback(PenEndChangeCallback callback);

    // File drop handling
    // Set callback that will be invoked when files are dropped onto the window
    void SetFileDropCallback(FileDropCallback callback);
    // Called from native code when files are dropped
    void OnFileDrop(const std::vector<std::string>& files, float x, float y);
    // A drag from another app over the window (input/ExternalDrag.h), from
    // the platform's drag destination (AppRecord.cpp): Record Mode records
    // it and a replay's video draws it. A drop or an exit ends it.
    void OnExternalDrag(const ExternalDrag& drag);
    // TEST ONLY: the platform layer sets this to run its REAL drag
    // destination with a drag it makes up (phase "enter", "move", "exit" or
    // "drop"; the files a Finder drag would carry), so a test drives the
    // shipped path. InjectExternalDragForTests is false when none is set.
    using ExternalDragInjector = std::function<bool(const std::string& phase, float x, float y, const std::vector<std::string>& files)>;
    void SetExternalDragInjectorForTests(ExternalDragInjector inject) { _externalDragInjector = std::move(inject); }
    bool InjectExternalDragForTests(const std::string& phase, float x, float y, const std::vector<std::string>& files) {
        return _externalDragInjector && _externalDragInjector(phase, x, y, files);
    }

    // Cursor style changes
    // Set callback that will be invoked when cursor style changes
    void SetCursorChangeCallback(CursorChangeCallback callback);

    // TEST ONLY (#709): see NativeMessageSender.
    void SetNativeMessageSenderForTests(NativeMessageSender sender) { _nativeMessageSender = std::move(sender); }
    bool SendNativeMessageForTests(uint32_t msg, uint64_t wParam, int64_t lParam) {
        return _nativeMessageSender ? _nativeMessageSender(msg, wParam, lParam) : false;
    }
    // TEST ONLY: see OSKeySender and OSFocusSender.
    void SetOSKeySenderForTests(OSKeySender sender) { _osKeySender = std::move(sender); }
    bool SendOSKeyForTests(const std::string& code, uint32_t modifiers, bool down) {
        return _osKeySender ? _osKeySender(code, modifiers, down) : false;
    }
    // A copy, for a caller that sends after this App may be gone: a key can
    // close its own window (Cmd+W), and the window's shutdown frees the App.
    // The sender holds its view weakly, so the copy outlives both safely.
    OSKeySender OSKeySenderForTests() const { return _osKeySender; }
    // TEST ONLY: expires with this App, so input posted to run later (a
    // deferred injected pointer) can tell the App is gone before it runs.
    std::weak_ptr<void> AliveTokenForTests() const { return _aliveToken; }
    void SetOSFocusSenderForTests(OSFocusSender sender) { _osFocusSender = std::move(sender); }
    void SetOSKeyLayoutSetterForTests(OSKeyLayoutSetter setter) { _osKeyLayoutSetter = std::move(setter); }
    bool SetOSKeyLayoutForTests(const std::string& layoutId) {
        return _osKeyLayoutSetter ? _osKeyLayoutSetter(layoutId) : false;
    }
    bool SendOSFocusForTests(bool focused, uint32_t heldModifiers) {
        return _osFocusSender ? _osFocusSender(focused, heldModifiers) : false;
    }
    // TEST ONLY (#911): see CursorStateProbe.
    void SetCursorStateProbeForTests(CursorStateProbe probe) { _cursorStateProbe = std::move(probe); }
    bool ProbeCursorStateForTests(CursorStateForTests* out) const {
        if (!_cursorStateProbe || !out) return false;
        *out = _cursorStateProbe();
        out->cursorOverride = _cursorOverride;
        out->hoverStyle = _currentCursorStyle;
        out->hasCustom = _hasCustomCursor;
        return true;
    }

    // Cursor override — forces platform cursor, suppresses hover-based resolution.
    // Pass empty string to clear override and restore hover-based cursor.
    void SetCursorOverride(const std::string& style);

    // Get the current cursor style (for platform WM_SETCURSOR queries)
    const std::string& GetCurrentCursorStyle() const { return _currentCursorStyle; }
    // The override (empty when none). It wins over the custom cursor and the
    // hover style: the platform resolves override, then custom, then hover.
    const std::string& GetCursorOverride() const { return _cursorOverride; }

    // Custom hardware cursor from RGBA pixel data
    void SetCustomCursorCallback(CustomCursorCallback callback);
    // Set a custom cursor image. Pass nullptr/0 to clear and revert to standard cursor.
    // `pixelScale`: the bitmap's pixels a point (the Mac sizes the cursor
    // by it; Windows shows device pixels 1:1).
    void SetCustomCursor(const uint8_t* rgba, int width, int height, int hotspotX, int hotspotY, float pixelScale = 1);
    void ClearCustomCursor();
    bool HasCustomCursor() const { return _hasCustomCursor; }
    float CustomCursorScale() const { return _customCursorScale; }
    // The platform's cursors as images, for the export's drawn cursor
    // (record/ExportCursor.h).
    void SetCursorImages(ExportCursor::SystemImages images);

    // Document lifecycle (NSDocument integration)
    //
    // Two directions, two owners. The SAVE REQUEST callback (native asks JS to
    // save) belongs to JS: magerie.document.onSaveRequested installs it, and
    // the platform layer must never set it. The EDITED / PATH / RECENTS
    // callbacks (JS tells native) belong to the platform layer, which may
    // install them AFTER JS has already pushed a value: App's first effects
    // run inside JS initialization, before the macOS window controller wires
    // its callbacks. So App keeps the last value pushed and replays it to a
    // callback installed late; the order of the two sides never matters.
    void SetDocumentEditedCallback(DocumentEditedCallback callback);
    void SetDocumentEdited(bool edited);
    void SetDocumentPathCallback(DocumentPathCallback callback);
    void SetDocumentPath(const std::string& path);
    // The board's name, the title bar pill: the runtime file's board= (so
    // `magerie --target <name>` finds the window) and the OS window title.
    void SetDocumentNameCallback(DocumentNameCallback callback);
    void SetDocumentName(const std::string& name);
    void SetDocumentSaveRequestCallback(DocumentSaveRequestCallback callback);
    // Called by native (NSDocument) when it needs JS to save. Stores completion for later.
    void RequestDocumentSave(const std::string& savePath, std::function<void(bool)> completion);
    // Called by JS after save finishes to invoke the stored completion.
    void CompleteDocumentSave(bool success);
    void SetDocumentFilePath(const std::string& path);
    const std::string& GetDocumentFilePath() const { return _documentFilePath; }
    // The reload hand-off (#1028): what the script returned from
    // magerie.document.onBeforeReload as ReloadJavaScript began, kept for
    // the next script to take once.
    void SetReloadHandoff(std::optional<std::string> handoff) { _reloadHandoff = std::move(handoff); }
    std::optional<std::string> TakeReloadHandoff() {
        auto handoff = std::move(_reloadHandoff);
        _reloadHandoff.reset();
        return handoff;
    }

    // Recent documents (JS → native). JS pushes the current recents list via
    // magerie.setRecentDocuments(); the platform layer rebuilds its native
    // "Open Recent" menu from them. No-op if no callback is registered.
    void SetRecentDocumentsCallback(RecentDocumentsCallback callback);
    void SetRecentDocuments(const std::vector<std::string>& paths);
    // Whether the recents JS last pushed list `path`: an Open Recent item for it.
    bool HasRecentDocument(const std::string& path) const;

    // Platform document commands ("save", "saveAs" + path, ...) through the
    // platform's own document path (macOS: NSDocument). Set by the platform
    // layer; driven by the dev/test injection binding injectDocumentCommand.
    // Each runs the command or answers false.
    void SetDocumentCommandCallback(DocumentCommandCallback callback) { _documentCommandCallback = std::move(callback); }
    bool PerformDocumentCommand(const std::string& command, const std::string& path) {
        if (auto cb = _documentCommandCallback) return cb(command, path);
        return false;
    }

    // The platform's menu command types (NativeMenuCommandsCallback); empty
    // when the platform registered none.
    void SetNativeMenuCommandsCallback(NativeMenuCommandsCallback callback) { _nativeMenuCommandsCallback = std::move(callback); }
    std::vector<std::string> ListNativeMenuCommands() const {
        if (auto cb = _nativeMenuCommandsCallback) return cb();
        return {};
    }
    // Show a command's live chord on its menu item (MenuCommandShortcutCallback);
    // a no-op when the platform has no native menu.
    void SetMenuCommandShortcutCallback(MenuCommandShortcutCallback callback) { _menuCommandShortcutCallback = std::move(callback); }
    void SetMenuCommandShortcut(const std::string& type, const MenuShortcut& shortcut) {
        if (auto cb = _menuCommandShortcutCallback) cb(type, shortcut);
    }
    // Hide or show a command's menu item (MenuCommandHiddenCallback); a no-op
    // when the platform has no native menu.
    void SetMenuCommandHiddenCallback(MenuCommandHiddenCallback callback) { _menuCommandHiddenCallback = std::move(callback); }
    void SetMenuCommandHidden(const std::string& type, bool hidden) {
        if (auto cb = _menuCommandHiddenCallback) cb(type, hidden);
    }
    // The menu item that sends `type` (NativeMenuItemCallback); not found
    // when the platform registered none.
    void SetNativeMenuItemCallback(NativeMenuItemCallback callback) { _nativeMenuItemCallback = std::move(callback); }
    NativeMenuItemState InspectNativeMenuItem(const std::string& type) const {
        if (auto cb = _nativeMenuItemCallback) return cb(type);
        return {};
    }

    // Capture the composited window (WindowCaptureCallback). Set by the
    // platform layer; driven by the dev/test bindings captureWindow and
    // readWindowPixel.
    void SetWindowCaptureCallback(WindowCaptureCallback callback) { _windowCaptureCallback = std::move(callback); }
    bool CaptureWindow(const std::string& pngPath, WindowCapture* out) {
        if (auto cb = _windowCaptureCallback) return cb(pngPath, out);
        return false;
    }
    // The test window's place (TestWindowCallback); the binding _testWindowForTests.
    void SetTestWindowCallback(TestWindowCallback callback) { _testWindowCallback = std::move(callback); }
    bool TestWindow(int show, TestWindowState* out) {
        if (auto cb = _testWindowCallback) return cb(show, out);
        return false;
    }
    // Where a taken foreground goes back (ForegroundHandBackCallback); the
    // binding _foregroundHandBackForTests.
    void SetForegroundHandBackCallback(ForegroundHandBackCallback callback) { _foregroundHandBackCallback = std::move(callback); }
    bool ForegroundHandBackForTests(const std::string& track, ForegroundHandBack* out) {
        if (auto cb = _foregroundHandBackCallback) return cb(track, out);
        return false;
    }

    // The platform's window (and framebuffer) when it set a resizer, then the
    // layout size, exact either way: test setWindowSize, and a replay sizing
    // its window to the take's (Record Mode).
    void SetWindowResizeCallback(WindowResizeCallback callback) { _windowResizeCallback = std::move(callback); }
    void ResizeWindow(int width, int height) {
        if (auto cb = _windowResizeCallback) cb(width, height);
        SetWindowSize(width, height);
    }
    // The room the window's screen has for its content: a replay whose take
    // is bigger does not play (TakePlayer::Fit). A headless app sets none,
    // and its offscreen board takes any size.
    void SetScreenRoomCallback(ScreenRoomCallback callback) { _screenRoomCallback = std::move(callback); }
    bool ScreenRoom(int& width, int& height) const {
        if (auto cb = _screenRoomCallback) return cb(width, height);
        return false;
    }

    // Demo scene builder (for Phase 1 testing / fallback)
    void BuildDemoScene();

private:
    double (*_arrivalClock)() = nullptr;   // SetPointerArrivalClock
    PointerArrivals _arrivals;
    void InitializeJavaScript();
    void ReloadJavaScript();
    // The one path that drops the JS runtime (Shutdown, reload, a failed
    // boot): every binding state goes first, while its context is alive.
    void TearDownJavaScript();

    // Last modifier mask we forwarded to the JS observer. Used by
    // OnModifierChanged to suppress duplicate callbacks when the platform
    // emits multiple events with the same flag state (common on Windows
    // WM_KEYDOWN repeats and macOS flagsChanged for unrelated transitions).
    uint32_t _lastObservedModifiers = 0;

    // Keys down now, by code, with the key their down named (modifier keys
    // are in the modifier mask instead). ReleaseHeldKeys lets them go.
    std::map<std::string, std::string> _heldKeys;

    HoldKey _holdKey;

    // Re-resolve the platform cursor from the current hover path. Walks the
    // hover path leaf-to-root, picks the deepest non-empty cursor style, and
    // fires _cursorChangeCallback when it differs from the last applied
    // cursor. Skipped when an override is active. Cheap: no allocation, just
    // string comparisons over a small path. Called from pointer events AND
    // once per frame in Update() so React-driven cursor style changes pick
    // up without requiring a mouse move.
    void ResolveCursorFromHover();
    // What a press reaches can change under a still pointer: a panel opens
    // from the keyboard, a hover reveals a control, a tool switch stands a
    // node's body down (#912). When it has, the capture handlers hear it as
    // a move at the pointer, capture phase only.
    void RefreshPressTarget();
    // Replay the last press, a down and then an up at its point, to what is
    // under skip, as if skip weren't there (#1017).
    void ReplayPressBelow(const Element* skip);

    // Callbacks for platform integration (instance-scoped for multi-window)
    void* _dialogParentWindow = nullptr;
    TitlebarModeCallback _titlebarModeCallback;
    WindowOpCallback _windowMinimizeCallback;
    WindowOpCallback _windowMaximizeToggleCallback;
    WindowOpCallback _windowCloseCallback;
    FullScreenChangeCallback _fullScreenChangeCallback;
    std::function<void(bool)> _windowFocusCallback;
    PenEndChangeCallback _penEndChangeCallback;
    bool _penEraser = false;  // the last pen event's end
    FileDropCallback _fileDropCallback;
    CursorChangeCallback _cursorChangeCallback;
    NativeMessageSender _nativeMessageSender;
    OSKeySender _osKeySender;
    std::shared_ptr<int> _aliveToken = std::make_shared<int>(0);
    OSFocusSender _osFocusSender;
    OSKeyLayoutSetter _osKeyLayoutSetter;
    CursorStateProbe _cursorStateProbe;
    CustomCursorCallback _customCursorCallback;
    std::string _cursorOverride;
    bool _hasCustomCursor = false;  // Track if custom cursor is active
    float _customCursorScale = 1;
    ExportCursor::SystemImages _cursorImages;  // kept for a TakeExport made later
    // An export draws the replayed cursor in its frames (TickRecord, Render).
    bool _exportCursorOn = false;
    void DrawExportCursor(IRenderer& renderer);
    // A drag from another app over the window, while it runs (its images
    // are the export cursor's).
    struct ExternalDragState {
        bool active = false;
        float x = 0, y = 0;
        std::string op;
        int count = 0;
    } _externalDrag;
    void EndExternalDrag();
    ExternalDragInjector _externalDragInjector;

    // Document lifecycle
    // Last values JS pushed, replayed to a platform callback installed later.
    std::optional<bool> _lastDocumentEdited;
    std::optional<std::string> _lastDocumentPath;
    std::optional<std::string> _lastDocumentName;
    DocumentNameCallback _documentNameCallback;
    std::string _agentWindowId;
    std::optional<std::vector<std::string>> _lastRecentDocuments;
    DocumentEditedCallback _documentEditedCallback;
    DocumentPathCallback _documentPathCallback;
    DocumentSaveRequestCallback _documentSaveRequestCallback;
    std::function<void(bool)> _pendingSaveCompletion;  // Stored between RequestDocumentSave and CompleteDocumentSave
    // The file this window shows: native sets it before JS init (a file
    // open), and JS's setFilePath after, so a reload reopens the document
    // open now, not the one the window launched with (#1028).
    std::string _documentFilePath;
    std::optional<std::string> _reloadHandoff;
    RecentDocumentsCallback _recentDocumentsCallback;
    DocumentCommandCallback _documentCommandCallback;
    NativeMenuCommandsCallback _nativeMenuCommandsCallback;
    NativeMenuItemCallback _nativeMenuItemCallback;
    MenuCommandShortcutCallback _menuCommandShortcutCallback;
    MenuCommandHiddenCallback _menuCommandHiddenCallback;
    WindowCaptureCallback _windowCaptureCallback;
    TestWindowCallback _testWindowCallback;
    ForegroundHandBackCallback _foregroundHandBackCallback;
    WindowResizeCallback _windowResizeCallback;
    ScreenRoomCallback _screenRoomCallback;
};

} // namespace magerie
