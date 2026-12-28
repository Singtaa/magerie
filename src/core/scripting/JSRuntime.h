#pragma once

extern "C" {
#include "quickjs.h"
}
#include "scripting/JSValue.h"
#include <string>
#include <functional>
#include <unordered_map>
#include <vector>
#include <chrono>
#include <utility>

namespace magerie {

struct BindingServices;

// Pending timer info
struct PendingTimer {
    uint32_t id;
    ::JSValue callback;
    double triggerTime;  // Time when timer should fire (in seconds since start)
    // Under a host timer clock (#708): when it fires, in whole microseconds of
    // that clock since it was installed. Unused otherwise.
    int64_t triggerUs = 0;
    // The main list off a host clock (#1259): the pass the timer was made in,
    // and its due time on that pass's clock. The pass clock reads its top's
    // time until the next top adds the whole pass, so in its own pass a timer
    // is due at the clock plus its delay, and from the next top at
    // triggerTime, which adds what it was owed: the delay counts from the
    // call. Two due times, not one plus what is owed: "clock + delay" against
    // "(clock + owed) + delay - owed" in doubles lost one ulp in about 1 in 100
    // and the timer missed its advanceTime (#1304). See TimerIsDue.
    uint64_t madeInPass = 0;
    double passDueTime = 0.0;
    bool isInterval;
    double intervalMs;
};

// Place a main-list timer made when the pass clock reads `clockSec`, due
// `inSec` from its call and owed `owedSec` past its pass's first frame (#1259).
void PlaceTimerDue(PendingTimer& t, double clockSec, double inSec, double owedSec);
// Whether it is due when the clock reads `now`, judged in the pass it was
// made in (`inItsPass`) or a later one. Pure, so a test can hand it the exact
// doubles that once lost an ulp (magerie._timerDueForTests, #1304).
bool TimerIsDue(const PendingTimer& t, double now, bool inItsPass);

// A pending timer as the activity probe reports it (#760): which timer, how
// often, how long until it fires, and the callback's function name ("" when
// anonymous).
struct PendingTimerInfo {
    uint32_t id;
    bool isInterval;
    double intervalMs;
    double dueInMs;
    std::string name;
};

// Pending frame callback (requestAnimationFrame)
struct PendingFrameCallback {
    uint32_t id;
    ::JSValue callback;
};

class JSRuntime {
    ::JSRuntime* _runtime = nullptr;
    JSContext* _ctx = nullptr;

    // Store C++ callbacks that JS can call
    std::unordered_map<uint32_t, std::function<JSValue(JSContext*, int, ::JSValue*)>> _callbacks;
    uint32_t _nextCallbackId = 1;
    std::unordered_map<uint32_t, std::string> _callbackNames;   // NewFunction's name, for #829's error messages

    // Timer support
    std::vector<PendingTimer> _pendingTimers;
    uint32_t _nextTimerId = 1;
    std::chrono::high_resolution_clock::time_point _startTime;
    double _currentTime = 0.0;  // Seconds since start
    // The pass clock's top (BeginPass): which pass, when it began, and
    // whether its delta was wall time (not a headless export's step).
    uint64_t _passSerial = 0;
    std::chrono::steady_clock::time_point _passBegan;
    bool _passOnWall = false;
    // Wall seconds from the previous pass's top to this one's: how long a
    // frame runs now. A timer made in this pass is forgiven up to that much
    // of it (PlaceOnPassClock).
    double _lastPassSec = 0.0;
    // MAGERIE_TIMER_LATE_LOG (env, read in Initialize): once a second, how
    // late in its pass each main-list timer was made and TickTimers began.
    struct LateLog {
        int made = 0, madePastFrame = 0, ticks = 0;
        double maxMadeSec = 0.0, maxTickSec = 0.0;
        std::chrono::steady_clock::time_point since = std::chrono::steady_clock::now();
    };
    bool _lateLogOn = false;
    LateLog _lateLog;
    void FlushLateLog();

