# nodes/3d/mesh/

The Mesh node's definition: one 3D object. A new node starts as a Cube. Its
one output, `out-mesh` (port type `mesh`), carries an immutable snapshot of
the mesh (a handle the pipeline releases when the output is evicted), for
the geometry nodes to come. The body is `node-graph/mesh/MeshNode.tsx`.

The mesh is not a param. It lives in the native engine (`magerie.mesh`), one
per node, kept by `mesh/meshDirectory.ts`, and is saved as a `mesh` asset
(`app/meshPersistence.ts`), its origin with it (a primitive, empty or
edited: what the replace rule reads). Params hold only the preview camera.

`in-mesh` (optional): an unedited node follows it, and an edit holds the
node (docs/design/3d-mesh.md 8.4, #1449). A held node keeps its mesh, saved
with the document, and a changed input waits behind the body's Take Input
(one undo step). The rule is `followMeshInput` in `mesh/meshDirectory.ts`.
With the wire gone the node keeps its mesh. A Mesh output dragged to empty
board makes a Mesh node wired into it.

Its ports hide like Image's (`autoHidePorts`). Hover or selection shows
Material, Mesh and the output; Material 2 and on (one a slot the mesh has)
shows only while wired or while a Material wire is dragged
(`repeatedInputs`, node-graph/repeatedInputs.ts). A wire to a hidden node is
not drawn and shows no port, here as on every node that hides its ports.

## Files

| File | What |
|---|---|
| `definition.ts` | Type, the 3D category, sizing (`floor`, user-sized like Image), default params, the executor. |
| `index.ts` | Entry. |
