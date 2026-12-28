# mesh/bind/

Automatic skin weights, as a native library with no UI: plain data in, plain data out, so the Skeleton
node's bind op and a script (`magerie.skin`, `scripting/bindings/SkinBindings.cpp`)
call the same thing.

- **In:** a triangle mesh (3 floats a vertex, 3 indices a triangle; any number
  of separate, overlapping, open pieces) and a skeleton (a place and a parent a
  joint, parents first). Joint j owns the bones from j to each child; a joint
  with no child owns its own point.
- **Out:** four joint indices and weights a vertex (heaviest first, summing to
  1, an unused slot is joint 0 with weight 0) and a `Report`: every shell and
  how it was bound (and why, when it fell back), vertices left unweighted,
  joints no vertex took, joints outside the mesh, heat's blind vertices,
  degenerate triangles, inward-facing shells, the voxel grid, the time of
  each phase, and a sentence each for a person. Bad input is refused with a
  reason; nothing fails silently.

| File | What |
|------|------|
| `SkinBind.h` | The module's one header: `Bind`, `Shells`, `BindRigid`, `Smooth`, `Prune`, `MirrorX`, `Transfer` and their plain structs. |
| `SkinBind.cpp` | `Bind` (method per shell, fallbacks, the falloff, the report) and the passes. |
| `BindVoxel.cpp` | Geodesic voxel binding: the solid, the distance walk. |
| `BindHeat.cpp` | Heat diffusion and its direct solve. |
| `BindAuto.cpp` | The resolution pick: the thinnest gap, the predicted cost. |
| `BindCommon.cpp`, `BindInternal.h` | What the files share: bones, rows, adjacency, normals, closest point on a triangle, a triangle tree. Internal. |

## Geodesic voxel binding (the default)

