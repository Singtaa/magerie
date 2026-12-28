#include "elements/RulerElement.h"
#include "renderer/RenderProfile.h"
#include "animation/AnimatedValueRegistry.h"
#include "renderer/IRenderer.h"
#include "renderer/ITextEngine.h"
#include <algorithm>
#include <cmath>
#include <cstdio>

namespace magerie {

// Labelled ticks sit at least this far apart on screen.
static constexpr double kMinLabelPx = 56.0;
// Minor ticks below this spacing are not drawn.
static constexpr double kMinMinorPx = 5.0;
// Guards a pathological transform or a huge element.
static constexpr int kMaxTicks = 2000;
static constexpr float kPi = 3.14159265358979f;

double RulerElement::MajorStep(double scale, double minPx) {
    if (!(scale > 0.0) || !(minPx > 0.0)) return 1.0;
    const double raw = minPx / scale;
    const double base = std::pow(10.0, std::floor(std::log10(raw)));
    for (double m : { 1.0, 2.0, 5.0, 10.0 }) {
        if (m * base >= raw * (1.0 - 1e-9)) return m * base;
    }
    return 10.0 * base;
}

void RulerElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Ruler);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing

    const AnimatedValueRegistry* reg = GetSharedValueRegistry();
    auto value = [reg](int64_t id, float fallback) {
        return reg && id >= 0 ? reg->GetValue(static_cast<uint64_t>(id)) : fallback;
    };
    const double scale = value(_scaleId, 1.0f);
    if (!(scale > 0.0)) return;
    const double translate = _vertical ? value(_translateYId, 0.0f) : value(_translateXId, 0.0f);

    const Rect& rect = GetLayoutRect();
    const double length = _vertical ? rect.height : rect.width;
    const double across = _vertical ? rect.width : rect.height;
    if (length <= 0.0 || across <= 0.0) return;
    // Element-local position along the axis of a world coordinate, and back.
    const double offset = _vertical ? _boardOffsetY : _boardOffsetX;
    auto toLocal = [&](double w) { return w * scale + translate - offset; };
    auto toWorld = [&](double l) { return (l + offset - translate) / scale; };

    renderer.PushOpacity(_opacity);
    renderer.PushTransform(_transform, rect);
    renderer.PushClip(rect);

    // A band along this edge: `a` and `b` element-local along the axis.
    auto band = [&](double a, double b, double from, double to, const Color& c) {
        if (b <= a) return;
        const float x = static_cast<float>(a), w = static_cast<float>(b - a);
        const float y = static_cast<float>(from), h = static_cast<float>(to - from);
        renderer.FillRect(_vertical ? Rect(rect.x + y, rect.y + x, h, w) : Rect(rect.x + x, rect.y + y, w, h), c);
    };

    if (_highlightFrom <= _highlightTo) {
        const double a = std::max(0.0, toLocal(_highlightFrom));
        const double b = std::min(length, toLocal(_highlightTo));
        band(a, std::max(b, a + 1.0), 0.0, across, _highlightColor);
    }

    const double major = MajorStep(scale, kMinLabelPx);
    // A 2 step splits in 4 (0.5 each), a 1 or a 5 in 5.
    const double lead = major / std::pow(10.0, std::floor(std::log10(major) + 1e-9));
    const int parts = std::fabs(lead - 2.0) < 1e-6 ? 4 : 5;
    const double minor = major / parts;
    const bool minors = minor * scale >= kMinMinorPx;
    // Ticks run from the inner edge: the bottom of a top ruler, the right of
    // a left one.
    const double minorLen = std::round(across * 0.3);

    // Index from the origin, so labels land on round Frame units.
    const double o = _origin;
    const long long first = static_cast<long long>(std::floor((toWorld(0.0) - o) / minor));
    const long long last = static_cast<long long>(std::ceil((toWorld(length) - o) / minor));
    const int decimals = std::max(0, static_cast<int>(-std::floor(std::log10(major) + 1e-9)));

    TextStyle style;
    style.fontFamily = _fontFamily;  // "": the system font, as TextElement
    style.fontSize = _fontSize;
    style.color = _labelColor;
    const FontMetrics fm = textEngine.GetFontMetrics(style);
    const float textH = std::ceil(fm.ascent + fm.descent);

    int count = 0;
    for (long long i = first; i <= last && count < kMaxTicks; ++i, ++count) {
        const bool isMajor = i % parts == 0;
        if (!isMajor && !minors) continue;
        const double at = std::floor(toLocal(o + static_cast<double>(i) * minor));
        if (at < -1.0 || at > length) continue;
        band(at, at + 1.0, isMajor ? 0.0 : across - minorLen, across, _tickColor);
        if (!isMajor) continue;

        double v = static_cast<double>(i / parts) * major;
        if (std::fabs(v) < major * 1e-6) v = 0.0;
        char label[32];
        std::snprintf(label, sizeof label, "%.*f", decimals, v);
        // A label that would start before this ruler's leading edge, where
        // the corner square sits, is left out: the corner stays empty.
        if (_vertical) {
            if (at - 3.0 - textEngine.Measure(label, style, 0.0f).width < 0.0) continue;
            // Read bottom to top, just above the tick, as Figma does.
            Transform2D turn;
            turn.rotation = -kPi / 2.0f;
            turn.originX = 0.0f;
            turn.originY = 0.0f;
            const Rect pivot(rect.x + 2.0f, rect.y + static_cast<float>(at) - 3.0f, 0.0f, 0.0f);
            renderer.PushTransform(turn, pivot);
            textEngine.Draw(renderer, label, style, Point(pivot.x, pivot.y), 0.0f);
            renderer.PopTransform();
        } else {
            if (at + 3.0 < 0.0) continue;
            const float y = rect.y + std::max(0.0f, (static_cast<float>(across) - textH) * 0.5f - 2.0f);
            textEngine.Draw(renderer, label, style, Point(rect.x + static_cast<float>(at) + 3.0f, y), 0.0f);
        }
    }

    renderer.PopClip();
    renderer.PopTransform();
    renderer.PopOpacity();
}

} // namespace magerie
