# nodes/3d/terrain/

The Terrain node (`terrain`): a height picture in, a mesh out, live. Built for
the map generator: the island's height becomes a landscape
that follows every change upstream, a seed or a sea level, with the map's lit
colour draped on top.

| Port | What |
|---|---|
| Height (`in-height`, image) | White stands Height metres up, black lies at 0 (the picture's luma) |
| Color (`in-color`, image, optional) | Draped over the whole terrain once, corner to corner: the output's material albedo |
| Holes (`in-holes`, image, optional) | White cuts the terrain open: a cell whose corners average past half white is left out, and so is a vertex no cell keeps. For cave mouths: a cave mesh fills the opening. The cut follows the grid's cells |
| Mesh (`out-mesh`, mesh) | The grid, every face smooth, UVs over the whole picture; wires into a Mesh node, a Scene, a Modifier, Bake |

| Dial | What |
|---|---|
| Grid | Squares a side at Full working size (default 256). The document's Working Size scales it (Half: 128); a held dial halves it again until release |
| Size | Width and depth in metres (default 10) |
| Height | How high white stands, metres (default 1.5; a log track from 0, so a drag moves it about 5% a point) |

The grid lies on the ground, centred, Y up: the picture's left edge at -X, its
top edge at -Z, so the map reads the right way round from above.

## How a run goes

1. `kernel.ts` (`packHeights`): one GPU pass box-filters the height picture
   down to the grid, a texel a vertex, and packs each height in 16 bits (R the
   high byte, G the low). The averaging gives an 8-bit map more than 8 bits of
   height, so slopes shade smooth instead of in terraces. A Holes picture is
   averaged the same way into B, the cover the builder cuts by. One kernel body,
   MSL and HLSL emitted from it (`defineFilterKernel`).
2. `magerie.mesh.terrainAsync` (`src/core/scripting/bindings/MeshModifyBindings.cpp`)
   reads that small texture back without a GPU wait and builds the grid on a
   worker (`src/core/mesh/MeshTerrain.cpp`); the executor awaits it. A pass
   that answers a read leaving the board (a script's `picture`, an export:
   `blockingAssetLoads`) builds it in place with `magerie.mesh.terrain`, as
   the Key Regions nodes do, so the read gets this run's mesh.
3. The new snapshot is the output. The node's own engine mesh
   (`generatedMeshForNode`, never saved: the params are the document) shares it,
   so the board's preview (`MeshOutputPreview`, looking down at 35 degrees,
   the Color draped, no edges past 4096 faces) draws it.

Depends on: `js/src/mesh` (the node's engine mesh), `_kernel.ts`, the mesh binding
(`magerie.mesh.terrain` / `terrainAsync`, `js/src/magerie-mesh.d.ts`).
Tests: `js/tests/terrain-node.test.tsx`.
