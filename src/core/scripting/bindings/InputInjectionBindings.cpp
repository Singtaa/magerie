// Injected pointer input: a pointer event, a click, a drag, a hover, a
// scroll (a wheel's or a trackpad's) and a file drop, delivered as the OS
// would deliver them (#922 M15). A press of `button` holds it in `buttons`
// (a right drag is right-held), a hover keeps its modifiers, and a drop
// lands at the point asked for. The key injectors
// are KeyInjectionBindings.cpp. Tests drive the app through these; ContextMenu
// re-dispatches through injectPointerEvent, the one name here a shipped app
// keeps.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "runtime/MainLoop.h"
#include <cmath>
#include <cstring>
#include <string>
#include <vector>

namespace magerie {
namespace internal {

namespace {

// An options object's boolean (false when it is not an object).
bool BoolOption(JSContext* c, ::JSValueConst options, const char* name) {
    if (!JS_IsObject(options)) return false;
    ::JSValue v = JS_GetPropertyStr(c, options, name);
    const bool on = JS_ToBool(c, v) > 0;
    JS_FreeValue(c, v);
    return on;
}

// The test clock an injected click is stamped by (#1202), in seconds like an
// OS stamp. A double press is judged by its presses' stamps (pressTime.ts); an
// unstamped one falls back to the wall clock, where a loaded machine's stall
// between two clicks split a double click into two singles. This clock moves
// a fixed step a click and by magerie.advanceTime, never by wall time, so a
// test's double click is one however slow the run. It starts above 0, which
// an event reads as "no stamp".
constexpr double kClickStepSeconds = 0.050;
constexpr double kClickPressSeconds = 0.016;
double gClickClockSeconds = 1000.0;

// A click's presses are stamped only under --test: a --dev-ui click comes from
// a person or an agent at a shell, seconds apart, and is judged as a person's.
bool StampsClicks() {
    return g_testConfig.testMode;
}

// A JS array's strings (anything else in it skipped).
std::vector<std::string> StringArray(JSContext* c, ::JSValue array) {
    ::JSValue lenVal = JS_GetPropertyStr(c, array, "length");
    int32_t len = 0;
    JS_ToInt32(c, &len, lenVal);
    JS_FreeValue(c, lenVal);
    std::vector<std::string> out;
    for (int32_t i = 0; i < len; i++) {
        ::JSValue item = JS_GetPropertyUint32(c, array, i);
        if (JS_IsString(item)) {
            if (const char* str = JS_ToCString(c, item)) {
                out.push_back(str);
                JS_FreeCString(c, str);
            }
        }
        JS_FreeValue(c, item);
    }
    return out;
}

}  // namespace

namespace {

bool ReadNumber(JSContext* c, ::JSValueConst obj, const char* name, double& out) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    const bool has = !JS_IsUndefined(v);
    if (has) JS_ToFloat64(c, &out, v);
    JS_FreeValue(c, v);
    return has;
}

bool ReadInt(JSContext* c, ::JSValueConst obj, const char* name, int32_t& out) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    const bool has = !JS_IsUndefined(v);
    if (has) JS_ToInt32(c, &out, v);
    JS_FreeValue(c, v);
    return has;
}

bool ReadFlag(JSContext* c, ::JSValueConst obj, const char* name) {
    ::JSValue v = JS_GetPropertyStr(c, obj, name);
    const bool on = JS_ToBool(c, v) != 0;
    JS_FreeValue(c, v);
    return on;
}

/** What the click, drag and hover injectors read from their options object:
 *  button, modifiers (a mask, or shiftKey / ctrlKey / altKey / metaKey),
 *  steps, and an offset into the element. */
struct PointerOptions {
    uint32_t button = 0;
    uint32_t modifiers = 0;
    int steps = 10;
    double offsetX = NAN;
    double offsetY = NAN;
};

PointerOptions ReadPointerOptions(JSContext* c, int argc, ::JSValue* argv, int index) {
    PointerOptions o;
    if (argc <= index || !JS_IsObject(argv[index])) return o;
    ::JSValueConst obj = argv[index];
    int32_t n;
    if (ReadInt(c, obj, "button", n)) o.button = static_cast<uint32_t>(n);
    if (ReadInt(c, obj, "modifiers", n)) o.modifiers = static_cast<uint32_t>(n);
    if (ReadInt(c, obj, "steps", n)) o.steps = n > 0 ? n : 10;
    ReadNumber(c, obj, "offsetX", o.offsetX);
    ReadNumber(c, obj, "offsetY", o.offsetY);
    if (ReadFlag(c, obj, "shiftKey")) o.modifiers |= Modifier::Shift;
    if (ReadFlag(c, obj, "ctrlKey")) o.modifiers |= Modifier::Ctrl;
    if (ReadFlag(c, obj, "altKey")) o.modifiers |= Modifier::Alt;
    if (ReadFlag(c, obj, "metaKey")) o.modifiers |= Modifier::Meta;
    return o;
}

/** The held-buttons mask a press of `button` gives (0 left, 1 middle, 2 right). */
uint32_t HeldMask(uint32_t button) {
    if (button == 1) return MouseButton::Middle;
    if (button == 2) return MouseButton::Right;
    return MouseButton::Left;
}

/** A mouse event: a down or move holds `button`, an up or cancel holds none. */
PointerEvent MakePointer(PointerEventType type, float x, float y, uint32_t button, uint32_t modifiers) {
    PointerEvent e;
    e.injected = true;
    e.type = type;
    e.x = x;
    e.y = y;
    e.pointerType = PointerType::Mouse;
    e.pointerId = 0;
    e.button = button;
    e.buttons = (type == PointerEventType::Down || type == PointerEventType::Move) ? HeldMask(button) : 0;
    e.modifiers = modifiers;
    return e;
}

/** Down, `steps` moves along the line, up: all in one go (#922 M15c: frames
 *  between moves is the framework's gesture()). T keeps each caller's own
 *  arithmetic, float or double, so the positions stay byte for byte. */
template <typename T>
void Drag(App* app, T fromX, T fromY, T toX, T toY, const PointerOptions& o) {
    app->OnPointerEvent(MakePointer(PointerEventType::Down, static_cast<float>(fromX), static_cast<float>(fromY), o.button, o.modifiers));
    for (int i = 1; i <= o.steps; i++) {
        float t = static_cast<float>(i) / static_cast<float>(o.steps);
        float x = static_cast<float>(fromX + (toX - fromX) * t);
        float y = static_cast<float>(fromY + (toY - fromY) * t);
        app->OnPointerEvent(MakePointer(PointerEventType::Move, x, y, o.button, o.modifiers));
    }
    app->OnPointerEvent(MakePointer(PointerEventType::Up, static_cast<float>(toX), static_cast<float>(toY), o.button, o.modifiers));
}

void Click(App* app, float x, float y, const PointerOptions& o) {
    PointerEvent down = MakePointer(PointerEventType::Down, x, y, o.button, o.modifiers);
    PointerEvent up = MakePointer(PointerEventType::Up, x, y, o.button, o.modifiers);
    if (StampsClicks()) {
        down.timestamp = gClickClockSeconds;
        up.timestamp = gClickClockSeconds + kClickPressSeconds;
        gClickClockSeconds += kClickStepSeconds;
    }
    app->OnPointerEvent(down);
    app->OnPointerEvent(up);
}

void Hover(App* app, float x, float y, const PointerOptions& o) {
    PointerEvent e = MakePointer(PointerEventType::Move, x, y, 0, o.modifiers);
    e.buttons = 0;
    app->OnPointerEvent(e);
}

/** The element's screen rect; false when no element has the testId. */
bool ElementRect(JSContext* c, ::JSValueConst testIdVal, Rect& rect) {
    const char* testId = JS_ToCString(c, testIdVal);
    if (!testId) return false;
    auto element = ElementBindings::FindByTestId(c, testId);
    JS_FreeCString(c, testId);
    if (!element) return false;
    rect = element->GetScreenRect();
    return true;
}

} // namespace

