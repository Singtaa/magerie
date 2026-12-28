// The Scene node's wired objects (docs/design/3d-scene-stage.md 3): a Mesh
// node's mesh on an Objects input stands in the scene, live; an Effect
// node's effect plays in it (docs/design/effect-node.md 2). The inputs
// are in-object-1 to in-object-N; the node shows one spare past the last
// wired one, so wiring the spare makes the next.

import type { SceneWiredRow } from "../magerie"
import { growingInputsChange } from "../graph-model"
import { sceneForNode, noteSceneChanged } from "./sceneDirectory"
import type { SceneWiredInput } from "./types"

/** The most objects the Scene node takes by wire. */
export const SCENE_MAX_OBJECTS = 16

/** Object n's input (1-based). */
export function sceneObjectPort(n: number): string {
    return `in-object-${n}`
}

/** The Scene node's `objects` param for its wires: one past the highest
 *  wired input (the spare), undefined for the lone first. Null when the
 *  param already says so. */
export function sceneObjectsChange(
    params: { objects?: number } | undefined,
    connections: ReadonlyArray<{ toNodeId: string; toPortId: string }>,
    nodeId: string,
): { value: number | undefined } | null {
    return growingInputsChange(params?.objects, connections, nodeId, { param: "objects", prefix: "in-object-", max: SCENE_MAX_OBJECTS })
}

/** Hands a Scene node's wired meshes to its scene. True when the stage
 *  changed (the body and the save hear of it). */
export function setSceneWired(nodeId: string, inputs: SceneWiredInput[]): boolean {
    const id = magerie.scene ? sceneForNode(nodeId) : null
    if (id === null) return false
    const rows: SceneWiredRow[] = inputs.map(i => "effect" in i
        ? { port: i.port, name: i.name, effect: i.effect }
        : { port: i.port, name: i.name, mesh: i.mesh, albedos: i.albedos, ...(i.glows ? { glows: i.glows } : {}), ...(i.others?.length ? { others: i.others } : {}) })
    if (!magerie.scene!.setWired(id, rows)) return false
    noteSceneChanged(nodeId)
    return true
}
