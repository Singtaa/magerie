#pragma once

#include "scripting/JSRuntime.h"
#include "scripting/JSBoundary.h"
#include "elements/Element.h"
#include "elements/BoxElement.h"
#include "elements/TextElement.h"
#include "elements/TextInputElement.h"
#include "elements/PathElement.h"
#include "elements/ImageElement.h"
#include "elements/IconElement.h"
#include "elements/GridElement.h"
#include "elements/RulerElement.h"
#include "elements/KeyBandElement.h"
#include "elements/PixelGridElement.h"
#include "elements/TerminalElement.h"
#include "elements/SpreadsheetElement.h"
#include "elements/MeshViewElement.h"
#include "input/KeyboardEvent.h"
#include "input/InputDispatch.h"
#include <functional>
#include <memory>
#include <unordered_map>
#include <vector>

namespace magerie {

// Forward declaration
class App;

// Per-runtime state for element bindings, owned by the JSRuntime
// (BindingStates.cpp): created first, so destroyed last.
struct ElementBindingState {
    static constexpr const char* kName = "ElementBindingState";
    // Element storage keyed by opaque ID stored in JS object
    std::unordered_map<uint64_t, std::shared_ptr<Element>> elements;
    // Reverse index so unmount can release the strong ref in O(1)
    // (UnregisterElementAndDescendants only has the Element*). (#287 item 16)
    std::unordered_map<Element*, uint64_t> elementIds;
    // Unmounted elements awaiting destruction. A pointer-event handler can
    // unmount its OWN element mid-dispatch (click -> setState -> synchronous
    // reconciler flush -> removeChild): freeing immediately would destroy
    // the std::function whose lambda body is still executing (its captures
    // die under it) and free `this` while DispatchPointerEvent still walks
    // it. Destruction is deferred to the top of the next App::Update tick,
    // where no dispatch is ever on the stack. (#287 item 16)
    std::vector<std::shared_ptr<Element>> pendingRelease;
    uint64_t nextElementId = 1;

    // TestID registry
    std::unordered_map<std::string, std::shared_ptr<Element>> elementsByTestId;
    std::unordered_map<std::string, ::JSValue> jsWrappersByTestId;

    // Class prototypes (per-JSContext)
    ::JSValue elementProto = JS_UNDEFINED;
    ::JSValue boxElementProto = JS_UNDEFINED;
    ::JSValue textElementProto = JS_UNDEFINED;
    ::JSValue textInputElementProto = JS_UNDEFINED;
    ::JSValue pathElementProto = JS_UNDEFINED;
    ::JSValue imageElementProto = JS_UNDEFINED;
    ::JSValue iconElementProto = JS_UNDEFINED;
    ::JSValue gridElementProto = JS_UNDEFINED;
    ::JSValue rulerElementProto = JS_UNDEFINED;
    ::JSValue keyBandElementProto = JS_UNDEFINED;
    ::JSValue pixelGridElementProto = JS_UNDEFINED;
    ::JSValue terminalElementProto = JS_UNDEFINED;
    ::JSValue spreadsheetElementProto = JS_UNDEFINED;
    ::JSValue meshViewElementProto = JS_UNDEFINED;

    // Global key handler for shortcut interception
    struct {
        JSContext* ctx = nullptr;
        ::JSValue callback = JS_UNDEFINED;

        void Clear() {
            if (ctx && !JS_IsUndefined(callback)) {
                JS_FreeValue(ctx, callback);
            }
            ctx = nullptr;
            callback = JS_UNDEFINED;
        }
    } globalKeyHandler;

    // Global modifier observer — fires whenever the modifier mask changes,
    // including modifier-only press/release that doesn't go through
    // setGlobalKeyHandler. Non-consuming (no return value). Used by the
    // tooltip HUD to refresh detail mode while hovering.
    struct {
        JSContext* ctx = nullptr;
        ::JSValue callback = JS_UNDEFINED;

        void Clear() {
            if (ctx && !JS_IsUndefined(callback)) {
                JS_FreeValue(ctx, callback);
            }
            ctx = nullptr;
            callback = JS_UNDEFINED;
        }
    } globalModifierObserver;

    // File drop callback from JS
    struct {
        JSContext* ctx = nullptr;
        ::JSValue callback = JS_UNDEFINED;

        void Clear() {
            if (ctx && !JS_IsUndefined(callback)) {
                JS_FreeValue(ctx, callback);
            }
            ctx = nullptr;
            callback = JS_UNDEFINED;
        }
    } fileDropHandler;

