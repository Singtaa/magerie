#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/JSBytes.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/JSBoundary.h"
#include "scripting/bindings/ElementBindingsInternal.h"
#include <cmath>
#include <cstdint>
#ifdef __APPLE__
// Defined in platform/apple/macos/MetalView.mm — toggles AppKit mouse-event
// coalescing so a low-latency stroke receives every NSEvent sample (#395 P1c),
// and reads the window server's LIVE pointer position (in PointerEvent.x/y
// coordinate space) + LIVE button state for the brush live-pointer catch-up
// (#488) and its physical-lift force-end (#511).
namespace magerie {
void SetMacMouseCoalescing(bool enabled);
bool GetMacLivePointer(float& outX, float& outY);
uint32_t GetMacLiveButtons();
}
#endif
#include "scripting/bindings/ColorBindings.h"
#include "elements/TextElement.h"
#include "renderer/ITextEngine.h"
#include "scripting/bindings/EnumBindings.h"
#include "scripting/bindings/AnimationBindings.h"
#include "animation/AnimationController.h"
#include "scripting/bindings/FileSystemBindings.h"
#include "scripting/bindings/BlobStoreBindings.h"
#include "scripting/bindings/CryptoBindings.h"
#include "scripting/bindings/ScriptRunBindings.h"
#include "scripting/bindings/ScreenProbeBindings.h"
#include "scripting/bindings/StrokeQuickShapeBindings.h"
#include "scripting/bindings/StrokeCoordinatorBindings.h"
#include "scripting/bindings/CanvasBindings.h"
#include "scripting/bindings/GraphBindings.h"
#include "scripting/bindings/ActionLogBindings.h"
#include "scripting/bindings/SessionBindings.h"
#include "scripting/bindings/PipelineBindings.h"
#include "scripting/bindings/SettingsBindings.h"
#include "scripting/bindings/PowerBindings.h"
#include "scripting/bindings/ProgressBindings.h"
#include "scripting/bindings/RecordBindings.h"
#include "scripting/bindings/UpdaterBindings.h"
#include "scripting/bindings/GPUBindings.h"
#include "scripting/bindings/LassoBindings.h"
#include "scripting/bindings/IconBindings.h"
#include "scripting/bindings/TextBindings.h"
#include "scripting/bindings/DialogBindings.h"
#include "scripting/bindings/DocumentBindings.h"
#include "scripting/bindings/HTTPBindings.h"
#include "scripting/bindings/WebpageBindings.h"
#include "scripting/bindings/WebVideoBindings.h"
#include "scripting/bindings/ImagingBindings.h"
#include "scripting/bindings/SheetBindings.h"
#include "scripting/bindings/MeshBindings.h"
#include "scripting/bindings/SkinBindings.h"
#include "scripting/bindings/SceneBindings.h"
#include "scripting/bindings/EffectBindings.h"
#include "scripting/bindings/StrokeRouterBindings.h"
#include "scripting/bindings/InferenceBindings.h"
#include "scripting/bindings/VoiceBindings.h"
#include "scripting/bindings/MCPBindings.h"
#include "scripting/bindings/CommandInstallBindings.h"
#include "scripting/bindings/WebSocketBindings.h"
#include "scripting/bindings/VideoBindings.h"
#include "scripting/bindings/TerminalBindings.h"
#include "runtime/TestConfig.h"
#include "runtime/SourceStamp.h"
#include "os/Process.h"
#include "app/App.h"
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <string>
#include <vector>

extern magerie::TestConfig g_testConfig;

