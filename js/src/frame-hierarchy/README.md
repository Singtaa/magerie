# frame-hierarchy

Frame groups as real parents (#993, docs/frame-hierarchy-design.md): where each Frame element is drawn through every parent group, and the way back from a pointer to the space an element's stored values live in. Smart alignment's snapping and the group transform box read it.

The composition itself is pipeline-core's chain (`frameHierarchy.ts` there), shared with the raster, which may not import a features module. This module adds what needs a whole scene: bounds and inverses.

Dependencies: graph-model and node-types (types), pipeline-core (the chain, `resolveFrameAnimation`), vector (`morphAnchors`, `trimVectorPath`).

## Usage

```ts
import { frameElementsFrameBounds, frameDeltaToLocal } from "../frame-hierarchy"
const scene = { frame, paths, groups, images, texts, textRect, overrides }
const boxes = frameElementsFrameBounds(scene)          // every member and group
const d = frameDeltaToLocal(scene, id, dx, dy)          // a Frame-space drag, as the element's values take it
```

- Frame space: origin at the Frame's top-left, its own axes, world units. World space: the board's.
- `frameElementsFrameBounds` / `frameElementsWorldBounds`: every drawn member and group in one walk (a group is the union of its drawn descendants); `elementFrameBounds` / `elementWorldBounds` for one id. Null for an id not in the Frame, a hidden element, an unmeasured text or an empty group.
- `elementToFrameMatrix`: the other way, a stored point (a path's anchor) to where it is drawn in Frame space, through the element's own override and every parent group.
- `frameToParentMatrix` / `worldToParentMatrix`: into the element's stored space (its parent group's, before that group's transform); `frameDeltaToLocal` / `worldDeltaToLocal` for a delta.
- `parentOf`: the parent group id, or null at top level.
- `frameToWorldMatrix`: the Frame's own transform.
- `overrides` on the scene: what the board is drawing (its resolved state data, live gestures included). Absent: resolved from the Frame's params, at `time` for Keyframes.