    // Fullscreen state change callback from JS
    struct {
        JSContext* ctx = nullptr;
        ::JSValue callback = JS_UNDEFINED;

        void Clear() {
            if (ctx && !JS_IsUndefined(callback)) {
                JS_FreeValue(ctx, callback);
            }
            ctx = nullptr;
            callback = JS_UNDEFINED;
        }
    } fullScreenChangeHandler;

    // The window gaining or losing focus, magerie.onWindowFocusChange
    struct {
        JSContext* ctx = nullptr;
        ::JSValue callback = JS_UNDEFINED;

        void Clear() {
            if (ctx && !JS_IsUndefined(callback)) {
                JS_FreeValue(ctx, callback);
            }
            ctx = nullptr;
            callback = JS_UNDEFINED;
        }
    } windowFocusHandler;

    // The pen's end changing (#899), magerie.onPenEndChange
    struct {
        JSContext* ctx = nullptr;
        ::JSValue callback = JS_UNDEFINED;

        void Clear() {
            if (ctx && !JS_IsUndefined(callback)) {
                JS_FreeValue(ctx, callback);
            }
            ctx = nullptr;
            callback = JS_UNDEFINED;
        }
    } penEndChangeHandler;

    // Menu command bridge — lets the native menu dispatch + validate JS commands
    // by type (the macOS Edit menu -> graph.undo/copy/...). `handler` runs the
    // command; `validator` reports whether it's currently enabled (for
    // validateMenuItem:). Both are set together by the JS app shell.
    struct {
        JSContext* ctx = nullptr;
        ::JSValue handler = JS_UNDEFINED;    // (type: string) => void
        ::JSValue validator = JS_UNDEFINED;  // (type: string) => boolean

        void Clear() {
            if (ctx) {
                if (!JS_IsUndefined(handler)) JS_FreeValue(ctx, handler);
                if (!JS_IsUndefined(validator)) JS_FreeValue(ctx, validator);
            }
            ctx = nullptr;
            handler = JS_UNDEFINED;
            validator = JS_UNDEFINED;
        }
    } menuCommandBridge;

    // Input dispatch runner (#784, input/InputDispatch.h). JS registers
    // `(kind, run, defersEffects, nested, agent) => commits`, which calls
    // `run` inside one React batch and returns how many commits it made.
    // `agent`: the dispatch is an agent's event that an agent request posted
    // to the OS queue (PostedInputScope), so it runs after the request.
    // RunInputDispatch hands it `runThunk`, one persistent native function
    // that runs the dispatch parked in `pending`, so a dispatch allocates no
    // JS function. `depth` > 0 means a dispatch is already inside a batch: a
    // nested one runs as part of it, except at `injectDepth`
    // (InjectedInputScope), where it runs as its own step.
    struct InputDispatchRunner {
        JSContext* ctx = nullptr;
        ::JSValue runner = JS_UNDEFINED;
        ::JSValue runThunk = JS_UNDEFINED;
        int depth = 0;
        int injectDepth = -1;
        // Agent requests running now (InputDispatch::AgentRequest).
        int agentRequests = 0;
        // Agent-posted events running now (PostedInputScope).
        int agentPosted = 0;
        const std::function<void()>* pending = nullptr;
        bool pendingRan = false;

        // Per kind, dumped by MAGERIE_INPUT_STATS=<file> at Cleanup.
        struct Stats {
            uint64_t dispatches = 0;
            uint64_t committed = 0;   // dispatches that made at least one commit
            uint64_t multi = 0;       // ... two or more
            uint64_t commits = 0;
            uint64_t nested = 0;      // dispatches that ran as their own step inside another
            int32_t max = 0;
        };
        Stats stats[static_cast<int>(InputDispatch::Count)];

        void Clear() {
            if (ctx) {
                if (!JS_IsUndefined(runner)) JS_FreeValue(ctx, runner);
                if (!JS_IsUndefined(runThunk)) JS_FreeValue(ctx, runThunk);
            }
            ctx = nullptr;
            runner = JS_UNDEFINED;
            runThunk = JS_UNDEFINED;
        }
    } inputDispatch;

