// TypeScript declarations for the magerie test-automation + diagnostics
// surface: event injection, temporal control, focus, hit-testing, visual
// inspection, and the MAGERIE_* diag getters.
//
// Split out of magerie.d.ts per the #315 ratchet's "split per-domain"
// guidance (#491). This is the surface that tripped the ratchet three times
// during the #488 stroke-lag arc (eb77006b, ea8df365, aa6c65e8) — it grows
// whenever a debugging session needs a new probe, so it gets its own file
// with its own headroom. Merges into MagerieGlobal via module augmentation.
// Consumed by js/tests/framework/.

interface ElementSnapshot {
  type: "Box" | "Text" | "TextInput" | "Path" | "Image" | "Icon" | "Element";
  testId: string | null;
  rect: { x: number; y: number; w: number; h: number };
  opacity: number;
  visible: boolean;
  hovered: boolean;
  pressed: boolean;
  clipsChildren: boolean;
  /** A scroller's state (#922 M19); absent when the element does not scroll. */
  scroll?: { enabled: boolean; x: number; y: number; contentW: number; contentH: number };
  /** What it paints (#922 M20), colours "#rrggbbaa": a Box has bg, border
   *  (null at width 0) and radius; a Text or TextInput has fg. */
  style: { bg?: string; fg?: string; border?: { width: number; color: string } | null; radius?: number };
  /** Its place in draw order (#922 M20): depth first, siblings by zIndex. */
  paintIndex: number;
  transform: { tx: number; ty: number; sx: number; sy: number; rot: number } | null;
  text: string | null;
  /** Text only, under snapshotElementTree({ colors: true }) (#922 H8): what it
   *  reads as on screen. Shape: TextColors in js/src/frame-debugger/types.ts. */
  colors?: {
    invisible: boolean;
    inactive: boolean;
    fontSize: number;
    fontWeight: number;
    runs: Array<{ ink: { r: number; g: number; b: number }; ground: { r: number; g: number; b: number } | null; unknown: string | null }>;
  };
  children: ElementSnapshot[];
}

/** A mic of _fakeSpeechForTests: its sound comes at once, timed as if it came
 *  `offsetMs` after it opened, with a gap in the times. */
interface FakeSpeechMic {
  parts?: [ms: number, loud: number][]; offsetMs?: number; gapAtMs?: number; gapMs?: number; error?: string; lost?: string
}

/** Where a gesture aimed at an element lands (#922 H6): pressReceipt. */
interface PressReceipt {
  x: number;
  y: number;
  /** The hit is the element or inside it; for an element that takes no press,
   *  a container of it; or the point is off the rect on purpose. */
  reachedTarget: boolean;
  /** The element takes no press itself (pointerEvents "none", own or inherited). */
  passesThrough: boolean;
  /** Anything at the point takes a press. */
  hit: boolean;
  /** The nearest named element on the hit chain. */
  landedOn: string | null;
  /** Named testIDs along the hit chain, outermost first. */
  hitPath: string[];
}

/** Who took an injected key-down (#922 H6). */
interface KeyReceipt {
  to: "shortcut" | "element";
  /** The element's testID; null for the shortcut handler or an unnamed element. */
  testId: string | null;
}

declare module "./magerie" {
  interface MagerieGlobal {
    // Event Injection API (for UI testing and automation)

    /** True where the test-only surface exists (--test, --dev-ui); absent in a shipped app. */
    readonly testSurface?: true;
    /** Env var value ("" when unset) - MAGERIE_* diag gating convention. */
    getenv?(name: string): string;
    /** Process footprint in bytes (Mac phys_footprint, Windows private commit); 0 where unsupported. Diag only. */
    getMemoryFootprint?(): number;
    /** Seconds since boot, PointerEvent.timestamp epoch; 0 unsupported. #488. */
    systemUptime?(): number;

    /** Bounds of a PathElement's actual path data (not its layout rect),
     *  looked up by testID. null when the id is missing or not a Path. */
    getPathBounds(testId: string): { x: number; y: number; width: number; height: number } | null;

    // Inject a pointer event at screen coordinates
    // type: "down" | "move" | "up" | "cancel"
    // A production name too: ContextMenu re-dispatches through it
    // (scripts/check-js-boundary.mjs).
    injectPointerEvent(
      type: "down" | "move" | "up" | "cancel",
      x: number,
      y: number,
      options?: {
        /** 0 left (default), 1 middle, 2 right. A down or move holds it in
         *  `buttons` (#922 M15); an up or cancel holds nothing. */
        button?: number
        /** The held-buttons mask, when it is not just `button` (a hover move: 0). */
        buttons?: number
        modifiers?: number
        /** "pen" for a stylus sample with no tilt or eraser (#922 M15). */
        pointerType?: "mouse" | "pen"
        /** Pen pressure (0-1). Defaults to the event's 1.0, a mouse's (#861). */
        pressure?: number
        /** Pen tilt, normalized [-1, 1] (see PointerEvent.tiltX). Marks the
         *  event as a pen pointer. */
        tiltX?: number
        tiltY?: number
        /** Pen twist / barrel roll (0-359 degrees). */
        twist?: number
        /** The pen's eraser end (#899). Marks the event as a pen pointer. */
        eraser?: boolean
        timestamp?: number // per-sample time, seconds (monotonic; deltas only) -> smoothing/replay dt
        /** Run it from the OS's main queue after this call returns, between
         *  frames, where a person's event arrives (returns true when posted).
         *  Without it the event runs inside the caller's frame. */
        deferred?: boolean
      }
    ): boolean;

    /** Simulate OS-initiated pointer capture loss (window deactivation, alt+tab).
     *  Fires LostCapture event on the currently-captured element. */
    injectPointerCaptureLoss(): boolean;
    /** The window gaining or losing focus, as the platform reports it. Test-only. */
    injectWindowFocus(focused: boolean): boolean;

    /** Simulate the window losing the keyboard (Cmd+Tab, Alt+Tab): capture
     *  lost, then a key-up for every key still down. */
    injectWindowDeactivate(): boolean;

    // Inject a keyboard event
    // type: "down" | "up"
    // isComposing: set to true to mark the event as fired during an IME
    //   composition — JS onKeyDown handlers read this to gate Enter-as-commit
    //   (see ChatBox).
    // repeat: set to true for the OS's auto-repeat of a held key.
    injectKeyboardEvent(
      type: "down" | "up",
      key: string,
      code: string,
      modifiers?: number,
      isComposing?: boolean,
      repeat?: boolean
    ): boolean;

