#include "scripting/bindings/ElementBindingsInternal.h"
#include "scripting/JSBoundary.h"
#include "animation/AnimationController.h"
#include <yoga/Yoga.h>
#include <cstdio>

namespace magerie {
namespace internal {

// setOnPointerMoveCapture / setOnPointerDownCapture: a capture slot takes a
// function (one that stops propagation ends the event) or null.
static ::JSValue SetPointerCaptureHandler(JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv, const char* name,
                                          void (Element::*set)(std::function<void(PointerEvent&)>)) {
    auto elem = GetThisElement(c, thisVal);
    if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
        auto data = std::make_shared<PointerCallbackData>();
        data->ctx = c;
        data->callback = JS_DupValue(c, argv[0]);
        ((*elem).*set)([data, name](PointerEvent& event) {
            if (!data || !data->ctx) return;
            ::JSValue jsEvent = CreateJSPointerEvent(data->ctx, event);
            ::JSValue args[] = { jsEvent };
            ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, name);
            ::JSValue stopped = JS_GetPropertyStr(data->ctx, jsEvent, "_stopped");
            if (JS_ToBool(data->ctx, stopped)) event.StopPropagation();
            JS_FreeValue(data->ctx, stopped);
            JS_FreeValue(data->ctx, jsEvent);
            JS_FreeValue(data->ctx, result);
        });
    } else if (elem && argc > 0 && JS_IsNull(argv[0])) {
        ((*elem).*set)(nullptr);
    }
    return JS_DupValue(c, thisVal);
}

