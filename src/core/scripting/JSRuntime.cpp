#include "scripting/JSRuntime.h"
#include "runtime/AgentLog.h"
#include "scripting/JSCallSafe.h"
#include "scripting/JSBoundary.h"
#include <algorithm>
#include <fstream>
#include <sstream>
#include <iostream>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#ifdef __APPLE__
#include <malloc/malloc.h>
#else
#include <malloc.h>  // _msize (Windows), malloc_usable_size (glibc)
#endif

namespace magerie {

// Static map to find JSRuntime from context (needed for callbacks)
static std::unordered_map<JSContext*, JSRuntime*> s_contextToRuntime;

static JSRuntime::TeardownReport s_lastTeardown;

JSRuntime::TeardownReport JSRuntime::LastTeardownForTests() { return s_lastTeardown; }

JSRuntime::JSRuntime() {
}

// Counting allocator (#684)
// QuickJS's own defaults (js_def_malloc & co. in quickjs.c), plus one
// increment per new block. JS_NewRuntime reaches malloc through the same
// function-pointer table, so this adds no indirection, only the increment.
// `opaque` is the owning JSRuntime's _allocationCount.
//
// Counted: every NEW block (malloc, calloc, and a realloc of null). Not
// counted: a realloc that grows or shrinks an existing block, since that is
// the same allocation moving, and frees. What a test reads off it is "how
// many objects, strings, arrays and property tables did this call create",
// which is the property a timing ratio can only estimate under load.

static void* CountingCalloc(void* opaque, size_t count, size_t size) {
    ++*static_cast<uint64_t*>(opaque);
    return calloc(count, size);
}

static void* CountingMalloc(void* opaque, size_t size) {
    ++*static_cast<uint64_t*>(opaque);
    return malloc(size);
}

static void CountingFree(void* opaque, void* ptr) {
    (void)opaque;
    free(ptr);
}

static void* CountingRealloc(void* opaque, void* ptr, size_t size) {
    if (!ptr) ++*static_cast<uint64_t*>(opaque);
    return realloc(ptr, size);
}

// Must match the allocator above: QuickJS sizes its malloc_limit and GC
// trigger from it. Mirrors js__malloc_usable_size (cutils.h), which is not
// includable from C++.
static size_t CountingUsableSize(const void* ptr) {
#if defined(__APPLE__)
    return malloc_size(ptr);
#elif defined(_WIN32)
    return _msize(const_cast<void*>(ptr));
#else
    return malloc_usable_size(const_cast<void*>(ptr));
#endif
}

static const JSMallocFunctions kCountingMallocFunctions = {
    CountingCalloc,
    CountingMalloc,
    CountingFree,
    CountingRealloc,
    CountingUsableSize,
};

uint64_t JSRuntime::GetAllocationCount(JSContext* ctx) {
    auto it = s_contextToRuntime.find(ctx);
    return it != s_contextToRuntime.end() ? it->second->_allocationCount : 0;
}

JSRuntime::~JSRuntime() {
    Shutdown();
}

// JS sampling profiler (#793)
// MAGERIE_JS_PROFILE=<path> turns it on; off, nothing is installed. QuickJS
// calls the runtime's interrupt handler every JS_INTERRUPT_COUNTER_INIT
// (10000) calls and backward jumps; at most once per MAGERIE_JS_PROFILE_US
// (default 1000) of wall time the handler records the JS stack there, read
// from a fresh Error's `stack`, and counts it. Every 2 s, the counts are
// rewritten to <path> in folded form, root first, one stack per line, most
// frequent first ("count<TAB>outer;...;leaf"), which flame-graph tools read.
// A frame is its function name; an anonymous or minified one (two characters
// or fewer) also carries its bundle line, so profile an unminified bundle to
// get names. A native profiler sees only JS_CallInternal for all of this.
// Costs a few percent while on (one Error per sample).

namespace {

struct JSSampler {
    JSContext* ctx = nullptr;
    std::string path;
    std::chrono::microseconds interval{1000};
    std::chrono::steady_clock::time_point next;
    std::chrono::steady_clock::time_point nextDump;
    std::unordered_map<std::string, uint64_t> stacks;
    uint64_t samples = 0;
    bool sampling = false;
};

// "    at name (file:line:col)" lines, leaf first -> "outer;...;leaf".
std::string FoldStack(const char* stack) {
    std::vector<std::string> frames;
    std::istringstream in(stack);
    std::string line;
    while (std::getline(in, line)) {
        const size_t at = line.find("at ");
        if (at == std::string::npos) continue;
        std::string frame = line.substr(at + 3);
        std::string name = frame, where;
        const size_t paren = frame.find(" (");
        if (paren != std::string::npos) {
            name = frame.substr(0, paren);
            where = frame.substr(paren + 2);
            if (!where.empty() && where.back() == ')') where.pop_back();
        }
        if (name.empty() || name == "<anonymous>" || name.size() <= 2) {
            // file:line:col -> line
            const size_t colon2 = where.rfind(':');
            const size_t colon1 = colon2 == std::string::npos ? std::string::npos : where.rfind(':', colon2 - 1);
            const std::string lineNo = colon1 == std::string::npos ? where : where.substr(colon1 + 1, colon2 - colon1 - 1);
            name = (name.empty() ? std::string("<anonymous>") : name) + "@" + lineNo;
        }
        for (char& c : name) if (c == ';' || c == '\t') c = '_';
        frames.push_back(name);
    }
    std::string out;
    for (auto it = frames.rbegin(); it != frames.rend(); ++it) {
        if (!out.empty()) out += ';';
        out += *it;
    }
    return out;
}

void DumpSampler(const JSSampler& s) {
    std::vector<std::pair<std::string, uint64_t>> rows(s.stacks.begin(), s.stacks.end());
    std::sort(rows.begin(), rows.end(), [](const auto& a, const auto& b) { return a.second > b.second; });
    std::ofstream out(s.path, std::ios::trunc);
    out << "# magerie JS profile: " << s.samples << " samples, interval " << s.interval.count() << " us\n";
    for (const auto& [stack, count] : rows) out << count << '\t' << stack << '\n';
}

int SampleOnInterrupt(::JSRuntime*, void* opaque) noexcept {
    auto* s = static_cast<JSSampler*>(opaque);
    const auto now = std::chrono::steady_clock::now();
    if (s->sampling || now < s->next) return 0;
    s->sampling = true;
    s->next = now + s->interval;
    ::JSValue err = JS_NewError(s->ctx);
    if (JS_IsException(err)) {
        JS_FreeValue(s->ctx, JS_GetException(s->ctx));
    } else {
        ::JSValue stack = JS_GetPropertyStr(s->ctx, err, "stack");
        if (const char* str = JS_ToCString(s->ctx, stack)) {
            s->stacks[FoldStack(str)]++;
            s->samples++;
            JS_FreeCString(s->ctx, str);
        }
        JS_FreeValue(s->ctx, stack);
        JS_FreeValue(s->ctx, err);
    }
    if (now >= s->nextDump) {
        DumpSampler(*s);
        s->nextDump = now + std::chrono::seconds(2);
    }
    s->sampling = false;
    return 0;
}

// The one interrupt handler: the sampler, when on, then the runtime's own
// check (JSRuntime::SetInterruptCheck).
JSSampler* gSampler = nullptr;

int OnInterrupt(::JSRuntime* rt, void* opaque) noexcept {
    if (gSampler) SampleOnInterrupt(rt, gSampler);
    return static_cast<magerie::JSRuntime*>(opaque)->InterruptRequested() ? 1 : 0;
}

void StartSamplerFromEnv(::JSRuntime* rt, JSContext* ctx) {
    const char* path = std::getenv("MAGERIE_JS_PROFILE");
    if (!path || !*path) return;
    auto* s = new JSSampler();   // lives as long as the process
    s->ctx = ctx;
    s->path = path;
    if (const char* us = std::getenv("MAGERIE_JS_PROFILE_US")) {
        const long v = std::strtol(us, nullptr, 10);
        if (v > 0) s->interval = std::chrono::microseconds(v);
    }
    s->next = s->nextDump = std::chrono::steady_clock::now();
    // Deep stacks: React's fiber walk is dozens of frames under the work loop.
    ::JSValue global = JS_GetGlobalObject(ctx);
    ::JSValue errorCtor = JS_GetPropertyStr(ctx, global, "Error");
    JS_SetPropertyStr(ctx, errorCtor, "stackTraceLimit", JS_NewInt32(ctx, 64));
    JS_FreeValue(ctx, errorCtor);
    JS_FreeValue(ctx, global);
    gSampler = s;
    (void)rt;
    std::fprintf(stderr, "[js-profile] sampling every %lld us into %s\n",
                 static_cast<long long>(s->interval.count()), path);
}

}  // namespace

void JSRuntime::Initialize() {
    _runtime = JS_NewRuntime2(&kCountingMallocFunctions, &_allocationCount);
    if (!_runtime) {
        throw std::runtime_error("Failed to create QuickJS runtime");
    }

    // Default QuickJS stack is 1MB — too small for React's recursive fiber
    // traversal on deep component trees. 4MB gives comfortable headroom.
    JS_SetMaxStackSize(_runtime, 4 * 1024 * 1024);

    _ctx = JS_NewContext(_runtime);
    if (!_ctx) {
        JS_FreeRuntime(_runtime);
        _runtime = nullptr;
        throw std::runtime_error("Failed to create QuickJS context");
    }

    // Register this runtime for callback lookup
    s_contextToRuntime[_ctx] = this;
    JS_SetContextOpaque(_ctx, this);   // JSRuntime::From

    // Initialize timer tracking
    _startTime = std::chrono::high_resolution_clock::now();
    _currentTime = 0.0;

    // Add console object
    InitializeConsole();

    StartSamplerFromEnv(_runtime, _ctx);
    _lateLogOn = std::getenv("MAGERIE_TIMER_LATE_LOG") != nullptr;
    JS_SetInterruptHandler(_runtime, OnInterrupt, this);
}

void JSRuntime::InitializeConsole() {
    auto console = NewObject();

    // log, warn and error: one line of the arguments joined by spaces, into
    // the instance's log (runtime/AgentLog.h) and out as before: stdout for
    // log, stderr for the other two (straight to the original stderr, so the
    // tee does not read it into the log a second time).
    static constexpr struct { const char* name; const char* prefix; bool toStderr; } kStreams[] = {
        {"log", "", false},
        {"warn", "[WARN] ", true},
        {"error", "[ERROR] ", true},
    };
    for (const auto& stream : kStreams) {
        console.SetProperty(stream.name, NewFunction(stream.name, [stream](JSContext* ctx, int argc, ::JSValue* argv) {
            std::string line = stream.prefix;
            for (int i = 0; i < argc; i++) {
                if (const char* str = JS_ToCString(ctx, argv[i])) {
                    line += str;
                    JS_FreeCString(ctx, str);
                }
                if (i < argc - 1) line += ' ';
            }
            AgentLog::Console(line, stream.toStderr);
            auto it = s_contextToRuntime.find(ctx);
            if (it != s_contextToRuntime.end()) {
                return it->second->Undefined();
            }
            return JSValue();
        }));
    }

    SetGlobal("console", std::move(console));

    // Add setTimeout/clearTimeout with proper timer scheduling
    SetGlobal("setTimeout", NewFunction("setTimeout", [](JSContext* ctx, int argc, ::JSValue* argv) {
        auto it = s_contextToRuntime.find(ctx);
        if (it == s_contextToRuntime.end() || argc < 1 || !JS_IsFunction(ctx, argv[0])) {
            return JSValue(ctx, JS_NewInt32(ctx, 0));
        }

        double delayMs = 0;
        if (argc >= 2) {
            JS_ToFloat64(ctx, &delayMs, argv[1]);
        }

        uint32_t timerId = it->second->ScheduleTimer(JS_DupValue(ctx, argv[0]), delayMs, false);
        return JSValue(ctx, JS_NewInt32(ctx, static_cast<int32_t>(timerId)));
    }));

    SetGlobal("clearTimeout", NewFunction("clearTimeout", [](JSContext* ctx, int argc, ::JSValue* argv) {
        auto it = s_contextToRuntime.find(ctx);
        if (it == s_contextToRuntime.end() || argc < 1) {
            return JSValue();
        }

        int32_t timerId;
        JS_ToInt32(ctx, &timerId, argv[0]);
        it->second->CancelTimer(static_cast<uint32_t>(timerId));
        return it->second->Undefined();
    }));

    SetGlobal("setInterval", NewFunction("setInterval", [](JSContext* ctx, int argc, ::JSValue* argv) {
        auto it = s_contextToRuntime.find(ctx);
        if (it == s_contextToRuntime.end() || argc < 1 || !JS_IsFunction(ctx, argv[0])) {
            return JSValue(ctx, JS_NewInt32(ctx, 0));
        }

        double delayMs = 0;
        if (argc >= 2) {
            JS_ToFloat64(ctx, &delayMs, argv[1]);
        }

        uint32_t timerId = it->second->ScheduleTimer(JS_DupValue(ctx, argv[0]), delayMs, true);
        return JSValue(ctx, JS_NewInt32(ctx, static_cast<int32_t>(timerId)));
    }));

    SetGlobal("clearInterval", NewFunction("clearInterval", [](JSContext* ctx, int argc, ::JSValue* argv) {
        auto it = s_contextToRuntime.find(ctx);
        if (it == s_contextToRuntime.end() || argc < 1) {
            return JSValue();
        }

        int32_t timerId;
        JS_ToInt32(ctx, &timerId, argv[0]);
        it->second->CancelTimer(static_cast<uint32_t>(timerId));
        return it->second->Undefined();
    }));

    // requestAnimationFrame / cancelAnimationFrame
    SetGlobal("requestAnimationFrame", NewFunction("requestAnimationFrame", [](JSContext* ctx, int argc, ::JSValue* argv) {
        auto it = s_contextToRuntime.find(ctx);
        if (it == s_contextToRuntime.end() || argc < 1 || !JS_IsFunction(ctx, argv[0])) {
            return JSValue(ctx, JS_NewInt32(ctx, 0));
        }

        uint32_t id = it->second->RequestAnimationFrame(JS_DupValue(ctx, argv[0]));
        return JSValue(ctx, JS_NewInt32(ctx, static_cast<int32_t>(id)));
    }));

    SetGlobal("cancelAnimationFrame", NewFunction("cancelAnimationFrame", [](JSContext* ctx, int argc, ::JSValue* argv) {
        auto it = s_contextToRuntime.find(ctx);
        if (it == s_contextToRuntime.end() || argc < 1) {
            return JSValue();
        }

        int32_t id;
        JS_ToInt32(ctx, &id, argv[0]);
        it->second->CancelAnimationFrame(static_cast<uint32_t>(id));
        return it->second->Undefined();
    }));
}

void JSRuntime::Shutdown() {
    // The binding states free JS values, so they go while the context lives.
    DestroyStates();
    // An exception nobody took is still pending in the context, and its stack
    // keeps what was running when it was thrown (#1092: the one holder of
    // the golden board's heap). Say which, then let it go.
    if (_ctx && JS_HasException(_ctx)) {
        ::JSValue pending = JS_GetException(_ctx);
        const char* what = JS_ToCString(_ctx, pending);
        ::JSValue stackVal = JS_IsObject(pending) ? JS_GetPropertyStr(_ctx, pending, "stack") : JS_UNDEFINED;
        const char* stack = JS_IsString(stackVal) ? JS_ToCString(_ctx, stackVal) : nullptr;
        fprintf(stderr, "[js-teardown] an exception nobody took was still pending: %s\n%s", what ? what : "?", stack ? stack : "");
        if (stack) JS_FreeCString(_ctx, stack);
        JS_FreeValue(_ctx, stackVal);
        if (what) JS_FreeCString(_ctx, what);
        JS_FreeValue(_ctx, pending);
    }

    // The runtime's own holders: a pending timer or frame callback owns a
    // reference to its function.
    if (_ctx) {
        for (auto* list : { &_pendingTimers, &_realTimers }) {
            for (PendingTimer& timer : *list) JS_FreeValue(_ctx, timer.callback);
        }
        for (PendingFrameCallback& fc : _frameCallbacks) JS_FreeValue(_ctx, fc.callback);
    }
    _pendingTimers.clear();
    _realTimers.clear();
    _frameCallbacks.clear();
    _callbacks.clear();
    _callbackNames.clear();

    // Free the heap with the runtime (#1092): App::ReloadJavaScript comes
    // through here, and a kept runtime keeps the whole old app's heap.
    // Cycles go in the collection; an object still left is held from native
    // code, and that holder would later free into freed memory, so the
    // runtime is kept and the teardown says how much it keeps.
    if (_ctx) {
        s_contextToRuntime.erase(_ctx);
        JS_FreeContext(_ctx);
        JS_RunGC(_runtime);
        JSMemoryUsage usage;
        JS_ComputeMemoryUsage(_runtime, &usage);
        const bool clean = usage.obj_count == 0;
        s_lastTeardown = { clean, usage.obj_count, usage.malloc_size };
        if (clean) {
            JS_FreeRuntime(_runtime);
        } else {
            fprintf(stderr, "[js-teardown] %lld JS objects (%lld bytes) still held from native code: "
                    "the runtime is kept, not freed (#1092)\n",
                    (long long)usage.obj_count, (long long)usage.malloc_size);
            // What holds them, by name: the holder is the bug.
            const int roots = JS_MagerieDumpExternalRoots(_runtime, stderr, 12);
            fprintf(stderr, "[js-teardown] %d objects held from outside the heap\n", roots);
            s_lastTeardown.rootsHeld = roots;
        }
    }
    _ctx = nullptr;
    _runtime = nullptr;
}

JSValue JSRuntime::Evaluate(const std::string& code, const std::string& filename) {
    if (!_ctx) return JSValue();

    ::JSValue result = JS_Eval(_ctx, code.c_str(), code.size(),
                               filename.c_str(), JS_EVAL_TYPE_GLOBAL);

    if (JS_IsException(result)) {
        std::cerr << "JavaScript Error: " << GetExceptionString() << std::endl;
    }

    return JSValue(_ctx, result);
}

JSValue JSRuntime::EvaluateBinary(const std::string& bytecode) {
    if (!_ctx) return JSValue();

    ::JSValue obj = JS_ReadObject(_ctx,
        reinterpret_cast<const uint8_t*>(bytecode.data()), bytecode.size(),
        JS_READ_OBJ_BYTECODE);
    if (JS_IsException(obj)) {
        std::cerr << "JavaScript Error (bytecode read): " << GetExceptionString() << std::endl;
        return JSValue(_ctx, obj);
    }

    // JS_EvalFunction consumes the obj reference
    ::JSValue result = JS_EvalFunction(_ctx, obj);
    if (JS_IsException(result)) {
        std::cerr << "JavaScript Error: " << GetExceptionString() << std::endl;
    }

    return JSValue(_ctx, result);
}

JSValue JSRuntime::EvaluateFile(const std::string& path) {
    std::ifstream file(path);
    if (!file.is_open()) {
        std::cerr << "Failed to open file: " << path << std::endl;
        return JSValue();
    }

    std::stringstream buffer;
    buffer << file.rdbuf();
    return Evaluate(buffer.str(), path);
}

JSValue JSRuntime::GetGlobal() {
    if (!_ctx) return JSValue();
    return JSValue(_ctx, JS_GetGlobalObject(_ctx));
}

void JSRuntime::SetGlobal(const std::string& name, JSValue value) {
    if (!_ctx) return;
    auto global = GetGlobal();
    global.SetProperty(name, std::move(value));
}

JSValue JSRuntime::NewObject() {
    if (!_ctx) return JSValue();
    return JSValue(_ctx, JS_NewObject(_ctx));
}

JSValue JSRuntime::NewArray() {
    if (!_ctx) return JSValue();
    return JSValue(_ctx, JS_NewArray(_ctx));
}

JSValue JSRuntime::NewString(const std::string& str) {
    if (!_ctx) return JSValue();
    return JSValue(_ctx, JS_NewString(_ctx, str.c_str()));
}

JSValue JSRuntime::NewNumber(double num) {
    if (!_ctx) return JSValue();
    return JSValue(_ctx, JS_NewFloat64(_ctx, num));
}

JSValue JSRuntime::NewBool(bool val) {
    if (!_ctx) return JSValue();
    return JSValue(_ctx, JS_NewBool(_ctx, val));
}

JSValue JSRuntime::NewInt32(int32_t val) {
    if (!_ctx) return JSValue();
    return JSValue(_ctx, JS_NewInt32(_ctx, val));
}

JSValue JSRuntime::Undefined() {
    return JSValue(_ctx, JS_UNDEFINED);
}

JSValue JSRuntime::Null() {
    return JSValue(_ctx, JS_NULL);
}

// C trampoline function for JS->C++ calls
::JSValue JSRuntime::FunctionTrampoline(JSContext* ctx, ::JSValue thisVal,
                                         int argc, ::JSValue* argv,
                                         int magic, ::JSValue* funcData) {
    // funcData[0] contains the callback ID
    auto it = s_contextToRuntime.find(ctx);
    if (it == s_contextToRuntime.end()) {
        return JS_UNDEFINED;
    }

    JSRuntime* runtime = it->second;
    uint32_t callbackId = 0;
    JS_ToUint32(ctx, &callbackId, funcData[0]);

    // The JS -> C++ boundary (#829): a throw under any NewFunction binding
    // becomes a JS exception here instead of unwinding through QuickJS.
    try {
        JSValue result = runtime->InvokeCallback(callbackId, argc, argv);
        return result.Release();
    } catch (...) {
        auto name = runtime->_callbackNames.find(callbackId);
        return ThrowFromNative(ctx, name != runtime->_callbackNames.end() ? name->second.c_str() : nullptr);
    }
}

JSValue JSRuntime::NewFunction(const std::string& name,
                                std::function<JSValue(JSContext*, int, ::JSValue*)> callback) {
    if (!_ctx) return JSValue();

    uint32_t callbackId = RegisterCallback(std::move(callback));
    _callbackNames[callbackId] = name;

    // Create function data containing the callback ID
    ::JSValue funcData = JS_NewInt32(_ctx, static_cast<int32_t>(callbackId));

    // js-boundary: guarded trampoline (FunctionTrampoline catches, #829)
    ::JSValue func = JS_NewCFunctionData(_ctx, FunctionTrampoline, 0, 0, 1, &funcData);

    JS_FreeValue(_ctx, funcData);

    return JSValue(_ctx, func);
}

uint32_t JSRuntime::RegisterCallback(std::function<JSValue(JSContext*, int, ::JSValue*)> callback) {
    uint32_t id = _nextCallbackId++;
    _callbacks[id] = std::move(callback);
    return id;
}

void JSRuntime::UnregisterCallback(uint32_t id) {
    _callbacks.erase(id);
    _callbackNames.erase(id);
}

JSValue JSRuntime::InvokeCallback(uint32_t id, int argc, ::JSValue* argv) {
    auto it = _callbacks.find(id);
    if (it == _callbacks.end()) {
        return Undefined();
    }
    return it->second(_ctx, argc, argv);
}

bool JSRuntime::HasException() const {
    if (!_ctx) return false;
    return JS_IsException(JS_GetException(_ctx));
}

std::string JSRuntime::GetExceptionString() {
    if (!_ctx) return "";

    ::JSValue exception = JS_GetException(_ctx);
    if (JS_IsNull(exception)) {
        return "";
    }

    std::string result;

    // Get error message
    const char* str = JS_ToCString(_ctx, exception);
    if (str) {
        result = str;
        JS_FreeCString(_ctx, str);
    }

    // Try to get stack trace
    if (JS_IsError(exception)) {
        ::JSValue stack = JS_GetPropertyStr(_ctx, exception, "stack");
        if (!JS_IsUndefined(stack)) {
            const char* stackStr = JS_ToCString(_ctx, stack);
            if (stackStr) {
                result += "\n";
                result += stackStr;
                JS_FreeCString(_ctx, stackStr);
            }
        }
        JS_FreeValue(_ctx, stack);
    }

    JS_FreeValue(_ctx, exception);
    return result;
}

void JSRuntime::ClearException() {
    if (_ctx) {
        ::JSValue ex = JS_GetException(_ctx);
        JS_FreeValue(_ctx, ex);
    }
}

void JSRuntime::ExecutePendingJobs() {
    if (!_ctx || !_runtime) return;

    // Drain the queue: a job that throws (a queueMicrotask callback) is
    // reported and the drain goes on, so the jobs queued after it still run
    // in this checkpoint (App::HasPendingScriptJobs is false after a pass).
    // Each call takes one job off the queue, so the loop ends.
    JSContext* ctx;
    int err;
    while ((err = JS_ExecutePendingJob(_runtime, &ctx)) != 0) {
        if (err < 0) std::cerr << "Error executing pending job: " << GetExceptionString() << std::endl;
    }
}

// JSValue::Call implementation (needs JSRuntime to be defined)
JSValue JSValue::Call(JSValue thisVal, int argc, JSValue* argv) const {
    if (!_ctx || !IsFunction()) return JSValue();

    // Convert JSValue array to raw JSValue array
    std::vector<::JSValue> rawArgs(argc);
    for (int i = 0; i < argc; i++) {
        rawArgs[i] = argv[i].Raw();
    }

    ::JSValue result = JS_Call(_ctx, _value, thisVal.Raw(),
                               argc, argc > 0 ? rawArgs.data() : nullptr);
    return JSValue(_ctx, result);
}

uint32_t JSRuntime::ScheduleTimer(::JSValue callback, double delayMs, bool isInterval) {
    uint32_t id = _nextTimerId++;

    PendingTimer timer;
    timer.id = id;
    timer.callback = callback;  // Already dup'd by caller
    PlaceOnPassClock(timer, delayMs / 1000.0);
    if (_timerClockInstalled) timer.triggerUs = _timerClockUs + DelayUs(delayMs);
    timer.isInterval = isInterval;
    timer.intervalMs = delayMs;

    _pendingTimers.push_back(timer);
    return id;
}

uint32_t JSRuntime::ScheduleRealTimer(::JSValue callback, double delayMs) {
    uint32_t id = _nextTimerId++;

    PendingTimer timer;
    timer.id = id;
    timer.callback = callback;  // Already dup'd by caller
    // On the wall, no pass clock: one due time, whatever pass judges it.
    PlaceTimerDue(timer, RealNow(), delayMs / 1000.0, 0.0);
    timer.isInterval = false;
    timer.intervalMs = delayMs;

    _realTimers.push_back(timer);
    return id;
}

void JSRuntime::CancelTimer(uint32_t id) {
    for (auto* list : { &_pendingTimers, &_realTimers }) {
        for (auto it = list->begin(); it != list->end(); ++it) {
            if (it->id == id) {
                JS_FreeValue(_ctx, it->callback);
                list->erase(it);
                return;
            }
        }
    }
}

// One frame of a pass counts as its top, since timers fire only at tops; the
// frame is the last pass's length within 1/60..1/30 s, so neither a slow frame
// rate slips chains nor an idle gap or stall forgives more than 33 ms (#1259).
static constexpr double kMinFrameSec = 1.0 / 60.0;
static constexpr double kMaxFrameSec = 1.0 / 30.0;

void PlaceTimerDue(PendingTimer& t, double clockSec, double inSec, double owedSec) {
    t.passDueTime = clockSec + inSec;
    t.triggerTime = t.passDueTime + owedSec;
}

bool TimerIsDue(const PendingTimer& t, double now, bool inItsPass) {
    return now >= (inItsPass ? t.passDueTime : t.triggerTime);
}

void JSRuntime::PlaceOnPassClock(PendingTimer& t, double inSec) {
    // The pass clock still reads its top's time, however long the pass has
    // run, and the next top adds that run. Counted from the clock alone, a
    // timer made 5 s into a pass was due at that top (#1259: a 5 s guard
    // fired 14 ms after its call). Under a host clock (#708) its pushes are
    // the only time, and this due time waits unused until ClearTimerClock.
    t.madeInPass = _passSerial;
    double owed = 0.0;
    if (!_timerClockInstalled) {
        const double late = LateNow();
        const double frame = std::clamp(_lastPassSec, kMinFrameSec, kMaxFrameSec);
        owed = std::max(0.0, late - frame);
        if (_lateLogOn) {
            _lateLog.made++;
            if (late > frame) _lateLog.madePastFrame++;
            _lateLog.maxMadeSec = std::max(_lateLog.maxMadeSec, late);
            FlushLateLog();
        }
    }
    PlaceTimerDue(t, _currentTime, inSec, owed);
}

int64_t JSRuntime::DelayUs(double ms) {
    // setTimeout treats a negative or NaN delay as zero.
    return ms > 0.0 ? static_cast<int64_t>(std::llround(ms * 1000.0)) : 0;
}

bool JSRuntime::SetTimerClockMs(double ms) {
    if (!_ctx) return false;
    if (!_timerClockInstalled) {
        // Install: the first push is the clock's zero, and every timer already
        // waiting moves onto it with the time it had left.
        _timerClockInstalled = true;
        _timerClockOriginMs = ms;
        _timerClockUs = 0;
        _timerClockBaseSec = _currentTime;
        for (auto& t : _pendingTimers) {
            t.triggerUs = static_cast<int64_t>(std::llround((DueOf(t) - _currentTime) * 1e6));
        }
        return false;
    }
    const int64_t us = static_cast<int64_t>(std::llround((ms - _timerClockOriginMs) * 1000.0));
    if (us <= _timerClockUs) return false;
    _timerClockUs = us;
    // The seconds clock follows, for rAF timestamps and for handing back.
    _currentTime = _timerClockBaseSec + static_cast<double>(_timerClockUs) / 1e6;
    const bool fired = FireDueTimers(_pendingTimers, _currentTime, true);
    ExecutePendingJobs();
    return fired;
}

void JSRuntime::ClearTimerClock() {
    if (!_timerClockInstalled) return;
    // Back onto the seconds clock with the time each timer had left, from now.
    _timerClockInstalled = false;
    for (auto& t : _pendingTimers) {
        PlaceOnPassClock(t, static_cast<double>(t.triggerUs - _timerClockUs) / 1e6);
    }
    _timerClockOriginMs = 0.0;
    _timerClockUs = 0;
    _timerClockBaseSec = 0.0;
}

void JSRuntime::BeginPass(double deltaTime, bool onWall) {
    // Under a host timer clock (#708) only its pushes move this clock.
    if (_ctx && !_timerClockInstalled) _currentTime += deltaTime;
    _passSerial++;
    const auto began = std::chrono::steady_clock::now();
    _lastPassSec = std::chrono::duration<double>(began - _passBegan).count();
    _passBegan = began;
    _passOnWall = onWall;
}

void JSRuntime::FlushLateLog() {
    const auto now = std::chrono::steady_clock::now();
    if (now - _lateLog.since < std::chrono::seconds(1)) return;
    const long long wallMs = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
    fprintf(stderr, "[timer-late] %lld: %d timers made, %d past one frame, latest %.1f ms into its pass; "
        "%d passes ticked timers, latest %.1f ms in\n", wallMs, _lateLog.made, _lateLog.madePastFrame,
        _lateLog.maxMadeSec * 1000.0, _lateLog.ticks, _lateLog.maxTickSec * 1000.0);
    _lateLog = LateLog{};
}

bool JSRuntime::TickTimers(double deltaTime) {
    if (!_ctx) return false;
    if (_lateLogOn && deltaTime == 0.0 && !_timerClockInstalled) {
        _lateLog.ticks++;
        _lateLog.maxTickSec = std::max(_lateLog.maxTickSec, LateNow());
    }

    // advanceTime's virtual time (0 from a pass). Under a host timer clock
    // (#708) only its pushes move this clock; a pass here still fires
    // whatever is already due (a zero-delay setTimeout).
    if (!_timerClockInstalled) _currentTime += deltaTime;
    const bool anyFired = FireDueTimers(_pendingTimers, _currentTime, _timerClockInstalled);

    // Always execute pending jobs - not just when timers fire.
    // Native callbacks (dialogs, file system, etc.) may call SafeJSCall with async JS functions,
    // queuing Promise continuations that need processing even without active timers.
    ExecutePendingJobs();

    return anyFired;
}

bool JSRuntime::TickRealTimers() {
    if (!_ctx || _realTimers.empty()) return false;
    const bool anyFired = FireDueTimers(_realTimers, RealNow(), false);
    ExecutePendingJobs();
    return anyFired;
}

bool JSRuntime::FireDueTimers(std::vector<PendingTimer>& list, double now, bool onHostClock) {
    bool anyFired = false;

    // Process timers - iterate carefully since we may modify the vector
    std::vector<PendingTimer> toFire;
    std::vector<PendingTimer> remaining;

    for (auto& timer : list) {
        const bool due = onHostClock ? timer.triggerUs <= _timerClockUs : TimerIsDue(timer, now, timer.madeInPass == _passSerial);
        if (due) {
            toFire.push_back(timer);
            if (timer.isInterval) {
                // Reschedule interval timer, its period from this pass's clock
                // as before (only the main list has intervals): counted from
                // the fire, late in the pass, a frame-rate period would slip
                // to every other pass.
                PendingTimer rescheduled = timer;
                rescheduled.callback = JS_DupValue(_ctx, timer.callback);
                rescheduled.madeInPass = _passSerial;
                PlaceTimerDue(rescheduled, now, timer.intervalMs / 1000.0, 0.0);
                if (onHostClock) rescheduled.triggerUs = _timerClockUs + DelayUs(timer.intervalMs);
                remaining.push_back(rescheduled);
            }
        } else {
            remaining.push_back(timer);
        }
    }

    list = std::move(remaining);

    // Per-callback spike detector. Gated on MAGERIE_TIMER_SPIKE_US env;
    // logs any single timer callback whose wall-clock cost crosses the
    // threshold, including its origin interval (setInterval/setTimeout
    // delay, in ms) and id so the JS source can be located. The phase-
    // level [UPDATE-SPIKE] log attributes spikes to "timers"; this drills
    // into WHICH timer.
    static const int64_t s_timerSpikeUs = []() {
        const char* env = std::getenv("MAGERIE_TIMER_SPIKE_US");
        if (!env || !*env) return INT64_C(0);
        int64_t v = std::atoll(env);
        return v > 0 ? v : INT64_C(0);
    }();

    // Fire callbacks using SafeJSCall to prevent reentrancy crash
    for (auto& timer : toFire) {
        anyFired = true;
        _timerFireCount++;
        auto t0 = s_timerSpikeUs > 0
            ? std::chrono::high_resolution_clock::now()
            : std::chrono::high_resolution_clock::time_point{};
        ::JSValue result = SafeJSCall(_ctx, timer.callback, JS_UNDEFINED, 0, nullptr, "setTimeout / setInterval callback");
        if (s_timerSpikeUs > 0) {
            auto t1 = std::chrono::high_resolution_clock::now();
            int64_t cbUs = std::chrono::duration_cast<std::chrono::microseconds>(t1 - t0).count();
            if (cbUs >= s_timerSpikeUs) {
                const char* nameStr = nullptr;  // TEMP-DIAG
                ::JSValue nameVal = JS_GetPropertyStr(_ctx, timer.callback, "name");
                if (!JS_IsException(nameVal)) nameStr = JS_ToCString(_ctx, nameVal);
                fprintf(stderr,
                    "[TIMER-SPIKE] cb=%lldus  id=%u interval=%s intervalMs=%.0f fn=%s\n",
                    static_cast<long long>(cbUs),
                    timer.id,
                    timer.isInterval ? "true" : "false",
                    timer.intervalMs,
                    (nameStr && *nameStr) ? nameStr : "(anonymous)");
                if (nameStr) JS_FreeCString(_ctx, nameStr);
                JS_FreeValue(_ctx, nameVal);
                fflush(stderr);
            }
        }
        JS_FreeValue(_ctx, result);
        JS_FreeValue(_ctx, timer.callback);
    }

    return anyFired;
}

uint32_t JSRuntime::RequestAnimationFrame(::JSValue callback) {
    uint32_t id = _nextFrameCallbackId++;
    _frameCallbacks.push_back({id, callback});  // Already dup'd by caller
    return id;
}

void JSRuntime::CancelAnimationFrame(uint32_t id) {
    for (auto it = _frameCallbacks.begin(); it != _frameCallbacks.end(); ++it) {
        if (it->id == id) {
            JS_FreeValue(_ctx, it->callback);
            _frameCallbacks.erase(it);
            return;
        }
    }
}

std::vector<PendingTimerInfo> JSRuntime::GetPendingTimerInfo() {
    std::vector<PendingTimerInfo> out;
    out.reserve(_pendingTimers.size() + _realTimers.size());
    auto infoOf = [&](const PendingTimer& t, double now, bool onHostClock) {
        const double dueInMs = onHostClock
            ? std::max(0.0, static_cast<double>(t.triggerUs - _timerClockUs) / 1000.0)
            : std::max(0.0, (DueOf(t) - now) * 1000.0);
        PendingTimerInfo info{t.id, t.isInterval, t.intervalMs, dueInMs, ""};
        if (_ctx) {
            ::JSValue nameVal = JS_GetPropertyStr(_ctx, t.callback, "name");
            if (!JS_IsException(nameVal)) {
                if (const char* s = JS_ToCString(_ctx, nameVal)) {
                    info.name = s;
                    JS_FreeCString(_ctx, s);
                }
            }
            JS_FreeValue(_ctx, nameVal);
        }
        out.push_back(std::move(info));
    };
    for (const auto& t : _pendingTimers) infoOf(t, _currentTime, _timerClockInstalled);
    for (const auto& t : _realTimers) infoOf(t, RealNow(), false);
    return out;
}

bool JSRuntime::FireFrameCallbacks() {
    if (!_ctx || _frameCallbacks.empty()) return false;

    // Move callbacks to temp vector — callbacks may schedule new frame callbacks
    std::vector<PendingFrameCallback> toFire = std::move(_frameCallbacks);
    _frameCallbacks.clear();

    double timestampMs = _currentTime * 1000.0;

    for (auto& fc : toFire) {
        _frameCallbackFireCount++;
        ::JSValue tsArg = JS_NewFloat64(_ctx, timestampMs);
        ::JSValue result = SafeJSCall(_ctx, fc.callback, JS_UNDEFINED, 1, &tsArg, "requestAnimationFrame callback");
        JS_FreeValue(_ctx, result);
        JS_FreeValue(_ctx, tsArg);
        JS_FreeValue(_ctx, fc.callback);
    }

    ExecutePendingJobs();
    return true;
}

void JSRuntime::SetAppContext(void* app) {
    if (_runtime) {
        JS_SetRuntimeOpaque(_runtime, app);
    }
}

void* JSRuntime::GetAppContext(JSContext* ctx) {
    if (!ctx) return nullptr;
    ::JSRuntime* rt = JS_GetRuntime(ctx);
    return JS_GetRuntimeOpaque(rt);
}

JSRuntime* JSRuntime::From(JSContext* ctx) {
    return ctx ? static_cast<JSRuntime*>(JS_GetContextOpaque(ctx)) : nullptr;
}

void JSRuntime::DestroyStates() {
    // Popped one at a time, so a destructor that looks another state up
    // finds only the ones still alive.
    while (!_states.empty()) {
        StateSlot slot = _states.back();
        _states.pop_back();
        slot.destroy(slot.state);
    }
}

std::vector<const char*> JSRuntime::StateTeardownOrder() const {
    std::vector<const char*> names;
    for (auto it = _states.rbegin(); it != _states.rend(); ++it) names.push_back(it->name);
    return names;
}

} // namespace magerie
