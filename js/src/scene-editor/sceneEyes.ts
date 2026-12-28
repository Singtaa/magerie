// Eyes on a Scene node's objects as one step in the document's journal
// (kind "scene-edit", the node's scope), as meshStep is a Mesh edit: each
// object's own flag written, a shown one taking its hidden folders with it;
// undo puts every flag back. The step finds the scene by node id when it
// runs, so it outlives the editor and the board's mount (#823).

import type { ActionLog } from "../actions"
import { liveSceneForNode, setSceneObjectShown } from "../scene"

let nextSceneActionId = 1

/** Own flags to write so each object shows or hides as asked: a shown one
 *  takes its hidden folders with it. */
function eyeChanges(sceneId: string, set: ReadonlyArray<{ object: number; shown: boolean }>): Array<{ object: number; from: boolean; to: boolean }> {
    const rows = magerie.scene!.objects(sceneId) ?? []
    const byId = new Map(rows.map(r => [r.id, r]))
    const want = new Map<number, boolean>()
    for (const { object, shown } of set) {
        if (!byId.has(object)) continue
        want.set(object, shown)
        if (!shown) continue
        for (let at = byId.get(object)!.parent, guard = 0; at !== null && guard < 256; guard++) {
            const r = byId.get(at)
            if (!r) break
            if (r.hidden) want.set(at, true)
            at = r.parent
        }
    }
    const out: Array<{ object: number; from: boolean; to: boolean }> = []
    for (const [object, to] of want) {
        const from = !byId.get(object)!.hidden
        if (from !== to) out.push({ object, from, to })
    }
    return out
}

/** Eyes on the node's objects; one step in `log` when given. False when
 *  nothing changed or the node has no scene. */
export function sceneEyeStep(log: ActionLog | null, nodeId: string, set: ReadonlyArray<{ object: number; shown: boolean }>): boolean {
    const sceneId = liveSceneForNode(nodeId)
    if (sceneId === undefined || !magerie.scene) return false
    const changes = eyeChanges(sceneId, set)
    if (changes.length === 0) return false
    const write = (to: (c: { from: boolean; to: boolean }) => boolean) => {
        let ok = true
        for (const c of changes) ok = setSceneObjectShown(nodeId, c.object, to(c)) && ok
        return ok
    }
    write(c => c.to)
    if (log) {
        const hides = changes.every(c => !c.to), shows = changes.every(c => c.to)
        log.append({
            id: `scene-${Date.now()}-${nextSceneActionId++}`,
            scope: `node:${nodeId}`,
            kind: "scene-edit",
            label: shows ? "Show in Scene" : hides ? "Hide in Scene" : "Solo in Scene",
            timestamp: Date.now(),
            apply: () => write(c => c.to),
            revert: () => write(c => c.from),
        })
    }
    return true
}
