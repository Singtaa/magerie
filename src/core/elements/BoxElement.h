#pragma once

#include "elements/Element.h"
#include "Style.h"
#include <algorithm>
#include <string>

namespace magerie {

class IRenderer;
class TextureRegistry;

class BoxElement : public Element {
    Color _backgroundColor = Color::Transparent();
    Color _borderColor = Color::Transparent();
    CornerRadii _cornerRadii;
    float _borderWidth = 0.0f;
    BorderStyle _borderStyle = BorderStyle::Solid;
    // borderWidth in SCREEN px at any zoom, painted just outside the box
    // (#1014): see Render().
    bool _borderScreenSpace = false;

    // Shadow and glow effects
    BoxShadow _boxShadow;
    Glow _glow;
    bool _hasBoxShadow = false;
    bool _hasGlow = false;

    // Gradients
    LinearGradient _linearGradient;
    RadialGradient _radialGradient;
    bool _hasLinearGradient = false;
    bool _hasRadialGradient = false;

    // Blur effects
    float _blurRadius = 0.0f;
    float _backdropBlurRadius = 0.0f;
    bool _backdropBlurFrozen = false;

    // Layer mask (#638). `_maskTextureId` is the JS-visible registry id; the
    // resolved platform texture is looked up per frame at Render() time rather
    // than cached, because the registry owns the lifetime and a JS-side rebuild
    // (a mask that morphs, or a zoom that re-rasters it at a new scale) swaps
    // the texture behind the same id. Non-owning.
    std::string _maskTextureId;
    // Blend mode (#642): a BlendTextures code; 0 = normal. Non-zero forces a
    // compositing layer, the way a mask does.
    int _blendMode = 0;
    TextureRegistry* _maskRegistry = nullptr;

    // Non-owning. Captured during Render() when this BoxElement renders a frozen
    // backdrop, so OnDetach / ~BoxElement can invalidate the renderer's per-element
    // cache entry on unmount. The element-bindings layer keeps elements alive in a
    // map keyed by _nativeId until app shutdown, so the dtor doesn't fire on JSX
    // unmount — OnDetach (called from Element::RemoveChild) is the timely hook.
    // The dtor stays as a safety net for shutdown paths. See #218.
    IRenderer* _frozenBackdropRenderer = nullptr;

    void InvalidateFrozenBackdropIfCached();

public:
    BoxElement() = default;
    ~BoxElement() override;
    ElementKind GetKind() const override { return ElementKind::Box; }
    void OnDetach() override;

    // Background color
    void SetBackgroundColor(const Color& color) { SetPainted(_backgroundColor, color); }
    const Color& GetBackgroundColor() const { return _backgroundColor; }

    // Border
    void SetBorderColor(const Color& color) { SetPainted(_borderColor, color); }
    const Color& GetBorderColor() const { return _borderColor; }

    void SetBorderWidth(float width) { SetPainted(_borderWidth, width); }
    float GetBorderWidth() const { return _borderWidth; }

    void SetBorderStyle(BorderStyle style) { SetPainted(_borderStyle, style); }
    BorderStyle GetBorderStyle() const { return _borderStyle; }

    void SetBorderScreenSpace(bool on) { SetPainted(_borderScreenSpace, on); }
    bool GetBorderScreenSpace() const { return _borderScreenSpace; }

    // Corner radius (uniform)
    void SetCornerRadius(float radius) { SetPainted(_cornerRadii, CornerRadii(radius)); }
    float GetCornerRadius() const { return _cornerRadii.MaxRadius(); }

    // Per-corner radius
    void SetCornerRadii(float tl, float tr, float br, float bl) {
        SetPainted(_cornerRadii, CornerRadii(tl, tr, br, bl));
    }
    void SetCornerRadii(const CornerRadii& radii) { SetPainted(_cornerRadii, radii); }
    const CornerRadii& GetCornerRadii() const { return _cornerRadii; }

    // Box shadow
    void SetBoxShadow(const BoxShadow& shadow) {
        SetPainted(_boxShadow, shadow);
        SetPainted(_hasBoxShadow, true);
    }
    void SetBoxShadow(float offsetX, float offsetY, float blurRadius, float spreadRadius, const Color& color, bool inset = false) {
        SetBoxShadow(BoxShadow(offsetX, offsetY, blurRadius, spreadRadius, color, inset));
    }
    void ClearBoxShadow() { SetPainted(_hasBoxShadow, false); }
    bool HasBoxShadow() const { return _hasBoxShadow; }
    const BoxShadow& GetBoxShadow() const { return _boxShadow; }

