# nodes/3d/skeleton/

The Skeleton node (docs/design/3d-rigging-plan.md section 2,
docs/design/3d-skeleton-wiring.md, docs/design/3d-skeleton-mesh-ports.md):
the joints a character's meshes wear. They live in the native engine as a
mesh by node id (`skeletonForNode`, js/src/mesh), edited by the joint ops
(`addJoint`, `moveJoints`, `skeletonTemplate` ...) and saved as the node's
mesh asset. That mesh may have faces too: the node's own mesh, made in the
editor's Model view. A new node has none.

- **Depends on:** `js/src/mesh` (the directory of engine meshes, the Mesh
  inputs' numbering in `skeletonInputs.ts`), the pipeline's `skeleton`
  output (a snapshot handle, released as a mesh's is, and each mesh with a
  reference of its own, `CharacterMesh`), `magerie.mesh.merge` for the
  Mesh output.
- **Usage:** wire each Mesh node that wears it into its Mesh inputs (Mesh 1
  to 16; one spare shows past the highest wired, the `meshes` param). A
  Mesh wired into a second Skeleton moves there. Mesh 1 stands in for the
  node's own mesh; unwired, the own mesh (if it has faces) is Mesh 1. Two
  outputs: **Skeleton** (the joints and each mesh, one object in a Scene;
  Bake refuses it) and **Mesh** (the meshes merged into one by the native
  merge, weights by joint name, each mesh's submeshes under a folder named
  for it, equal slots shared, more than 32 slots an error that says so).
  Double-click the node to model its own mesh, place joints and pose
  (js/src/mesh-editor).
- **`riggedOutputs.ts`:** the two output ports (`RIGGED_OUTPUTS`, Mesh
  first) and `riggedOutputs(snapshot, bytes)` / `riggedFailure` for any node
  that holds a mesh and its bones (the body parts); the Skeleton node uses
  the port definitions too.