    // Inject a click (pointer down + up) at screen coordinates
    injectClick(
      x: number,
      y: number,
      options?: {
        button?: number;
        modifiers?: number;
        shiftKey?: boolean;
        ctrlKey?: boolean;
        altKey?: boolean;
        metaKey?: boolean;
      }
    ): boolean;

    // Inject a click on an element by testId (clicks center by default)
    injectClickOnElement(
      testId: string,
      options?: {
        offsetX?: number;
        offsetY?: number;
        button?: number;
        modifiers?: number;
        shiftKey?: boolean;
        ctrlKey?: boolean;
        altKey?: boolean;
        metaKey?: boolean;
      }
    ): boolean;

    // Drag Simulation

    // Inject a drag gesture from one point to another
    // Generates: pointerdown, `steps` (default 10) pointermoves, pointerup
    injectDrag(
      fromX: number,
      fromY: number,
      toX: number,
      toY: number,
      options?: { steps?: number; button?: number; modifiers?: number }
    ): boolean;

    // Inject a drag gesture starting from an element's center
    injectDragOnElement(
      testId: string,
      deltaX: number,
      deltaY: number,
      options?: { steps?: number; button?: number; modifiers?: number }
    ): boolean;

    // Scroll Simulation

    // Ask JS to save, as NSDocument does on File > Save / the save panel
    // (App::RequestDocumentSave -> the magerie.document.onSaveRequested handler).
    // "pending": no handler completed it (none reached, or one that never called completeSave).
    injectDocumentSaveRequest(path: string): "saved" | "failed" | "pending";

    // A document command through the platform's own path, run, or false when
    // it will not run; the same answer on every platform. File > Save
    // ("save"), a Save As to `path` ("saveAs"), the File > Open Recent item
    // for `path` ("openRecent"; false when Open Recent does not list it):
    // macOS through NSDocument, async like a menu action; Windows, which has
    // no native File menu, through the menu bridge as its shortcuts and title
    // bar do. "answerSave" (Windows) arms the next save dialog to answer
    // `path` without showing, as its Save would; false on the Mac.
    // "newWindow" is File > New Window (on Windows a new process, never under
    // --test). "appMenu" presses the macOS app menu's item titled `path`
    // through the window's responder chain; false when the menu has no such
    // item.
    // "close" is the window's close, as its title bar or File > Close sends
    // it (under --test only when the document is edited, so it ends in the
    // save prompt). "closePrompt" (#711): with no `path`, whether the save
    // prompt is up; with "save", "dontSave" or "cancel", presses that answer,
    // false when no prompt is up. Windows, --test only:
    // "closePromptArmForTests" makes the next close show the real prompt,
    // whose answer is then recorded, never acted on (and Cancel after 5 s if
    // nothing answers), and "closePromptChoiceForTests" answers whether it
    // last closed with `path`'s answer.
    injectDocumentCommand(command: "save" | "saveAs" | "openRecent" | "answerSave" | "newWindow" | "appMenu" | "close" | "closePrompt" | "closePromptArmForTests" | "closePromptChoiceForTests", path?: string): boolean;

    // A menu command through the bridge the native menu uses (synchronous;
    // the menu defers a tick), and whether JS routed it (#922 H9).
    injectMenuCommand(commandType: string, arg?: string): { routed: boolean };
    // Every command type this platform's menus and fixed shortcuts send
    // through that bridge, from the table they dispatch with.
    listNativeMenuCommands(): string[];
    // The menu item that sends `commandType`, as the menu would show it now:
    // enabled through the window's responder chain, its key equivalent ("" for
    // none) and modifiers; hidden: setMenuCommandHidden took it out of the
    // menu. found false: no such item, or no native menu.
    // keyRefusals: presses the keybindings passed on that the item refused
    // on the main menu's pass, this process.
    inspectNativeMenuItem(commandType: string): {
      found: boolean; enabled: boolean; hidden: boolean; key: string
      command: boolean; shift: boolean; option: boolean; control: boolean
      keyRefusals: number
    };

    // Inject a scroll at screen coords; returns whether a handler CONSUMED it (unconsumed wheel zooms on Windows)
    injectScroll(
      x: number,
      y: number,
      deltaX: number,
      deltaY: number,
      /** wheel: as a mouse wheel's notches (the event's `wheel`). deferred:
       *  the OS's main queue runs it between frames (true = posted). */
      options?: { wheel?: boolean; deferred?: boolean }
    ): boolean;

    // Inject a scroll on an element by testId; returns CONSUMED (see injectScroll)
    injectScrollOnElement(
      testId: string,
      deltaX: number,
      deltaY: number,
      /** wheel: as a mouse wheel's notches (the event's `wheel`). */
      options?: { wheel?: boolean }
    ): boolean;

    // Magnify (Pinch Zoom) Simulation

    // Inject a magnify (pinch zoom) event on an element by testId
    // magnification is a delta: positive = zoom in, negative = zoom out
    // e.g., 0.2 means 20% zoom in, -0.2 means 20% zoom out
    injectMagnifyOnElement(testId: string, magnification: number): boolean;

    // File Drop Simulation

    // Inject a file drop event on an element by testId (drops at center)
    // At the element's centre, or at `at` (screen px; testId may then be null) (#922 M15).
    injectFileDrop(testId: string | null, filePaths: string[], at?: { x: number; y: number }): boolean;
    /** A drag from another app (a Finder drag carrying `files`) through the
     *  platform's real drag destination, at window points: "enter", then
     *  "move"s, then "drop" or "exit". False where the platform has none
     *  (Windows, for now). */
    injectExternalDrag(phase: "enter" | "move" | "exit" | "drop", x: number, y: number, files: string[]): boolean;

    // Hover Simulation

    // Inject a hover (pointermove without button) at screen coordinates
    injectHover(x: number, y: number, options?: { modifiers?: number }): boolean;

    // Inject a hover on an element by testId (hovers at center)
    injectHoverOnElement(testId: string, options?: { modifiers?: number }): boolean;

    // Text Input Simulation

    // Type text into the currently focused element: one key down and up per
    // code point, so any Unicode text arrives whole; US-layout punctuation that
    // needs Shift ("!", "@", ...) arrives with Shift and its key's code (#922 M15)
    // false: some key-down went to nobody (no shortcut, handler or text input)
    injectType(text: string): boolean;

    // (There is no injectTypeOnElement: it was declared here for months with
    // no native registration. Focus with setFocusByTestId, then injectType.)

