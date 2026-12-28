#include "scripting/bindings/TextGround.h"
#include "animation/AnimationController.h"
#include "elements/BoxElement.h"
#include "elements/Element.h"
#include "elements/GridElement.h"
#include "elements/IconElement.h"
#include "elements/ImageElement.h"
#include "elements/PathElement.h"
#include "elements/SpreadsheetElement.h"
#include "elements/TerminalElement.h"
#include "elements/TextElement.h"
#include <algorithm>
#include <cmath>

namespace magerie {

namespace {

constexpr float kOpaque = 1.0f - 1.0f / 512.0f;

// What the window shows where nothing paints: both renderers clear to it
// (MetalRenderer GetCompositingClearColor, D2DRenderer's frame Clear). Pinned
// against a pixel read in js/tests/contrast-ground.test.tsx.
constexpr float kWindowClear[3] = { 0.1f, 0.1f, 0.18f };

// Premultiplied colour, so layers composite with one formula.
struct Premul {
    float r = 0, g = 0, b = 0, a = 0;
};

Premul ToPremul(const Color& c, float alphaScale) {
    float a = c.a * alphaScale;
    return { c.r * a, c.g * a, c.b * a, a };
}

Premul Over(const Premul& top, const Premul& under) {
    float k = 1.0f - top.a;
    return { top.r + under.r * k, top.g + under.g * k, top.b + under.b * k, top.a + under.a * k };
}

Premul Scale(const Premul& c, float s) {
    return { c.r * s, c.g * s, c.b * s, c.a * s };
}

// One painted fill, as it lands on screen.
struct Fill {
    Rect rect;
    CornerRadii radii;
    Rect clip;                       // the clip in effect when it painted
    Premul color;
    const char* unknown = nullptr;   // a fill the model cannot reduce to one colour
    // Marks, not a fill: earlier text, icons, paths, the grid. Never a ground,
    // but they make what a backdrop blur samples uneven.
    bool markOnly = false;
    // A gradient's stops: every colour it shows is a mix of them.
    std::vector<Premul> stops;
};

// A compositing layer (group opacity, blur, mask, blend). The root is one too.
struct Layer {
    std::vector<Fill> fills;
    float opacity = 1.0f;
    const char* unknown = nullptr;   // an effect over everything inside it
    bool backdropOnly = false;       // the effect touches only what lies beneath
    float backdropRadius = 0.0f;
    const Layer* parent = nullptr;
    size_t parentFillsAtPush = 0;    // what of the parent lay beneath this layer
    Rect window;                     // the root layer's: the outermost clip
};

// One colour an unknown ground could be, taken as given for one resolve.
struct Assume {
    const Fill* fill = nullptr;      // this gradient, as one of its stops
    Premul color;
    const Layer* layer = nullptr;    // this frosted layer's backdrop, read at one spot
    float x = 0.0f, y = 0.0f;
};

// What made a resolve unknown, for the spread below. The last cause wins.
struct Cause {
    const Fill* fill = nullptr;      // an unknown fill
    const Layer* layer = nullptr;    // a frosted layer whose footprint is not one colour
    Rect foot;
};

const char* UnknownOf(const Fill& f, const Assume* a) {
    return a && a->fill == &f ? nullptr : f.unknown;
}

Premul ColorOf(const Fill& f, const Assume* a) {
    return a && a->fill == &f ? a->color : f.color;
}

bool InsideRounded(const Rect& r, const CornerRadii& radii, float px, float py) {
    if (px < r.x || py < r.y || px > r.Right() || py > r.Bottom()) return false;
    float cap = std::min(r.width, r.height) * 0.5f;
    auto corner = [&](float rad, float cx, float cy) {
        rad = std::min(rad, cap);
        if (rad <= 0) return true;
        float ox = cx < r.x + r.width * 0.5f ? cx + rad : cx - rad;
        float oy = cy < r.y + r.height * 0.5f ? cy + rad : cy - rad;
        bool inCornerSquare = std::abs(px - cx) < rad && std::abs(py - cy) < rad;
        if (!inCornerSquare) return true;
        float dx = px - ox, dy = py - oy;
        return dx * dx + dy * dy <= rad * rad + 0.01f;
    };
    return corner(radii.topLeft, r.x, r.y) && corner(radii.topRight, r.Right(), r.y) &&
           corner(radii.bottomRight, r.Right(), r.Bottom()) && corner(radii.bottomLeft, r.x, r.Bottom());
}

// The fill lies under the whole of `t` (a rounded rect is convex, so the four
// corners decide it). A fill under part of the text is not modelled.
bool Covers(const Fill& f, const Rect& t) {
    if (f.markOnly) return false;
    if (t.x < f.clip.x || t.y < f.clip.y || t.Right() > f.clip.Right() || t.Bottom() > f.clip.Bottom()) return false;
    return InsideRounded(f.rect, f.radii, t.x, t.y) && InsideRounded(f.rect, f.radii, t.Right(), t.y) &&
           InsideRounded(f.rect, f.radii, t.x, t.Bottom()) && InsideRounded(f.rect, f.radii, t.Right(), t.Bottom());
}

bool Touches(const Fill& f, const Rect& r) {
    Rect seen = f.rect.Intersection(f.clip);
    return !seen.Intersection(r).IsEmpty();
}

// What the layer's first `count` fills (and the layers beneath) hold under
// `r` is one colour: every fill that touches it covers it whole, down to an
// opaque one or the window's clear colour.
bool FlatUnder(const Layer& layer, size_t count, const Rect& r) {
    for (size_t i = count; i-- > 0;) {
        const Fill& f = layer.fills[i];
        if (!Touches(f, r)) continue;
        if (f.unknown || !Covers(f, r)) return false;
        if (f.color.a >= kOpaque) return true;
    }
    if (layer.unknown) return false;
    if (!layer.parent) return true;
    return FlatUnder(*layer.parent, layer.parentFillsAtPush, r);
}

const Rect& WindowOf(const Layer& layer) {
    const Layer* l = &layer;
    while (l->parent) l = l->parent;
    return l->window;
}

// The layer's first `count` fills composited at `t`, over transparent. Scans
// down from the top to the first opaque cover; nothing under it shows.
Premul Scan(const Layer& layer, size_t count, const Rect& t, const char*& unknown, const Fill*& unknownFill,
            const Assume* assume) {
    size_t bottom = count;
    for (size_t i = count; i-- > 0;) {
        const Fill& f = layer.fills[i];
        if (!Covers(f, t)) continue;
        bottom = i;
        if (UnknownOf(f, assume) || ColorOf(f, assume).a >= kOpaque) break;
    }
    Premul c;
    for (size_t i = bottom; i < count; i++) {
        const Fill& f = layer.fills[i];
        if (!Covers(f, t)) continue;
        if (const char* u = UnknownOf(f, assume)) {
            unknown = u;
            unknownFill = &f;
            c = {};
            continue;
        }
        Premul fc = ColorOf(f, assume);
        if (fc.a >= kOpaque) {
            unknown = nullptr;
            unknownFill = nullptr;
        }
        c = Over(fc, c);
    }
    return c;
}

// The final colour at `t` with `extras` painted on top of the layer's first
// `count` fills, carried out through every enclosing layer.
Premul Resolve(const Layer& layer, size_t count, const Rect& t, const std::vector<Premul>& extras,
               const char*& unknown, const Assume* assume, Cause* cause) {
    const char* below = nullptr;
    const Fill* belowFill = nullptr;
    Premul c = Scan(layer, count, t, below, belowFill, assume);
    for (const Premul& e : extras) {
        c = Over(e, c);
        if (e.a >= kOpaque) below = nullptr;
    }
    if (below) {
        unknown = below;
        if (cause) *cause = { belowFill, nullptr, {} };
    }
    // A backdrop blur blurs only what lies beneath the layer: where the layer
    // itself is opaque it shows none of it, and a blur over one flat colour
    // leaves that colour, if its whole footprint around the text (the text
    // plus the radius, inside the window) is that colour.
    Rect beneath = t;
    if (layer.unknown) {
        bool hidden = layer.backdropOnly && c.a >= kOpaque;
        bool flat = false;
        Rect foot;
        if (!hidden && layer.backdropOnly && layer.parent) {
            if (assume && assume->layer == &layer) {
                // The spread's alternative: the backdrop as it is at one spot.
                flat = true;
                beneath = Rect(assume->x, assume->y, 0.0f, 0.0f);
            } else {
                float r = layer.backdropRadius;
                foot = Rect(t.x - r, t.y - r, t.width + 2 * r, t.height + 2 * r).Intersection(WindowOf(layer));
                flat = !foot.IsEmpty() && FlatUnder(*layer.parent, layer.parentFillsAtPush, foot);
            }
        }
        if (!hidden && !flat) {
            unknown = layer.unknown;
            if (cause) *cause = { nullptr, layer.backdropOnly && !foot.IsEmpty() ? &layer : nullptr, foot };
        }
    }
    if (!layer.parent) {
        if (c.a < kOpaque) c = Over(c, { kWindowClear[0], kWindowClear[1], kWindowClear[2], 1.0f });
        return c;
    }
    Premul out = Scale(c, layer.opacity);
    if (out.a >= kOpaque) return out;
    return Resolve(*layer.parent, layer.parentFillsAtPush, beneath, { out }, unknown, assume, cause);
}

// Every fill under `foot` (the layer's first `count`, then the layers beneath)
// is a plain colour, and their edges are in `xs` / `ys`: the footprint splits
// into cells that each hold one stack of fills. A rounded corner adds the
// edges of its arc's square, so the cells there are small.
bool PlainUnder(const Layer& layer, size_t count, const Rect& foot, std::vector<float>& xs, std::vector<float>& ys) {
    for (size_t i = 0; i < count; i++) {
        const Fill& f = layer.fills[i];
        if (!Touches(f, foot)) continue;
        if (f.markOnly || f.unknown) return false;
        Rect seen = f.rect.Intersection(f.clip);
        xs.insert(xs.end(), { seen.x, seen.Right() });
        ys.insert(ys.end(), { seen.y, seen.Bottom() });
        float cap = std::min(f.rect.width, f.rect.height) * 0.5f;
        float rad = std::min(cap, std::max({ f.radii.topLeft, f.radii.topRight, f.radii.bottomRight, f.radii.bottomLeft }));
        if (rad > 0.0f) {
            xs.insert(xs.end(), { f.rect.x + rad, f.rect.Right() - rad });
            ys.insert(ys.end(), { f.rect.y + rad, f.rect.Bottom() - rad });
        }
    }
    if (layer.unknown) return false;
    if (!layer.parent) return true;
    return PlainUnder(*layer.parent, layer.parentFillsAtPush, foot, xs, ys);
}

// Past this many, a footprint is left unknown rather than resolved cell by cell.
constexpr size_t kMaxAlternatives = 1024;

// The colours an unknown ground is a mix of: a gradient's stops, or each cell
// of a frosted footprint over plain fills. False when the cause is neither.
bool Alternatives(const Cause& cause, std::vector<Assume>& out) {
    if (cause.fill && !cause.fill->stops.empty()) {
        for (const Premul& s : cause.fill->stops) {
            Assume a;
            a.fill = cause.fill;
            a.color = s;
            out.push_back(a);
        }
        return true;
    }
    if (!cause.layer || !cause.layer->parent) return false;
    const Rect& foot = cause.foot;
    std::vector<float> xs { foot.x, foot.Right() }, ys { foot.y, foot.Bottom() };
    if (!PlainUnder(*cause.layer->parent, cause.layer->parentFillsAtPush, foot, xs, ys)) return false;
    auto edges = [](std::vector<float>& v, float lo, float hi) {
        for (float& e : v) e = std::clamp(e, lo, hi);
        std::sort(v.begin(), v.end());
        v.erase(std::unique(v.begin(), v.end()), v.end());
    };
    edges(xs, foot.x, foot.Right());
    edges(ys, foot.y, foot.Bottom());
    if ((xs.size() - 1) * (ys.size() - 1) > kMaxAlternatives) return false;
    for (size_t i = 0; i + 1 < xs.size(); i++) {
        for (size_t j = 0; j + 1 < ys.size(); j++) {
            Assume a;
            a.layer = cause.layer;
            a.x = (xs[i] + xs[i + 1]) * 0.5f;
            a.y = (ys[j] + ys[j + 1]) * 0.5f;
            out.push_back(a);
        }
    }
    return !out.empty();
}

float Luma(const Color& c) {
    auto lin = [](float v) { return v <= 0.04045f ? v / 12.92f : std::pow((v + 0.055f) / 1.055f, 2.4f); };
    return 0.2126f * lin(c.r) + 0.7152f * lin(c.g) + 0.0722f * lin(c.b);
}

Color Unpremul(const Premul& c) {
    if (c.a <= 0) return Color(0, 0, 0, 1);
    return Color(c.r / c.a, c.g / c.a, c.b / c.a, 1.0f);
}

// Light text over a ground that is not one colour (#922 H8): a gradient, or
// frosted glass whose footprint spans several fills. The ground is a mix of
// the alternatives (a gradient interpolates its stops, a blur averages the
// fills it spans) and every layer above composites it affinely, so: the
// ground's luminance, convex in the mix (the sRGB decode is convex), is at
// most the lightest alternative's; and each ink channel, affine in it, is at
// least its lowest over the alternatives. The text is known when that lowest
// ink is lighter than every alternative ground, and is judged against the
// lightest one. Anything else (dark text, text between the alternatives, a
// second unknown) stays unknown.
bool Spread(const Layer& layer, size_t count, const Rect& t, const std::vector<Premul>& under,
            const std::vector<Premul>& withInk, const Cause& cause, Color& inkOut, Color& groundOut) {
    std::vector<Assume> alternatives;
    if (!Alternatives(cause, alternatives)) return false;
    Color lowInk(1.0f, 1.0f, 1.0f, 1.0f);
    Color lightest(0.0f, 0.0f, 0.0f, 1.0f);
    float lightestLuma = -1.0f;
    for (const Assume& a : alternatives) {
        const char* unknown = nullptr;
        Color ground = Unpremul(Resolve(layer, count, t, under, unknown, &a, nullptr));
        Color ink = Unpremul(Resolve(layer, count, t, withInk, unknown, &a, nullptr));
        if (unknown) return false;
        lowInk = Color(std::min(lowInk.r, ink.r), std::min(lowInk.g, ink.g), std::min(lowInk.b, ink.b), 1.0f);
        float l = Luma(ground);
        if (l > lightestLuma) {
            lightestLuma = l;
            lightest = ground;
        }
    }
    if (Luma(lowInk) <= lightestLuma) return false;
    inkOut = lowInk;
    groundOut = lightest;
    return true;
}

struct Walker {
    std::unordered_map<const Element*, TextGround> out;
    const AnimationController* animations = nullptr;