    // Per-context values reused when building JS PointerEvent objects (#377).
    // The hot path (pointermove during a drag, dispatched once per handler in
    // the bubble path) must not allocate a fresh stopPropagation closure
    // and a fresh pointerType string on EVERY event: GC churn that can
    // trigger a QuickJS cycle sweep mid-drag. The stopPropagation closure only
    // touches `this`, so a single shared closure is correct for every event
    // object; the three pointerType strings are immutable constants. Built
    // lazily on first use, freed in ElementBindings::Cleanup.
    struct PointerEventShared {
        bool ready = false;
        ::JSValue stopPropagationFn = JS_UNDEFINED;
        ::JSValue passThroughFn = JS_UNDEFINED;
        ::JSValue typeMouse = JS_UNDEFINED;
        ::JSValue typeTouch = JS_UNDEFINED;
        ::JSValue typePen = JS_UNDEFINED;

        void Init(JSContext* ctx) {
            if (ready) return;
            stopPropagationFn = NewGuardedCFunction(ctx,
                [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
                    JS_SetPropertyStr(c, thisVal, "_stopped", JS_NewBool(c, true));
                    return JS_UNDEFINED;
                }, "stopPropagation", 0);
            passThroughFn = NewGuardedCFunction(ctx,
                [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
                    JS_SetPropertyStr(c, thisVal, "_passThrough", JS_NewBool(c, true));
                    return JS_UNDEFINED;
                }, "passThrough", 0);
            typeMouse = JS_NewString(ctx, "mouse");
            typeTouch = JS_NewString(ctx, "touch");
            typePen = JS_NewString(ctx, "pen");
            ready = true;
        }

        void Clear(JSContext* ctx) {
            if (!ready) return;
            JS_FreeValue(ctx, stopPropagationFn);
            JS_FreeValue(ctx, passThroughFn);
            JS_FreeValue(ctx, typeMouse);
            JS_FreeValue(ctx, typeTouch);
            JS_FreeValue(ctx, typePen);
            stopPropagationFn = JS_UNDEFINED;
            passThroughFn = JS_UNDEFINED;
            typeMouse = JS_UNDEFINED;
            typeTouch = JS_UNDEFINED;
            typePen = JS_UNDEFINED;
            ready = false;
        }
    } pointerEventShared;
};

// Manages the mapping between JS objects and native Element instances
class ElementBindings {
public:
    // Register all element-related bindings on the global object
    static void Register(JSRuntime& runtime);

    // Get App instance from JSContext (via JSRuntime opaque pointer)
    static App* GetApp(JSContext* ctx);

    // Cleanup - must be called before JSRuntime shutdown
    static void Cleanup(JSContext* ctx);

    // Undoes Register: the one JS teardown a reload and a window close share
    // (App::TearDownJavaScript). The element tree under root goes (root itself
    // stays for the next script), then the wrappers and prototypes (Cleanup),
    // then every binding state, all while the context lives, so the runtime
    // freed next holds nothing native code still points at (#1092).
    static void Unregister(JSRuntime& runtime, Element* root);

    // Destroys the elements unmounted since the last call (pendingRelease).
    // App::Update and App::Service call it, where no dispatch is on the stack.
    static void ReleaseUnmounted(JSRuntime* runtime);

    // Global key handler for shortcut interception
    static void SetGlobalKeyHandler(JSContext* ctx, ::JSValue callback);
    static void ClearGlobalKeyHandler(JSContext* ctx);
    static bool CallGlobalKeyHandler(App* app, const KeyboardEvent& event);

    // Menu command bridge — the native menu dispatches + validates JS commands
    // by type. DispatchMenuCommand runs the command and returns whether JS routed
    // it (false: no handler, or nothing took that type); IsMenuCommandEnabled
    // returns whether it's currently enabled (false if no validator is registered).
    static void SetMenuCommandHandler(JSContext* ctx, ::JSValue callback);
    static void SetMenuCommandValidator(JSContext* ctx, ::JSValue callback);
    static void ClearMenuCommandBridge(JSContext* ctx);
    static bool DispatchMenuCommand(App* app, const std::string& type, const std::string& arg = "");
    static bool IsMenuCommandEnabled(App* app, const std::string& type);

    // The boards openNewAdopting queued for the process's next new window
    // (a replay's Continue from here). A platform whose new window is another
    // process (Windows) takes the path to put on that process's command line,
    // and the new process queues it again at launch for its takePendingAdopt.
    static std::string TakePendingAdopt();
    static void QueuePendingAdopt(const std::string& path);

