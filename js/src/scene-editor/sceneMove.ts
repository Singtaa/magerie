// Move (W) in the Scene editor: the viewport sends each moved object's
// place under its parent as the gizmo drags ("live"), then once more on the
// release ("commit") or "cancel". Live places go straight onto the scene
// with no step; the commit puts the scene back as the drag found it and
// makes the move one `set` step in the board's history (sceneOpStep.ts), so
// undo and redo see the whole drag as one edit.

import type { ActionLog } from "../actions"
import type { SceneOp } from "../magerie"
import { liveSceneForNode, noteSceneChanged } from "../scene"
import { sceneOpStep } from "./sceneOpStep"

export interface SceneMoveEvent {
    phase: "live" | "commit" | "cancel"
    moves: ReadonlyArray<{ object: number; position: [number, number, number] }>
}

export interface SceneMoveSession {
    /** One event from the viewport; true when the scene changed. */
    take: (event: SceneMoveEvent) => boolean
    /** Puts back any drag still open (the editor closing mid-drag). */
    dispose: () => void
}

const opsOf = (moves: SceneMoveEvent["moves"]): SceneOp[] =>
    moves.map(m => ({ op: "set", object: m.object, field: "position", value: m.position }))

export function createSceneMove(nodeId: string, getLog: () => ActionLog | null): SceneMoveSession {
    let capture: number | null = null
    const scene = () => magerie.scene
    const putBack = () => {
        const s = scene()
        const id = liveSceneForNode(nodeId)
        if (capture === null || !s) return
        if (id !== undefined) s.restore(id, capture)
        s.releaseCapture(capture)
        capture = null
    }
    return {
        take(event) {
            const s = scene()
            const id = liveSceneForNode(nodeId)
            if (!s || id === undefined) return false
            if (event.phase === "cancel") {
                const had = capture !== null
                putBack()
                if (had) noteSceneChanged(nodeId)
                return had
            }
            if (event.phase === "live") {
                if (capture === null) capture = s.capture(id)
                for (const op of opsOf(event.moves)) s.apply(id, op)
                return true
            }
            putBack()
            const n = event.moves.length
            return sceneOpStep(getLog(), nodeId, opsOf(event.moves), n === 1 ? "Move in Scene" : `Move ${n} objects in Scene`) !== null
        },
        dispose: putBack,
    }
}
