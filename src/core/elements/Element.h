#pragma once

#include "Types.h"
#include "elements/LayoutEvent.h"
#include "Style.h"
#include "input/PointerEvent.h"
#include "input/KeyboardEvent.h"
#include <algorithm>
#include <cstdint>
#include <memory>
#include <utility>
#include <vector>
#include <functional>
#include <string>

// Yoga's node handle, declared as Yoga does (YGNode.h): the element owns its
// node, and only the files that lay out include <yoga/Yoga.h> (#926 A14).
typedef struct YGNode* YGNodeRef;

namespace magerie {

class IRenderer;
class ITextEngine;

// Concrete element type tag. Lets the bindings pick the JS prototype and
// downcast `this` without RTTI (dynamic_cast) on the per-setter hot path
// (#378) — the GetThis<Type>Element helpers gate on GetKind() then
// static_pointer_cast. Every concrete subclass overrides GetKind().
enum class ElementKind { Element, Box, Text, TextInput, Path, Image, Icon, Grid, Ruler, PixelGrid, Terminal, Spreadsheet, MeshView, KeyBand };

// What retained layers did, summed over frames (test-visible, #1116): frames
// a picture stood in for its subtree, frames the subtree drew, pictures kept,
// and frames a mark had reached the subtree (a change under it, a paint change
// no element names, a move).
struct RetainStats {
    uint64_t snapshotDraws = 0;
    uint64_t fullDraws = 0;
    uint64_t captures = 0;
    uint64_t marks = 0;
};

class Element : public std::enable_shared_from_this<Element> {
protected:
    YGNodeRef _yogaNode = nullptr;
    Element* _parent = nullptr;
    std::vector<std::shared_ptr<Element>> _children;
    Rect _layoutRect;
    bool _hovered = false;
    bool _pressed = false;
    bool _enabled = true;
    // A disabled control (Pressable's disabled), which WCAG exempts from
    // contrast; read only by the contrast audit (#922 H8). Not !_enabled:
    // _enabled means "takes a press", set when a press handler is bound.
    bool _inactive = false;
    std::string _cursorStyle;  // Empty = inherit/auto (e.g. "pointer", "grab", "text")
    bool _clipChildren = false;
    bool _overflowVisible = true;  // Track overflow state for hit testing
    float _opacity = 1.0f;
    float _hitSlop = 0.0f;  // Expands hit area beyond visual bounds

    // React Offscreen / Suspense hidden flag. When true this element and its
    // whole subtree are excluded from both the render walk and Yoga layout
    // (display:none semantics). Driven by the reconciler hide/unhide hooks so
    // a suspended/offscreen subtree is genuinely hidden instead of painting.
    bool _hidden = false;
    Transform2D _transform;

    // Legacy callbacks (kept for backward compatibility)
    std::function<void()> _onClick;
    std::function<void()> _onMouseEnter;
    std::function<void()> _onMouseLeave;

    // Pointer event callbacks
    std::function<void(PointerEvent&)> _onPointerDown;
    std::function<void(PointerEvent&)> _onPointerMove;
    std::function<void(PointerEvent&)> _onPointerMoveCapture;
    std::function<void(PointerEvent&)> _onPointerDownCapture;
    std::function<void(PointerEvent&)> _onPointerUp;
    std::function<void(PointerEvent&)> _onPointerCancel;
    std::function<void(PointerEvent&)> _onPointerEnter;
    std::function<void(PointerEvent&)> _onPointerLeave;
    std::function<void(PointerEvent&)> _onLostPointerCapture;

    // Keyboard event callbacks
    std::function<void(KeyboardEvent&)> _onKeyDown;
    std::function<void(KeyboardEvent&)> _onKeyUp;

    // Scroll callback. Returns true when the event was consumed; false lets it
    // keep bubbling (and on Windows fall through to wheel-zoom via OnMagnify).
    std::function<bool(float, float)> _onScroll;

    // Magnify (pinch zoom) callback
    std::function<void(float, float, float)> _onMagnify;