    // Host timer clock (#708). While installed, the timers above advance ONLY
    // by what the host pushes (SetTimerClockMs); real time and advanceTime
    // move them by nothing. See SetTimerClockMs.
    //
    // The host clock is kept in INTEGER MICROSECONDS since its first push, and
    // so are the due times of the timers on it, never as a double offset from
    // the runtime's absolute clock. A take pushes frame times, and a delay that
    // is a whole number of frames (50 ms is 3 at 60 fps, 200 ms is 12) comes
    // due exactly at a push. In seconds-since-start doubles, the due time and
    // the pushed time were sums of different doubles offset by an absolute
    // clock that differs per take, so "due" fell on either side of zero: a
    // poll fired on frame 12 in one take and frame 13 in the next
    // (video-take-status, marching-ants-take-clock). Each push and each delay
    // rounds to the microsecond from the same inputs every take, so equal is
    // equal.
    bool _timerClockInstalled = false;
    double _timerClockOriginMs = 0.0;   // the first push
    int64_t _timerClockUs = 0;          // the newest push, us since the first
    double _timerClockBaseSec = 0.0;    // _currentTime at the first push

    // Real-time timers (#708): magerie.setRealTimeout. Their own list on the
    // wall clock, read when a timer is made and when it is checked, so a host
    // that has frozen the clock above can still wait for real time to pass.
    std::vector<PendingTimer> _realTimers;
    std::chrono::steady_clock::time_point _realEpoch = std::chrono::steady_clock::now();
    double RealNow() const {
        return std::chrono::duration<double>(std::chrono::steady_clock::now() - _realEpoch).count();
    }

    // Wall seconds this pass has run, or 0 when its delta was not wall time.
    double LateNow() const {
        return _passOnWall
            ? std::chrono::duration<double>(std::chrono::steady_clock::now() - _passBegan).count()
            : 0.0;
    }
    // A main-list timer's due time on the clock of the pass running now.
    double DueOf(const PendingTimer& t) const { return t.madeInPass == _passSerial ? t.passDueTime : t.triggerTime; }
    // Set a main-list timer due `inSec` from now.
    void PlaceOnPassClock(PendingTimer& t, double inSec);

    // Fire every timer in `list` that is due, rescheduling intervals: by
    // `triggerUs` against the host clock when `onHostClock`, else by
    // its due time on the pass clock against `now` (TimerIsDue). The real-
    // time list is never in a pass: its triggerTime against the wall.
    bool FireDueTimers(std::vector<PendingTimer>& list, double now, bool onHostClock);
    static int64_t DelayUs(double ms);

    // Cumulative count of heap blocks QuickJS has asked for since the runtime
    // was created (#684). Never decremented: frees do not undo it, so the
    // difference across a call is how many allocations that call made, short-
    // lived ones included. That is the one thing a live count (QuickJS's own
    // malloc_count) cannot see. Plain integer: a QuickJS runtime is single-
    // threaded, and this is only ever touched from inside its allocator.
    uint64_t _allocationCount = 0;

    // Frame callback support (requestAnimationFrame)
    std::vector<PendingFrameCallback> _frameCallbacks;
    uint32_t _nextFrameCallbackId = 1;

    // Cumulative callback counts (#760): every timer and requestAnimationFrame
    // callback that ran. An idle board should add nothing to either; each one
    // that runs makes App::Update mark the whole frame render-dirty.
    uint64_t _timerFireCount = 0;
    uint64_t _frameCallbackFireCount = 0;

public:
    JSRuntime();
    ~JSRuntime();

    // Non-copyable
    JSRuntime(const JSRuntime&) = delete;
    JSRuntime& operator=(const JSRuntime&) = delete;

    void Initialize();
    void Shutdown();

    // What the last runtime teardown left in the QuickJS heap (#1092), for
    // tests: whether the runtime was freed, and the objects and bytes still
    // held once the context had gone, and how many of those native code
    // holds from outside the heap (the [js-teardown] report names them).
    struct TeardownReport {
        bool freed = false;
        int64_t objectsLeft = -1;
        int64_t bytesLeft = -1;
        int rootsHeld = 0;
    };
    static TeardownReport LastTeardownForTests();

    JSContext* GetContext() const { return _ctx; }

    // Evaluate JavaScript code
    JSValue Evaluate(const std::string& code, const std::string& filename = "<eval>");
    JSValue EvaluateFile(const std::string& path);

    // Evaluate serialized QuickJS bytecode (produced by magerie-bundlec
    // from the same vendored engine; see src/tools/bundlec/README.md)
    JSValue EvaluateBinary(const std::string& bytecode);

    // Global object access
    JSValue GetGlobal();
    void SetGlobal(const std::string& name, JSValue value);

    // Create values
    JSValue NewObject();
    JSValue NewArray();
    JSValue NewString(const std::string& str);
    JSValue NewNumber(double num);
    JSValue NewBool(bool val);
    JSValue NewInt32(int32_t val);
    JSValue Undefined();
    JSValue Null();