Based on Dionne and de Lasa, "Geodesic Voxel Binding for Production Character
Meshes", SCA 2013 (https://doi.org/10.1145/2485895.2485919; the extended
version, TVCG 2014, https://doi.org/10.1109/TVCG.2014.2321563) and Maya's Bind
Skin "Geodesic Voxel" (https://help.autodesk.com/cloudhelp/2016/ENU/Maya/files/GUID-5EFDB81B-E332-4D6C-B1BB-0B989AD2F2C7.htm,
options and the Falloff default of 0.2:
https://help.autodesk.com/cloudhelp/2018/ENU/MayaLT-CharacterAnimation/files/GUID-CF2C698A-44BB-4CA0-BCB9-DB36500DA812.htm;
`geomBind`: https://help.autodesk.com/cloudhelp/ENU/MayaCRE-Tech-Docs/CommandsPython/geomBind.html).
The paper's full text was not reachable (403 at ACM and the Eurographics
library), so the steps below follow its abstract, Maya's documentation and
the description in Abdrashitov et al. 2023
(https://www.dgp.toronto.edu/~rinat/projects/RobustSkinWeightsTransfer/preprint.pdf):
voxelise the rest mesh, measure each bone's distance through the non-exterior
voxels, add the step from voxel to vertex, weight by a falloff.

1. **Solid.** Voxels any triangle touches (Akenine-Moller's box test), plus
   those at least four of six axis rays call inside. A ray counts signed
   crossings (the winding number along it), so overlapping pieces add up (a
   sleeve over an arm is inside both) and the vote keeps an open end, a hood
   or a cape from leaking the inside out (Nooruddin and Turk's ray voting,
   https://doi.org/10.1109/TVCG.2003.1196006, with signs in place of parity).
   A closed piece facing inward (negative volume) is read the other way round
   and counted in the report.
2. **Distance.** A Dijkstra walk from the voxels each bone passes through,
   over the solid's 26 neighbours (steps h, h√2, h√3). Each voxel keeps its 8
   nearest bones, not all of them, so the walk costs the solid times 8
   whatever the joint count.
3. **Weights.** A vertex reads its voxel and the solid ones around it. A
   bone's weight comes from x, its distance over the vertex's nearest:
   Maya's falloff `(1 - a) x + a x^2`, inverse squared. Two choices go past
   the paper. The scale is capped at twice the mesh's median nearest
   distance, so far from every bone (down a cape) weights go by how much
   farther a bone is, and a piece keeps the blend of where it hangs from.
   And x from 2.5 to 4 fades to exactly 0, so the next finger or the spine
   seen from an arm takes nothing, not the 1 or 2 per cent an inverse power
   leaves. Then the heaviest four are kept, weights under `minWeight` (0.01)
   dropped, and the row normalised.
4. **Resolution.** Two surfaces nearer than about 3 voxels share
   neighbours, and the walk crosses between them. With `resolution` 0
   (`"auto"`), `BindAuto.cpp` asks for 3 voxels across the thinnest gap that
   matters: a ray from each vertex along its normal to the first outside
   surface it meets (a back face first means the vertex sits inside another
   piece, a sleeve on its arm), kept only when the two ends' nearest joints
   are neither the same nor parent and child (so an armpit, a collar or a
   knuckle is a crease, not a gap), the closest 5 per cent dropped as noise.
   Never below 128 or above 512, and held within `budgetMs` (default 1000)
   by a prediction: the solid counted at resolutions 48 and 64, grown by the
   fitted power, at the walk's measured cost. `PickResolution` gives the pick
   and its prediction without binding. Every geodesic bind reports
   `closeVertices`, the vertices nearer another limb than 3 voxels, with a
   notice when there are any.
5. **Fallback.** A shell no bone reaches through the solid (hung clear of the
   body, or its bones outside it) is bound by straight-line distance with the
   same falloff, and named in `fellBack` with its reason.

## Heat diffusion (an option)

Baran and Popovic, "Automatic Rigging and Animation of 3D Characters",
SIGGRAPH 2007 (https://doi.org/10.1145/1276377.1276467), as Blender does it
(https://github.com/blender/blender/blob/main/source/blender/editors/armature/meshlaplacian.cc):
solve `(L + M H) w_b = M H p_b` per bone, L the cotangent Laplacian
(negative cotangents clamped to 0), M the vertex areas, `H = 1/d^2` for the
distance to the nearest bone the vertex sees in a straight line. The matrix is
factored once (Cholesky over its envelope, reverse Cuthill-McKee order, so a
limb's band is about one ring wide) and solved per bone; conjugate gradients
did not converge on fine box-modeled grids.

Its known failure is reported, never silent: a vertex that sees no bone is
listed in `noVisibleBone` (it takes heat only across the surface), and a shell
none of whose vertices sees a bone (a belt, an eye: Blender's "failed to find
solution") falls back to geodesic and is named in `fellBack` with the reason.

## The passes

- `BindRigid`: the selected vertices wholly to one joint, or to the joint
  whose bone is nearest their centre (AccuRIG's rigid parts).
- `Bind` with `vertices` and `previous`: only the selection is rebound; every
  other row keeps its bytes (Blender's Assign Automatic from Bone). `joints`
  limits which joints may take weight (leave out an end joint, a socket, a
  floor root).
- `Smooth`: Jacobi passes toward the edge neighbours' average; unselected
  vertices are read, never written.
- `Prune`: at most N joints, small weights dropped, rows normalised.
- `Progress`: `BindOptions::progress` is called with the fraction done and
  the phase (resolution, voxels, solid, distances, vertices; visibility,
  factor, solve for heat; weights, done), by work counted, at most about 64
  times a phase; false cancels (ok false, error "cancelled"). The hook never
  changes the bytes.
- `MirrorX`: a far vertex copies its twin (a source vertex within the
  tolerance of its mirror) or, with none, the closest point of the source
  side's surface (Maya's Mirror Skin Weights by closest point,
  https://help.autodesk.com/cloudhelp/2022/ENU/Maya-CharacterAnimation/files/GUID-27FE7EDB-4078-473A-B001-C9AFAB3A77A3.htm);
  joints swapped for their mirrors by place, or by `MirrorPairing`: a pairs
  list (mutual), or names: a joint pairs with the one joint named its
  other side by `MeshSides`' `MirrorName`, the one side rule (hand.L,
  ThighL, L_Eye, EXP_L1_Brow, LeftArm); a caller's side function, given,
  splits "hand.L" into a side and a rest instead (same rest, opposite
  sides pair).
  Joints paired by name whose mirror is not at their mirrored place are
  listed in `farPairs`, with a notice.
- `Transfer`: Abdrashitov et al.'s closest point match (within 5% of the
  target's diagonal, normals within 35 degrees, the paper's defaults), the
  rest filled in from matched neighbours across the target's edges (nearest
  by hops, then smoothed); a target shell with no match takes the raw closest
  point and is named.

## Rules

- Deterministic: same input, same bytes on both platforms. Index order
  everywhere, total orders on every sort and on the walk's heap, no hash-map
  order, no library maths past `sqrt` (the transfer angle's cosine goes
  through `DetSinCos`), and `-ffp-contract=off` on these files (CMakeLists).
  `js/tests/skin-bind.test.tsx` pins two hashes.
- No allocation that grows inside the hot loops: the grid, labels, heap and
  envelope are sized once.
- Measured (the timing test, Mac, default resolution 128): about 0.15 s for
  5k triangles and 0.2 s for 20k, with 25 or 75 joints; heat 0.02 to 0.22 s.
  Resolution costs about as its cube: 256 about 1 s, 384 about 4.5 s on the
  test creature. The pick costs 10 ms at 5k triangles, 30 ms at 20k.

Why it exists: finding 5 of the 3D rigging review (its design doc,
3d-rigging-review.md, is not on main yet), the bind step the Skeleton node
calls.

Dependencies: `mesh/MeshPrimitives.h` (`DetSinCos`) only. Pinned by
`js/tests/skin-bind.test.tsx` (shapes in `js/tests/skin-shapes.ts`).
