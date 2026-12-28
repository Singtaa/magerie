#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/JSBoundary.h"
#include <cstdio>

namespace magerie {
namespace internal {

// Color Helpers

std::string ColorToHex(const Color& color) {
    uint8_t r = static_cast<uint8_t>(std::min(255.0f, std::max(0.0f, color.r * 255.0f)));
    uint8_t g = static_cast<uint8_t>(std::min(255.0f, std::max(0.0f, color.g * 255.0f)));
    uint8_t b = static_cast<uint8_t>(std::min(255.0f, std::max(0.0f, color.b * 255.0f)));
    uint8_t a = static_cast<uint8_t>(std::min(255.0f, std::max(0.0f, color.a * 255.0f)));

    char buf[10];
    if (a == 255) {
        snprintf(buf, sizeof(buf), "#%02x%02x%02x", r, g, b);
    } else {
        snprintf(buf, sizeof(buf), "#%02x%02x%02x%02x", r, g, b, a);
    }
    return std::string(buf);
}

::JSValue CreateJSColor(JSContext* ctx, const Color& color) {
    ::JSValue obj = JS_NewObject(ctx);
    JS_SetPropertyStr(ctx, obj, "r", JS_NewFloat64(ctx, color.r));
    JS_SetPropertyStr(ctx, obj, "g", JS_NewFloat64(ctx, color.g));
    JS_SetPropertyStr(ctx, obj, "b", JS_NewFloat64(ctx, color.b));
    JS_SetPropertyStr(ctx, obj, "a", JS_NewFloat64(ctx, color.a));
    JS_SetPropertyStr(ctx, obj, "hex", JS_NewString(ctx, ColorToHex(color).c_str()));
    return obj;
}

// Event Creation Helpers

ElementBindingState* ElementStateOf(App* app) {
    JSRuntime* runtime = app ? app->GetJSRuntime() : nullptr;
    return runtime ? runtime->FindState<ElementBindingState>() : nullptr;
}

::JSValue CreateJSPointerEvent(JSContext* ctx, PointerEvent& event) {
    ::JSValue obj = JS_NewObject(ctx);

    // Reuse the per-context shared stopPropagation closure + pointerType
    // strings instead of allocating fresh ones every event (#377). `shared`
    // is null only outside an app context (never on the real dispatch path);
    // the fallback below keeps that case correct.
    ElementBindingState* state = JSRuntime::FindState<ElementBindingState>(ctx);
    ElementBindingState::PointerEventShared* shared = nullptr;
    if (state) {
        state->pointerEventShared.Init(ctx);
        shared = &state->pointerEventShared;
    }

    // Position (window-relative)
    JS_SetPropertyStr(ctx, obj, "x", JS_NewFloat64(ctx, event.x));
    JS_SetPropertyStr(ctx, obj, "y", JS_NewFloat64(ctx, event.y));

    // Position (target element-relative, fixed during bubbling)
    JS_SetPropertyStr(ctx, obj, "offsetX", JS_NewFloat64(ctx, event.offsetX));
    JS_SetPropertyStr(ctx, obj, "offsetY", JS_NewFloat64(ctx, event.offsetY));

    // Position (current handler element-relative, recalculated during bubbling)
    JS_SetPropertyStr(ctx, obj, "containerX", JS_NewFloat64(ctx, event.containerX));
    JS_SetPropertyStr(ctx, obj, "containerY", JS_NewFloat64(ctx, event.containerY));

    // Cumulative scroll offset from ancestors in the bubble path
    JS_SetPropertyStr(ctx, obj, "scrollX", JS_NewFloat64(ctx, event.scrollX));
    JS_SetPropertyStr(ctx, obj, "scrollY", JS_NewFloat64(ctx, event.scrollY));

    // Pointer info
    JS_SetPropertyStr(ctx, obj, "pointerId", JS_NewInt32(ctx, event.pointerId));
    if (shared) {
        ::JSValue ptype = event.pointerType == PointerType::Mouse ? shared->typeMouse :
                          event.pointerType == PointerType::Touch ? shared->typeTouch : shared->typePen;
        JS_SetPropertyStr(ctx, obj, "pointerType", JS_DupValue(ctx, ptype));
    } else {
        const char* ptrType = event.pointerType == PointerType::Mouse ? "mouse" :
                              event.pointerType == PointerType::Touch ? "touch" : "pen";
        JS_SetPropertyStr(ctx, obj, "pointerType", JS_NewString(ctx, ptrType));
    }

    // Buttons
    JS_SetPropertyStr(ctx, obj, "button", JS_NewInt32(ctx, event.button));
    JS_SetPropertyStr(ctx, obj, "buttons", JS_NewInt32(ctx, event.buttons));

    // Modifiers
    JS_SetPropertyStr(ctx, obj, "shiftKey", JS_NewBool(ctx, event.ShiftKey()));
    JS_SetPropertyStr(ctx, obj, "ctrlKey", JS_NewBool(ctx, event.CtrlKey()));
    JS_SetPropertyStr(ctx, obj, "altKey", JS_NewBool(ctx, event.AltKey()));
    JS_SetPropertyStr(ctx, obj, "metaKey", JS_NewBool(ctx, event.MetaKey()));

    // Stylus
    JS_SetPropertyStr(ctx, obj, "pressure", JS_NewFloat64(ctx, event.pressure));
    JS_SetPropertyStr(ctx, obj, "tiltX", JS_NewFloat64(ctx, event.tiltX));
    JS_SetPropertyStr(ctx, obj, "tiltY", JS_NewFloat64(ctx, event.tiltY));
    JS_SetPropertyStr(ctx, obj, "twist", JS_NewFloat64(ctx, event.twist));
    // The pen's eraser end (#899).
    JS_SetPropertyStr(ctx, obj, "eraser", JS_NewBool(ctx, event.eraser));
    // Monotonic per-sample time in SECONDS (deltas only; see PointerEvent.h).
    JS_SetPropertyStr(ctx, obj, "timestamp", JS_NewFloat64(ctx, event.timestamp));
    // Synthesized by an injection binding, not delivered by the OS (#488).
    JS_SetPropertyStr(ctx, obj, "injected", JS_NewBool(ctx, event.injected));
    JS_SetPropertyStr(ctx, obj, "isPressTarget", JS_NewBool(ctx, event.isPressTarget));

    // Internal flag for stopPropagation
    JS_SetPropertyStr(ctx, obj, "_stopped", JS_NewBool(ctx, false));

    // stopPropagation function — reuse the shared closure (it only mutates
    // `this`, so it is correct for every event object) instead of allocating
    // a new CFunction per event.
    if (shared) {
        JS_SetPropertyStr(ctx, obj, "stopPropagation", JS_DupValue(ctx, shared->stopPropagationFn));
    } else {
        JS_SetPropertyStr(ctx, obj, "stopPropagation",
            NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
                JS_SetPropertyStr(c, thisVal, "_stopped", JS_NewBool(c, true));
                return JS_UNDEFINED;
            }, "stopPropagation", 0));
    }

