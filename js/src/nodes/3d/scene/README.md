# nodes/3d/scene/

The Scene node's definition (docs/design/3d-scene-node.md): many 3D objects
in one place, a tile of terrain and trees, say. The scene lives in the
native engine (`magerie.scene`), one per node, kept by
`scene/sceneDirectory.ts`, and is saved as `scene` assets
(`app/scenePersistence.ts`). Params hold only the preview camera. The body is
`node-graph/scene/SceneNode.tsx`; the editor `scene-editor/`.

Phase 1 (look only) has no ports: the `scene` port type and wired sources
come with phase 2.

## Files

| File | What |
|---|---|
| `definition.ts` | Type, the 3D category, sizing, default params, an executor with no outputs. A wired object is named for the node wired in (`readsInputLabels`, `context.getInputName`: "Body"), else an effect's own name, else its port's ("Object 1"); a rename on the board re-runs only the Scene. |
| `index.ts` | Entry. |
