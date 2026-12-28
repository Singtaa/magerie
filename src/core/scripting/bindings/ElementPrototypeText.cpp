#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/JSBoundary.h"
#include "elements/TextElement.h"
#include "elements/TextSelectionHelpers.h"
#include <algorithm>
#include <cstdio>

namespace magerie {
namespace internal {

// TextElement Prototype

void SetupTextElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetText(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setText", 1));

    JS_SetPropertyStr(ctx, proto, "getText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                return JS_NewString(c, elem->GetText().c_str());
            }
            return JS_UNDEFINED;
        }, "getText", 0));

    JS_SetPropertyStr(ctx, proto, "setFontSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetFontSize(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFontSize", 1));

    JS_SetPropertyStr(ctx, proto, "setFontWeight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetFontWeight(static_cast<FontWeight>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFontWeight", 1));

    JS_SetPropertyStr(ctx, proto, "setTextColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetTextColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setTextColor", 1));

    JS_SetPropertyStr(ctx, proto, "setNumberOfLines",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetNumberOfLines(v);
            }
            return JS_DupValue(c, thisVal);
        }, "setNumberOfLines", 1));

    // getNumberOfLines() -> int (0 = unlimited / wraps freely). Lets tests
    // distinguish a single-line-clamped label (ellipsizable) from one that
    // wraps, which is the signal truncation detection needs.
    JS_SetPropertyStr(ctx, proto, "getNumberOfLines",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                return JS_NewInt32(c, elem->GetNumberOfLines());
            }
            return JS_UNDEFINED;
        }, "getNumberOfLines", 0));

    // Text-box trim mode: "cap" (default, reserves cap mass only) or "none"
    // (reserves full ascent+descent). Used by test-side layout audits to tell
    // a cap-trimmed label from a BodyText-style multi-line block.
    JS_SetPropertyStr(ctx, proto, "getTextBoxTrim",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                return JS_NewString(c, elem->GetTextBoxTrim() ? "cap" : "none");
            }
            return JS_UNDEFINED;
        }, "getTextBoxTrim", 0));

    JS_SetPropertyStr(ctx, proto, "setTextOverflow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    if (strcmp(str, "ellipsis") == 0) {
                        elem->SetTextOverflow(TextOverflow::Ellipsis);
                    } else {
                        elem->SetTextOverflow(TextOverflow::Clip);
                    }
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setTextOverflow", 1));

    JS_SetPropertyStr(ctx, proto, "setFontFamily",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetFontFamily(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setFontFamily", 1));

    JS_SetPropertyStr(ctx, proto, "getFontFamily",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                return JS_NewString(c, elem->GetFontFamily().c_str());
            }
            return JS_UNDEFINED;
        }, "getFontFamily", 0));

    // Property getters
    JS_SetPropertyStr(ctx, proto, "getTextColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                const auto& color = elem->GetTextColor();
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "r", JS_NewFloat64(c, color.r));
                JS_SetPropertyStr(c, obj, "g", JS_NewFloat64(c, color.g));
                JS_SetPropertyStr(c, obj, "b", JS_NewFloat64(c, color.b));
                JS_SetPropertyStr(c, obj, "a", JS_NewFloat64(c, color.a));
                return obj;
            }
            return JS_UNDEFINED;
        }, "getTextColor", 0));

    JS_SetPropertyStr(ctx, proto, "getFontSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                return JS_NewFloat64(c, elem->GetFontSize());
            }
            return JS_UNDEFINED;
        }, "getFontSize", 0));

    JS_SetPropertyStr(ctx, proto, "getFontWeight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                return JS_NewInt32(c, static_cast<int32_t>(elem->GetFontWeight()));
            }
            return JS_UNDEFINED;
        }, "getFontWeight", 0));

    JS_SetPropertyStr(ctx, proto, "setFontStyle",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetFontStyle(static_cast<FontStyle>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFontStyle", 1));

    JS_SetPropertyStr(ctx, proto, "setLetterSpacing",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetLetterSpacing(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setLetterSpacing", 1));

    JS_SetPropertyStr(ctx, proto, "setLineHeight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetLineHeight(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setLineHeight", 1));

    JS_SetPropertyStr(ctx, proto, "setTextDecoration",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetTextDecoration(static_cast<uint8_t>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setTextDecoration", 1));

    JS_SetPropertyStr(ctx, proto, "getTextDecoration",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            (void)argc; (void)argv;
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                return JS_NewInt32(c, static_cast<int32_t>(elem->GetTextDecoration()));
            }
            return JS_NewInt32(c, 0);
        }, "getTextDecoration", 0));

    JS_SetPropertyStr(ctx, proto, "setTextBoxTrim",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetTextBoxTrim(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setTextBoxTrim", 1));

    JS_SetPropertyStr(ctx, proto, "setTextAlign",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    auto align = TextAlign::Left;
                    if (strcmp(str, "center") == 0) align = TextAlign::Center;
                    else if (strcmp(str, "right") == 0) align = TextAlign::Right;
                    elem->SetTextAlign(align);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setTextAlign", 1));

    // Text shadow
    JS_SetPropertyStr(ctx, proto, "setTextShadow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 3) {
                double offsetX, offsetY, blurRadius;
                JS_ToFloat64(c, &offsetX, argv[0]);
                JS_ToFloat64(c, &offsetY, argv[1]);
                JS_ToFloat64(c, &blurRadius, argv[2]);
                Color color = ColorBindings::GetColor(c, argv[3]);
                elem->SetTextShadow(static_cast<float>(offsetX), static_cast<float>(offsetY),
                                    static_cast<float>(blurRadius), color);
            }
            return JS_DupValue(c, thisVal);
        }, "setTextShadow", 4));

    JS_SetPropertyStr(ctx, proto, "clearTextShadow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                elem->ClearTextShadow();
            }
            return JS_DupValue(c, thisVal);
        }, "clearTextShadow", 0));

    // Text selection support
    JS_SetPropertyStr(ctx, proto, "setSelectable",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetSelectable(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setSelectable", 1));

    JS_SetPropertyStr(ctx, proto, "isSelectable",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                return JS_NewBool(c, elem->IsSelectable());
            }
            return JS_FALSE;
        }, "isSelectable", 0));

    JS_SetPropertyStr(ctx, proto, "handleSelectClick",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 1) {
                double x, y;
                JS_ToFloat64(c, &x, argv[0]);
                JS_ToFloat64(c, &y, argv[1]);
                elem->HandleSelectClick(static_cast<float>(x), static_cast<float>(y));
            }
            return JS_DupValue(c, thisVal);
        }, "handleSelectClick", 2));

    JS_SetPropertyStr(ctx, proto, "handleSelectDragStart",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 1) {
                double x, y;
                JS_ToFloat64(c, &x, argv[0]);
                JS_ToFloat64(c, &y, argv[1]);
                elem->HandleSelectDragStart(static_cast<float>(x), static_cast<float>(y));
            }
            return JS_DupValue(c, thisVal);
        }, "handleSelectDragStart", 2));

    JS_SetPropertyStr(ctx, proto, "handleSelectDragMove",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 1) {
                double x, y;
                JS_ToFloat64(c, &x, argv[0]);
                JS_ToFloat64(c, &y, argv[1]);
                elem->HandleSelectDragMove(static_cast<float>(x), static_cast<float>(y));
            }
            return JS_DupValue(c, thisVal);
        }, "handleSelectDragMove", 2));

    JS_SetPropertyStr(ctx, proto, "handleSelectDragEnd",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                elem->HandleSelectDragEnd();
            }
            return JS_DupValue(c, thisVal);
        }, "handleSelectDragEnd", 0));

    JS_SetPropertyStr(ctx, proto, "getSelectedText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                std::string text = elem->GetSelectedText();
                return JS_NewString(c, text.c_str());
            }
            return JS_NewString(c, "");
        }, "getSelectedText", 0));

    JS_SetPropertyStr(ctx, proto, "selectAll",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                elem->SelectAll();
            }
            return JS_DupValue(c, thisVal);
        }, "selectAll", 0));

    JS_SetPropertyStr(ctx, proto, "clearSelection",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem) {
                elem->ClearSelection();
            }
            return JS_DupValue(c, thisVal);
        }, "clearSelection", 0));

    // Styled text segments: [{text, r, g, b, a, fontWeight?, fontSize?, fontStyle?}, ...]
    JS_SetPropertyStr(ctx, proto, "setSegments",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 0 && JS_IsArray(argv[0])) {
                std::vector<TextSegment> segments;
                ::JSValue lengthVal = JS_GetPropertyStr(c, argv[0], "length");
                int32_t len = 0;
                JS_ToInt32(c, &len, lengthVal);
                JS_FreeValue(c, lengthVal);

                for (int32_t i = 0; i < len; i++) {
                    ::JSValue item = JS_GetPropertyUint32(c, argv[0], i);
                    TextSegment seg;

                    ::JSValue textVal = JS_GetPropertyStr(c, item, "text");
                    const char* str = JS_ToCString(c, textVal);
                    if (str) {
                        seg.text = str;
                        JS_FreeCString(c, str);
                    }
                    JS_FreeValue(c, textVal);

                    double r = 1, g = 1, b = 1, a = 1;
                    ::JSValue rv = JS_GetPropertyStr(c, item, "r");
                    ::JSValue gv = JS_GetPropertyStr(c, item, "g");
                    ::JSValue bv = JS_GetPropertyStr(c, item, "b");
                    ::JSValue av = JS_GetPropertyStr(c, item, "a");
                    if (!JS_IsUndefined(rv)) JS_ToFloat64(c, &r, rv);
                    if (!JS_IsUndefined(gv)) JS_ToFloat64(c, &g, gv);
                    if (!JS_IsUndefined(bv)) JS_ToFloat64(c, &b, bv);
                    if (!JS_IsUndefined(av)) JS_ToFloat64(c, &a, av);
                    JS_FreeValue(c, rv);
                    JS_FreeValue(c, gv);
                    JS_FreeValue(c, bv);
                    JS_FreeValue(c, av);

                    seg.color = Color(static_cast<float>(r), static_cast<float>(g),
                                      static_cast<float>(b), static_cast<float>(a));

                    // Per-segment font overrides
                    ::JSValue fwVal = JS_GetPropertyStr(c, item, "fontWeight");
                    if (!JS_IsUndefined(fwVal)) {
                        int32_t fw; JS_ToInt32(c, &fw, fwVal);
                        seg.fontWeight = static_cast<FontWeight>(fw);
                        seg.hasFontWeight = true;
                    }
                    JS_FreeValue(c, fwVal);

                    ::JSValue fsVal = JS_GetPropertyStr(c, item, "fontSize");
                    if (!JS_IsUndefined(fsVal)) {
                        double fs; JS_ToFloat64(c, &fs, fsVal);
                        seg.fontSize = static_cast<float>(fs);
                        seg.hasFontSize = true;
                    }
                    JS_FreeValue(c, fsVal);

                    ::JSValue fiVal = JS_GetPropertyStr(c, item, "fontStyle");
                    if (!JS_IsUndefined(fiVal)) {
                        int32_t fi; JS_ToInt32(c, &fi, fiVal);
                        seg.fontStyle = static_cast<FontStyle>(fi);
                        seg.hasFontStyle = true;
                    }
                    JS_FreeValue(c, fiVal);

                    // Optional per-segment background color (bgR, bgG, bgB, bgA).
                    // Marked present iff any of the four is supplied; missing
                    // components default to fully opaque transparent black so a
                    // partially-specified bg still produces a sensible fill.
                    ::JSValue bgrV = JS_GetPropertyStr(c, item, "bgR");
                    ::JSValue bggV = JS_GetPropertyStr(c, item, "bgG");
                    ::JSValue bgbV = JS_GetPropertyStr(c, item, "bgB");
                    ::JSValue bgaV = JS_GetPropertyStr(c, item, "bgA");
                    bool hasBg = !JS_IsUndefined(bgrV) || !JS_IsUndefined(bggV)
                              || !JS_IsUndefined(bgbV) || !JS_IsUndefined(bgaV);
                    if (hasBg) {
                        double br = 0, bg = 0, bb = 0, ba = 1;
                        if (!JS_IsUndefined(bgrV)) JS_ToFloat64(c, &br, bgrV);
                        if (!JS_IsUndefined(bggV)) JS_ToFloat64(c, &bg, bggV);
                        if (!JS_IsUndefined(bgbV)) JS_ToFloat64(c, &bb, bgbV);
                        if (!JS_IsUndefined(bgaV)) JS_ToFloat64(c, &ba, bgaV);
                        seg.backgroundColor = Color(static_cast<float>(br), static_cast<float>(bg),
                                                    static_cast<float>(bb), static_cast<float>(ba));
                        seg.hasBackgroundColor = true;
                    }
                    JS_FreeValue(c, bgrV);
                    JS_FreeValue(c, bggV);
                    JS_FreeValue(c, bgbV);
                    JS_FreeValue(c, bgaV);

                    // Optional bg pill geometry: corner radius and per-side
                    // inflation around the glyph extent. Defaults are 0 —
                    // a flat, glyph-tight rect, matching the original
                    // backgroundColor-only behavior.
                    ::JSValue bgRadV = JS_GetPropertyStr(c, item, "bgRadius");
                    if (!JS_IsUndefined(bgRadV)) {
                        double v = 0; JS_ToFloat64(c, &v, bgRadV);
                        seg.bgRadius = static_cast<float>(v);
                    }
                    JS_FreeValue(c, bgRadV);
                    ::JSValue bgPxV = JS_GetPropertyStr(c, item, "bgPaddingX");
                    if (!JS_IsUndefined(bgPxV)) {
                        double v = 0; JS_ToFloat64(c, &v, bgPxV);
                        seg.bgPaddingX = static_cast<float>(v);
                    }
                    JS_FreeValue(c, bgPxV);
                    ::JSValue bgPyV = JS_GetPropertyStr(c, item, "bgPaddingY");
                    if (!JS_IsUndefined(bgPyV)) {
                        double v = 0; JS_ToFloat64(c, &v, bgPyV);
                        seg.bgPaddingY = static_cast<float>(v);
                    }
                    JS_FreeValue(c, bgPyV);
                    ::JSValue bgEdgeV = JS_GetPropertyStr(c, item, "bgEdge");
                    if (JS_IsNumber(bgEdgeV)) {
                        int32_t e = 0; JS_ToInt32(c, &e, bgEdgeV);
                        seg.bgEdge = static_cast<BackgroundEdge>(e);
                    }
                    JS_FreeValue(c, bgEdgeV);

                    segments.push_back(seg);
                    JS_FreeValue(c, item);
                }

                elem->SetSegments(segments);
            }
            return JS_DupValue(c, thisVal);
        }, "setSegments", 1));

    // getSegmentRects(segIdx) -> [{x, y, width, height}, ...]
    // One rect per visual line the segment occupies. Coordinates are local
    // to the text element (top-left = layout origin). The segment background
    // (if any) and any overlay hit target should use the same coordinates.
    JS_SetPropertyStr(ctx, proto, "getSegmentRects",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (!elem || argc < 1) return JS_NewArray(c);
            int32_t idx = -1;
            JS_ToInt32(c, &idx, argv[0]);
            if (idx < 0) return JS_NewArray(c);
            std::vector<Rect> rects = elem->GetSegmentRects(static_cast<size_t>(idx));
            ::JSValue arr = JS_NewArray(c);
            for (size_t i = 0; i < rects.size(); i++) {
                ::JSValue r = JS_NewObject(c);
                JS_SetPropertyStr(c, r, "x", JS_NewFloat64(c, rects[i].x));
                JS_SetPropertyStr(c, r, "y", JS_NewFloat64(c, rects[i].y));
                JS_SetPropertyStr(c, r, "width", JS_NewFloat64(c, rects[i].width));
                JS_SetPropertyStr(c, r, "height", JS_NewFloat64(c, rects[i].height));
                JS_SetPropertyUint32(c, arr, static_cast<uint32_t>(i), r);
            }
            return arr;
        }, "getSegmentRects", 1));

    JS_SetPropertyStr(ctx, proto, "handleSelectKeyDown",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextElement(c, thisVal);
            if (elem && argc > 1) {
                const char* key = JS_ToCString(c, argv[0]);
                int32_t modifiers = 0;
                JS_ToInt32(c, &modifiers, argv[1]);
                if (key) {
                    elem->HandleSelectKeyDown(key, static_cast<uint32_t>(modifiers));
                    JS_FreeCString(c, key);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "handleSelectKeyDown", 2));
}