    // Layout callback
    std::function<void(LayoutEvent&)> _onLayout;
    // An onLayout the walk owes, fired after it (#1176).
    struct PendingLayoutEvent {
        std::weak_ptr<Element> element;
        LayoutEvent event;
    };
    void WalkLayoutRects(float parentX, float parentY, std::vector<PendingLayoutEvent>& pending);

    // Calls the handler in one of this element's slots, every native call site
    // of a stored handler (#1176, #1182). Through a copy: the handler's own
    // commit (flushSync) may clear or replace the slot, and that must not free
    // the closure while it runs. `call` gets the copy. Returns whether this
    // element is still under the root it was under before the call: false
    // means the handler unmounted it or an ancestor, and the caller walks no
    // further from it (the memory stays until App::Update's graveyard drain).
    template <typename Fn, typename Call>
    bool InvokeHandler(const std::function<Fn>& slot, Call&& call) {
        if (!slot) return true;
        const Element* root = this;
        while (root->_parent) root = root->_parent;
        const std::function<Fn> handler = slot;
        call(handler);
        return IsUnder(root);
    }
    bool IsUnder(const Element* root) const {
        for (const Element* e = this; e; e = e->_parent) {
            if (e == root) return true;
        }
        return false;
    }
    Rect _prevLayoutRect;  // Track previous rect for change detection
    bool _layoutInitialized = false;  // Track if layout has been set at least once

    // Subtree AABB (AGR P5.3): axis-aligned bounding box of this element and
    // all descendants in absolute layout coordinates, updated by
    // UpdateLayoutRects. Used by hit-testing to prune off-tree subtrees in
    // O(1) instead of O(subtree_size). Updated bottom-up in UpdateLayoutRects:
    // each node unions its _layoutRect with each child's _subtreeAbsAABB,
    // mapped through the child's own static transform (#1001), so a turned
    // or scaled child is pruned where it draws.
    Rect _subtreeAbsAABB;
    // A SharedValue-bound transform somewhere below (pan, zoom, drag) moves
    // its subtree without a layout pass, so no box here can bound it: the
    // ancestors of such an element do not prune (#1001).
    bool _subtreeUnbounded = false;

    // Incremental UpdateLayoutRects (#793): the parent origin the last pass
    // placed this element at, and whether an input to the rects that Yoga does
    // not track (hit slop, fixed positioning, a static transform) changed
    // since. A subtree whose
    // Yoga node has no new layout, whose parent origin did not move and which
    // is not stale is skipped: its rects and AABB are what a full walk gives.
    float _lastParentX = 0.0f;
    float _lastParentY = 0.0f;
    bool _layoutRectsStale = true;
    static inline uint64_t s_layoutRectsVisited = 0;

    // Focus state
    bool _focusable = false;

    // Test/debug identification
    std::string _testId;

    // Native scroll state
    bool _scrollEnabled = false;
    float _scrollOffsetX = 0.0f;
    float _scrollOffsetY = 0.0f;
    float _contentWidth = 0.0f;   // Total scrollable content width
    float _contentHeight = 0.0f;  // Total scrollable content height

    // Custom titlebar support - marks region as window draggable
    bool _windowDraggable = false;

    // Pointer events mode (#630):
    //   "none"     = this element is ignored AND its subtree inherits that,
    //                unless a child explicitly sets "auto" (CSS-like).
    //   "box-none" = this element is ignored, children hit-test normally
    //                (React Native semantics; what a click-through wrapper
    //                around live controls wants).
    bool _pointerEventsNone = false;      // self transparent ("none" or "box-none")
    bool _pointerEventsBoxNone = false;   // children NOT transparent by inheritance
    bool _pointerEventsExplicit = false;  // true if JS explicitly set pointerEvents

    // Position: fixed - element positioned relative to viewport, ignores parent transforms/scroll
    bool _isPositionFixed = false;

    // SharedValue transform binding - allows transform to be driven by SharedValues
    // without going through React reconciliation. -1 means not bound.
    int64_t _sharedTranslateXId = -1;
    int64_t _sharedTranslateYId = -1;
    int64_t _sharedScaleId = -1;

