#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/JSBoundary.h"
#include "scripting/JSCallSafe.h"
#include <functional>
#include <memory>

namespace magerie {
namespace internal {

namespace {

double NumberOr(JSContext* c, ::JSValue v, double fallback) {
    double out = fallback;
    if (!JS_IsUndefined(v) && !JS_IsNull(v)) JS_ToFloat64(c, &out, v);
    return out;
}

// A setter taking one colour argument.
template <void (SpreadsheetElement::*Set)(const Color&)>
::JSValue SetColorProp(JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) {
    auto elem = GetThisSpreadsheetElement(c, thisVal);
    if (elem && argc > 0) ((*elem).*Set)(ColorBindings::GetColor(c, argv[0]));
    return JS_DupValue(c, thisVal);
}

// A stored JS callback for a focus notification (TerminalElement's pattern).
struct FocusCallback {
    JSContext* ctx = nullptr;
    ::JSValue fn = JS_UNDEFINED;
    ~FocusCallback() {
        if (ctx && !JS_IsUndefined(fn)) JS_FreeValue(ctx, fn);
    }
};

std::function<void()> WrapFocus(JSContext* c, ::JSValue arg) {
    if (!JS_IsFunction(c, arg)) return nullptr;
    auto data = std::make_shared<FocusCallback>();
    data->ctx = c;
    data->fn = JS_DupValue(c, arg);
    return [data]() {
        ::JSValue result = SafeJSCall(data->ctx, data->fn, JS_UNDEFINED, 0, nullptr, "spreadsheet focus callback");
        JS_FreeValue(data->ctx, result);
    };
}

const char* AreaName(SpreadsheetElement::Area a) {
    switch (a) {
        case SpreadsheetElement::Area::Cell: return "cell";
        case SpreadsheetElement::Area::RowHeader: return "rowHeader";
        case SpreadsheetElement::Area::ColumnHeader: return "columnHeader";
        case SpreadsheetElement::Area::Corner: return "corner";
        case SpreadsheetElement::Area::None: break;
    }
    return "none";
}

} // namespace

// SpreadsheetElement prototype (#1088).
void SetupSpreadsheetElementPrototype(JSContext* ctx, ::JSValue proto, ::JSValue baseProto) {
    JS_SetPrototype(ctx, proto, baseProto);

    JS_SetPropertyStr(ctx, proto, "setSheetId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisSpreadsheetElement(c, thisVal);
            if (elem && argc > 0) {
                const char* id = JS_ToCString(c, argv[0]);
                if (id) {
                    elem->SetSheetId(id);
                    JS_FreeCString(c, id);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setSheetId", 1));

    JS_SetPropertyStr(ctx, proto, "setFontSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisSpreadsheetElement(c, thisVal);
            if (elem && argc > 0) elem->SetFontSize(static_cast<float>(NumberOr(c, argv[0], 13.0)));
            return JS_DupValue(c, thisVal);
        }, "setFontSize", 1));

    JS_SetPropertyStr(ctx, proto, "setBackgroundColor",
        NewGuardedCFunction(ctx, &SetColorProp<&SpreadsheetElement::SetBackgroundColor>, "setBackgroundColor", 1));
    JS_SetPropertyStr(ctx, proto, "setTextColor",
        NewGuardedCFunction(ctx, &SetColorProp<&SpreadsheetElement::SetTextColor>, "setTextColor", 1));
    JS_SetPropertyStr(ctx, proto, "setGridColor",
        NewGuardedCFunction(ctx, &SetColorProp<&SpreadsheetElement::SetGridColor>, "setGridColor", 1));
    JS_SetPropertyStr(ctx, proto, "setHeaderColor",
        NewGuardedCFunction(ctx, &SetColorProp<&SpreadsheetElement::SetHeaderColor>, "setHeaderColor", 1));
    JS_SetPropertyStr(ctx, proto, "setHeaderTextColor",
        NewGuardedCFunction(ctx, &SetColorProp<&SpreadsheetElement::SetHeaderTextColor>, "setHeaderTextColor", 1));
    JS_SetPropertyStr(ctx, proto, "setAccentColor",
        NewGuardedCFunction(ctx, &SetColorProp<&SpreadsheetElement::SetAccentColor>, "setAccentColor", 1));

    JS_SetPropertyStr(ctx, proto, "setOnFocus",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisSpreadsheetElement(c, thisVal);
            if (elem && argc > 0) elem->SetOnFocus(WrapFocus(c, argv[0]));
            return JS_DupValue(c, thisVal);
        }, "setOnFocus", 1));
    JS_SetPropertyStr(ctx, proto, "setOnBlur",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisSpreadsheetElement(c, thisVal);
            if (elem && argc > 0) elem->SetOnBlur(WrapFocus(c, argv[0]));
            return JS_DupValue(c, thisVal);
        }, "setOnBlur", 1));

    // hitAt(x, y): { area, row, column } for a point in the element's own
    // space (localPointer), as the last frame laid it out.
    JS_SetPropertyStr(ctx, proto, "hitAt",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisSpreadsheetElement(c, thisVal);
            if (!elem || argc < 2) return JS_NULL;
            const auto hit = elem->HitAt(static_cast<float>(NumberOr(c, argv[0], -1.0)),
                                         static_cast<float>(NumberOr(c, argv[1], -1.0)));
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "area", JS_NewString(c, AreaName(hit.area)));
            JS_SetPropertyStr(c, obj, "row", JS_NewInt32(c, hit.row));
            JS_SetPropertyStr(c, obj, "column", JS_NewInt32(c, hit.column));
            return obj;
        }, "hitAt", 2));

    // cellRect(row, column): { x, y, width, height } in the element's own
    // space, or null when the cell is not on screen.
    JS_SetPropertyStr(ctx, proto, "cellRect",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisSpreadsheetElement(c, thisVal);
            if (!elem || argc < 2) return JS_NULL;
            Rect r;
            if (!elem->CellRect(static_cast<int32_t>(NumberOr(c, argv[0], 0.0)), static_cast<int32_t>(NumberOr(c, argv[1], 0.0)), r)) {
                return JS_NULL;
            }
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, r.x));
            JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, r.y));
            JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, r.width));
            JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, r.height));
            return obj;
        }, "cellRect", 2));

    // getHeaderSize(): the row header's width and the column header's height.
    JS_SetPropertyStr(ctx, proto, "getHeaderSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisSpreadsheetElement(c, thisVal);
            if (!elem) return JS_NULL;
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, elem->HeaderWidth()));
            JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, elem->HeaderHeight()));
            return obj;
        }, "getHeaderSize", 0));

    // getLineMetrics(): the cell text's first line box, the step to each
    // line after it and the margin above and below the text, as the grid
    // lays them out; null before the grid has drawn.
    JS_SetPropertyStr(ctx, proto, "getLineMetrics",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
            auto elem = GetThisSpreadsheetElement(c, thisVal);
            if (!elem || elem->LineFirst() <= 0.0f) return JS_NULL;
            ::JSValue obj = JS_NewObject(c);
            JS_SetPropertyStr(c, obj, "first", JS_NewFloat64(c, elem->LineFirst()));
            JS_SetPropertyStr(c, obj, "stride", JS_NewFloat64(c, elem->LineStride()));
            JS_SetPropertyStr(c, obj, "margin", JS_NewFloat64(c, elem->LineMargin()));
            return obj;
        }, "getLineMetrics", 0));

    // textTop(row, column, lines): where the cell's text of that many lines
    // starts, from the cell's top, by the rule the grid draws with; null when
    // the cell is not laid out.
    JS_SetPropertyStr(ctx, proto, "textTop",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisSpreadsheetElement(c, thisVal);
            if (!elem || argc < 3) return JS_NULL;
            float top = 0.0f;
            if (!elem->TextTop(static_cast<int32_t>(NumberOr(c, argv[0], 0.0)), static_cast<int32_t>(NumberOr(c, argv[1], 0.0)),
                    static_cast<int32_t>(NumberOr(c, argv[2], 1.0)), top)) {
                return JS_NULL;
            }
            return JS_NewFloat64(c, top);
        }, "textTop", 3));
}

} // namespace internal
} // namespace magerie
