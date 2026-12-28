#include "elements/BoxElement.h"
#include "renderer/RenderProfile.h"
#include "renderer/IRenderer.h"
#include "renderer/TextureRegistry.h"
#include "animation/AnimatedValueRegistry.h"
#include <algorithm>

namespace magerie {

// Cull bounds of the enclosing viewportCull container, in absolute layout
// coordinates, valid only for the duration of that container's child loop.
// Lets zero-size pass-through wrappers (inheritViewportCull) keep per-child
// culling for THEIR children. Single-threaded rendering contract — same as
// Element::s_viewportWidth.
namespace {
struct InheritedCullRect {
    bool valid = false;
    float left = 0, top = 0, right = 0, bottom = 0;
};
InheritedCullRect s_inheritedCull;
}

void BoxElement::InvalidateFrozenBackdropIfCached() {
    if (_frozenBackdropRenderer) {
        _frozenBackdropRenderer->InvalidateFrozenBackdrop(this);
        _frozenBackdropRenderer = nullptr;
    }
}

void BoxElement::OnDetach() {
    InvalidateFrozenBackdropIfCached();
    Element::OnDetach();
}

BoxElement::~BoxElement() {
    // Safety net for shutdown paths that bypass OnDetach.
    InvalidateFrozenBackdropIfCached();
}

void BoxElement::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Box);
    if (_hidden) return;  // React Offscreen/Suspense: hidden subtree paints nothing
    if (_retainLayer && !s_retainBypass) {
        RenderRetained(renderer, textEngine);
        return;
    }
    RenderBox(renderer, textEngine);
}

bool BoxElement::RetainEligible() const {
    if (!_clipChildren || _cornerRadii.HasRadius()) return false;
    if (_opacity < 1.0f || _blurRadius > 0.0f || _backdropBlurRadius > 0.0f || !_maskTextureId.empty()
        || _blendMode != 0) {
        return false;
    }
    if (_hasBoxShadow || _hasGlow || _hasLinearGradient || _hasRadialGradient) return false;
    if (_borderScreenSpace && _borderWidth > 0.0f) return false;  // paints outside the box
    if (GetEffectiveBackgroundColor().a < 1.0f) return false;     // the picture would hold what is under it
    if (HasSharedTransform() || !GetEffectiveTransform().IsIdentity()) return false;
    return true;
}

// Dirty: a mark reached this box (a change under it, a paint change no
// element names, a move): draw it. Settling: no mark since the last frame:
// draw it, and keep what it drew unless the draw itself marked. Snapshot:
// draw the picture. A busy subtree never pays for a picture it would not
// reuse; a quiet one pays one draw plus one copy, then a quad per frame.
void BoxElement::RenderRetained(IRenderer& renderer, ITextEngine& textEngine) {
    const Rect& rect = GetLayoutRect();
    const uint64_t epoch = PaintEpoch();
    const bool marked = _retainMarked || _retainEpoch != epoch || !(rect == _retainRect) || !RetainEligible();
    _retainMarked = false;
    _retainEpoch = epoch;
    _retainRect = rect;
    if (marked) {
        _retainState = RetainState::Dirty;
        s_retainStats.marks++;
    }
    if (_retainState == RetainState::Snapshot) {
        if (renderer.DrawRetainedLayer(_retainKey, rect)) {
            s_retainStats.snapshotDraws++;
            return;
        }
        // The picture is gone (released, resized, clipped differently): keep it again.
        _retainState = RetainState::Settling;
    }
    RenderBox(renderer, textEngine);
    s_retainStats.fullDraws++;
    if (_retainState == RetainState::Dirty && !s_retainEager) {
        _retainState = RetainState::Settling;
        return;
    }
    if (_retainMarked || PaintEpoch() != epoch) return;  // the draw marked: the next frame is Dirty
    if (renderer.CaptureRetainedLayer(_retainKey, rect)) {
        _retainState = RetainState::Snapshot;
        s_retainStats.captures++;
    }
}