    // Global modifier observer — receives { altKey, ctrlKey, shiftKey, metaKey }
    // whenever the modifier mask changes. Non-consuming.
    static void SetGlobalModifierObserver(JSContext* ctx, ::JSValue callback);
    static void ClearGlobalModifierObserver(JSContext* ctx);
    static void CallGlobalModifierObserver(App* app, uint32_t modifiers);

    // Run one native input dispatch inside the JS runner's React batch
    // (#784). With no runner registered, or inside another dispatch, it runs
    // `dispatch` directly. The dispatch always runs exactly once.
    static void RunInputDispatch(App* app, InputDispatch kind, const std::function<void()>& dispatch);

    // Whether an agent request is running now: an event it posts to the OS
    // queue is the agent's when it runs.
    static bool InAgentRequest(App* app);

    // Held around an injected event that an inject* binding posted to the OS
    // queue (`deferred`: ui_pointer / ui_wheel os, ui_os_key). It runs
    // after the request that posted it has returned, outside every dispatch,
    // where a person's event arrives; posted by an agent request
    // (`fromAgent`), every dispatch it makes is still the agent's
    // (reconciler inputDispatchOrigin), so a guard such as the feedback
    // card's Send refuses it as it refuses the agent's direct click. The App
    // may go while the event runs (Cmd+W): `alive` is its token.
    class PostedInputScope {
    public:
        PostedInputScope(App* app, std::weak_ptr<void> alive, bool fromAgent);
        ~PostedInputScope();
        PostedInputScope(const PostedInputScope&) = delete;
        PostedInputScope& operator=(const PostedInputScope&) = delete;
    private:
        ElementBindingState* _state = nullptr;
        std::weak_ptr<void> _alive;
    };

    // Held by every inject* binding (InputInjectionBindings.cpp,
    // KeyInjectionBindings.cpp). Injected input stands for a person's, whose
    // down, moves and up are separate dispatches that each commit before
    // the next. An agent server request
    // is one dispatch (#712), so without this a ui_* drag ran as one batch
    // and its release saw pre-gesture state. Each dispatch the binding makes
    // at the depth it was called at runs as its own nested step; dispatches
    // inside that step still join it. At depth 0 it changes nothing.
    class InjectedInputScope {
    public:
        explicit InjectedInputScope(App* app);
        ~InjectedInputScope();
        InjectedInputScope(const InjectedInputScope&) = delete;
        InjectedInputScope& operator=(const InjectedInputScope&) = delete;
    private:
        ElementBindingState* _state = nullptr;
        int _prevInjectDepth = -1;
    };

    // Store/retrieve element from JS object
    static void SetElement(JSContext* ctx, ::JSValue obj, std::shared_ptr<Element> element);
    static std::shared_ptr<Element> GetElement(JSContext* ctx, ::JSValue obj);

    // Create a JS wrapper for an element
    static JSValue WrapElement(JSRuntime& runtime, std::shared_ptr<Element> element);

    // TestID registry for element lookup.
    // UnregisterTestId pointer-compares the stored element against `element`
    // before erasing, so mount-before-unmount sequences (normal for React
    // keyed re-mounts) don't leave the map pointing at a dead element. See
    // issue #63 for the failure mode this guards against.
    static void RegisterTestId(JSContext* ctx, const std::string& testId, std::shared_ptr<Element> element, ::JSValue jsWrapper);
    static void UnregisterTestId(JSContext* ctx, const std::string& testId, Element* element);
    static void UnregisterElementAndDescendants(JSContext* ctx, Element* element);
    static std::shared_ptr<Element> FindByTestId(JSContext* ctx, const std::string& testId);
    static ::JSValue FindJSWrapperByTestId(JSContext* ctx, const std::string& testId);

private:
    // Create class prototypes
    static void CreatePrototypes(JSRuntime& runtime);

    // Element factory functions
    static JSValue CreateBoxElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateTextElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateTextInputElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreatePathElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateImageElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateIconElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateGridElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateRulerElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateKeyBandElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreatePixelGridElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateTerminalElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateSpreadsheetElement(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue CreateMeshViewElement(JSContext* ctx, int argc, ::JSValue* argv);

    // IconElement methods
    static JSValue IconElement_SetName(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue IconElement_SetColor(JSContext* ctx, int argc, ::JSValue* argv);
    static JSValue IconElement_SetSize(JSContext* ctx, int argc, ::JSValue* argv);
};

} // namespace magerie