    // passThrough (#1017): read back by the onPointerUp binding.
    JS_SetPropertyStr(ctx, obj, "_passThrough", JS_NewBool(ctx, false));
    if (shared) {
        JS_SetPropertyStr(ctx, obj, "passThrough", JS_DupValue(ctx, shared->passThroughFn));
    } else {
        JS_SetPropertyStr(ctx, obj, "passThrough",
            NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int, ::JSValue*) -> ::JSValue {
                JS_SetPropertyStr(c, thisVal, "_passThrough", JS_NewBool(c, true));
                return JS_UNDEFINED;
            }, "passThrough", 0));
    }

    return obj;
}

::JSValue CreateJSKeyboardEvent(JSContext* ctx, const KeyboardEvent& event) {
    ::JSValue obj = JS_NewObject(ctx);

    // Key info
    JS_SetPropertyStr(ctx, obj, "key", JS_NewString(ctx, event.key.c_str()));
    JS_SetPropertyStr(ctx, obj, "code", JS_NewString(ctx, event.code.c_str()));

    // Modifiers
    JS_SetPropertyStr(ctx, obj, "shiftKey", JS_NewBool(ctx, event.ShiftKey()));
    JS_SetPropertyStr(ctx, obj, "ctrlKey", JS_NewBool(ctx, event.CtrlKey()));
    JS_SetPropertyStr(ctx, obj, "altKey", JS_NewBool(ctx, event.AltKey()));
    JS_SetPropertyStr(ctx, obj, "metaKey", JS_NewBool(ctx, event.MetaKey()));

    // State
    JS_SetPropertyStr(ctx, obj, "repeat", JS_NewBool(ctx, event.repeat));
    JS_SetPropertyStr(ctx, obj, "timestamp", JS_NewFloat64(ctx, event.timestamp));

    // IME composition flag — matches DOM KeyboardEvent.isComposing so JS
    // can gate Enter-as-commit handlers during Pinyin/Kotoeri composition.
    JS_SetPropertyStr(ctx, obj, "isComposing", JS_NewBool(ctx, event.isComposing));

    // Internal flags
    JS_SetPropertyStr(ctx, obj, "_stopped", JS_NewBool(ctx, false));
    JS_SetPropertyStr(ctx, obj, "_defaultPrevented", JS_NewBool(ctx, false));

    // stopPropagation function
    JS_SetPropertyStr(ctx, obj, "stopPropagation",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            JS_SetPropertyStr(c, thisVal, "_stopped", JS_NewBool(c, true));
            return JS_UNDEFINED;
        }, "stopPropagation", 0));

    // preventDefault function
    JS_SetPropertyStr(ctx, obj, "preventDefault",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            JS_SetPropertyStr(c, thisVal, "_defaultPrevented", JS_NewBool(c, true));
            return JS_UNDEFINED;
        }, "preventDefault", 0));

    return obj;
}

