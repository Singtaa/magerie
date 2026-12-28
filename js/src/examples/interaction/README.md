# examples/interaction

Input & event handling. Each file is a standalone demo app: `./run.sh <name>` (auto-found by basename).

## Files

- `pointer-events.tsx` - `onPointerDown` / `Up` / `Enter` / `Leave`
- `scroll-dnd-test.tsx` - Drag and drop inside a scrolling container, with scroll-offset debug overlays
- `scroll-stress-test.tsx` - Scroll stress: many children + scroll callback + forceUpdate
- `shortcut-hints.tsx` - Keyboard shortcut hint components over a demo command registry
- `transform-hit-test.tsx` - Hit-testing and hover on transformed `Pressable` boxes

Keep this list and the table in [`../README.md`](../README.md) updated when adding a demo here.