    // Viewport culling — when enabled, children outside the visible area
    // (derived from SharedTransform + window size) are skipped during render.
    bool _viewportCullEnabled = false;
    float _viewportCullMargin = 100.0f;

    // Inherit the nearest viewportCull ancestor's cull bounds for this
    // element's own children. For zero-size pass-through grouping wrappers
    // (e.g. node-graph slot wrappers carrying a zIndex) that would otherwise
    // defeat per-child culling inside a viewportCull container.
    bool _inheritViewportCull = false;

    // Text in this subtree keeps its authored size whatever the OS text-size
    // factor (#889): set on node-graph-world, so board text follows the
    // board's zoom while app chrome follows the OS.
    bool _osTextScaleExempt = false;

    // z-index — stacking among siblings for paint AND hit-testing (higher on
    // top; ties keep document order). Layout (Yoga) is unaffected. The parent
    // keeps a lazily rebuilt stable-sorted view of _children; while no child
    // has a non-zero zIndex the view IS _children (zero cost).
    int32_t _zIndex = 0;
    bool _paintOrderDirty = false;
    bool _anyChildZIndex = false;
    std::vector<std::shared_ptr<Element>> _paintOrderCache;

    // Child list changed structurally — invalidate the paint-order view and
    // drop its shared_ptrs so removed children don't outlive their detach.
    void MarkChildListChanged() {
        _paintOrderDirty = true;
        _paintOrderCache.clear();
        MarkRenderDirty();  // a child came or went: this subtree paints differently
    }

    // retainLayer (#1116): this subtree draws from a picture the renderer
    // keeps, while nothing under it marks and the paint epoch holds. State
    // for BoxElement::Render: Dirty (a mark came: draw it), Settling (no mark
    // since the last frame: draw it and keep the picture), Snapshot (draw the
    // picture).
    enum class RetainState : uint8_t { Dirty, Settling, Snapshot };
    bool _retainLayer = false;
    mutable bool _retainMarked = true;
    RetainState _retainState = RetainState::Dirty;
    uint64_t _retainEpoch = 0;
    uint64_t _retainKey = 0;  // the renderer's picture (a serial, never reused)
    Rect _retainRect;

public:
    Element();
    virtual ~Element();

    // Concrete type tag (no-RTTI downcast on the binding hot path, #378).
    virtual ElementKind GetKind() const { return ElementKind::Element; }

    // Per-element registry for SharedValue lookups (set when element is created)
    void SetSharedValueRegistry(class AnimatedValueRegistry* registry);

    // Static viewport dimensions (set by App before each render frame).
    // Threading contract: only one App renders at a time (single-threaded rendering),
    // so the static is safe even with multiple App instances.
    static float s_viewportWidth;
    static bool s_scrollIsWheel;
    static float s_viewportHeight;
    static inline void (*s_renderDirtyHook)(void*) = nullptr;
    static inline void* s_renderDirtyContext = nullptr;
    static inline uint64_t s_paintEpoch = 1;
    static inline int s_retainLayerCount = 0;
    static inline std::vector<uint64_t> s_releasedRetainKeys;
    static void SetViewportSize(float width, float height);

    // The scene marks its own frame dirty (#760 phase 2). Every setter that
    // changes what is painted calls MarkRenderDirty(), so a change made from
    // anywhere (a reconciler commit, an imperative JS call, native code) is
    // drawn without relying on whatever woke the frame. The App that renders
    // installs the hook; same threading contract as s_viewportWidth.
    // Layout setters need no mark: they dirty Yoga, and App::Update lays out
    // (and redraws) whenever the Yoga tree is dirty.
    // scripts/check-element-setters.mjs gates that every setter marks, or
    // says why it does not.
    using RenderDirtyHook = void (*)(void* context);
    static void SetRenderDirtyHook(RenderDirtyHook hook, void* context);
    // Removes the hook only if `context` installed it.
    static void ClearRenderDirtyHook(void* context);
    // The mark is scoped (#1116): it also marks every retainLayer element at
    // or above this one, whose kept picture is then redrawn.
    void MarkRenderDirty() const;
    // A paint change no element can name (a texture written in place, a
    // binding's model, a SharedValue, a resize): the frame, and every kept
    // picture is redrawn.
    static void MarkAllPaintDirty();
    static uint64_t PaintEpoch() { return s_paintEpoch; }

