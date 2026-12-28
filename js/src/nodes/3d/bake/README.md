# nodes/3d/bake/

The Bake node: a mesh in, maps of its surface in its UVs out
(docs/design/3d-pipeline.md 7.2; docs/design/3d-character-gap.md, the bake
section).

| Port | What a texel holds | Format |
|------|--------------------|--------|
| Position | the surface's place, metres, the mesh's own axes | RGBA32F |
| Normal | the shading normal in the mesh's own axes, 0.5 + 0.5 n (hard edges split it) | RGBA8 |
| Occlusion | how much of the sky over it is open: 1 open, 0 shut | RGBA16F |
| Island | r, g: where in its island's box; b: which island, (n + 0.5) / islands | RGBA16F |
| Part | the face's part (the `part` op) as two bytes: r the low, g the high, so part 3 is r 3/255 | RGBA8 |
| Curvature | how the High bends there: 0.5 flat, toward 1 where it bulges, toward 0 in a hollow (`0.5 + 0.5 tanh(k s)`, k its mean curvature, s a twentieth of its size) | RGBA16F |
| Height | how far out of this surface the High lies: 0.5 on it, 0 and 1 at Reach in and out | RGBA16F |

Alpha is 1 where the layout, or its bleed, covers a texel and 0 elsewhere.

**High** (docs/design/painted-textures.md) is a dense, detailed version of the
mesh (its Subdivide, Displace and Damage before a Decimate): Normal,
Occlusion, Curvature and Height read it. A texel's High is the first of its
surface a ray meets from **Reach** out along the mesh's shading normal back
in, 2 x Reach long (a cage; Reach 0 is a twentieth of the mesh's size).
Occlusion's rays start on the High and see only the High. With no High the
mesh is its own: Normal and Occlusion as before the input, Curvature the
mesh's own, Height a flat 0.5. The High rides in the same bake data
(`bakeData(snapshot, { high })`: its ray tree, triangles, and each corner's
shading normal and curvature after the mesh's own sections), so every
kernel reads one picture.

**Slot** says whose picture the maps are for. Each material slot's UVs fill
their own 0..1, so on a many-slot mesh (an imported character) two slots'
faces overlap in one layout and one wins every shared texel (#1264). A slot
(`"0"` to `"7"`) lays out that slot's parts alone, through
`bakeData(snapshot, { slot })`; the ray tree keeps every face, so the rest
of the body still occludes. `"all"` lays out every face, as the node did
before the param. A new node takes the first slot; a node saved without the
param reads as All (the spec default), so no saved document changes its
pixels. A slot with no faces is an error that names it.

GPU only, and every texel is computed there. Native lays the mesh out as one
float picture (`magerie.mesh.bakeData`, layout in `src/core/mesh/MeshBake.h`:
the triangles, a tree over their UVs, a tree over them in space). The four
kernels in `kernels.ts` are single source (`defineFilterKernel`), so Metal
and D3D11 run the same body:

- `BAKE_MAP_KERNEL` finds a texel's triangle in the UV tree, or the nearest
  one within the bleed distance, and writes Position, Normal, Island or Part. The
  bleed is the value at the nearest point of the island's edge: one pass, no
  dilation.
- `BAKE_TRANSFER_KERNEL` finds the High under a texel (`bakeHit`, the
  nearest hit) and writes its Normal, Curvature or Height;
  `BAKE_HIGH_OCCLUSION_KERNEL` is the occlusion from that place on the High.
- `BAKE_OCCLUSION_KERNEL` casts cosine-weighted rays through the space tree.
  A run casts at most about 8 million rays over the picture, so a large map
  with many samples is several runs averaged, none long enough to stall a
  GPU.

**While a dial is held** (`context.draft`, #1381) the node bakes a quarter of
its size (not under 256 px) at up to 16 samples and smooths the occlusion by
1.5 px; the release bakes as set. **Kept bake data:** a node keeps its mesh's
bake data between runs, since building it is most of a draft and the mesh
does not change while the node's own dials move. It is kept for one mesh,
slot and High: a change to any of them builds it again. All Bake nodes together
keep at most 16 MB (about 70k triangles), the least recently used dropped
first; a bigger mesh builds its data for each run. The texture is named in
the node's state (`keptTextureId:bakeData`), so the engine releases it with
the node. Tests: `js/tests/pipeline-draft.test.tsx`.

Depends on: `nodes/_kernel`, `nodes/imageHandles`, the mesh binding.

Usage: `runBakeGPU(gpu, snapshotId, params, highSnapshotId?, prebuilt?)` gives the seven
textures (the caller owns them; `prebuilt` bake data is used and not released); `bakeNode` is the node. Tests: `js/tests/mesh-bake.test.tsx`.
