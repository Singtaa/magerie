#include "elements/Element.h"
#include "renderer/RenderProfile.h"
#include "animation/AnimatedValueRegistry.h"
#include <yoga/Yoga.h>
#include <algorithm>

namespace magerie {

namespace {
// Style enums to Yoga's, defined with the Yoga enum conversions below.
YGEdge ToYGEdge(Edge edge);
YGFlexDirection ToYGFlexDirection(FlexDirection dir);
YGJustify ToYGJustify(Justify j);
YGAlign ToYGAlign(Align a);
YGWrap ToYGWrap(FlexWrap wrap);
YGPositionType ToYGPosition(Position pos);
YGOverflow ToYGOverflow(Overflow overflow);
} // namespace

// Static viewport dimensions for viewport culling.
// Threading contract: only one App renders at a time (single-threaded rendering).
float Element::s_viewportWidth = 0.0f;
bool Element::s_scrollIsWheel = false;
float Element::s_viewportHeight = 0.0f;

void Element::SetSharedValueRegistry(AnimatedValueRegistry* registry) {
    _sharedValueRegistry = registry;
}

void Element::SetViewportSize(float width, float height) {
    s_viewportWidth = width;
    s_viewportHeight = height;
}

void Element::SetRenderDirtyHook(RenderDirtyHook hook, void* context) {
    s_renderDirtyHook = hook;
    s_renderDirtyContext = context;
}

void Element::MarkRenderDirty() const {
    if (s_renderDirtyHook) s_renderDirtyHook(s_renderDirtyContext);
    if (s_retainLayerCount == 0) return;
    for (const Element* e = this; e; e = e->_parent) {
        if (e->_retainLayer) e->_retainMarked = true;
    }
}

void Element::MarkAllPaintDirty() {
    s_paintEpoch++;
    if (s_renderDirtyHook) s_renderDirtyHook(s_renderDirtyContext);
}

void Element::SetRetainLayer(bool retain) {
    if (_retainLayer == retain) return;
    _retainLayer = retain;
    s_retainLayerCount += retain ? 1 : -1;
    static uint64_t s_nextRetainKey = 0;
    if (retain) _retainKey = ++s_nextRetainKey;
    else s_releasedRetainKeys.push_back(_retainKey);
    _retainMarked = true;
    _retainState = RetainState::Dirty;
    MarkRenderDirty();
}

void Element::ClearRenderDirtyHook(void* context) {
    if (s_renderDirtyContext != context) return;
    s_renderDirtyHook = nullptr;
    s_renderDirtyContext = nullptr;
}

void Element::SetViewportCull(bool enabled, float margin) {
    SetPainted(_viewportCullEnabled, enabled);
    SetPainted(_viewportCullMargin, std::max(0.0f, margin));
}

void Element::SetHidden(bool hidden) {
    if (!SetPainted(_hidden, hidden)) return;
    // Mirror into Yoga so a hidden subtree is removed from layout entirely
    // (display:none), matching how react-dom hides Offscreen/Suspense content.
    // Render is skipped separately via the _hidden guard in each Render().
    if (_yogaNode) {
        YGNodeStyleSetDisplay(_yogaNode, hidden ? YGDisplayNone : YGDisplayFlex);
    }
}

Element::Element() {
    _yogaNode = YGNodeNew();
}

Element::~Element() {
    if (_retainLayer) {
        s_retainLayerCount--;
        s_releasedRetainKeys.push_back(_retainKey);
    }
    if (_yogaNode) {
        YGNodeFree(_yogaNode);
        _yogaNode = nullptr;
    }
}

// Child Management

void Element::AddChild(std::shared_ptr<Element> child) {
    if (!child) return;

    // If child already has a parent, remove from that parent first
    if (child->_parent) {
        child->_parent->RemoveChild(child.get());
    }

    child->_parent = this;
    _children.push_back(child);
    if (child->_zIndex != 0) _anyChildZIndex = true;
    MarkChildListChanged();
    YGNodeInsertChild(_yogaNode, child->_yogaNode, YGNodeGetChildCount(_yogaNode));
}

void Element::InsertChildBefore(std::shared_ptr<Element> child, Element* beforeChild) {
    if (!child) return;

    // Find the index of beforeChild
    size_t targetIndex = _children.size();
    for (size_t i = 0; i < _children.size(); i++) {
        if (_children[i].get() == beforeChild) {
            targetIndex = i;
            break;
        }
    }

    // Check if this child is already in our children (reordering case)
    auto existingIt = std::find_if(_children.begin(), _children.end(),
        [&child](const std::shared_ptr<Element>& ptr) { return ptr.get() == child.get(); });

    if (existingIt != _children.end()) {
        // Child is already ours - this is a reorder operation
        size_t currentIndex = std::distance(_children.begin(), existingIt);

        if (currentIndex == targetIndex || currentIndex + 1 == targetIndex) {
            // Already in the right place
            return;
        }

        // Remove from Yoga first
        YGNodeRemoveChild(_yogaNode, child->_yogaNode);

        // Remove from our children vector
        _children.erase(existingIt);

        // Adjust target index if the removal shifted it
        if (currentIndex < targetIndex) {
            targetIndex--;
        }

        // Re-insert at new position
        _children.insert(_children.begin() + targetIndex, child);
        YGNodeInsertChild(_yogaNode, child->_yogaNode, static_cast<uint32_t>(targetIndex));
    } else {
        // Child is new or from another parent
        if (child->_parent) {
            child->_parent->RemoveChild(child.get());
        }

        child->_parent = this;
        _children.insert(_children.begin() + targetIndex, child);
        YGNodeInsertChild(_yogaNode, child->_yogaNode, static_cast<uint32_t>(targetIndex));
    }
    if (child->_zIndex != 0) _anyChildZIndex = true;
    MarkChildListChanged();
}

void Element::RemoveChild(Element* child) {
    if (!child) return;

    auto it = std::find_if(_children.begin(), _children.end(),
        [child](const std::shared_ptr<Element>& ptr) { return ptr.get() == child; });

    if (it != _children.end()) {
        child->OnDetach();
        YGNodeRemoveChild(_yogaNode, child->_yogaNode);
        child->_parent = nullptr;
        _children.erase(it);
        MarkChildListChanged();
    }
}

void Element::RemoveAllChildren() {
    for (auto& child : _children) {
        child->OnDetach();
        YGNodeRemoveChild(_yogaNode, child->_yogaNode);
        child->_parent = nullptr;
    }
    _children.clear();
    _anyChildZIndex = false;
    MarkChildListChanged();
}

// OS text-size exemption (#889)

void Element::SetOsTextScaleExempt(bool exempt) {
    if (!SetPainted(_osTextScaleExempt, exempt)) return;
    // The subtree's text measured at the other size: re-measure it. Text and
    // TextInput are the only elements with a measure function.
    std::vector<Element*> stack{this};
    while (!stack.empty()) {
        Element* e = stack.back();
        stack.pop_back();
        if (e->_yogaNode && YGNodeHasMeasureFunc(e->_yogaNode)) YGNodeMarkDirty(e->_yogaNode);
        for (auto& child : e->_children) stack.push_back(child.get());
    }
}

// z-index / paint order

void Element::SetZIndex(int32_t z) {
    if (!SetPainted(_zIndex, z)) return;
    if (_parent) {
        if (z != 0) _parent->_anyChildZIndex = true;
        // When z returns to 0, _anyChildZIndex may go stale-true; the next
        // rebuild recomputes it (and degrades to returning _children again).
        _parent->_paintOrderDirty = true;
    }
}

const std::vector<std::shared_ptr<Element>>& Element::GetPaintOrderedChildren() {
    if (!_anyChildZIndex) return _children;
    if (_paintOrderDirty || _paintOrderCache.size() != _children.size()) {
        bool anyZ = false;
        for (const auto& c : _children) {
            if (c->_zIndex != 0) { anyZ = true; break; }
        }
        _anyChildZIndex = anyZ;
        _paintOrderDirty = false;
        if (!anyZ) {
            _paintOrderCache.clear();
            return _children;
        }
        _paintOrderCache = _children;
        std::stable_sort(_paintOrderCache.begin(), _paintOrderCache.end(),
            [](const std::shared_ptr<Element>& a, const std::shared_ptr<Element>& b) {
                return a->_zIndex < b->_zIndex;
            });
    }
    return _paintOrderCache;
}

void Element::OnDetach() {
    // Default behaviour: propagate detach to descendants so element-typed
    // overrides (e.g. BoxElement's frozen-backdrop cache eviction) fire for
    // every node in the unmounted subtree, not just the direct child the
    // parent removed. Subclasses with type-specific cleanup do their work
    // then call Element::OnDetach() to recurse.
    for (auto& child : _children) {
        child->OnDetach();
    }
}

// Layout

void Element::CalculateLayout(float width, float height) {
    YGNodeCalculateLayout(_yogaNode, width, height, YGDirectionLTR);
}

void Element::MarkLayoutRectsStale() {
    // Stale marks always run to the root and clear only when a pass visits
    // the element, so a stale ancestor means the rest of the path is marked.
    for (Element* e = this; e && !e->_layoutRectsStale; e = e->_parent) {
        e->_layoutRectsStale = true;
    }
}

void Element::UpdateLayoutRects(float parentX, float parentY) {
    std::vector<PendingLayoutEvent> pending;
    WalkLayoutRects(parentX, parentY, pending);
    for (PendingLayoutEvent& p : pending) {
        const std::shared_ptr<Element> e = p.element.lock();
        if (!e) continue;
        // Still under this root: an earlier handler may have unmounted it.
        if (!e->IsUnder(this)) continue;
        e->InvokeHandler(e->_onLayout, [&](const auto& h) { h(p.event); });
    }
}

void Element::WalkLayoutRects(float parentX, float parentY, std::vector<PendingLayoutEvent>& pending) {
    // Skip an unchanged subtree (#793). Yoga sets hasNewLayout on every node
    // it lays out, cache hits included, and leaves a cached node's children
    // unvisited; a node a parent re-placed is laid out and so flagged. With
    // the flag clear, the parent origin where it was and nothing stale, this
    // subtree's rects and AABB are exactly what the walk below would give.
    if (_layoutInitialized && !_layoutRectsStale && !YGNodeGetHasNewLayout(_yogaNode)
        && parentX == _lastParentX && parentY == _lastParentY) {
        return;
    }
    s_layoutRectsVisited++;
    _lastParentX = parentX;
    _lastParentY = parentY;

    float x = YGNodeLayoutGetLeft(_yogaNode);
    float y = YGNodeLayoutGetTop(_yogaNode);
    float w = YGNodeLayoutGetWidth(_yogaNode);
    float h = YGNodeLayoutGetHeight(_yogaNode);

    // Fixed position elements are positioned relative to viewport (0,0),
    // not relative to parent. This is CSS-like behavior.
    Rect newRect(_isPositionFixed ? x : parentX + x,
                 _isPositionFixed ? y : parentY + y,
                 w, h);

    // Fire onLayout callback if rect changed (or on first layout)
    bool rectChanged = !_layoutInitialized || _prevLayoutRect != newRect;
    _layoutRect = newRect;

    if (rectChanged) {
        MarkRenderDirty();  // moved or resized: a kept picture above it redraws (#1116)
        _prevLayoutRect = newRect;
        _layoutInitialized = true;

        // Queued, not called: a handler that commits mid-walk would change the
        // child lists being walked (#1176). Position relative to the parent.
        if (_onLayout) pending.push_back({ weak_from_this(), LayoutEvent(x, y, w, h) });
    }

    // Update children first so their subtree AABBs are ready for the union below.
    for (auto& child : _children) {
        child->WalkLayoutRects(_layoutRect.x, _layoutRect.y, pending);
    }

    // Subtree AABB (AGR P5.3): union of own hit area (layout rect expanded by
    // hitSlop) with all children's subtree AABBs. The expansion propagates
    // up the tree so an ancestor can prune its subtree in O(1) even when a
    // deeply-nested child has a large hitSlop that extends beyond the ancestor's
    // visual bounds (the "hitSlop with overflow:visible" case).
    {
        float slop = GetHitSlop();
        _subtreeAbsAABB = Rect(
            _layoutRect.x - slop,
            _layoutRect.y - slop,
            _layoutRect.width  + 2.0f * slop,
            _layoutRect.height + 2.0f * slop
        );
    }
    // Each child's box goes in through its own static transform (#1001): the
    // matrix hit-testing applies (GetWorldTransform), so a turned or scaled
    // child is pruned where it draws, not where Yoga placed it. A child bound
    // to a SharedValue transform moves with no pass to follow it, so this
    // subtree is left unbounded instead.
    _subtreeUnbounded = false;
    for (const auto& child : _children) {
        if (child->IsSubtreeUnbounded() || child->HasSharedTransform()) _subtreeUnbounded = true;
        const Rect box = child->GetSubtreeAABB().Union(child->GetContentAABB());
        const Transform2D& t = child->GetTransform();
        _subtreeAbsAABB = _subtreeAbsAABB.Union(
            t.IsIdentity() || box.IsEmpty() ? box : t.ToMatrix(child->GetLayoutRect()).TransformRect(box));
    }

    // Consumed only now, after the visit (a flushLayout pass may run before
    // App's own; App's then skips what this one already placed).
    YGNodeSetHasNewLayout(_yogaNode, false);
    _layoutRectsStale = false;
}

Mat3 Element::GetWorldTransform() const {
    // Recursive composition: parentWorld * parentScroll * ourLocal. The old
    // implementation collected ancestors into a std::vector per call; recursion
    // delivers the same matrix (parent scroll is in child space, which matches
    // the original ancestor-loop order) without any allocation. Hot callers
    // (HitTestAll leaves, PathElement::EnsureTessellated per frame) were
    // paying ~50 vector allocs per mouse move on a 500-element scene.
    if (!_parent || _isPositionFixed) {
        return GetEffectiveTransform().ToMatrix(_layoutRect);
    }

    Mat3 worldMatrix = _parent->GetWorldTransform();

    // Apply the parent's scroll offset in parent-child-local space, mirroring
    // the original "apply scroll per-ancestor after their transform" loop.
    if (_parent->HasScrollOffset()) {
        Transform2D scrollTransform;
        scrollTransform.translateX = -_parent->GetScrollOffsetX();
        scrollTransform.translateY = -_parent->GetScrollOffsetY();
        worldMatrix = worldMatrix * scrollTransform.ToMatrix(_parent->_layoutRect);
    }

    return worldMatrix * GetEffectiveTransform().ToMatrix(_layoutRect);
}

Rect Element::GetScreenRect() const {
    // Compute the axis-aligned bounding box of the transformed layout rect
    Mat3 worldMatrix = GetWorldTransform();
    return worldMatrix.TransformRect(_layoutRect);
}

Rect Element::GetLocalRect(Element* ancestor) const {
    // Get our screen rect
    Rect screenRect = GetScreenRect();

    // If no ancestor specified, return screen rect (relative to root/window)
    if (!ancestor) {
        return screenRect;
    }

    // Get ancestor's screen rect and compute relative position
    Rect ancestorRect = ancestor->GetScreenRect();
    return Rect(
        screenRect.x - ancestorRect.x,
        screenRect.y - ancestorRect.y,
        screenRect.width,
        screenRect.height
    );
}

Point Element::ConvertPointFromScreen(float screenX, float screenY) const {
    Mat3 worldMatrix = GetWorldTransform();
    Point localPoint = worldMatrix.Inverse().Transform(Point(screenX, screenY));
    return Point(
        localPoint.x - _layoutRect.x,
        localPoint.y - _layoutRect.y
    );
}

// Size Setters

void Element::SetWidth(float v) {
    YGNodeStyleSetWidth(_yogaNode, v);
}

void Element::SetHeight(float v) {
    YGNodeStyleSetHeight(_yogaNode, v);
}

void Element::SetMinWidth(float v) {
    YGNodeStyleSetMinWidth(_yogaNode, v);
}

void Element::SetMinHeight(float v) {
    YGNodeStyleSetMinHeight(_yogaNode, v);
}

void Element::SetMaxWidth(float v) {
    YGNodeStyleSetMaxWidth(_yogaNode, v);
}

void Element::SetMaxHeight(float v) {
    YGNodeStyleSetMaxHeight(_yogaNode, v);
}

void Element::SetWidthPercent(float v) {
    YGNodeStyleSetWidthPercent(_yogaNode, v);
}

void Element::SetHeightPercent(float v) {
    YGNodeStyleSetHeightPercent(_yogaNode, v);
}

void Element::SetWidthAuto() {
    YGNodeStyleSetWidthAuto(_yogaNode);
}

void Element::SetHeightAuto() {
    YGNodeStyleSetHeightAuto(_yogaNode);
}

float Element::GetWidth() const {
    return YGNodeLayoutGetWidth(_yogaNode);
}

float Element::GetHeight() const {
    return YGNodeLayoutGetHeight(_yogaNode);
}

// Padding & Margin

void Element::SetPadding(Edge edge, float v) {
    if (edge == Edge::All) {
        YGNodeStyleSetPadding(_yogaNode, YGEdgeAll, v);
    } else if (edge == Edge::Horizontal) {
        YGNodeStyleSetPadding(_yogaNode, YGEdgeHorizontal, v);
    } else if (edge == Edge::Vertical) {
        YGNodeStyleSetPadding(_yogaNode, YGEdgeVertical, v);
    } else {
        YGNodeStyleSetPadding(_yogaNode, ToYGEdge(edge), v);
    }
}

void Element::SetPaddingPercent(Edge edge, float v) {
    if (edge == Edge::All) {
        YGNodeStyleSetPaddingPercent(_yogaNode, YGEdgeAll, v);
    } else if (edge == Edge::Horizontal) {
        YGNodeStyleSetPaddingPercent(_yogaNode, YGEdgeHorizontal, v);
    } else if (edge == Edge::Vertical) {
        YGNodeStyleSetPaddingPercent(_yogaNode, YGEdgeVertical, v);
    } else {
        YGNodeStyleSetPaddingPercent(_yogaNode, ToYGEdge(edge), v);
    }
}

void Element::SetMargin(Edge edge, float v) {
    if (edge == Edge::All) {
        YGNodeStyleSetMargin(_yogaNode, YGEdgeAll, v);
    } else if (edge == Edge::Horizontal) {
        YGNodeStyleSetMargin(_yogaNode, YGEdgeHorizontal, v);
    } else if (edge == Edge::Vertical) {
        YGNodeStyleSetMargin(_yogaNode, YGEdgeVertical, v);
    } else {
        YGNodeStyleSetMargin(_yogaNode, ToYGEdge(edge), v);
    }
}

void Element::SetMarginPercent(Edge edge, float v) {
    if (edge == Edge::All) {
        YGNodeStyleSetMarginPercent(_yogaNode, YGEdgeAll, v);
    } else if (edge == Edge::Horizontal) {
        YGNodeStyleSetMarginPercent(_yogaNode, YGEdgeHorizontal, v);
    } else if (edge == Edge::Vertical) {
        YGNodeStyleSetMarginPercent(_yogaNode, YGEdgeVertical, v);
    } else {
        YGNodeStyleSetMarginPercent(_yogaNode, ToYGEdge(edge), v);
    }
}

void Element::SetMarginAuto(Edge edge) {
    if (edge == Edge::All) {
        YGNodeStyleSetMarginAuto(_yogaNode, YGEdgeAll);
    } else if (edge == Edge::Horizontal) {
        YGNodeStyleSetMarginAuto(_yogaNode, YGEdgeHorizontal);
    } else if (edge == Edge::Vertical) {
        YGNodeStyleSetMarginAuto(_yogaNode, YGEdgeVertical);
    } else {
        YGNodeStyleSetMarginAuto(_yogaNode, ToYGEdge(edge));
    }
}

// Flex Properties

void Element::SetFlexDirection(FlexDirection dir) {
    YGNodeStyleSetFlexDirection(_yogaNode, ToYGFlexDirection(dir));
}

void Element::SetJustifyContent(Justify j) {
    YGNodeStyleSetJustifyContent(_yogaNode, ToYGJustify(j));
}

void Element::SetAlignItems(Align a) {
    YGNodeStyleSetAlignItems(_yogaNode, ToYGAlign(a));
}

void Element::SetAlignSelf(Align a) {
    YGNodeStyleSetAlignSelf(_yogaNode, ToYGAlign(a));
}

void Element::SetAlignContent(Align a) {
    YGNodeStyleSetAlignContent(_yogaNode, ToYGAlign(a));
}

void Element::SetFlexWrap(FlexWrap wrap) {
    YGNodeStyleSetFlexWrap(_yogaNode, ToYGWrap(wrap));
}

void Element::SetFlexGrow(float v) {
    YGNodeStyleSetFlexGrow(_yogaNode, v);
}

void Element::SetFlexShrink(float v) {
    YGNodeStyleSetFlexShrink(_yogaNode, v);
}

void Element::SetFlexBasis(float v) {
    YGNodeStyleSetFlexBasis(_yogaNode, v);
}

void Element::SetFlexBasisPercent(float v) {
    YGNodeStyleSetFlexBasisPercent(_yogaNode, v);
}

void Element::SetFlexBasisAuto() {
    YGNodeStyleSetFlexBasisAuto(_yogaNode);
}

// Position

void Element::SetPosition(Position pos) {
    // Fixed uses Absolute for Yoga layout but has special coordinate behavior.
    // Absolute <-> Fixed is no change to Yoga, so mark the rects stale (#793).
    bool fixed = (pos == Position::Fixed);
    if (fixed != _isPositionFixed) MarkLayoutRectsStale();
    _isPositionFixed = fixed;
    YGNodeStyleSetPositionType(_yogaNode, ToYGPosition(pos));
}

void Element::SetPositionValue(Edge edge, float v) {
    if (edge == Edge::All) {
        YGNodeStyleSetPosition(_yogaNode, YGEdgeAll, v);
    } else if (edge == Edge::Horizontal) {
        YGNodeStyleSetPosition(_yogaNode, YGEdgeHorizontal, v);
    } else if (edge == Edge::Vertical) {
        YGNodeStyleSetPosition(_yogaNode, YGEdgeVertical, v);
    } else {
        YGNodeStyleSetPosition(_yogaNode, ToYGEdge(edge), v);
    }
}

void Element::SetPositionPercent(Edge edge, float v) {
    if (edge == Edge::All) {
        YGNodeStyleSetPositionPercent(_yogaNode, YGEdgeAll, v);
    } else if (edge == Edge::Horizontal) {
        YGNodeStyleSetPositionPercent(_yogaNode, YGEdgeHorizontal, v);
    } else if (edge == Edge::Vertical) {
        YGNodeStyleSetPositionPercent(_yogaNode, YGEdgeVertical, v);
    } else {
        YGNodeStyleSetPositionPercent(_yogaNode, ToYGEdge(edge), v);
    }
}

// Gap

void Element::SetGap(float v) {
    YGNodeStyleSetGap(_yogaNode, YGGutterAll, v);
}

void Element::SetRowGap(float v) {
    YGNodeStyleSetGap(_yogaNode, YGGutterRow, v);
}

void Element::SetColumnGap(float v) {
    YGNodeStyleSetGap(_yogaNode, YGGutterColumn, v);
}

// Other Properties

void Element::SetAspectRatio(float v) {
    YGNodeStyleSetAspectRatio(_yogaNode, v);
}

void Element::SetOverflow(Overflow overflow) {
    YGNodeStyleSetOverflow(_yogaNode, ToYGOverflow(overflow));
    // Enable visual clipping when overflow is hidden: drawn, so it marks
    // (the layout may not move, and a kept picture above would stand, #1116).
    SetPainted(_clipChildren, overflow == Overflow::Hidden);
    // Track overflow state for hit testing
    _overflowVisible = (overflow == Overflow::Visible);
}

// Event Handlers

void Element::HandleClick() {
    // Bubble up to find an element with an onClick handler
    Element* current = this;
    while (current) {
        if (current->_onClick && current->_enabled) {
            current->InvokeHandler(current->_onClick, [](const auto& h) { h(); });
            return;
        }
        current = current->_parent;
    }
}

void Element::HandleMouseEnter() {
    InvokeHandler(_onMouseEnter, [](const auto& h) { h(); });
}

void Element::HandleMouseLeave() {
    InvokeHandler(_onMouseLeave, [](const auto& h) { h(); });
}

// Pointer Event Dispatch

void Element::DispatchPointerEvent(PointerEvent& event) {
    // Get appropriate handler based on event type
    std::function<void(PointerEvent&)>* handler = nullptr;

    switch (event.type) {
        case PointerEventType::Down:        handler = &_onPointerDown; break;
        case PointerEventType::Move:        handler = &_onPointerMove; break;
        case PointerEventType::Up:          handler = &_onPointerUp; break;
        case PointerEventType::Cancel:      handler = &_onPointerCancel; break;
        case PointerEventType::Enter:       handler = &_onPointerEnter; break;
        case PointerEventType::Leave:       handler = &_onPointerLeave; break;
        case PointerEventType::LostCapture: handler = &_onLostPointerCapture; break;
    }

    // Call handler if exists
    if (handler && *handler) {
        // Compute containerX/containerY only when there's a handler (optimization).
        // Unlike offsetX/offsetY (relative to the original target element),
        // these are relative to THIS element (the handler element).
        // This allows handlers to get coordinates relative to their own element,
        // eliminating the need to manually track container position in JS.
        Rect screenRect = GetScreenRect();
        event.containerX = event.x - screenRect.x;
        event.containerY = event.y - screenRect.y;
        event.isPressTarget = event.pressTarget == this;

        const bool attached = InvokeHandler(*handler, [&](const auto& h) { h(event); });
        // The first handler to ask for a pass-through names the element the
        // replay looks under (#1017).
        if (event.passThroughRequested && !event.passThroughElement) event.passThroughElement = this;
        // Its handler unmounted it: the chain above it is off the tree.
        if (!attached) return;
    }

    // Accumulate scroll offset AFTER handler, BEFORE bubbling to parent.
    // This way, parent handlers receive the cumulative scroll offset of all
    // scrolled descendants in the bubble path. Use to convert container
    // coordinates to content position: contentY = containerY + scrollY
    // Uses HasScrollOffset() so programmatic SetScrollOffset() is reflected
    // even when scrollEnabled=false (which only gates user input).
    if (HasScrollOffset()) {
        event.scrollX += _scrollOffsetX;
        event.scrollY += _scrollOffsetY;
    }

    // Bubble to parent if not stopped
    // EXCEPT Enter/Leave which don't bubble - UpdateHoverState dispatches
    // directly to all elements in the hover path, so bubbling would cause duplicates.
    // LostCapture also doesn't bubble - only the element that held capture cares.
    bool shouldBubble = (event.type != PointerEventType::Enter &&
                         event.type != PointerEventType::Leave &&
                         event.type != PointerEventType::LostCapture);
    if (shouldBubble && !event.propagationStopped && _parent) {
        _parent->DispatchPointerEvent(event);
    }
}

void Element::DispatchPointerCapture(PointerEvent& event, std::function<void(PointerEvent&)> Element::* slot) {
    if (_parent) _parent->DispatchPointerCapture(event, slot);
    const auto& handler = this->*slot;
    if (!handler || event.propagationStopped) return;
    Rect screenRect = GetScreenRect();
    event.containerX = event.x - screenRect.x;
    event.containerY = event.y - screenRect.y;
    event.isPressTarget = event.pressTarget == this;
    InvokeHandler(handler, [&](const auto& h) { h(event); });
}

void Element::DispatchKeyboardEvent(KeyboardEvent& event) {
    // Get appropriate handler based on event type
    std::function<void(KeyboardEvent&)>* handler = nullptr;

    switch (event.type) {
        case KeyEventType::Down: handler = &_onKeyDown; break;
        case KeyEventType::Up:   handler = &_onKeyUp; break;
    }

    // Call handler if exists
    if (handler && *handler) {
        if (!event.received) {
            event.received = true;
            event.receivedBy = GetTestId();
        }
        if (!InvokeHandler(*handler, [&](const auto& h) { h(event); })) return;
    }

    // Bubble to parent if not stopped
    if (!event.propagationStopped && _parent) {
        _parent->DispatchKeyboardEvent(event);
    }
}

bool Element::DispatchScroll(float deltaX, float deltaY) {
    // Native scroll always consumes; a JS-only handler consumes unless it
    // explicitly returns false (decline — the event keeps bubbling, and a
    // fully unconsumed wheel zooms on Windows via the OnMagnify fallthrough).
    bool consumed = _scrollEnabled;

    // If native scroll is enabled, update scroll offset directly
    if (_scrollEnabled) {
        // Invert deltas for natural scrolling (swipe up = content moves up = positive offset)
        float newX = _scrollOffsetX - deltaX;
        float newY = _scrollOffsetY - deltaY;

        // Calculate max scroll based on content size and element size
        float viewWidth = _layoutRect.width;
        float viewHeight = _layoutRect.height;
        float maxScrollX = std::max(0.0f, _contentWidth - viewWidth);
        float maxScrollY = std::max(0.0f, _contentHeight - viewHeight);

        // Clamp to bounds
        newX = std::clamp(newX, 0.0f, maxScrollX);
        newY = std::clamp(newY, 0.0f, maxScrollY);

        _scrollOffsetX = newX;
        _scrollOffsetY = newY;
    }

    // Fire callback with current scroll position (for JS to track if needed)
    InvokeHandler(_onScroll, [&](const auto& h) { consumed = h(deltaX, deltaY) || consumed; });
    return consumed;
}

void Element::DispatchMagnify(float magnification, float x, float y) {
    InvokeHandler(_onMagnify, [&](const auto& h) { h(magnification, x, y); });
}

// Hit Testing

bool Element::ContainsPoint(float x, float y) const {
    // Inverse-transform the screen-space point into this element's local space
    // then check against the layout rect (with hitSlop expansion)
    Mat3 worldMatrix = GetWorldTransform();
    Point localPoint = worldMatrix.Inverse().Transform(Point(x, y));
    Rect hitRect(
        _layoutRect.x - _hitSlop,
        _layoutRect.y - _hitSlop,
        _layoutRect.width + _hitSlop * 2,
        _layoutRect.height + _hitSlop * 2
    );
    return hitRect.Contains(localPoint.x, localPoint.y);
}

// Rendering

void Element::Render(IRenderer& renderer, ITextEngine& textEngine) {
    renderprofile::Scope profileScope(renderprofile::Kind::Other);
    // React Offscreen/Suspense: a hidden subtree paints nothing.
    if (_hidden) return;
    // Base implementation does nothing - subclasses override
    for (auto& child : GetPaintOrderedChildren()) {
        child->Render(renderer, textEngine);
    }
}

// Yoga Enum Conversions

namespace {

YGEdge ToYGEdge(Edge edge) {
    switch (edge) {
        case Edge::Left: return YGEdgeLeft;
        case Edge::Top: return YGEdgeTop;
        case Edge::Right: return YGEdgeRight;
        case Edge::Bottom: return YGEdgeBottom;
        case Edge::Horizontal: return YGEdgeHorizontal;
        case Edge::Vertical: return YGEdgeVertical;
        case Edge::All: return YGEdgeAll;
    }
    return YGEdgeAll;
}

YGFlexDirection ToYGFlexDirection(FlexDirection dir) {
    switch (dir) {
        case FlexDirection::Row: return YGFlexDirectionRow;
        case FlexDirection::RowReverse: return YGFlexDirectionRowReverse;
        case FlexDirection::Column: return YGFlexDirectionColumn;
        case FlexDirection::ColumnReverse: return YGFlexDirectionColumnReverse;
    }
    return YGFlexDirectionColumn;
}

YGJustify ToYGJustify(Justify j) {
    switch (j) {
        case Justify::FlexStart: return YGJustifyFlexStart;
        case Justify::Center: return YGJustifyCenter;
        case Justify::FlexEnd: return YGJustifyFlexEnd;
        case Justify::SpaceBetween: return YGJustifySpaceBetween;
        case Justify::SpaceAround: return YGJustifySpaceAround;
        case Justify::SpaceEvenly: return YGJustifySpaceEvenly;
    }
    return YGJustifyFlexStart;
}

YGAlign ToYGAlign(Align a) {
    switch (a) {
        case Align::Auto: return YGAlignAuto;
        case Align::FlexStart: return YGAlignFlexStart;
        case Align::Center: return YGAlignCenter;
        case Align::FlexEnd: return YGAlignFlexEnd;
        case Align::Stretch: return YGAlignStretch;
        case Align::Baseline: return YGAlignBaseline;
    }
    return YGAlignAuto;
}

YGWrap ToYGWrap(FlexWrap wrap) {
    switch (wrap) {
        case FlexWrap::NoWrap: return YGWrapNoWrap;
        case FlexWrap::Wrap: return YGWrapWrap;
        case FlexWrap::WrapReverse: return YGWrapWrapReverse;
    }
    return YGWrapNoWrap;
}

YGPositionType ToYGPosition(Position pos) {
    switch (pos) {
        case Position::Relative: return YGPositionTypeRelative;
        case Position::Absolute: return YGPositionTypeAbsolute;
        case Position::Fixed: return YGPositionTypeAbsolute;  // Uses Absolute for layout
    }
    return YGPositionTypeRelative;
}

YGOverflow ToYGOverflow(Overflow overflow) {
    switch (overflow) {
        case Overflow::Visible: return YGOverflowVisible;
        case Overflow::Hidden: return YGOverflowHidden;
    }
    return YGOverflowVisible;
}

} // namespace

bool Element::IsLayoutDirty() const { return _yogaNode && YGNodeIsDirty(_yogaNode); }

// SharedValue Transform

Transform2D Element::GetEffectiveTransform() const {
    // Start with the base transform
    Transform2D result = _transform;

    // Override with SharedValue bindings if set
    if (_sharedValueRegistry) {
        if (_sharedTranslateXId >= 0) {
            result.translateX = _sharedValueRegistry->GetValue(static_cast<uint64_t>(_sharedTranslateXId));
        }
        if (_sharedTranslateYId >= 0) {
            result.translateY = _sharedValueRegistry->GetValue(static_cast<uint64_t>(_sharedTranslateYId));
        }
        if (_sharedScaleId >= 0) {
            float scale = _sharedValueRegistry->GetValue(static_cast<uint64_t>(_sharedScaleId));
            result.scaleX = scale;
            result.scaleY = scale;
        }
    }

    return result;
}

} // namespace magerie
