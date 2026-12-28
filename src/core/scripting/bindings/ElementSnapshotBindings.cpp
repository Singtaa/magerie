// magerie.snapshotElementTree (test-only): the element tree as nested JS
// objects, the shape js/src/frame-debugger/types.ts declares as
// ElementSnapshot. What each element is, where, what it paints (#922 M20),
// its scroll state (#922 M19), and under { colors: true } each Text's final
// colour and ground (#922 H8, TextGround.h). The frame debugger, auditLayout,
// getVisibility, explore and "magerie ui tree" read it.

#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/bindings/TestOnlyBindings.h"
#include "scripting/bindings/TextGround.h"
#include "elements/PathElement.h"
#include "elements/BoxElement.h"
#include "elements/TextElement.h"
#include "elements/TextInputElement.h"
#include "elements/ImageElement.h"
#include "elements/IconElement.h"
#include <cmath>
#include <cstdio>
#include <functional>
#include <string>
#include <unordered_map>

namespace magerie {
namespace internal {

void RegisterElementSnapshotAPI(JSRuntime& runtime, JSValue& magerie) {
    SetTestOnlyProperty(magerie, "snapshotElementTree", runtime.NewFunction("snapshotElementTree",
        [](JSContext* c, int argc, ::JSValue* argv) {
            App* app = ElementBindings::GetApp(c);
            if (!app) return JSValue(c, JS_NULL);

            auto root = app->GetRoot();
            if (!root) return JSValue(c, JS_NULL);

            int maxDepth = -1;  // -1 = unlimited
            bool testIdOnly = false;
            bool withColors = false;

            if (argc > 0 && JS_IsObject(argv[0])) {
                ::JSValue depthVal = JS_GetPropertyStr(c, argv[0], "depth");
                if (!JS_IsUndefined(depthVal)) {
                    int32_t d;
                    JS_ToInt32(c, &d, depthVal);
                    maxDepth = d;
                }
                JS_FreeValue(c, depthVal);

                ::JSValue testIdOnlyVal = JS_GetPropertyStr(c, argv[0], "testIdOnly");
                if (JS_ToBool(c, testIdOnlyVal)) {
                    testIdOnly = true;
                }
                JS_FreeValue(c, testIdOnlyVal);

                ::JSValue colorsVal = JS_GetPropertyStr(c, argv[0], "colors");
                withColors = JS_ToBool(c, colorsVal);
                JS_FreeValue(c, colorsVal);
            }

            // { colors: true } (#922 H8): each Text's final colour and the
            // ground under it, composited in paint order (TextGround.h).
            std::unordered_map<const Element*, TextGround> grounds;
            if (withColors) grounds = ComputeTextGrounds(root.get(), app->GetAnimationController());
            auto rgb = [c](const Color& col) {
                ::JSValue o = JS_NewObject(c);
                JS_SetPropertyStr(c, o, "r", JS_NewInt32(c, static_cast<int32_t>(std::lround(col.r * 255.0f))));
                JS_SetPropertyStr(c, o, "g", JS_NewInt32(c, static_cast<int32_t>(std::lround(col.g * 255.0f))));
                JS_SetPropertyStr(c, o, "b", JS_NewInt32(c, static_cast<int32_t>(std::lround(col.b * 255.0f))));
                return o;
            };
            // Always eight digits, rounded (ColorToHex drops an opaque alpha).
            auto hex = [c](const Color& col) {
                auto ch = [](float v) { return static_cast<int>(std::lround(std::fmin(std::fmax(v, 0.0f), 1.0f) * 255.0f)); };
                char buf[10];
                std::snprintf(buf, sizeof buf, "#%02x%02x%02x%02x", ch(col.r), ch(col.g), ch(col.b), ch(col.a));
                return JS_NewString(c, buf);
            };
            // Paint order (#922 M20): each element's place in the order the
            // renderer draws, depth first, a parent before its children.
            std::unordered_map<const Element*, int32_t> paintIndex;
            std::function<void(Element*)> order = [&](Element* e) {
                paintIndex.emplace(e, static_cast<int32_t>(paintIndex.size()));
                for (const auto& child : e->GetPaintOrderedChildren()) order(child.get());
            };
            order(root.get());

            // Helper to determine element type name
            auto getTypeName = [](Element* elem) -> const char* {
                if (dynamic_cast<TextInputElement*>(elem)) return "TextInput";
                if (dynamic_cast<TextElement*>(elem)) return "Text";
                if (dynamic_cast<PathElement*>(elem)) return "Path";
                if (dynamic_cast<ImageElement*>(elem)) return "Image";
                if (dynamic_cast<IconElement*>(elem)) return "Icon";
                if (dynamic_cast<BoxElement*>(elem)) return "Box";
                return "Element";
            };

            // Helper to get text content (for Text/TextInput elements)
            auto getTextContent = [](Element* elem) -> const char* {
                if (auto* textElem = dynamic_cast<TextElement*>(elem)) {
                    return textElem->GetText().c_str();
                }
                if (auto* inputElem = dynamic_cast<TextInputElement*>(elem)) {
                    return inputElem->GetText().c_str();
                }
                return nullptr;
            };

            // Append one child snapshot to a children array. In testIdOnly mode
            // a node WITHOUT a testId returns an ARRAY of its testId-bearing
            // descendants, which every caller splices in rather than nests, so
            // "children" stays ElementSnapshot[] (#618).
            auto appendSnapshot = [&](::JSValue arr, uint32_t& idx, ::JSValue snap) {
                if (JS_IsNull(snap) || !JS_IsObject(snap)) { JS_FreeValue(c, snap); return; }
                if (!JS_IsArray(snap)) { JS_SetPropertyUint32(c, arr, idx++, snap); return; }
                ::JSValue lenVal = JS_GetPropertyStr(c, snap, "length");
                int32_t len = 0;
                JS_ToInt32(c, &len, lenVal);
                JS_FreeValue(c, lenVal);
                for (int32_t i = 0; i < len; i++) {
                    JS_SetPropertyUint32(c, arr, idx++, JS_GetPropertyUint32(c, snap, i));
                }
                JS_FreeValue(c, snap);
            };

            // Recursive snapshot function (isRoot forces object output even in testIdOnly mode)
            std::function<::JSValue(Element*, int, bool)> snapshot = [&](Element* elem, int depth, bool isRoot) -> ::JSValue {
                if (!elem) return JS_NULL;

                const std::string& testId = elem->GetTestId();

                // If testIdOnly, skip elements without testId (but still recurse to children)
                // Exception: root is always returned as an object
                if (testIdOnly && testId.empty() && !isRoot) {
                    // Collect children that have testIds (or have descendants with testIds)
                    ::JSValue arr = JS_NewArray(c);
                    uint32_t idx = 0;
                    if (maxDepth < 0 || depth < maxDepth) {
                        for (const auto& child : elem->GetChildren()) {
                            appendSnapshot(arr, idx, snapshot(child.get(), depth + 1, false));
                        }
                    }
                    if (idx == 0) {
                        JS_FreeValue(c, arr);
                        return JS_NULL;
                    }
                    return arr;
                }

                ::JSValue obj = JS_NewObject(c);

                JS_SetPropertyStr(c, obj, "type", JS_NewString(c, getTypeName(elem)));

                if (!testId.empty()) {
                    JS_SetPropertyStr(c, obj, "testId", JS_NewString(c, testId.c_str()));
                } else {
                    JS_SetPropertyStr(c, obj, "testId", JS_NULL);
                }

                Rect screenRect = elem->GetScreenRect();
                ::JSValue rectObj = JS_NewObject(c);
                JS_SetPropertyStr(c, rectObj, "x", JS_NewFloat64(c, screenRect.x));
                JS_SetPropertyStr(c, rectObj, "y", JS_NewFloat64(c, screenRect.y));
                JS_SetPropertyStr(c, rectObj, "w", JS_NewFloat64(c, screenRect.width));
                JS_SetPropertyStr(c, rectObj, "h", JS_NewFloat64(c, screenRect.height));
                JS_SetPropertyStr(c, obj, "rect", rectObj);

                JS_SetPropertyStr(c, obj, "opacity", JS_NewFloat64(c, elem->GetOpacity()));
                JS_SetPropertyStr(c, obj, "visible", JS_NewBool(c, elem->GetOpacity() > 0));
                JS_SetPropertyStr(c, obj, "hovered", JS_NewBool(c, elem->IsHovered()));
                // Whether this element CLIPS its children (#582). Without it
                // the visibility checker had to assume any ancestor whose rect
                // did not contain the element clipped it, which false-negatives
                // on every below-node panel (title pills, timeline inspectors,
                // the material light panel) - all of which deliberately hang
                // outside a non-clipping positioned ancestor.
                JS_SetPropertyStr(c, obj, "clipsChildren", JS_NewBool(c, !elem->IsOverflowVisible()));
                // A scroller's state (#922 M19), so auditLayout can tell content a
                // scroll brings into view from content past the end of it.
                if (elem->IsScrollEnabled() || elem->HasScrollOffset()
                    || elem->GetContentWidth() > 0 || elem->GetContentHeight() > 0) {
                    ::JSValue scrollObj = JS_NewObject(c);
                    JS_SetPropertyStr(c, scrollObj, "enabled", JS_NewBool(c, elem->IsScrollEnabled()));
                    JS_SetPropertyStr(c, scrollObj, "x", JS_NewFloat64(c, elem->GetScrollOffsetX()));
                    JS_SetPropertyStr(c, scrollObj, "y", JS_NewFloat64(c, elem->GetScrollOffsetY()));
                    JS_SetPropertyStr(c, scrollObj, "contentW", JS_NewFloat64(c, elem->GetContentWidth()));
                    JS_SetPropertyStr(c, scrollObj, "contentH", JS_NewFloat64(c, elem->GetContentHeight()));
                    JS_SetPropertyStr(c, obj, "scroll", scrollObj);
                }
                JS_SetPropertyStr(c, obj, "pressed", JS_NewBool(c, elem->IsPressed()));
                // What it paints (#922 M20), colours as #rrggbbaa: a box's fill,
                // border (null at width 0) and corner radius; a text's colour.
                ::JSValue style = JS_NewObject(c);
                if (auto* box = dynamic_cast<BoxElement*>(elem)) {
                    JS_SetPropertyStr(c, style, "bg", hex(box->GetEffectiveBackgroundColor()));
                    ::JSValue border = JS_NULL;
                    if (box->GetBorderWidth() > 0) {
                        border = JS_NewObject(c);
                        JS_SetPropertyStr(c, border, "width", JS_NewFloat64(c, box->GetBorderWidth()));
                        JS_SetPropertyStr(c, border, "color", hex(box->GetBorderColor()));
                    }
                    JS_SetPropertyStr(c, style, "border", border);
                    JS_SetPropertyStr(c, style, "radius", JS_NewFloat64(c, box->GetCornerRadius()));
                } else if (auto* textElem = dynamic_cast<TextElement*>(elem)) {
                    JS_SetPropertyStr(c, style, "fg", hex(textElem->GetTextColor()));
                } else if (auto* inputElem = dynamic_cast<TextInputElement*>(elem)) {
                    JS_SetPropertyStr(c, style, "fg", hex(inputElem->GetTextColor()));
                }
                JS_SetPropertyStr(c, obj, "style", style);
                JS_SetPropertyStr(c, obj, "paintIndex", JS_NewInt32(c, paintIndex[elem]));

                // Transform
                const Transform2D& t = elem->GetTransform();
                bool hasTransform = t.translateX != 0 || t.translateY != 0 ||
                                    t.scaleX != 1 || t.scaleY != 1 || t.rotation != 0;
                if (hasTransform) {
                    ::JSValue transformObj = JS_NewObject(c);
                    JS_SetPropertyStr(c, transformObj, "tx", JS_NewFloat64(c, t.translateX));
                    JS_SetPropertyStr(c, transformObj, "ty", JS_NewFloat64(c, t.translateY));
                    JS_SetPropertyStr(c, transformObj, "sx", JS_NewFloat64(c, t.scaleX));
                    JS_SetPropertyStr(c, transformObj, "sy", JS_NewFloat64(c, t.scaleY));
                    JS_SetPropertyStr(c, transformObj, "rot", JS_NewFloat64(c, t.rotation));
                    JS_SetPropertyStr(c, obj, "transform", transformObj);
                } else {
                    JS_SetPropertyStr(c, obj, "transform", JS_NULL);
                }

                // Text content
                const char* text = getTextContent(elem);
                if (text) {
                    JS_SetPropertyStr(c, obj, "text", JS_NewString(c, text));
                } else {
                    JS_SetPropertyStr(c, obj, "text", JS_NULL);
                }

                auto ground = grounds.find(elem);
                if (ground != grounds.end()) {
                    ::JSValue colors = JS_NewObject(c);
                    JS_SetPropertyStr(c, colors, "invisible", JS_NewBool(c, ground->second.invisible));
                    JS_SetPropertyStr(c, colors, "inactive", JS_NewBool(c, ground->second.inactive));
                    if (auto* t = dynamic_cast<TextElement*>(elem)) {
                        JS_SetPropertyStr(c, colors, "fontSize", JS_NewFloat64(c, t->GetFontSize()));
                        JS_SetPropertyStr(c, colors, "fontWeight", JS_NewInt32(c, static_cast<int32_t>(t->GetFontWeight())));
                    }
                    ::JSValue runs = JS_NewArray(c);
                    uint32_t runIdx = 0;
                    for (const auto& run : ground->second.runs) {
                        ::JSValue r = JS_NewObject(c);
                        JS_SetPropertyStr(c, r, "ink", rgb(run.ink));
                        JS_SetPropertyStr(c, r, "ground", run.unknown ? JS_NULL : rgb(run.ground));
                        JS_SetPropertyStr(c, r, "unknown", run.unknown ? JS_NewString(c, run.unknown) : JS_NULL);
                        JS_SetPropertyUint32(c, runs, runIdx++, r);
                    }
                    JS_SetPropertyStr(c, colors, "runs", runs);
                    JS_SetPropertyStr(c, obj, "colors", colors);
                }

                // Children
                ::JSValue childArr = JS_NewArray(c);
                uint32_t idx = 0;
                if (maxDepth < 0 || depth < maxDepth) {
                    for (const auto& child : elem->GetChildren()) {
                        appendSnapshot(childArr, idx, snapshot(child.get(), depth + 1, false));
                    }
                }
                JS_SetPropertyStr(c, obj, "children", childArr);

                return obj;
            };

            ::JSValue result = snapshot(root.get(), 0, true);
            return JSValue(c, result);
        }));
}

} // namespace internal
} // namespace magerie