    // Assign a painted value and mark the frame, only when it changed: a
    // setter called every frame with the same value must not repaint an idle
    // board.
    template <class T, class V>
    bool SetPainted(T& field, V&& value) const {
        if (field == value) return false;
        field = std::forward<V>(value);
        MarkRenderDirty();
        return true;
    }

    // Engine-only View prop (#1116): see _retainLayer.
    void SetRetainLayer(bool retain);
    bool IsRetainLayer() const { return _retainLayer; }
    static inline RetainStats s_retainStats;
    // While set, every retained layer draws its subtree and leaves its state
    // alone: the retain check's comparison frame (App::RenderRetainCheck).
    static inline bool s_retainBypass = false;
    // The retain check's eager mode: keep a picture after every draw that
    // marked nothing, so every quiet frame draws one and is compared.
    static inline bool s_retainEager = false;
    static int RetainLayerCount() { return s_retainLayerCount; }
    // Pictures whose element went away or stopped retaining, for App to
    // release before the next frame (an element never sees the renderer).
    static std::vector<uint64_t> TakeReleasedRetainKeys() { return std::exchange(s_releasedRetainKeys, {}); }

    // Non-copyable
    Element(const Element&) = delete;
    Element& operator=(const Element&) = delete;

    // Child management
    void AddChild(std::shared_ptr<Element> child);
    void InsertChildBefore(std::shared_ptr<Element> child, Element* beforeChild);
    void RemoveChild(Element* child);
    void RemoveAllChildren();
    // Hook fired when this element (or an ancestor) is detached from its
    // parent (JSX unmount). Subclasses override to drop renderer-side caches
    // keyed on `this` before the element becomes orphaned. Subclasses MUST
    // call Element::OnDetach() at the end so descendants are notified too.
    // See #218.
    virtual void OnDetach();
    const std::vector<std::shared_ptr<Element>>& GetChildren() const { return _children; }
    // Children in paint order: lowest zIndex first, ties keep document order.
    // Render iterates this forward; hit-testing iterates it in reverse so the
    // topmost-painted sibling wins. Returns _children directly (no copy, no
    // sort) while no child has a non-zero zIndex.
    const std::vector<std::shared_ptr<Element>>& GetPaintOrderedChildren();
    Element* GetParent() const { return _parent; }

    // z-index (paint/hit-test stacking among siblings; layout unaffected)
    int32_t GetZIndex() const { return _zIndex; }
    void SetZIndex(int32_t z);

    // Inherit the enclosing viewportCull container's bounds for own children
    // (pass-through grouping wrappers).
    bool InheritsViewportCull() const { return _inheritViewportCull; }
    void SetInheritViewportCull(bool inherit) { SetPainted(_inheritViewportCull, inherit); }

    // OS text-size exemption for this subtree (#889). The setter re-measures
    // the subtree's text when the flag changes.
    bool IsOsTextScaleExempt() const { return _osTextScaleExempt; }
    void SetOsTextScaleExempt(bool exempt);

    bool IsInactive() const { return _inactive; }
    void SetInactive(bool inactive) { _inactive = inactive; }
    // False when this element or an ancestor is exempt. Walks the parent
    // chain: text resolves it per measure and per style build, so a Text
    // mounted under an exempt View later needs nothing set on it.
    bool FollowsOsTextScale() const {
        for (const Element* e = this; e; e = e->_parent) {
            if (e->_osTextScaleExempt) return false;
        }
        return true;
    }

