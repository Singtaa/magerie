# nodes/3d/scene/

The Scene node collects objects in a native scene. `scene/sceneDirectory.ts` keeps the scene for each node. `app/scenePersistence.ts` saves it as `scene` assets.

The Object inputs grow up to `SCENE_MAX_OBJECTS` and accept mesh, skeleton and effect connections. Execution updates the wired objects and returns no output ports. See `node-graph/scene/SceneNode.tsx` and `scene-editor/`.

## Files

| File | What |
|---|---|
| `definition.ts` | Type, the 3D category, sizing, default params, an executor with no outputs. A wired object is named for the node wired in (`readsInputLabels`, `context.getInputName`: "Body"), else an effect's own name, else its port's ("Object 1"); a rename on the board re-runs only the Scene. |
| `index.ts` | Entry. |
