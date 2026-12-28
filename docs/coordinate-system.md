# Coordinate System

This document explains how coordinates flow through Magerie's UI engine, from layout to screen space.

## Coordinate Spaces

### 1. Layout Rect (Local Coordinates)

The **layout rect** is computed from Yoga (Flexbox): the Yoga offset from the parent, accumulated down the tree, so it is root-relative layout position.

```cpp
// Element.h
Rect _layoutRect;  // {x, y, width, height}: parent's _layoutRect origin + Yoga left/top
```

- `x`, `y` are the parent's `_layoutRect.x/y` plus this element's Yoga `left`/`top` (fixed elements: Yoga `left`/`top` alone). `onLayout` still reports the parent-relative Yoga values
- Does NOT include transforms or scroll offsets
- Updated during `UpdateLayoutRects()` after Yoga layout pass

### 2. Transform

Each element can have a **transform** applied:

```cpp
// Element.h; struct in src/core/Types.h
Transform2D _transform;  // {translateX, translateY, scaleX, scaleY, rotation, skewX, skewY, originX, originY}
```

- Applied on top of layout rect, about `transformOrigin` (`originX/Y` are 0-1 fractions, default 0.5)
- Used for animations, drag offsets, zoom/pan (`SharedTransform`)
- Children inherit parent transforms

### 3. Scroll Offset

Scrollable containers have a **scroll offset** that shifts their children:

```cpp
// Element.h (for scrollable elements)
float _scrollOffsetX = 0.0f;
float _scrollOffsetY = 0.0f;
```

- Only affects children, not the scrollable element itself
- Children are visually shifted by `-scrollOffset` (scroll down = negative Y offset)
- Applied AFTER transforms in the parent chain

### 4. Screen Rect (Screen Coordinates)

The **screen rect** is the element's final position in window coordinates. It is computed by composing a `Mat3` world transform from the parent chain, then transforming `_layoutRect` through it:

```cpp
Mat3 Element::GetWorldTransform() const {
    // parent.world * parent.scroll * this.local
    if (!_parent || _isPositionFixed) {
        return GetEffectiveTransform().ToMatrix(_layoutRect);
    }
    Mat3 worldMatrix = _parent->GetWorldTransform();
    if (_parent->HasScrollOffset()) {
        Transform2D scroll{ -_parent->GetScrollOffsetX(), -_parent->GetScrollOffsetY() };
        worldMatrix = worldMatrix * scroll.ToMatrix(_parent->_layoutRect);
    }
    return worldMatrix * GetEffectiveTransform().ToMatrix(_layoutRect);
}

Rect Element::GetScreenRect() const {
    return GetWorldTransform().TransformRect(_layoutRect);
}
```

`HasScrollOffset()` (not `IsScrollEnabled()`) is checked so programmatic `SetScrollOffset()` works even when `scrollEnabled=false`. Fixed-position elements skip the parent chain entirely.

### 5. Position Types

Elements can have different positioning modes:

| Position | Behavior |
|----------|----------|
| `relative` | Normal flow, layout rect relative to parent (default) |
| `absolute` | Removed from flow, positioned relative to parent's content area |
| `fixed` | Removed from flow, positioned relative to viewport (ignores parent transforms/scroll) |

**Fixed positioning** is useful for:
- Dropdown menus that need to appear at exact screen coordinates
- Tooltips and popovers
- Modal overlays

```tsx
// Fixed element at screen position (100, 50)
<View style={{ position: "fixed", left: 100, top: 50 }}>
    <Text>I'm at viewport coords 100, 50</Text>
</View>
```

### 6. Coordinate Conversion Utilities

Two methods help convert between coordinate systems:

```cpp
// Get rect relative to an ancestor (or viewport if nullptr)
Rect GetLocalRect(Element* ancestor = nullptr) const;

// Convert screen point to element-local coordinates
Point ConvertPointFromScreen(float screenX, float screenY) const;
```

**Usage in JS:**
```tsx
// Get element position relative to a container
const rect = element.getLocalRect(containerElement)

// Convert screen coords to element-local
const localPoint = container.convertPointFromScreen(screenX, screenY)
```

## Transformation Pipeline

