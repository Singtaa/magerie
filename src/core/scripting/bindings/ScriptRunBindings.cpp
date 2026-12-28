#include "scripting/bindings/ScriptRunBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/JSBoundary.h"
#include "scripting/JSCallSafe.h"

#include <chrono>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "os/Process.h"

namespace magerie {

namespace {

// A run's own heap, when it has a runtime of its own (memoryLimitBytes):
// every block the script's runtime takes, counted by its usable size, the
// most it held at once, and the cap. A block past the cap is refused, so
// QuickJS throws "out of memory" in the script; `hit` says the cap did it.
struct Heap {
    size_t live = 0;
    size_t peak = 0;
    size_t limit = 0;   // 0: none (lifted to read the error after a hit)
    bool hit = false;
};

size_t UsableSize(const void* ptr) {
    return os::MallocUsableSize(ptr);
}

bool Refuse(Heap* h, size_t more) {
    if (h->limit == 0 || h->live + more <= h->limit) return false;
    h->hit = true;
    return true;
}

void Took(Heap* h, void* ptr) {
    if (!ptr) return;
    h->live += UsableSize(ptr);
    if (h->live > h->peak) h->peak = h->live;
}

void* HeapCalloc(void* opaque, size_t count, size_t size) {
    Heap* h = static_cast<Heap*>(opaque);
    if (Refuse(h, count * size)) return nullptr;
    void* p = calloc(count, size);
    Took(h, p);
    return p;
}

void* HeapMalloc(void* opaque, size_t size) {
    Heap* h = static_cast<Heap*>(opaque);
    if (Refuse(h, size)) return nullptr;
    void* p = malloc(size);
    Took(h, p);
    return p;
}

void HeapFree(void* opaque, void* ptr) {
    if (!ptr) return;
    static_cast<Heap*>(opaque)->live -= UsableSize(ptr);
    free(ptr);
}

void* HeapRealloc(void* opaque, void* ptr, size_t size) {
    Heap* h = static_cast<Heap*>(opaque);
    if (size == 0) {
        HeapFree(opaque, ptr);
        return nullptr;
    }
    const size_t old = ptr ? UsableSize(ptr) : 0;
    if (size > old && Refuse(h, size - old)) return nullptr;
    void* p = realloc(ptr, size);
    if (!p) return nullptr;
    h->live -= old;
    Took(h, p);
    return p;
}

const JSMallocFunctions kHeapFunctions = {HeapCalloc, HeapMalloc, HeapFree, HeapRealloc, UsableSize};

// The run in progress. One at a time, main thread: a run is synchronous, and
// a script that reaches the runner again through a tool is refused.
struct Run {
    JSContext* app = nullptr;
    ::JSValue host = JS_UNDEFINED;   // the app's callback, borrowed for the run
    std::chrono::steady_clock::time_point deadline;
    bool timed = false;
    int inHost = 0;                  // the app's own JS is running: never stopped
    bool pastTime = false;
    Heap* heap = nullptr;            // set when the script has a runtime of its own
};
Run* gRun = nullptr;

// JSRuntime::SetInterruptCheck: stops the script, never the app's JS a tool
// runs for it. The time a tool takes still counts.
bool PastTime(void*) noexcept {
    Run* run = gRun;
    if (!run || !run->timed || run->inHost > 0) return false;
    if (std::chrono::steady_clock::now() < run->deadline) return false;
    run->pastTime = true;
    return true;
}

// The interrupt handler of a script's own runtime: the same deadline.
int OwnPastTime(::JSRuntime*, void*) noexcept {
    return PastTime(nullptr) ? 1 : 0;
}

std::string Text(JSContext* ctx, ::JSValueConst value) {
    std::string out;
    size_t len = 0;
    if (const char* s = JS_ToCStringLen(ctx, &len, value)) {
        out.assign(s, len);
        JS_FreeCString(ctx, s);
    } else {
        JS_FreeValue(ctx, JS_GetException(ctx));
    }
    return out;
}

std::string TextProp(JSContext* ctx, ::JSValueConst obj, const char* name) {
    if (!JS_IsObject(obj)) return {};
    ::JSValue v = JS_GetPropertyStr(ctx, obj, name);
    std::string out;
    if (JS_IsException(v)) {
        JS_FreeValue(ctx, JS_GetException(ctx));
    } else if (JS_IsString(v)) {
        out = Text(ctx, v);
    }
    JS_FreeValue(ctx, v);
    return out;
}

// Bytes a call sends: an ArrayBuffer whole, or a typed array's or a
// DataView's window of its buffer. Not owned: valid while `value` lives.
struct Bytes {
    const uint8_t* data = nullptr;
    size_t size = 0;
};

// `value`'s bytes (ReadJSBytes: an ArrayBuffer's, a typed array's window),
// or a DataView's window, or false when it is none of these. A detached
// buffer holds no bytes, which is not an error.
bool BytesOf(JSContext* ctx, ::JSValueConst value, Bytes& out) {
    if (JS_IsArrayBuffer(value) || JS_GetTypedArrayType(value) >= 0) {
        const JSBytes b = ReadJSBytes(ctx, value);
        out.data = b.data;
        out.size = b.size;
        return true;
    }
    if (!JS_IsDataView(value)) return false;
    ::JSValue buffer = JS_GetPropertyStr(ctx, value, "buffer");
    ::JSValue o = JS_GetPropertyStr(ctx, value, "byteOffset");
    ::JSValue l = JS_GetPropertyStr(ctx, value, "byteLength");
    double off = -1, len = -1;
    const bool window = JS_ToFloat64(ctx, &off, o) == 0 && JS_ToFloat64(ctx, &len, l) == 0 && off >= 0 && len >= 0;
    JS_FreeValue(ctx, o);
    JS_FreeValue(ctx, l);
    if (JS_HasException(ctx)) JS_FreeValue(ctx, JS_GetException(ctx));   // a detached view's getters throw
    const JSBytes b = window ? ReadJSBytes(ctx, buffer) : JSBytes{};
    JS_FreeValue(ctx, buffer);   // the view keeps the buffer alive
    if (b.data && off + len <= static_cast<double>(b.size)) {
        out.data = b.data + static_cast<size_t>(off);
        out.size = static_cast<size_t>(len);
    }
    return true;
}

// The app's host callback with two strings and, when the script sent them,
// its bytes as an ArrayBuffer of the app's; its answer back in `ctx`: a
// string, or { json, bytes } when the app sent bytes (a string and an
// ArrayBuffer of the script's). JS_EXCEPTION (thrown in `ctx`) when it
// fails or answers with neither. A script with a runtime of its own shares no
// value with the app, so both ways the strings are copied. Bytes are copied
// once each way however the script runs: an ArrayBuffer of the app's context
// is not one of the script's (its instanceof fails), and the script may keep
// and change what it got. The copy into a capped runtime counts against its
// cap: past it the call fails as out of memory, as any allocation would.
::JSValue AskHost(JSContext* ctx, Run* run, ::JSValueConst kind, ::JSValueConst json, const Bytes* sent = nullptr) {
    const bool own = run->heap != nullptr;
    ::JSValue args[3] = {kind, json, JS_UNDEFINED};
    if (own) {
        const std::string k = Text(ctx, kind);
        const std::string j = Text(ctx, json);
        args[0] = JS_NewStringLen(run->app, k.data(), k.size());
        args[1] = JS_NewStringLen(run->app, j.data(), j.size());
    }
    const int argc = sent ? 3 : 2;
    if (sent) {
        args[2] = JS_NewArrayBufferCopy(run->app, sent->data, sent->size);
        if (JS_IsException(args[2])) {
            JS_FreeValue(run->app, JS_GetException(run->app));
            if (own) {
                JS_FreeValue(run->app, args[0]);
                JS_FreeValue(run->app, args[1]);
            }
            return JS_ThrowInternalError(ctx, "The app could not take %zu bytes.", sent->size);
        }
    }
    JSCallFailure failure;
    run->inHost++;
    ::JSValue out = SafeJSCall(run->app, run->host, JS_UNDEFINED, argc, args, "script host", &failure);
    run->inHost--;
    if (own) {
        JS_FreeValue(run->app, args[0]);
        JS_FreeValue(run->app, args[1]);
    }
    JS_FreeValue(run->app, args[2]);
    if (JS_IsException(out)) return JS_ThrowInternalError(ctx, "The app could not answer: %s", failure.message.c_str());
    if (JS_IsString(out)) {
        if (!own) return out;   // a string belongs to the runtime, not to a context
        const std::string text = Text(run->app, out);
        JS_FreeValue(run->app, out);
        return JS_NewStringLen(ctx, text.data(), text.size());
    }
    // { json, bytes }: the answer's text and its bytes.
    ::JSValue text = JS_IsObject(out) ? JS_GetPropertyStr(run->app, out, "json") : JS_UNDEFINED;
    ::JSValue bytes = JS_IsObject(out) ? JS_GetPropertyStr(run->app, out, "bytes") : JS_UNDEFINED;
    JS_FreeValue(run->app, out);
    Bytes back;
    const bool shaped = JS_IsString(text) && BytesOf(run->app, bytes, back);
    ::JSValue answer = JS_UNDEFINED;
    if (shaped) {
        const std::string t = Text(run->app, text);
        ::JSValue copy = JS_NewArrayBufferCopy(ctx, back.data, back.size);
        if (!JS_IsException(copy)) {
            answer = JS_NewObject(ctx);
            JS_SetPropertyStr(ctx, answer, "json", JS_NewStringLen(ctx, t.data(), t.size()));
            JS_SetPropertyStr(ctx, answer, "bytes", copy);
        } else {
            answer = JS_EXCEPTION;   // the script's runtime could not hold them: thrown in ctx
        }
    }
    JS_FreeValue(run->app, text);
    JS_FreeValue(run->app, bytes);
    if (!shaped) return JS_ThrowInternalError(ctx, "The app answered with neither text nor { json, bytes }.");
    return answer;
}

// host(kind, json, bytes?) inside the script: the app's callback with the
// same two strings and the bytes, and its answer back: a string, or
// { json, bytes } with an ArrayBuffer. The callback answers every failure as
// JSON, so a throw from it is the app's own fault, not the script's.
::JSValue Bridge(JSContext* ctx, ::JSValueConst, int argc, ::JSValueConst* argv, int, ::JSValue*) {
    Run* run = gRun;
    if (!run) return JS_ThrowInternalError(ctx, "The run has ended.");
    if (argc < 2 || !JS_IsString(argv[0]) || !JS_IsString(argv[1])) {
        return JS_ThrowTypeError(ctx, "host(kind, json, bytes?) takes two strings, then bytes.");
    }
    if (argc < 3 || JS_IsUndefined(argv[2])) return AskHost(ctx, run, argv[0], argv[1]);
    Bytes sent;
    if (!BytesOf(ctx, argv[2], sent)) return JS_ThrowTypeError(ctx, "host(kind, json, bytes): bytes is an ArrayBuffer, a typed array or a DataView.");
    return AskHost(ctx, run, argv[0], argv[1], &sent);
}

// A ReferenceError of any length: JS_ThrowReferenceError formats into a
// fixed buffer, and an import's message carries whole paths.
void ThrowImportError(JSContext* ctx, const std::string& message) {
    ::JSValue error = JS_NewError(ctx);
    JS_SetPropertyStr(ctx, error, "name", JS_NewString(ctx, "ReferenceError"));
    JS_SetPropertyStr(ctx, error, "message", JS_NewStringLen(ctx, message.data(), message.size()));
    JS_Throw(ctx, error);
}

// An import's name, from the importing module's: a relative path inside the
// script's folder, "/"-separated, with no "." or ".." left ("kit.js",
// "parts/hilt.js"). The main script is its bare file name, at the folder's
// top. Anything else is refused in words: a bare name, an absolute path, a
// URL, a path that climbs out of the folder.
char* NormalizeImport(JSContext* ctx, const char* base, const char* name, void*) noexcept {
    const std::string spec = name;
    if (spec.rfind("./", 0) != 0 && spec.rfind("../", 0) != 0) {
        ThrowImportError(ctx, "import \"" + spec + "\": a script imports a file beside it or under its folder, by a relative path such as \"./kit.js\".");
        return nullptr;
    }
    std::vector<std::string> parts;
    const std::string from = base;
    for (size_t at = 0, slash; (slash = from.find('/', at)) != std::string::npos; at = slash + 1) {
        parts.push_back(from.substr(at, slash - at));
    }
    size_t at = 0;
    while (at <= spec.size()) {
        size_t slash = spec.find('/', at);
        if (slash == std::string::npos) slash = spec.size();
        const std::string part = spec.substr(at, slash - at);
        at = slash + 1;
        if (part.empty() || part == ".") continue;
        if (part == "..") {
            if (parts.empty()) {
                ThrowImportError(ctx, "import \"" + spec + "\" from " + from + ": the file is outside the script's folder, and a script imports only from its own.");
                return nullptr;
            }
            parts.pop_back();
            continue;
        }
        if (part.find('\\') != std::string::npos || part.find(':') != std::string::npos) {
            ThrowImportError(ctx, "import \"" + spec + "\": a path is written with \"/\" and holds no drive or scheme.");
            return nullptr;
        }
        parts.push_back(part);
    }
    std::string out;
    for (const std::string& p : parts) out += (out.empty() ? "" : "/") + p;
    char* copy = static_cast<char*>(js_malloc(ctx, out.size() + 1));
    if (!copy) return nullptr;
    memcpy(copy, out.c_str(), out.size() + 1);
    return copy;
}

// An imported file's text, from the host ("source", its name), compiled as a
// module under that name so its errors carry its own lines.
JSModuleDef* LoadImport(JSContext* ctx, const char* name, void*) noexcept {
    Run* run = gRun;
    if (!run) {
        JS_ThrowInternalError(ctx, "The run has ended.");
        return nullptr;
    }
    ::JSValue kind = JS_NewString(ctx, "source");
    ::JSValue nameVal = JS_NewString(ctx, name);
    ::JSValue json = JS_JSONStringify(ctx, nameVal, JS_UNDEFINED, JS_UNDEFINED);
    JS_FreeValue(ctx, nameVal);
    ::JSValue answer = AskHost(ctx, run, kind, json);
    JS_FreeValue(ctx, kind);
    JS_FreeValue(ctx, json);
    if (JS_IsException(answer)) return nullptr;
    const std::string text = Text(ctx, answer);
    JS_FreeValue(ctx, answer);
    ::JSValue parsed = JS_ParseJSON(ctx, text.c_str(), text.size(), "<magerie run>");
    if (JS_IsException(parsed)) return nullptr;
    ::JSValue ok = JS_GetPropertyStr(ctx, parsed, "ok");
    const bool fine = JS_ToBool(ctx, ok) == 1;
    JS_FreeValue(ctx, ok);
    if (!fine) {
        const std::string error = TextProp(ctx, parsed, "error");
        JS_FreeValue(ctx, parsed);
        ThrowImportError(ctx, error);
        return nullptr;
    }
    const std::string source = TextProp(ctx, parsed, "value");
    JS_FreeValue(ctx, parsed);
    ::JSValue compiled = JS_Eval(ctx, source.c_str(), source.size(), name, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(compiled)) return nullptr;
    JSModuleDef* m = static_cast<JSModuleDef*>(JS_VALUE_GET_PTR(compiled));
    JS_FreeValue(ctx, compiled);
    return m;
}

::JSValue Failed(JSContext* app, const std::string& message, const std::string& stack, bool pastTime, bool pastMemory = false) {
    ::JSValue obj = JS_NewObject(app);
    JS_SetPropertyStr(app, obj, "ok", JS_FALSE);
    JS_SetPropertyStr(app, obj, "message", JS_NewStringLen(app, message.data(), message.size()));
    JS_SetPropertyStr(app, obj, "stack", JS_NewStringLen(app, stack.data(), stack.size()));
    JS_SetPropertyStr(app, obj, "pastTime", JS_NewBool(app, pastTime));
    JS_SetPropertyStr(app, obj, "pastMemory", JS_NewBool(app, pastMemory));
    return obj;
}

// What the script context threw, as `ex` (freed here). After the cap
// refused a block the cap is lifted, so the error's text can be read.
::JSValue ThrownValue(JSContext* app, JSContext* script, const Run& run, ::JSValue ex) {
    const bool pastMemory = run.heap && run.heap->hit;
    if (run.heap) run.heap->limit = 0;
    std::string message = TextProp(script, ex, "message");
    const std::string name = TextProp(script, ex, "name");
    const std::string stack = TextProp(script, ex, "stack");
    if (!JS_IsObject(ex)) message = Text(script, ex);
    if (!name.empty() && name != "Error") message = name + ": " + message;
    JS_FreeValue(script, ex);
    return Failed(app, message, stack, run.pastTime, pastMemory);
}

// What the script context threw, taken off it.
::JSValue Thrown(JSContext* app, JSContext* script, const Run& run) {
    return ThrownValue(app, script, run, JS_GetException(script));
}

// A module script: `runner.install()` puts the script's names on its global
// object, the module is evaluated (its imports through the loader), and
// `runner.finish(default export)` makes the result's text. No top-level
// await: the evaluation has settled when JS_EvalFunction returns.
::JSValue RunModule(JSContext* c, JSContext* sc, const Run& run, ::JSValueConst runner, const std::string& source, const std::string& name) {
    ::JSValue install = JS_GetPropertyStr(sc, runner, "install");
    ::JSValue done = JS_Call(sc, install, runner, 0, nullptr);
    JS_FreeValue(sc, install);
    if (JS_IsException(done)) return Thrown(c, sc, run);
    JS_FreeValue(sc, done);

    ::JSValue compiled = JS_Eval(sc, source.c_str(), source.size(), name.c_str(), JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(compiled)) return Thrown(c, sc, run);
    JSModuleDef* m = static_cast<JSModuleDef*>(JS_VALUE_GET_PTR(compiled));
    ::JSValue evaluated = JS_EvalFunction(sc, compiled);
    if (JS_IsException(evaluated)) return Thrown(c, sc, run);
    const JSPromiseStateEnum state = JS_PromiseState(sc, evaluated);
    if (state == JS_PROMISE_REJECTED) {
        ::JSValue reason = JS_PromiseResult(sc, evaluated);
        JS_FreeValue(sc, evaluated);
        return ThrownValue(c, sc, run, reason);
    }
    JS_FreeValue(sc, evaluated);
    if (state == JS_PROMISE_PENDING) return Failed(c, "The script awaits at its top level, and a script does not wait.", "", run.pastTime);

    ::JSValue ns = JS_GetModuleNamespace(sc, m);
    if (JS_IsException(ns)) return Thrown(c, sc, run);
    ::JSValue value = JS_GetPropertyStr(sc, ns, "default");
    JS_FreeValue(sc, ns);
    if (JS_IsException(value)) return Thrown(c, sc, run);
    ::JSValue finish = JS_GetPropertyStr(sc, runner, "finish");
    ::JSValue out = JS_Call(sc, finish, runner, 1, &value);
    JS_FreeValue(sc, finish);
    JS_FreeValue(sc, value);
    if (JS_IsException(out)) return Thrown(c, sc, run);
    const std::string text = JS_IsString(out) ? Text(sc, out) : std::string();
    JS_FreeValue(sc, out);
    ::JSValue result = JS_NewObject(c);
    JS_SetPropertyStr(c, result, "ok", JS_TRUE);
    JS_SetPropertyStr(c, result, "result", JS_NewStringLen(c, text.data(), text.size()));
    return result;
}

// A script's own runtime keeps its stack small: it starts on the app's
// stack, deep in a tool call, and a runaway recursion throws a RangeError
// in the script rather than reaching the end of the thread's stack.
constexpr size_t kOwnStackBytes = 256 * 1024;

} // namespace

void ScriptRunBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    auto ns = runtime.NewObject();

