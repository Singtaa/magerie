#include "input/HitTesting.h"
#include "elements/Element.h"
#include <algorithm>
#include <limits>


namespace magerie {

// Large rect representing "no clip" (entire coordinate space)
static Rect NoClip() {
    constexpr float maxVal = 1e9f;  // Large but avoids overflow issues
    return Rect(-maxVal, -maxVal, maxVal * 2, maxVal * 2);
}

Element* HitTesting::HitTest(std::shared_ptr<Element> root, float x, float y, const Element* skip,
                             SeeThrough seeThrough) {
    if (!root) return nullptr;
    return HitTestWithClip(root, x, y, NoClip(), Mat3::Identity(), false, skip, seeThrough);
}

Element* HitTesting::HitTestWithClip(std::shared_ptr<Element> elem, float x, float y,
                                      const Rect& clipRect, const Mat3& parentTransform,
                                      bool inheritedNone, const Element* skip, SeeThrough seeThrough) {
    if (elem.get() == skip) return nullptr;
    // CSS-like pointer-events inheritance (#630):
    // - "none"     → this element and children (unless they override) are transparent
    // - "box-none" → this element is transparent, children hit-test normally
    // - "auto"     → re-enables, overriding inherited "none"
    // - unset      → inherits from parent
    bool isNone;      // this element itself is transparent
    bool childNone;   // what the children inherit
    if (elem->IsPointerEventsExplicit()) {
        isNone = elem->IsPointerEventsNone();
        childNone = isNone && !elem->IsPointerEventsBoxNone();
    } else {
        isNone = inheritedNone;
        childNone = inheritedNone;
    }
    if (!isNone && seeThrough && seeThrough(elem.get())) isNone = true;

    const Rect& layoutRect = elem->GetLayoutRect();

    // Get this element's transform and compute world matrix
    const auto& transform = elem->GetEffectiveTransform();

    // Fixed elements ignore parent transforms (positioned relative to viewport)
    Mat3 worldMatrix;
    if (elem->IsPositionFixed()) {
        worldMatrix = transform.ToMatrix(layoutRect);
    } else {
        worldMatrix = parentTransform * transform.ToMatrix(layoutRect);
    }

    // Compute the screen-space bounding box (AABB of transformed rect) for clip testing
    Rect screenAABB = worldMatrix.TransformRect(layoutRect);

    // Expand by hitSlop
    float hitSlop = elem->GetHitSlop();
    Rect hitAABB(
        screenAABB.x - hitSlop,
        screenAABB.y - hitSlop,
        screenAABB.width + hitSlop * 2,
        screenAABB.height + hitSlop * 2
    );

    // First check if the point is within the current clip region
    if (!clipRect.Contains(x, y)) {
        return nullptr;
    }

    // Subtree AABB pruning (AGR P5.3): transform the subtree's absolute-layout
    // AABB to screen space and reject the entire subtree in O(1) when the hit
    // point falls outside. The AABB already incorporates each element's hitSlop,
    // so no further expansion is needed. Skips the ~47-element subtree of every
    // offscreen or non-hovered GraphNodeSlot wrapper, making pan/zoom hit-test
    // cost scale with viewport-visible nodes rather than total node count.
    {
        const Rect& subtreeAbs = elem->GetSubtreeAABB();
        if (!subtreeAbs.IsEmpty() && !elem->IsSubtreeUnbounded()) {
            const Rect subtreeScreen = worldMatrix.TransformRect(subtreeAbs);
            if (!subtreeScreen.Contains(x, y)) return nullptr;
        }
    }

    // Compute child transform (includes scroll offset)
    Mat3 childTransform = worldMatrix;
    if (elem->HasScrollOffset()) {
        Transform2D scrollTransform;
        scrollTransform.translateX = -elem->GetScrollOffsetX();
        scrollTransform.translateY = -elem->GetScrollOffsetY();
        childTransform = childTransform * scrollTransform.ToMatrix(layoutRect);
    }

    // Compute the clip rect for children
    Rect childClip = clipRect;
    if (elem->ClipsChildren()) {
        // overflow: hidden - clip children to parent's screen bounds
        childClip = clipRect.Intersection(screenAABB);
        if (childClip.IsEmpty()) {
            // No visible area for children
            // Only return this element if point hits it (and not pointerEvents: "none")
            if (!isNone && hitAABB.Contains(x, y)) {
                // Do proper inverse-transform check
                Point localPoint = worldMatrix.Inverse().Transform(Point(x, y));
                Rect hitRect(
                    layoutRect.x - hitSlop,
                    layoutRect.y - hitSlop,
                    layoutRect.width + hitSlop * 2,
                    layoutRect.height + hitSlop * 2
                );
                if (hitRect.Contains(localPoint.x, localPoint.y)) {
                    return elem.get();
                }
            }
            return nullptr;
        }
    }

    // Check children in reverse PAINT order (top to bottom: zIndex first,
    // then document order) so the topmost-painted sibling wins the hit.
    // pointerEvents: "none" on parent does NOT skip children — a child with
    // pointerEvents: "auto" re-enables interactivity (matches CSS spec);
    // "box-none" passes childNone=false so plain children stay hittable.
    const auto& children = elem->GetPaintOrderedChildren();
    for (auto it = children.rbegin(); it != children.rend(); ++it) {
        Element* hit = HitTestWithClip(*it, x, y, childClip, childTransform, childNone, skip, seeThrough);
        if (hit) return hit;
    }

    // No child was hit - check if point hits this element
    // Skip if pointerEvents: "none" — element itself is not a hit target,
    // but its children were still tested above.
    if (!isNone && elem->ContainsPoint(x, y)) {
        return elem.get();
    }
    return nullptr;
}

std::vector<Element*> HitTesting::HitTestAll(std::shared_ptr<Element> root, float x, float y) {
    std::vector<Element*> path;
    if (!root) return path;
    HitTestAllWithClip(root, x, y, NoClip(), Mat3::Identity(), path);
    return path;
}

bool HitTesting::HitTestAllWithClip(std::shared_ptr<Element> elem, float x, float y,
                                     const Rect& clipRect, const Mat3& parentTransform,
                                     std::vector<Element*>& path,
                                     bool inheritedNone) {
    // CSS-like pointer-events inheritance (same logic as HitTestWithClip, #630)
    bool isNone;
    bool childNone;
    if (elem->IsPointerEventsExplicit()) {
        isNone = elem->IsPointerEventsNone();
        childNone = isNone && !elem->IsPointerEventsBoxNone();
    } else {
        isNone = inheritedNone;
        childNone = inheritedNone;
    }

    const Rect& layoutRect = elem->GetLayoutRect();

    // Get this element's transform and compute world matrix
    const auto& transform = elem->GetEffectiveTransform();

    // Fixed elements ignore parent transforms
    Mat3 worldMatrix;
    if (elem->IsPositionFixed()) {
        worldMatrix = transform.ToMatrix(layoutRect);
    } else {
        worldMatrix = parentTransform * transform.ToMatrix(layoutRect);
    }

    // Compute the screen-space bounding box for clip testing
    Rect screenAABB = worldMatrix.TransformRect(layoutRect);

    // First check if the point is within the current clip region
    if (!clipRect.Contains(x, y)) {
        return false;
    }

    // Subtree AABB pruning (AGR P5.3) — see HitTestWithClip for rationale.
    // AABB already incorporates hitSlop from all subtree elements.
    {
        const Rect& subtreeAbs = elem->GetSubtreeAABB();
        if (!subtreeAbs.IsEmpty() && !elem->IsSubtreeUnbounded()) {
            const Rect subtreeScreen = worldMatrix.TransformRect(subtreeAbs);
            if (!subtreeScreen.Contains(x, y)) return false;
        }
    }

    // Check if point hits this element (skip self-check for pointerEvents: "none")
    bool pointInElement = !isNone && elem->ContainsPoint(x, y);

    // Compute child transform (includes scroll offset)
    Mat3 childTransform = worldMatrix;
    if (elem->HasScrollOffset()) {
        Transform2D scrollTransform;
        scrollTransform.translateX = -elem->GetScrollOffsetX();
        scrollTransform.translateY = -elem->GetScrollOffsetY();
        childTransform = childTransform * scrollTransform.ToMatrix(layoutRect);
    }

    // Compute the clip rect for children
    Rect childClip = clipRect;
    if (elem->ClipsChildren()) {
        childClip = clipRect.Intersection(screenAABB);
        if (childClip.IsEmpty()) {
            if (pointInElement) {
                path.push_back(elem.get());
                return true;
            }
            return false;
        }
    }

    // Check children in reverse PAINT order (top to bottom: zIndex first,
    // then document order) — must match the render traversal.
    // pointerEvents: "none" on parent does NOT skip children — a child with
    // pointerEvents: "auto" re-enables interactivity (matches CSS spec).
    const auto& children = elem->GetPaintOrderedChildren();
    bool childWasHit = false;
    for (auto it = children.rbegin(); it != children.rend(); ++it) {
        if (HitTestAllWithClip(*it, x, y, childClip, childTransform, path, childNone)) {
            childWasHit = true;
            break;
        }
    }

    if (childWasHit || pointInElement) {
        path.insert(path.begin(), elem.get());
        return true;
    }

    return false;
}

bool HitTesting::UpdateHoverState(std::shared_ptr<Element> root, float x, float y,
                                   std::vector<Element*>& previousHoverPath,
                                   float pointerX, float pointerY) {
    std::vector<Element*> newHoverPath = HitTestAll(root, x, y);

    bool changed = false;

    // Find elements that left the hover path
    for (Element* elem : previousHoverPath) {
        auto it = std::find(newHoverPath.begin(), newHoverPath.end(), elem);
        if (it == newHoverPath.end()) {
            if (elem->IsHovered()) {
                elem->SetHovered(false);
                elem->HandleMouseLeave();

                // Dispatch PointerLeave event
                PointerEvent leaveEvent;
                leaveEvent.type = PointerEventType::Leave;
                leaveEvent.x = pointerX;
                leaveEvent.y = pointerY;
                leaveEvent.pointerId = 0;
                leaveEvent.pointerType = PointerType::Mouse;
                Rect rect = elem->GetLayoutRect();
                leaveEvent.offsetX = pointerX - rect.x;
                leaveEvent.offsetY = pointerY - rect.y;
                elem->DispatchPointerEvent(leaveEvent);

                changed = true;
            }
        }
    }

    // Find elements that are newly hovered
    for (Element* elem : newHoverPath) {
        auto it = std::find(previousHoverPath.begin(), previousHoverPath.end(), elem);
        if (it == previousHoverPath.end()) {
            if (!elem->IsHovered()) {
                elem->SetHovered(true);
                elem->HandleMouseEnter();

                // Dispatch PointerEnter event
                PointerEvent enterEvent;
                enterEvent.type = PointerEventType::Enter;
                enterEvent.x = pointerX;
                enterEvent.y = pointerY;
                enterEvent.pointerId = 0;
                enterEvent.pointerType = PointerType::Mouse;
                Rect rect = elem->GetLayoutRect();
                enterEvent.offsetX = pointerX - rect.x;
                enterEvent.offsetY = pointerY - rect.y;
                elem->DispatchPointerEvent(enterEvent);

                changed = true;
            }
        }
    }

    previousHoverPath = std::move(newHoverPath);
    return changed;
}

} // namespace magerie
