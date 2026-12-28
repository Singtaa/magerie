// The window's test hooks (test-only, magerie-testing.d.ts): captures of the
// window as the OS composites it (captureWindow, readWindowPixel,
// windowCoverage, #922 M23), and the test window's place on the desktop
// (_testWindowForTests: Windows keeps a --test window hidden unless a test
// shows it). RegisterTestInjectionAPIs calls it.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include <cstdint>
#include <string>

namespace magerie {
namespace internal {

namespace {

/** Pixels of a composited window capture that show what is behind the window
 *  (alpha below 255) where the window's shape is solid: everywhere but outside
 *  the four rounded corners' arcs. The corner radius is read from the capture
 *  itself: on the top row the arc leaves exactly the radius clear at each end.
 *  A pixel inside a corner square counts only if it is inside the arc (with
 *  1.5 px for the arc's antialiasing). */
struct WindowCoverage {
    int cornerRadius = 0;
    long unpainted = 0;
    int firstX = -1, firstY = -1;
};
WindowCoverage MeasureWindowCoverage(const WindowCapture& cap) {
    WindowCoverage r;
    const int w = cap.width, h = cap.height;
    auto alpha = [&](int x, int y) { return cap.rgba[(static_cast<size_t>(y) * w + x) * 4 + 3]; };
    while (r.cornerRadius < w / 2 && alpha(r.cornerRadius, 0) < 255) r.cornerRadius++;
    const double rad = r.cornerRadius;
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            if (alpha(x, y) == 255) continue;
            // Distance past the arc, for a pixel in a corner square.
            const double cx = x < rad ? rad : (x >= w - rad ? w - rad : -1);
            const double cy = y < rad ? rad : (y >= h - rad ? h - rad : -1);
            if (cx >= 0 && cy >= 0) {
                const double dx = (x + 0.5) - cx, dy = (y + 0.5) - cy;
                if (std::sqrt(dx * dx + dy * dy) > rad - 1.5) continue;  // outside the arc: meant to be clear
            }
            if (r.unpainted++ == 0) { r.firstX = x; r.firstY = y; }
        }
    }
    return r;
}

} // namespace

