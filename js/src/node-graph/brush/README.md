# js/src/node-graph/brush/

node-graph's brush domain (#926 A10): the Brush node's board UI. The brush
engine, library and Simple-mode categories it draws on are `js/src/brush`,
`js/src/brush-library` and `js/src/brush-simple`.

## Contents

- `BrushNode.tsx`: the body (preview pad, then the Simple chips or the
  Advanced sections), with `BrushNodeSimple.tsx`, `BrushNodePorts.tsx`,
  `BrushSectionHeader.tsx`, `brushSectionStatus.ts`,
  `brushTextureOptions.ts` and `brushSimpleLayout.ts` (the Simple view's
  heights).
- `brushSize.ts`: the node's floor (sizing kind "body").
- `useBrushSimpleMode.ts`: Simple-mode commits (category pick, macro
  release).
- `useBrushThumbnailCapture.ts`: a settled preview stroke becomes the
  brush's PNG thumbnail.
- `brushRegenQueue.ts`: the budgeted preview re-render queue.
- `types.ts`: `PreviewStrokeValue`, the preview stroke a Brush node keeps.
- `brushPreviewMenu.ts` + `useBrushPreviewMenu.ts`: the preview stroke menu
  (Reset / Apply Default / Save as Default); NodeGraph wires it into the slot
  context and the board's context menu.

## Boundary

The rest of node-graph reaches this folder only through `index.ts`:
`registerBrushNodeBody()` (nodeBodies.ts calls it; the body registers with
its size), `useBrushPreviewMenu`, and `BrushNode` and
`brushPreviewMenuItems`, which node-graph's entry re-exports. node-graph's
`testing.ts` re-exports the regen queue's `_xForTests` hooks directly. The
layers gate (`scripts/check-module-dag.mjs`) fails an import past
`index.ts` and counts the core's imports here, shrink-only;
`node-body-sizes.test` pins the Brush's size on the app's boot path.

Kept in node-graph core because others use them too: `BrushCursor.tsx` (the
paint tool's ring, over any paintable node), `brushAutoPreview.ts` (Omni
assets tab, backdrop control, painting, node factory), `brushPickerThumbs.ts`
and `libraryBlobTextures.ts` (the toolbar and Omni pickers).

## Dependencies

node-graph core (hooks, controls, `nodeSizing`, `nodeBodyRegistry`,
`brushAutoPreview`), brush, brush-library, brush-simple, mal, components,
theme.