    // Layout
    void CalculateLayout(float width, float height);
    // Places this subtree from Yoga's layout, then fires the onLayout of each
    // element whose rect changed, in walk order, once the walk is done
    // (#1176): a handler sees a finished layout and may mount or unmount
    // anything, itself included, since nothing is being walked. An element
    // an earlier handler of the same pass took off this tree gets no event.
    void UpdateLayoutRects(float parentX, float parentY);
    // An input to this element's rects or AABB that Yoga does not see changed:
    // the next pass visits it and the path above it (#793).
    void MarkLayoutRectsStale();
    // Elements UpdateLayoutRects has visited since launch (test-only counter).
    static uint64_t LayoutRectsVisited() { return s_layoutRectsVisited; }
    const Rect& GetLayoutRect() const { return _layoutRect; }
    // Subtree AABB: bounding box of self + all descendants in absolute layout
    // coordinates. Valid after each UpdateLayoutRects pass.
    const Rect& GetSubtreeAABB() const { return _subtreeAbsAABB; }
    // True when the subtree AABB cannot bound this subtree (a SharedValue-bound
    // transform below): hit-testing and culling must not prune against it.
    bool IsSubtreeUnbounded() const { return _subtreeUnbounded; }
    // True when an input to the rects changed since the last pass; App then
    // runs a rects-only pass even when Yoga's layout is clean (#1001).
    bool LayoutRectsStale() const { return _layoutRectsStale; }
    YGNodeRef GetYogaNode() const { return _yogaNode; }
    // True when a node in this subtree changed something layout reads (a style
    // value, a child, a measured text) since the last layout pass.
    bool IsLayoutDirty() const;

    // Layout rect expanded by any visual effect (shadow, glow, blur). Default
    // is the layout rect itself; subclasses with effects override. Lets a
    // parent compositing-layer expand its bounds to enclose child effects
    // without a per-sibling dynamic_cast.
    virtual Rect GetEffectBounds() const { return _layoutRect; }
    // What this element draws and is hit on OUTSIDE its layout rect, in
    // absolute layout coordinates: a path's geometry, whose layout box is
    // 0x0 (#1001, #1002). Unioned into the ancestors' subtree AABB, not into
    // this element's own; BoxElement's viewport cull reads it for a 0x0
    // child (#1116).
    virtual Rect GetContentAABB() const { return Rect(); }

    // Full world transform matrix (accumulated from root through all ancestors)
    Mat3 GetWorldTransform() const;

    // Screen-space position (AABB of layout rect transformed by world matrix)
    Rect GetScreenRect() const;

    // Get rect relative to a specific ancestor element (or root if nullptr)
    // Useful for positioning dropdowns, tooltips, etc. relative to a container
    Rect GetLocalRect(Element* ancestor = nullptr) const;

    // Convert a screen-space point to local (element-relative) coordinates
    // Returns the point relative to this element's top-left corner
    Point ConvertPointFromScreen(float screenX, float screenY) const;

    // Check if this element has position: fixed
    bool IsPositionFixed() const { return _isPositionFixed; }
    void SetPositionFixed(bool fixed) { if (SetPainted(_isPositionFixed, fixed)) MarkLayoutRectsStale(); }

    // Yoga style setters
    void SetWidth(float v);
    void SetHeight(float v);
    void SetMinWidth(float v);
    void SetMinHeight(float v);
    void SetMaxWidth(float v);
    void SetMaxHeight(float v);
    void SetWidthPercent(float v);
    void SetHeightPercent(float v);
    void SetWidthAuto();
    void SetHeightAuto();

    // Computed layout getters (post-Yoga). Used by the animation system as
    // the starting value when a width/height transition begins — animation
    // interpolates from the last rendered size to the new style value.
    float GetWidth() const;
    float GetHeight() const;

    void SetPadding(Edge edge, float v);
    void SetPaddingPercent(Edge edge, float v);
    void SetMargin(Edge edge, float v);
    void SetMarginPercent(Edge edge, float v);
    void SetMarginAuto(Edge edge);

    void SetFlexDirection(FlexDirection dir);
    void SetJustifyContent(Justify j);
    void SetAlignItems(Align a);
    void SetAlignSelf(Align a);
    void SetAlignContent(Align a);
    void SetFlexWrap(FlexWrap wrap);
    void SetFlexGrow(float v);
    void SetFlexShrink(float v);
    void SetFlexBasis(float v);
    void SetFlexBasisPercent(float v);
    void SetFlexBasisAuto();

