#include "elements/IconElement.h"
#include "renderer/RenderProfile.h"
#include "icon/IconRegistry.h"
#include "renderer/IRenderer.h"
#include <variant>

namespace magerie {

thread_local PathTessellator IconElement::s_tessellator;

IconElement::IconElement() : Element() {
    // Set default size
    SetWidth(_size);
    SetHeight(_size);
}

void IconElement::SetName(const std::string& name) {
    if (_iconName != name) {
        _iconName = name;
        InvalidateTessellation();
    }
}

void IconElement::SetColor(const Color& color) {
    if (_color != color) {
        _color = color;
        InvalidateTessellation();
    }
}

void IconElement::SetSize(float size) {
    if (_size != size) {
        _size = size;
        SetWidth(size);
        SetHeight(size);
        InvalidateTessellation();
    }
}

void IconElement::SetAccessibilityLabel(const std::string& label) {
    _accessibilityLabel = label;
}

void IconElement::SetShadow(float offsetX, float offsetY, const Color& color) {
    if (_shadowEnabled && _shadowOffsetX == offsetX &&
        _shadowOffsetY == offsetY && _shadowColor == color) return;
    _shadowEnabled = true;
    _shadowOffsetX = offsetX;
    _shadowOffsetY = offsetY;
    _shadowColor = color;
    MarkRenderDirty();
}

void IconElement::ClearShadow() {
    if (!_shadowEnabled) return;
    _shadowEnabled = false;
    _shadowOffsetX = 0.0f;
    _shadowOffsetY = 0.0f;
    _shadowColor = Color(0.0f, 0.0f, 0.0f, 1.0f);
    MarkRenderDirty();
}

// Every setter that changes the glyph or its paint lands here (#760).
void IconElement::InvalidateTessellation() {
    _tessellationValid = false;
    _iconData = nullptr;
    _tessellatedPaths.clear();
    MarkRenderDirty();
}

void IconElement::UpdateLayout() {
    SetWidth(_size);
    SetHeight(_size);
}

// Helper to transform a path command
static PathCommand TransformCommand(const PathCommand& cmd, float scale, float offsetX, float offsetY) {
    return std::visit([scale, offsetX, offsetY](auto&& c) -> PathCommand {
        using T = std::decay_t<decltype(c)>;

        if constexpr (std::is_same_v<T, MoveToCmd>) {
            return MoveToCmd((c.x - offsetX) * scale, (c.y - offsetY) * scale);
        } else if constexpr (std::is_same_v<T, LineToCmd>) {
            return LineToCmd((c.x - offsetX) * scale, (c.y - offsetY) * scale);
        } else if constexpr (std::is_same_v<T, QuadToCmd>) {
            return QuadToCmd(
                (c.cpx - offsetX) * scale, (c.cpy - offsetY) * scale,
                (c.x - offsetX) * scale, (c.y - offsetY) * scale
            );
        } else if constexpr (std::is_same_v<T, CubicToCmd>) {
            return CubicToCmd(
                (c.cp1x - offsetX) * scale, (c.cp1y - offsetY) * scale,
                (c.cp2x - offsetX) * scale, (c.cp2y - offsetY) * scale,
                (c.x - offsetX) * scale, (c.y - offsetY) * scale
            );
        } else if constexpr (std::is_same_v<T, ArcToCmd>) {
            return ArcToCmd(
                c.rx * scale, c.ry * scale,
                c.rotation, c.largeArc, c.sweep,
                (c.x - offsetX) * scale, (c.y - offsetY) * scale
            );
        } else if constexpr (std::is_same_v<T, CloseCmd>) {
            return CloseCmd();
        }
    }, cmd);
}

void IconElement::EnsureTessellated(float devicePixelRatio) const {
    // Display scale = accumulated world transform * device pixel ratio, i.e.
    // the full logical->physical scale. The tessellator sizes its AA fringe as
    // a fraction of this, so feeding the true physical scale keeps the fringe a
    // constant screen-pixel width on every display. The world transform is
    // logical-only on all platforms (the renderer applies DPR separately at
    // draw time), so omitting devicePixelRatio under-anti-aliased small icons
    // on 1x/standard-DPI displays while looking fine on 2x/retina.
    Mat3 world = GetWorldTransform();
    float sx = std::sqrt(world.m[0] * world.m[0] + world.m[1] * world.m[1]);
    float sy = std::sqrt(world.m[3] * world.m[3] + world.m[4] * world.m[4]);
    float displayScale = std::max(sx, sy) * std::max(devicePixelRatio, 1.0f);

    // Re-tessellate if scale changed significantly (handles parent transform changes)
    if (_tessellationValid && std::abs(displayScale - _cachedDisplayScale) < 0.01f) {
        return;
    }

    _tessellatedPaths.clear();

    // Look up icon data
    _iconData = IconRegistry::Instance().Get(_iconName);
    if (!_iconData || _iconData->paths.empty()) {
        _tessellationValid = true;
        _cachedDisplayScale = displayScale;
        return;
    }

    // Calculate scale from viewBox to element size
    float scaleX = _size / _iconData->viewBoxWidth;
    float scaleY = _size / _iconData->viewBoxHeight;
    float scale = std::min(scaleX, scaleY);

    // Tessellate each path in the icon
    for (const auto& iconPath : _iconData->paths) {
        TessellatedIconPath tessPath;

        // Transform path commands
        PathData scaledPath;
        for (const auto& cmd : iconPath.pathData.GetCommands()) {
            PathCommand scaledCmd = TransformCommand(cmd, scale, _iconData->viewBoxX, _iconData->viewBoxY);

            // Use the fluent interface to add the transformed command
            std::visit([&scaledPath](auto&& c) {
                using T = std::decay_t<decltype(c)>;

                if constexpr (std::is_same_v<T, MoveToCmd>) {
                    scaledPath.MoveTo(c.x, c.y);
                } else if constexpr (std::is_same_v<T, LineToCmd>) {
                    scaledPath.LineTo(c.x, c.y);
                } else if constexpr (std::is_same_v<T, QuadToCmd>) {
                    scaledPath.QuadTo(c.cpx, c.cpy, c.x, c.y);
                } else if constexpr (std::is_same_v<T, CubicToCmd>) {
                    scaledPath.CubicTo(c.cp1x, c.cp1y, c.cp2x, c.cp2y, c.x, c.y);
                } else if constexpr (std::is_same_v<T, ArcToCmd>) {
                    scaledPath.ArcTo(c.rx, c.ry, c.rotation, c.largeArc, c.sweep, c.x, c.y);
                } else if constexpr (std::is_same_v<T, CloseCmd>) {
                    scaledPath.Close();
                }
            }, scaledCmd);
        }

        // Set up style for tessellation
        PathStyle style;
        style.fill.color = iconPath.fillIsCurrentColor ? _color : iconPath.fill;
        style.fill.rule = iconPath.fillRule;
        style.stroke.color = iconPath.strokeIsCurrentColor ? _color : iconPath.stroke;
        style.stroke.width = iconPath.strokeWidth * scale;
        style.stroke.cap = iconPath.strokeCap;
        style.stroke.join = iconPath.strokeJoin;

        // Tessellate with proper display scale for AA fringe accuracy
        tessPath.tessellated = s_tessellator.Tessellate(scaledPath, style, displayScale);
        tessPath.fill = style.fill.color;
        tessPath.stroke = style.stroke.color;
        tessPath.strokeWidth = style.stroke.width;

        _tessellatedPaths.push_back(std::move(tessPath));
    }

    _tessellationValid = true;
    _cachedDisplayScale = displayScale;
}

bool IconElement::ContainsPoint(float x, float y) const {
    // Inverse-transform screen point to local space, then bounds check
    Mat3 worldMatrix = GetWorldTransform();
    Point localPt = worldMatrix.Inverse().Transform(Point(x, y));
    const Rect& rect = GetLayoutRect();

    return localPt.x >= rect.x && localPt.x < rect.x + rect.width &&
           localPt.y >= rect.y && localPt.y < rect.y + rect.height;
}

void IconElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Icon);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing
    if (_iconName.empty()) {
        return;
    }

    EnsureTessellated(renderer.GetDevicePixelRatio());

    if (_tessellatedPaths.empty()) {
        return;
    }

    renderer.PushOpacity(_opacity);

    const Rect& rect = GetLayoutRect();
    renderer.PushTransform(_transform, rect);

    // Center icon content within element bounds for non-square viewBoxes
    float scaleX = _size / _iconData->viewBoxWidth;
    float scaleY = _size / _iconData->viewBoxHeight;
    float scale = std::min(scaleX, scaleY);
    float scaledWidth = _iconData->viewBoxWidth * scale;
    float scaledHeight = _iconData->viewBoxHeight * scale;
    float offsetX = rect.x + (_size - scaledWidth) * 0.5f;
    float offsetY = rect.y + (_size - scaledHeight) * 0.5f;

    // Render shadow pass (before main icon so it renders behind)
    if (_shadowEnabled) {
        float shadowOX = offsetX + _shadowOffsetX;
        float shadowOY = offsetY + _shadowOffsetY;

        for (const auto& tessPath : _tessellatedPaths) {
            if (tessPath.fill.a > 0 && !tessPath.tessellated.fillVertices.empty()) {
                std::vector<float> vertices;
                std::vector<float> alphas;
                vertices.reserve(tessPath.tessellated.fillVertices.size() * 2);
                alphas.reserve(tessPath.tessellated.fillVertices.size());

                for (const auto& v : tessPath.tessellated.fillVertices) {
                    vertices.push_back(v.x);
                    vertices.push_back(v.y);
                    alphas.push_back(v.alpha);
                }

                renderer.DrawTrianglesWithAlpha(vertices.data(), alphas.data(),
                                                tessPath.tessellated.fillVertices.size(),
                                                tessPath.tessellated.fillIndices.data(),
                                                tessPath.tessellated.fillIndices.size(),
                                                _shadowColor, shadowOX, shadowOY);
            }

            if (tessPath.stroke.a > 0 && tessPath.strokeWidth > 0 &&
                !tessPath.tessellated.strokeVertices.empty()) {
                std::vector<float> vertices;
                std::vector<float> alphas;
                vertices.reserve(tessPath.tessellated.strokeVertices.size() * 2);
                alphas.reserve(tessPath.tessellated.strokeVertices.size());

                for (const auto& v : tessPath.tessellated.strokeVertices) {
                    vertices.push_back(v.x);
                    vertices.push_back(v.y);
                    alphas.push_back(v.alpha);
                }

                renderer.DrawTrianglesWithAlpha(vertices.data(), alphas.data(),
                                                tessPath.tessellated.strokeVertices.size(),
                                                tessPath.tessellated.strokeIndices.data(),
                                                tessPath.tessellated.strokeIndices.size(),
                                                _shadowColor, shadowOX, shadowOY);
            }
        }
    }

    // Render each tessellated path
    for (const auto& tessPath : _tessellatedPaths) {
        // Draw fill triangles first
        if (tessPath.fill.a > 0 && !tessPath.tessellated.fillVertices.empty()) {
            std::vector<float> vertices;
            std::vector<float> alphas;
            vertices.reserve(tessPath.tessellated.fillVertices.size() * 2);
            alphas.reserve(tessPath.tessellated.fillVertices.size());

            for (const auto& v : tessPath.tessellated.fillVertices) {
                vertices.push_back(v.x);
                vertices.push_back(v.y);
                alphas.push_back(v.alpha);
            }

            renderer.DrawTrianglesWithAlpha(vertices.data(), alphas.data(),
                                            tessPath.tessellated.fillVertices.size(),
                                            tessPath.tessellated.fillIndices.data(),
                                            tessPath.tessellated.fillIndices.size(),
                                            tessPath.fill, offsetX, offsetY);
        }

        // Draw stroke triangles on top
        if (tessPath.stroke.a > 0 && tessPath.strokeWidth > 0 &&
            !tessPath.tessellated.strokeVertices.empty()) {
            std::vector<float> vertices;
            std::vector<float> alphas;
            vertices.reserve(tessPath.tessellated.strokeVertices.size() * 2);
            alphas.reserve(tessPath.tessellated.strokeVertices.size());

            for (const auto& v : tessPath.tessellated.strokeVertices) {
                vertices.push_back(v.x);
                vertices.push_back(v.y);
                alphas.push_back(v.alpha);
            }

            renderer.DrawTrianglesWithAlpha(vertices.data(), alphas.data(),
                                            tessPath.tessellated.strokeVertices.size(),
                                            tessPath.tessellated.strokeIndices.data(),
                                            tessPath.tessellated.strokeIndices.size(),
                                            tessPath.stroke, offsetX, offsetY);
        }
    }

    // Render children
    for (auto& child : GetPaintOrderedChildren()) {
        child->Render(renderer, textEngine);
    }

    renderer.PopTransform();
    renderer.PopOpacity();
}

} // namespace magerie