    // Inject a key press, down then up (special keys: Backspace, Enter, arrows). One edge: injectKeyboardEvent
    // Returns who took the key-down: the shortcut handler, or the first element
    // up the focus chain with a handler (or the focused text input); null: nobody.
    injectKey(
      key: string,
      code: string,
      /** `repeat`: that many more key-downs marked `repeat` before the up,
       *  as a held key auto-repeats (#922 M15). */
      options?: { modifiers?: number; repeat?: number }
    ): KeyReceipt | null;

    // Temporal Control (for testing animations)

    // Check if any animations are currently active
    hasActiveAnimations(): boolean;

    // Manually advance animation time (in milliseconds)
    // Useful for testing animations without waiting real time
    advanceTime(deltaMs: number): void;

    // Drive element animations from a HOST clock (#676), in ms since the host
    // started. While one is installed, App::Update advances animations by the
    // difference between successive pushes and advanceTime stops advancing
    // them at all, so a frame rendered five times looks the same as a frame
    // rendered once. Pass null to hand them back to the wall clock.
    //
    // For a host running a virtual clock - the demo recorder is the only one -
    // where a transition's phase would otherwise depend on how long the
    // machine took to render the frame. Push once per frame, restore with null
    // in a `finally`.
    setAnimationClockMs(ms: number | null): boolean;

    // Change Yoga's pixel grid (device pixels per point) at runtime (#793),
    // returning the previous scale; undefined for a scale that is not > 0.
    // The next layout pass re-rounds every node. Restore in a `finally`.
    _setLayoutPointScaleForTests(scale: number): number | undefined;

    // Blink the text caret on a HOST clock (#675), in ms since the host
    // started. On the raw wall clock (neither the JS timer queue
    // `advanceTime` feeds nor the animation clock above) no JS seam reaches
    // the caret, and a take with a focused field is irreproducible: two
    // `getting-started` takes differed on 13 frames of 840, every one the
    // same 3x44 caret bar and nothing else.
    //
    // ABSOLUTE phase, not a delta like setAnimationClockMs: pushing the same
    // value twice leaves the caret exactly where it is, which is what makes a
    // frame rendered several times draw the same caret each time. Push once
    // per frame, restore with null in a `finally`.
    setCaretClockMs(ms: number | null): boolean;

    // Run setTimeout / setInterval on a HOST clock (#708), in ms since the
    // host started. Timers otherwise advance on every App::Update's real
    // delta AND on advanceTime, so in a take a 200 ms poll fired on frames
    // that depended on how fast the machine rendered. While one is installed
    // the queue advances only by the difference between successive pushes,
    // AT the push (it fires what came due); real time and advanceTime move it
    // by nothing, and a zero-delay setTimeout still fires on the next pass.
    // The first push installs and moves nothing. Pass null to hand timers
    // back to real time. Restore in a `finally`.
    setTimerClockMs(ms: number | null): boolean;

    // The setTimeout due rule on exact doubles (#1304): a timer made when the
    // pass clock read clockSec, due inSec from its call and owed owedSec
    // past its pass's first frame; is it due when the clock reads nowSec, in
    // the pass it was made in (inItsPass) or a later one? Pure: no timer is
    // made.
    _timerDueForTests(clockSec: number, inSec: number, owedSec: number, nowSec: number, inItsPass: boolean): boolean;

    // A one-shot after `ms` of WALL time, whatever the timer clock above is
    // doing (#708). For a host that froze that clock and still has to wait
    // for real time: the recorder's pacing, the runner's per-test budget.
    setRealTimeout(callback: () => void, ms: number): number;
    clearRealTimeout(id: number): void;

    // Force layout calculation (synchronous)
    flushLayout(): void;

    // Focus Management

    // Get the testId of the currently focused element (undefined if none)
    getFocusedTestId(): string | undefined;

    // Set focus to an element by testId
    setFocusByTestId(testId: string): boolean;

    // Test Mode: Exit App

    // Exit the app with given exit code (for test mode)
    exitApp(code: number): void;

    // Set window dimensions (for responsive layout testing)
    setWindowSize(width: number, height: number): boolean;
    /** The framebuffer the window draws into, logical px (Windows: the swap
     *  chain's back buffer; Mac: the drawable). It lags the window when the
     *  swap chain refuses a resize (#983, #1074). null with no app. */
    getFramebufferSize(): { width: number; height: number } | null;

    // Force a synchronous render pass (ensures readPixel returns valid data)
    forceRender(): boolean;

    // A private task queue whose middle completion throws, drained twice
    // (#826): `order` is the completions that ran, `error` the throw.
    _taskQueueThrowingBatchForTests(): { order: string; error: string };

    // A binding that throws a C++ exception on request (#829), through the
    // NewFunction trampoline and through a guarded direct C function:
    // "std", "badalloc" or "other" throws; anything else returns 1.
    _throwNativeForTests(kind: string): number;
    _throwNativeDirectForTests(kind: string): number;

    // Live count of cached frozen-backdrop entries (#218 regression tests).
    getFrozenBackdropCacheSize(): number;

