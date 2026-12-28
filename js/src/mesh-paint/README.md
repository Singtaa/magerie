# mesh-paint

Painting on a 3D model: a stroke is painted in screen space with the board's
own brush, on a canvas the size of the 3D view, and carried onto the
picture the model wears. Design: docs/design/3d-paint-on-model.md.

## How

- **Per mesh revision, pose, picture size and slot** (`PAINT_SURFACE_KERNEL`,
  kept between strokes): each texel's point on the surface and its face's
  normal, from the Bake node's kernels (`nodes/3d/bake`), with a 3-texel
  bleed past each island so the seams take paint. Only the slot's parts go
  into the UV tree (`bakeData(snapshot, parts)`): each slot's picture fills
  its own 0..1, so another slot's faces overlap it in the layout and would
  take its texels. The body is the one the eye sees (`spec.body`, the view's
  `paintPose` / `paintSnapshot`): a clip's frame or a Show Joints bend, else
  the mesh at rest.
- **Per stroke** (`PAINT_MAP_KERNEL`): where each texel lands on the screen
  canvas and how much paint it takes: none on a face turned away, none where
  something between it and the eye hides it (a ray against the bake's ray
  tree), less at a grazing angle when that brush option is on. With Symmetry
  on, a second map for the texel's mirror. `PAINT_TILES_KERNEL` gives each
  32-texel tile's reach on screen, read back once, so a frame refreshes only
  the tiles its dabs reach.
- **Per frame** (`PAINT_PROJECT_KERNEL`): the screen stroke onto the
  picture, each texel taking it where its map lands (of the two maps, the
  one with more paint). The Pixel brush takes the pixel under the texel's
  centre, unblended.

The stroke itself is a `ProjectedStrokeSession` (`canvas`): the Image node's
own stroke, so commit, undo, layers, alpha lock and clipping are the
board's.

## Dependencies

`nodes` (the kernel builder, the bake preludes), `canvas` (the
`StrokeProjector` contract), `magerie.gpu`, `magerie.mesh`.

## Usage

```ts
const projector = createModelProjector({ meshId, camera: view.paintCamera()!, pictureWidth: 1024, pictureHeight: 1024,
    pixelsPerPoint: 1, mirror: "none", grazingFade: false, parts: null, pixel: false,
    body: { pose: view.paintPose(), snapshot: () => view.paintSnapshot() } })
if ("error" in projector) say(projector.error)
else session = new ProjectedStrokeSession(canvasHandle, projector)
```