// TextInputElement Prototype

void SetupTextInputElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetText(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setText", 1));

    JS_SetPropertyStr(ctx, proto, "setTextSilent",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetTextSilent(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setTextSilent", 1));

    JS_SetPropertyStr(ctx, proto, "getText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                return JS_NewString(c, elem->GetText().c_str());
            }
            return JS_UNDEFINED;
        }, "getText", 0));

    JS_SetPropertyStr(ctx, proto, "setFontFamily",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetFontFamily(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setFontFamily", 1));

    JS_SetPropertyStr(ctx, proto, "getFontFamily",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                return JS_NewString(c, elem->GetFontFamily().c_str());
            }
            return JS_UNDEFINED;
        }, "getFontFamily", 0));

    JS_SetPropertyStr(ctx, proto, "setPlaceholder",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->SetPlaceholder(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setPlaceholder", 1));

    JS_SetPropertyStr(ctx, proto, "setFontSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetFontSize(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFontSize", 1));

    JS_SetPropertyStr(ctx, proto, "setFontWeight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetFontWeight(static_cast<FontWeight>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFontWeight", 1));

    JS_SetPropertyStr(ctx, proto, "setFontStyle",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetFontStyle(static_cast<FontStyle>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFontStyle", 1));

    JS_SetPropertyStr(ctx, proto, "setLetterSpacing",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetLetterSpacing(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setLetterSpacing", 1));

    JS_SetPropertyStr(ctx, proto, "setLineHeight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetLineHeight(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setLineHeight", 1));

    JS_SetPropertyStr(ctx, proto, "setTextColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetTextColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setTextColor", 1));

    JS_SetPropertyStr(ctx, proto, "setPlaceholderColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetPlaceholderColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setPlaceholderColor", 1));

    JS_SetPropertyStr(ctx, proto, "setCursorColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetCursorColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setCursorColor", 1));

    JS_SetPropertyStr(ctx, proto, "setSelectionColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetSelectionColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setSelectionColor", 1));

    JS_SetPropertyStr(ctx, proto, "setInputBackgroundColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetInputBackgroundColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setInputBackgroundColor", 1));

    JS_SetPropertyStr(ctx, proto, "setFocusedBorderColor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                Color color = ColorBindings::GetColor(c, argv[0]);
                elem->SetFocusedBorderColor(color);
            }
            return JS_DupValue(c, thisVal);
        }, "setFocusedBorderColor", 1));

    JS_SetPropertyStr(ctx, proto, "setInputBorderRadius",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetInputBorderRadius(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setInputBorderRadius", 1));

    JS_SetPropertyStr(ctx, proto, "setInputPadding",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 1) {
                double h, v;
                JS_ToFloat64(c, &h, argv[0]);
                JS_ToFloat64(c, &v, argv[1]);
                elem->SetInputPadding(static_cast<float>(h), static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setInputPadding", 2));

    JS_SetPropertyStr(ctx, proto, "setTextAlign",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    auto align = TextInputElement::TextAlign::Left;
                    if (strcmp(str, "center") == 0) align = TextInputElement::TextAlign::Center;
                    else if (strcmp(str, "right") == 0) align = TextInputElement::TextAlign::Right;
                    elem->SetTextAlign(align);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setTextAlign", 1));

    JS_SetPropertyStr(ctx, proto, "setCursorPosition",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                // JS positions are UTF-16 indices; native ones are UTF-8 bytes.
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetCursorPosition(TextSelection::ByteOffsetFromUTF16(elem->GetText(), static_cast<size_t>(std::max(0, v))));
            }
            return JS_DupValue(c, thisVal);
        }, "setCursorPosition", 1));

    JS_SetPropertyStr(ctx, proto, "getCursorPosition",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                return JS_NewInt32(c, static_cast<int32_t>(TextSelection::UTF16FromByteOffset(elem->GetText(), elem->GetCursorPosition())));
            }
            return JS_NewInt32(c, 0);
        }, "getCursorPosition", 0));

    JS_SetPropertyStr(ctx, proto, "setSelection",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 1) {
                int32_t start, end;
                JS_ToInt32(c, &start, argv[0]);
                JS_ToInt32(c, &end, argv[1]);
                const std::string& text = elem->GetText();
                elem->SetSelection(TextSelection::ByteOffsetFromUTF16(text, static_cast<size_t>(std::max(0, start))),
                                   TextSelection::ByteOffsetFromUTF16(text, static_cast<size_t>(std::max(0, end))));
            }
            return JS_DupValue(c, thisVal);
        }, "setSelection", 2));

    JS_SetPropertyStr(ctx, proto, "getSelectedText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                return JS_NewString(c, elem->GetSelectedText().c_str());
            }
            return JS_NewString(c, "");
        }, "getSelectedText", 0));

    JS_SetPropertyStr(ctx, proto, "setFocused",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetFocused(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setFocused", 1));

    JS_SetPropertyStr(ctx, proto, "isFocused",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                return JS_NewBool(c, elem->IsFocused());
            }
            return JS_FALSE;
        }, "isFocused", 0));

    JS_SetPropertyStr(ctx, proto, "setCursorVisible",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetCursorVisible(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setCursorVisible", 1));

    JS_SetPropertyStr(ctx, proto, "handleKeyDown",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 2) {
                const char* key = JS_ToCString(c, argv[0]);
                const char* code = JS_ToCString(c, argv[1]);
                int32_t modifiers; JS_ToInt32(c, &modifiers, argv[2]);
                if (key && code) {
                    elem->HandleKeyDown(key, code, static_cast<uint32_t>(modifiers));
                }
                if (key) JS_FreeCString(c, key);
                if (code) JS_FreeCString(c, code);
            }
            return JS_DupValue(c, thisVal);
        }, "handleKeyDown", 3));

    JS_SetPropertyStr(ctx, proto, "handleClick",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 1) {
                double x, y;
                JS_ToFloat64(c, &x, argv[0]);
                JS_ToFloat64(c, &y, argv[1]);
                elem->HandleClick(static_cast<float>(x), static_cast<float>(y));
            }
            return JS_DupValue(c, thisVal);
        }, "handleClick", 2));

    JS_SetPropertyStr(ctx, proto, "handleDragStart",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 1) {
                double x, y;
                JS_ToFloat64(c, &x, argv[0]);
                JS_ToFloat64(c, &y, argv[1]);
                elem->HandleDragStart(static_cast<float>(x), static_cast<float>(y));
            }
            return JS_DupValue(c, thisVal);
        }, "handleDragStart", 2));

    JS_SetPropertyStr(ctx, proto, "handleDragMove",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 1) {
                double x, y;
                JS_ToFloat64(c, &x, argv[0]);
                JS_ToFloat64(c, &y, argv[1]);
                elem->HandleDragMove(static_cast<float>(x), static_cast<float>(y));
            }
            return JS_DupValue(c, thisVal);
        }, "handleDragMove", 2));

    JS_SetPropertyStr(ctx, proto, "handleDragEnd",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                elem->HandleDragEnd();
            }
            return JS_DupValue(c, thisVal);
        }, "handleDragEnd", 0));

    // Renderer mode: JS owns editing, native is just a view
    JS_SetPropertyStr(ctx, proto, "setRendererMode",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetRendererMode(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setRendererMode", 1));

    // Hit-test: resolve (x, y) to byte offset without side effects
    JS_SetPropertyStr(ctx, proto, "hitTestPosition",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 1) {
                double x, y;
                JS_ToFloat64(c, &x, argv[0]);
                JS_ToFloat64(c, &y, argv[1]);
                size_t pos = elem->HitTestPosition(static_cast<float>(x), static_cast<float>(y));
                return JS_NewFloat64(c, static_cast<double>(pos));
            }
            return JS_NewFloat64(c, 0);
        }, "hitTestPosition", 2));

    // Get cursor screen position for autocomplete popup positioning
    JS_SetPropertyStr(ctx, proto, "getCursorScreenRect",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                auto rect = elem->GetCursorScreenRect();
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, rect.x));
                JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, rect.y));
                JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, rect.height));
                return obj;
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, 0));
            JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, 0));
            JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, 0));
            return obj;
        }, "getCursorScreenRect", 0));

    // Get computed gutter width (for cursor position calculation in JS)
    JS_SetPropertyStr(ctx, proto, "getGutterWidth",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                return JS_NewFloat64(c, elem->GetGutterWidth());
            }
            return JS_NewFloat64(c, 0);
        }, "getGutterWidth", 0));

    JS_SetPropertyStr(ctx, proto, "setSecureTextEntry",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetSecureTextEntry(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setSecureTextEntry", 1));

    JS_SetPropertyStr(ctx, proto, "isSecureTextEntry",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                return JS_NewBool(c, elem->IsSecureTextEntry());
            }
            return JS_FALSE;
        }, "isSecureTextEntry", 0));

    JS_SetPropertyStr(ctx, proto, "setMultiline",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetMultiline(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setMultiline", 1));

    JS_SetPropertyStr(ctx, proto, "setNewlineOnAltEnter",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetNewlineOnAltEnter(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setNewlineOnAltEnter", 1));

    JS_SetPropertyStr(ctx, proto, "isMultiline",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                return JS_NewBool(c, elem->IsMultiline());
            }
            return JS_FALSE;
        }, "isMultiline", 0));

    // Line numbers
    JS_SetPropertyStr(ctx, proto, "setShowLineNumbers",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetShowLineNumbers(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setShowLineNumbers", 1));

    // Syntax highlighting: setStyleRanges([{start, end, color: {r,g,b,a},
    // fontWeight?, underline?: {r,g,b,a}}]). Ranges sorted, non-overlapping.
    JS_SetPropertyStr(ctx, proto, "setStyleRanges",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (!elem || argc < 1 || !JS_IsArray(argv[0])) {
                return JS_DupValue(c, thisVal);
            }

            std::vector<TextStyleRange> ranges;
            ::JSValue lengthVal = JS_GetPropertyStr(c, argv[0], "length");
            int32_t len = 0;
            JS_ToInt32(c, &len, lengthVal);
            JS_FreeValue(c, lengthVal);

            for (int32_t i = 0; i < len; i++) {
                ::JSValue item = JS_GetPropertyUint32(c, argv[0], i);
                TextStyleRange range;

                ::JSValue startVal = JS_GetPropertyStr(c, item, "start");
                ::JSValue endVal = JS_GetPropertyStr(c, item, "end");
                int32_t s = 0, e = 0;
                JS_ToInt32(c, &s, startVal);
                JS_ToInt32(c, &e, endVal);
                range.start = (size_t)s;
                range.end = (size_t)e;
                JS_FreeValue(c, startVal);
                JS_FreeValue(c, endVal);

                ::JSValue colorVal = JS_GetPropertyStr(c, item, "color");
                if (!JS_IsUndefined(colorVal)) {
                    ::JSValue rVal = JS_GetPropertyStr(c, colorVal, "r");
                    ::JSValue gVal = JS_GetPropertyStr(c, colorVal, "g");
                    ::JSValue bVal = JS_GetPropertyStr(c, colorVal, "b");
                    double r = 1, g = 1, b = 1;
                    JS_ToFloat64(c, &r, rVal);
                    JS_ToFloat64(c, &g, gVal);
                    JS_ToFloat64(c, &b, bVal);
                    range.color = Color((float)r, (float)g, (float)b, 1.0f);
                    JS_FreeValue(c, rVal);
                    JS_FreeValue(c, gVal);
                    JS_FreeValue(c, bVal);
                }
                JS_FreeValue(c, colorVal);

                ::JSValue weightVal = JS_GetPropertyStr(c, item, "fontWeight");
                if (!JS_IsUndefined(weightVal)) {
                    int32_t w = 400;
                    JS_ToInt32(c, &w, weightVal);
                    if (w >= 700) range.weight = FontWeight::Bold;
                    else if (w >= 600) range.weight = FontWeight::SemiBold;
                    else if (w >= 500) range.weight = FontWeight::Medium;
                }
                JS_FreeValue(c, weightVal);

                ::JSValue underlineVal = JS_GetPropertyStr(c, item, "underline");
                if (JS_IsObject(underlineVal)) {
                    ::JSValue rVal = JS_GetPropertyStr(c, underlineVal, "r");
                    ::JSValue gVal = JS_GetPropertyStr(c, underlineVal, "g");
                    ::JSValue bVal = JS_GetPropertyStr(c, underlineVal, "b");
                    ::JSValue aVal = JS_GetPropertyStr(c, underlineVal, "a");
                    double r = 1, g = 1, b = 1, a = 1;
                    JS_ToFloat64(c, &r, rVal);
                    JS_ToFloat64(c, &g, gVal);
                    JS_ToFloat64(c, &b, bVal);
                    if (!JS_IsUndefined(aVal)) JS_ToFloat64(c, &a, aVal);
                    range.hasUnderline = true;
                    range.underlineColor = Color((float)r, (float)g, (float)b, (float)a);
                    JS_FreeValue(c, rVal);
                    JS_FreeValue(c, gVal);
                    JS_FreeValue(c, bVal);
                    JS_FreeValue(c, aVal);
                }
                JS_FreeValue(c, underlineVal);

                JS_FreeValue(c, item);
                ranges.push_back(range);
            }

            elem->SetStyleRanges(ranges);
            return JS_DupValue(c, thisVal);
        }, "setStyleRanges", 1));

    JS_SetPropertyStr(ctx, proto, "insertTextAtCursor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                const char* str = JS_ToCString(c, argv[0]);
                if (str) {
                    elem->InsertTextAtCursor(str);
                    JS_FreeCString(c, str);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "insertTextAtCursor", 1));

    // IME composition API — tests and alternative platform layers (Windows,
    // future Linux, etc.) drive composition through these. The macOS path
    // reaches them via NSTextInputClient in MetalView.
    JS_SetPropertyStr(ctx, proto, "setMarkedText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0) {
                const char* cstr = JS_ToCString(c, argv[0]);
                if (cstr) {
                    std::string text = cstr;
                    JS_FreeCString(c, cstr);
                    size_t selStart = text.size();
                    size_t selEnd = text.size();
                    if (argc > 1) {
                        int32_t v; JS_ToInt32(c, &v, argv[1]);
                        selStart = v < 0 ? 0 : static_cast<size_t>(v);
                    }
                    if (argc > 2) {
                        int32_t v; JS_ToInt32(c, &v, argv[2]);
                        selEnd = v < 0 ? 0 : static_cast<size_t>(v);
                    }
                    elem->SetMarkedText(text, selStart, selEnd);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setMarkedText", 3));

    JS_SetPropertyStr(ctx, proto, "unmarkText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            (void)argc; (void)argv;
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) elem->UnmarkText();
            return JS_DupValue(c, thisVal);
        }, "unmarkText", 0));

    JS_SetPropertyStr(ctx, proto, "hasMarkedText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            (void)argc; (void)argv;
            auto elem = GetThisTextInputElement(c, thisVal);
            return JS_NewBool(c, elem && elem->HasMarkedText());
        }, "hasMarkedText", 0));

    JS_SetPropertyStr(ctx, proto, "getMarkedText",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            (void)argc; (void)argv;
            auto elem = GetThisTextInputElement(c, thisVal);
            if (!elem) return JS_NewString(c, "");
            return JS_NewString(c, elem->GetMarkedText().c_str());
        }, "getMarkedText", 0));

    JS_SetPropertyStr(ctx, proto, "setOnChange",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);

                struct CallbackData {
                    JSContext* ctx;
                    ::JSValue callback;
                    ~CallbackData() {
                        if (ctx && !JS_IsUndefined(callback)) {
                            JS_FreeValue(ctx, callback);
                        }
                    }
                };
                auto data = std::make_shared<CallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnChange([data](const std::string& text) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsText = JS_NewString(data->ctx, text.c_str());
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, &jsText, "onChange");
                    JS_FreeValue(data->ctx, jsText);
                    JS_FreeValue(data->ctx, result);
                });
            } else if (elem && argc > 0) {
                // null or undefined clears it: a removed prop stops firing (#1182).
                elem->SetOnChange(nullptr);
            }
            return JS_DupValue(c, thisVal);
        }, "setOnChange", 1));

    JS_SetPropertyStr(ctx, proto, "setOnFocus",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);

                struct CallbackData {
                    JSContext* ctx;
                    ::JSValue callback;
                    ~CallbackData() {
                        if (ctx && !JS_IsUndefined(callback)) {
                            JS_FreeValue(ctx, callback);
                        }
                    }
                };
                auto data = std::make_shared<CallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnFocus([data]() {
                    if (!data || !data->ctx) return;
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 0, nullptr, "onFocus");
                    JS_FreeValue(data->ctx, result);
                });
            } else if (elem && argc > 0) {
                // null or undefined clears it: a removed prop stops firing (#1182).
                elem->SetOnFocus(nullptr);
            }
            return JS_DupValue(c, thisVal);
        }, "setOnFocus", 1));

    JS_SetPropertyStr(ctx, proto, "setOnBlur",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);

                struct CallbackData {
                    JSContext* ctx;
                    ::JSValue callback;
                    ~CallbackData() {
                        if (ctx && !JS_IsUndefined(callback)) {
                            JS_FreeValue(ctx, callback);
                        }
                    }
                };
                auto data = std::make_shared<CallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnBlur([data]() {
                    if (!data || !data->ctx) return;
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 0, nullptr, "onBlur");
                    JS_FreeValue(data->ctx, result);
                });
            } else if (elem && argc > 0) {
                // null or undefined clears it: a removed prop stops firing (#1182).
                elem->SetOnBlur(nullptr);
            }
            return JS_DupValue(c, thisVal);
        }, "setOnBlur", 1));

    // getSelection - returns { start, end }
    JS_SetPropertyStr(ctx, proto, "getSelection",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisTextInputElement(c, thisVal);
            if (elem) {
                ::JSValue obj = JS_NewObject(c);
                const std::string& text = elem->GetText();
                JS_SetPropertyStr(c, obj, "start", JS_NewInt32(c, static_cast<int32_t>(TextSelection::UTF16FromByteOffset(text, elem->GetSelectionStart()))));
                JS_SetPropertyStr(c, obj, "end", JS_NewInt32(c, static_cast<int32_t>(TextSelection::UTF16FromByteOffset(text, elem->GetSelectionEnd()))));
                return obj;
            }
            return JS_UNDEFINED;
        }, "getSelection", 0));
}

} // namespace internal
} // namespace magerie