void AdvanceInjectedClickClock(double deltaMs) {
    if (deltaMs > 0) gClickClockSeconds += deltaMs / 1000.0;
}

void RegisterInputInjectionAPI(JSRuntime& runtime, JSValue& magerie) {
    magerie.SetProperty("injectPointerEvent", runtime.NewFunction("injectPointerEvent",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 3) return JSValue(c, JS_UNDEFINED);

            const char* typeStr = JS_ToCString(c, argv[0]);
            if (!typeStr) return JSValue(c, JS_UNDEFINED);
            PointerEventType type;
            if (strcmp(typeStr, "down") == 0) type = PointerEventType::Down;
            else if (strcmp(typeStr, "move") == 0) type = PointerEventType::Move;
            else if (strcmp(typeStr, "up") == 0) type = PointerEventType::Up;
            else if (strcmp(typeStr, "cancel") == 0) type = PointerEventType::Cancel;
            else {
                JS_FreeCString(c, typeStr);
                return JSValue(c, JS_UNDEFINED);
            }
            JS_FreeCString(c, typeStr);

            double x, y;
            JS_ToFloat64(c, &x, argv[1]);
            JS_ToFloat64(c, &y, argv[2]);
            PointerEvent event = MakePointer(type, static_cast<float>(x), static_cast<float>(y), 0, 0);

            if (argc > 3 && JS_IsObject(argv[3])) {
                ::JSValueConst o = argv[3];
                int32_t n;
                double v;
                if (ReadInt(c, o, "button", n)) {
                    event.button = static_cast<uint32_t>(n);
                    if (event.buttons != 0) event.buttons = HeldMask(event.button);
                }
                if (ReadInt(c, o, "buttons", n)) event.buttons = static_cast<uint32_t>(n);
                if (ReadInt(c, o, "modifiers", n)) event.modifiers = static_cast<uint32_t>(n);
                // A stylus sample: pressure / tilt the OS would otherwise be
                // the only source of. Tilt and the eraser mark it a pen
                // (the tablet path); tiltX / tiltY are the normalized [-1, 1]
                // vector (PointerEvent.h).
                const char* pointerType = nullptr;
                ::JSValue ptVal = JS_GetPropertyStr(c, o, "pointerType");
                if (JS_IsString(ptVal)) pointerType = JS_ToCString(c, ptVal);
                if (pointerType) {
                    if (strcmp(pointerType, "pen") == 0) event.pointerType = PointerType::Pen;
                    JS_FreeCString(c, pointerType);
                }
                JS_FreeValue(c, ptVal);
                if (ReadNumber(c, o, "pressure", v)) event.pressure = static_cast<float>(v);
                if (ReadNumber(c, o, "tiltX", v)) { event.tiltX = static_cast<float>(v); event.pointerType = PointerType::Pen; }
                if (ReadNumber(c, o, "tiltY", v)) { event.tiltY = static_cast<float>(v); event.pointerType = PointerType::Pen; }
                if (ReadNumber(c, o, "twist", v)) event.twist = static_cast<float>(v);
                // The pen's eraser end (#899).
                ::JSValue eraserVal = JS_GetPropertyStr(c, o, "eraser");
                if (!JS_IsUndefined(eraserVal)) {
                    event.eraser = JS_ToBool(c, eraserVal) != 0;
                    event.pointerType = PointerType::Pen;
                }
                JS_FreeValue(c, eraserVal);
                // Per-sample time (seconds): a deterministic dt for the brush
                // smoothing / velocity estimator and replay.
                if (ReadNumber(c, o, "timestamp", v)) event.timestamp = v;
                // deferred: the OS's main queue runs it after this call
                // returns, between frames, where a person's event arrives.
                // Called from a frame (an agent request, a timer), the
                // event otherwise runs inside it, and the frame's own layout
                // follows before any timer its handlers set: a menu that
                // measured itself on a timer read every rect as zero only
                // after a real click. True means posted.
                ::JSValue deferredVal = JS_GetPropertyStr(c, o, "deferred");
                const bool deferred = JS_ToBool(c, deferredVal) == 1;
                JS_FreeValue(c, deferredVal);
                if (deferred) {
                    std::weak_ptr<void> alive = app->AliveTokenForTests();
                    const bool fromAgent = ElementBindings::InAgentRequest(app);
                    const bool posted = mainloop::PostToOSMainQueueForTests([app, alive, event, fromAgent] {
                        if (alive.expired()) return;
                        ElementBindings::PostedInputScope origin(app, alive, fromAgent);
                        app->OnPointerEvent(event);
                    });
                    return JSValue(c, posted ? JS_TRUE : JS_FALSE);
                }
            }

            app->OnPointerEvent(event);
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "injectClick", runtime.NewFunction("injectClick",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 2) return JSValue(c, JS_UNDEFINED);
            double x, y;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);
            Click(app, static_cast<float>(x), static_cast<float>(y), ReadPointerOptions(c, argc, argv, 2));
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "injectClickOnElement", runtime.NewFunction("injectClickOnElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            Rect r;
            if (!app || argc < 1 || !ElementRect(c, argv[0], r)) return JSValue(c, JS_FALSE);
            const PointerOptions o = ReadPointerOptions(c, argc, argv, 1);
            const float offsetX = std::isnan(o.offsetX) ? r.width / 2 : static_cast<float>(o.offsetX);
            const float offsetY = std::isnan(o.offsetY) ? r.height / 2 : static_cast<float>(o.offsetY);
            Click(app, r.x + offsetX, r.y + offsetY, o);
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "injectDrag", runtime.NewFunction("injectDrag",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 4) return JSValue(c, JS_FALSE);
            double fromX, fromY, toX, toY;
            JS_ToFloat64(c, &fromX, argv[0]);
            JS_ToFloat64(c, &fromY, argv[1]);
            JS_ToFloat64(c, &toX, argv[2]);
            JS_ToFloat64(c, &toY, argv[3]);
            Drag<double>(app, fromX, fromY, toX, toY, ReadPointerOptions(c, argc, argv, 4));
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "injectDragOnElement", runtime.NewFunction("injectDragOnElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            Rect r;
            if (!app || argc < 3 || !ElementRect(c, argv[0], r)) return JSValue(c, JS_FALSE);
            double deltaX, deltaY;
            JS_ToFloat64(c, &deltaX, argv[1]);
            JS_ToFloat64(c, &deltaY, argv[2]);
            const float fromX = r.x + r.width / 2;
            const float fromY = r.y + r.height / 2;
            Drag<float>(app, fromX, fromY, fromX + static_cast<float>(deltaX), fromY + static_cast<float>(deltaY),
                        ReadPointerOptions(c, argc, argv, 3));
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "injectHover", runtime.NewFunction("injectHover",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 2) return JSValue(c, JS_FALSE);
            double x, y;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);
            Hover(app, static_cast<float>(x), static_cast<float>(y), ReadPointerOptions(c, argc, argv, 2));
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "injectHoverOnElement", runtime.NewFunction("injectHoverOnElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            Rect r;
            if (!app || argc < 1 || !ElementRect(c, argv[0], r)) return JSValue(c, JS_FALSE);
            Hover(app, r.x + r.width / 2, r.y + r.height / 2, ReadPointerOptions(c, argc, argv, 1));
            return JSValue(c, JS_TRUE);
        }));

    SetTestOnlyProperty(magerie, "injectFileDrop", runtime.NewFunction("injectFileDrop",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 2 || !JS_IsArray(argv[1])) return JSValue(c, JS_FALSE);

            double x = NAN, y = NAN;
            if (argc > 2 && JS_IsObject(argv[2])) {
                ReadNumber(c, argv[2], "x", x);
                ReadNumber(c, argv[2], "y", y);
            }
            if (std::isnan(x) || std::isnan(y)) {
                Rect r;
                if (JS_IsNull(argv[0]) || !ElementRect(c, argv[0], r)) return JSValue(c, JS_FALSE);
                x = r.x + r.width / 2;
                y = r.y + r.height / 2;
            }

            app->OnFileDrop(StringArray(c, argv[1]), static_cast<float>(x), static_cast<float>(y));
            return JSValue(c, JS_TRUE);
        }));

    // injectExternalDrag(phase, x, y, files): a drag from another app through
    // the platform's real drag destination (App::InjectExternalDragForTests);
    // false where the platform has none.
    SetTestOnlyProperty(magerie, "injectExternalDrag", runtime.NewFunction("injectExternalDrag",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 4 || !JS_IsString(argv[0]) || !JS_IsArray(argv[3])) return JSValue(c, JS_FALSE);
            std::string phase;
            if (const char* s = JS_ToCString(c, argv[0])) {
                phase = s;
                JS_FreeCString(c, s);
            }
            double x = 0, y = 0;
            JS_ToFloat64(c, &x, argv[1]);
            JS_ToFloat64(c, &y, argv[2]);
            const bool ok = app->InjectExternalDragForTests(phase, static_cast<float>(x), static_cast<float>(y), StringArray(c, argv[3]));
            return JSValue(c, JS_NewBool(c, ok));
        }));

    SetTestOnlyProperty(magerie, "injectScroll", runtime.NewFunction("injectScroll",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 4) {
                return JSValue(c, JS_FALSE);
            }

            double x, y, deltaX, deltaY;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);
            JS_ToFloat64(c, &deltaX, argv[2]);
            JS_ToFloat64(c, &deltaY, argv[3]);
            // { wheel }: a mouse wheel's notches, not a trackpad's. { deferred }:
            // the OS's main queue runs it between frames, where a person's
            // wheel arrives (as injectPointerEvent's); true then means posted.
            const bool wheel = argc > 4 && BoolOption(c, argv[4], "wheel");
            if (argc > 4 && BoolOption(c, argv[4], "deferred")) {
                std::weak_ptr<void> alive = app->AliveTokenForTests();
                const float fx = static_cast<float>(x), fy = static_cast<float>(y);
                const float fdx = static_cast<float>(deltaX), fdy = static_cast<float>(deltaY);
                const bool fromAgent = ElementBindings::InAgentRequest(app);
                const bool posted = mainloop::PostToOSMainQueueForTests([app, alive, fx, fy, fdx, fdy, wheel, fromAgent] {
                    if (alive.expired()) return;
                    ElementBindings::PostedInputScope origin(app, alive, fromAgent);
                    app->OnScroll(fdx, fdy, fx, fy, wheel);
                });
                return JSValue(c, posted ? JS_TRUE : JS_FALSE);
            }

            // Returns whether a scroll handler CONSUMED the event: what the
            // platform layer sees (Windows falls through to wheel-zoom on
            // false), so tests can assert the routing.
            bool consumed = app->OnScroll(static_cast<float>(deltaX), static_cast<float>(deltaY),
                                          static_cast<float>(x), static_cast<float>(y), wheel);

            return JSValue(c, consumed ? JS_TRUE : JS_FALSE);
        }));

    SetTestOnlyProperty(magerie, "injectScrollOnElement", runtime.NewFunction("injectScrollOnElement",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            ElementBindings::InjectedInputScope injected(app);
            if (!app || argc < 3) {
                return JSValue(c, JS_FALSE);
            }

            Rect screenRect;
            if (!ElementRect(c, argv[0], screenRect)) return JSValue(c, JS_FALSE);
            double deltaX, deltaY;
            JS_ToFloat64(c, &deltaX, argv[1]);
            JS_ToFloat64(c, &deltaY, argv[2]);
            float x = screenRect.x + screenRect.width / 2;
            float y = screenRect.y + screenRect.height / 2;
            // { wheel: true }: as a mouse wheel's notches, not a trackpad's.
            const bool wheel = argc > 3 && BoolOption(c, argv[3], "wheel");

            // See injectScroll: the return value is the CONSUMED bool so tests
            // can assert wheel routing (false = Windows would zoom instead).
            bool consumed = app->OnScroll(static_cast<float>(deltaX), static_cast<float>(deltaY), x, y, wheel);

            return JSValue(c, consumed ? JS_TRUE : JS_FALSE);
        }));
}

} // namespace internal
} // namespace magerie