    // Live count of native elements held by the bindings map (#287 item 16
    // regression tests: unmounts must release their entries).
    _elementCountForTests(): number;
    /** Image elements alive until destroyed (the element map drops one at
     *  unmount), and the textures they own: a decoded source, a checkerboard,
     *  a gradient, not a registry texture named by textureId (#1274). */
    _imageElementCountsForTests?(): { elements: number; ownedTextures: number };
    /** What live allocations hold now, for tests that bound a leak (#1276).
     *  No allocator or driver cache moves these, unlike getMemoryFootprint.
     *  heapBytes: macOS malloc bytes in use over every zone, Windows private
     *  bytes. gpuBytes: Metal's device currentAllocatedSize less the window's
     *  drawables, D3D's dedicated video memory in use by this process. -1
     *  when one can't be read. drawableBytes: the window's drawables, whose
     *  pool grows at no fixed frame (#1426); 0 on D3D. `trim` first gives
     *  back freed memory D3D's driver still counts here: a new texture made
     *  from it moves gpuBytes by nothing. */
    _liveAllocationsForTests?(trim?: boolean): { heapBytes: number; gpuBytes: number; drawableBytes: number };
    // Take 0-2 of the window's drawables and hold them unpresented, so the
    // next frame finds none free and the Mac's CAMetalLayer pool grows by
    // one (#1426); 0 gives them back. The number held, -1 with no pool (D3D).
    // Not across a window resize: frames after one then wait out
    // nextDrawable's 1 s timeout.
    _holdDrawablesForTests?(count: number): number;
    // The bytes of the mesh pass's kept depth and supersample targets, what
    // the renderer holds (#1279); -1 with no renderer.
    _meshTargetBytesForTests?(): number;
    // The press the app holds: none, on a mounted element, or on an
    // unmounted one (freed next frame).
    _pressHolderForTests(): "none" | "mounted" | "unmounted";
    /** Hold the platform frame driver paused (true) or release it (false):
     *  no frames, only App::Service on wakes and deadlines (frames only for
     *  drawing, src/core/runtime/MainLoop.h). Pausing also runs the stall
     *  detector. */
    _frameDriverPausedForTests(on: boolean): void;
    /** Stalls the detector has seen: a producer queue that stayed non-empty
     *  over 200 ms while the driver was paused (it enqueued without a wake). */
    _frameStallsForTests(): { count: number, lastName: string | null, lastMs: number };
    /** The platform display link delivers no vsync while on (as when the
     *  display sleeps or the window is hidden); paced work must still tick
     *  through the driver's starved path (Update, no Render). */
    _frameVsyncSuppressedForTests(on: boolean): void;
    /** Windows: for `ms` from now the frame-latency wait reads its waitable
     *  as unsignalled, as when the GPU still holds the frame; the wait's own
     *  loop runs and pumps without taking the count. 0 ends a hold. */
    _holdFrameLatencyWaitForTests(ms: number): void;
    /** The 1 ms steps the latency wait has run held, all time (0 on the Mac). */
    _frameLatencyHeldStepsForTests(): number;
    /** App::Update and App::Service calls so far (a paused-driver test's
     *  liveness gate: no Update ran, yet its work did). */
    /** renders: App::Render calls, so a no-vsync case can show the timer
     *  clock never presents (Windows keeps its vblank otherwise). */
    /** windowEvents (#1112): the window's own changes the platform marked a
     *  frame for (a screen or backing change, becoming key, full screen, a
     *  resize). Each draws a frame on an idle board; most come from outside
     *  the app. */
    _frameLoopCountsForTests(): { updates: number, services: number, renders: number, windowEvents: number };
    /** The kName of each binding state the JS runtime owns, in the order its
     *  teardown destroys them (reverse creation order, #926 A6). */
    _bindingStateTeardownOrderForTests(): string[];
    /** The BindingServices fields that do not hold what App does (#926 A6):
     *  [] when every one is current, null with no App. */
    _staleBindingServicesForTests(): string[] | null;
    /** A scratch runtime given states A, B, C: the order it predicts, the order
     *  their destructors ran, and whether one was still found after. */
    _bindingStateSlotSelfTestForTests(): { predicted: string[], destroyed: string[], foundAfter: boolean };
    /** #1096: whether an exception is pending in this runtime (read, not
     *  taken), and the throws SafeJSCall took and logged since the process
     *  started: their count, the last one's callback name and message. */
    _jsCallStateForTests(): { pending: boolean; throws: number; lastWhat: string; lastMessage: string };
    /** A scratch runtime with the real GPU bindings starts an async image
     *  load and is torn down before it lands (#828). Returns the scratch
     *  callback calls so far. */
    _heldCallbackReloadProbeForTests(): number;
    /** #828: the scratch callback calls, completions that found their
     *  runtime gone, and functions freed by a teardown, since start. */
    _heldCallbackCountsForTests(): { calls: number, lateAfterTeardown: number, freedAtTeardown: number };
    /** Another window's Voice Notes cancels, then closes, in a runtime of its own. False when its script failed. */
    _cancelVoiceInOtherRuntimeForTests(): boolean;
    /** Takes the exception left pending in this runtime, if any: its message, or "" (#1093). */
    _takePendingExceptionForTests(): string;
    /** A scratch runtime torn down with JS cycles, timers and a frame
     *  callback pending (#1092); with strayHold, native code keeps one object
     *  past it. Whether the runtime was freed, and what was left. */
    _runtimeTeardownProbeForTests(strayHold?: boolean, leaveThrown?: boolean): { freed: boolean, objectsLeft: number, bytesLeft: number, rootsHeld: number };
    /** #1092: the same teardown on a scratch runtime with the app's own bindings. */
    _appRuntimeTeardownProbeForTests(sharedTextureId?: string): { freed: boolean, objectsLeft: number, bytesLeft: number, rootsHeld: number,
        texturesLeft: number, graphsLeft: number, pipelinesLeft: number, actionLogsLeft: number,
        texturesMade: number, graphsMade: number, pipelinesMade: number, actionLogsMade: number };
    /** One microtask checkpoint now (JSRuntime::ExecutePendingJobs): the
     *  jobs already queued run before this returns. */
    _runPendingJobsForTests(): void;
    /** The App::WantsFrame term that holds now ("video", "pipeline", ...),
     *  or null when nothing asks for frames. */
    _frameWantsReasonForTests(): string | null;
    /** The platform's vsync source: vsyncs delivered, (re)binds to the window's
     *  display and starts after a pause, since launch, and the time since the
     *  last vsync (-1 before any). */
    _frameVsyncStatsForTests(): { delivered: number, binds: number, starts: number, watchdog: number, sinceMs: number };
    /** The pen-to-screen line (MAGERIE_PEN_LATENCY, src/core/runtime/PenLatencyStats.h) of
     *  the frames given, each [hasMove (0 or 1), arrival, oldest, os, build, commit,
     *  gpuEnd, shown] in seconds; refreshSec defaults to 1/120. */
    _penLatencyLineForTests(frames: number[][], refreshSec?: number): string;
    /** A texture's 8-bit readback (the bytes readbackTexture returns), hashed
     *  natively: FNV-1a 32-bit, lowercase hex. undefined for no such texture. */
    _textureDigestForTests(textureId: string): { width: number, height: number, digest: string } | undefined;
    /** The runner's texture sweep (#1271). The mark is the next texture id's
     *  number; ids are never reused, so every live texture at or past it was
     *  made since. */
    _textureMarkForTests?(): number | undefined;
    /** Counts the textures made since `mark` that are still alive, and their
     *  bytes; with `release` frees them, whoever still holds their ids. */
    _textureSweepForTests?(mark: number, release?: boolean): { count: number, bytes: number } | undefined;
    /** The streaming speech engine behind magerie.voice until null, with a
     *  decoder and a mic that follow this script (VoiceTestBindings.cpp).
     *  Token times are ms of the audio heard (none while the mic is closed); the
     *  decoder reports one once fed that far.
     *  `parts` are [ms, loudness] of a tone. `opens`: a file of the model's
     *  folder held open while loaded. `modelDir`: any other fails the load.
     *  `overZeros`: a word it makes up in every run of zeros it is given.
     *  A `mic` with `lost` goes away after its parts; the next of the list
     *  opens in its place, within `reopenMs` (200), as it does at each `listen(true)`. */
    _fakeSpeechForTests?(script: {
        tokens?: [text: string, ms: number][]; pauseMs?: number; lateMs?: number; loadMs?: number; unloadMs?: number
        loadError?: string; modelDir?: string; opens?: string; throwAtMs?: number; reopenMs?: number; overZeros?: string
        mic?: FakeSpeechMic | FakeSpeechMic[]
        mics?: { id: string; name: string; isDefault?: boolean; isVirtual?: boolean; muted?: boolean; volume?: number }[]
    } | null): void;
    /** The vsync source silently stops delivering (as one made while the
     *  display slept). false: no hook on this platform. */
    _breakVsyncSourceForTests(): boolean;
    /** Deliver the platform's display-sleep signal (the vsync source stops;
     *  frames run on the timer clock). false: no hook. */
    _simulateDisplaySleepForTests(): boolean;
    /** Deliver the platform's display-wake signal. false: no hook. */
    _simulateDisplayWakeForTests(): boolean;
    /** Hold the reporting vsync watchdog off (false) or back on (true). */
    _vsyncWatchdogForTests(on: boolean): void;
    /** The window's display is asleep, read natively; null when the platform
     *  has no probe. Vsync-only tests skip on true only. */
    _displayAsleepForTests(): boolean | null;
    /** As if the window moved to another screen (the platform rebinds its
     *  vsync source). false: no simulator on this platform. */
    _simulateScreenChangeForTests(): boolean;
    /** Run cb on the main thread through the OS's own main queue (GCD on
     *  the Mac, a posted window message on Windows), posted from a worker
     *  thread. false: the platform registered no post. */
    _postToOSMainQueueForTests(cb: () => void): boolean;
    /** The frame-latency throttle (Windows: the swap chain's waitable), since
     *  launch. The invariant is one successful wait per Present: waits are
     *  successful waits, unpairedWaits the waits begun while an earlier one
     *  still had no Present, presents the swap-chain Presents. All 0 where
     *  the platform has no such throttle (the Mac). */
    _frameSlotStatsForTests(): { waits: number, unpairedWaits: number, presents: number };
    /** Run cb on the main thread through magerie's own MainThreadQueue,
     *  posted from a worker thread delayMs (default 0) from now: the path
     *  async completions take. Landing while the loop is idle, its drain
     *  marks the Windows loop's g_dirty. true once the worker is started.
     *  Short delays only: the worker is detached, so a process that quits
     *  inside the delay gets the post after teardown. */
    _postToMainThreadQueueForTests(cb: () => void, delayMs?: number): boolean;
    /** Whether an element holds the pointer capture (App::IsPointerCaptured).
     *  A test that presses without releasing leaves App::WantsFrame on
     *  ("pointerCapture") for every suite after it. */
    _pointerCapturedForTests(): boolean;

