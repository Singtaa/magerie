# scene/

The Scene node's data side (design: `docs/design/3d-scene-node.md`). The
scene is native: `src/core/scene/`, reached as `magerie.scene`
(`magerie-scene.d.ts`) by a scene id. This folder keeps one scene per Scene
node; it has no UI (the body is `node-graph/scene/`, the editor
`scene-editor/`).

## Contents

| File | What |
|---|---|
| `sceneDirectory.ts` | One scene per Scene node, by node id: made on first use, kept while anything can bring the node back (an undo, a paste of a copy), freed once nothing can (`releaseScene`, called by app's `useRemovedModels` over `heldScenes`, #1490), all released when the document goes (`releaseAllScenes`). A removed node's scene keeps its content for the undo but not its GPU view: `settleScenes`, called on every edit of the graph (`node-graph/scene`; not on a step into or out of a Subgraph), drops it (`magerie.scene.dropView`) and makes it again on a worker when the node comes back (#1488). An opened document parks each saved scene's readers (`parkSceneBytes`, from `app/scenePersistence.ts`); the first use loads the tables, the held meshes and the pictures, and bytes that do not load are marked (`hasUnloadableScene`) so a save keeps them. `importGlbToNode` replaces a node's scene with a .glb's; `startSceneImport` does it on a worker (the drop's path: the board never waits), the node's `sceneImportState` running with its progress (`magerie.scene.importProgress`) and a Cancel (`cancelSceneImport`), or how it ended when the file did not open. A reopened scene's GPU view is made on a worker too (`magerie.scene.prepareAsync`), a running state with no Cancel; `copySceneToNode` gives a duplicate its own scene over the same held meshes; `setSceneObjectShown` is the eye. `onSceneChange` tells the body, the editor and the save. |
| `wired.ts` | The Scene node's Objects inputs (`in-object-1` to `in-object-16`, design `docs/design/3d-scene-stage.md` 3): `setSceneWired` hands the wired Mesh nodes' snapshots and slot pictures (a Skeleton's Character: all its meshes, one object, `others`, docs/design/3d-skeleton-wiring.md; an Effect node's effect by id, one object playing it, docs/design/effect-node.md 2) to the scene (the Scene node's execute), `sceneObjectsChange` is the count's rule: one spare input past the highest wired one (the Scene declares `capabilities.growingInputs`, and the graph reducer keeps the count in each wire's step). |
| `types.ts` | Public types. |
| `index.ts` | Entry. |

## Dependencies

The native `magerie.scene` binding only. The board, the editor and the app
depend on this, not the other way.

## Usage

```ts
import { sceneForNode, onSceneChange } from "../scene"

const id = sceneForNode(node.id)
const r = magerie.scene!.render(id, { width, height })
```
