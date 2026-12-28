# js/src/node-graph/flipbook/

node-graph's flipbook domain (#926 A10): the Flipbook node's board UI and
frame ops. The frame sessions live in `js/src/canvas` (`flipbookSessions`),
and the frame source the pipeline reads is `js/src/image-array`'s.

## Contents

- `FlipbookNode.tsx`: the body (stage, frame strip, holds, onion and loop
  toggles, extract and insert drags), with `framesSourceRevision.ts` (the
  import cue's staleness).
- `useFlipbookFrames.ts`: the frame ops, mounted by NodeGraph. It hydrates
  the session stores into the graph and registers the active frame's session
  under the node id, so every paint tool works on it unchanged. Frame ops are
  ActionLog actions in `node:<id>` scope, and undoing a stroke on another
  frame flips to it first.
- `flipbookOnion.ts`: the onion-skin ghost textures (paint's layer ops
  invalidate them).
- `animatedImageToFlipbook.ts` (a GIF or APNG drop or paste),
  `sheetImageToFlipbook.ts` + `SplitSheetDialog.tsx` (an Image node's sheet
  split into frames).

## Boundary

The rest of node-graph reaches this folder only through `index.ts`:
`registerFlipbookNodeBody()` (nodeBodies.ts), `useFlipbookFrames`
(NodeGraph), `invalidateOnionGhosts` (paint's layer ops),
`SplitSheetDialog` (NodeGraphDialogs) and the two conversions (file drop,
paste, the node menu, node-graph's entry). The layers gate
(`scripts/check-module-dag.mjs`) fails an import past `index.ts` and counts
the core's imports here, shrink-only. The Flipbook is sized `resizable`, a
generic kind, so it registers no size.

Kept in node-graph core because paint and framing share them:
`flipbookLayout.ts` (the frame geometry) and the `FlipbookAction` union
(`types.ts`; the slot ctx and the paint bridge forward it).

## Dependencies

node-graph core (hooks, `usePainting`'s session entries, `nodeBodyRegistry`,
`flipbookLayout`, `StateStrip`, the node shell), canvas, image-array, nodes,
pipeline, lasso, actions, components, theme.