    // Create a JS function that calls a C++ callback
    JSValue NewFunction(const std::string& name,
                        std::function<JSValue(JSContext*, int, ::JSValue*)> callback);

    // Exception handling
    bool HasException() const;
    std::string GetExceptionString();
    void ClearException();

    // Run pending jobs (promises, etc.)
    void ExecutePendingJobs();
    // A job is queued: a Promise continuation a native callback (or any JS
    // run outside a pass) left for the next microtask checkpoint
    // (App::HasPendingScriptJobs).
    bool HasPendingJobs() const { return _runtime && JS_IsJobPending(_runtime); }

    // Timer support - call this every frame to process pending timers
    // Returns true if any timers fired (may need re-render). While a host
    // timer clock is installed the delta is ignored: only timers already due
    // (a zero-delay setTimeout) fire.
    bool TickTimers(double deltaTime);
    // The top of a pass: advance the JS clock (setTimeout's, and the rAF
    // timestamp) by deltaTime without firing anything; TickTimers(0) then
    // fires what is due. App::Update and App::Service call it, so a frame
    // callback carries the time of the pass it runs in. `onWall`: the delta
    // is wall time, not a headless export's step, so a timer made later in
    // the pass counts its delay from its call (#1259). The delta is ignored
    // under a host timer clock.
    void BeginPass(double deltaTime, bool onWall);
    // Real-time timers: fire what is due on the wall clock. App::Update /
    // Service call it after TickTimers.
    bool TickRealTimers();

    // magerie.setTimerClockMs(ms | null): run setTimeout / setInterval on a
    // clock the host owns (#708).
    //
    // A demo take advances a virtual clock by 1/fps per frame while spending
    // 40-70 ms of wall on that frame, and both `advanceTime` and every
    // App::Update / Service tick this queue, so a timer inside a take fired on
    // virtual time PLUS however long the machine took to render. A 200 ms
    // status poll therefore landed on different frames in each take, and so
    // did everything it published (the Monitor readout, the Timeline
    // playhead). While a clock is installed the queue advances by the
    // DIFFERENCE between successive pushes, at the push: the push fires what
    // came due, so a timer fires at the same point in the frame every take,
    // and a repeated or older value moves nothing. The first push installs
    // and moves nothing. ClearTimerClock hands the queue back to real time.
    bool SetTimerClockMs(double ms);
    void ClearTimerClock();
    bool HasTimerClock() const { return _timerClockInstalled; }

    // Check if there are pending timers
    bool HasPendingTimers() const { return !_pendingTimers.empty() || !_realTimers.empty(); }
    // Seconds until the earliest timer is due on this runtime's clock, from
    // this pass's top (App::Service subtracts the wall time since), 0 if
    // already due, or -1 with none (App::NextDeadline). Under a host
    // timer clock only a timer already due counts: the rest come due at a
    // push, never by waiting, so a deadline for them would spin the loop.
    double NextTimerInSec() const {
        double next = -1;
        bool any = false;
        for (const auto& t : _pendingTimers) {
            if (_timerClockInstalled) {
                if (t.triggerUs <= _timerClockUs) return 0;
                continue;
            }
            const double in = t.triggerTime - _currentTime;
            if (!any || in < next) { next = in; any = true; }
        }
        return !any ? -1 : (next > 0 ? next : 0);
    }
    // The same for the real-time timers, on the wall clock, from now. One
    // that came due since the last pass reads overdue here: that is 0, due
    // now, never "none" (the loop would sleep with it due, #1259).
    double NextRealTimerInSec() const {
        double next = -1;
        bool any = false;
        const double now = RealNow();
        for (const auto& t : _realTimers) {
            const double in = t.triggerTime - now;
            if (!any || in < next) { next = in; any = true; }
        }
        return !any ? -1 : (next > 0 ? next : 0);
    }
    // requestAnimationFrame callbacks are queued for the next frame
    // (App::WantsFrame).
    bool HasFrameCallbacks() const { return !_frameCallbacks.empty(); }

    // Activity probe (#760): cumulative timer / frame-callback runs, and the
    // timers waiting to fire.
    uint64_t GetTimerFireCount() const { return _timerFireCount; }
    uint64_t GetFrameCallbackFireCount() const { return _frameCallbackFireCount; }
    std::vector<PendingTimerInfo> GetPendingTimerInfo();

