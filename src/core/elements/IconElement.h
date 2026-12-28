#pragma once

#include "elements/Element.h"
#include "icon/IconTypes.h"
#include "path/PathTessellator.h"
#include <memory>

namespace magerie {

class IconElement : public Element {
public:
    IconElement();
    ~IconElement() override = default;
    ElementKind GetKind() const override { return ElementKind::Icon; }

    // Icon name from registry
    void SetName(const std::string& name);
    const std::string& GetName() const { return _iconName; }

    // Color override (replaces currentColor in icon)
    void SetColor(const Color& color);
    const Color& GetColor() const { return _color; }

    // Size (width and height are the same for square icons)
    void SetSize(float size);
    float GetSize() const { return _size; }

    // Accessibility label (for future screen reader integration)
    void SetAccessibilityLabel(const std::string& label);
    const std::string& GetAccessibilityLabel() const { return _accessibilityLabel; }

    // Shadow
    void SetShadow(float offsetX, float offsetY, const Color& color);
    void ClearShadow();
    bool HasShadow() const { return _shadowEnabled; }

    // Override: Render the icon
    void Render(IRenderer& renderer, ITextEngine& textEngine) override;

    // Override: Check if point is inside icon bounds
    bool ContainsPoint(float x, float y) const override;

private:
    void InvalidateTessellation();
    void EnsureTessellated(float devicePixelRatio) const;
    void UpdateLayout();

    std::string _iconName;
    Color _color = Color::White();
    float _size = 24.0f;
    std::string _accessibilityLabel;

    // Shadow
    bool _shadowEnabled = false;
    float _shadowOffsetX = 0.0f;
    float _shadowOffsetY = 0.0f;
    Color _shadowColor = Color(0.0f, 0.0f, 0.0f, 1.0f);

    // Cached tessellation data
    mutable bool _tessellationValid = false;
    mutable float _cachedDisplayScale = 0.0f;
    mutable std::shared_ptr<const IconData> _iconData;

    struct TessellatedIconPath {
        TessellatedPath tessellated;
        Color fill;
        Color stroke;
        float strokeWidth;
    };
    mutable std::vector<TessellatedIconPath> _tessellatedPaths;

    // Per-thread tessellator (avoids data race on mutable _activeTolerance)
    static thread_local PathTessellator s_tessellator;
};

} // namespace magerie