    /** The dev-data rule (runtime/AppDataDir.h) as a pure function: true when a
     *  build with the dev marker `devBuild` and bundle id `bundleId` ("" for
     *  none, as on Windows) keeps its data under `~/.magerie-dev`. */
    _appDataIsDevForTests(devBuild: boolean, bundleId: string): boolean | null;
    /** Bytes this process has written since it started (#1158): macOS logical
     *  writes, Windows' write transfer count; -1 where neither is read. */
    _processBytesWrittenForTests(): number;
    /** CPU time the calling thread has run, in ns (#1107): time spent blocked
     *  (a GPU wait) or preempted does not count. -1 where no thread clock is
     *  read (Windows, os::ThreadCpuTimeNs). */
    _threadCpuTimeNsForTests(): number;
    /** The session log's prune (runtime/SessionLog.h) as a pure function: the
     *  names of `files` to delete before a new run's log opens, so the newest
     *  `keep` runs (the new one included) stay within `maxBytes`. Only
     *  "<digits>.log" names are ever pruned. */
    _sessionLogsToPruneForTests(
        files: { name: string; modified: number; size: number }[],
        keep: number,
        maxBytes: number
    ): string[] | null;
    /** Test audio (src/core/runtime/TestConfig.h): a --test run outside
     *  test.sh's muted tap is silenced and counts each audio start it
     *  silenced. "untapped" forces that case, "tapped" lifts it, "reset"
     *  zeroes the count. "headless" forces a headless Magerie's rule (no
     *  sound output is opened, SoundOutputAllowed), "windowed" lifts it;
     *  outputsOpened counts each one the engine opened. */
    _testAudioForTests(action?: "untapped" | "tapped" | "reset" | "headless" | "windowed"): { silenced: boolean; silencedStarts: number; soundOutput: boolean; outputsOpened: number };
    /** The volume rule (src/core/fs/Volume.h) as pure functions: the Mac's
     *  statfs rule, and the Windows rule's UNC test, drive root and
     *  GetDriveTypeW mapping. null on bad arguments. */
    _volumeRuleForTests(rule: "mount", mntLocal: boolean, fsTypeName: string): "local" | "network" | "unknown" | null;
    _volumeRuleForTests(rule: "unc", path: string): boolean | null;
    _volumeRuleForTests(rule: "driveRoot", path: string): string | null;
    _volumeRuleForTests(rule: "driveType", driveType: number): "local" | "network" | "unknown" | null;
    /** #693 L1: the agent server's request-head parser (bytes before the
     *  blank line), no socket. null = rejected, which the server answers 400. */
    _parseHTTPHeadForTests(head: string): { method: string; path: string; host: string; origin: string; authorization: string; contentLength: number | null } | null;
    /** clipboard/ImageSourceURL.h. cfHtml: the Windows path (its SourceURL, else base). */
    _clipboardImageSourceURLForTests(input: { html?: string; base?: string; cfHtml?: string }): string;
    /** src/core/clipboard/CfHtml.h: the "HTML Format" payload Windows writes for
     *  `build`, and what Windows reads from a `parse` payload. */
    _clipboardCfHtmlForTests(input: { build: string }): string;
    _clipboardCfHtmlForTests(input: { parse: string }): { html: string; document: string; sourceUrl: string };
    /** #520: which of these raw clipboard images the Windows reader pastes
     *  (a GIF before a PNG before a WebP, judged by the bytes), -1 for none.
     *  src/core/clipboard/RawImage.h. */
    _clipboardRawImageForTests(candidates: ArrayBuffer[]): number;
    /** #1090: another app's copy on the process-local clipboard (test mode
     *  only; false otherwise). Replaces the whole clipboard. */
    _setClipboardForTests(contents: { text?: string; html?: string; tsv?: string; urls?: string[]; filePaths?: string[]; types?: string[] }): boolean;
    /** #819: the core JSON reader (src/core/json/Json.h) over raw bytes. The
     *  value is what JSON.parse would build; a rejection carries the byte
     *  offset where the input stops being JSON. Null for a non-ArrayBuffer. */
    _jsonParseForTests(bytes: ArrayBuffer): { ok: true; value: unknown } | { ok: false; offset: number; message: string } | null;
    /** #819: json::ParseObjectMembers over raw bytes (what Settings loads its
     *  file with): each top-level member's key and its value's exact source
     *  text, in order, or the byte where the input stops being JSON. */
    _jsonObjectMembersForTests(bytes: ArrayBuffer): { ok: true; members: [string, string][] } | { ok: false; offset: number; message: string } | null;
    /** #693 L3: open `count` idle TCP connections to 127.0.0.1:port (they
     *  send nothing) and hold them until _closeIdleSocketsForTests(). Returns
     *  how many connected. */
    _openIdleSocketsForTests(port: number, count: number): number;
    _closeIdleSocketsForTests(): void;
    /** #709: deliver one native window message (Win32 msg / wParam / lParam)
     *  through the platform's real window procedure, synchronously. Unlike
     *  injectKey this exercises the OS-message -> key-event mapping. The Mac
     *  answers only its own tablet-event messages (#899, MetalView.mm) and
     *  false for every other one, Win32's probe (message 0) included. */
    _sendNativeMessageForTests(msg: number, wParam: number, lParam: number): boolean;
    /** The OS key path (docs/testing-api.md): one key built as the OS builds
     *  it from `code` (a KeyboardEvent.code), its characters from the layout
     *  (on the Mac under --test, U.S. or the one _setOSKeyLayoutForTests
     *  names, never the input source selected at the Mac: #1112), and routed by the platform itself (the Mac's menu and
     *  keyDown:, the Win32 window procedure). type "press" (default) is down
     *  then up. False if the platform could not build or send it.
     *  `deferred`: post it to the OS's main queue and return at once (true =
     *  posted), so it runs with no JS on the stack; the dev UI's `ui oskey`
     *  always does (#1067: Cmd+Q's prompt waited on the pass that sent it). */
    _sendOSKeyForTests(code: string, modifiers?: number, type?: "press" | "down" | "up", deferred?: boolean): boolean;
    /** #1112, Mac: the keyboard layout _sendOSKeyForTests types on, by input
     *  source id (`"com.apple.keylayout.PinyinKeyboard"`); null restores
     *  the test host's U.S. False for an id with no layout, and on Windows,
     *  whose key path translates in the app with the window's own layout. */
    _setOSKeyLayoutForTests(layoutId: string | null): boolean;
    /** What switching apps away (false) and back (true) sends, app and
     *  window, through the platform's own handlers. `modifiers` (Modifier
     *  bits, default none) are what the OS reports held as the window comes
     *  back: a test host never reads the real keyboard there (#1097). */
    _sendOSFocusForTests(focused: boolean, modifiers?: number): boolean;
    /** TEST ONLY (#901), Windows only: hold the file open with share mode 0,
     *  so other opens fail with a sharing violation while size and mtime stay
     *  put (a same-key transient read failure), until _unlockFileForTests. */
    _lockFileForTests?(path: string): boolean;
    _unlockFileForTests?(path: string): boolean;
    /** TEST ONLY (#911): the OS cursor the window would show now, as its
     *  WM_SETCURSOR resolves it ("custom", "none", or a style such as
     *  "arrow" / "crosshair"), the custom bitmap's device px, and the
     *  process's GDI / USER object counts (-1 on the Mac, whose probe names
     *  the cursor its rect registers, #912). App's side, on every platform:
     *  the override set, the hover-path style last applied, and whether a
     *  custom cursor is set. `current`: Windows, the cursor the thread has now
     *  (GetCursor), named like `cursor`; "" on the Mac. */
    _cursorStateForTests?(): { cursor: string; width: number; height: number; gdiObjects: number; userObjects: number; override: string; hoverStyle: string; hasCustom: boolean; current: string; at?: { x: number; y: number } } | undefined;

