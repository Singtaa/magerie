# Divider

Draggable divider for resizing adjacent panels.

## Usage

```tsx
import { ResizableDivider } from "../components/divider"

const [width, setWidth] = useState(280)

<View style={{ flexDirection: "row" }}>
    <Sidebar width={width} />
    <ResizableDivider
        direction="vertical"
        size={width}
        onSizeChange={setWidth}
        minSize={180}
        maxSize={500}
    />
    <MainContent />
</View>
```

## Props

| Prop | Type | Default | Description |
|------|------|---------|-------------|
| `direction` | `"vertical" \| "horizontal"` | required | Drag axis |
| `size` | `number` | required | Current panel size |
| `onSizeChange` | `(size: number) => void` | required | Size change callback |
| `minSize` | `number` | `100` | Minimum size |
| `maxSize` | `number` | `800` | Maximum size |
| `thickness` | `number` | `6` | Divider bar thickness |

## Dependencies

- `theme`: Uses theme colors for visual states