    // Register a callback and return its ID
    uint32_t RegisterCallback(std::function<JSValue(JSContext*, int, ::JSValue*)> callback);
    void UnregisterCallback(uint32_t id);

    // Called from the C trampoline
    JSValue InvokeCallback(uint32_t id, int argc, ::JSValue* argv);

    // Timer management (used by setTimeout/setInterval bindings)
    uint32_t ScheduleTimer(::JSValue callback, double delayMs, bool isInterval);
    // magerie.setRealTimeout: a one-shot on the real-time list.
    uint32_t ScheduleRealTimer(::JSValue callback, double delayMs);
    // Either kind: the two lists share one id space.
    void CancelTimer(uint32_t id);

    // Frame callback management (requestAnimationFrame/cancelAnimationFrame)
    uint32_t RequestAnimationFrame(::JSValue callback);
    void CancelAnimationFrame(uint32_t id);
    // Fire all pending frame callbacks. Returns true if any fired.
    bool FireFrameCallbacks();

    // Heap blocks QuickJS has allocated since Initialize(), cumulative (#684).
    // Read it before and after a call to count that call's allocations.
    uint64_t GetAllocationCount() const { return _allocationCount; }
    static uint64_t GetAllocationCount(JSContext* ctx);

    // Multi-window: store/retrieve App pointer from QuickJS runtime opaque data
    void SetAppContext(void* app);
    static void* GetAppContext(JSContext* ctx);

    // A check QuickJS runs between bytecodes, every few thousand of them:
    // true stops the JS that is running with an error no catch sees (a build
    // script past its time, bindings/ScriptRunBindings.cpp). One at a time;
    // null clears it. The check must not throw or touch JS.
    void SetInterruptCheck(bool (*check)(void*) noexcept, void* opaque) {
        _interruptCheck = check;
        _interruptOpaque = opaque;
    }
    bool InterruptRequested() const noexcept { return _interruptCheck && _interruptCheck(_interruptOpaque); }

    // The JSRuntime that owns ctx, or nullptr (one pointer read).
    static JSRuntime* From(JSContext* ctx);

    // The App services the bindings read (bindings/BindingServices.h), set by
    // App before the bindings register; App owns them and keeps them current.
    // Null with no runtime or none set.
    void SetServices(const BindingServices* services) { _services = services; }
    static const BindingServices* Services(JSContext* ctx) {
        JSRuntime* runtime = From(ctx);
        return runtime ? runtime->_services : nullptr;
    }

    // Binding state (#926 A6): one T per runtime, owned here, main thread
    // only. T names itself with a static constexpr const char* kName.
    // CreateState makes it (once per runtime: a second call for the same T
    // returns the first); FindState is null before CreateState and after
    // DestroyStates. DestroyStates destroys them in reverse creation order,
    // while the context is still alive, so a state's destructor may free the
    // JS values it holds; Shutdown runs it too. The creation order is the
    // teardown order's one source: bindings/BindingStates.cpp.
    template <class T, class... Args>
    T& CreateState(Args&&... args) {
        if (T* existing = FindState<T>()) return *existing;
        T* state = new T(std::forward<Args>(args)...);
        _states.push_back({StateKey<T>(), T::kName, state, [](void* p) { delete static_cast<T*>(p); }});
        return *state;
    }
    template <class T>
    T* FindState() const {
        for (const StateSlot& slot : _states) {
            if (slot.key == StateKey<T>()) return static_cast<T*>(slot.state);
        }
        return nullptr;
    }
    template <class T>
    static T* FindState(JSContext* ctx) {
        JSRuntime* runtime = From(ctx);
        return runtime ? runtime->FindState<T>() : nullptr;
    }
    void DestroyStates();
    // Each state's kName in the order DestroyStates will destroy them.
    std::vector<const char*> StateTeardownOrder() const;

private:
    struct StateSlot {
        const void* key;
        const char* name;
        void* state;
        void (*destroy)(void*);
    };
    std::vector<StateSlot> _states;   // creation order
    const BindingServices* _services = nullptr;
    bool (*_interruptCheck)(void*) noexcept = nullptr;
    void* _interruptOpaque = nullptr;
    // One address per state type, the same in every translation unit.
    template <class T>
    static const void* StateKey() {
        static const char key = 0;
        return &key;
    }

    static ::JSValue FunctionTrampoline(JSContext* ctx, ::JSValue thisVal,
                                        int argc, ::JSValue* argv, int magic, ::JSValue* funcData);
    void InitializeConsole();
};

} // namespace magerie
