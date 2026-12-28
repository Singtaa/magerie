# Flexbox Layout Patterns

Understanding how `flex` and `alignItems` interact is crucial for correct layouts.

## The Problem: Fixed Height in Row Containers

When a component has explicit `height` but should fill available width in a row:

```tsx
// Strip has height: 40 but no width - how to fill horizontal space?

// WRONG - Strip won't fill width (sizes to content)
<View style={{ flexDirection: "row" }}>
    <View style={{ width: 70 }} />
    <Strip items={items} />  {/* Width = content width only */}
</View>

// OPTION 1: Add flex: 1 to component (via a `fill` prop)
<View style={{ flexDirection: "row" }}>
    <View style={{ width: 70 }} />
    <Strip items={items} fill />  {/* flex: 1 -> fills remaining width */}
</View>

// OPTION 2: Wrapper approach (works for any component)
<View style={{ flexDirection: "row" }}>
    <View style={{ width: 70 }} />
    <View style={{ flex: 1 }}>  {/* Wrapper takes remaining width */}
        <Strip items={items} />  {/* Stretches via default alignItems */}
    </View>
</View>
```

## Why the Wrapper Works

1. Parent row distributes horizontal space - wrapper gets `flex: 1` worth
2. Wrapper is column (default) with `alignItems: "stretch"` (Yoga default)
3. Child stretches horizontally to fill wrapper width
4. Child's explicit `height: 40` is preserved

## Key Flexbox Rules

| Container Direction | `flex: 1` affects | `alignItems: stretch` affects |
|---------------------|-------------------|-------------------------------|
| Row (`flexDirection: "row"`) | Width (main axis) | Height (cross axis) |
| Column (default) | Height (main axis) | Width (cross axis) |

## Component Design Pattern

For components that should optionally fill space, add a `fill` prop:

```tsx
interface MyComponentProps {
    fill?: boolean  // When true, expand to fill available space
}

function MyComponent({ fill }: MyComponentProps) {
    return (
        <View style={{
            flex: fill ? 1 : undefined,
            height: 40,  // Fixed height preserved
        }}>
            {/* content */}
        </View>
    )
}
```

Usage:
- `<MyComponent />` - intrinsic size based on content
- `<MyComponent fill />` - expands to fill parent's main axis

`fill` is a component prop, not a style prop; it only exists where a component declares it (no shipped component does today; the wrapper works everywhere).

## Gotcha: Height Collapse with Nested Flex Containers

When using `alignItems: "center"` on a row, children are sized to their content on the cross axis (height). If you nest flex containers without explicit heights, the height can collapse to near-zero:

```tsx
// BAD - Middle wrapper collapses to ~1px height
<View style={{ flexDirection: "row", height: 28, alignItems: "center" }}>
    <View style={{ flex: 1 }}>                    {/* No height! */}
        <View style={{ flex: 1, height: 22 }}>    {/* Has height, but parent collapsed */}
            <TextInput style={{ flex: 1 }} />
        </View>
    </View>
</View>

// GOOD - Remove unnecessary wrapper
<View style={{ flexDirection: "row", height: 28, alignItems: "center" }}>
    <View style={{ flex: 1, height: 22 }}>
        <TextInput style={{ flex: 1 }} />
    </View>
</View>

// GOOD - Or add explicit height to wrapper
<View style={{ flexDirection: "row", height: 28, alignItems: "center" }}>
    <View style={{ flex: 1, height: 22 }}>        {/* Explicit height */}
        <View style={{ flex: 1 }}>
            <TextInput style={{ flex: 1 }} />
        </View>
    </View>
</View>
```

**Why this happens**: With `alignItems: "center"`, children shrink to their intrinsic content size on the cross axis. A View with only `flex: 1` (no height, no content) has zero intrinsic height, so it collapses before its children are measured.

**Rule of thumb**: In a row with `alignItems: "center"`, every ancestor of content that needs height must either:
1. Have explicit `height`
2. Have content with intrinsic height (like Text)
3. Not exist (remove unnecessary wrappers)