    void SetPosition(Position pos);
    void SetPositionValue(Edge edge, float v);
    void SetPositionPercent(Edge edge, float v);

    void SetGap(float v);
    void SetRowGap(float v);
    void SetColumnGap(float v);

    void SetAspectRatio(float v);
    void SetOverflow(Overflow overflow);

    // Interaction state
    bool IsHovered() const { return _hovered; }
    bool IsPressed() const { return _pressed; }
    bool IsEnabled() const { return _enabled; }
    void SetEnabled(bool enabled) { _enabled = enabled; }
    void SetHovered(bool hovered) { _hovered = hovered; }
    void SetPressed(bool pressed) { _pressed = pressed; }

    // Cursor style (empty = inherit/auto)
    const std::string& GetCursorStyle() const { return _cursorStyle; }
    void SetCursorStyle(const std::string& style) { _cursorStyle = style; }

    // Opacity
    float GetOpacity() const { return _opacity; }
    void SetOpacity(float opacity) { SetPainted(_opacity, std::clamp(opacity, 0.0f, 1.0f)); }

    // Hidden (React Offscreen / Suspense). Excludes this element and its
    // subtree from render and layout. SetHidden lives in Element.cpp because
    // it toggles the Yoga node's display between Flex and None.
    bool IsHidden() const { return _hidden; }
    void SetHidden(bool hidden);

    // Transform
    const Transform2D& GetTransform() const { return _transform; }
    // A transform is in the ancestors' subtree AABB (#1001): any change of
    // value restales the rects, so a turn from 90 to 45 degrees is hit where
    // it now draws.
    void SetTransform(const Transform2D& transform) { if (SetPainted(_transform, transform)) MarkLayoutRectsStale(); }
    void SetTransform(float tx, float ty, float sx, float sy, float rot, float skX, float skY, float ox, float oy) {
        Transform2D t;
        t.translateX = tx;
        t.translateY = ty;
        t.scaleX = sx;
        t.scaleY = sy;
        t.rotation = rot;
        t.skewX = skX;
        t.skewY = skY;
        t.originX = ox;
        t.originY = oy;
        SetTransform(t);
    }

    // Viewport culling — skip offscreen children during render
    void SetViewportCull(bool enabled, float margin = 100.0f);

    // SharedValue transform binding - bypasses React for transform updates
    void SetSharedTransform(int64_t translateXId, int64_t translateYId, int64_t scaleId) {
        const bool was = HasSharedTransform();
        SetPainted(_sharedTranslateXId, translateXId);
        SetPainted(_sharedTranslateYId, translateYId);
        SetPainted(_sharedScaleId, scaleId);
        // Binding or unbinding changes whether the ancestors may prune.
        if (was != HasSharedTransform()) MarkLayoutRectsStale();
    }
    bool HasSharedTransform() const {
        return _sharedTranslateXId >= 0 || _sharedTranslateYId >= 0 || _sharedScaleId >= 0;
    }
    // Get transform with SharedValue overrides applied (implemented in Element.cpp)
    Transform2D GetEffectiveTransform() const;

    // Clipping
    bool ClipsChildren() const { return _clipChildren; }
    void SetClipChildren(bool clip) { SetPainted(_clipChildren, clip); }

    // Hit testing expansion (for easier interaction with small elements)
    float GetHitSlop() const { return _hitSlop; }
    void SetHitSlop(float slop) { if (_hitSlop != slop) { _hitSlop = slop; MarkLayoutRectsStale(); } }

    // Overflow state affects whether children can be hit outside parent bounds
    bool IsOverflowVisible() const { return _overflowVisible; }

    // Legacy event handlers (kept for backward compatibility)
    void SetOnClick(std::function<void()> handler) { _onClick = std::move(handler); }
    void SetOnMouseEnter(std::function<void()> handler) { _onMouseEnter = std::move(handler); }
    void SetOnMouseLeave(std::function<void()> handler) { _onMouseLeave = std::move(handler); }

