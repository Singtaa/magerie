# ReorderableList

Vertical drag-to-reorder list components with fixed-height items.

## Components

### ReorderableList

Non-scrolling list. Items are rendered in flow with a fixed `itemHeight`.

```tsx
import { ReorderableList } from "./components/reorderable-list"

const [items, setItems] = useState(["A", "B", "C", "D"])

function handleReorder(from: number, to: number) {
    const next = [...items]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved)
    setItems(next)
}

<ReorderableList
    data={items}
    itemHeight={40}
    renderItem={({ item, isDragging }) => (
        <View style={{ height: 40, backgroundColor: isDragging ? "#444" : "#222" }}>
            <Text>{item}</Text>
        </View>
    )}
    onReorder={handleReorder}
/>
```

### ScrollableReorderableList

Scrollable variant with auto-scroll at edges during drag. Requires `viewportHeight`.

```tsx
<ScrollableReorderableList
    data={items}
    itemHeight={40}
    viewportHeight={300}
    renderItem={({ item }) => (
        <View style={{ height: 40 }}>
            <Text>{item}</Text>
        </View>
    )}
    onReorder={handleReorder}
/>
```

### Drag Handles

Pass `dragHandle={true}` to restrict drag initiation to a handle element. The `renderItem` callback receives `dragHandleProps` to spread onto your handle:

```tsx
<ReorderableList
    data={items}
    itemHeight={40}
    dragHandle={true}
    renderItem={({ item, dragHandleProps }) => (
        <View style={{ flexDirection: "row", height: 40 }}>
            <View {...dragHandleProps} style={{ width: 24 }}>
                <Text>=</Text>
            </View>
            <Text>{item}</Text>
        </View>
    )}
    onReorder={handleReorder}
/>
```

## Architecture

```
types.ts                          -- Shape file (public + internal types)
useReorderDrag.ts                 -- Core drag hook (state machine)
useAutoScroll.ts                  -- Timer-based auto-scroll (scrollable only)
ReorderableList.tsx               -- Non-scrolling variant
ScrollableReorderableList.tsx     -- Scrolling variant
ReorderableItem.tsx               -- Memoized item wrapper
```

## Drag Pattern

Uses ghost+overlay:

1. **Ghost**: Dragged item becomes invisible (`opacity: 0`) but keeps its layout slot
2. **Overlay**: Absolute-positioned copy follows the cursor vertically
3. **Displacement**: Other items shift via `transform: translateY` with `transition: transform 150ms`
4. **Settling**: After drag ends, 150ms timer allows transitions to play before state resets

## State Machine

```
idle -> pending (pointer down, tracking threshold)
     -> dragging (5px `DRAG_THRESHOLD` crossed, overlay visible)
     -> settling (pointer up, 150ms `SETTLE_DURATION` transition period)
     -> idle
```

## Dependencies

- `../../styles` - PointerEvent, ViewStyle, StyleProp
- `../../primitives` - View component