    // Force a synchronous JS GC pass (deterministic finalizer triggering).
    // Native elements are not GC'd: unmount drops the binding's ref (#287).
    runGC(): void;

    // Heap blocks the JS runtime has allocated since startup, cumulative:
    // frees never lower it. The difference across a call is how many
    // allocations that call made (#684). Deterministic under load.
    jsAllocationCount(): number;

    // What the QuickJS heap holds now (#922 M7): the bytes and blocks of
    // every live allocation, ArrayBuffer storage included. runGC() first.
    jsMemoryUsage(): { mallocSize: number; mallocCount: number };

    // Hit test at screen coordinates, returns testID of deepest element or null
    hitTestAt(x: number, y: number): string | null;

    // Named testIDs along the root→deepest hit chain, outermost first
    // (use when the deepest element is unnamed and hitTestAt returns null)
    hitTestPath(x: number, y: number): string[];

    // Where a gesture on the element lands, without pressing; null: no such
    // element. Offsets from the rect origin, as injectClickOnElement's.
    pressReceipt(testId: string, options?: { offsetX?: number; offsetY?: number }): PressReceipt | null;

    // What is drawn at a window point, back to front, pointer events ignored;
    // an unnamed element as "<named ancestor> > <type>".
    paintedElementsAt(x: number, y: number): string[];

    // Of a perSide x perSide grid (default 3) over the element's on-window rect,
    // the points that change when it is not drawn. Renders twice, by opacity, so
    // layout holds still. null: no element; samples 0: no point on screen.
    paintedFraction(testId: string, perSide?: number): { samples: number; inked: number; unreadable: number } | null;

    // Visual Inspection (for debugging and validation)

    // Capture a screenshot to a file
    // Returns true on success, false if no drawable is available
    captureScreenshot(path: string): boolean;