// Safe JS Call

// Safe JS callback invocation that survives reentrancy.
//
// CRITICAL: JS callbacks can trigger React re-renders that replace the callback
// handler while we're still inside JS_Call. This causes use-after-free because:
//   1. JS callback updates React state
//   2. React synchronously re-renders
//   3. New callback is set, destroying old CallbackData
//   4. ~CallbackData calls JS_FreeValue on callback we're still executing
//   5. JS_Call returns to freed memory -> CRASH
//
// SafeJSCall now lives in scripting/JSCallSafe.cpp as magerie::SafeJSCall
// (single source of truth). Element binding files inside magerie::internal
// resolve bare `SafeJSCall(...)` calls via name lookup falling through to
// the enclosing magerie:: namespace.

// Element Access Helpers

std::shared_ptr<Element> GetThisElement(JSContext* ctx, ::JSValue thisVal) {
    return ElementBindings::GetElement(ctx, thisVal);
}

// These run on every type-specific setter (box setBackgroundColor, etc.), so
// they avoid RTTI: gate on the element's type tag, then static_pointer_cast
// (the tag guarantees the concrete type). Semantics match the old
// dynamic_pointer_cast — null on a type mismatch. (#378)
std::shared_ptr<BoxElement> GetThisBoxElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::Box) {
        return std::static_pointer_cast<BoxElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<TextElement> GetThisTextElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::Text) {
        return std::static_pointer_cast<TextElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<TextInputElement> GetThisTextInputElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::TextInput) {
        return std::static_pointer_cast<TextInputElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<PathElement> GetThisPathElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::Path) {
        return std::static_pointer_cast<PathElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<ImageElement> GetThisImageElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::Image) {
        return std::static_pointer_cast<ImageElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<IconElement> GetThisIconElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::Icon) {
        return std::static_pointer_cast<IconElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<GridElement> GetThisGridElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::Grid) {
        return std::static_pointer_cast<GridElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<KeyBandElement> GetThisKeyBandElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::KeyBand) {
        return std::static_pointer_cast<KeyBandElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<RulerElement> GetThisRulerElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::Ruler) {
        return std::static_pointer_cast<RulerElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<PixelGridElement> GetThisPixelGridElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::PixelGrid) {
        return std::static_pointer_cast<PixelGridElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<TerminalElement> GetThisTerminalElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::Terminal) {
        return std::static_pointer_cast<TerminalElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<MeshViewElement> GetThisMeshViewElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::MeshView) {
        return std::static_pointer_cast<MeshViewElement>(elem);
    }
    return nullptr;
}

std::shared_ptr<SpreadsheetElement> GetThisSpreadsheetElement(JSContext* ctx, ::JSValue thisVal) {
    auto elem = ElementBindings::GetElement(ctx, thisVal);
    if (elem && elem->GetKind() == ElementKind::Spreadsheet) {
        return std::static_pointer_cast<SpreadsheetElement>(elem);
    }
    return nullptr;
}

} // namespace internal

void ElementBindings::ReleaseUnmounted(JSRuntime* runtime) {
    auto* state = runtime ? runtime->FindState<ElementBindingState>() : nullptr;
    if (state && !state->pendingRelease.empty()) state->pendingRelease.clear();
}

} // namespace magerie
