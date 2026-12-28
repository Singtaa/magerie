# Drag & Pointer Patterns

Patterns for implementing drag operations and handling pointer events correctly.

## Pointer Event Coordinates

There are THREE coordinate systems in pointer events. Using the wrong one causes visual elements to be offset from the cursor:

| Property | Relative To | Use Case |
|----------|-------------|----------|
| `e.x, e.y` | Screen origin (0,0 = top-left of window) | Double-click detection, global positioning |
| `e.containerX, e.containerY` | Handler element (element with onPointerDown/Move/Up) | **Rendering elements inside the handler** |
| `e.offsetX, e.offsetY` | Target element (deepest element hit) | Rarely useful - jumps when cursor crosses children |
| `e.scrollX, e.scrollY` | Cumulative ancestor scroll offset along the bubble path | Content position inside a scroller: `contentY = containerY + scrollY` |

Field definitions: `src/core/input/PointerEvent.h`; JS type `PointerEvent` in `js/src/styles/types.ts`.

**THE RULE: If you're rendering a positioned element (selection box, drag preview, tooltip) inside a container, use `containerX/containerY`.**

```tsx
// WRONG: Selection box will be offset by container's screen position
const handlePointerDown = (e) => {
    setBoxStart({ x: e.x, y: e.y })  // Screen coords - BAD!
}

// CORRECT: Selection box follows cursor exactly
const handlePointerDown = (e) => {
    setBoxStart({ x: e.containerX, y: e.containerY })  // Container coords - GOOD!
}
```

### Self-verification checklist:
1. Am I rendering a visual element (box, line, preview) inside a container?
2. If yes -> use `containerX/containerY` for positioning
3. After implementing, **visually verify** the element follows the cursor exactly
4. If there's an offset -> you used the wrong coordinate system

### Why `e.offsetX/e.offsetY` don't work for drags:
- They are relative to the *target* element (deepest element hit), not the handler
- They are fixed when event is dispatched and don't change during bubbling
- When cursor moves over children, values jump erratically

### Inside zoomable board UI: `localPointer`, not `containerX/Y`

`containerX/Y` are SCREEN pixels measured from the handler's screen rect. Node UI lives in the world layer, which the board zoom scales, so at any zoom but 100% a screen distance is not a layout distance. Code that turns the pointer into a row (`y / ROW_H`), a time (`x / pxPerSecond`) or a layout position must use `localPointer(e)` (`js/src/utils/pointer.ts`), which maps the pointer through the element's full transform with the native `convertPointFromScreen`. The bug it prevents (5 Oct 2026, hero-video prep): a Frame Contents click selected the row above, a Keyframes ruler press landed at half the time, a Layers reorder moved one row for two. Deltas in screen px are fine when divided by the live scale (`getScale()`), as the Keyframes key drag does. Pinned in `js/tests/board-pointer-at-zoom.test.tsx`.

**Debugging tip:** If a rendered element appears offset from the cursor by a fixed amount (like 20px), you're using screen coordinates (`e.x/e.y`) instead of container coordinates (`e.containerX/e.containerY`). The offset equals the container's position on screen.

## Stale Closure in Pointer Handlers

Pointer events fire synchronously before React re-renders. If you check state in `onPointerMove` that was set in `onPointerDown`, you'll get the old value:

```tsx
// BAD: isDragging is stale in onPointerMove
const [isDragging, setIsDragging] = useState(false)
const onPointerDown = () => setIsDragging(true)
const onPointerMove = () => { if (isDragging) { /* never runs! */ } }

// GOOD: Use ref for immediate access, state for re-renders
const isDraggingRef = useRef(false)
const [isDragging, setIsDragging] = useState(false)
const onPointerDown = () => { isDraggingRef.current = true; setIsDragging(true) }
const onPointerMove = () => { if (isDraggingRef.current) { /* works! */ } }
```

## Preventing Child Interference During Drags

Drag operations (box selection, connection drag, etc.) need TWO mechanisms:

### 1. Pointer Capture
Routes all pointer events to the capturing element, preventing children from stealing move/up events:

```tsx
const handlePointerMove = (e) => {
    if (shouldStartDrag(e)) {
        e.currentTarget.setPointerCapture()   // or magerie.findElementByTestId(id)?.setPointerCapture?.()
        setIsDragging(true)
    }
}

const handlePointerUp = (e) => {
    e.currentTarget.releasePointerCapture()
    setIsDragging(false)
}
```

