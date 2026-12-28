# nodes/3d/modify/

The Modifiers (docs/design/painted-textures.md): eight 3D nodes that take a Mesh
and give a Mesh, folded into the Omni menu's **Modifiers** row.

| Node (type) | Dials | Op records |
|---|---|---|
| Bevel (`meshBevel`) | Width, Angle | `bevel` by angle |
| Subdivide (`meshSubdivide`) | Levels, Smooth | `subdivideSurface` |
| Displace (`meshDisplace`) | Amount, Size, Detail, Seed | `displace` |
| Damage (`meshDamage`) | Corners, Depth, Dents, Dent Size, Dent Depth, Softness, Seed | `damage` |
| Decimate (`meshDecimate`) | Triangles | `decimate` |
| UV Project (`meshUVProject`) | Projection | `uv`, then `pack` |
| Normals (`meshNormals`) | Mode (Radiate, Lean, By Angle, Clear), From, Direction, Blend, Lift, Angle | `normals` (From is the op's `offset` up from the faces' middle) |
| Set Material (`meshSetMaterial`) | (a Material input) | none: the same snapshot, held again |

Each runs one native call, `magerie.mesh.modify(snapshot, ops)`: the input
snapshot's mesh copied, the ops run in order, the result kept as a new
snapshot (released by the pipeline with the output). The work is all native
(`src/core/mesh/MeshModify.h` has the ops); no engine, no undo of their own:
the params are the undo. The output keeps the material the mesh came with
(each picture with its own reference), except through UV Project, whose new
UVs no longer fit the old picture.

**Set Material** puts a Material on the mesh partway down a chain. A Bake
reads the low and a Shader paints its picture; wiring that picture into the
Mesh node at the chain's head would loop through the Bake, so it goes onto
the low here instead. No Material wired, the mesh keeps the one it had.

## Files

| File | What |
|---|---|
| `modifier.ts` | `defineModifier` (the shared ports, family, refusal and executor), `runModifier` and `carryLook` (a mesh's pictures, each referenced again) |
| `definitions.ts` | The seven op Modifiers and `MODIFIER_NODES` (all eight) |
| `setMaterial.ts` | Set Material |
| `index.ts` | Entry |

Depends on: the mesh binding (`magerie.mesh.modify`, `js/src/magerie-modify.d.ts`).
Tests: `js/tests/mesh-modify.test.tsx`.
