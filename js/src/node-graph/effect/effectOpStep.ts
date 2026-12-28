// Any of an effect's ops as one step in the document's journal (kind
// "effect-edit", the node's scope): the editor's hand edits, the Action
// Bar's replays and an agent's ops alike. The model is captured natively
// before and after (magerie.effect.capture: the model is immutable, so a
// capture is the model itself), so undo and redo put back exactly what the
// ops changed. A batch is all or nothing, and one step.

import type { ActionLog } from "../../actions"
import { liveEffectForNode, noteEffectChanged } from "../../effect"
import type { EffectOp, EffectOpResult } from "../../magerie"
import type { ChangePhase } from "../../utils"

let nextStepId = 1

const LABELS: Record<string, string> = {
    preset: "Preset", add: "Add", remove: "Remove", order: "Order", burst: "Burst", set: "Set",
}

/** Read the effect or move the preview: no edit, no step. */
function reads(op: EffectOp): boolean {
    return op.op === "dump" || op.op === "time"
}

/** Applies `ops` to the node's effect, one undo step in `log` when given
 *  (none when they changed nothing). The results in order, or null when the node has no effect or an op
 *  fails (the effect as it was; magerie.effect.lastError says why). */
export function effectOpStep(log: ActionLog | null, nodeId: string, ops: EffectOp | readonly EffectOp[], label?: string): EffectOpResult[] | null {
    const effectId = liveEffectForNode(nodeId)
    const effect = magerie.effect
    if (effectId === undefined || !effect) return null
    const list: readonly EffectOp[] = Array.isArray(ops) ? ops : [ops as EffectOp]
    if (list.every(reads)) {
        const out: EffectOpResult[] = []
        for (const op of list) {
            const r = effect.apply(effectId, op)
            if (!r) return null
            out.push(r)
        }
        if (list.some(op => op.op === "time")) noteEffectChanged(nodeId)
        return out
    }
    const before = effect.capture(effectId)
    if (before === null) return null
    const was = effect.info(effectId)?.revision
    const results: EffectOpResult[] = []
    for (const op of list) {
        const r = effect.apply(effectId, op)
        if (r) {
            results.push(r)
            continue
        }
        // A restore that works leaves lastError the op's, for the caller.
        effect.restore(effectId, before)
        effect.releaseCapture(before)
        return null
    }
    // Ops that changed nothing are no step.
    if (effect.info(effectId)?.revision === was) {
        effect.releaseCapture(before)
        return results
    }
    noteEffectChanged(nodeId)
    appendStep(log, nodeId, before, list, label)
    return results
}

/** The model before a drag that is running, by node. */
const dragging = new Map<string, { effectId: string; before: number }>()

/** One op of a drag (a number dragged, a ramp's point moved): "live" ops
 *  change the effect with no step, the "commit" (or an op with no phase)
 *  makes one step from where the drag began. False when the op fails
 *  (magerie.effect.lastError says why). */
export function effectDragStep(log: ActionLog | null, nodeId: string, op: EffectOp, phase: ChangePhase | undefined, label?: string): boolean {
    const effectId = liveEffectForNode(nodeId)
    const effect = magerie.effect
    if (effectId === undefined || !effect) return false
    let held = dragging.get(nodeId)
    if (held && held.effectId !== effectId) {
        effect.releaseCapture(held.before)
        dragging.delete(nodeId)
        held = undefined
    }
    if (phase === "live") {
        if (!held) {
            const before = effect.capture(effectId)
            if (before === null) return false
            dragging.set(nodeId, { effectId, before })
        }
        if (!effect.apply(effectId, op)) return false
        noteEffectChanged(nodeId)
        return true
    }
    if (!held) return effectOpStep(log, nodeId, op, label) !== null
    dragging.delete(nodeId)
    if (!effect.apply(effectId, op)) {
        effect.restore(effectId, held.before)
        effect.releaseCapture(held.before)
        noteEffectChanged(nodeId)
        return false
    }
    noteEffectChanged(nodeId)
    appendStep(log, nodeId, held.before, [op], label)
    return true
}

/** The step from `before` to the node's effect now (released when there is
 *  no journal). */
function appendStep(log: ActionLog | null, nodeId: string, before: number, list: readonly EffectOp[], label?: string): void {
    const effect = magerie.effect!
    const after = effect.capture(liveEffectForNode(nodeId)!)!
    const put = (capture: number) => {
        // The node's effect when the step runs; one made again since (a
        // reload) is not the one captured: the step cannot run.
        const id = liveEffectForNode(nodeId)
        if (id === undefined || !effect.restore(id, capture)) return false
        noteEffectChanged(nodeId)
        return true
    }
    if (log) {
        const names = [...new Set(list.filter(op => !reads(op)).map(op => LABELS[op.op] ?? op.op))]
        log.append({
            id: `effect-op-${Date.now()}-${nextStepId++}`,
            scope: `node:${nodeId}`,
            kind: "effect-edit",
            label: label ?? `${names.join(", ")} in Effect`,
            timestamp: Date.now(),
            apply: () => put(after),
            revert: () => put(before),
        })
    } else {
        effect.releaseCapture(before)
        effect.releaseCapture(after)
    }
}