    // A property's value once its animation, if one runs, lands.
    float Settled(const Element* e, AnimatableProperty property, float now) const {
        float target = now;
        if (animations && animations->TargetValue(e, property, target)) return target;
        return now;
    }

    Color SettledBackground(const BoxElement* box) const {
        Color c = box->GetEffectiveBackgroundColor();
        return { Settled(box, AnimatableProperty::BackgroundColorR, c.r),
                 Settled(box, AnimatableProperty::BackgroundColorG, c.g),
                 Settled(box, AnimatableProperty::BackgroundColorB, c.b),
                 Settled(box, AnimatableProperty::BackgroundColorA, c.a) };
    }

    void Visit(Element* e, Layer& layer, const Rect& clip, bool rotated, bool inactive) {
        if (!e || e->IsHidden()) return;
        float opacity = std::clamp(Settled(e, AnimatableProperty::Opacity, e->GetOpacity()), 0.0f, 1.0f);
        bool turned = rotated || e->GetEffectiveTransform().rotation != 0.0f;
        bool off = inactive || e->IsInactive();
        Rect rect = e->GetScreenRect();

        if (auto* text = dynamic_cast<TextElement*>(e)) {
            VisitText(*text, layer, clip, rect, opacity, off);
            Mark(layer, rect, clip);
            return;
        }
        if (dynamic_cast<ImageElement*>(e) || dynamic_cast<TerminalElement*>(e) || dynamic_cast<SpreadsheetElement*>(e)) {
            const char* what = dynamic_cast<ImageElement*>(e) ? "image" : dynamic_cast<TerminalElement*>(e) ? "terminal" : "spreadsheet";
            layer.fills.push_back({ rect, CornerRadii(), clip, {}, what });
            return;
        }
        if (dynamic_cast<IconElement*>(e) || dynamic_cast<PathElement*>(e) || dynamic_cast<GridElement*>(e)) {
            Mark(layer, rect, clip);
        }

        auto* box = dynamic_cast<BoxElement*>(e);
        bool hasChildren = !e->GetChildren().empty();
        Layer own;
        Layer* into = &layer;
        float fillAlpha = opacity;
        if (box) {
            const char* effect = box->GetBlurRadius() > 0.0f ? "blur"
                : box->GetBackdropBlurRadius() > 0.0f ? "backdrop blur"
                : box->HasMask() ? "mask"
                : box->GetBlendMode() != 0 ? "blend mode" : nullptr;
            // BoxElement::Render's needsCompositing, minus the mask texture
            // lookup: a mask id names a layer either way.
            if ((opacity < 1.0f && hasChildren) || effect) {
                own.opacity = opacity;
                own.unknown = effect;
                own.backdropOnly = box->GetBlurRadius() <= 0.0f && box->GetBackdropBlurRadius() > 0.0f &&
                                   !box->HasMask() && box->GetBlendMode() == 0;
                own.backdropRadius = box->GetBackdropBlurRadius();
                own.parent = &layer;
                own.parentFillsAtPush = layer.fills.size();
                into = &own;
                fillAlpha = 1.0f;
            }
            // A faded group still visits its children: their text comes back
            // invisible, not missing.
            if (opacity <= 0.0f) {
                // paints nothing of its own
            } else if (box->HasLinearGradient() || box->HasRadialGradient()) {
                // Turned, its stops say nothing of what covers the text.
                Fill gradient { rect, box->GetCornerRadii(), clip, {}, "gradient" };
                bool linear = box->HasLinearGradient();
                const GradientStop* stops = linear ? box->GetLinearGradient().stops : box->GetRadialGradient().stops;
                int stopCount = linear ? box->GetLinearGradient().stopCount : box->GetRadialGradient().stopCount;
                for (int i = 0; i < stopCount && !turned; i++) gradient.stops.push_back(ToPremul(stops[i].color, fillAlpha));
                into->fills.push_back(std::move(gradient));
            } else {
                Color bg = SettledBackground(box);
                if (bg.a > 0.0f) {
                    into->fills.push_back({ rect, box->GetCornerRadii(), clip, ToPremul(bg, fillAlpha),
                                            turned ? "rotation" : nullptr });
                }
            }
        }
        // Element::Render applies no opacity to a plain element's children.

        Rect childClip = clip;
        if (!e->IsOverflowVisible()) {
            Rect inner = rect;
            if (box && box->GetBorderWidth() > 0.0f) {
                float bw = box->GetBorderWidth();
                inner = Rect(rect.x + bw, rect.y + bw, rect.width - 2 * bw, rect.height - 2 * bw);
            }
            childClip = clip.Intersection(inner);
        }
        for (auto& child : e->GetPaintOrderedChildren()) {
            Visit(child.get(), *into, childClip, turned, off);
        }
    }

