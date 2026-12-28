# node-graph/mesh/

The Mesh node's body (design: `docs/design/3d-mesh.md` section 8).
`MeshNode.tsx` shows the node's mesh rendered by the GPU mesh pass
(`magerie.mesh.render`) into a texture the body owns, with the title pill,
the primitive chip and the resize handle (user-sized, a floor like Image).

`TakeInputChip.tsx` is Take Input (#1449), shown at the top left of a node whose edits hold it while its wired input moved: the Mesh node's, and the Skeleton node's for its Skeleton input (`../skeleton`).

`meshHistory.ts` records each mesh edit as one undo step. It also keeps wearing in step: a Skeleton wire made or cut (`skeletonWires`, js/src/mesh) wears or unwears its Mesh node in the graph's step (`wearForWires`, which `registerMeshNodeBody` registers as a graph watcher, `../graphWatchers.ts`, so the core imports nothing more from here), a graph opened wears every wired mesh with no step (`settleWires`), and each Skeleton step wears that node's loaded wearers again in the same step. What those wears said goes to the mesh module's `noteWearings` (`js/src/mesh/wearings.ts`) for the cards.

- **Mesh:** one per node from `mesh/meshDirectory.ts`, not tied to the mount.
- **Preview:** rendered at the body's size times the board's settled raster
  scale and the screen's pixel ratio (capped at 2048 px a side; 2x
  supersampled up to 1024). It re-renders only when the mesh, the camera, the
  size, the settled zoom or its material's pictures change, so an idle board
  draws no 3D. While the board plays it draws outside React
  (`../hooks/useMeshPicture.ts`).
- **Primitive chip:** in the title pill while the node is the sole
  selection; its icon is the mesh's primitive (`info().origin`), or a plain
  mesh once edited. It opens the board's dropdown portal south of the pill, a row
  per primitive with its icon. The rule: an empty mesh or a primitive is
  replaced at once; edited work asks first through the board's confirm
  (`ctx.confirm`), and Enter does not confirm.
- **Undo:** `commitMeshOp` appends one ActionLog action in the node's scope
  whose revert is the engine's undo and whose apply its redo, so the two
  histories move together (the Sheet's bridge). The mesh carries its own
  origin, so undoing a replace restores the prompt rule with the geometry.

Others reach this folder through `index.ts` only (`registerMeshNodeBody`).
