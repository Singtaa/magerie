#include "scripting/bindings/EnumBindings.h"
#include "elements/TextElement.h"

namespace magerie {

void EnumBindings::Register(JSRuntime& runtime, JSValue& magerieNS) {
    JSContext* ctx = runtime.GetContext();

    // Edge enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Left", JS_NewInt32(ctx, static_cast<int32_t>(Edge::Left)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Top", JS_NewInt32(ctx, static_cast<int32_t>(Edge::Top)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Right", JS_NewInt32(ctx, static_cast<int32_t>(Edge::Right)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Bottom", JS_NewInt32(ctx, static_cast<int32_t>(Edge::Bottom)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Horizontal", JS_NewInt32(ctx, static_cast<int32_t>(Edge::Horizontal)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Vertical", JS_NewInt32(ctx, static_cast<int32_t>(Edge::Vertical)));
        JS_SetPropertyStr(ctx, obj.Raw(), "All", JS_NewInt32(ctx, static_cast<int32_t>(Edge::All)));
        magerieNS.SetProperty("Edge", std::move(obj));
    }

    // FlexDirection enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Row", JS_NewInt32(ctx, static_cast<int32_t>(FlexDirection::Row)));
        JS_SetPropertyStr(ctx, obj.Raw(), "RowReverse", JS_NewInt32(ctx, static_cast<int32_t>(FlexDirection::RowReverse)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Column", JS_NewInt32(ctx, static_cast<int32_t>(FlexDirection::Column)));
        JS_SetPropertyStr(ctx, obj.Raw(), "ColumnReverse", JS_NewInt32(ctx, static_cast<int32_t>(FlexDirection::ColumnReverse)));
        magerieNS.SetProperty("FlexDirection", std::move(obj));
    }

    // Justify enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "FlexStart", JS_NewInt32(ctx, static_cast<int32_t>(Justify::FlexStart)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Center", JS_NewInt32(ctx, static_cast<int32_t>(Justify::Center)));
        JS_SetPropertyStr(ctx, obj.Raw(), "FlexEnd", JS_NewInt32(ctx, static_cast<int32_t>(Justify::FlexEnd)));
        JS_SetPropertyStr(ctx, obj.Raw(), "SpaceBetween", JS_NewInt32(ctx, static_cast<int32_t>(Justify::SpaceBetween)));
        JS_SetPropertyStr(ctx, obj.Raw(), "SpaceAround", JS_NewInt32(ctx, static_cast<int32_t>(Justify::SpaceAround)));
        JS_SetPropertyStr(ctx, obj.Raw(), "SpaceEvenly", JS_NewInt32(ctx, static_cast<int32_t>(Justify::SpaceEvenly)));
        magerieNS.SetProperty("Justify", std::move(obj));
    }

    // Align enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Auto", JS_NewInt32(ctx, static_cast<int32_t>(Align::Auto)));
        JS_SetPropertyStr(ctx, obj.Raw(), "FlexStart", JS_NewInt32(ctx, static_cast<int32_t>(Align::FlexStart)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Center", JS_NewInt32(ctx, static_cast<int32_t>(Align::Center)));
        JS_SetPropertyStr(ctx, obj.Raw(), "FlexEnd", JS_NewInt32(ctx, static_cast<int32_t>(Align::FlexEnd)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Stretch", JS_NewInt32(ctx, static_cast<int32_t>(Align::Stretch)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Baseline", JS_NewInt32(ctx, static_cast<int32_t>(Align::Baseline)));
        magerieNS.SetProperty("Align", std::move(obj));
    }

    // FlexWrap enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "NoWrap", JS_NewInt32(ctx, static_cast<int32_t>(FlexWrap::NoWrap)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Wrap", JS_NewInt32(ctx, static_cast<int32_t>(FlexWrap::Wrap)));
        JS_SetPropertyStr(ctx, obj.Raw(), "WrapReverse", JS_NewInt32(ctx, static_cast<int32_t>(FlexWrap::WrapReverse)));
        magerieNS.SetProperty("FlexWrap", std::move(obj));
    }

    // Position enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Relative", JS_NewInt32(ctx, static_cast<int32_t>(Position::Relative)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Absolute", JS_NewInt32(ctx, static_cast<int32_t>(Position::Absolute)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Fixed", JS_NewInt32(ctx, static_cast<int32_t>(Position::Fixed)));
        magerieNS.SetProperty("Position", std::move(obj));
    }

