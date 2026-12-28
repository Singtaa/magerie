// node-graph's scene domain (docs/design/3d-scene-node.md): the Scene node's
// body, the drop's "Open as one Mesh" note, and telling the scenes which nodes
// an edit removed or brought back. The scene itself is the
// scene module's (js/src/scene); the rest of node-graph reaches this folder
// through this file only.

import { registerNodeBody } from "../nodeBodyRegistry"
import { registerGraphWatcher } from "../graphWatchers"
import { forEachLevel } from "../../graph-model"
import { settleScenes } from "../../scene"
import type { Graph } from "../types"
import { SceneBody } from "./SceneNode"

export { noteOpenedAsScene } from "./sceneDropNote"

export function registerSceneNodeBody(): void {
    registerNodeBody("scene", SceneBody)
    registerGraphWatcher({ change: (before, after) => settleScenes(() => nodeIds(before), () => nodeIds(after)) })
}

/** Every node of the level and of the levels under it. */
function nodeIds(graph: Graph): ReadonlySet<string> {
    const ids = new Set<string>()
    forEachLevel(graph, level => { for (const n of level.nodes) ids.add(n.id) })
    return ids
}
