// Frees the mesh, scene or effect of a node nothing can bring back (#1490).
//
// A removed node's model stays in memory, held by node id, because an undo
// finds it there and a paste copies it from there. This drops it once neither
// can: the node is on no level of the document, in no graph an undo or redo
// step still holds (Action.retainedGraphs, the rule the save's asset GC
// follows), not in the node clipboard's package, and not open in an editor.
// The node's cached outputs go too: a Mesh's hold the same mesh.
//
// The check runs a moment after a step lands or leaves the history and after
// a copy, never inside either: a paste copies its models in the same call that
// puts its nodes on the board, and the log takes no change from a listener.
// A copy made outside the board (text, another app) ends the node clipboard
// with no event; the next step's check finds that.

import { useEffect } from "react"
import type { Action, ActionLog } from "../actions"
import { forEachNodeDeep } from "../graph-model"
import { getClipboardPackage, onClipboardPackageChange } from "../node-graph"
import { heldMeshes, releaseMesh } from "../mesh"
import { heldScenes, releaseScene } from "../scene"
import { heldEffects, releaseEffect } from "../effect"
import type { DocumentModels } from "./types"

/** A slider drag is dozens of steps a second: at most two checks in one. */
const CHECK_DELAY_MS = 500

const KINDS: ReadonlyArray<{ held: () => ReadonlyMap<string, string>; release: (nodeId: string) => void }> = [
    { held: heldMeshes, release: releaseMesh },
    { held: heldScenes, release: releaseScene },
    { held: heldEffects, release: releaseEffect },
]

interface IdNode { id: string; subgraph?: unknown }

/** The models (native ids, never used twice) whose node was in the document or
 *  its history at a check. One that was in neither belongs to a node on its
 *  way there (an import makes the mesh first), and stays. Kept here, not in
 *  the hook, so a remount of the board forgets none. */
let known = new Set<string>()

// The mounted board's check, for tests.
let checkNow: (() => void) | null = null

/** Runs the check at once, so a test that says a model is kept knows it ran. */
export function _checkRemovedModelsForTests(): void {
    if (!checkNow) throw new Error("no board with useRemovedModels is mounted")
    checkNow()
}

/** One check of every model. `holders` remembers, by node id, the step that
 *  held a removed node last time, so a check walks the history only for the
 *  nodes whose step has left it. */
function releaseUnreachable(log: ActionLog, models: DocumentModels, holders: Map<string, Action>): void {
    const held = KINDS.flatMap(kind => [...kind.held()].map(([nodeId, modelId]) => ({ nodeId, modelId, release: kind.release })))
    if (held.length === 0) {
        known.clear()
        holders.clear()
        return
    }
    const present = new Set<string>()
    forEachNodeDeep(models.getDocumentGraph().nodes as readonly IdNode[], n => { present.add(n.id) })
    const missing = held.filter(m => !present.has(m.nodeId))
    if (missing.length > 0) findHolders(log, new Set(missing.map(m => m.nodeId)), holders)
    else holders.clear()

    const kept = new Set<string | undefined>([...present, ...holders.keys()])
    if (missing.length > 0) {
        for (const nodeId of models.getOpenNodes()) kept.add(nodeId)
        forEachNodeDeep((getClipboardPackage()?.nodes ?? []) as readonly IdNode[], n => { kept.add(n.id) })
    }

    const next = new Set<string>()
    const gone = new Set<string>()
    for (const { nodeId, modelId, release } of held) {
        if (kept.has(nodeId)) {
            next.add(modelId)
        } else if (known.has(modelId)) {
            release(nodeId)
            models.dropNodeOutputs(nodeId)
            gone.add(nodeId)
        }
    }
    known = next
    // Edits of a node that cannot come back: an Undo press that does nothing.
    for (const nodeId of gone) log.dropScope(`node:${nodeId}`)
}

/** Leaves in `holders` a step still in the log for each of `nodeIds` one
 *  holds, newest first: a node just removed is in the newest. */
function findHolders(log: ActionLog, nodeIds: ReadonlySet<string>, holders: Map<string, Action>): void {
    const actions = log.getActions()
    const live = new Set(actions)
    for (const [nodeId, action] of [...holders]) if (!nodeIds.has(nodeId) || !live.has(action)) holders.delete(nodeId)
    const wanted = new Set([...nodeIds].filter(id => !holders.has(id)))
    // Successive steps share most node objects: each is walked once.
    const walked = new WeakSet<object>()
    for (let i = actions.length - 1; i >= 0 && wanted.size > 0; i--) {
        const action = actions[i]
        for (const graph of action.retainedGraphs ?? []) {
            const nodes = (graph as { nodes?: unknown } | null)?.nodes
            if (!Array.isArray(nodes) || walked.has(nodes)) continue
            walked.add(nodes)
            forEachNodeDeep(nodes as IdNode[], (n): void | false => {
                if (walked.has(n)) return false
                walked.add(n)
                if (wanted.delete(n.id)) holders.set(n.id, action)
            })
        }
    }
}

/** Frees removed nodes' models as the last step or copy that holds them goes.
 *  Without `models` (a board that cannot say what its whole document is)
 *  nothing is freed. */
export function useRemovedModels(log: ActionLog, models: DocumentModels | undefined): void {
    useEffect(() => {
        if (!models) return
        const holders = new Map<string, Action>()
        let timer: ReturnType<typeof setTimeout> | null = null
        const check = () => releaseUnreachable(log, models, holders)
        const ask = () => {
            timer ??= setTimeout(() => {
                timer = null
                check()
            }, CHECK_DELAY_MS)
        }
        checkNow = check
        const offs = [
            log.subscribe(event => { if (event.type === "stateChanged") ask() }),
            onClipboardPackageChange(ask),
        ]
        ask()
        return () => {
            for (const off of offs) off()
            if (checkNow === check) checkNow = null
            if (timer !== null) clearTimeout(timer)
        }
    }, [log, models])
}
