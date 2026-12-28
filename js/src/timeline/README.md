# timeline

The shared timeline for the Scene editor and the Skeleton editor's clips
(design: docs/design/shared-timeline.md).
It holds no keys of its own: an adapter hands it rows and each track row's
key arrays, and takes back plain-words actions it turns into its own ops.

- **Purpose:** draw and edit keys at a rig's scale (about 60 controls x 3
  channels x 30 keys) with no React render a frame.
- **Dependencies:** the native `KeyBandElement` (`src/core/elements/`, host
  type `magerie-keyband`), the theme, shared values for the view and the
  playhead.
- **Usage:**

```tsx
import { KeyBand, KeyFlag } from "../timeline"

<KeyBand
    rows={[{ id: "ball", depth: 0, kind: "group" }, { id: "ball.position", depth: 1, kind: "track" }]}
    keys={{ "ball.position": { frames, eases, flags } }}
    first={0} last={72} playhead={playhead}
    onAction={a => adapter.apply(a)}
    style={{ flex: 1 }}
/>
```

## The pieces

| Piece | What it is |
|-------|------------|
| `Timeline` | The card: the transport (start, back, play, forward, loop; the frame and seconds), the ruler (frame ticks, each label right of its tick, the end's left so it stays in the band, a label the playhead's cap covers stepping aside; the loop band, the scene's events as flags, a clip's own marks read-only in their own colour; a press or drag scrubs in whole frames, setting the playhead shared value natively), the rows column (indented by depth, a chevron folds a group, a key mark keys the row at the playhead, a row's `accessory` (its own controls) before the mark, a `pickable` row's name a press that picks it, the `picked` row highlighted), the band beside it, and blocks rows' blocks (clips, effects) over it. Rows scroll with the wheel. One `onAction`: the band's words plus `scrub`, `fold`, `key`, `pick` and `transport` |
| `KeyBand` | The native band alone (`KeyBandElement`): click, Shift-click (toggle), box (Shift adds) and drag (whole frames; Alt scales about the playhead) send `select`, `move` and `scale`, the drags as "live" then one "commit"; a right-click on a key sends `menu` (the keys it is for, at the pointer; the band draws no menu). A row's arrays upload only when they change by identity |

The playhead is the caller's shared value: both bands draw it from the value, so a scrub or playback moves it with no React render. The counter shows the `frame` prop, which the adapter keeps.

Recipe: `./run.sh timeline` (`js/src/examples/recipes/timeline.tsx`, a demo adapter shaped like the Scene's). Tests: `js/tests/timeline-keyband.test.tsx`, `js/tests/timeline-component.test.tsx`.
