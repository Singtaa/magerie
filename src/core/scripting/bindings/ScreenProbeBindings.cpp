#include "scripting/bindings/ScreenProbeBindings.h"
#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "input/HitTesting.h"
#include "renderer/IRenderer.h"
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdlib>
#include <string>
#include <vector>

namespace magerie {

/** Elements whose rect covers (x, y) on screen, in paint order (#922 H7):
 *  hidden subtrees, zero opacity and clipped-away parts left out; pointer
 *  events ignored, so a click-through overlay counts. */
static void PaintedAt(Element* e, float x, float y, const Rect& clip, std::vector<Element*>& out) {
    if (e->IsHidden() || e->GetOpacity() <= 0.0f || !clip.Contains(x, y)) return;
    const Mat3 world = e->GetWorldTransform();
    const Rect& r = e->GetLayoutRect();
    const Point local = world.Inverse().Transform(Point(x, y));
    if (r.Contains(local.x, local.y)) out.push_back(e);
    const Rect childClip = e->ClipsChildren() ? clip.Intersection(world.TransformRect(r)) : clip;
    if (childClip.IsEmpty()) return;
    for (auto& child : e->GetPaintOrderedChildren()) PaintedAt(child.get(), x, y, childClip, out);
}

/** The testID, or the nearest named ancestor's plus the type, for a report. */
static std::string PaintName(Element* e) {
    if (!e->GetTestId().empty()) return e->GetTestId();
    const char* type = dynamic_cast<TextElement*>(e) ? "Text" : dynamic_cast<ImageElement*>(e) ? "Image"
        : dynamic_cast<PathElement*>(e) ? "Path" : dynamic_cast<IconElement*>(e) ? "Icon" : "Box";
    for (Element* a = e->GetParent(); a; a = a->GetParent())
        if (!a->GetTestId().empty()) return a->GetTestId() + " > " + type;
    return std::string("root > ") + type;
}

/** The element itself takes no press: HitTesting's pointerEvents inheritance
 *  (#630), decided by the nearest explicit setting from the element up. */
static bool TakesNoPress(const Element* e) {
    if (e->IsPointerEventsExplicit()) return e->IsPointerEventsNone();
    for (const Element* a = e->GetParent(); a; a = a->GetParent())
        if (a->IsPointerEventsExplicit()) return a->IsPointerEventsNone() && !a->IsPointerEventsBoxNone();
    return false;
}

void ScreenProbeBindings::Register(JSRuntime& runtime, JSValue& magerie) {
    SetTestOnlyProperty(magerie, "pressReceipt", runtime.NewFunction("pressReceipt",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1 || !app->GetRoot()) return JSValue(c, JS_NULL);
            const char* testId = JS_ToCString(c, argv[0]);
            if (!testId) return JSValue(c, JS_NULL);
            auto element = ElementBindings::FindByTestId(c, testId);
            JS_FreeCString(c, testId);
            if (!element) return JSValue(c, JS_NULL);

            const Rect r = element->GetScreenRect();
            double ox = r.width / 2, oy = r.height / 2;
            if (argc > 1 && JS_IsObject(argv[1])) {
                ::JSValue v = JS_GetPropertyStr(c, argv[1], "offsetX");
                if (!JS_IsUndefined(v)) JS_ToFloat64(c, &ox, v);
                JS_FreeValue(c, v);
                v = JS_GetPropertyStr(c, argv[1], "offsetY");
                if (!JS_IsUndefined(v)) JS_ToFloat64(c, &oy, v);
                JS_FreeValue(c, v);
            }
            const float x = r.x + static_cast<float>(ox), y = r.y + static_cast<float>(oy);

            Element* const target = element.get();
            Element* const hit = HitTesting::HitTest(app->GetRoot(), x, y);
            const bool passesThrough = TakesNoPress(target);
            bool reached = x < r.x || x > r.x + r.width || y < r.y || y > r.y + r.height;
            for (Element* e = hit; e && !reached; e = e->GetParent()) reached = e == target;
            for (Element* e = target->GetParent(); e && hit && passesThrough && !reached; e = e->GetParent()) reached = e == hit;

            std::vector<Element*> named;
            for (Element* e = hit; e; e = e->GetParent())
                if (!e->GetTestId().empty()) named.push_back(e);
            ::JSValue path = JS_NewArray(c);
            for (uint32_t i = 0; i < named.size(); i++)
                JS_SetPropertyUint32(c, path, i, JS_NewString(c, named[named.size() - 1 - i]->GetTestId().c_str()));

            ::JSValue receipt = JS_NewObject(c);
            JS_SetPropertyStr(c, receipt, "x", JS_NewFloat64(c, x));
            JS_SetPropertyStr(c, receipt, "y", JS_NewFloat64(c, y));
            JS_SetPropertyStr(c, receipt, "reachedTarget", JS_NewBool(c, reached));
            JS_SetPropertyStr(c, receipt, "passesThrough", JS_NewBool(c, passesThrough));
            JS_SetPropertyStr(c, receipt, "hit", JS_NewBool(c, hit != nullptr));
            JS_SetPropertyStr(c, receipt, "landedOn", named.empty() ? JS_NULL : JS_NewString(c, named.front()->GetTestId().c_str()));
            JS_SetPropertyStr(c, receipt, "hitPath", path);
            return JSValue(c, receipt);
        }));

    SetTestOnlyProperty(magerie, "paintedElementsAt", runtime.NewFunction("paintedElementsAt",
        [](JSContext* c, int argc, ::JSValue* argv) {
            ::JSValue arr = JS_NewArray(c);
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 2 || !app->GetRoot()) return JSValue(c, arr);
            double x = 0, y = 0;
            JS_ToFloat64(c, &x, argv[0]);
            JS_ToFloat64(c, &y, argv[1]);
            std::vector<Element*> painted;
            PaintedAt(app->GetRoot().get(), static_cast<float>(x), static_cast<float>(y), app->GetRoot()->GetScreenRect(), painted);
            for (uint32_t i = 0; i < painted.size(); i++)
                JS_SetPropertyUint32(c, arr, i, JS_NewString(c, PaintName(painted[i]).c_str()));
            return JSValue(c, arr);
        }));

    SetTestOnlyProperty(magerie, "paintedFraction", runtime.NewFunction("paintedFraction",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 1 || !app->GetRoot()) return JSValue(c, JS_NULL);
            const char* testId = JS_ToCString(c, argv[0]);
            if (!testId) return JSValue(c, JS_NULL);
            auto element = ElementBindings::FindByTestId(c, testId);
            JS_FreeCString(c, testId);
            if (!element) return JSValue(c, JS_NULL);
            int32_t perSide = 3;
            if (argc > 1 && JS_IsNumber(argv[1])) JS_ToInt32(c, &perSide, argv[1]);
            perSide = std::clamp(perSide, 1, 16);

            const Rect r = element->GetScreenRect().Intersection(app->GetRoot()->GetScreenRect());
            std::vector<std::pair<int, int>> points;
            if (!r.IsEmpty()) {
                for (int j = 0; j < perSide; j++)
                    for (int i = 0; i < perSide; i++)
                        points.emplace_back(static_cast<int>(r.x + r.width * (i + 0.5f) / perSide),
                                            static_cast<int>(r.y + r.height * (j + 0.5f) / perSide));
            }
            auto render = [&](bool update) {
                app->GetRenderer().RequestReadback();
                app->SetRenderDirty();
                if (update) app->Update();
                app->Render();
            };
            std::vector<std::array<uint8_t, 4>> with(points.size()), without(points.size());
            std::vector<bool> readable(points.size(), false);
            render(true);
            for (size_t k = 0; k < points.size(); k++)
                readable[k] = app->GetRenderer().ReadPixel(points[k].first, points[k].second, with[k].data());
            const float opacity = element->GetOpacity();
            element->SetOpacity(0.0f);
            render(false);
            for (size_t k = 0; k < points.size(); k++)
                if (readable[k]) readable[k] = app->GetRenderer().ReadPixel(points[k].first, points[k].second, without[k].data());
            element->SetOpacity(opacity);
            render(false);

            int samples = 0, inked = 0;
            for (size_t k = 0; k < points.size(); k++) {
                if (!readable[k]) continue;
                samples++;
                int diff = 0;
                for (int ch = 0; ch < 4; ch++) diff = std::max(diff, std::abs(with[k][ch] - without[k][ch]));
                if (diff > 8) inked++;
            }
            ::JSValue result = JS_NewObject(c);
            JS_SetPropertyStr(c, result, "samples", JS_NewInt32(c, samples));
            JS_SetPropertyStr(c, result, "inked", JS_NewInt32(c, inked));
            JS_SetPropertyStr(c, result, "unreadable", JS_NewInt32(c, static_cast<int32_t>(points.size()) - samples));
            return JSValue(c, result);
        }));

    SetTestOnlyProperty(magerie, "readScreenRegion", runtime.NewFunction("readScreenRegion",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app || argc < 4) return JSValue(c, JS_NULL);
            int32_t px = 0, py = 0, pw = 0, ph = 0;
            JS_ToInt32(c, &px, argv[0]);
            JS_ToInt32(c, &py, argv[1]);
            JS_ToInt32(c, &pw, argv[2]);
            JS_ToInt32(c, &ph, argv[3]);
            std::vector<uint8_t> bgra;
            int w = 0, h = 0;
            if (!app->GetRenderer().ReadbackFrame(bgra, w, h)) return JSValue(c, JS_NULL);
            if (pw <= 0 || ph <= 0 || px < 0 || py < 0 || int64_t(px) + pw > w || int64_t(py) + ph > h) {
                return JSValue(c, JS_ThrowRangeError(c, "readScreenRegion(%d, %d, %d, %d): outside the %dx%d device-pixel frame",
                    px, py, pw, ph, w, h));
            }
            std::vector<uint8_t> rgba(size_t(pw) * size_t(ph) * 4);
            for (int y = 0; y < ph; y++) {
                const uint8_t* src = bgra.data() + (size_t(py + y) * size_t(w) + size_t(px)) * 4;
                uint8_t* dst = rgba.data() + size_t(y) * size_t(pw) * 4;
                for (int x = 0; x < pw; x++, src += 4, dst += 4) {
                    dst[0] = src[2];
                    dst[1] = src[1];
                    dst[2] = src[0];
                    dst[3] = src[3];
                }
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewInt32(c, pw));
            JS_SetPropertyStr(c, obj, "height", JS_NewInt32(c, ph));
            JS_SetPropertyStr(c, obj, "data", JS_NewUint8ArrayCopy(c, rgba.data(), rgba.size()));
            return JSValue(c, obj);
        }));
}

} // namespace magerie
