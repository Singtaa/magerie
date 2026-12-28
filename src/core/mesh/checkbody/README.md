# mesh/checkbody/

Check Body (docs/design/check-body.md): a mesh measured against a profile, a
standard written as data. No code here knows a studio's part, joint or region
names or its numbers; every one comes from the profile.

- **In:** the mesh (parts, rig, weights, UVs), the profile (groups of rules
  `{ id, check: <kind>, ..numbers }`), and the skeleton templates its rules
  name (the caller reads them: `js/src/mesh/checkBody.ts`).
- **Out:** a report of a row a rule: pass, fail or not checked, the measure
  against the line, the count and the offenders (element ids, or part and
  joint names), and the report as text. A kind this Magerie cannot measure
  is "not checked" with the reason, never a pass.

| File | What |
|------|------|
| `CheckBody.h/.cpp` | The face: `CheckBodyJson` (the binding `magerie.mesh.checkBody`), and the `checkBody` op (MeshOps dispatches it), whose `select` sets the selection to a rule's offenders. Walks the profile, works out H, writes the report. |
| `Kinds.h` | The insides' shared view: `Context`, `Row`, the number and pattern helpers. |
| `ShapeKinds.cpp` | Place, symmetry, topology, budgets, parts and UVs. |
| `RigKinds.cpp` | Rest angles, bend zones, joints, sockets, weights, the pose check (`retarget/Conform.h` `PoseCheckJson`) and clips. |

Builds on the mesh's shared readers rather than beside them:
`MeshCheck.h` (`CheckMesh`: open, non-manifold and flipped edges welded
across parts, and the off-plane centre points, measured once a walk in
`Context::Health`), `MeshSymmetry.h` (`FindUnpaired`, `Twins`: one pairing
rule with Select Unpaired), `MeshSides.h` (`PairJoints`: joint twins by name,
then by mirrored rest place) and `retarget/` for the pose check.