    // Check if element has click/press handlers (used for window drag region logic)
    bool HasClickHandler() const { return static_cast<bool>(_onClick) || static_cast<bool>(_onPointerDown); }

    void HandleClick();
    void HandleMouseEnter();
    void HandleMouseLeave();

    // Pointer event setters
    void SetOnPointerDown(std::function<void(PointerEvent&)> handler) { _onPointerDown = std::move(handler); }
    void SetOnPointerMove(std::function<void(PointerEvent&)> handler) { _onPointerMove = std::move(handler); }
    // A move's capture phase (#912): from the root down to the target, before
    // the bubbling handlers, so no stopPropagation below can hide the move.
    void SetOnPointerMoveCapture(std::function<void(PointerEvent&)> handler) { _onPointerMoveCapture = std::move(handler); }
    // A press's, the same way: an ancestor takes the press before anything
    // below it can (the board's Space pan).
    void SetOnPointerDownCapture(std::function<void(PointerEvent&)> handler) { _onPointerDownCapture = std::move(handler); }
    void SetOnPointerUp(std::function<void(PointerEvent&)> handler) { _onPointerUp = std::move(handler); }
    void SetOnPointerCancel(std::function<void(PointerEvent&)> handler) { _onPointerCancel = std::move(handler); }
    void SetOnPointerEnter(std::function<void(PointerEvent&)> handler) { _onPointerEnter = std::move(handler); }
    void SetOnPointerLeave(std::function<void(PointerEvent&)> handler) { _onPointerLeave = std::move(handler); }
    void SetOnLostPointerCapture(std::function<void(PointerEvent&)> handler) { _onLostPointerCapture = std::move(handler); }

    // Keyboard event setters
    void SetOnKeyDown(std::function<void(KeyboardEvent&)> handler) { _onKeyDown = std::move(handler); }
    void SetOnKeyUp(std::function<void(KeyboardEvent&)> handler) { _onKeyUp = std::move(handler); }

    // Scroll event setter. The handler returns true when it consumed the event;
    // false declines it (App::OnScroll keeps bubbling, and an entirely
    // unconsumed wheel falls through to zoom on Windows — see WinMain).
    void SetOnScroll(std::function<bool(float, float)> handler) { _onScroll = std::move(handler); }
    bool HasScrollHandler() const { return static_cast<bool>(_onScroll) || _scrollEnabled; }
    // True while App dispatches a mouse wheel's scroll rather than a
    // trackpad's: the JS event reports it as `wheel`, so a surface that
    // moves by its own content (a sheet's rows) can step a wheel notch by it.
    static bool ScrollIsWheel() { return s_scrollIsWheel; }
    static void SetScrollIsWheel(bool wheel) { s_scrollIsWheel = wheel; }

    // Magnify (pinch zoom) event setter
    void SetOnMagnify(std::function<void(float, float, float)> handler) { _onMagnify = std::move(handler); }
    bool HasMagnifyHandler() const { return static_cast<bool>(_onMagnify); }
    void DispatchMagnify(float magnification, float x, float y);

    // Layout event setter
    void SetOnLayout(std::function<void(LayoutEvent&)> handler) { _onLayout = std::move(handler); }

    // Event dispatch (handles bubbling)
    void DispatchPointerEvent(PointerEvent& event);
    // Runs the capture handlers of this element's ancestors, then its own,
    // root first. A capture handler that stops propagation ends the event.
    void DispatchPointerMoveCapture(PointerEvent& event) { DispatchPointerCapture(event, &Element::_onPointerMoveCapture); }
    void DispatchPointerDownCapture(PointerEvent& event) { DispatchPointerCapture(event, &Element::_onPointerDownCapture); }
    void DispatchPointerCapture(PointerEvent& event, std::function<void(PointerEvent&)> Element::* slot);
    virtual void DispatchKeyboardEvent(KeyboardEvent& event);
    bool DispatchScroll(float deltaX, float deltaY);  // returns true when consumed

