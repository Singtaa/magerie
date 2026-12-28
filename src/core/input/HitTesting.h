#pragma once

#include "Types.h"
#include "input/PointerEvent.h"
#include <memory>
#include <vector>

namespace magerie {

class Element;

class HitTesting {
public:
    // Returns the deepest element at the given point
    // Respects clip regions - elements outside their parent's clip bounds are not hit
    // skip: an element whose whole subtree is left out, as if it weren't there
    // (a press passed through it, #1017)
    // seeThrough: elements it returns true for are never the hit themselves,
    // as pointerEvents "box-none": their children still are (the web video
    // cover test passes through elements that draw nothing)
    using SeeThrough = bool (*)(const Element*);
    static Element* HitTest(std::shared_ptr<Element> root, float x, float y, const Element* skip = nullptr,
                            SeeThrough seeThrough = nullptr);

    // Returns all elements at the given point, from root to deepest
    // Respects clip regions - elements outside their parent's clip bounds are not included
    static std::vector<Element*> HitTestAll(std::shared_ptr<Element> root, float x, float y);

    // Update hover states based on new mouse position
    // Returns true if any hover state changed
    // Also dispatches PointerEnter/Leave events to elements entering/leaving the hover path
    static bool UpdateHoverState(std::shared_ptr<Element> root, float x, float y,
                                  std::vector<Element*>& previousHoverPath,
                                  float pointerX = 0, float pointerY = 0);

private:
    // Internal hit test with clip rect and accumulated transform matrix
    // parentTransform: accumulated world transform from all ancestors
    // inheritedNone: true if an ancestor has pointerEvents: "none" and this element
    //   hasn't explicitly overridden it with pointerEvents: "auto"
    static Element* HitTestWithClip(std::shared_ptr<Element> elem, float x, float y,
                                     const Rect& clipRect, const Mat3& parentTransform,
                                     bool inheritedNone = false, const Element* skip = nullptr,
                                     SeeThrough seeThrough = nullptr);
    static bool HitTestAllWithClip(std::shared_ptr<Element> elem, float x, float y,
                                    const Rect& clipRect, const Mat3& parentTransform,
                                    std::vector<Element*>& path,
                                    bool inheritedNone = false);
};

} // namespace magerie