    // Glow effect
    void SetGlow(const Glow& glow) {
        SetPainted(_glow, glow);
        SetPainted(_hasGlow, true);
    }
    void SetGlow(float radius, const Color& color) { SetGlow(Glow(radius, color)); }
    void ClearGlow() { SetPainted(_hasGlow, false); }
    bool HasGlow() const { return _hasGlow; }
    const Glow& GetGlow() const { return _glow; }

    // Linear gradient
    void SetLinearGradient(const LinearGradient& gradient) {
        SetPainted(_linearGradient, gradient);
        SetPainted(_hasLinearGradient, true);
        SetPainted(_hasRadialGradient, false);  // Only one gradient type at a time
    }
    void SetLinearGradient(float angle, const Color& start, const Color& end) {
        LinearGradient gradient;
        gradient.angle = angle;
        gradient.SetTwoColor(start, end);
        SetLinearGradient(gradient);
    }
    void ClearLinearGradient() { SetPainted(_hasLinearGradient, false); }
    bool HasLinearGradient() const { return _hasLinearGradient; }
    const LinearGradient& GetLinearGradient() const { return _linearGradient; }

    // Radial gradient
    void SetRadialGradient(const RadialGradient& gradient) {
        SetPainted(_radialGradient, gradient);
        SetPainted(_hasRadialGradient, true);
        SetPainted(_hasLinearGradient, false);  // Only one gradient type at a time
    }
    void SetRadialGradient(float cx, float cy, const Color& center, const Color& edge) {
        RadialGradient gradient;
        gradient.centerX = cx;
        gradient.centerY = cy;
        gradient.SetTwoColor(center, edge);
        SetRadialGradient(gradient);
    }
    void ClearRadialGradient() { SetPainted(_hasRadialGradient, false); }
    bool HasRadialGradient() const { return _hasRadialGradient; }
    const RadialGradient& GetRadialGradient() const { return _radialGradient; }

    void ClearGradient() {
        SetPainted(_hasLinearGradient, false);
        SetPainted(_hasRadialGradient, false);
    }

    // Blur effects
    void SetBlurRadius(float radius) { SetPainted(_blurRadius, std::max(0.0f, radius)); }
    float GetBlurRadius() const { return _blurRadius; }
    void SetBackdropBlurRadius(float radius) { SetPainted(_backdropBlurRadius, std::max(0.0f, radius)); }
    float GetBackdropBlurRadius() const { return _backdropBlurRadius; }
    void SetBackdropBlurFrozen(bool frozen) { SetPainted(_backdropBlurFrozen, frozen); }
    bool GetBackdropBlurFrozen() const { return _backdropBlurFrozen; }

    // Layer mask (#638): an opaque greyscale texture whose LUMINANCE scales the
    // subtree's alpha. Empty id = no mask. See docs/archive/design/ui-layer-masks-design.md.
    void SetMaskTextureId(const std::string& id, TextureRegistry& registry) {
        _maskRegistry = &registry;
        SetPainted(_maskTextureId, id);
    }
    const std::string& GetMaskTextureId() const { return _maskTextureId; }
    void SetBlendMode(int mode) { SetPainted(_blendMode, mode); }
    int GetBlendMode() const { return _blendMode; }
    bool HasMask() const { return !_maskTextureId.empty(); }

    // Get the effective background color
    const Color& GetEffectiveBackgroundColor() const {
        return _backgroundColor;
    }

    void Render(IRenderer& renderer, ITextEngine& textEngine) override;

private:
    // The box and its children, drawn (Render without the retained layer).
    void RenderBox(IRenderer& renderer, ITextEngine& textEngine);
    // retainLayer (#1116): draw the kept picture, or the subtree and keep it.
    void RenderRetained(IRenderer& renderer, ITextEngine& textEngine);
    // A picture holds exactly what this box draws: an opaque box that clips
    // its children and draws nothing outside itself, untransformed.
    bool RetainEligible() const;

public:

    /** Layout rect expanded by shadow/glow/blur bounds. Lets parent compositing
     *  layers include this element's effects in their capture bounds without
     *  dynamic_cast'ing every child. */
    Rect GetEffectBounds() const override {
        Rect bounds = GetLayoutRect();
        float expand = 0.0f;
        if (_hasBoxShadow) {
            const auto& s = _boxShadow;
            expand = s.blurRadius + s.spreadRadius +
                     std::max(std::abs(s.offsetX), std::abs(s.offsetY));
        }
        if (_hasGlow) {
            expand = std::max(expand, _glow.radius);
        }
        if (_blurRadius > 0.0f) {
            expand = std::max(expand, std::ceil(_blurRadius));
        }
        if (expand > 0.0f) {
            bounds.x -= expand;
            bounds.y -= expand;
            bounds.width += expand * 2;
            bounds.height += expand * 2;
        }
        return bounds;
    }
};

} // namespace magerie
