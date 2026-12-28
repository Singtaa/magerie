// The binding states the JS runtime owns (#926 A6): the one list that creates
// them, whose reverse is the order JSRuntime::DestroyStates destroys them in,
// and its test hooks (test-only, magerie-testing.d.ts): that order, and the
// slot mechanism on a scratch runtime. js/tests/binding-state-teardown.test.tsx
// pins both to App's teardown list before A6. ElementBindings::Register calls
// both functions.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/bindings/ActionLogBindings.h"
#include "scripting/bindings/BlobStoreBindings.h"
#include "scripting/bindings/CanvasBindings.h"
#include "scripting/bindings/DialogBindings.h"
#include "scripting/bindings/DocumentBindings.h"
#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/FileSystemBindings.h"
#include "scripting/bindings/GraphBindings.h"
#include "scripting/bindings/HTTPBindings.h"
#include "scripting/bindings/MCPBindings.h"
#include "scripting/bindings/PipelineBindings.h"
#include "scripting/bindings/ProgressBindings.h"
#include "scripting/bindings/SessionBindings.h"
#include "scripting/bindings/SettingsBindings.h"
#include "scripting/bindings/UpdaterBindings.h"
#include "scripting/bindings/VoiceBindings.h"
#include "scripting/bindings/WebSocketBindings.h"
#include "scripting/bindings/WebpageBindings.h"
#include "scripting/bindings/WebVideoBindings.h"
#include "scripting/JSRuntime.h"
#include "scripting/HeldCallback.h"
#include "scripting/JSCallSafe.h"
#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/RuntimeLedger.h"
#include "scripting/bindings/BindingServices.h"
#include "actions/ActionLog.h"
#include "graph/GraphCore.h"
#include "pipeline/Pipeline.h"
#include "renderer/TextureRegistry.h"
#include "elements/BoxElement.h"
#include <array>
#include <atomic>
#include <memory>
#include <string>
#include <vector>

namespace magerie {
namespace internal {

void CreateBindingStates(JSRuntime& runtime) {
    // Last created, first destroyed. Held callbacks go last of all (#828).
    runtime.CreateState<HeldCallbackState>();
    // What the script owns natively goes next to last, after every other
    // state has let go of its callbacks (#1092).
    runtime.CreateState<RuntimeLedger>(runtime);
    runtime.CreateState<ElementBindingState>();
    runtime.CreateState<PipelineBindingState>();
    runtime.CreateState<SessionBindingState>();
    runtime.CreateState<ActionLogBindingState>();
    runtime.CreateState<GraphBindingState>();
    runtime.CreateState<CanvasBindingState>();
    runtime.CreateState<BlobStoreBindingState>();
    runtime.CreateState<SettingsBindingState>();
    runtime.CreateState<FileSystemBindingState>();
    runtime.CreateState<DocumentBindingState>();
    runtime.CreateState<UpdaterBindingState>();
    runtime.CreateState<ProgressBindingState>();
    runtime.CreateState<HTTPBindingState>();
    runtime.CreateState<WebpageBindingState>();
    runtime.CreateState<WebVideoBindingState>();
    runtime.CreateState<MCPBindingState>();
    runtime.CreateState<WebSocketBindingState>();
    runtime.CreateState<DialogBindingState>();
    runtime.CreateState<VoiceLinkBindingState>();
}

// _bindingStateSlotSelfTestForTests' states: each logs its name when it goes.
template <char Name>
struct SlotProbe {
    static constexpr char kNameChars[2] = {Name, 0};
    static constexpr const char* kName = kNameChars;
    std::vector<std::string>& log;
    explicit SlotProbe(std::vector<std::string>& l) : log(l) {}
    ~SlotProbe() { log.push_back(kName); }
};
using SlotProbeA = SlotProbe<'A'>;
using SlotProbeB = SlotProbe<'B'>;
using SlotProbeC = SlotProbe<'C'>;

void RegisterBindingStateTestAPIs(JSRuntime& runtime, JSValue& magerie) {
    SetTestOnlyProperty(magerie, "_bindingStateTeardownOrderForTests", runtime.NewFunction("_bindingStateTeardownOrderForTests",
        [](JSContext* c, int, ::JSValue*) {
            JSRuntime* rt = JSRuntime::From(c);
            ::JSValue arr = JS_NewArray(c);
            if (rt) {
                uint32_t i = 0;
                for (const char* name : rt->StateTeardownOrder()) JS_SetPropertyUint32(c, arr, i++, JS_NewString(c, name));
            }
            return JSValue(c, arr);
        }));

    SetTestOnlyProperty(magerie, "_bindingStateSlotSelfTestForTests", runtime.NewFunction("_bindingStateSlotSelfTestForTests",
        [](JSContext* c, int, ::JSValue*) {
            std::vector<std::string> log;
            JSRuntime scratch;
            scratch.CreateState<SlotProbeA>(log);
            scratch.CreateState<SlotProbeB>(log);
            scratch.CreateState<SlotProbeC>(log);
            const std::vector<const char*> predicted = scratch.StateTeardownOrder();
            scratch.DestroyStates();
            const bool foundAfter = scratch.FindState<SlotProbeA>() || scratch.FindState<SlotProbeB>() || scratch.FindState<SlotProbeC>();
            auto toArray = [c](const auto& names) {
                ::JSValue arr = JS_NewArray(c);
                uint32_t i = 0;
                for (const auto& n : names) JS_SetPropertyUint32(c, arr, i++, JS_NewString(c, std::string(n).c_str()));
                return arr;
            };
            ::JSValue result = JS_NewObject(c);
            JS_SetPropertyStr(c, result, "predicted", toArray(predicted));
            JS_SetPropertyStr(c, result, "destroyed", toArray(log));
            JS_SetPropertyStr(c, result, "foundAfter", JS_NewBool(c, foundAfter));
            return JSValue(c, result);
        }));

    // #1096: whether an exception is pending in this runtime (not taking it),
    // and the throws SafeJSCall took and logged: their count, the last one's
    // name and message.
    SetTestOnlyProperty(magerie, "_jsCallStateForTests", runtime.NewFunction("_jsCallStateForTests",
        [](JSContext* c, int, ::JSValue*) {
            const JSCallThrows t = JSCallThrowsForTests();
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "pending", JS_NewBool(c, JS_HasException(c)));
            JS_SetPropertyStr(c, obj, "throws", JS_NewFloat64(c, (double)t.count));
            JS_SetPropertyStr(c, obj, "lastWhat", JS_NewStringLen(c, t.lastWhat.data(), t.lastWhat.size()));
            JS_SetPropertyStr(c, obj, "lastMessage", JS_NewStringLen(c, t.lastMessage.data(), t.lastMessage.size()));
            return JSValue(c, obj);
        }));