    // Read pixel color at screen coordinates
    // Returns { r, g, b, a } or null if no drawable is available
    readPixel(x: number, y: number): { r: number; g: number; b: number; a: number } | null;
    /** readPixel at a PHYSICAL framebuffer pixel (getDevicePixelRatio() per
     *  logical point). readPixel's whole logical points see one device pixel
     *  in four on a 2x display: use this to resolve sub-point offsets. */
    readDevicePixel(px: number, py: number): { r: number; g: number; b: number; a: number } | null;
    /** A DEVICE-pixel region of the same frame, RGBA rows, in one call. null
     *  before any frame is read back (forceRender); throws a RangeError
     *  naming the frame's size when the region leaves it. */
    readScreenRegion(px: number, py: number, pw: number, ph: number): { width: number; height: number; data: Uint8Array } | null;
    /** The window as the OS composites it, the platform's own frame and
     *  titlebar drawing included (captureScreenshot / readPixel see only the
     *  app's framebuffer): a PNG of it. false when the capture fails. */
    captureWindow(path: string): boolean;
    /** One DEVICE pixel of that composited window, (0, 0) its top-left, and
     *  the capture's size in device pixels. null when the point is outside
     *  the window; `unavailable`
     *  when the window server is not drawing (a locked screen, a sleeping
     *  display), where every capture would come back empty. */
    readWindowPixel(px: number, py: number): { r: number; g: number; b: number; a: number; width: number; height: number } | { unavailable: string } | null;
    /** How much of that composited window shows what is behind it: pixels
     *  with alpha below 255 where the window's shape is solid (all but outside
     *  the rounded corners' arcs; the radius is read from the capture), in
     *  device pixels. `unavailable` when the window server is not drawing or
     *  the window is not wholly on a display. `opaque`: what the OS is told
     *  of the window, known either way. A Windows window is opaque
     *  (unlayered), so 0 there. */
    windowCoverage(): { width: number; height: number; cornerRadius: number; unpainted: number; firstX: number; firstY: number; opaque: boolean } | { unavailable: string; opaque: boolean } | null;
    /** The test window's place on the desktop, after showing (true) or hiding
     *  (false) it; no argument only reads. Windows keeps a test run's window
     *  hidden from the compositor unless a test needs it seen
     *  (needsVisibleWindow in js/tests/framework). orced: the run chose it
     *  (MAGERIE_TEST_WINDOW). null on a platform without it (the Mac). */
    // activations: times something activated the test window (a WebView2 press
    // does), whether or not Windows let it become the foreground window;
    // foregroundTakes: times it did, so it had the keyboard of whoever is at the
    // machine (handed back at once while hidden); foreground: it is the
    // foreground window now; noActivate: nothing activates it, so Windows never
    // brings it forward (#1432); taskbar: it has a taskbar button.
    _testWindowForTests(show?: boolean): { hidden: boolean; forced: boolean; shows: number; shownMs: number; activations: number; foregroundTakes: number; foreground: boolean; noActivate: boolean; taskbar: boolean } | null;
    /** Where a foreground the hidden test window took would go back now:
     *  "tracked" (the last foreground window of another process), "z-order"
     *  (the topmost window another process shows, once that one is gone),
     *  "shell" (the desktop's window) or "none"; pid is its process. track
     *  first changes what is tracked, restored after: "gone" tracks a real
     *  window and closes it, "shell" tracks the desktop's window.
     *  "siblings" starts two other processes, each with a shown, cloaked
     *  window (a sibling shard's hidden test window), tracks the desktop's
     *  window and has theirs come to the foreground in turn; "sibling-tracked"
     *  tracks one of theirs outright. Those two add the helpers' pids and
     *  whether each window was shown and cloaked. null on a platform without
     *  the hand-back (the Mac). */
    _foregroundHandBackForTests(track?: "gone" | "shell" | "siblings" | "sibling-tracked"): {
        source: "tracked" | "z-order" | "shell" | "none"
        pid: number
        siblings?: number[]
        siblingsCloaked?: boolean
    } | null;

    // Glyph-atlas introspection (#561 P0). Returns null on engines without an
    // atlas (DirectWrite today) - platform-gate tests on the null.
    debugGlyphAtlas(): { glyphCount: number; pageCount: number; evictionCount: number } | null;

    // Shaped-line cache introspection (#1116): hits = draws served from the
    // cache, shaped = draws that shaped a line (CoreText) or built a layout
    // (DirectWrite, #1321). `clear` empties the cache first. null on an
    // engine without one.
    debugTextLineCache(clear?: boolean): { hits: number; shaped: number; entries: number; bytes: number; budgetBytes: number } | null;

    // The cache of text rasterized into textures of its own (CoreText: wrapped
    // or several colours). drawn = rasterized, ever. null on an engine
    // without one (DirectWrite).
    debugTextTextureCache(): { drawn: number; entries: number; bytes: number; budgetBytes: number } | null;

    // Test-only: rebuild the glyph atlas with a small page size / page cap so
    // eviction is reachable in-suite. Clears all cached glyphs. Returns false
    // on engines without an atlas.
    debugConfigureGlyphAtlas(pageSize: number, maxPages: number): boolean;

    // TestID Registry Debugging Tools

    // Get all registered testIDs (both in-tree and orphaned)
    getRegisteredTestIds(): string[];

    // Check if an element with the given testID is actually in the element tree
    // (i.e., has a path to a root element - not an orphaned reference)
    isTestIdInTree(testId: string): boolean;

    // Debug function: returns comprehensive registry state
    // - registered: All testIDs in the registry
    // - inTree: testIDs whose elements are connected to a root
    // - orphaned: testIDs whose elements are disconnected from tree
    debugTestIdRegistry(): {
      registered: string[];
      inTree: string[];
      orphaned: string[];
    };

    // Frame Debugger APIs

    // Get render stats from the last completed frame
    getRenderStats(): {
      drawCalls: number;
      drawCallsRegular: number;
      drawCallsSDF: number;
      drawCallsGradient: number;
      drawCallsTextured: number;
      totalVertices: number;
      totalIndices: number;
      verticesRegular: number;
      verticesSDF: number;
      verticesGradient: number;
      verticesTextured: number;
      primitiveCount: number;
      clipOperations: number;
      maxClipDepth: number;
      layoutTimeUs: number;
      renderTimeUs: number;
      fps: number;
    } | null;