namespace magerie {

// App Context Lookup

App* ElementBindings::GetApp(JSContext* ctx) {
    return static_cast<App*>(JSRuntime::GetAppContext(ctx));
}

// The exe says its own channel, "magerie:channel=steam" or "=direct", so
// run.ps1 and test.ps1 can ask a built file which one it is. Read through a
// volatile pointer, so no optimiser folds the string away.
#define MAGERIE_CHANNEL_KEY "magerie:channel="
#if MAGERIE_STEAM_BUILD
static const char* volatile g_channelMarker = MAGERIE_CHANNEL_KEY "steam";
#else
static const char* volatile g_channelMarker = MAGERIE_CHANNEL_KEY "direct";
#endif

// "steam" or "direct".
static const char* BuildChannel() { return g_channelMarker + sizeof(MAGERIE_CHANNEL_KEY) - 1; }

// This runtime's element binding state
static ElementBindingState* GetState(JSContext* ctx) {
    return JSRuntime::FindState<ElementBindingState>(ctx);
}

// Defined with RunInputDispatch, below (#784); Cleanup calls it.
static void DumpInputDispatchStats(const ElementBindingState& state);

// Element Storage

void ElementBindings::SetElement(JSContext* ctx, ::JSValue obj, std::shared_ptr<Element> element) {
    auto* state = GetState(ctx);
    if (!state) return;
    uint64_t id = state->nextElementId++;
    state->elements[id] = element;
    state->elementIds[element.get()] = id;
    JS_SetPropertyStr(ctx, obj, "_nativeId", JS_NewInt64(ctx, id));

    // Set per-element shared value registry for multi-window support
    App* app = GetApp(ctx);
    if (app) {
        element->SetSharedValueRegistry(app->GetSharedValueRegistry());
    }
}

std::shared_ptr<Element> ElementBindings::GetElement(JSContext* ctx, ::JSValue obj) {
    auto* state = GetState(ctx);
    if (!state) return nullptr;
    ::JSValue idVal = JS_GetPropertyStr(ctx, obj, "_nativeId");
    if (JS_IsUndefined(idVal)) {
        return nullptr;
    }
    int64_t id;
    JS_ToInt64(ctx, &id, idVal);
    JS_FreeValue(ctx, idVal);

    auto it = state->elements.find(id);
    if (it != state->elements.end()) {
        return it->second;
    }
    return nullptr;
}

// TestId Registry

void ElementBindings::RegisterTestId(JSContext* ctx, const std::string& testId,
                                      std::shared_ptr<Element> element, ::JSValue jsWrapper) {
    auto* state = GetState(ctx);
    if (!state) return;
    // If an older registration is still in the map (mount-before-unmount for a
    // keyed re-mount), free its dup'd JSValue before overwriting so it doesn't
    // leak. The old element pointer is left to be skipped safely by the
    // pointer-guarded UnregisterTestId when it finally unmounts.
    auto jit = state->jsWrappersByTestId.find(testId);
    if (jit != state->jsWrappersByTestId.end()) {
        JS_FreeValue(ctx, jit->second);
    }
    element->SetTestId(testId);
    state->elementsByTestId[testId] = element;
    state->jsWrappersByTestId[testId] = JS_DupValue(ctx, jsWrapper);
}

void ElementBindings::UnregisterTestId(JSContext* ctx, const std::string& testIdRef, Element* element) {
    auto* state = GetState(ctx);
    if (!state) return;
    // Copy in case testIdRef aliases a value inside the map.
    std::string testId = testIdRef;

    auto it = state->elementsByTestId.find(testId);
    if (it == state->elementsByTestId.end() || it->second.get() != element) {
        // Either nothing's registered under this testId, or a newer element
        // already took it over. Erasing would wipe the live element's
        // registration — leave it alone.
        return;
    }
    if (it->second) {
        it->second->SetTestId("");
    }
    state->elementsByTestId.erase(it);

    auto jit = state->jsWrappersByTestId.find(testId);
    if (jit != state->jsWrappersByTestId.end()) {
        JS_FreeValue(ctx, jit->second);
        state->jsWrappersByTestId.erase(jit);
    }
}

void ElementBindings::UnregisterElementAndDescendants(JSContext* ctx, Element* element) {
    if (!element) return;

    // Unregister this element's testId if it has one
    const std::string& testId = element->GetTestId();
    if (!testId.empty()) {
        UnregisterTestId(ctx, testId, element);
    }

    // Cancel any in-flight animations targeting this element. Animations
    // store a raw Element* and would otherwise tick forever (or, worse,
    // dereference a freed Yoga node) after the element drops from the tree.
    // The pre-existing AnimationController::OnElementDestroyed has been
    // unwired since it was first defined; this is the call site that wires
    // it. (Latent for opacity/borderRadius — width/height animations made
    // it materially more likely to fire on collapsing panels / animated
    // list removals.)
    if (App* app = GetApp(ctx)) {
        if (auto* animController = app->GetAnimationController()) {
            animController->OnElementDestroyed(element);
        }

        // Drop any App-level pointers to this element before it leaves the
        // tree. The engine routes keyboard events to a single _focusedElement
        // and tracks _hoverPath / _capturedElement / _pressedElement /
        // _scrollCapturedElement as raw Element*. React unmounting a focused
        // (or hovered / captured) element would otherwise strand a dangling
        // pointer: keyboard events keep dispatching to the detached element
        // (so global shortcuts go dead until the next click), and once the
        // element is freed it's a use-after-free. ClearElementReferences was
        // defined but never wired; this is the same fix shape as the
        // OnElementDestroyed call directly above. Only the removeChild /
        // removeAllChildren bindings reach here — element moves go through
        // addChild / insertChildBefore — so this never fires on a reorder.
        app->ClearElementReferences(element);
    }

    // Release the bindings' strong ref so the subtree can actually free once
    // the parent detaches it. This map was insert-only (sole removal: the
    // full clear at app shutdown), so every unmounted popover / dialog /
    // panel permanently retained its Elements, Yoga nodes, and dup'd JS
    // event-handler closures. Only true unmounts reach here (see the
    // removeChild note above); a stale JS wrapper afterwards just gets
    // nullptr from GetElement and no-ops.
    //
    // The ref is parked in pendingRelease rather than dropped: an unmount
    // can happen MID-POINTER-DISPATCH (the handler's setState flushes the
    // reconciler synchronously), and freeing the element there destroys the
    // executing handler lambda's captures and the element under
    // DispatchPointerEvent's feet - a use-after-free the old leak happened
    // to mask. App::Update drains the graveyard at the top of the next
    // tick, where no dispatch is on the stack. (#287 item 16)
    if (auto* state = GetState(ctx)) {
        auto idIt = state->elementIds.find(element);
        if (idIt != state->elementIds.end()) {
            auto mapIt = state->elements.find(idIt->second);
            if (mapIt != state->elements.end()) {
                state->pendingRelease.push_back(std::move(mapIt->second));
                state->elements.erase(mapIt);
            }
            state->elementIds.erase(idIt);
        }
    }

    // Recursively unregister all descendants
    for (const auto& child : element->GetChildren()) {
        UnregisterElementAndDescendants(ctx, child.get());
    }
}

std::shared_ptr<Element> ElementBindings::FindByTestId(JSContext* ctx, const std::string& testId) {
    auto* state = GetState(ctx);
    if (!state) return nullptr;
    auto it = state->elementsByTestId.find(testId);
    if (it != state->elementsByTestId.end()) {
        return it->second;
    }
    return nullptr;
}

::JSValue ElementBindings::FindJSWrapperByTestId(JSContext* ctx, const std::string& testId) {
    auto* state = GetState(ctx);
    if (!state) return JS_UNDEFINED;
    auto it = state->jsWrappersByTestId.find(testId);
    if (it != state->jsWrappersByTestId.end()) {
        return JS_DupValue(ctx, it->second);
    }
    return JS_UNDEFINED;
}

// Element Wrapping

JSValue ElementBindings::WrapElement(JSRuntime& runtime, std::shared_ptr<Element> element) {
    JSContext* ctx = runtime.GetContext();
    auto* state = GetState(ctx);
    if (!state) return JSValue();
    ::JSValue obj = JS_NewObject(ctx);

    // Determine the correct prototype from the element's type tag (no RTTI).
    // Icon/Grid/Ruler/PixelGrid fall through to the base prototype, matching prior behavior
    // (they were never mapped here; their factories set the proto directly). (#378)
    ::JSValue proto = state->elementProto;
    switch (element->GetKind()) {
        case ElementKind::Box:       proto = state->boxElementProto; break;
        case ElementKind::TextInput: proto = state->textInputElementProto; break;
        case ElementKind::Text:      proto = state->textElementProto; break;
        case ElementKind::Path:      proto = state->pathElementProto; break;
        case ElementKind::Image:     proto = state->imageElementProto; break;
        case ElementKind::MeshView:  proto = state->meshViewElementProto; break;
        case ElementKind::KeyBand:   proto = state->keyBandElementProto; break;
        default: break;
    }

    JS_SetPrototype(ctx, obj, proto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

// Registration

void ElementBindings::Register(JSRuntime& runtime) {
    internal::CreateBindingStates(runtime);   // BindingStates.cpp (#926 A6)

    CreatePrototypes(runtime);

    JSValue global = runtime.GetGlobal();
    JSValue magerie = runtime.NewObject();

    magerie.SetProperty("sourceStamp", runtime.NewString(SourceStamp()));

    // Platform identifier for JS-side platform-aware behavior (shortcut display, etc.)
#if defined(__APPLE__)
    magerie.SetProperty("platform", runtime.NewString("macos"));
#elif defined(_WIN32)
    magerie.SetProperty("platform", runtime.NewString("windows"));
#else
    magerie.SetProperty("platform", runtime.NewString("unknown"));
#endif

    // Distribution flavor (#555). "steam" builds have no platform
    // auto-updater (Steam owns updates) and hide update UI; "direct" is
    // the magerie.com build with Sparkle/Velopack.
    magerie.SetProperty("buildFlavor", runtime.NewString(BuildChannel()));

    magerie.SetProperty("isDevBuild", runtime.NewBool(IsDevBuild()));

    // The OS's own version numbers (os/Process.h OsVersion): "15.5", "10.0.26100".
    magerie.SetProperty("osVersion", runtime.NewString(os::OsVersion()));

    // App version from CMake PROJECT_VERSION
#ifdef MAGERIE_VERSION
    magerie.SetProperty("version", runtime.NewString(MAGERIE_VERSION));
#else
    magerie.SetProperty("version", runtime.NewString("dev"));
#endif

    magerie.SetProperty("createBoxElement", runtime.NewFunction("createBoxElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateBoxElement(c, argc, argv);
        }));

    magerie.SetProperty("createTextElement", runtime.NewFunction("createTextElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateTextElement(c, argc, argv);
        }));

    magerie.SetProperty("createTextInputElement", runtime.NewFunction("createTextInputElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateTextInputElement(c, argc, argv);
        }));