    // Overflow enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Visible", JS_NewInt32(ctx, static_cast<int32_t>(Overflow::Visible)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Hidden", JS_NewInt32(ctx, static_cast<int32_t>(Overflow::Hidden)));
        magerieNS.SetProperty("Overflow", std::move(obj));
    }

    // BackgroundEdge enum (Text bg vertical edge model)
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Extent", JS_NewInt32(ctx, static_cast<int32_t>(BackgroundEdge::Extent)));
        JS_SetPropertyStr(ctx, obj.Raw(), "CapAlphabetic", JS_NewInt32(ctx, static_cast<int32_t>(BackgroundEdge::CapAlphabetic)));
        magerieNS.SetProperty("BackgroundEdge", std::move(obj));
    }

    // FontWeight enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Thin", JS_NewInt32(ctx, static_cast<int32_t>(FontWeight::Thin)));
        JS_SetPropertyStr(ctx, obj.Raw(), "ExtraLight", JS_NewInt32(ctx, static_cast<int32_t>(FontWeight::ExtraLight)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Light", JS_NewInt32(ctx, static_cast<int32_t>(FontWeight::Light)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Regular", JS_NewInt32(ctx, static_cast<int32_t>(FontWeight::Regular)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Medium", JS_NewInt32(ctx, static_cast<int32_t>(FontWeight::Medium)));
        JS_SetPropertyStr(ctx, obj.Raw(), "SemiBold", JS_NewInt32(ctx, static_cast<int32_t>(FontWeight::SemiBold)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Bold", JS_NewInt32(ctx, static_cast<int32_t>(FontWeight::Bold)));
        JS_SetPropertyStr(ctx, obj.Raw(), "ExtraBold", JS_NewInt32(ctx, static_cast<int32_t>(FontWeight::ExtraBold)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Black", JS_NewInt32(ctx, static_cast<int32_t>(FontWeight::Black)));
        magerieNS.SetProperty("FontWeight", std::move(obj));
    }

    // StrokeCap enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Butt", JS_NewInt32(ctx, static_cast<int32_t>(StrokeCap::Butt)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Round", JS_NewInt32(ctx, static_cast<int32_t>(StrokeCap::Round)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Square", JS_NewInt32(ctx, static_cast<int32_t>(StrokeCap::Square)));
        magerieNS.SetProperty("StrokeCap", std::move(obj));
    }

    // StrokeJoin enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Miter", JS_NewInt32(ctx, static_cast<int32_t>(StrokeJoin::Miter)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Round", JS_NewInt32(ctx, static_cast<int32_t>(StrokeJoin::Round)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Bevel", JS_NewInt32(ctx, static_cast<int32_t>(StrokeJoin::Bevel)));
        magerieNS.SetProperty("StrokeJoin", std::move(obj));
    }

    // FillRule enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "NonZero", JS_NewInt32(ctx, static_cast<int32_t>(FillRule::NonZero)));
        JS_SetPropertyStr(ctx, obj.Raw(), "EvenOdd", JS_NewInt32(ctx, static_cast<int32_t>(FillRule::EvenOdd)));
        magerieNS.SetProperty("FillRule", std::move(obj));
    }

    // ImageResizeMode enum
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "Cover", JS_NewInt32(ctx, static_cast<int32_t>(ImageResizeMode::Cover)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Contain", JS_NewInt32(ctx, static_cast<int32_t>(ImageResizeMode::Contain)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Stretch", JS_NewInt32(ctx, static_cast<int32_t>(ImageResizeMode::Stretch)));
        JS_SetPropertyStr(ctx, obj.Raw(), "Center", JS_NewInt32(ctx, static_cast<int32_t>(ImageResizeMode::Center)));
        magerieNS.SetProperty("ImageResizeMode", std::move(obj));
    }

    // Modifier constants (for event injection)
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "None", JS_NewInt32(ctx, Modifier::None));
        JS_SetPropertyStr(ctx, obj.Raw(), "Shift", JS_NewInt32(ctx, Modifier::Shift));
        JS_SetPropertyStr(ctx, obj.Raw(), "Ctrl", JS_NewInt32(ctx, Modifier::Ctrl));
        JS_SetPropertyStr(ctx, obj.Raw(), "Alt", JS_NewInt32(ctx, Modifier::Alt));
        JS_SetPropertyStr(ctx, obj.Raw(), "Meta", JS_NewInt32(ctx, Modifier::Meta));
        magerieNS.SetProperty("Modifier", std::move(obj));
    }

    // MouseButton constants (for event injection)
    {
        auto obj = runtime.NewObject();
        JS_SetPropertyStr(ctx, obj.Raw(), "None", JS_NewInt32(ctx, MouseButton::None));
        JS_SetPropertyStr(ctx, obj.Raw(), "Left", JS_NewInt32(ctx, MouseButton::Left));
        JS_SetPropertyStr(ctx, obj.Raw(), "Right", JS_NewInt32(ctx, MouseButton::Right));
        JS_SetPropertyStr(ctx, obj.Raw(), "Middle", JS_NewInt32(ctx, MouseButton::Middle));
        magerieNS.SetProperty("MouseButton", std::move(obj));
    }
}

} // namespace magerie