    /** The last frame's timing, us: layout, render (BeginFrame to EndFrame, so
     *  a wait for a drawable and a test's readback are in it) and walk (the
     *  elements' draw alone, what the scene itself costs). */
    getFrameTiming(): { layoutUs: number; renderUs: number; walkUs: number } | null;
    /** A paint change no element names (#1116): every retained layer draws
     *  its subtree on the next frame instead of its kept picture. */
    invalidateRetainedLayers(): void
    /** Activity probe (#760): cumulative timer and requestAnimationFrame
     *  callbacks run, frames rendered (the stale-frame check's own comparison
     *  renders not counted) and stale frames the check found since
     *  launch, plus the timers waiting to fire. Read twice over an idle
     *  window: an idle board adds nothing. */
    getActivityCounters(): {
        timerFires: number
        frameCallbackFires: number
        framesRendered: number
        /** Updates that served an agent request: each marks the frame
         *  dirty, so each may draw one frame (the probe's own reads too). */
        agentRequestUpdates: number
        /** Root layout (Yoga) passes. */
        layoutPasses: number
        /** Elements the layout passes visited to place them (#793): a pass
         *  skips a subtree with no new layout, so an idle pass visits ~1. */
        layoutRectsVisited: number
        /** Yoga nodes the pixel-grid rounding rounded (#793): it skips a
         *  subtree the flex pass left alone, so a small change rounds few. */
        layoutNodesRounded: number
        staleFramesFound: number
        /** Frames the stale-frame check compared (each a verdict). */
        staleChecksRun: number
        /** Retained layers (#1116), summed since launch: frames a picture
         *  stood in for its subtree, frames the subtree drew, pictures kept;
         *  the bytes the renderer holds for pictures now; and the retain
         *  check's frames compared and those that differed
         *  (MAGERIE_RETAIN_CHECK). */
        retainSnapshotDraws: number
        retainFullDraws: number
        retainCaptures: number
        retainBytes: number
        retainChecksRun: number
        retainMismatches: number
        /** Frames a mark had reached a retained subtree (a change under it, a
         *  paint change no element names such as a window or screen change or
         *  a texture joining or leaving the registry, a move): each drew it in
         *  full. */
        retainMarks: number
        pendingTimers: Array<{ id: number; interval: boolean; delayMs: number; dueInMs: number; name: string }>
        /** The async lanes (#961), counts monotonic: submitted, ran on a
         *  worker, completed on main (a cancelled task counts as both); and
         *  now: queued, running, awaiting main, the oldest running task. */
        lanes: Record<"task" | "eval" | "history", {
            submitted: number
            ran: number
            completed: number
            queued: number
            running: number
            awaitingMain: number
            oldestRunningLabel: string | null
            oldestRunningMs: number
        }>
        /** Every pipeline's scheduler and parked executors, summed (#961).
         *  A park ends settled or superseded. */
        pipeline: {
            epochsStarted: number
            slicesRun: number
            asyncParked: number
            asyncSettled: number
            asyncSuperseded: number
            /** Parks a dragged node's newer dispatch waited for instead of
             *  superseding (PipelineWaves::HoldsRun); each still settles. */
            asyncHeld: number
            /** Nodes run on main after an async settle, no drag on (#1314). */
            releaseHops: number
        }
    } | null;
    /** Stale-frame check (#760 phase 0): from now on read back every
     *  rendered frame, so checkStaleFrame() has the frame on screen. */
    setStaleFrameCheck(on: boolean): boolean;
    /** From the next frame on, render exact (single-sample on the Mac; D2D
     *  always is), as the stale check does, without the check's read-backs.
     *  For a test that compares pixels across two renders of one scene: the
     *  Mac's 4x MSAA flips an edge sample on identical input now and then,
     *  far more often under shader validation (#1171). */
    setExactRenderingForTests(on: boolean): boolean;
    /** Samples a pixel in the last frame drawn, as the renderer drew it: 1
     *  when exact, 4 on the Mac otherwise. D2D is always 1. */
    _frameSampleCountForTests(): number | null;
    /** Holds each off-main slice `ms` after a pending executor returns (#980);
     *  0 stops. Returns the slices held so far. */
    _pipelineParkDelayForTests(ms: number): number;

    // The agent activity hold (src/core/power/UserActivity.h): every agent
    // server request keeps the OS from throttling the app until 30 s after
    // the last one. Moves the hold's clock forward by advanceMs (0 resets
    // it), runs its Tick, and returns its state; msLeft is -1 with no hold,
    // deadlineMs (real ms until the loop must wake for it) -1 with none.
    _userActivityForTests(advanceMs?: number): { held: boolean; begins: number; ends: number; msLeft: number; deadlineMs: number };
    // The long-job hold (src/core/power/LongJob.h, #941): an export or a
    // Render keeps the machine out of idle sleep for its duration. Runs its
    // Tick and returns its state: held is the platform hold, jobs the holds
    // taken and not released.
    _longJobHoldForTests(): { held: boolean; jobs: number; begins: number; ends: number };
    /** Compare the frame on screen with the scene redrawn as it is now (no
     *  Update). stale: the scene changed and nothing marked the frame dirty.
     *  pending: the frame is dirty, so the next frame redraws anyway.
     *  baseline false: no frame read back since the check went on. Sizes and
     *  the box are physical pixels. With { boxPixels: true }, a stale frame
     *  also returns boxPixels: the difference's pixels in both frames, the
     *  box's top-left corner at most 32 px a side, RGBA8 rows (#760).
     *  resident: with no frame drawn since the last check, the frame on
     *  screen is that check's redraw read back again and must match it byte
     *  for byte; changedPixels > 0 means the pixels changed while nothing
     *  wrote them, which drawing code cannot do (the GPU or its driver, #760).
     *  checked is false when a frame was drawn in between or no redraw is
     *  kept. */
    checkStaleFrame(opts?: { boxPixels?: boolean }): {
        enabled: boolean
        baseline: boolean
        pending: boolean
        stale: boolean
        diffPixels: number
        maxDelta: number
        box: { minX: number; minY: number; maxX: number; maxY: number }
        width: number
        height: number
        /** Only with { boxPixels: true } on a stale frame. shown: the frame
         *  on screen; redraw: the same scene drawn again. */
        boxPixels?: { x: number; y: number; width: number; height: number; shown: Uint8Array; redraw: Uint8Array }
        resident: {
            checked: boolean
            changedPixels: number
            maxDelta: number
            box: { minX: number; minY: number; maxX: number; maxY: number }
        }
    } | null;
    /** TEST ONLY: flip red bit 3 of one pixel (physical x, y) of the redraw
     *  the last check kept, as the Windows box's card does to a frame at
     *  rest, so the next check reports a resident change there. False when
     *  no redraw is kept or the point is outside it. */
    _plantResidentChangeForTests(x: number, y: number): boolean;
    /** TEST ONLY: clear a texture past TextureRegistry, so the write marks no
     *  frame (#932): the stale-frame check's planted stale case. False on an
     *  unknown id. */
    _clearTextureUnmarkedForTests(textureId: string, r: number, g: number, b: number, a: number): boolean;

    // Snapshot the entire element tree as a nested object
    snapshotElementTree(options?: { depth?: number; testIdOnly?: boolean; colors?: boolean }): ElementSnapshot | null;
  }
}

export {}