    magerie.SetProperty("createPathElement", runtime.NewFunction("createPathElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreatePathElement(c, argc, argv);
        }));

    magerie.SetProperty("createImageElement", runtime.NewFunction("createImageElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateImageElement(c, argc, argv);
        }));

    magerie.SetProperty("createIconElement", runtime.NewFunction("createIconElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateIconElement(c, argc, argv);
        }));

    magerie.SetProperty("createGridElement", runtime.NewFunction("createGridElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateGridElement(c, argc, argv);
        }));

    magerie.SetProperty("createRulerElement", runtime.NewFunction("createRulerElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateRulerElement(c, argc, argv);
        }));

    magerie.SetProperty("createKeyBandElement", runtime.NewFunction("createKeyBandElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateKeyBandElement(c, argc, argv);
        }));

    magerie.SetProperty("createPixelGridElement", runtime.NewFunction("createPixelGridElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreatePixelGridElement(c, argc, argv);
        }));

    magerie.SetProperty("createTerminalElement", runtime.NewFunction("createTerminalElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateTerminalElement(c, argc, argv);
        }));

    magerie.SetProperty("createSpreadsheetElement", runtime.NewFunction("createSpreadsheetElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateSpreadsheetElement(c, argc, argv);
        }));

    magerie.SetProperty("createMeshViewElement", runtime.NewFunction("createMeshViewElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return CreateMeshViewElement(c, argc, argv);
        }));

    magerie.SetProperty("markLayoutDirty", runtime.NewFunction("markLayoutDirty",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (app) {
                app->MarkLayoutChanged();
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("markRenderDirty", runtime.NewFunction("markRenderDirty",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            // Frame-only: each setter of the commit marked its element (#1116).
            if (app) app->RequestFrame();
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("getTitlebarHeight", runtime.NewFunction("getTitlebarHeight",
        [](JSContext* c, int argc, ::JSValue* argv) {
            return JSValue(c, JS_NewFloat64(c, 28.0));
        }));

    magerie.SetProperty("setNativeTitlebar", runtime.NewFunction("setNativeTitlebar",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc >= 1 && JS_IsBool(argv[0])) {
                bool useNative = JS_ToBool(c, argv[0]) != 0;
                App* app = ElementBindings::GetApp(c);
                if (app) app->SetNativeTitlebar(useNative);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("setShortcutCaptureMode", runtime.NewFunction("setShortcutCaptureMode",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc >= 1 && JS_IsBool(argv[0])) {
                bool capturing = JS_ToBool(c, argv[0]) != 0;
                App* app = ElementBindings::GetApp(c);
                if (app) app->SetCapturingShortcut(capturing);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("setViewportInteracting", runtime.NewFunction("setViewportInteracting",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc >= 1 && JS_IsBool(argv[0])) {
                bool interacting = JS_ToBool(c, argv[0]) != 0;
                App* app = ElementBindings::GetApp(c);
                if (app) app->SetViewportInteracting(interacting);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    internal::RegisterMenuCommandAPIs(runtime, magerie);   // ElementMenuBindings.cpp

    magerie.SetProperty("setRecentDocuments", runtime.NewFunction("setRecentDocuments",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (app && argc >= 1 && JS_IsArray(argv[0])) {
                ::JSValue lenVal = JS_GetPropertyStr(c, argv[0], "length");
                uint32_t len = 0;
                JS_ToUint32(c, &len, lenVal);
                JS_FreeValue(c, lenVal);
                std::vector<std::string> paths;
                paths.reserve(len);
                for (uint32_t i = 0; i < len; ++i) {
                    ::JSValue v = JS_GetPropertyUint32(c, argv[0], i);
                    if (JS_IsString(v)) {
                        const char* s = JS_ToCString(c, v);
                        if (s) { paths.emplace_back(s); JS_FreeCString(c, s); }
                    }
                    JS_FreeValue(c, v);
                }
                app->SetRecentDocuments(paths);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("getDevicePixelRatio", runtime.NewFunction("getDevicePixelRatio",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            float ratio = app ? app->GetRenderer().GetDevicePixelRatio() : 1.0f;
            return JSValue(c, JS_NewFloat64(c, static_cast<double>(ratio)));
        }));

    // Window operations namespace — drives the Windows custom-chrome
    // min/max/close glyphs from JS, and provides a parity stub on macOS.
    // On macOS the standard window buttons (traffic lights) are drawn by
    // AppKit and have no equivalent need; these calls are no-ops there.
    //
    // On Windows the JS-side TitleBar reserves 140px on the right for
    // these buttons (TitleBar.tsx:827) — once it actually draws them they
    // call into here, and the WinMain proxy translates to WM_SYSCOMMAND.
    {
        auto windowNS = runtime.NewObject();
        windowNS.SetProperty("minimize", runtime.NewFunction("minimize",
            [](JSContext* c, int argc, ::JSValue* argv) {
                App* app = ElementBindings::GetApp(c);
                if (app) app->RequestWindowMinimize();
                return JSValue(c, JS_UNDEFINED);
            }));
        windowNS.SetProperty("maximize", runtime.NewFunction("maximize",
            [](JSContext* c, int argc, ::JSValue* argv) {
                App* app = ElementBindings::GetApp(c);
                if (app) app->RequestWindowMaximizeToggle();
                return JSValue(c, JS_UNDEFINED);
            }));
        windowNS.SetProperty("close", runtime.NewFunction("close",
            [](JSContext* c, int argc, ::JSValue* argv) {
                App* app = ElementBindings::GetApp(c);
                if (app) app->RequestWindowClose();
                return JSValue(c, JS_UNDEFINED);
            }));
        windowNS.SetProperty("livePointerPosition", runtime.NewFunction("livePointerPosition",
            [](JSContext* c, int argc, ::JSValue* argv) {
                (void)argc; (void)argv;
#ifdef __APPLE__
                float x = 0, y = 0;
                if (magerie::GetMacLivePointer(x, y)) {
                    ::JSValue obj = JS_NewObject(c);
                    JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, x));
                    JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, y));
                    JS_SetPropertyStr(c, obj, "buttons",
                        JS_NewInt32(c, static_cast<int32_t>(magerie::GetMacLiveButtons())));
                    return JSValue(c, obj);
                }
#endif
                return JSValue(c, JS_NULL);
            }));

        windowNS.SetProperty("setLowLatencyInput", runtime.NewFunction("setLowLatencyInput",
            [](JSContext* c, int argc, ::JSValue* argv) {
                if (argc >= 1 && JS_IsBool(argv[0])) {
                    bool enabled = JS_ToBool(c, argv[0]) != 0;
                    App* app = ElementBindings::GetApp(c);
                    if (app) app->SetLowLatencyInput(enabled);
                    // #488 diag: a stray false mid-stroke re-enables
                    // coalescing and halves delivery - make toggles visible.
                    if (::getenv("MAGERIE_STROKE_DIAG")) {
                        fprintf(stderr, "[STROKE-DIAG] lowLatency=%d\n", enabled ? 1 : 0);
                    }
#ifdef __APPLE__
                    // Stroke (low-latency) -> coalescing OFF so the spline gets
                    // every NSEvent sample, not one-per-frame; re-enabled on end.
                    magerie::SetMacMouseCoalescing(!enabled);
#endif
                }
                return JSValue(c, JS_UNDEFINED);
            }));
        windowNS.SetProperty("isPointerCaptured", runtime.NewFunction("isPointerCaptured",
            [](JSContext* c, int argc, ::JSValue* argv) {
                App* app = ElementBindings::GetApp(c);
                bool captured = app && app->IsPointerCaptured();
                return JSValue(c, JS_NewBool(c, captured));
            }));
        internal::RegisterWindowDocumentAPIs(runtime, windowNS);   // WindowDocumentBindings.cpp
        internal::RegisterWindowPictureAPIs(runtime, windowNS);    // WindowPictureBindings.cpp
        magerie.SetProperty("window", std::move(windowNS));
    }
    internal::RegisterAgentLogAPIs(runtime, magerie);   // AgentLogBindings.cpp

    magerie.SetProperty("onFullScreenChange", runtime.NewFunction("onFullScreenChange",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = GetState(c);
            App* app = ElementBindings::GetApp(c);
            if (!state || !app) return JSValue(c, JS_UNDEFINED);

            // Clear previous callback
            state->fullScreenChangeHandler.Clear();

            if (argc >= 1 && JS_IsFunction(c, argv[0])) {
                state->fullScreenChangeHandler.ctx = c;
                state->fullScreenChangeHandler.callback = JS_DupValue(c, argv[0]);

                App* capturedApp = app;
                app->SetFullScreenChangeCallback([capturedApp](bool isFullScreen) {
                    auto* st = internal::ElementStateOf(capturedApp);
                    if (!st || !st->fullScreenChangeHandler.ctx || JS_IsUndefined(st->fullScreenChangeHandler.callback)) {
                        return;
                    }
                    JSContext* ctx = st->fullScreenChangeHandler.ctx;
                    ::JSValue arg = JS_NewBool(ctx, isFullScreen);
                    ::JSValue result = SafeJSCall(ctx, st->fullScreenChangeHandler.callback, JS_UNDEFINED, 1, &arg, "onFullScreenChange");
                    JS_FreeValue(ctx, result);
                    JS_FreeValue(ctx, arg);
                });
            } else {
                app->SetFullScreenChangeCallback(nullptr);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    // isWindowFocused(): the window is the key one (an animation pauses
    // when it is not). onWindowFocusChange(cb | null): one listener.
    magerie.SetProperty("isWindowFocused", runtime.NewFunction("isWindowFocused",
        [](JSContext* c, int, ::JSValue*) {
            App* app = ElementBindings::GetApp(c);
            return JSValue(c, JS_NewBool(c, app ? app->IsWindowFocused() : true));
        }));
    magerie.SetProperty("onWindowFocusChange", runtime.NewFunction("onWindowFocusChange",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = GetState(c);
            App* app = ElementBindings::GetApp(c);
            if (!state || !app) return JSValue(c, JS_UNDEFINED);
            state->windowFocusHandler.Clear();
            if (argc >= 1 && JS_IsFunction(c, argv[0])) {
                state->windowFocusHandler.ctx = c;
                state->windowFocusHandler.callback = JS_DupValue(c, argv[0]);
                App* capturedApp = app;
                app->SetWindowFocusCallback([capturedApp](bool focused) {
                    auto* st = internal::ElementStateOf(capturedApp);
                    if (!st || !st->windowFocusHandler.ctx || JS_IsUndefined(st->windowFocusHandler.callback)) return;
                    JSContext* ctx = st->windowFocusHandler.ctx;
                    ::JSValue arg = JS_NewBool(ctx, focused);
                    ::JSValue result = SafeJSCall(ctx, st->windowFocusHandler.callback, JS_UNDEFINED, 1, &arg, "onWindowFocusChange");
                    JS_FreeValue(ctx, result);
                    JS_FreeValue(ctx, arg);
                });
            } else {
                app->SetWindowFocusCallback(nullptr);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("onPenEndChange", runtime.NewFunction("onPenEndChange",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = GetState(c);
            App* app = ElementBindings::GetApp(c);
            if (!state || !app) return JSValue(c, JS_UNDEFINED);

            state->penEndChangeHandler.Clear();

            if (argc >= 1 && JS_IsFunction(c, argv[0])) {
                state->penEndChangeHandler.ctx = c;
                state->penEndChangeHandler.callback = JS_DupValue(c, argv[0]);

                App* capturedApp = app;
                app->SetPenEndChangeCallback([capturedApp](bool eraser) {
                    auto* st = internal::ElementStateOf(capturedApp);
                    if (!st || !st->penEndChangeHandler.ctx || JS_IsUndefined(st->penEndChangeHandler.callback)) {
                        return;
                    }
                    JSContext* ctx = st->penEndChangeHandler.ctx;
                    ::JSValue arg = JS_NewBool(ctx, eraser);
                    ::JSValue result = SafeJSCall(ctx, st->penEndChangeHandler.callback, JS_UNDEFINED, 1, &arg, "onPenEndChange");
                    JS_FreeValue(ctx, result);
                    JS_FreeValue(ctx, arg);
                });
            } else {
                app->SetPenEndChangeCallback(nullptr);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("setInputDispatchRunner", runtime.NewFunction("setInputDispatchRunner",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = GetState(c);
            if (!state) return JSValue(c, JS_FALSE);
            auto& d = state->inputDispatch;
            d.Clear();
            if (argc >= 1 && JS_IsFunction(c, argv[0])) {
                d.ctx = c;
                d.runner = JS_DupValue(c, argv[0]);
                d.runThunk = NewGuardedCFunction(c,
                    [](JSContext* cc, ::JSValue, int, ::JSValue*) -> ::JSValue {
                        auto* st = GetState(cc);
                        if (!st) return JS_UNDEFINED;
                        auto& dd = st->inputDispatch;
                        // Runs at most once per dispatch: a runner that calls it
                        // twice, or keeps it and calls it later, gets a no-op.
                        if (!dd.pending || dd.pendingRan) return JS_UNDEFINED;
                        dd.pendingRan = true;
                        (*dd.pending)();
                        return JS_UNDEFINED;
                    }, "runInputDispatch", 0);
            }
            const char* off = ::getenv("MAGERIE_INPUT_BATCH");
            const bool batching = !(off && off[0] == '0');
            return JSValue(c, JS_NewBool(c, batching));
        }));

    magerie.SetProperty("registerFileDrop", runtime.NewFunction("registerFileDrop",
        [](JSContext* c, int argc, ::JSValue* argv) {
            auto* state = GetState(c);
            App* app = ElementBindings::GetApp(c);
            if (!state || !app) return JSValue(c, JS_UNDEFINED);

            // Clear previous callback
            state->fileDropHandler.Clear();

            if (argc >= 1 && JS_IsFunction(c, argv[0])) {
                state->fileDropHandler.ctx = c;
                state->fileDropHandler.callback = JS_DupValue(c, argv[0]);

                // Register with native layer — capture raw app pointer for the
                // native callback (file drops arrive from the OS, not from JS)
                App* capturedApp = app;
                app->SetFileDropCallback([capturedApp](const std::vector<std::string>& files, float x, float y) {
                    auto* st = internal::ElementStateOf(capturedApp);
                    if (!st || !st->fileDropHandler.ctx || JS_IsUndefined(st->fileDropHandler.callback)) {
                        return;
                    }

                    JSContext* ctx = st->fileDropHandler.ctx;

                    // Create files array
                    ::JSValue jsFiles = JS_NewArray(ctx);
                    for (size_t i = 0; i < files.size(); i++) {
                        JS_SetPropertyUint32(ctx, jsFiles, static_cast<uint32_t>(i),
                                            JS_NewString(ctx, files[i].c_str()));
                    }

                    // Create arguments: [files, x, y]
                    ::JSValue args[3] = {
                        jsFiles,
                        JS_NewFloat64(ctx, x),
                        JS_NewFloat64(ctx, y)
                    };

                    ::JSValue result = SafeJSCall(ctx, st->fileDropHandler.callback, JS_UNDEFINED, 3, args, "registerFileDrop callback");

                    JS_FreeValue(ctx, result);

                    // Free arguments
                    JS_FreeValue(ctx, args[0]);
                    JS_FreeValue(ctx, args[1]);
                    JS_FreeValue(ctx, args[2]);
                });
            } else {
                // Unregister callback
                app->SetFileDropCallback(nullptr);
            }

            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("getFontScale", runtime.NewFunction("getFontScale",
        [](JSContext* c, int argc, ::JSValue* argv) {
            ITextEngine* textEngine = TextElement::s_textEngine;
            float scale = textEngine ? textEngine->GetFontScaleFactor() : 1.0f;
            return JSValue(c, JS_NewFloat64(c, scale));
        }));

    magerie.SetProperty("setTextRasterScale", runtime.NewFunction("setTextRasterScale",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            double scale = 1.0;
            JS_ToFloat64(c, &scale, argv[0]);
            ITextEngine* textEngine = TextElement::s_textEngine;
            if (textEngine) {
                textEngine->SetContentScale(static_cast<float>(scale));
            }
            App* app = ElementBindings::GetApp(c);
            if (app) app->SetDirty();
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("getTextRasterScale", runtime.NewFunction("getTextRasterScale",
        [](JSContext* c, int, ::JSValue*) {
            ITextEngine* textEngine = TextElement::s_textEngine;
            return JSValue(c, JS_NewFloat64(c, textEngine ? textEngine->GetContentScale() : 1.0));
        }));

    magerie.SetProperty("registerFont", runtime.NewFunction("registerFont",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) {
                return JSValue(c, JS_FALSE);
            }
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) {
                return JSValue(c, JS_FALSE);
            }
            App* app = ElementBindings::GetApp(c);
            bool success = false;
            if (app) {
                ITextEngine* textEngine = TextElement::s_textEngine;
                if (textEngine) {
                    success = textEngine->RegisterFont(path);
                }
            }
            JS_FreeCString(c, path);
            return JSValue(c, JS_NewBool(c, success));
        }));

    magerie.SetProperty("setCursorOverride", runtime.NewFunction("setCursorOverride",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) return JSValue(c, JS_UNDEFINED);
            const char* style = JS_ToCString(c, argv[0]);
            if (style) {
                App* app = ElementBindings::GetApp(c);
                if (app) app->SetCursorOverride(style);
                JS_FreeCString(c, style);
            }
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("getCurrentCursorStyle", runtime.NewFunction("getCurrentCursorStyle",
        [](JSContext* c, int /*argc*/, ::JSValue* /*argv*/) {
            App* app = ElementBindings::GetApp(c);
            const std::string& style = app ? app->GetCurrentCursorStyle() : std::string();
            return JSValue(c, JS_NewString(c, style.c_str()));
        }));

    magerie.SetProperty("setCustomCursor", runtime.NewFunction("setCustomCursor",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 5) return JSValue(c, JS_UNDEFINED);
            size_t size;
            uint8_t* data = ReadJSBytes(c, &size, argv[0]);
            if (!data) return JSValue(c, JS_UNDEFINED);
            int width = 0, height = 0, hotspotX = 0, hotspotY = 0;
            JS_ToInt32(c, &width, argv[1]);
            JS_ToInt32(c, &height, argv[2]);
            JS_ToInt32(c, &hotspotX, argv[3]);
            JS_ToInt32(c, &hotspotY, argv[4]);
            if (width <= 0 || height <= 0) return JSValue(c, JS_UNDEFINED);
            if ((size_t)(width * height * 4) > size) return JSValue(c, JS_UNDEFINED);
            double pixelScale = 1;
            if (argc > 5 && JS_IsNumber(argv[5])) JS_ToFloat64(c, &pixelScale, argv[5]);
            if (!std::isfinite(pixelScale) || pixelScale <= 0) pixelScale = 1;
            App* app = ElementBindings::GetApp(c);
            if (app) app->SetCustomCursor(data, width, height, hotspotX, hotspotY, static_cast<float>(pixelScale));
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("clearCustomCursor", runtime.NewFunction("clearCustomCursor",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (app) app->ClearCustomCursor();
            return JSValue(c, JS_UNDEFINED);
        }));

    magerie.SetProperty("findElementByTestId", runtime.NewFunction("findElementByTestId",
        [](JSContext* c, int argc, ::JSValue* argv) {
            if (argc < 1) {
                return JSValue(c, JS_UNDEFINED);
            }
            const char* testId = JS_ToCString(c, argv[0]);
            if (!testId) {
                return JSValue(c, JS_UNDEFINED);
            }
            ::JSValue wrapper = ElementBindings::FindJSWrapperByTestId(c, testId);
            JS_FreeCString(c, testId);
            return JSValue(c, wrapper);
        }));

    // Register test injection APIs
    internal::RegisterTestInjectionAPIs(runtime, magerie);
    internal::RegisterHoldKeyAPIs(runtime, magerie);
    internal::RegisterBindingStateTestAPIs(runtime, magerie);
    ScreenProbeBindings::Register(runtime, magerie);

    // Register other binding modules
    ColorBindings::Register(runtime, magerie);
    EnumBindings::Register(runtime, magerie);
    AnimationBindings::Register(runtime, magerie);
    FileSystemBindings::Register(runtime, magerie);
    BlobStoreBindings::Register(runtime, magerie);
    CryptoBindings::Register(runtime, magerie);
    ScriptRunBindings::Register(runtime, magerie);
    StrokeQuickShapeBindings::Register(runtime, magerie);
    StrokeCoordinatorBindings::Register(runtime, magerie);
    CanvasBindings::Register(runtime, magerie);
    GraphBindings::Register(runtime, magerie);
    ActionLogBindings::Register(runtime, magerie);
    SessionBindings::Register(runtime, magerie);
    PipelineBindings::Register(runtime, magerie);
    SettingsBindings::Register(runtime, magerie);
    PowerBindings::Register(runtime, magerie);
    ProgressBindings::Register(runtime, magerie);
    RecordBindings::Register(runtime, magerie);
    UpdaterBindings::Register(runtime, magerie);
    GPUBindings::Register(runtime, magerie);
    LassoBindings::Register(runtime, magerie);
    IconBindings::Register(runtime, magerie);
    TextBindings::Register(runtime, magerie);
    DialogBindings::Register(runtime, magerie);
    DocumentBindings::Register(runtime, magerie);
    HTTPBindings::Register(runtime, magerie);
    WebpageBindings::Register(runtime, magerie);
    WebVideoBindings::Register(runtime, magerie);
    InferenceBindings::Register(runtime, magerie);
    VoiceBindings::Register(runtime, magerie);
    ImagingBindings::Register(runtime, magerie);
    SheetBindings::Register(runtime, magerie);
    MeshBindings::Register(runtime, magerie);
    SkinBindings::Register(runtime, magerie);
    SceneBindings::Register(runtime, magerie);
    EffectBindings::Register(runtime, magerie);
    StrokeRouterBindings::Register(runtime, magerie);
    MCPBindings::Register(runtime, magerie);
    CommandInstallBindings::Register(runtime, magerie);
    WebSocketBindings::Register(runtime, magerie);
    VideoBindings::Register(runtime, magerie);
    TerminalBindings::Register(runtime, magerie);

    global.SetProperty("magerie", std::move(magerie));
}

// Cleanup

void ElementBindings::Cleanup(JSContext* ctx) {
    auto* state = GetState(ctx);
    if (!state) return;

    state->globalKeyHandler.Clear();
    state->globalModifierObserver.Clear();
    state->fileDropHandler.Clear();
    state->fullScreenChangeHandler.Clear();
    state->windowFocusHandler.Clear();
    state->penEndChangeHandler.Clear();
    state->menuCommandBridge.Clear();
    // A JS reload runs Cleanup too: each dump covers one JS lifetime.
    DumpInputDispatchStats(*state);
    state->inputDispatch.Clear();
    for (auto& s : state->inputDispatch.stats) s = {};
    state->pointerEventShared.Clear(ctx);

    state->elements.clear();
    state->elementIds.clear();
    state->pendingRelease.clear();
    state->elementsByTestId.clear();

    for (auto& pair : state->jsWrappersByTestId) {
        JS_FreeValue(ctx, pair.second);
    }
    state->jsWrappersByTestId.clear();

    state->nextElementId = 1;

    // The state holds one ref to each prototype; a method left alive keeps
    // the context, and so the whole heap (#1092).
    for (::JSValue* proto : { &state->elementProto, &state->boxElementProto, &state->textElementProto,
                              &state->textInputElementProto, &state->pathElementProto, &state->imageElementProto,
                              &state->iconElementProto, &state->gridElementProto, &state->rulerElementProto, &state->keyBandElementProto,
                              &state->pixelGridElementProto, &state->terminalElementProto,
                              &state->spreadsheetElementProto, &state->meshViewElementProto }) {
        JS_FreeValue(ctx, *proto);
        *proto = JS_UNDEFINED;
    }
}

void ElementBindings::Unregister(JSRuntime& runtime, Element* root) {
    if (root) root->RemoveAllChildren();
    Cleanup(runtime.GetContext());
    runtime.DestroyStates();
}

// Prototype Creation

void ElementBindings::CreatePrototypes(JSRuntime& runtime) {
    JSContext* ctx = runtime.GetContext();
    auto* state = GetState(ctx);
    if (!state) return;
    App* app = GetApp(ctx);

    // Base Element prototype
    state->elementProto = JS_NewObject(ctx);
    internal::SetupBaseElementPrototype(ctx, state->elementProto);

    // BoxElement prototype
    state->boxElementProto = JS_NewObject(ctx);
    internal::SetupBoxElementPrototype(ctx, state->boxElementProto, state->elementProto);

    // TextElement prototype
    state->textElementProto = JS_NewObject(ctx);
    internal::SetupTextElementPrototype(ctx, state->textElementProto, state->elementProto);

    // TextInputElement prototype
    state->textInputElementProto = JS_NewObject(ctx);
    internal::SetupTextInputElementPrototype(ctx, state->textInputElementProto, state->elementProto);

    // PathElement prototype
    state->pathElementProto = JS_NewObject(ctx);
    internal::SetupPathElementPrototype(ctx, state->pathElementProto, state->elementProto);

    // ImageElement prototype
    state->imageElementProto = JS_NewObject(ctx);
    internal::SetupImageElementPrototype(ctx, state->imageElementProto, state->elementProto, app);

    // IconElement prototype
    state->iconElementProto = JS_NewObject(ctx);
    internal::SetupIconElementPrototype(ctx, state->iconElementProto, state->elementProto);

    // GridElement prototype
    state->gridElementProto = JS_NewObject(ctx);
    internal::SetupGridElementPrototype(ctx, state->gridElementProto, state->elementProto);

    // RulerElement prototype
    state->rulerElementProto = JS_NewObject(ctx);
    internal::SetupRulerElementPrototype(ctx, state->rulerElementProto, state->elementProto);

    // KeyBandElement prototype
    state->keyBandElementProto = JS_NewObject(ctx);
    internal::SetupKeyBandElementPrototype(ctx, state->keyBandElementProto, state->elementProto);

    // PixelGridElement prototype
    state->pixelGridElementProto = JS_NewObject(ctx);
    internal::SetupPixelGridElementPrototype(ctx, state->pixelGridElementProto, state->elementProto);

    // TerminalElement prototype (#561)
    state->terminalElementProto = JS_NewObject(ctx);
    internal::SetupTerminalElementPrototype(ctx, state->terminalElementProto, state->elementProto);

    // SpreadsheetElement prototype (#1088)
    state->spreadsheetElementProto = JS_NewObject(ctx);
    internal::SetupSpreadsheetElementPrototype(ctx, state->spreadsheetElementProto, state->elementProto);
    // MeshViewElement prototype (the 3D editor's viewport)
    state->meshViewElementProto = JS_NewObject(ctx);
    internal::SetupMeshViewElementPrototype(ctx, state->meshViewElementProto, state->elementProto);
}

// Factory Functions

JSValue ElementBindings::CreateBoxElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<BoxElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->boxElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateTextElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<TextElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->textElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateTextInputElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<TextInputElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->textInputElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreatePathElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<PathElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->pathElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateImageElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<ImageElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->imageElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateIconElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<IconElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->iconElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateGridElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<GridElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->gridElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateRulerElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<RulerElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->rulerElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateKeyBandElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<KeyBandElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->keyBandElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreatePixelGridElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<PixelGridElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->pixelGridElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateTerminalElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<TerminalElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->terminalElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateMeshViewElement(JSContext* ctx, int argc, ::JSValue* argv) {
    (void)argc;
    (void)argv;
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<MeshViewElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->meshViewElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

JSValue ElementBindings::CreateSpreadsheetElement(JSContext* ctx, int argc, ::JSValue* argv) {
    auto* state = GetState(ctx);
    if (!state) return JSValue(ctx, JS_UNDEFINED);
    auto element = std::make_shared<SpreadsheetElement>();
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPrototype(ctx, obj, state->spreadsheetElementProto);
    SetElement(ctx, obj, element);
    return JSValue(ctx, obj);
}

// IconElement Methods

JSValue ElementBindings::IconElement_SetName(JSContext* ctx, int argc, ::JSValue* argv) {
    if (argc < 2) return JSValue(ctx, JS_UNDEFINED);

    auto element = GetElement(ctx, argv[0]);
    auto icon = std::dynamic_pointer_cast<IconElement>(element);
    if (!icon) return JSValue(ctx, JS_UNDEFINED);

    const char* name = JS_ToCString(ctx, argv[1]);
    if (name) {
        icon->SetName(name);
        JS_FreeCString(ctx, name);
    }
    return JSValue(ctx, JS_UNDEFINED);
}

JSValue ElementBindings::IconElement_SetColor(JSContext* ctx, int argc, ::JSValue* argv) {
    if (argc < 2) return JSValue(ctx, JS_UNDEFINED);

    auto element = GetElement(ctx, argv[0]);
    auto icon = std::dynamic_pointer_cast<IconElement>(element);
    if (!icon) return JSValue(ctx, JS_UNDEFINED);

    Color color = ColorBindings::GetColor(ctx, argv[1]);
    icon->SetColor(color);
    return JSValue(ctx, JS_UNDEFINED);
}

JSValue ElementBindings::IconElement_SetSize(JSContext* ctx, int argc, ::JSValue* argv) {
    if (argc < 2) return JSValue(ctx, JS_UNDEFINED);

    auto element = GetElement(ctx, argv[0]);
    auto icon = std::dynamic_pointer_cast<IconElement>(element);
    if (!icon) return JSValue(ctx, JS_UNDEFINED);

    double size;
    if (JS_ToFloat64(ctx, &size, argv[1]) == 0) {
        icon->SetSize(static_cast<float>(size));
    }
    return JSValue(ctx, JS_UNDEFINED);
}

// Global Key Handler

void ElementBindings::SetGlobalKeyHandler(JSContext* ctx, ::JSValue callback) {
    auto* state = GetState(ctx);
    if (!state) return;
    state->globalKeyHandler.Clear();

    if (JS_IsFunction(ctx, callback)) {
        state->globalKeyHandler.ctx = ctx;
        state->globalKeyHandler.callback = JS_DupValue(ctx, callback);
    }
}

void ElementBindings::ClearGlobalKeyHandler(JSContext* ctx) {
    auto* state = GetState(ctx);
    if (state) state->globalKeyHandler.Clear();
}

bool ElementBindings::CallGlobalKeyHandler(App* app, const KeyboardEvent& event) {
    if (!app) return false;
    auto* state = internal::ElementStateOf(app);
    if (!state || !state->globalKeyHandler.ctx || JS_IsUndefined(state->globalKeyHandler.callback)) {
        return false;
    }

    JSContext* ctx = state->globalKeyHandler.ctx;

    ::JSValue jsEvent = internal::CreateJSKeyboardEvent(ctx, event);

    ::JSValue args[] = { jsEvent };
    ::JSValue result = SafeJSCall(ctx, state->globalKeyHandler.callback, JS_UNDEFINED, 1, args, "global key handler");

    bool handled = false;
    if (JS_IsBool(result)) {
        handled = JS_ToBool(ctx, result) != 0;
    }

    JS_FreeValue(ctx, result);
    JS_FreeValue(ctx, jsEvent);

    return handled;
}

// Menu Command Bridge — native menu items dispatch + validate JS commands

void ElementBindings::SetMenuCommandHandler(JSContext* ctx, ::JSValue callback) {
    auto* state = GetState(ctx);
    if (!state) return;
    auto& b = state->menuCommandBridge;
    if (b.ctx && !JS_IsUndefined(b.handler)) JS_FreeValue(ctx, b.handler);
    b.ctx = ctx;
    b.handler = JS_IsFunction(ctx, callback) ? JS_DupValue(ctx, callback) : JS_UNDEFINED;
}

void ElementBindings::SetMenuCommandValidator(JSContext* ctx, ::JSValue callback) {
    auto* state = GetState(ctx);
    if (!state) return;
    auto& b = state->menuCommandBridge;
    if (b.ctx && !JS_IsUndefined(b.validator)) JS_FreeValue(ctx, b.validator);
    b.ctx = ctx;
    b.validator = JS_IsFunction(ctx, callback) ? JS_DupValue(ctx, callback) : JS_UNDEFINED;
}

void ElementBindings::ClearMenuCommandBridge(JSContext* ctx) {
    auto* state = GetState(ctx);
    if (state) state->menuCommandBridge.Clear();
}

bool ElementBindings::DispatchMenuCommand(App* app, const std::string& type, const std::string& arg) {
    if (!app) return false;
    auto* state = internal::ElementStateOf(app);
    if (!state || !state->menuCommandBridge.ctx || JS_IsUndefined(state->menuCommandBridge.handler)) {
        return false;
    }
    bool routed = false;
    // One menu command is one dispatch (#784).
    RunInputDispatch(app, InputDispatch::MenuCommand, [&] {
        JSContext* ctx = state->menuCommandBridge.ctx;
        if (!ctx || JS_IsUndefined(state->menuCommandBridge.handler)) return;
        ::JSValue jsType = JS_NewStringLen(ctx, type.c_str(), type.size());
        ::JSValue jsArg = JS_NewStringLen(ctx, arg.c_str(), arg.size());
        ::JSValue args[] = { jsType, jsArg };
        ::JSValue result = SafeJSCall(ctx, state->menuCommandBridge.handler, JS_UNDEFINED, 2, args, "menu command handler");
        routed = JS_IsBool(result) && JS_ToBool(ctx, result) != 0;
        JS_FreeValue(ctx, result);
        JS_FreeValue(ctx, jsArg);
        JS_FreeValue(ctx, jsType);
    });
    return routed;
}

bool ElementBindings::IsMenuCommandEnabled(App* app, const std::string& type) {
    if (!app) return false;
    auto* state = internal::ElementStateOf(app);
    if (!state || !state->menuCommandBridge.ctx || JS_IsUndefined(state->menuCommandBridge.validator)) {
        return false;
    }
    JSContext* ctx = state->menuCommandBridge.ctx;
    ::JSValue arg = JS_NewStringLen(ctx, type.c_str(), type.size());
    ::JSValue args[] = { arg };
    ::JSValue result = SafeJSCall(ctx, state->menuCommandBridge.validator, JS_UNDEFINED, 1, args, "menu command validator");
    bool enabled = JS_IsBool(result) ? (JS_ToBool(ctx, result) != 0) : false;
    JS_FreeValue(ctx, result);
    JS_FreeValue(ctx, arg);
    return enabled;
}

// Global Modifier Observer

void ElementBindings::SetGlobalModifierObserver(JSContext* ctx, ::JSValue callback) {
    auto* state = GetState(ctx);
    if (!state) return;
    state->globalModifierObserver.Clear();

    if (JS_IsFunction(ctx, callback)) {
        state->globalModifierObserver.ctx = ctx;
        state->globalModifierObserver.callback = JS_DupValue(ctx, callback);
    }
}

void ElementBindings::ClearGlobalModifierObserver(JSContext* ctx) {
    auto* state = GetState(ctx);
    if (state) state->globalModifierObserver.Clear();
}

void ElementBindings::CallGlobalModifierObserver(App* app, uint32_t modifiers) {
    if (!app) return;
    auto* state = internal::ElementStateOf(app);
    if (!state || !state->globalModifierObserver.ctx || JS_IsUndefined(state->globalModifierObserver.callback)) {
        return;
    }

    JSContext* ctx = state->globalModifierObserver.ctx;

    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "altKey",   JS_NewBool(ctx, (modifiers & Modifier::Alt)   ? 1 : 0));
    JS_SetPropertyStr(ctx, obj, "ctrlKey",  JS_NewBool(ctx, (modifiers & Modifier::Ctrl)  ? 1 : 0));
    JS_SetPropertyStr(ctx, obj, "shiftKey", JS_NewBool(ctx, (modifiers & Modifier::Shift) ? 1 : 0));
    JS_SetPropertyStr(ctx, obj, "metaKey",  JS_NewBool(ctx, (modifiers & Modifier::Meta)  ? 1 : 0));

    ::JSValue args[] = { obj };
    ::JSValue result = SafeJSCall(ctx, state->globalModifierObserver.callback, JS_UNDEFINED, 1, args, "global modifier observer");

    JS_FreeValue(ctx, result);
    JS_FreeValue(ctx, obj);
}

// Input Dispatch Batching (#784)

void ElementBindings::RunInputDispatch(App* app, InputDispatch kind, const std::function<void()>& dispatch) {
    auto* state = internal::ElementStateOf(app);
    if (!state || !state->inputDispatch.ctx || JS_IsUndefined(state->inputDispatch.runner)) {
        dispatch();
        return;
    }
    auto& d = state->inputDispatch;
    const bool nested = d.depth > 0;
    if (nested && d.depth != d.injectDepth) {
        dispatch();
        return;
    }
    JSContext* ctx = d.ctx;
    const bool agentRequest = kind == InputDispatch::AgentRequest;
    if (agentRequest) ++d.agentRequests;

    // A nested step runs while the dispatch around it is still in its
    // thunk: that one's slot comes back after, so its own `ran` stays true
    // and it never runs again.
    const std::function<void()>* const outerPending = d.pending;
    const bool outerRan = d.pendingRan;
    ++d.depth;
    d.pending = &dispatch;
    d.pendingRan = false;
    ::JSValue args[] = { JS_NewInt32(ctx, static_cast<int32_t>(kind)), JS_DupValue(ctx, d.runThunk),
                         JS_NewBool(ctx, InputDispatchDefersEffects(kind)), JS_NewBool(ctx, nested),
                         JS_NewBool(ctx, d.agentPosted > 0) };
    const std::string what = std::string("input dispatch (") + InputDispatchName(kind) + ")";
    ::JSValue result = SafeJSCall(ctx, d.runner, JS_UNDEFINED, 5, args, what.c_str());
    const bool ran = d.pendingRan;
    d.pending = outerPending;
    d.pendingRan = outerRan;
    --d.depth;
    if (agentRequest) --d.agentRequests;

    // A throw from the batch's flush (a render error) is logged by SafeJSCall;
    // a handler's own throw, by its element callback.
    if (JS_IsNumber(result)) {
        int32_t commits = 0;
        JS_ToInt32(ctx, &commits, result);
        auto& s = d.stats[static_cast<int>(kind)];
        ++s.dispatches;
        if (nested) ++s.nested;
        s.commits += static_cast<uint64_t>(commits > 0 ? commits : 0);
        if (commits >= 1) ++s.committed;
        if (commits >= 2) ++s.multi;
        if (commits > s.max) s.max = commits;
    }
    JS_FreeValue(ctx, result);
    JS_FreeValue(ctx, args[1]);

    // A runner that threw before calling run must not drop the event.
    if (!ran) dispatch();
}

bool ElementBindings::InAgentRequest(App* app) {
    auto* state = internal::ElementStateOf(app);
    return state && state->inputDispatch.agentRequests > 0;
}

ElementBindings::PostedInputScope::PostedInputScope(App* app, std::weak_ptr<void> alive, bool fromAgent)
    : _alive(std::move(alive)) {
    if (!fromAgent || _alive.expired()) return;
    _state = internal::ElementStateOf(app);
    if (_state) ++_state->inputDispatch.agentPosted;
}

ElementBindings::PostedInputScope::~PostedInputScope() {
    if (_state && !_alive.expired()) --_state->inputDispatch.agentPosted;
}

ElementBindings::InjectedInputScope::InjectedInputScope(App* app)
    : _state(internal::ElementStateOf(app)) {
    if (!_state) return;
    _prevInjectDepth = _state->inputDispatch.injectDepth;
    _state->inputDispatch.injectDepth = _state->inputDispatch.depth;
}

ElementBindings::InjectedInputScope::~InjectedInputScope() {
    if (_state) _state->inputDispatch.injectDepth = _prevInjectDepth;
}

// MAGERIE_INPUT_STATS=<file>: append one line per dispatch kind that ran.
static void DumpInputDispatchStats(const ElementBindingState& state) {
    const char* path = ::getenv("MAGERIE_INPUT_STATS");
    if (!path || !path[0]) return;
    FILE* f = std::fopen(path, "a");
    if (!f) return;
    const char* off = ::getenv("MAGERIE_INPUT_BATCH");
    const int batching = (off && off[0] == '0') ? 0 : 1;
    for (int i = 0; i < static_cast<int>(InputDispatch::Count); ++i) {
        const auto& s = state.inputDispatch.stats[i];
        if (s.dispatches == 0) continue;
        std::fprintf(f, "input-dispatch batching=%d kind=%s dispatches=%llu committed=%llu multi=%llu commits=%llu max=%d nested=%llu\n",
            batching, InputDispatchName(static_cast<InputDispatch>(i)),
            static_cast<unsigned long long>(s.dispatches), static_cast<unsigned long long>(s.committed),
            static_cast<unsigned long long>(s.multi), static_cast<unsigned long long>(s.commits), s.max,
            static_cast<unsigned long long>(s.nested));
    }
    std::fclose(f);
}

} // namespace magerie