    // run({ prelude, source, name, host, timeoutMs? }):
    //   { ok: true, result: string } | { ok: false, message, stack, pastTime }
    // `prelude` is JS text that evaluates to a function taking the bridge and
    // returning the runner; `source` is JS text that evaluates to the
    // script's function, compiled under the file name `name` so its errors
    // carry the script's own lines; the runner is called with that function
    // and returns a string. `host(kind, json, bytes?)` is called in the
    // app's context for each bridge call and returns a string, or
    // { json, bytes } to send bytes back (AskHost). With `module: true` the
    // source is the script as written, an ES module whose `import`s are
    // files of its folder (NormalizeImport, LoadImport), and its default
    // export is the result. With `memoryLimitBytes` the script runs in a
    // runtime of its own, capped at that many bytes: past it the run fails
    // with `pastMemory`, and every outcome carries `peakBytes`.
    ns.SetProperty("run", runtime.NewFunction("script.run",
        [](JSContext* c, int argc, ::JSValue* argv) -> JSValue {
            if (argc < 1 || !JS_IsObject(argv[0])) return JSValue(c, JS_ThrowTypeError(c, "script.run takes an options object."));
            if (gRun) return JSValue(c, Failed(c, "A script is already running.", "", false));

            const std::string prelude = TextProp(c, argv[0], "prelude");
            const std::string source = TextProp(c, argv[0], "source");
            ::JSValue moduleVal = JS_GetPropertyStr(c, argv[0], "module");
            const bool isModule = JS_ToBool(c, moduleVal) == 1;
            JS_FreeValue(c, moduleVal);
            std::string name = TextProp(c, argv[0], "name");
            if (name.empty()) name = "script.js";
            ::JSValue host = JS_GetPropertyStr(c, argv[0], "host");
            if (!JS_IsFunction(c, host)) {
                JS_FreeValue(c, host);
                return JSValue(c, JS_ThrowTypeError(c, "script.run needs a host function."));
            }
            double timeoutMs = 0;
            ::JSValue t = JS_GetPropertyStr(c, argv[0], "timeoutMs");
            if (JS_IsNumber(t)) JS_ToFloat64(c, &timeoutMs, t);
            JS_FreeValue(c, t);
            double memoryLimit = 0;
            ::JSValue m = JS_GetPropertyStr(c, argv[0], "memoryLimitBytes");
            if (JS_IsNumber(m)) JS_ToFloat64(c, &memoryLimit, m);
            JS_FreeValue(c, m);

            // With a memory cap, a runtime of the script's own: its heap is
            // counted and capped apart from the app's, and freed whole.
            Heap heap;
            ::JSRuntime* own = nullptr;
            if (memoryLimit > 0) {
                heap.limit = static_cast<size_t>(memoryLimit);
                own = JS_NewRuntime2(&kHeapFunctions, &heap);
                if (own) {
                    JS_SetMaxStackSize(own, kOwnStackBytes);
                    JS_SetInterruptHandler(own, OwnPastTime, nullptr);
                }
            }

            JSRuntime* owner = JSRuntime::From(c);
            JSContext* sc = (memoryLimit > 0 && !own) ? nullptr : JS_NewContext(own ? own : JS_GetRuntime(c));
            if (!sc || !owner) {
                if (sc) JS_FreeContext(sc);
                if (own) JS_FreeRuntime(own);
                JS_FreeValue(c, host);
                return JSValue(c, Failed(c, "The script's context could not be made.", "", false));
            }

            Run run;
            run.app = c;
            run.host = host;
            run.heap = own ? &heap : nullptr;
            if (timeoutMs > 0) {
                run.timed = true;
                run.deadline = std::chrono::steady_clock::now() +
                               std::chrono::microseconds(static_cast<long long>(timeoutMs * 1000.0));
            }

            ::JSValue result = JS_UNDEFINED;
            ::JSValue make = JS_Eval(sc, prelude.c_str(), prelude.size(), "<magerie run>", JS_EVAL_TYPE_GLOBAL);
            ::JSValue bridge = JS_UNDEFINED;
            ::JSValue runner = JS_UNDEFINED;
            ::JSValue body = JS_UNDEFINED;
            if (JS_IsException(make)) {
                result = Thrown(c, sc, run);
            } else {
                // The bridge is live from here: the prelude asks the host as it sets up.
                gRun = &run;
                if (!own) owner->SetInterruptCheck(PastTime, nullptr);
                ::JSRuntime* rt = own ? own : JS_GetRuntime(c);
                JS_SetModuleLoaderFunc(rt, NormalizeImport, LoadImport, nullptr);
                bridge = NewGuardedCFunctionData(sc, Bridge, "host", 3, 0, nullptr);
                runner = JS_Call(sc, make, JS_UNDEFINED, 1, &bridge);
                if (JS_IsException(runner)) {
                    result = Thrown(c, sc, run);
                } else if (isModule) {
                    result = RunModule(c, sc, run, runner, source, name);
                } else {
                    body = JS_Eval(sc, source.c_str(), source.size(), name.c_str(), JS_EVAL_TYPE_GLOBAL);
                    if (JS_IsException(body)) {
                        result = Thrown(c, sc, run);
                    } else {
                        ::JSValue out = JS_Call(sc, runner, JS_UNDEFINED, 1, &body);
                        if (JS_IsException(out)) {
                            result = Thrown(c, sc, run);
                        } else {
                            const std::string text = JS_IsString(out) ? Text(sc, out) : std::string();
                            JS_FreeValue(sc, out);
                            result = JS_NewObject(c);
                            JS_SetPropertyStr(c, result, "ok", JS_TRUE);
                            JS_SetPropertyStr(c, result, "result", JS_NewStringLen(c, text.data(), text.size()));
                        }
                    }
                }
                JS_SetModuleLoaderFunc(rt, nullptr, nullptr, nullptr);
                if (!own) owner->SetInterruptCheck(nullptr, nullptr);
                gRun = nullptr;
            }

            JS_FreeValue(sc, body);
            JS_FreeValue(sc, runner);
            JS_FreeValue(sc, bridge);
            JS_FreeValue(sc, make);
            JS_FreeContext(sc);
            if (own) {
                JS_FreeRuntime(own);
                // The most the script's runtime held at once, its own
                // bookkeeping included: what a call costs in memory.
                // What it still held once freed: 0, or a value the run leaked.
                if (JS_IsObject(result)) {
                    JS_SetPropertyStr(c, result, "peakBytes", JS_NewFloat64(c, static_cast<double>(heap.peak)));
                    JS_SetPropertyStr(c, result, "leftBytes", JS_NewFloat64(c, static_cast<double>(heap.live)));
                }
            }
            JS_FreeValue(c, host);
            return JSValue(c, result);
        }));

    magerieNS.SetProperty("script", std::move(ns));
}

} // namespace magerie
