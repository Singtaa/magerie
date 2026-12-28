# node-graph/skeleton/

The Skeleton node's body (docs/design/3d-rigging-plan.md section 2,
3d-skeleton-mesh-ports.md section 4): its own mesh drawn from the editor's
camera while it holds one and Mesh 1 is not wired, else its joints from the
front as a stick figure fitted to the node; and the joint count. Double-clicking the node opens the Skeleton editor
(js/src/skeleton-editor), wired by the app.

- **Depends on:** `js/src/mesh` (`skeletonForNode`, `onMeshChange`,
  `meshLightNamed`), the node shell hooks, `useMeshViewLook`, the raster
  scale.
- **Usage:** `registerSkeletonNodeBody()` from `nodeBodies.ts`.