```
┌─────────────────────────────────────────────────────────────────┐
│                        Layout Pass                               │
│  Yoga computes _layoutRect for each element                     │
│  Fixed elements: layoutRect = {left, top} (viewport-relative)   │
│  Other elements: layoutRect = parent + {left, top}              │
└─────────────────────────────────────────────────────────────────┘
                              ↓
┌─────────────────────────────────────────────────────────────────┐
│                     Screen Rect Calculation                      │
│  Fixed: _layoutRect + own transform (skip parent chain)         │
│  Other: _layoutRect + own transform + parent transforms - scroll│
└─────────────────────────────────────────────────────────────────┘
                              ↓
┌─────────────────────────────────────────────────────────────────┐
│                        Rendering                                 │
│  Uses screen rect + renderer transform stack                    │
└─────────────────────────────────────────────────────────────────┘
                              ↓
┌─────────────────────────────────────────────────────────────────┐
│                       Hit Testing                                │
│  Fixed: uses viewport coords directly                           │
│  Other: accumulates parent offsets and scroll                   │
└─────────────────────────────────────────────────────────────────┘
```

## Where Coordinates Are Used

### Rendering (BoxElement.cpp, etc.)

The renderer's transform stack mirrors `GetWorldTransform()`. Each element pushes its own transform, then (if scrolling) a `(-scrollOffsetX, -scrollOffsetY)` translation in parent-child-local space, before recursing into children. `BoxElement::Render` also opens a compositing layer when `opacity < 1` with children, or when `blur`, `backdropBlur`, `maskTexture` or a `blendMode` is set.

### Hit Testing (HitTesting.cpp)

`HitTesting::HitTestWithClip` walks the tree top-down with an accumulated `Mat3` transform (parent world × parent scroll × this local). Children invert the transform to convert the screen-space `(x, y)` query into element-local space, test against `_layoutRect`, and recurse. `pointerEvents: "none"` is honored at each level: the element itself is skipped and its children inherit the transparency unless one sets `"auto"` (CSS spec). `"box-none"` skips the element only; children are walked with no inherited transparency.

### Pointer Events (src/core/app/AppInput.cpp)

`App::OnPointerEvent` receives `event.x, event.y` in screen coordinates, calls `HitTesting::HitTest` to find the target element (or uses the captured element for move/up events during a drag), and computes `event.offsetX/offsetY` as `event.x - target->GetLayoutRect().x` (the target's Yoga rect, not its screen rect). JS handlers also receive `event.containerX/containerY` (relative to the handler element, recalculated at each bubble step) and `event.scrollX/scrollY` (sum of scroll offsets on descendants the event has already passed during bubbling). Field definitions: `src/core/input/PointerEvent.h`. See [drag-patterns.md](drag-patterns.md).

## Common Pitfalls

### 1. Forgetting Scroll Offset

When implementing new features that involve coordinates, remember:

- **Rendering**: Push scroll transform before rendering children
- **Hit Testing**: Subtract scroll offset when calculating child positions
- **GetScreenRect**: Subtract parent scroll offsets in the parent chain

### 2. Transform vs Layout

Don't confuse:
- `_layoutRect` - Position from Yoga layout (static)
- `_transform` - Additional offset (dynamic, for animations/drags)

To get the visual position, you need both.

### 3. Parent vs Child Scroll

Scroll offset only affects **children** of the scrollable element, not the element itself:

```
ScrollContainer (scrollOffset = 100)
├── Child1 (visually shifted up by 100)
├── Child2 (visually shifted up by 100)
└── Child3 (visually shifted up by 100)
```

The ScrollContainer's own position is unaffected by its scroll offset.

## Testing Coordinates

When testing hit testing or pointer events with scroll:

```tsx
test("hit testing with scroll offset", () => {
    // 1. Mount scrollable container with items
    // 2. Scroll by some amount (deltaX, deltaY); injectScroll(x, y, dx, dy) takes screen coords instead
    magerie.injectScrollOnElement(testId, 0, -100)  // Scroll down 100px
    magerie.flushLayout()

    // 3. Click and verify correct element is hit
    magerie.injectClick(x, y)
    expect(selectedId).toBe(expectedId)
})
```

Signatures: `js/src/magerie-testing.d.ts`; full list in [testing-api.md](testing-api.md).

## Related Files

- `src/core/Types.h` - `Transform2D`, `Mat3`
- `src/core/elements/Element.h` - Layout rect, transform, scroll offset
- `src/core/elements/Element.cpp` - GetWorldTransform(), GetScreenRect(), UpdateLayoutRects()
- `src/core/input/HitTesting.cpp` - Hit testing with coordinate transforms
- `src/core/input/PointerEvent.h` - x/y, offsetX/Y, containerX/Y, scrollX/Y
- `src/core/app/AppInput.cpp` - OnPointerEvent, capture, offset calculation
- `src/core/elements/BoxElement.cpp` - Rendering with scroll transforms
