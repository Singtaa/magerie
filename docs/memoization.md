# React Memoization Patterns

`React.memo()` only prevents re-renders if ALL props have stable references. A single unstable prop defeats memoization entirely.

## Unstable Callbacks

```tsx
// BAD: callback recreated every render because `selection` object changes
const handleSelect = useCallback((id: string) => {
    selection.handleClick(id)
}, [selection])  // selection changes = new callback = memo defeated

// GOOD: use ref to read current value without dependency
const selectionRef = useRef(selection)
selectionRef.current = selection

const handleSelect = useCallback((id: string) => {
    selectionRef.current.handleClick(id)
}, [])  // empty deps = stable callback = memo works
```

## Inline Objects

```tsx
// BAD: new object every render defeats memo
<MemoizedChild config={{ dropTargetId: state.dropTargetId }} />

// GOOD: memoize the object
const config = useMemo(() => ({ dropTargetId: state.dropTargetId }), [state.dropTargetId])
<MemoizedChild config={config} />
```

## Stable Callbacks in Hooks

```tsx
function useMyHook(options) {
    const { onCallback, data } = options

    const dataRef = useRef(data)
    dataRef.current = data
    const onCallbackRef = useRef(onCallback)
    onCallbackRef.current = onCallback

    const handleSomething = useCallback(() => {
        const currentData = dataRef.current
        onCallbackRef.current?.(currentData)
    }, [])  // Stable!

    return { handleSomething }
}
```

## Debugging Memoization Issues

```tsx
let prevProps: any = {}
const MyComponent = memo(function MyComponent(props) {
    const changed = Object.keys(props).filter(k => prevProps[k] !== props[k])
    if (changed.length) console.log("Changed props:", changed.join(", "))
    prevProps = { ...props }
    // ... rest of component
})
```

## Frame Profiling

Press `Cmd+Shift+F` (Mac) / `Ctrl+Shift+F` (Windows) to toggle the FPS overlay (`App::ToggleFPSDisplay`, top-right, 7-segment digits). Below the FPS number are two unlabeled ms values:
- **Left** = Layout time (Yoga + text measurement)
- **Right** = Render time (GPU draw calls)
- Color: green <= 2ms, yellow 3-8ms, red > 8ms (FPS itself: green >= 55, yellow >= 30)

If layout + render is low but FPS is bad, the bottleneck is React/JS execution, not native code. `Cmd+Shift+D` toggles the element debug overlay. Programmatic access: `magerie.getRenderStats()` (see [testing-api.md](testing-api.md)).
