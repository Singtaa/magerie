# Scripting

JavaScript runtime integration using QuickJS.

## Files

### `JSRuntime.h` / `JSRuntime.cpp`
C++ wrapper for QuickJS runtime and context.

**Key Methods**:
- `Initialize()` / `Shutdown()` - Lifecycle management
- `Evaluate(code, filename)` - Execute JavaScript code
- `EvaluateFile(path)` - Execute JavaScript file
- `NewFunction(name, callback)` - Create JS function backed by C++ callback
- `SetGlobal(name, value)` - Register global variables
- `EvaluateBinary(bytecode)` - Run a `magerie-bundlec` QuickJS bytecode payload
- `ExecutePendingJobs()` - Process promise queue
- `TickTimers()` / `ScheduleTimer()` / `RequestAnimationFrame()` / `FireFrameCallbacks()` - Native `setTimeout` / rAF backing. `BeginPass()` moves the JS clock without firing anything: `App::Update` and `App::Service` call it at the top of the pass (before `FireFrameCallbacks`, agent requests and task completions), so a rAF timestamp is the time of the pass the callback runs in (it carried the previous pass's time before, and the first frame after an idle pause the pre-pause time; pinned by `js/tests/raf-timestamp.test.tsx`). A timer's delay counts from its call, less one frame: one made later in a pass than a frame (the last pass's length, kept within 1/60..1/30 s) is owed the wall time past that frame, which the next top adds to the clock. Within the frame it counts from the top, as before, so a frame-rate `setTimeout` chain re-armed a few ms into a pass is still due at the next top; it may fire up to one frame early, never more (#1259, `js/tests/timer-clock-from-call.test.tsx`). A timer keeps two due times: in the pass it was made in, the clock plus its delay; from the next top, that plus what it was owed (`PlaceTimerDue` / `TimerIsDue`). One sum with the owed time on both sides of the comparison lost an ulp in about 1 in 100, and a timer missed the `advanceTime` of its delay (#1304)
- `SetTimerClockMs()` / `ClearTimerClock()` - run the timer queue on a host clock (#708, `magerie.setTimerClockMs`, test-only): the demo recorder's take advances it per frame and real time moves none of it. `ScheduleRealTimer()` / `TickRealTimers()` - the one wall-time list, read from the wall clock at the call and at the check (`magerie.setRealTimeout`, test-only) for a host that froze that clock: the recorder's pacing and the runner's per-test budget
- `SetAppContext()` / `GetAppContext(ctx)` - Per-App context for multi-window binding state
- `SetServices()` / `Services(ctx)` - the App services bindings read (`bindings/BindingServices.h`: the texture, canvas, graph, action-log, session, pipeline and executor registries, the lasso state, the task queue and eval lane, the animation controller and shared values, the terminal and video engines, the renderer and text engine, and a per-App render-dirty hook), in place of `App.h` (#926 A6). App owns the struct and keeps it current: a field is null once Shutdown releases that service (`App::Release`), and Shutdown checks it is empty at its end
- `CreateState<T>()` / `FindState<T>(ctx)` / `DestroyStates()` - binding state the runtime owns (#926 A6): one `T` per runtime, named by its `static constexpr const char* kName`. `bindings/BindingStates.cpp` creates them; `DestroyStates()` destroys them in reverse creation order while the context is alive (App's teardown, and `Shutdown`); `FindState` is null before and after. `From(ctx)` is the runtime that owns a context (its context opaque). The order is pinned by `js/tests/binding-state-teardown.test.tsx`
- `MAGERIE_TIMER_LATE_LOG=1` (env, read in `Initialize()`): once a second, a `[timer-late]` stderr line with how many main-list timers were made, how many past one frame of their pass, and how late the latest was, plus the latest a pass's `TickTimers` began. It shows whether a timer rate turns on the frame rule (#1259)
- `MAGERIE_JS_PROFILE=<path>` (env, read in `Initialize()`): a JS sampling profiler on QuickJS's interrupt handler, writing folded stacks to `<path>` every 2 s (#793; [docs/debugging.md](../../../docs/debugging.md#where-js-time-goes-793))
- `GetAllocationCount()` - Cumulative heap blocks QuickJS has allocated (#684). The runtime is created with `JS_NewRuntime2` and a counting copy of QuickJS's default allocator, one increment per new block; tests read it through the test-only `magerie.jsAllocationCount()`

### `JSBoundary.h` / `JSBoundary.cpp`
The JS -> C++ boundary (#829): `NewGuardedCFunction` / `NewGuardedCFunctionData` are the ONLY way to create a native function JS can call (`JSRuntime::NewFunction` is guarded the same way in its trampoline). A C++ exception under a binding becomes a JS `InternalError` at the call site (`<name>: <what()>`; `std::bad_alloc` is QuickJS's `out of memory`; anything else `<name>: native exception`) plus a `[js-boundary]` stderr line, instead of unwinding through QuickJS. `scripts/check-js-boundary.mjs` fails on a raw `JS_NewCFunction*` elsewhere, and on a QuickJS GC or interrupt callback (`JSClassDef` finalizer / mark, interrupt handler) not declared `noexcept`.

### `JSCallSafe.h` / `JSCallSafe.cpp`
`magerie::SafeJSCall` - the ONLY way to invoke a stored JS callback from C++ (reentrancy-safe `JS_Call` wrapper; single source of truth, never redeclare locally). It takes and logs a throw itself (#1096): `[js] <what> threw: <message>` and the stack, with `what` the name each call site passes, so no call leaves an exception pending; a caller that needs the failure passes a `JSCallFailure`. `SafeJSCallPropagating` leaves it pending, only for a binding that returns `JS_EXCEPTION` straight to its own JS caller (the stroke coordinator and router), with a `// Propagating:` line naming who receives it. `scripts/check-js-boundary.mjs` gates both.

### `HeldCallback.h` / `HeldCallback.cpp`
A JS function native work calls later on the main thread: a TaskQueue completion, an engine progress or done, a provider an engine keeps (#828). `HoldJSCallback(ctx, dupedFn, "what")` returns a `shared_ptr<HeldCallback>`; the lambda captures that, never the raw `JSContext*`. The callback reads `Context()` first and returns when it is null, `Call`s through `SafeJSCall`, and `Release`s a one-shot function. The runtime's `HeldCallbackState` frees every function still held when it is torn down (a JS reload tears the runtime down while work is in flight, and a raw context would run the old app's JS in it), so a late completion calls nothing and nothing is leaked past the runtime. Dropping the pointer frees nothing, so an engine thread may discard a callback. Pinned by `js/tests/binding-state-teardown.test.tsx` (a scratch runtime with the real GPU bindings torn down under an async decode). HTTPBindings keeps its own registry of the same shape.

### `JSCallbackHandler.h`
RAII owner for a dup'd JS callback stored on per-App binding state (`Set` / `Clear` / `Valid`). Use it instead of capturing a `JSValue` in a lambda, which leaks a ref per re-registration and can dereference freed memory when the slot is replaced mid-call.

### `JSValue.h`
RAII wrapper for QuickJS values with automatic reference counting.

**Features**:
- Move semantics (no copying)
- Type checking (`IsObject()`, `IsFunction()`, etc.)
- Value conversion (`ToString()`, `ToNumber()`, etc.)
- Property access (`GetProperty()`, `SetProperty()`)

### `ScriptLoader.h` / `ScriptLoader.cpp`
Flexible bundle loading for different build configurations.

**Modes**:
- **Debug**: Load from file (`js/dist/bundle.js`) for hot-reload
- **Release**: Load from app bundle Resources. Plain `bundle.js` is
  preferred when present (local builds carry both, and run.sh/run.ps1
  refresh only the `.js`, so source-first can never run stale bytecode);
  shipped payloads contain only `bundle.bin` (QuickJS bytecode compiled
  by `magerie-bundlec`: see `src/tools/bundlec/README.md`), which the
  loader feeds to `JSRuntime::EvaluateBinary`. `LastLoadWasBytecode()`
  tells the caller which one loaded.
- **Custom**: `SetScriptPath()` for modding support. A path ending in
  `.bin` is treated as bytecode (`--test=<path>.bin` runs the test suite
  from bytecode: the verification path for the shipped format)

## Subdirectories

### `quickjs/`
Vendored QuickJS-ng v0.11.0 (actively maintained fork); its README is upstream text.

### `bindings/`
Native C++ bindings exposed to JavaScript.

## Usage

```cpp
JSRuntime runtime;
runtime.Initialize();

// Register native functions
runtime.SetGlobal("myFunc", runtime.NewFunction("myFunc", [](JSContext* ctx, int argc, JSValue* argv) {
    // Handle call from JS
    return JSValue(ctx, JS_UNDEFINED);
}));

// Execute script
runtime.Evaluate("myFunc();", "test.js");

runtime.Shutdown();
```
