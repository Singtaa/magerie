# Input

Input handling: hit testing, pointer events, and keyboard events.

## Files

### `PointerEvent.h`
Defines the `PointerEvent` struct for unified mouse/touch/stylus input.

**Properties**:
- `x`, `y` - Window-relative position (logical points)
- `offsetX`, `offsetY` - Target-element-relative position
- `containerX`, `containerY` - Position relative to the current handler (recomputed while bubbling); `scrollX`, `scrollY` - accumulated ancestor scroll
- `pointerId` - Unique ID for multi-touch support
- `pointerType` - Mouse, Touch, or Pen
- `button` - Button that triggered event (0=left, 1=middle, 2=right)
- `buttons` - Bitmask of all pressed buttons
- `modifiers` - Bitmask of modifier keys (Shift, Ctrl, Alt, Meta)
- `pressure` (0-1), `tiltX`, `tiltY` (normalized -1..1, not W3C degrees), `twist` (0-359) - Stylus properties
- `timestamp` - Seconds on a monotonic platform clock (0 when unstamped); only deltas within a stroke matter

**Event Types**: Down, Move, Up, Cancel, Enter, Leave, LostCapture (capture stolen by the OS)

### `KeyboardEvent.h`
Defines the `KeyboardEvent` struct for keyboard input.

**Properties**:
- `key` - Character produced ("a", "Enter", "ArrowUp")
- `code` - Physical key code ("KeyA", "Enter", "ArrowUp")
- `modifiers` - Bitmask of modifier keys
- `repeat` - True if key held down (repeat event)

**Event Types**: Down, Up

### `HoldKey.h` / `HoldKey.cpp`
The key held to talk (Voice Notes): offered to one handler before anything else hears it, a tap handed back to its usual way on the way up, Esc taken while it is held, and any other key its handler takes during a hold. No JS and no window in it: `App` offers it every key, `HoldKeyBindings.cpp` is its handler's door to JS.

### `ExternalDrag.h`
A drag from another app over the window (a Finder file on its way to the board), as the platform's drag destination hands it to `App::OnExternalDrag`: the phase (enter, move, exit), the pointer, the operation the window answered, the item count, and on enter the items' images. AppKit sends no pointer events while it runs, so this is the only account of the pointer then; Record Mode records it (`docs/design/record-mode.md`, "A drag from another app"). The drop still comes through `App::OnFileDrop`.

### `InputDispatch.h`
The kinds of native input dispatch to JS (#784): hover, focus, pointer, click, lost capture, modifier, key, text input, scroll, magnify, file drop, menu command, and one agent server request (#712: not input, but the same native-to-JS entry, so the same one-batch rule; `MCPBindings` runs the request handler through it). `App::RunInputDispatch(kind, fn)` runs each one inside one React batch (the JS runner `js/src/reconciler/renderer.ts` registers), so the handlers one dispatch reaches render once, at its end. The `App::On*` entry points use it per step. Platform code that hands input straight to an element (Windows IME, the macOS text input client) wraps that call in it too. The rule and its consequences: `js/src/reconciler/README.md` § "One React batch per input dispatch".

### `HitTesting.h` / `HitTesting.cpp`
Static utility class for hit testing operations.

**Methods**:

```cpp
static Element* HitTest(std::shared_ptr<Element> root, float x, float y)
```
Finds the deepest element at the given coordinates.

```cpp
static std::vector<Element*> HitTestAll(std::shared_ptr<Element> root, float x, float y)
```
Returns all elements at the given point, from root to deepest (the "hover path").

```cpp
static bool UpdateHoverState(std::shared_ptr<Element> root, float x, float y,
                             std::vector<Element*>& previousHoverPath,
                             float pointerX = 0, float pointerY = 0)
```
Updates hover state for all elements in the path. Also dispatches `PointerEnter` events to elements newly entering the path and `PointerLeave` events to elements exiting. Returns true if state changed.

`HitTestWithClip` / `HitTestAllWithClip` are the recursive workers. Children are tested in reverse paint order (`zIndex` first, then document order), and `pointerEvents` `"none"` / `"box-none"` are honoured.

**Note**: The path-based approach ensures that hovering over a child element does not trigger Leave on the parent - matching CSS `:hover` behavior.

## Hit Area Expansion (hitSlop)

All elements support `hitSlop` - a property that expands the hit testing area beyond the visual bounds. This makes small elements easier to interact with.

```tsx
<View
    style={{
        width: 12,
        height: 12,
        hitSlop: 8,  // Expands hit area by 8px in all directions
    }}
    onPointerDown={() => console.log("Click!")}
/>
```

The visual size remains 12x12, but clicks/hovers within 8px of the element's edge will still register.

## Overflow and Child Hit Testing

Hit testing respects the `overflow` property:

- **`overflow: "visible"` (default)** - Children outside parent bounds ARE hittable
- **`overflow: "hidden"`** - Children outside parent bounds are NOT hittable (clipped)

```tsx
<View style={{ width: 50, height: 50, overflow: "visible" }}>
    <View
        style={{ position: "absolute", left: 60, width: 30, height: 30 }}
        onPointerDown={() => console.log("Child clicked!")}  // Works!
    />
</View>
```

## Event Flow

```
Platform (macOS/Windows)
    ↓ captures NSEvent/Win32 message
App::OnPointerEvent()
    ↓ hit tests, calculates offsetX/Y, generates Enter/Leave
App::RunInputDispatch(kind, ...)
    ↓ one React batch per step (InputDispatch.h)
Element::DispatchPointerEvent()
    ↓ calls handler, bubbles to parent
QuickJS callback
    ↓ creates JS event object
React component handler
```

**Pass-through (#1017).** An `onPointerUp` handler that calls `e.passThrough()` hands its press to whatever is under its element: after the up, `App::ReplayPressBelow` replays the last real down and an up at the down's point (same button, pointer id and modifiers), hit-testing with that element's subtree left out (`HitTesting::HitTest`'s `skip`). Once: a replayed up that asks again is not replayed. Only the element holding the press (the capture, else the pressed element) or one of its ancestors may ask; any other asker is ignored, with one stderr line per run. Chrome that takes a drag but lets a tap through captures on the down as usual and decides on the up (the member box's pivot dot, `lasso/TransformOverlay.tsx`). Pinned by `js/tests/pointer-pass-through.test.tsx`.

## Usage

```tsx
<View
    onPointerDown={(e) => {
        console.log(`Click at window (${e.x}, ${e.y})`)
        console.log(`Offset in element (${e.offsetX}, ${e.offsetY})`)
        if (e.shiftKey) console.log("Shift held")
        if (e.button === 2) console.log("Right click")
        e.stopPropagation()
    }}
    onPointerEnter={() => setHovered(true)}
    onPointerLeave={() => setHovered(false)}
    onKeyDown={(e) => {
        if (e.key === "Delete") deleteItem()
    }}
    focusable={true}
/>
```