    // A JS reload with a decode in flight (#828): a scratch runtime with the
    // real GPU bindings starts an async image load, then is torn down the way
    // App::TearDownJavaScript does it (states, then the runtime) before the
    // decode's completion runs. That completion must call nothing. Returns the
    // calls the scratch callback has had so far (it bumps a counter here).
    static std::atomic<int> s_reloadProbeCalls{0};
    SetTestOnlyProperty(magerie, "_heldCallbackReloadProbeForTests", runtime.NewFunction("_heldCallbackReloadProbeForTests",
        [](JSContext* c, int, ::JSValue*) {
            auto scratch = std::make_unique<JSRuntime>();
            scratch->Initialize();
            scratch->SetServices(JSRuntime::Services(c));
            JSValue ns = scratch->NewObject();
            GPUBindings::Register(*scratch, ns);
            scratch->SetGlobal("magerie", std::move(ns));
            scratch->SetGlobal("__called", scratch->NewFunction("__called", [](JSContext* sc, int, ::JSValue*) {
                s_reloadProbeCalls.fetch_add(1);
                return JSValue(sc, JS_UNDEFINED);
            }));
            static int s_probe = 0;
            scratch->Evaluate("magerie.gpu.loadImageFromBytesAsync(new Uint8Array([1, 2, 3, 4]).buffer, "
                              "'held-callback-probe-" + std::to_string(++s_probe) + "', () => __called())");
            scratch->DestroyStates();
            scratch.reset();
            return JSValue(c, JS_NewInt32(c, s_reloadProbeCalls.load()));
        }));
    // A runtime torn down with the heap's usual holders in it (#1092): JS
    // cycles, a pending timer, an interval and a frame callback. With
    // strayHold, native code also keeps one object past the teardown, the way
    // a binding that forgot to free would; with leaveThrown, a script throws
    // and nobody takes the exception. Returns the teardown's report.
    SetTestOnlyProperty(magerie, "_runtimeTeardownProbeForTests", runtime.NewFunction("_runtimeTeardownProbeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            const bool strayHold = argc > 0 && JS_ToBool(c, argv[0]);
            const bool leaveThrown = argc > 1 && JS_ToBool(c, argv[1]);
            JSRuntime::TeardownReport report;
            {
                JSRuntime scratch;
                scratch.Initialize();
                scratch.Evaluate("globalThis.a = {}; globalThis.b = { a }; a.b = b;"
                                 "setTimeout(() => a, 1e9); setInterval(() => b, 1e9); requestAnimationFrame(() => a)");
                // A native caller that drops a call's exception without taking
                // it (m88's golden: the MCP request path) leaves it pending in
                // the context, and its stack holds what was running.
                if (leaveThrown) {
                    JSValue holder = scratch.Evaluate("(function holder() { const keep = a; throw new Error('left pending') })");
                    ::JSValue dropped = JS_Call(scratch.GetContext(), holder.Raw(), JS_UNDEFINED, 0, nullptr);
                    JS_FreeValue(scratch.GetContext(), dropped);
                }
                JSContext* sc = scratch.GetContext();
                ::JSValue stray = JS_UNDEFINED;
                if (strayHold) {
                    ::JSValue global = JS_GetGlobalObject(sc);
                    stray = JS_GetPropertyStr(sc, global, "a");
                    JS_FreeValue(sc, global);
                }
                scratch.Shutdown();
                report = JSRuntime::LastTeardownForTests();
                // A kept runtime is still valid memory: let go of the stray.
                if (strayHold && !report.freed) JS_FreeValue(sc, stray);
            }
            ::JSValue o = JS_NewObject(c);
            JS_SetPropertyStr(c, o, "freed", JS_NewBool(c, report.freed));
            JS_SetPropertyStr(c, o, "objectsLeft", JS_NewFloat64(c, (double)report.objectsLeft));
            JS_SetPropertyStr(c, o, "bytesLeft", JS_NewFloat64(c, (double)report.bytesLeft));
            JS_SetPropertyStr(c, o, "rootsHeld", JS_NewInt32(c, report.rootsHeld));
            return JSValue(c, o);
        }));
    // The same, with the app's own bindings (#1092): a scratch runtime set up
    // the way App::InitializeJavaScript sets one up (every namespace, the
    // element prototypes, a wrapped root that outlives the script, a child
    // under it with a JS handler), torn down through the teardown
    // App::TearDownJavaScript runs. Whatever native code still holds at that
    // point keeps the context, and with it the whole heap. What the script
    // owned natively goes too: a texture it holds, an output in its
    // pipeline's cache, the graph, pipeline and action log it made. The
    // registries outlive the runtime, so each count must come back. A
    // texture id passed in stands for one the caller (the next script)
    // holds: the scratch script retains it twice, once for its pipeline's
    // cache, and its teardown must give back those two and no more.
    SetTestOnlyProperty(magerie, "_appRuntimeTeardownProbeForTests", runtime.NewFunction("_appRuntimeTeardownProbeForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            std::string shared;
            if (argc >= 1 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) { shared = s; JS_FreeCString(c, s); }
            }
            const BindingServices* svc = JSRuntime::Services(c);
            auto counts = [svc] {
                size_t logs = 0;
                if (svc && svc->actionLogs) svc->actionLogs->ForEach([&](ActionLog&) { ++logs; });
                return std::array<double, 4>{
                    (double)(svc && svc->textures ? svc->textures->GetTextureCount() : 0),
                    (double)(svc && svc->graphs ? svc->graphs->Size() : 0),
                    (double)(svc && svc->pipelines ? svc->pipelines->Size() : 0), (double)logs };
            };
            const auto before = counts();
            std::array<double, 4> during{};
            JSRuntime::TeardownReport report;
            auto root = std::make_shared<BoxElement>();   // App::_root survives a reload
            {
                JSRuntime scratch;
                scratch.Initialize();
                scratch.SetAppContext(JSRuntime::GetAppContext(c));
                scratch.SetServices(JSRuntime::Services(c));
                ElementBindings::Register(scratch);
                scratch.SetGlobal("root", ElementBindings::WrapElement(scratch, root));
                scratch.SetGlobal("shared", JSValue(scratch.GetContext(), JS_NewString(scratch.GetContext(), shared.c_str())));
                scratch.Evaluate("const child = magerie.createBoxElement(); globalThis.a = { root, child };"
                                 "child.a = a; child.setOnPointerDown(() => a); root.addChild(child);"
                                 "globalThis.held = magerie.gpu.createBlankTexture(4, 4, 0, 0, 0, 1);"
                                 "const cached = magerie.gpu.createBlankTexture(4, 4, 0, 0, 0, 1);"
                                 "const p = magerie.pipeline.create();"
                                 "p.cacheSet('probe-key', 'probe-node', [{ portId: 'out', textureId: cached, valueJson: '', byteSize: 64 }], 64);"
                                 "globalThis.made = { p, g: magerie.graph.create(), l: magerie.actionLog.create() };"
                                 "if (shared) { magerie.gpu.retainTexture(shared); magerie.gpu.retainTexture(shared);"
                                 "  p.cacheSet('probe-shared', 'probe-node-2', [{ portId: 'out', textureId: shared, valueJson: '', byteSize: 64 }], 64) }");
                during = counts();
                ElementBindings::Unregister(scratch, root.get());
                scratch.Shutdown();
                report = JSRuntime::LastTeardownForTests();
            }
            ::JSValue o = JS_NewObject(c);
            JS_SetPropertyStr(c, o, "freed", JS_NewBool(c, report.freed));
            JS_SetPropertyStr(c, o, "objectsLeft", JS_NewFloat64(c, (double)report.objectsLeft));
            JS_SetPropertyStr(c, o, "bytesLeft", JS_NewFloat64(c, (double)report.bytesLeft));
            JS_SetPropertyStr(c, o, "rootsHeld", JS_NewInt32(c, report.rootsHeld));
            const auto after = counts();
            const char* names[4] = { "texturesLeft", "graphsLeft", "pipelinesLeft", "actionLogsLeft" };
            const char* made[4] = { "texturesMade", "graphsMade", "pipelinesMade", "actionLogsMade" };
            for (int i = 0; i < 4; ++i) {
                JS_SetPropertyStr(c, o, names[i], JS_NewFloat64(c, after[i] - before[i]));
                JS_SetPropertyStr(c, o, made[i], JS_NewFloat64(c, during[i] - before[i]));
            }
            return JSValue(c, o);
        }));
    // What a binding left pending in this runtime (#1093), taken so the next
    // case starts clean: its message, or "".
    SetTestOnlyProperty(magerie, "_takePendingExceptionForTests", runtime.NewFunction("_takePendingExceptionForTests",
        [](JSContext* c, int, ::JSValue*) {
            if (!JS_HasException(c)) return JSValue(c, JS_NewString(c, ""));
            ::JSValue e = JS_GetException(c);
            const char* s = JS_ToCString(c, e);
            ::JSValue out = JS_NewString(c, s ? s : "(an exception with no message)");
            if (s) JS_FreeCString(c, s);
            JS_FreeValue(c, e);
            return JSValue(c, out);
        }));
    // Another window's Voice Notes: a runtime of its own cancels and closes, with no talk of its own.
    SetTestOnlyProperty(magerie, "_cancelVoiceInOtherRuntimeForTests", runtime.NewFunction("_cancelVoiceInOtherRuntimeForTests",
        [](JSContext* c, int, ::JSValue*) {
            JSRuntime other;
            other.Initialize();
            JSValue ns = other.NewObject();
            VoiceBindings::Register(other, ns);
            other.SetGlobal("otherWindow", std::move(ns));
            const bool ran = other.Evaluate("otherWindow.voice.cancel(); 7").IsNumber();
            other.Shutdown();
            return JSValue(c, JS_NewBool(c, ran));
        }));
    SetTestOnlyProperty(magerie, "_heldCallbackCountsForTests", runtime.NewFunction("_heldCallbackCountsForTests",
        [](JSContext* c, int, ::JSValue*) {
            const HeldCallbackCounts k = HeldCallbackCountsForTests();
            ::JSValue o = JS_NewObject(c);
            JS_SetPropertyStr(c, o, "calls", JS_NewInt32(c, s_reloadProbeCalls.load()));
            JS_SetPropertyStr(c, o, "lateAfterTeardown", JS_NewFloat64(c, (double)k.lateAfterTeardown));
            JS_SetPropertyStr(c, o, "freedAtTeardown", JS_NewFloat64(c, (double)k.freedAtTeardown));
            return JSValue(c, o);
        }));
}

} // namespace internal
} // namespace magerie