void SetupBaseElementPrototype(JSContext* ctx, ::JSValue proto) {
    // Child Management

    JS_SetPropertyStr(ctx, proto, "addChild",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto parent = GetThisElement(c, thisVal);
            if (parent && argc > 0) {
                auto child = ElementBindings::GetElement(c, argv[0]);
                if (child) {
                    parent->AddChild(child);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "addChild", 1));

    JS_SetPropertyStr(ctx, proto, "insertChildBefore",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto parent = GetThisElement(c, thisVal);
            if (parent && argc > 1) {
                auto child = ElementBindings::GetElement(c, argv[0]);
                auto beforeChild = ElementBindings::GetElement(c, argv[1]);
                if (child && beforeChild) {
                    parent->InsertChildBefore(child, beforeChild.get());
                }
            }
            return JS_DupValue(c, thisVal);
        }, "insertChildBefore", 2));

    JS_SetPropertyStr(ctx, proto, "removeChild",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto parent = GetThisElement(c, thisVal);
            if (parent && argc > 0) {
                auto child = ElementBindings::GetElement(c, argv[0]);
                if (child) {
                    auto* app = ElementBindings::GetApp(c);
                    Element* heir = app ? app->FocusHeirOnRemoval(child.get(), parent.get()) : nullptr;
                    // Unregister testIds for the child and all its descendants BEFORE removing
                    ElementBindings::UnregisterElementAndDescendants(c, child.get());
                    parent->RemoveChild(child.get());
                    if (heir) app->InheritFocus(heir);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "removeChild", 1));

    JS_SetPropertyStr(ctx, proto, "removeAllChildren",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto parent = GetThisElement(c, thisVal);
            if (parent) {
                auto* app = ElementBindings::GetApp(c);
                Element* heir = nullptr;
                // Unregister testIds for all children and their descendants
                for (const auto& child : parent->GetChildren()) {
                    if (app && !heir) heir = app->FocusHeirOnRemoval(child.get(), parent.get());
                    ElementBindings::UnregisterElementAndDescendants(c, child.get());
                }
                parent->RemoveAllChildren();
                if (heir) app->InheritFocus(heir);
            }
            return JS_DupValue(c, thisVal);
        }, "removeAllChildren", 0));

    // Layout Setters

    JS_SetPropertyStr(ctx, proto, "setWidth",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                // Cancel any in-flight width animation before the direct
                // write — otherwise the next animation tick's Apply() would
                // silently overwrite the value we just set. Mirrors the
                // setTransform pattern below.
                if (auto* app = ElementBindings::GetApp(c)) {
                    if (auto* animController = app->GetAnimationController()) {
                        animController->CancelAllForProperty(elem.get(), AnimatableProperty::Width);
                    }
                }
                elem->SetWidth(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setWidth", 1));

    JS_SetPropertyStr(ctx, proto, "setHeight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                if (auto* app = ElementBindings::GetApp(c)) {
                    if (auto* animController = app->GetAnimationController()) {
                        animController->CancelAllForProperty(elem.get(), AnimatableProperty::Height);
                    }
                }
                elem->SetHeight(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setHeight", 1));

    JS_SetPropertyStr(ctx, proto, "setMinWidth",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetMinWidth(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setMinWidth", 1));

    JS_SetPropertyStr(ctx, proto, "setMinHeight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetMinHeight(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setMinHeight", 1));

    JS_SetPropertyStr(ctx, proto, "setMaxWidth",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetMaxWidth(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setMaxWidth", 1));

    JS_SetPropertyStr(ctx, proto, "setMaxHeight",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetMaxHeight(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setMaxHeight", 1));

    // Percentage-based dimension setters
    JS_SetPropertyStr(ctx, proto, "setWidthPercent",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetWidthPercent(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setWidthPercent", 1));

    JS_SetPropertyStr(ctx, proto, "setHeightPercent",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetHeightPercent(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setHeightPercent", 1));

    JS_SetPropertyStr(ctx, proto, "setPadding",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 1) {
                int32_t edge; JS_ToInt32(c, &edge, argv[0]);
                double v; JS_ToFloat64(c, &v, argv[1]);
                elem->SetPadding(static_cast<Edge>(edge), static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setPadding", 2));

    JS_SetPropertyStr(ctx, proto, "setMargin",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 1) {
                int32_t edge; JS_ToInt32(c, &edge, argv[0]);
                double v; JS_ToFloat64(c, &v, argv[1]);
                elem->SetMargin(static_cast<Edge>(edge), static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setMargin", 2));

    JS_SetPropertyStr(ctx, proto, "setFlexDirection",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetFlexDirection(static_cast<FlexDirection>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFlexDirection", 1));

    JS_SetPropertyStr(ctx, proto, "setJustifyContent",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetJustifyContent(static_cast<Justify>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setJustifyContent", 1));

    JS_SetPropertyStr(ctx, proto, "setAlignItems",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetAlignItems(static_cast<Align>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setAlignItems", 1));

    JS_SetPropertyStr(ctx, proto, "setAlignSelf",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetAlignSelf(static_cast<Align>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setAlignSelf", 1));

    JS_SetPropertyStr(ctx, proto, "setFlexWrap",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetFlexWrap(static_cast<FlexWrap>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFlexWrap", 1));

    JS_SetPropertyStr(ctx, proto, "setFlexGrow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetFlexGrow(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFlexGrow", 1));

    JS_SetPropertyStr(ctx, proto, "setFlexShrink",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetFlexShrink(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFlexShrink", 1));

    JS_SetPropertyStr(ctx, proto, "setFlexBasis",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetFlexBasis(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setFlexBasis", 1));

    JS_SetPropertyStr(ctx, proto, "setGap",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetGap(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setGap", 1));

    JS_SetPropertyStr(ctx, proto, "setOverflow",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetOverflow(static_cast<Overflow>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setOverflow", 1));

    // Position type (relative, absolute)
    JS_SetPropertyStr(ctx, proto, "setPosition",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v; JS_ToInt32(c, &v, argv[0]);
                elem->SetPosition(static_cast<Position>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setPosition", 1));

    // Position value (left, top, right, bottom offsets)
    JS_SetPropertyStr(ctx, proto, "setPositionValue",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 1) {
                int32_t edge; JS_ToInt32(c, &edge, argv[0]);
                double v; JS_ToFloat64(c, &v, argv[1]);
                elem->SetPositionValue(static_cast<Edge>(edge), static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setPositionValue", 2));

    // Percentage-based position value (left, top, right, bottom as percentages)
    JS_SetPropertyStr(ctx, proto, "setPositionPercent",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 1) {
                int32_t edge; JS_ToInt32(c, &edge, argv[0]);
                double v; JS_ToFloat64(c, &v, argv[1]);
                elem->SetPositionPercent(static_cast<Edge>(edge), static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setPositionPercent", 2));

    // Event Handling

    JS_SetPropertyStr(ctx, proto, "setOnClick",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            const bool tookPress = elem && elem->HasClickHandler();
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

                elem->SetOnClick([data]() {
                    if (!data || !data->ctx) return;
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 0, nullptr, "onClick");
                    JS_FreeValue(data->ctx, result);
                });
                elem->SetEnabled(true);
            } else if (elem && argc > 0 && JS_IsNull(argv[0])) {
                // null clears it, so HasClickHandler stays true only while
                // the element takes a press (#912).
                elem->SetOnClick(nullptr);
            }
            // Whether it takes a press decides the press target (#912):
            // refresh that at a still pointer when it changes.
            if (elem && elem->HasClickHandler() != tookPress) {
                if (auto* app = ElementBindings::GetApp(c)) app->MarkHoverDirty();
            }
            return JS_DupValue(c, thisVal);
        }, "setOnClick", 1));

    // Pointer Event Handlers

    JS_SetPropertyStr(ctx, proto, "setOnPointerDown",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            const bool tookPress = elem && elem->HasClickHandler();
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<PointerCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnPointerDown([data](PointerEvent& event) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = CreateJSPointerEvent(data->ctx, event);
                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onPointerDown");

                    ::JSValue stopped = JS_GetPropertyStr(data->ctx, jsEvent, "_stopped");
                    if (JS_ToBool(data->ctx, stopped)) {
                        event.StopPropagation();
                    }
                    JS_FreeValue(data->ctx, stopped);
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            } else if (elem && argc > 0 && JS_IsNull(argv[0])) {
                // null clears it: HasClickHandler reads this slot as "the
                // element takes a press" (#912).
                elem->SetOnPointerDown(nullptr);
            }
            // Whether it takes a press decides the press target (#912):
            // refresh that at a still pointer when it changes.
            if (elem && elem->HasClickHandler() != tookPress) {
                if (auto* app = ElementBindings::GetApp(c)) app->MarkHoverDirty();
            }
            return JS_DupValue(c, thisVal);
        }, "setOnPointerDown", 1));

    JS_SetPropertyStr(ctx, proto, "setOnPointerMove",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<PointerCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnPointerMove([data](PointerEvent& event) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = CreateJSPointerEvent(data->ctx, event);
                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onPointerMove");

                    ::JSValue stopped = JS_GetPropertyStr(data->ctx, jsEvent, "_stopped");
                    if (JS_ToBool(data->ctx, stopped)) {
                        event.StopPropagation();
                    }
                    JS_FreeValue(data->ctx, stopped);
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            }
            return JS_DupValue(c, thisVal);
        }, "setOnPointerMove", 1));

    JS_SetPropertyStr(ctx, proto, "setOnPointerMoveCapture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            return SetPointerCaptureHandler(c, thisVal, argc, argv, "onPointerMoveCapture", &Element::SetOnPointerMoveCapture);
        }, "setOnPointerMoveCapture", 1));

    JS_SetPropertyStr(ctx, proto, "setOnPointerDownCapture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            return SetPointerCaptureHandler(c, thisVal, argc, argv, "onPointerDownCapture", &Element::SetOnPointerDownCapture);
        }, "setOnPointerDownCapture", 1));

    JS_SetPropertyStr(ctx, proto, "setOnPointerUp",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<PointerCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnPointerUp([data](PointerEvent& event) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = CreateJSPointerEvent(data->ctx, event);
                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onPointerUp");

                    ::JSValue stopped = JS_GetPropertyStr(data->ctx, jsEvent, "_stopped");
                    if (JS_ToBool(data->ctx, stopped)) {
                        event.StopPropagation();
                    }
                    JS_FreeValue(data->ctx, stopped);
                    ::JSValue pass = JS_GetPropertyStr(data->ctx, jsEvent, "_passThrough");
                    if (JS_ToBool(data->ctx, pass)) event.PassThrough();
                    JS_FreeValue(data->ctx, pass);
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            }
            return JS_DupValue(c, thisVal);
        }, "setOnPointerUp", 1));

    JS_SetPropertyStr(ctx, proto, "setOnPointerEnter",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<PointerCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnPointerEnter([data](PointerEvent& event) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = CreateJSPointerEvent(data->ctx, event);
                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onPointerEnter");
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            }
            return JS_DupValue(c, thisVal);
        }, "setOnPointerEnter", 1));

    JS_SetPropertyStr(ctx, proto, "setOnPointerLeave",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<PointerCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnPointerLeave([data](PointerEvent& event) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = CreateJSPointerEvent(data->ctx, event);
                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onPointerLeave");
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            }
            return JS_DupValue(c, thisVal);
        }, "setOnPointerLeave", 1));

    JS_SetPropertyStr(ctx, proto, "setOnLostPointerCapture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<PointerCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnLostPointerCapture([data](PointerEvent& event) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = CreateJSPointerEvent(data->ctx, event);
                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onLostPointerCapture");
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            } else if (elem && argc > 0 && JS_IsNull(argv[0])) {
                elem->SetOnLostPointerCapture(nullptr);
            }
            return JS_DupValue(c, thisVal);
        }, "setOnLostPointerCapture", 1));

    // Pointer Capture

    JS_SetPropertyStr(ctx, proto, "setPointerCapture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                App* app = ElementBindings::GetApp(c);
                if (app) {
                    app->SetPointerCapture(elem.get());
                }
            }
            return JS_UNDEFINED;
        }, "setPointerCapture", 0));

    JS_SetPropertyStr(ctx, proto, "releasePointerCapture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                App* app = ElementBindings::GetApp(c);
                if (app) {
                    app->ReleasePointerCapture(elem.get());
                }
            }
            return JS_UNDEFINED;
        }, "releasePointerCapture", 0));

    JS_SetPropertyStr(ctx, proto, "hasPointerCapture",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                App* app = ElementBindings::GetApp(c);
                if (app) {
                    return JS_NewBool(c, app->HasPointerCapture(elem.get()));
                }
            }
            return JS_FALSE;
        }, "hasPointerCapture", 0));

    // Keyboard Event Handlers

    JS_SetPropertyStr(ctx, proto, "setOnKeyDown",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<KeyboardCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnKeyDown([data](KeyboardEvent& event) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = CreateJSKeyboardEvent(data->ctx, event);
                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onKeyDown");

                    ::JSValue stopped = JS_GetPropertyStr(data->ctx, jsEvent, "_stopped");
                    if (JS_ToBool(data->ctx, stopped)) {
                        event.StopPropagation();
                    }
                    JS_FreeValue(data->ctx, stopped);

                    ::JSValue prevented = JS_GetPropertyStr(data->ctx, jsEvent, "_defaultPrevented");
                    if (JS_ToBool(data->ctx, prevented)) {
                        event.PreventDefault();
                    }
                    JS_FreeValue(data->ctx, prevented);
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            } else if (elem && argc > 0) {
                // null / undefined removes the handler: the reconciler sends
                // that when the prop goes away (#1182).
                elem->SetOnKeyDown(nullptr);
            }
            return JS_DupValue(c, thisVal);
        }, "setOnKeyDown", 1));

    JS_SetPropertyStr(ctx, proto, "setOnKeyUp",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<KeyboardCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnKeyUp([data](KeyboardEvent& event) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = CreateJSKeyboardEvent(data->ctx, event);
                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onKeyUp");

                    ::JSValue stopped = JS_GetPropertyStr(data->ctx, jsEvent, "_stopped");
                    if (JS_ToBool(data->ctx, stopped)) {
                        event.StopPropagation();
                    }
                    JS_FreeValue(data->ctx, stopped);
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            } else if (elem && argc > 0) {
                // null / undefined removes the handler: the reconciler sends
                // that when the prop goes away (#1182).
                elem->SetOnKeyUp(nullptr);
            }
            return JS_DupValue(c, thisVal);
        }, "setOnKeyUp", 1));

    // Scroll Event Handler

    JS_SetPropertyStr(ctx, proto, "setOnScroll",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<ScrollCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnScroll([data](float deltaX, float deltaY) -> bool {
                    if (!data || !data->ctx) return true;
                    if (JS_IsUndefined(data->callback) || JS_IsNull(data->callback)) return true;

                    ::JSValue jsEvent = JS_NewObject(data->ctx);
                    JS_SetPropertyStr(data->ctx, jsEvent, "deltaX", JS_NewFloat64(data->ctx, deltaX));
                    JS_SetPropertyStr(data->ctx, jsEvent, "deltaY", JS_NewFloat64(data->ctx, deltaY));
                    JS_SetPropertyStr(data->ctx, jsEvent, "wheel", JS_NewBool(data->ctx, Element::ScrollIsWheel()));

                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onScroll");
                    JS_FreeValue(data->ctx, jsEvent);

                    // Consumed unless the handler returned EXACTLY false — the
                    // decline convention that lets an unconsumed wheel keep
                    // bubbling (and zoom on Windows). Exceptions count as
                    // consumed so an erroring handler can't cause surprise zoom.
                    bool consumed = true;
                    if (JS_IsBool(result) && !JS_ToBool(data->ctx, result)) consumed = false;
                    JS_FreeValue(data->ctx, result);
                    return consumed;
                });
            } else if (elem && argc > 0) {
                // null / undefined removes the handler: the reconciler sends
                // that when the prop goes away (#1182).
                elem->SetOnScroll(nullptr);
            }
            return JS_DupValue(c, thisVal);
        }, "setOnScroll", 1));

    // Magnify (Pinch Zoom) Event Handler

    JS_SetPropertyStr(ctx, proto, "setOnMagnify",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<MagnifyCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnMagnify([data](float magnification, float x, float y) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = JS_NewObject(data->ctx);
                    JS_SetPropertyStr(data->ctx, jsEvent, "magnification", JS_NewFloat64(data->ctx, magnification));
                    JS_SetPropertyStr(data->ctx, jsEvent, "x", JS_NewFloat64(data->ctx, x));
                    JS_SetPropertyStr(data->ctx, jsEvent, "y", JS_NewFloat64(data->ctx, y));

                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onMagnify");
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            } else if (elem && argc > 0) {
                // null / undefined removes the handler: the reconciler sends
                // that when the prop goes away (#1182).
                elem->SetOnMagnify(nullptr);
            }
            return JS_DupValue(c, thisVal);
        }, "setOnMagnify", 1));

    // Native Scroll Support

    JS_SetPropertyStr(ctx, proto, "setScrollEnabled",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetScrollEnabled(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setScrollEnabled", 1));

    JS_SetPropertyStr(ctx, proto, "setContentSize",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 2) {
                double width, height;
                JS_ToFloat64(c, &width, argv[0]);
                JS_ToFloat64(c, &height, argv[1]);
                elem->SetContentSize(static_cast<float>(width), static_cast<float>(height));
            }
            return JS_DupValue(c, thisVal);
        }, "setContentSize", 2));

    JS_SetPropertyStr(ctx, proto, "setScrollOffset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 2) {
                double x, y;
                JS_ToFloat64(c, &x, argv[0]);
                JS_ToFloat64(c, &y, argv[1]);
                elem->SetScrollOffset(static_cast<float>(x), static_cast<float>(y));
            }
            return JS_DupValue(c, thisVal);
        }, "setScrollOffset", 2));

    JS_SetPropertyStr(ctx, proto, "getScrollOffset",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                ::JSValue result = JS_NewObject(c);
                JS_SetPropertyStr(c, result, "x", JS_NewFloat64(c, elem->GetScrollOffsetX()));
                JS_SetPropertyStr(c, result, "y", JS_NewFloat64(c, elem->GetScrollOffsetY()));
                return result;
            }
            return JS_UNDEFINED;
        }, "getScrollOffset", 0));

    // Layout Event Handler

    JS_SetPropertyStr(ctx, proto, "setOnLayout",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0 && JS_IsFunction(c, argv[0])) {
                ::JSValue callback = JS_DupValue(c, argv[0]);
                auto data = std::make_shared<LayoutCallbackData>();
                data->ctx = c;
                data->callback = callback;

                elem->SetOnLayout([data](LayoutEvent& event) {
                    if (!data || !data->ctx) return;
                    ::JSValue jsEvent = JS_NewObject(data->ctx);
                    JS_SetPropertyStr(data->ctx, jsEvent, "x", JS_NewFloat64(data->ctx, event.x));
                    JS_SetPropertyStr(data->ctx, jsEvent, "y", JS_NewFloat64(data->ctx, event.y));
                    JS_SetPropertyStr(data->ctx, jsEvent, "width", JS_NewFloat64(data->ctx, event.width));
                    JS_SetPropertyStr(data->ctx, jsEvent, "height", JS_NewFloat64(data->ctx, event.height));

                    ::JSValue args[] = { jsEvent };
                    ::JSValue result = SafeJSCall(data->ctx, data->callback, JS_UNDEFINED, 1, args, "onLayout");
                    JS_FreeValue(data->ctx, jsEvent);

                    JS_FreeValue(data->ctx, result);
                });
            } else if (elem && argc > 0) {
                // null / undefined removes the handler: the reconciler sends
                // that when the prop goes away, and the old closure (with the
                // props it captured) must stop firing (#760).
                elem->SetOnLayout(nullptr);
            }
            return JS_DupValue(c, thisVal);
        }, "setOnLayout", 1));

    // Focus Management

    JS_SetPropertyStr(ctx, proto, "setFocusable",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetFocusable(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setFocusable", 1));

    // Custom titlebar support - window draggable regions
    JS_SetPropertyStr(ctx, proto, "setWindowDraggable",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetWindowDraggable(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setWindowDraggable", 1));

    // Pointer events mode - allows elements to be transparent to hit testing
    JS_SetPropertyStr(ctx, proto, "setPointerEvents",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                const char* mode = JS_ToCString(c, argv[0]);
                if (mode) {
                    // "none": element + subtree transparent (children may
                    // re-enable with "auto"); "box-none": element transparent,
                    // children hit-test normally (#630); anything else: auto.
                    const bool none = strcmp(mode, "none") == 0;
                    const bool boxNone = strcmp(mode, "box-none") == 0;
                    elem->SetPointerEventsMode(none || boxNone, boxNone);
                    JS_FreeCString(c, mode);
                    // Hit-test result under the cursor may have changed; tell
                    // App to refresh hover state next Update() so cursor
                    // resolution sees the new hit path without a mouse move.
                    if (auto* app = ElementBindings::GetApp(c)) {
                        app->MarkHoverDirty();
                    }
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setPointerEvents", 1));

    // Cursor style - sets the mouse cursor when hovering over this element
    JS_SetPropertyStr(ctx, proto, "setCursor",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                const char* cursor = JS_ToCString(c, argv[0]);
                if (cursor) {
                    elem->SetCursorStyle(cursor);
                    JS_FreeCString(c, cursor);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setCursor", 1));

    // TestID for Element Lookup

    JS_SetPropertyStr(ctx, proto, "setTestId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                const char* testId = JS_ToCString(c, argv[0]);
                if (testId) {
                    const std::string& oldTestId = elem->GetTestId();
                    if (!oldTestId.empty()) {
                        ElementBindings::UnregisterTestId(c, oldTestId, elem.get());
                    }
                    ElementBindings::RegisterTestId(c, testId, elem, thisVal);
                    JS_FreeCString(c, testId);
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setTestId", 1));

    JS_SetPropertyStr(ctx, proto, "getTestId",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                const std::string& testId = elem->GetTestId();
                if (!testId.empty()) {
                    return JS_NewString(c, testId.c_str());
                }
            }
            return JS_UNDEFINED;
        }, "getTestId", 0));

    // Opacity

    JS_SetPropertyStr(ctx, proto, "setOpacity",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetOpacity(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setOpacity", 1));

    JS_SetPropertyStr(ctx, proto, "getOpacity",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                return JS_NewFloat64(c, elem->GetOpacity());
            }
            return JS_NewFloat64(c, 1.0);
        }, "getOpacity", 0));

    // z-index (paint + hit-test stacking among siblings; layout unaffected)

    JS_SetPropertyStr(ctx, proto, "setZIndex",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                int32_t v = 0; JS_ToInt32(c, &v, argv[0]);
                elem->SetZIndex(v);
                if (auto* app = ElementBindings::GetApp(c)) {
                    app->RequestLayoutFrame();  // the setter marked its element (#1116)
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setZIndex", 1));

    JS_SetPropertyStr(ctx, proto, "getZIndex",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                return JS_NewInt32(c, elem->GetZIndex());
            }
            return JS_NewInt32(c, 0);
        }, "getZIndex", 0));

    // Hidden (React Offscreen / Suspense) — excludes the subtree from render
    // and layout. Driven by the reconciler hide/unhide host-config hooks.

    JS_SetPropertyStr(ctx, proto, "setHidden",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                elem->SetHidden(JS_ToBool(c, argv[0]) != 0);
                if (auto* app = ElementBindings::GetApp(c)) {
                    app->RequestLayoutFrame();  // the setter marked its element (#1116)
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setHidden", 1));

    JS_SetPropertyStr(ctx, proto, "isHidden",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            return JS_NewBool(c, elem && elem->IsHidden());
        }, "isHidden", 0));

    // Hit Slop

    JS_SetPropertyStr(ctx, proto, "setHitSlop",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc > 0) {
                double v; JS_ToFloat64(c, &v, argv[0]);
                elem->SetHitSlop(static_cast<float>(v));
            }
            return JS_DupValue(c, thisVal);
        }, "setHitSlop", 1));

    JS_SetPropertyStr(ctx, proto, "getHitSlop",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                return JS_NewFloat64(c, elem->GetHitSlop());
            }
            return JS_NewFloat64(c, 0.0);
        }, "getHitSlop", 0));

    // Screen-Space Rect

    JS_SetPropertyStr(ctx, proto, "getScreenRect",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                Rect rect = elem->GetScreenRect();
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, rect.x));
                JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, rect.y));
                JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, rect.width));
                JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, rect.height));
                return obj;
            }
            return JS_UNDEFINED;
        }, "getScreenRect", 0));

    // getLocalRect(ancestor?) - Get rect relative to ancestor element
    JS_SetPropertyStr(ctx, proto, "getLocalRect",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                Element* ancestor = nullptr;
                if (argc > 0 && !JS_IsNull(argv[0]) && !JS_IsUndefined(argv[0])) {
                    ancestor = GetThisElement(c, argv[0]).get();
                }
                Rect rect = elem->GetLocalRect(ancestor);
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, rect.x));
                JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, rect.y));
                JS_SetPropertyStr(c, obj, "width", JS_NewFloat64(c, rect.width));
                JS_SetPropertyStr(c, obj, "height", JS_NewFloat64(c, rect.height));
                return obj;
            }
            return JS_UNDEFINED;
        }, "getLocalRect", 1));

    // convertPointFromScreen(x, y) - Convert screen coordinates to element-local
    JS_SetPropertyStr(ctx, proto, "convertPointFromScreen",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 2) {
                double x, y;
                JS_ToFloat64(c, &x, argv[0]);
                JS_ToFloat64(c, &y, argv[1]);
                Point pt = elem->ConvertPointFromScreen(static_cast<float>(x), static_cast<float>(y));
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "x", JS_NewFloat64(c, pt.x));
                JS_SetPropertyStr(c, obj, "y", JS_NewFloat64(c, pt.y));
                return obj;
            }
            return JS_UNDEFINED;
        }, "convertPointFromScreen", 2));

    // Transform

    JS_SetPropertyStr(ctx, proto, "setTransform",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 9) {
                double tx, ty, sx, sy, rot, skX, skY, ox, oy;
                JS_ToFloat64(c, &tx, argv[0]);
                JS_ToFloat64(c, &ty, argv[1]);
                JS_ToFloat64(c, &sx, argv[2]);
                JS_ToFloat64(c, &sy, argv[3]);
                JS_ToFloat64(c, &rot, argv[4]);
                JS_ToFloat64(c, &skX, argv[5]);
                JS_ToFloat64(c, &skY, argv[6]);
                JS_ToFloat64(c, &ox, argv[7]);
                JS_ToFloat64(c, &oy, argv[8]);

                // Cancel any running transform animations before setting directly
                if (auto* app = ElementBindings::GetApp(c)) {
                    if (auto* animController = app->GetAnimationController()) {
                        animController->CancelAllForProperty(elem.get(), AnimatableProperty::TranslateX);
                        animController->CancelAllForProperty(elem.get(), AnimatableProperty::TranslateY);
                        animController->CancelAllForProperty(elem.get(), AnimatableProperty::ScaleX);
                        animController->CancelAllForProperty(elem.get(), AnimatableProperty::ScaleY);
                        animController->CancelAllForProperty(elem.get(), AnimatableProperty::Rotation);
                        animController->CancelAllForProperty(elem.get(), AnimatableProperty::SkewX);
                        animController->CancelAllForProperty(elem.get(), AnimatableProperty::SkewY);
                    }
                }

                elem->SetTransform(static_cast<float>(tx), static_cast<float>(ty),
                                   static_cast<float>(sx), static_cast<float>(sy),
                                   static_cast<float>(rot),
                                   static_cast<float>(skX), static_cast<float>(skY),
                                   static_cast<float>(ox), static_cast<float>(oy));
                if (auto* app = ElementBindings::GetApp(c)) {
                    app->RequestLayoutFrame();  // the setter marked its element (#1116)
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setTransform", 9));

    JS_SetPropertyStr(ctx, proto, "getTransform",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem) {
                const auto& t = elem->GetTransform();
                ::JSValue obj = JS_NewObject(c);
                JS_SetPropertyStr(c, obj, "translateX", JS_NewFloat64(c, t.translateX));
                JS_SetPropertyStr(c, obj, "translateY", JS_NewFloat64(c, t.translateY));
                JS_SetPropertyStr(c, obj, "scaleX", JS_NewFloat64(c, t.scaleX));
                JS_SetPropertyStr(c, obj, "scaleY", JS_NewFloat64(c, t.scaleY));
                JS_SetPropertyStr(c, obj, "rotation", JS_NewFloat64(c, t.rotation));
                JS_SetPropertyStr(c, obj, "skewX", JS_NewFloat64(c, t.skewX));
                JS_SetPropertyStr(c, obj, "skewY", JS_NewFloat64(c, t.skewY));
                JS_SetPropertyStr(c, obj, "originX", JS_NewFloat64(c, t.originX));
                JS_SetPropertyStr(c, obj, "originY", JS_NewFloat64(c, t.originY));
                return obj;
            }
            return JS_UNDEFINED;
        }, "getTransform", 0));

    JS_SetPropertyStr(ctx, proto, "setSharedTransform",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 3) {
                int64_t translateXId = -1, translateYId = -1, scaleId = -1;

                if (!JS_IsUndefined(argv[0]) && !JS_IsNull(argv[0])) {
                    JS_ToInt64(c, &translateXId, argv[0]);
                }
                if (!JS_IsUndefined(argv[1]) && !JS_IsNull(argv[1])) {
                    JS_ToInt64(c, &translateYId, argv[1]);
                }
                if (!JS_IsUndefined(argv[2]) && !JS_IsNull(argv[2])) {
                    JS_ToInt64(c, &scaleId, argv[2]);
                }

                elem->SetSharedTransform(translateXId, translateYId, scaleId);

                if (auto* app = ElementBindings::GetApp(c)) {
                    app->RequestLayoutFrame();  // the setter marked its element (#1116)
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setSharedTransform", 3));

    // Viewport Culling

    JS_SetPropertyStr(ctx, proto, "setViewportCull",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 1) {
                bool enabled = JS_ToBool(c, argv[0]);
                float margin = 100.0f;
                if (argc >= 2 && !JS_IsUndefined(argv[1])) {
                    double m;
                    JS_ToFloat64(c, &m, argv[1]);
                    margin = static_cast<float>(m);
                }
                elem->SetViewportCull(enabled, margin);
                if (auto* app = ElementBindings::GetApp(c)) {
                    app->RequestLayoutFrame();  // the setter marked its element (#1116)
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setViewportCull", 2));

    JS_SetPropertyStr(ctx, proto, "setInheritViewportCull",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 1) {
                elem->SetInheritViewportCull(JS_ToBool(c, argv[0]));
                if (auto* app = ElementBindings::GetApp(c)) {
                    app->RequestLayoutFrame();  // the setter marked its element (#1116)
                }
            }
            return JS_DupValue(c, thisVal);
        }, "setInheritViewportCull", 1));

    JS_SetPropertyStr(ctx, proto, "setRetainLayer",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 1) elem->SetRetainLayer(JS_ToBool(c, argv[0]));  // marks itself
            return JS_DupValue(c, thisVal);
        }, "setRetainLayer", 1));

    JS_SetPropertyStr(ctx, proto, "setOsTextScaleExempt",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 1) {
                elem->SetOsTextScaleExempt(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setOsTextScaleExempt", 1));

    JS_SetPropertyStr(ctx, proto, "setInactive",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (elem && argc >= 1) {
                elem->SetInactive(JS_ToBool(c, argv[0]));
            }
            return JS_DupValue(c, thisVal);
        }, "setInactive", 1));

    // Style Getter

    JS_SetPropertyStr(ctx, proto, "getStyle",
        NewGuardedCFunction(ctx, [](JSContext* c, ::JSValue thisVal, int argc, ::JSValue* argv) -> ::JSValue {
            auto elem = GetThisElement(c, thisVal);
            if (!elem || argc < 1) return JS_UNDEFINED;

            const char* prop = JS_ToCString(c, argv[0]);
            if (!prop) return JS_UNDEFINED;

            std::string propName(prop);
            JS_FreeCString(c, prop);

            YGNodeRef node = elem->GetYogaNode();

            // Opacity
            if (propName == "opacity") {
                return JS_NewFloat64(c, elem->GetOpacity());
            }

            // Transform properties
            if (propName == "translateX") return JS_NewFloat64(c, elem->GetTransform().translateX);
            if (propName == "translateY") return JS_NewFloat64(c, elem->GetTransform().translateY);
            if (propName == "scaleX") return JS_NewFloat64(c, elem->GetTransform().scaleX);
            if (propName == "scaleY") return JS_NewFloat64(c, elem->GetTransform().scaleY);
            if (propName == "rotation") return JS_NewFloat64(c, elem->GetTransform().rotation);
            if (propName == "skewX") return JS_NewFloat64(c, elem->GetTransform().skewX);
            if (propName == "skewY") return JS_NewFloat64(c, elem->GetTransform().skewY);

            // Layout dimensions
            if (propName == "width") {
                YGValue v = YGNodeStyleGetWidth(node);
                if (v.unit == YGUnitPoint) return JS_NewFloat64(c, v.value);
                if (v.unit == YGUnitPercent) return JS_NewString(c, (std::to_string(v.value) + "%").c_str());
                if (v.unit == YGUnitAuto) return JS_NewString(c, "auto");
                return JS_UNDEFINED;
            }
            if (propName == "height") {
                YGValue v = YGNodeStyleGetHeight(node);
                if (v.unit == YGUnitPoint) return JS_NewFloat64(c, v.value);
                if (v.unit == YGUnitPercent) return JS_NewString(c, (std::to_string(v.value) + "%").c_str());
                if (v.unit == YGUnitAuto) return JS_NewString(c, "auto");
                return JS_UNDEFINED;
            }

            // Flex properties
            if (propName == "flexGrow") return JS_NewFloat64(c, YGNodeStyleGetFlexGrow(node));
            if (propName == "flexShrink") return JS_NewFloat64(c, YGNodeStyleGetFlexShrink(node));
            if (propName == "flexBasis") {
                YGValue v = YGNodeStyleGetFlexBasis(node);
                if (v.unit == YGUnitPoint) return JS_NewFloat64(c, v.value);
                if (v.unit == YGUnitPercent) return JS_NewString(c, (std::to_string(v.value) + "%").c_str());
                if (v.unit == YGUnitAuto) return JS_NewString(c, "auto");
                return JS_UNDEFINED;
            }

            // Flex direction
            if (propName == "flexDirection") {
                YGFlexDirection dir = YGNodeStyleGetFlexDirection(node);
                switch (dir) {
                    case YGFlexDirectionRow: return JS_NewString(c, "row");
                    case YGFlexDirectionRowReverse: return JS_NewString(c, "row-reverse");
                    case YGFlexDirectionColumn: return JS_NewString(c, "column");
                    case YGFlexDirectionColumnReverse: return JS_NewString(c, "column-reverse");
                }
            }

            // Justify content
            if (propName == "justifyContent") {
                YGJustify j = YGNodeStyleGetJustifyContent(node);
                switch (j) {
                    case YGJustifyFlexStart: return JS_NewString(c, "flex-start");
                    case YGJustifyCenter: return JS_NewString(c, "center");
                    case YGJustifyFlexEnd: return JS_NewString(c, "flex-end");
                    case YGJustifySpaceBetween: return JS_NewString(c, "space-between");
                    case YGJustifySpaceAround: return JS_NewString(c, "space-around");
                    case YGJustifySpaceEvenly: return JS_NewString(c, "space-evenly");
                }
            }

            // Align items
            if (propName == "alignItems") {
                YGAlign a = YGNodeStyleGetAlignItems(node);
                switch (a) {
                    case YGAlignAuto: return JS_NewString(c, "auto");
                    case YGAlignFlexStart: return JS_NewString(c, "flex-start");
                    case YGAlignCenter: return JS_NewString(c, "center");
                    case YGAlignFlexEnd: return JS_NewString(c, "flex-end");
                    case YGAlignStretch: return JS_NewString(c, "stretch");
                    case YGAlignBaseline: return JS_NewString(c, "baseline");
                    case YGAlignSpaceBetween: return JS_NewString(c, "space-between");
                    case YGAlignSpaceAround: return JS_NewString(c, "space-around");
                    case YGAlignSpaceEvenly: return JS_NewString(c, "space-evenly");
                }
            }

            // Gap
            if (propName == "gap") return JS_NewFloat64(c, YGNodeStyleGetGap(node, YGGutterAll));
            if (propName == "rowGap") return JS_NewFloat64(c, YGNodeStyleGetGap(node, YGGutterRow));
            if (propName == "columnGap") return JS_NewFloat64(c, YGNodeStyleGetGap(node, YGGutterColumn));

            // Padding
            if (propName == "paddingTop") {
                YGValue v = YGNodeStyleGetPadding(node, YGEdgeTop);
                if (v.unit == YGUnitPoint) return JS_NewFloat64(c, v.value);
                return JS_UNDEFINED;
            }
            if (propName == "paddingBottom") {
                YGValue v = YGNodeStyleGetPadding(node, YGEdgeBottom);
                if (v.unit == YGUnitPoint) return JS_NewFloat64(c, v.value);
                return JS_UNDEFINED;
            }
            if (propName == "paddingLeft") {
                YGValue v = YGNodeStyleGetPadding(node, YGEdgeLeft);
                if (v.unit == YGUnitPoint) return JS_NewFloat64(c, v.value);
                return JS_UNDEFINED;
            }
            if (propName == "paddingRight") {
                YGValue v = YGNodeStyleGetPadding(node, YGEdgeRight);
                if (v.unit == YGUnitPoint) return JS_NewFloat64(c, v.value);
                return JS_UNDEFINED;
            }

            // Visual properties (BoxElement-specific)
            if (auto* boxElem = dynamic_cast<BoxElement*>(elem.get())) {
                if (propName == "backgroundColor") {
                    return JS_NewString(c, ColorToHex(boxElem->GetBackgroundColor()).c_str());
                }
                if (propName == "borderColor") {
                    return JS_NewString(c, ColorToHex(boxElem->GetBorderColor()).c_str());
                }
                if (propName == "borderWidth") {
                    return JS_NewFloat64(c, boxElem->GetBorderWidth());
                }
                if (propName == "borderScreenSpace") {
                    return JS_NewBool(c, boxElem->GetBorderScreenSpace());
                }
                if (propName == "borderRadius" || propName == "cornerRadius") {
                    return JS_NewFloat64(c, boxElem->GetCornerRadius());
                }
                if (propName == "hasBoxShadow") {
                    return JS_NewBool(c, boxElem->HasBoxShadow());
                }
                if (propName == "boxShadow") {
                    if (!boxElem->HasBoxShadow()) return JS_NULL;
                    const auto& shadow = boxElem->GetBoxShadow();
                    ::JSValue obj = JS_NewObject(c);
                    JS_SetPropertyStr(c, obj, "offsetX", JS_NewFloat64(c, shadow.offsetX));
                    JS_SetPropertyStr(c, obj, "offsetY", JS_NewFloat64(c, shadow.offsetY));
                    JS_SetPropertyStr(c, obj, "blurRadius", JS_NewFloat64(c, shadow.blurRadius));
                    JS_SetPropertyStr(c, obj, "spreadRadius", JS_NewFloat64(c, shadow.spreadRadius));
                    JS_SetPropertyStr(c, obj, "color", CreateJSColor(c, shadow.color));
                    return obj;
                }
                if (propName == "hasGlow") {
                    return JS_NewBool(c, boxElem->HasGlow());
                }
                if (propName == "glow") {
                    if (!boxElem->HasGlow()) return JS_NULL;
                    const auto& glow = boxElem->GetGlow();
                    ::JSValue obj = JS_NewObject(c);
                    JS_SetPropertyStr(c, obj, "radius", JS_NewFloat64(c, glow.radius));
                    JS_SetPropertyStr(c, obj, "color", CreateJSColor(c, glow.color));
                    return obj;
                }
                if (propName == "blurRadius") {
                    return JS_NewFloat64(c, boxElem->GetBlurRadius());
                }
                if (propName == "backdropBlurRadius") {
                    return JS_NewFloat64(c, boxElem->GetBackdropBlurRadius());
                }
                if (propName == "maskTextureId") {
                    // Test inspection (#638): the layer mask is otherwise only
                    // observable as pixels.
                    return JS_NewString(c, boxElem->GetMaskTextureId().c_str());
                }
                if (propName == "hasLinearGradient") {
                    return JS_NewBool(c, boxElem->HasLinearGradient());
                }
                if (propName == "linearGradient") {
                    if (!boxElem->HasLinearGradient()) return JS_NULL;
                    const auto& grad = boxElem->GetLinearGradient();
                    ::JSValue obj = JS_NewObject(c);
                    JS_SetPropertyStr(c, obj, "angle", JS_NewFloat64(c, grad.angle));
                    ::JSValue stops = JS_NewArray(c);
                    for (int i = 0; i < grad.stopCount; i++) {
                        ::JSValue stop = JS_NewObject(c);
                        JS_SetPropertyStr(c, stop, "position", JS_NewFloat64(c, grad.stops[i].position));
                        JS_SetPropertyStr(c, stop, "color", CreateJSColor(c, grad.stops[i].color));
                        JS_SetPropertyUint32(c, stops, i, stop);
                    }
                    JS_SetPropertyStr(c, obj, "stops", stops);
                    return obj;
                }
                if (propName == "hasRadialGradient") {
                    return JS_NewBool(c, boxElem->HasRadialGradient());
                }
                if (propName == "radialGradient") {
                    if (!boxElem->HasRadialGradient()) return JS_NULL;
                    const auto& grad = boxElem->GetRadialGradient();
                    ::JSValue obj = JS_NewObject(c);
                    JS_SetPropertyStr(c, obj, "centerX", JS_NewFloat64(c, grad.centerX));
                    JS_SetPropertyStr(c, obj, "centerY", JS_NewFloat64(c, grad.centerY));
                    JS_SetPropertyStr(c, obj, "radiusX", JS_NewFloat64(c, grad.radiusX));
                    JS_SetPropertyStr(c, obj, "radiusY", JS_NewFloat64(c, grad.radiusY));
                    ::JSValue stops = JS_NewArray(c);
                    for (int i = 0; i < grad.stopCount; i++) {
                        ::JSValue stop = JS_NewObject(c);
                        JS_SetPropertyStr(c, stop, "position", JS_NewFloat64(c, grad.stops[i].position));
                        JS_SetPropertyStr(c, stop, "color", CreateJSColor(c, grad.stops[i].color));
                        JS_SetPropertyUint32(c, stops, i, stop);
                    }
                    JS_SetPropertyStr(c, obj, "stops", stops);
                    return obj;
                }
            }

            // Cursor style (base Element property, not BoxElement-specific)
            if (propName == "cursor") {
                const auto& style = elem->GetCursorStyle();
                if (style.empty()) return JS_NewString(c, "");
                return JS_NewString(c, style.c_str());
            }

            // Unknown property
            return JS_UNDEFINED;
        }, "getStyle", 1));
}

} // namespace internal
} // namespace magerie