    static void Mark(Layer& layer, const Rect& rect, const Rect& clip) {
        if (rect.IsEmpty()) return;
        Fill mark { rect, CornerRadii(), clip, {}, nullptr };
        mark.markOnly = true;
        layer.fills.push_back(mark);
    }

    void VisitText(TextElement& text, Layer& layer, const Rect& clip, const Rect& rect, float opacity, bool inactive) {
        TextGround& g = out[&text];
        g.inactive = inactive;
        Rect seen = rect.Intersection(clip);
        if (opacity <= 0.0f || seen.width <= 0.0f || seen.height <= 0.0f || ZeroOpacityAbove(layer)) {
            g.invisible = true;
            return;
        }
        struct Pair { Color ink; bool hasBg; Color bg; };
        std::vector<Pair> pairs;
        const auto& segments = text.GetSegments();
        if (segments.empty()) {
            pairs.push_back({ text.GetTextColor(), false, Color::Transparent() });
        } else {
            for (const auto& s : segments) {
                if (s.text.find_first_not_of(" \t\r\n") == std::string::npos) continue;
                Pair p { s.color, s.hasBackgroundColor, s.backgroundColor };
                bool seenPair = std::any_of(pairs.begin(), pairs.end(), [&](const Pair& q) {
                    return q.ink == p.ink && q.hasBg == p.hasBg && (!p.hasBg || q.bg == p.bg);
                });
                if (!seenPair) pairs.push_back(p);
            }
        }
        for (const Pair& p : pairs) {
            std::vector<Premul> under;
            if (p.hasBg && p.bg.a > 0.0f) under.push_back(ToPremul(p.bg, opacity));
            const char* unknown = nullptr;
            Cause cause;
            Color ground = Unpremul(Resolve(layer, layer.fills.size(), seen, under, unknown, nullptr, &cause));
            std::vector<Premul> withInk = under;
            withInk.push_back(ToPremul(p.ink, opacity));
            Color ink = Unpremul(Resolve(layer, layer.fills.size(), seen, withInk, unknown, nullptr, nullptr));
            if (unknown && Spread(layer, layer.fills.size(), seen, under, withInk, cause, ink, ground)) unknown = nullptr;
            g.runs.push_back({ ink, ground, unknown });
        }
    }

    static bool ZeroOpacityAbove(const Layer& layer) {
        for (const Layer* l = &layer; l; l = l->parent) {
            if (l->opacity <= 0.0f) return true;
        }
        return false;
    }
};

}  // namespace

std::unordered_map<const Element*, TextGround> ComputeTextGrounds(Element* root, const AnimationController* animations) {
    Walker w;
    w.animations = animations;
    if (!root) return std::move(w.out);
    Layer base;
    // The window is the outermost clip: a text box reaching past its edge is
    // judged on the part that shows.
    base.window = root->GetScreenRect();
    w.Visit(root, base, base.window, false, false);
    return std::move(w.out);
}

}  // namespace magerie
