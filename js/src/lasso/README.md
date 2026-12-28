# Lasso

Pixel-selection tools for Magerie. Operates in screen-space across
multiple Image nodes, mirroring how the brush tool routes dabs into
whichever Image nodes a stroke crosses.

**Eligible node types (#474):** `isLassoPixelNodeType` (nodeClipping.ts)
defines which node types participate: Image, plus Flipbook since #474
(the ACTIVE frame's canvas behaves like an Image node's single layer).
Geometry sites use `nodePaintableSize` (graph-model) so a Flipbook's
contain box is the node minus its bottom chrome; the pixel routing and
undo frame-capture side lives in `usePaintingLayerOps` + `useVDragUndo`.

## Status

**Selection shape is decoupled from Image-node bounds (#244).** A selection
is exactly the shape the user drew. The marching ants may sit over empty
board space, and `resolveSelectionPolylines` / `rasterizeSelectionMask` are
called with NO clip polygons (the single-`replace` fast path applies). Move
(V), Transform, and Delete operate on the whole shape. The pixel ops are
inherently node-bounded already (`buildPerNodeMasks` rasterizes the
selection into each node's canvas space), so they lift/erase only real
pixels, and **moving pixels off an Image node onto empty board erases them**
(commit writes only where a destination node overlaps; the off-node
remainder is discarded).

**Invert bakes a fixed shape.** Cmd+Shift+I builds the complement of the
drawn region (within the overlapped Image-node canvas extents) via
`buildInvertedOps` and stores it as ordinary concrete ops (an outer rect
with the drawn region as a hole), pinned in world space like any other
selection. There is no persistent `inverted` flag, so moving an Image node
does not drag the inverted selection's outer boundary. Invert is gated by
`canInvertSelection`: it requires the whole shape inside Image node(s) (over
empty board there is no bounded region to complement, so it no-ops);
reversal is via Cmd+Z. `getClipPolygonsForSelection` (AABB-filtered,
letterbox-excluded, rotation-aware) feeds that complement build and the
gate. The `clipPolygons` params on `resolveSelectionPolylines` /
`rasterizeSelectionMask` / native `LassoMask::Rasterize` remain a general
clip-to-polygons capability, no longer on the default path.

**Selections are world-anchored, not node-anchored.** Moving an Image
node leaves the marching ants where they were drawn. You can drag a node
out from under a selection, drag a different node into it, or slide
content under a fixed marquee. (V-drag is the way to move ants AND pixels
together; it now moves the whole shape rigidly with no re-clipping on
commit.)

**Phase 4: Brush / eraser / smudge respect the selection.** Done.
Per-fragment masking inside the GPU brush shader (Metal): sub-pixel-
perfect Photoshop semantics. On the first dab against an Image node,
`buildBrushClipMask(selection, node, canvasDims)` rasterises the lasso
into the node's canvas-pixel space and `magerie.gpu.createMaskTexture` uploads it as an
R8 alpha texture. `usePainting` (via `usePaintingLassoMask`) caches the mask by `(nodeId,
selectionVersion, transformHash)` and passes the texture id to
`engine.setSelectionMask` before `beginStrokeLayer`, so every batched
brush/smudge stamp during the stroke samples the mask at fragment
coordinates and multiplies into output alpha. Smudge is doubly clipped:
write side multiplies blend amount by destMask, source side lerps the
sampled colour toward existing by `(1 - srcMask)` so smudge inside a
selection cannot pull in pixels from outside. Brush-node preview
canvases skip the mask entirely (selection is world-space; previews are
node-local). `clearLassoMaskCache` releases every cached mask texture
when the selection clears (NodeGraph wires this via useEffect).

**Phase 3b: Boolean ops via rasterize + trace.** Done. Shift-drag
unions, Ctrl-drag subtracts (Ctrl wins when both are held), modifierless
drag replaces (`opTypeFromModifiers`). Op type is captured at mouseDown so mid-drag modifier changes don't alter the
result. Multi-op selections rasterize into a single alpha mask, edge-
trace via Marching Squares, then simplify with Douglas-Peucker for the
true compound boundary. Single-op `replace` selections take a fast
path (polygon vertices straight to ants: no raster cost).

**Phase 3a: Rect mode.** Done. Toolbar gained the `ui-square-dashed`
icon; mode selector switches between Freeform and Rect. Rect mode
captures the anchor corner on mouseDown and the cursor on mouseMove,
committing a 4-vertex axis-aligned polygon on mouseUp.

**Phase 2: Lasso freeform tool.** Done. `LassoOverlay` captures
pointer events when the lasso tool is active, collects a freeform
polygon, shows a live preview during the drag, and commits the polygon
on mouseUp. Selection state lives in `NodeGraph` as a `Selection | null`
(session-only). Cmd+D / Ctrl+D clears the selection.

**Phase 1: Marching ants primitive.** Done. `MarchingAnts` renders an
animated dashed outline from a list of world-space polylines. Stroke
width and dash size are screen-constant under viewport zoom.

**Phase 5: V-key pixel translation.** Done. Pointer (V) tool, click-
drag inside an active selection lifts the selected pixels off their
source nodes into floating overlays, follows the cursor (clipped per-
Image silhouette), and commits to whichever Image nodes the pieces
overlap on release. Per-node z-order attribution baked in (top node
owns overlap). Cmd+Z reverts a V-drag as one logical step ahead of
paint and graph undo. Esc cancels mid-drag. See `floatingBuffer.ts`
and `useFloatingPixelDrag` for the pipeline.

**Phase 6: Transform sub-mode.** Done. Cmd+T (or the Transform button
on the Lasso toolbar) lifts the current selection and shows a bbox + 8
handles + center pivot + rotation handle. Body-drag translates; corner-
drag scales per-axis with the opposite corner anchored (Shift constrains
to uniform via diagonal projection); edge-drag does 1-axis scale with
the opposite edge anchored (a side under 40 px on screen has no edge
handle, so a small box keeps its corners clear; a gesture keeps the
handles it started with); the rotation handle (Krita-style stem above
the top edge) rotates around the pivot (Shift snaps to 15° increments);
the pivot dot can be dragged to
relocate the rotation/scale centre: translate compensates so the
selection stays visually fixed when the pivot moves under existing
rotation/scale. Marching ants and lifted pixels follow the live
transformation; the Image overlay renders with `resizeMode="stretch"`
plus a `transform: rotate` for non-zero user rotation. Esc cancels
(restores source pixels, no commit). Enter / re-click toolbar Transform
button commits: bakes the transformation via
`commitFloatingBufferWithTransform`, which walks each lifted piece and
dispatches `gpu.blitTextureAffine` (per-axis `scaleX/scaleY` plus
rotation) into whichever Image nodes the transformed piece overlaps.
Selection polygon vertices get transformed on commit so the post-commit
ants wrap the new pixel position. Single undo entry sharing the V-drag
stack: Cmd+Z reverts both the layer-texture swaps AND the selection.
Cross-tool gesture: Cmd+T from any tool with a live selection auto-
switches to Lasso then enters Transform.

Open follow-ups (Phase 6):
- Modifier keys: Alt = scale-from-pivot, Cmd = free-corner perspective.
- Higher-quality commit resampling (Lanczos / bicubic vs current
  bilinear). The affine blit kernels (Metal `blitTextureAffine`, D3D11
  `csBlitTextureAffine`) both sample linear; Windows is at parity, not a
  stub.

Open follow-ups in the issue tracker:
- #102: refactor selection-as-polygon → selection-as-bitmap-mask for the
  V-drag duration (eliminates residual sub-pixel drift on rotated dests).
- #103: V-drag on multi-layer Image nodes only touches the active layer.
- #104: cancel-restore retain leak when source node is deleted mid-drag.
- #87/#92/#93/#95 etc: feature additions (multi-node tests, feather,
  intersect modifier, vertex editing).

## Files

- `types.ts` - shape file: the module's public types (the floating buffer, per-node mask, transformation, clipboard and overlay shapes); re-exports `Vec2`, `SelectionOp`, `SelectionOpType`, `Selection` from graph-model, where they live because Action Bar lasso slots store them (#926 A3)
- `selectionState.ts` - pure selection helpers (`applySelection`, `buildInvertedOps`, `translateSelection`, `transformSelection`, `resolveSelectionPolylines`, `rasterizeSelectionMask`, `isInsideSelectionMask`, ...)
- `polygonRasterize.ts` - `computeOpsBbox` / `pickPxPerUnit`; the rasterize + trace itself is native (`magerie.lasso.rasterizeAndTrace`)
- `simplify.ts` - Douglas-Peucker (`simplify`, `simplifyClosed`) for traced boundaries
- `nodeClipping.ts` - clip polygons per Image node, `getClipPolygonsForSelection`, `canInvertSelection`, `isLassoPixelNodeType`
- `perNodeMask.ts` - `buildPerNodeMasks`, `buildBrushClipMask`, canvas<->world transforms (`NodeTransform`, `makeNodeTransform`, `snapDragDeltaToCanvas`)
- `floatingBuffer.ts` - lift / cut / restore / commit primitives for V-drag and Transform (`LiftedSource`, `CommitChange`, `commitFloatingBuffer[WithTransform]`)
- `transformation.ts` - TRS `Transformation` model (`transformationFromPivot`, `applyTransformation`, `isIdentityTransformation`)
- `deleteAction.ts` - `deleteSelectionContents` (Delete / Backspace on a selection)
- `pixelClipboard.ts` / `pixelClipboardOS.ts` - pixel copy / cut / paste + OS PNG interop (see below)
- `MarchingAnts.tsx`, `LassoOverlay.tsx`, `LassoToolbar.tsx`, `TransformOverlay.tsx` - the UI surface (below). `LassoOverlay` is mounted inside `DesignToolOverlays`; optional `mode` (freeform / rect) and `antsTranslate` (live V-drag offset) props.

## Public API

`LassoOverlay`: captures input + draws the in-progress preview and the
committed marching ants. Mounted by `node-graph/DesignToolOverlays.tsx`
(inside NodeGraph) alongside `PenOverlay`.

```tsx
<LassoOverlay
  active={activeDesignTool === "lasso"}
  antsPolylines={resolveSelectionPolylines(lassoSelection)}
  viewportX={viewportX}
  viewportY={viewportY}
  viewportScale={viewportScale}
  screenToWorld={screenToWorld}
  onSelectionCommit={op => setLassoSelection(prev => applySelection(prev, op))}
/>
```

`LassoToolbar`: mode selector + Transform sub-mode toggle. Mounted by
`GraphContentArea.tsx` when the lasso tool is the active design tool.

```tsx
{activeDesignTool === "lasso" && (
  <LassoToolbar
    mode={lassoMode}
    onModeChange={setLassoMode}
    transformActive={lassoTransformActive}
    selectionExists={lassoSelectionExists}
    onTransformToggle={handleLassoTransformToggle}
  />
)}
```

`TransformOverlay`: bbox + handles + pivot for the Transform sub-mode.
Mounted by `DesignToolOverlays` when the lasso transform is active. Reads the
current `Transformation` (TRS state with locked-at-lift pivot) from
`useLassoTransform` and dispatches handle-drag updates back through
`onTransformationChange`. Extra props: `onGestureCommit(before)` (one undo
entry per handle gesture), `handleMode` (`"full" | "uniform" | "rotate-only"`,
reused by the vector/text tools), `modal`, `allowFlip` (a drag past the
opposite edge mirrors; the lasso and the Frame member box pass it),
`onGestureStart(kind)` (the press that starts a handle gesture: `"body" |
"corner" | "edge" | "rotate" | "pivot"`; the Frame's size label reads it to
show the angle while the rotate handle is held). `worldScale` is the live scale
that sizes the screen-constant handles: pass `useWorldScale` (node-graph), so
a pinch re-renders the overlay (#838); `node-graph/ZoomTrackingTransformOverlay` wraps it that way.

```tsx
{lassoTransform.localRect && lassoTransform.transformation && (
  <TransformOverlay
    active={lassoTransform.isActive}
    localRect={lassoTransform.localRect}
    transformation={lassoTransform.transformation}
    viewportX={viewportX} viewportY={viewportY} viewportScale={viewportScale}
    worldScale={useWorldScale(viewportScale, subscribeScale)}
    screenToWorld={screenToWorld}
    onTransformationChange={lassoTransform.setTransformation}
  />
)}
```

`MarchingAnts`: low-level animated dashed outline. Used internally by
`LassoOverlay`; also usable on its own. Pass `viewportScale` as a
`SharedValue<number>` so the component can read the current zoom
without forcing parent re-renders on every pan/zoom.

```tsx
<MarchingAnts
  polylines={[{ points: [...], closed: true }]}
  viewportScale={vs}
  testID="selection"
/>
```

### The dash phase is the timer's fire count (#674, #708)

A 20fps `setInterval` bumps a tick counter and the phase is the FIRE COUNT,
not the wall clock. That is deterministic in a live session, and inside a
recorded take since #708: the take runs the whole JS timer queue on its own
clock (`magerie.setTimerClockMs`), so the interval fires on shot time. Before
that, native `magerie.advanceTime` and the real frame loop ticked the same
queue, the fire count was part virtual clock and part "how fast did this
machine render" (measured: 67 fires on a recorder-shaped 120-frame loop where
virtual time alone predicts 40), and #674 had the take push the phase itself
through a store here. The take's timer clock made that store redundant and it
is gone. Pinned by `js/tests/marching-ants-take-clock.test.tsx`.

## Selection state

Stored in NodeGraph as `Selection | null` (session-only: not in the
`.mage` document). Pure helpers in `selectionState.ts` produce new
selections from existing ones; `version` increments on every change so
downstream caches (per-node masks, traced ants polylines) can invalidate.

Right-clicking inside the ants opens a dedicated selection context menu
(Content-Aware Fill when the inpaint addon is enabled, plus Copy / Cut /
Paste and Invert / Delete Pixels / Deselect) regardless of active tool.
Items are built by `node-graph/selectionContextMenu.ts`; the point-inside
gate + dispatch live in `node-graph/hooks/useLassoSelectionOps`.

## Pixel clipboard

`pixelClipboard.ts` implements Cmd+C / Cmd+X / Cmd+V for the pixels under
a selection, on Image and Flipbook nodes.

**Copy flattens.** `copySelectionPixels` runs the same per-node-mask plus
`liftFromNodes` pipeline V-drag uses (minus the cut) and blits every
piece into ONE world-aligned RGBA buffer at the finest source's
resolution. Keeping per-node pieces would make "paste into a node with a
different canvas grid" ill-defined; flattening decides that at copy time.
The entry records the buffer's world position and the selection ops
relative to it, so a paste can restore both.

**The buffer masquerades as a node.** `makeBufferTransform` synthesizes a
`NodeTransform` (no rotation, no letterbox, top-left pinned in world) for
the buffer. That is what lets `canvasToWorld`, `computeOverlayRect`,
`blitPieceInto`, and `commitFloatingBufferWithTransform` all consume a
clipboard buffer with no special-casing.

**Paste floats.** `pastedSourceFromEntry` builds a synthetic
`LiftedSource` and `useLassoPixelClipboard` hands it to
`useLassoTransform.enterWithSources`, so pasted pixels arrive with the
same bbox and handles Cmd+T gives; Enter bakes, Esc discards. A synthetic
source has an empty `sourceNodeId` and no `originalLayerTextureId`:
nothing was cut, so `restoreSources` skips it.

**Two clipboards, one arbiter.** Copy also publishes a PNG to the OS
clipboard (`pixelClipboardOS.ts`, a temp-file round trip since the native
image API is path-based on both platforms). That bumps
`magerie.getClipboardChangeCount()`, which invalidates the node clipboard
in `useClipboard`. Node copy writing `""` invalidates this one the same
way. Neither module knows about the other.

Routing lives in `node-graph/hooks/useLassoPixelClipboard`: an active
selection claims Cmd+C / Cmd+X ahead of node copy, and Cmd+V dispatches
on what the CLIPBOARD holds, never on what is selected (see the header
comment there for why the alternative breaks node paste).
