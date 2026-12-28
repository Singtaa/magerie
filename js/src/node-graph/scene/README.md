# node-graph/scene/

The Scene node's board side (docs/design/3d-scene-node.md): its body, the
scene drawn from the node's saved camera (`SceneNode.tsx`), and the note a
.glb drop leaves on it, "Opened as a Scene. Open as one Mesh"
(`sceneDropNote.ts`), shown in the title pill until taken or the scene
changes. It also tells the scenes which nodes an edit removed or brought back,
an undo's too (`settleScenes`, a `change` watcher in `../graphWatchers.ts`).
Going into a Subgraph or out of one is no edit: the Scenes on the other levels
keep their views. The scene is `js/src/scene`'s; the editor `js/src/scene-editor`.
Reached from the rest of node-graph through `index.ts` only.
