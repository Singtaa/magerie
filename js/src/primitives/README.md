# primitives/

The leaf UI elements: `View`, `Text`, `BodyText`, and `AppLayer`, a View at a named layer of the app's stacking order.

## Why this exists

These were in `components/`. They moved down a level so that `tooltip/` can
render without importing `components/`.

`components/` needs to import `tooltip/` (a Button, a toolbar chip or a settings
row wanting hover help is ordinary). If `tooltip/` imported `components/` back,
the two form a module cycle and the DAG gate in `./test.sh` fails. Extracting
the shared leaves breaks it in the correct direction:

```
primitives/  <- tooltip/  <- components/
     ^________________________/
```

Both depend on `primitives/`; neither depends on the other.

## Rules

- **Keep it a leaf.** Only `react`, `../styles`, `../reconciler`, `../magerie`.
  No theme hooks, no other components. Anything that needs those is not a
  primitive and belongs in `components/`.
- **Import through `components/`.** It re-exports all four, so app code keeps
  writing `import { View, Text } from "../components"`. Import from
  `../primitives` directly only from modules that must not depend on
  `components/` - today that means `tooltip/` and `keycap/` (plus files inside
  `components/` itself, which cannot import their own barrel).

## Contents

| File | Purpose |
|------|---------|
| `View.tsx` | Box element: style props, pointer/keyboard/scroll/magnify/layout events, `sharedTransform`; `nativeRef` hands out the native element for a live writer (`js/src/live/`) |
| `Text.tsx` | Text element: style resolution, segments, font weight/style mapping; `nativeRef` hands out the native label |
| `types.ts` | Shape file: `TextSegment` |
| `AppLayer.tsx` | A full-size, click-through View at a named layer of `APP_LAYERS` (`styles/appLayers.ts`, #1044): the app's dialogs, notices, popovers, tooltips and drag ghost each sit in one |
| `BodyText.tsx` | `Text` with `textBoxTrim: "none"` for wrapping prose |
| `index.ts` | Entry point: re-exports the four components plus `ViewProps`, `TextProps`, `TextSegment` |
