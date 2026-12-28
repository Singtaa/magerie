// Any of the scene's ops as one step in the document's journal (kind
// "scene-edit", the node's scope): the editor's hand edits, the Action
// Bar's replays and an agent's ops alike. The scene's edit state is captured
// natively before and after (magerie.scene.capture: objects, blocks, keys,
// events, fps, light), so undo and redo put back exactly what the ops
// changed, with no inverse to write for each op. A batch is all or nothing, and one step.

import type { ActionLog } from "../actions"
import type { SceneOp, SceneOpResult } from "../magerie"
import { liveSceneForNode, noteSceneChanged } from "../scene"

let nextStepId = 1

const LABELS: Record<string, string> = {
    set: "Set", add: "Add", effect: "Effect", light: "Light", parent: "Hang", key: "Key", play: "Play", fire: "Fire", mark: "Mark",
}

/** Read the scene or move its time: no edit, no step. */
function reads(op: SceneOp): boolean {
    return op.op === "dump" || (op.op === "time" && op.fps === undefined)
}

/** Applies `ops` to the node's scene, one undo step in `log` when given.
 *  The results in order, or null when the node has no scene or an op
 *  fails (the scene as it was; magerie.scene.lastError says why, and
 *  `failed.index` which op). */
export function sceneOpStep(log: ActionLog | null, nodeId: string, ops: SceneOp | readonly SceneOp[], label?: string, failed?: { index?: number }): SceneOpResult[] | null {
    const sceneId = liveSceneForNode(nodeId)
    const scene = magerie.scene
    if (sceneId === undefined || !scene) return null
    const list: readonly SceneOp[] = Array.isArray(ops) ? ops : [ops as SceneOp]
    if (list.every(reads)) {
        const out: SceneOpResult[] = []
        for (const [i, op] of list.entries()) {
            const r = scene.apply(sceneId, op)
            if (!r) {
                if (failed) failed.index = i
                return null
            }
            out.push(r)
        }
        return out
    }
    const before = scene.capture(sceneId)
    if (before === null) return null
    const results: SceneOpResult[] = []
    for (const [i, op] of list.entries()) {
        const r = scene.apply(sceneId, op)
        if (r) {
            results.push(r)
            continue
        }
        if (failed) failed.index = i
        // A restore that works leaves lastError the op's, for the caller.
        scene.restore(sceneId, before)
        scene.releaseCapture(before)
        return null
    }
    const after = scene.capture(sceneId)!
    noteSceneChanged(nodeId)
    const put = (capture: number) => {
        // The node's scene when the step runs; a scene made again since (a
        // reload) is not the one captured: the step cannot run.
        const id = liveSceneForNode(nodeId)
        if (id === undefined || !scene.restore(id, capture)) return false
        noteSceneChanged(nodeId)
        return true
    }
    if (log) {
        const names = [...new Set(list.filter(op => !reads(op)).map(op => LABELS[op.op] ?? op.op))]
        log.append({
            id: `scene-op-${Date.now()}-${nextStepId++}`,
            scope: `node:${nodeId}`,
            kind: "scene-edit",
            label: label ?? `${names.join(", ")} in Scene`,
            timestamp: Date.now(),
            apply: () => put(after),
            revert: () => put(before),
        })
    } else {
        scene.releaseCapture(before)
        scene.releaseCapture(after)
    }
    return results
}
