#pragma once

#include "scripting/bindings/ElementBindings.h"
#include "scripting/bindings/ColorBindings.h"
#include "input/PointerEvent.h"
#include "input/KeyboardEvent.h"
#include "app/App.h"
#include "scripting/JSCallSafe.h"

namespace magerie {
namespace internal {

// Shared Helper Functions

// Convert Color to hex string (#RRGGBB or #RRGGBBAA)
std::string ColorToHex(const Color& color);

// Create JS color object from Color struct
::JSValue CreateJSColor(JSContext* ctx, const Color& color);

// Create JS PointerEvent object
::JSValue CreateJSPointerEvent(JSContext* ctx, PointerEvent& event);

// Create JS KeyboardEvent object
::JSValue CreateJSKeyboardEvent(JSContext* ctx, const KeyboardEvent& event);

// SafeJSCall is declared in scripting/JSCallSafe.h (magerie::SafeJSCall).
// All element bindings use it via name lookup falling through magerie::.

// Callback Data Structures

struct PointerCallbackData {
    JSContext* ctx;
    ::JSValue callback;
    ~PointerCallbackData() {
        if (ctx && !JS_IsUndefined(callback)) {
            JS_FreeValue(ctx, callback);
        }
    }
};

struct KeyboardCallbackData {
    JSContext* ctx;
    ::JSValue callback;
    ~KeyboardCallbackData() {
        if (ctx && !JS_IsUndefined(callback)) {
            JS_FreeValue(ctx, callback);
        }
    }
};

struct ScrollCallbackData {
    JSContext* ctx;
    ::JSValue callback;
    ~ScrollCallbackData() {
        if (ctx && !JS_IsUndefined(callback)) {
            JS_FreeValue(ctx, callback);
        }
    }
};

struct MagnifyCallbackData {
    JSContext* ctx;
    ::JSValue callback;
    ~MagnifyCallbackData() {
        if (ctx && !JS_IsUndefined(callback)) {
            JS_FreeValue(ctx, callback);
        }
    }
};

struct LayoutCallbackData {
    JSContext* ctx;
    ::JSValue callback;
    ~LayoutCallbackData() {
        if (ctx && !JS_IsUndefined(callback)) {
            JS_FreeValue(ctx, callback);
        }
    }
};

// Element Access Helpers

// The element state of the runtime `app` runs now: null before its first
// runtime and once teardown destroyed the states, the new runtime's after a
// reload. For entry points the platform calls with an App* (#926 A6).
ElementBindingState* ElementStateOf(App* app);

std::shared_ptr<Element> GetThisElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<BoxElement> GetThisBoxElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<TextElement> GetThisTextElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<TextInputElement> GetThisTextInputElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<PathElement> GetThisPathElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<ImageElement> GetThisImageElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<IconElement> GetThisIconElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<GridElement> GetThisGridElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<RulerElement> GetThisRulerElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<KeyBandElement> GetThisKeyBandElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<PixelGridElement> GetThisPixelGridElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<TerminalElement> GetThisTerminalElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<SpreadsheetElement> GetThisSpreadsheetElement(JSContext* ctx, ::JSValue thisVal);
std::shared_ptr<MeshViewElement> GetThisMeshViewElement(JSContext* ctx, ::JSValue thisVal);

// Prototype Setup Functions

// Each function sets up methods on the provided prototype object
void SetupBaseElementPrototype(JSContext* ctx, ::JSValue proto);
void SetupBoxElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupTextElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupTextInputElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupPathElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupImageElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto, App* app);
void SetupIconElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupGridElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupRulerElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupKeyBandElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupPixelGridElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupTerminalElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupSpreadsheetElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);
void SetupMeshViewElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto);

// Test Injection Registration

// magerie.window's document commands (WindowDocumentBindings.cpp):
// openNew, openFile, openNewAdopting, takePendingAdopt, isHeadless, quitApp.
// ElementBindings::Register calls it on the window namespace it builds.
void RegisterWindowDocumentAPIs(JSRuntime& runtime, JSValue& windowNS);

// magerie.window.pictureRegion and pictureRegionLater
// (WindowPictureBindings.cpp): a PNG of the window inside one rect, drawn now. Registered beside the document commands.
void RegisterWindowPictureAPIs(JSRuntime& runtime, JSValue& windowNS);

// magerie.agentLog (AgentLogBindings.cpp): the instance's log ring
// (runtime/AgentLog.h): noteToolCall, read, nextSeq.
void RegisterAgentLogAPIs(JSRuntime& runtime, JSValue& magerie);

// The OS menu bar's bridge and its test hooks (ElementMenuBindings.cpp);
// ElementBindings::Register calls it
void RegisterMenuCommandAPIs(JSRuntime& runtime, JSValue& magerie);

// The key held to talk (HoldKeyBindings.cpp): setHoldKey, setHoldTakesEscape.
void RegisterHoldKeyAPIs(JSRuntime& runtime, JSValue& magerie);

// Register all test/automation APIs on the magerie namespace
void RegisterTestInjectionAPIs(JSRuntime& runtime, JSValue& magerie);

// magerie.snapshotElementTree (ElementSnapshotBindings.cpp); RegisterTestInjectionAPIs calls it
void RegisterElementSnapshotAPI(JSRuntime& runtime, JSValue& magerie);

// The keyboard's test hooks (KeyInjectionBindings.cpp); RegisterTestInjectionAPIs calls it
void RegisterKeyInjectionAPIs(JSRuntime& runtime, JSValue& magerie);
void RegisterClipboardAPIs(JSRuntime& runtime, JSValue& magerie);

// The frame loop's test hooks (FrameLoopTestBindings.cpp); RegisterTestInjectionAPIs calls it
void RegisterFrameLoopTestAPIs(JSRuntime& runtime, JSValue& magerie);
// A texture's digest, hashed natively (TextureTestBindings.cpp); RegisterTestInjectionAPIs calls it
void RegisterTextureTestAPIs(JSRuntime& runtime, JSValue& magerie);
// The speech engine on a scripted decoder and mic (VoiceTestBindings.cpp); RegisterTestInjectionAPIs calls it
void RegisterVoiceTestAPIs(JSRuntime& runtime, JSValue& magerie);
// What is alive: element and Image counts, the JS heap (LiveCountTestBindings.cpp);
// RegisterTestInjectionAPIs calls it
void RegisterLiveCountTestAPIs(JSRuntime& runtime, JSValue& magerie);
// The window's test hooks (WindowTestBindings.cpp): composited captures, the
// test window's place on the desktop; RegisterTestInjectionAPIs calls it
void RegisterWindowTestAPIs(JSRuntime& runtime, JSValue& magerie);
// The binding states the runtime owns, created in teardown order's reverse, and
// their test hooks (BindingStates.cpp); ElementBindings::Register calls both
void CreateBindingStates(JSRuntime& runtime);
void RegisterBindingStateTestAPIs(JSRuntime& runtime, JSValue& magerie);

// The pointer injectors (InputInjectionBindings.cpp); RegisterTestInjectionAPIs calls it
void RegisterInputInjectionAPI(JSRuntime& runtime, JSValue& magerie);
// Moves the clock injected clicks are stamped by (#1202); magerie.advanceTime calls it
void AdvanceInjectedClickClock(double deltaMs);

} // namespace internal
} // namespace magerie