- Call `setPointerCapture()` **synchronously inside the handler**, not in a `useEffect`; otherwise events leak to siblings mid-drag.
- Native surface: `setPointerCapture()` / `releasePointerCapture()` / `hasPointerCapture()` on every element (`src/core/scripting/bindings/ElementPrototypeBase.cpp`).
- **Every capture needs an `onLostPointerCapture` on the same element (#500).** When the OS takes the capture mid-drag (alt-tab, a modal), no pointer-up comes. A gesture that streamed interim values COMMITS what it reached as final there (sliders, resize, rotate, curve points); a gesture that never touched the graph may REVERT (node move). Either way the drag ref must disarm, or a later plain hover keeps dragging. A dangling interim stream also leaves a merge gesture open in `useGraphHistory`, and the next unrelated action finalizes it against a stale before-graph. `Pressable` forwards the prop (and clears its pressed look). Tests drive it with `magerie.injectPointerCaptureLoss()`; template: `js/tests/capture-loss-finalizers.test.tsx`.

### 2. Disable Child Pointer Events
Prevents hover effects on children during drag:

```tsx
<View style={{ pointerEvents: isDragging ? "none" : "auto" }}>
    {/* Nodes, ports, buttons - won't show hover during drag */}
</View>
```

- `pointerEvents` goes in `style`, not as a JSX prop.
- Three modes since #630: `"none"` = element + subtree transparent unless a child sets `"auto"`; `"box-none"` = element transparent, children hit-test normally; `"auto"`. A click-through wrapper around live controls wants `"box-none"`.
- `useDrag` (`js/src/node-graph/hooks/useDrag.ts`) does both steps for you: it captures on start, releases on end, and returns `dragChildStyle` (`{ pointerEvents: isDragging ? "none" : "auto" }`) to spread onto the child container.

### Why both are needed:
- Pointer capture only affects pointer move/up/down events
- Hover enter/leave events are triggered by hit testing during pointer moves
- Even with capture, hit testing still fires hover events on children
- `pointerEvents: "none"` prevents hit testing from reaching children

## Seeing Every Move: `onPointerMoveCapture`

A move reaches an ancestor's `onPointerMove` only by bubbling, and any handler below can stop it: the shared `Slider` stops every move over it, hover included. An element that must follow the pointer over its whole subtree, whatever is under it, takes `onPointerMoveCapture` (#912): native runs those from the root down to the target before the bubbling handlers, so nothing below can hide the move (a capture handler that stops it ends the event, as on the web). The board tracks the pointer there: the brush ring's position, what a press would reach (`e.isPressTarget`), and where Tab adds. What a press reaches can also change under a still pointer (a panel opens from the keyboard, a hover reveals a control, a tool switch stands a node's body down): App's hover walk re-reads it, and when it changed runs the capture handlers again at the pointer, capture phase only (`App::RefreshPressTarget`). Tests reach that walk with `magerie.forceRender()`. Per-move work still goes in `onPointerMove`; keep a capture handler to reading where the pointer is.

A control that takes a drag but should let a tap reach what is under it captures on the down as usual and, on an up with no drag, calls `e.passThrough()` (#1017): native replays the press, a down and an up at the down's point with its modifiers, below that element, so the board's own click rules run there, double-click included. The member box's pivot dot is the one user (`lasso/TransformOverlay.tsx`); a press on anything that never asks dispatches as before.

## Which Button Drags

Only the left button selects-and-drags, scrubs, draws or starts a wire: a right or middle press must not select or drag objects. Start every press-to-drag handler with `if (!isPrimaryPress(e)) return` (`components/contextClick.ts`), before any `stopPropagation`, so the press goes on up:

- **Right** opens a menu. Where a press picks something (a Frame member, a Contents row), the right press picks it on the down when it isn't picked yet, and never drags; its up leaves a multi-selection whole. The board, a node's shell or the lasso box opens the menu.
- **Middle** pans the board wherever it starts: the board takes it in `onPointerDownCapture` (`hooks/useNodeGraphPointerHandlers.ts`), as it takes Space, before anything below sees it. An element with a middle drag of its own registers with `useMiddlePanOwner(testID)` (`node-graph/middlePanOwners.ts`), and the board leaves a middle press over it alone: a Video Timeline's lanes and ruler pan its time (#418). Outside the board (a popover in the app overlay) a middle press reaches the handler, so the gate still matters there.

Pinned in `js/tests/pointer-buttons.test.tsx`.

## Per-Move Work Must Not Re-Render the Board

A gesture that calls `setState` on every pointer move rebuilds the whole node graph per frame (the #267 regression). Pattern: per-move data lives in a ref, `setState` fires only at gesture start/end (mounting an isolated layer), and the handler bumps that layer's `bumpRef` so only it re-renders.

**Reference:** `js/src/node-graph/hooks/useBoxSelect.ts` (box selection), `useDrag.ts` (generic drag), `useConnectionDrag.ts` (port-to-port).