void BoxElement::RenderBox(IRenderer& renderer, ITextEngine& textEngine) {

    // Use compositing layer when:
    // - opacity < 1 and element has children (group opacity)
    // - blur or backdrop blur is applied (needs offscreen rendering)
    // Layer mask (#638): resolve the registry texture EVERY frame, not at set
    // time. The registry owns the lifetime and a JS-side rebuild swaps the
    // texture behind the same id - a mask that morphs per tick, or a zoom that
    // re-rasters it at a new device scale, both do exactly that. Same rule as
    // ImageElement's per-frame re-validation.
    void* maskTexture = nullptr;
    if (!_maskTextureId.empty() && _maskRegistry) {
        maskTexture = _maskRegistry->GetTexture(_maskTextureId);
    }

    bool needsCompositing = (_opacity < 1.0f && !_children.empty()) ||
                            _blurRadius > 0.0f || _backdropBlurRadius > 0.0f ||
                            maskTexture != nullptr ||
                            _blendMode != 0;   // #642: blending needs the backdrop

    if (needsCompositing) {
        // Compute bounds expanded for shadow/glow effects on this element
        Rect effectBounds = GetLayoutRect();
        if (_hasBoxShadow) {
            float expand = _boxShadow.blurRadius + _boxShadow.spreadRadius +
                           std::max(std::abs(_boxShadow.offsetX), std::abs(_boxShadow.offsetY));
            effectBounds.x -= expand;
            effectBounds.y -= expand;
            effectBounds.width += expand * 2;
            effectBounds.height += expand * 2;
        }
        if (_hasGlow) {
            float expand = _glow.radius;
            effectBounds.x -= expand;
            effectBounds.y -= expand;
            effectBounds.width += expand * 2;
            effectBounds.height += expand * 2;
        }
        if (_blurRadius > 0.0f) {
            float expand = std::ceil(_blurRadius);
            effectBounds.x -= expand;
            effectBounds.y -= expand;
            effectBounds.width += expand * 2;
            effectBounds.height += expand * 2;
        }
        // A MASKED layer's bounds are its layout rect, exactly (#638). The mask
        // coverage is supplied in that rect's space, and the renderer maps it
        // across the layer's bounds - so any expansion here would stretch the
        // mask off its geometry. Content that would have spilled into the
        // expansion is outside the mask's coverage anyway.
        if (maskTexture) {
            effectBounds = GetLayoutRect();
        }
        // Expand bounds to include children's visual effects via the virtual
        // GetEffectBounds — no per-child dynamic_cast needed. Non-box children
        // default to their layout rect, which is a no-op union.
        for (const auto& child : _children) {
            if (maskTexture) break;
            Rect childBounds = child->GetEffectBounds();
            if (childBounds.width <= 0 || childBounds.height <= 0) continue;
            float minX = std::min(effectBounds.x, childBounds.x);
            float minY = std::min(effectBounds.y, childBounds.y);
            float maxX = std::max(effectBounds.x + effectBounds.width,
                                  childBounds.x + childBounds.width);
            float maxY = std::max(effectBounds.y + effectBounds.height,
                                  childBounds.y + childBounds.height);
            effectBounds.x = minX;
            effectBounds.y = minY;
            effectBounds.width = maxX - minX;
            effectBounds.height = maxY - minY;
        }
        IRenderer::CompositingLayerSpec layer;
        layer.opacity = _opacity;
        layer.bounds = effectBounds;
        layer.blurRadius = _blurRadius;
        layer.backdropBlurRadius = _backdropBlurRadius;
        layer.elementRect = GetLayoutRect();
        layer.cornerRadii = _cornerRadii;
        layer.backdropBlurFrozen = _backdropBlurFrozen;
        layer.cacheKey = _backdropBlurFrozen ? this : nullptr;
        layer.maskTexture = maskTexture;
        layer.blendMode = _blendMode;
        renderer.PushCompositingLayer(layer);
        if (_backdropBlurFrozen) {
            _frozenBackdropRenderer = &renderer;
        }
    } else {
        renderer.PushOpacity(_opacity);
    }

    const Rect& rect = GetLayoutRect();

    // Push transform for this element (pass full rect for transform origin)
    // Use GetEffectiveTransform() to include SharedValue overrides
    renderer.PushTransform(GetEffectiveTransform(), rect);

    // Draw shadow/glow effects first (behind main element)
    // Shadow/glow use max radius (blur makes per-corner differences negligible)
    float maxRadius = _cornerRadii.MaxRadius();
    if (_hasBoxShadow && !_boxShadow.inset) {
        renderer.FillRoundedRectShadow(rect, maxRadius, _boxShadow);
    }
    if (_hasGlow) {
        renderer.FillRoundedRectGlow(rect, maxRadius, _glow);
    }

    // Draw background - gradient takes precedence over solid color
    if (_hasLinearGradient) {
        renderer.FillRoundedRectLinearGradient(rect, _cornerRadii, _linearGradient);
    } else if (_hasRadialGradient) {
        renderer.FillRoundedRectRadialGradient(rect, _cornerRadii, _radialGradient);
    } else {
        Color bgColor = GetEffectiveBackgroundColor();
        if (bgColor.a > 0) {
            if (_cornerRadii.HasRadius()) {
                renderer.FillRoundedRect(rect, _cornerRadii, bgColor);
            } else {
                renderer.FillRect(rect, bgColor);
            }
        }
    }

    // Draw inset shadow after background, before border
    if (_hasBoxShadow && _boxShadow.inset) {
        renderer.FillRoundedRectShadow(rect, maxRadius, _boxShadow);
    }

    // Draw border if visible
    if (_borderWidth > 0 && _borderColor.a > 0) {
        // The renderer strokes INSIDE the rect it is given. A screen-space
        // border (#1014) is borderWidth screen px at any zoom and paints just
        // OUTSIDE the box, so the outline of content that scales with the board
        // (a Frame's) stays a hairline and never covers that content. The width
        // comes from the world transform each frame, as GridElement's lines do,
        // so a pinch needs no React render; under a non-uniform scale it is the
        // mean of the two axes.
        float bw = _borderWidth;
        Rect borderRect = rect;
        CornerRadii borderRadii = _cornerRadii;
        if (_borderScreenSpace) {
            Mat3 world = GetWorldTransform();
            float det = std::abs(world.m[0] * world.m[4] - world.m[1] * world.m[3]);
            float scale = std::sqrt(det);
            if (scale > 1e-6f) bw = _borderWidth / scale;
            borderRect = Rect(rect.x - bw, rect.y - bw, rect.width + 2.0f * bw, rect.height + 2.0f * bw);
            auto grow = [bw](float r) { return r > 0.0f ? r + bw : 0.0f; };
            borderRadii = CornerRadii(grow(_cornerRadii.topLeft), grow(_cornerRadii.topRight),
                                      grow(_cornerRadii.bottomRight), grow(_cornerRadii.bottomLeft));
        }
        if (_borderStyle == BorderStyle::Solid || borderRadii.HasRadius()) {
            // Solid border, or dashed/dotted on rounded rects (fallback to solid)
            if (borderRadii.HasRadius()) {
                renderer.StrokeRoundedRect(borderRect, borderRadii, bw, _borderColor);
            } else {
                renderer.StrokeRect(borderRect, bw, _borderColor);
            }
        } else if (borderRect.width > 0 && borderRect.height > 0) {
            // Dashed or dotted border on non-rounded rects
            float dashLen, gapLen;
            if (_borderStyle == BorderStyle::Dashed) {
                dashLen = bw * 3.0f;
                gapLen = bw * 3.0f;
            } else { // Dotted
                dashLen = bw;
                gapLen = bw;
            }

            float x = borderRect.x;
            float y = borderRect.y;
            float w = borderRect.width;
            float h = borderRect.height;
            float step = dashLen + gapLen;

            // Use integer counting to avoid float accumulation error
            int numH = static_cast<int>(std::ceil(w / step));
            int numV = (h > 2.0f * bw) ? static_cast<int>(std::ceil((h - 2.0f * bw) / step)) : 0;

            // Top edge (horizontal)
            for (int i = 0; i < numH; i++) {
                float pos = i * step;
                float segLen = std::min(dashLen, w - pos);
                renderer.FillRect(Rect(x + pos, y, segLen, bw), _borderColor);
            }

            // Bottom edge (horizontal, only if rect is tall enough)
            if (h > bw) {
                for (int i = 0; i < numH; i++) {
                    float pos = i * step;
                    float segLen = std::min(dashLen, w - pos);
                    renderer.FillRect(Rect(x + pos, y + h - bw, segLen, bw), _borderColor);
                }
            }

            // Left edge (vertical, inset to avoid corner overlap)
            for (int i = 0; i < numV; i++) {
                float pos = bw + i * step;
                float segLen = std::min(dashLen, h - bw - pos);
                renderer.FillRect(Rect(x, y + pos, bw, segLen), _borderColor);
            }

            // Right edge (vertical, inset to avoid corner overlap)
            for (int i = 0; i < numV; i++) {
                float pos = bw + i * step;
                float segLen = std::min(dashLen, h - bw - pos);
                renderer.FillRect(Rect(x + w - bw, y + pos, bw, segLen), _borderColor);
            }
        }
    }

    // Render children
    bool useRoundedClip = _clipChildren && _cornerRadii.HasRadius();
    if (_clipChildren) {
        // Inset clip rect by border width so content doesn't overlap border
        // (a screen-space border sits outside the box and owes no inset)
        Rect clipRect = rect;
        if (_borderWidth > 0 && !_borderScreenSpace) {
            clipRect.x += _borderWidth;
            clipRect.y += _borderWidth;
            clipRect.width -= _borderWidth * 2;
            clipRect.height -= _borderWidth * 2;
        }

        if (useRoundedClip) {
            // Use stencil-based clipping for rounded corners
            // Rounded clip uses max radius (stencil doesn't support per-corner yet)
            float insetRadius = std::max(0.0f, maxRadius - (_borderScreenSpace ? 0.0f : _borderWidth));
            renderer.PushRoundedClip(clipRect, insetRadius);
        } else {
            // Use regular scissor-rect clipping
            renderer.PushClip(clipRect);
        }
    }

    // Apply scroll offset as a transform for children (native scroll).
    // Uses HasScrollOffset() instead of _scrollEnabled so programmatic
    // SetScrollOffset() works even when user scrolling is disabled.
    bool hasScroll = HasScrollOffset();
    if (hasScroll) {
        Transform2D scrollTransform;
        scrollTransform.translateX = -_scrollOffsetX;
        scrollTransform.translateY = -_scrollOffsetY;
        renderer.PushTransform(scrollTransform, rect);
    }

    // Child culling — skip children outside the visible region.
    // Supports both scroll containers (content size set) and viewport containers (viewportCull enabled).
    bool isScrollContainer = _contentHeight > 0.0f || _contentWidth > 0.0f;
    auto* sharedRegistry = GetSharedValueRegistry();
    bool isViewportCull = _viewportCullEnabled && s_viewportWidth > 0 && s_viewportHeight > 0
        && _sharedScaleId >= 0 && sharedRegistry;
    bool canCull = (isScrollContainer || isViewportCull) && rect.width > 0 && rect.height > 0;

    // Precompute visible bounds for viewport culling (once, outside loop)
    float cullLeft = 0, cullTop = 0, cullRight = 0, cullBottom = 0;
    if (isViewportCull) {
        float tx = _sharedTranslateXId >= 0
            ? sharedRegistry->GetValue(static_cast<uint64_t>(_sharedTranslateXId)) : 0.0f;
        float ty = _sharedTranslateYId >= 0
            ? sharedRegistry->GetValue(static_cast<uint64_t>(_sharedTranslateYId)) : 0.0f;
        float sc = sharedRegistry->GetValue(static_cast<uint64_t>(_sharedScaleId));
        if (sc > 0.001f) {
            float m = _viewportCullMargin;
            cullLeft = -tx / sc - m;
            cullTop = -ty / sc - m;
            cullRight = cullLeft + s_viewportWidth / sc + m * 2;
            cullBottom = cullTop + s_viewportHeight / sc + m * 2;
        } else {
            canCull = false; // Degenerate scale, render everything
        }
    }

    // Pass-through wrappers adopt the enclosing viewportCull container's
    // bounds (translated into this element's local space) so their own
    // children still cull per-child. Cull bounds are container-local; the
    // inherited rect is stored absolute, so subtract this rect's origin.
    if (!canCull && _inheritViewportCull && s_inheritedCull.valid) {
        canCull = true;
        isViewportCull = true;
        cullLeft = s_inheritedCull.left - rect.x;
        cullTop = s_inheritedCull.top - rect.y;
        cullRight = s_inheritedCull.right - rect.x;
        cullBottom = s_inheritedCull.bottom - rect.y;
    }

    // Publish this container's cull bounds (absolute) for inheriting
    // wrappers among the children; restore the previous value after the
    // loop so nesting and sibling subtrees stay isolated.
    InheritedCullRect prevInheritedCull = s_inheritedCull;
    if (canCull && isViewportCull) {
        s_inheritedCull = { true,
            rect.x + cullLeft, rect.y + cullTop,
            rect.x + cullRight, rect.y + cullBottom };
    } else {
        s_inheritedCull.valid = false;
    }

    for (auto& child : GetPaintOrderedChildren()) {
        if (canCull) {
            const Rect& childRect = child->GetLayoutRect();

            // AGR P5.4: for zero-size pass-through wrappers (GraphNodeSlot: 0×0 at
            // world-container origin), use the subtree AABB for culling instead of
            // the layout rect. The subtree AABB (computed in UpdateLayoutRects by P5.3)
            // covers the entire content of the slot — node body, ports, popovers —
            // allowing the render traversal to skip off-screen slots in O(1).
            //
            // A 0x0 element that draws outside its rect (a Path: a wire) is
            // culled by what it draws, GetContentAABB (#1116), through its own
            // static transform as the parent's subtree AABB takes it. A wire
            // crossing the view with both ends off screen still draws: its box
            // spans the view. An unbounded subtree (a SharedValue-bound
            // transform below, #1001) or a SharedValue-bound child has no box
            // to cull against: it falls back to the 0x0 layout rect, which
            // never culls.
            const Rect& subtreeAABB = child->GetSubtreeAABB();
            const bool bounded = !child->IsSubtreeUnbounded() && !child->HasSharedTransform();
            Rect cullRef = (childRect.IsEmpty() && !subtreeAABB.IsEmpty() && bounded)
                ? subtreeAABB : childRect;
            if (childRect.IsEmpty() && bounded) {
                Rect own = child->GetContentAABB();
                if (!own.IsEmpty()) {
                    const Transform2D& t = child->GetTransform();
                    if (!t.IsIdentity()) own = t.ToMatrix(childRect).TransformRect(own);
                    cullRef = cullRef.IsEmpty() ? own : cullRef.Union(own);
                }
            }

            // Skip culling for children with nothing to cull against (an empty
            // pass-through wrapper, an unbounded subtree): an empty cullRef.
            if (!cullRef.IsEmpty()) {
                // Convert to local coordinates (relative to this container)
                float childLocalX = cullRef.x - rect.x;
                float childLocalY = cullRef.y - rect.y;

                float visLeft, visTop, visRight, visBottom;
                if (isViewportCull) {
                    visLeft = cullLeft;
                    visTop = cullTop;
                    visRight = cullRight;
                    visBottom = cullBottom;
                } else {
                    // Scroll container bounds
                    visLeft = _scrollOffsetX;
                    visTop = _scrollOffsetY;
                    visRight = _scrollOffsetX + rect.width;
                    visBottom = _scrollOffsetY + rect.height;
                }

                bool outside = (childLocalX + cullRef.width < visLeft) ||
                               (childLocalX > visRight) ||
                               (childLocalY + cullRef.height < visTop) ||
                               (childLocalY > visBottom);

                if (outside) continue;
            }
        }
        child->Render(renderer, textEngine);
    }

    s_inheritedCull = prevInheritedCull;

    if (hasScroll) {
        renderer.PopTransform();
    }

    if (_clipChildren) {
        if (useRoundedClip) {
            renderer.PopRoundedClip();
        } else {
            renderer.PopClip();
        }
    }

    // Pop transform after rendering this element and children
    renderer.PopTransform();

    // Pop opacity / compositing layer
    if (needsCompositing) {
        renderer.PopCompositingLayer();
    } else {
        renderer.PopOpacity();
    }
}

} // namespace magerie