    // Focus management
    bool IsFocusable() const { return _focusable; }
    void SetFocusable(bool focusable) { _focusable = focusable; }

    // Test/debug identification
    const std::string& GetTestId() const { return _testId; }
    void SetTestId(const std::string& testId) { _testId = testId; }

    // Native scroll support
    bool IsScrollEnabled() const { return _scrollEnabled; }
    void SetScrollEnabled(bool enabled) { _scrollEnabled = enabled; }

    // True when there's a non-zero scroll offset to apply in rendering/hit-testing.
    // Decoupled from scrollEnabled so programmatic SetScrollOffset() works even when
    // user scrolling is disabled (scrollEnabled=false).
    bool HasScrollOffset() const { return _scrollOffsetX != 0.0f || _scrollOffsetY != 0.0f; }
    void SetContentSize(float width, float height) {
        // Update content size and clamp scroll offset to valid range
        _contentWidth = width;
        _contentHeight = height;

        // Clamp scroll offset to new valid range (a clamp that moves it is painted)
        float maxScrollX = std::max(0.0f, _contentWidth - _layoutRect.width);
        float maxScrollY = std::max(0.0f, _contentHeight - _layoutRect.height);
        SetScrollOffset(std::clamp(_scrollOffsetX, 0.0f, maxScrollX),
                        std::clamp(_scrollOffsetY, 0.0f, maxScrollY));
    }
    float GetContentWidth() const { return _contentWidth; }
    float GetContentHeight() const { return _contentHeight; }
    float GetScrollOffsetX() const { return _scrollOffsetX; }
    float GetScrollOffsetY() const { return _scrollOffsetY; }
    void SetScrollOffset(float x, float y) {
        SetPainted(_scrollOffsetX, x);
        SetPainted(_scrollOffsetY, y);
    }

    // Custom titlebar support - marks region as window draggable
    bool IsWindowDraggable() const { return _windowDraggable; }
    void SetWindowDraggable(bool draggable) { _windowDraggable = draggable; }

    // Pointer events mode (#630), see the flags above. IsPointerEventsNone
    // answers "is this element itself transparent" (true for "none" AND
    // "box-none"); IsPointerEventsBoxNone distinguishes the two for the
    // inheritance decision in HitTesting.
    bool IsPointerEventsNone() const { return _pointerEventsNone; }
    bool IsPointerEventsBoxNone() const { return _pointerEventsBoxNone; }
    bool IsPointerEventsExplicit() const { return _pointerEventsExplicit; }
    void SetPointerEventsNone(bool none) { SetPointerEventsMode(none, false); }
    void SetPointerEventsMode(bool selfTransparent, bool boxNone) {
        _pointerEventsNone = selfTransparent;
        _pointerEventsBoxNone = selfTransparent && boxNone;
        _pointerEventsExplicit = true;
    }

    // Focus notifications (called by App when focus changes)
    virtual void OnFocus() {}
    virtual void OnBlur() {}

    // Hit testing - override for custom hit shapes (e.g., PathElement)
    // Default implementation uses rectangular bounds with hitSlop expansion
    // x, y are in screen-space coordinates
    virtual bool ContainsPoint(float x, float y) const;

    // True for text-editing elements (TextInputElement). Lets the platform layer
    // know a text editor holds focus so the native Edit menu (Cut/Copy/Paste/
    // Select All) routes to in-element text editing instead of graph commands.
    virtual bool IsTextInput() const { return false; }

    // True when this text-editing element has a non-empty selection. Drives
    // the Edit menu's Cut/Copy enabling while a text element is focused.
    virtual bool HasTextSelection() const { return false; }

    // Rendering (to be overridden)
    virtual void Render(IRenderer& renderer, ITextEngine& textEngine);

protected:
    // Per-element shared value registry (set when element is created, for multi-window support)
    class AnimatedValueRegistry* _sharedValueRegistry = nullptr;

    // Access shared value registry from subclasses (for viewport culling in BoxElement)
    class AnimatedValueRegistry* GetSharedValueRegistry() const { return _sharedValueRegistry; }
};

} // namespace magerie