void RegisterWindowTestAPIs(JSRuntime& runtime, JSValue& magerie) {
    SetTestOnlyProperty(magerie, "captureWindow", runtime.NewFunction("captureWindow",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1) return JSValue(c, JS_FALSE);
            const char* path = JS_ToCString(c, argv[0]);
            if (!path) return JSValue(c, JS_FALSE);
            std::string pathStr = path;
            JS_FreeCString(c, path);
            return JSValue(c, app->CaptureWindow(pathStr, nullptr) ? JS_TRUE : JS_FALSE);
        }));

    SetTestOnlyProperty(magerie, "readWindowPixel", runtime.NewFunction("readWindowPixel",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 2) return JSValue(c, JS_NULL);
            int32_t px = 0, py = 0;
            JS_ToInt32(c, &px, argv[0]);
            JS_ToInt32(c, &py, argv[1]);
            WindowCapture capture;
            if (!app->CaptureWindow("", &capture)) {
                if (capture.unavailable.empty()) return JSValue(c, JS_NULL);
                ::JSValue why = JS_NewObject(c);
                JS_SetPropertyStr(c, why, "unavailable", JS_NewString(c, capture.unavailable.c_str()));
                return JSValue(c, why);
            }
            if (px < 0 || py < 0 || px >= capture.width || py >= capture.height) return JSValue(c, JS_NULL);
            const uint8_t* p = &capture.rgba[(static_cast<size_t>(py) * capture.width + px) * 4];
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "r", JS_NewInt32(c, p[0]));
            JS_SetPropertyStr(c, obj, "g", JS_NewInt32(c, p[1]));
            JS_SetPropertyStr(c, obj, "b", JS_NewInt32(c, p[2]));
            JS_SetPropertyStr(c, obj, "a", JS_NewInt32(c, p[3]));
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, capture.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, capture.height));
            return JSValue(c, obj);
        }));

    SetTestOnlyProperty(magerie, "windowCoverage", runtime.NewFunction("windowCoverage",
        [](JSContext* c, int argc, ::JSValue* argv) {
            (void)argc; (void)argv;
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);
            WindowCapture capture;
            const bool ok = app->CaptureWindow("", &capture);
            if (ok && !capture.wholeOnDisplay) capture.unavailable = "the window is not wholly on a display";
            if (!ok || !capture.unavailable.empty()) {
                if (capture.unavailable.empty()) return JSValue(c, JS_NULL);
                ::JSValue why = JS_NewObject(c);
                JS_SetPropertyStr(c, why, "unavailable", JS_NewString(c, capture.unavailable.c_str()));
                JS_SetPropertyStr(c, why, "opaque", JS_NewBool(c, capture.opaque));
                return JSValue(c, why);
            }
            const WindowCoverage cov = MeasureWindowCoverage(capture);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, capture.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, capture.height));
            JS_SetPropertyStr(c, obj, "cornerRadius", JS_NewInt32(c, cov.cornerRadius));
            JS_SetPropertyStr(c, obj, "unpainted", JS_NewFloat64(c, static_cast<double>(cov.unpainted)));
            JS_SetPropertyStr(c, obj, "firstX", JS_NewInt32(c, cov.firstX));
            JS_SetPropertyStr(c, obj, "firstY", JS_NewInt32(c, cov.firstY));
            JS_SetPropertyStr(c, obj, "opaque", JS_NewBool(c, capture.opaque));
            return JSValue(c, obj);
        }));

    // _testWindowForTests(show?): the test window's place on the desktop, after
    // showing (true) or hiding (false) it. null where the platform keeps no
    // such state (the Mac's test window is always on screen).
    SetTestOnlyProperty(magerie, "_testWindowForTests", runtime.NewFunction("_testWindowForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);
            int show = -1;
            if (argc >= 1 && JS_IsBool(argv[0])) show = JS_ToBool(c, argv[0]) ? 1 : 0;
            TestWindowState state;
            if (!app->TestWindow(show, &state)) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "hidden", JS_NewBool(c, state.hidden));
            JS_SetPropertyStr(c, obj, "forced", JS_NewBool(c, state.forced));
            JS_SetPropertyStr(c, obj, "shows", JS_NewInt32(c, state.shows));
            JS_SetPropertyStr(c, obj, "shownMs", JS_NewFloat64(c, state.shownMs));
            JS_SetPropertyStr(c, obj, "activations", JS_NewInt32(c, state.activations));
            JS_SetPropertyStr(c, obj, "foregroundTakes", JS_NewInt32(c, state.foregroundTakes));
            JS_SetPropertyStr(c, obj, "foreground", JS_NewBool(c, state.foreground));
            JS_SetPropertyStr(c, obj, "noActivate", JS_NewBool(c, state.noActivate));
            JS_SetPropertyStr(c, obj, "taskbar", JS_NewBool(c, state.taskbar));
            return JSValue(c, obj);
        }));

    // _foregroundHandBackForTests(track?): where a foreground the hidden test
    // window took would go back now, after the tracking change `track` names
    // ("gone": a tracked window that closed; "shell": the desktop's window;
    // "siblings" / "sibling-tracked": other processes' cloaked windows, as
    // sibling shards' are, with their pids in `siblings`).
    // null where there is no such hand-back (the Mac).
    SetTestOnlyProperty(magerie, "_foregroundHandBackForTests", runtime.NewFunction("_foregroundHandBackForTests",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);
            std::string track;
            if (argc >= 1 && JS_IsString(argv[0])) {
                if (const char* s = JS_ToCString(c, argv[0])) {
                    track = s;
                    JS_FreeCString(c, s);
                }
            }
            ForegroundHandBack back;
            if (!app->ForegroundHandBackForTests(track, &back)) return JSValue(c, JS_NULL);
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "source", JS_NewString(c, back.source.c_str()));
            JS_SetPropertyStr(c, obj, "pid", JS_NewInt32(c, back.pid));
            if (track == "siblings" || track == "sibling-tracked") {
                ::JSValue pids = JS_NewArray(c);
                for (size_t i = 0; i < back.siblings.size(); i++)
                    JS_SetPropertyUint32(c, pids, static_cast<uint32_t>(i), JS_NewInt32(c, back.siblings[i]));
                JS_SetPropertyStr(c, obj, "siblings", pids);
                JS_SetPropertyStr(c, obj, "siblingsCloaked", JS_NewBool(c, back.siblingsCloaked));
            }
            return JSValue(c, obj);
        }));
}

} // namespace internal
} // namespace magerie
