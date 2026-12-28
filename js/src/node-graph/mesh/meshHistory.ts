// A Mesh edit as one undo step (docs/design/3d-mesh.md 4.3), the Sheet's
// bridge (js/src/spreadsheet/sheetHistory.ts): the mesh keeps its own history in the
// engine; each edit made through here appends one ActionLog action in the
// node's scope whose revert is the engine's undo and whose apply is its redo,
// so the two histories move together. Only an action calls the engine's undo
// or redo (the rule NativeStrokeSession follows). The action
// finds the mesh by node id when it runs, so it outlives the mount (#823).

//
// Wearing (src/core/mesh/MeshWear.h): a Mesh node wired into a Skeleton
// node wears its rig (skeletonWires.ts). The Skeleton node is the truth, so each of its steps wears
// every loaded wearer again in the same step, and a wire made or cut wears
// or unwears in the graph's step (wearForWires). An undo walks the group
// whole: a joint deleted and undone gives its wearers their weights back.
// A clip renamed on a Skeleton node carries to the Scenes playing it, in
// the same step (renameInScenes).

import type { ActionLog } from "../../actions"
import { runAsOneStep } from "../../actions"
import type { MeshOp, MeshOpOutcome, MeshShape } from "../../magerie"
import { MESH_HISTORY_STEPS, meshForNode, peekMeshForNode, noteMeshChanged, noteWearings, setSkeletonWireLookup, skeletonWires, wearersOf, wearSkeleton, isBuiltMesh, wearBuiltAgain, takeMeshInputNow } from "../../mesh"
import type { MeshWearing } from "../../mesh"
import { retargetClip } from "../../mesh"
import { forEachLevel } from "../../graph-model"
import { liveSceneForNode, noteSceneChanged } from "../../scene"
import type { Graph } from "../types"

let nextMeshActionId = 1
// The board's graph as settleWires last saw it mount.
let boardGraph: (() => Graph) | null = null

/** Runs one op on the node's mesh. An edit appends one undo step; a
 *  selection changes the mesh with none. Null when the engine refused it
 *  (magerie.mesh.lastError says why). */
function commitMeshOp(log: ActionLog | undefined, nodeId: string, op: MeshOp): MeshOpOutcome | null {
    // Not an engine op: the board's Take Input (an agent's op names it too).
    if ((op as { op: string }).op === "takeInput") return takeInputStep(log, nodeId)
    const meshId = meshForNode(nodeId)
    if (meshId === null) return null
    let out: MeshOpOutcome | null
    if (op.op === "retargetClip") {
        const result = retargetClip(meshId, op.profile, "apply")
        if (!result.report) return null
        out = { op: op.op, label: `Retarget ${result.report.clip}`, edit: true, made: { verts: [], edges: [], faces: [] }, retarget: result.report }
    } else out = magerie.mesh!.apply(meshId, op)
    if (!out) return null
    noteMeshChanged(nodeId)
    if (out.edit && log) appendMeshStep(log, nodeId, out.label)
    else if (!out.edit) endMeshRedo(log, nodeId)
    if (out.edit) wearAgain(log, nodeId, out.label)
    return out
}

/** The node's mesh wears `skeletonNodeId`'s (null: the wire cut), an undo
 *  step when anything changed. Null when there is no engine. `cause`: the
 *  label of the edit this wear follows (a key, a bone moved), which the
 *  step takes, so Undo names what the person did. A body part's mesh
 *  wears with no step of its own: its params are its undo, and it wears
 *  again after each of its Skeleton's undos and redos (appendMeshStep). */
function wearStep(log: ActionLog | undefined, nodeId: string, skeletonNodeId: string | null, cause?: string): MeshWearing | null {
    const worn = wearSkeleton(nodeId, skeletonNodeId, isBuiltMesh(nodeId))
    if (!worn) return null
    if (log && worn.adopted?.edit && skeletonNodeId) appendMeshStep(log, skeletonNodeId, cause ?? worn.adopted.label)
    if (log && worn.outcome.edit) appendMeshStep(log, nodeId, cause ?? worn.outcome.label)
    return { nodeId, skeletonNodeId, outcome: worn.outcome }
}

/** After a step on a Skeleton node's mesh, labelled `cause`: each loaded
 *  wearer wears it again in that step's name (a wearer not loaded yet does
 *  as it loads). */
function wearAgain(log: ActionLog | undefined, skeletonNodeId: string, cause: string): void {
    const made: MeshWearing[] = []
    for (const nodeId of wearersOf(skeletonNodeId)) {
        const worn = wearStep(log, nodeId, skeletonNodeId, cause)
        if (worn && worn.outcome.edit) made.push(worn)
    }
    noteWearings(made, false)
}

/** Every node id, every level. */
function nodeIds(graph: Graph): Set<string> {
    const out = new Set<string>()
    forEachLevel(graph, level => { for (const n of level.nodes) out.add(n.id) })
    return out
}

/** The board's graph as it mounts or is replaced (a document opened): each
 *  loaded mesh on a Skeleton wire that does not wear it yet wears it with no
 *  step (a file from before wearing); a mesh that loads later does as it
 *  loads. Sets the directory's wire lookup to `current`. */
export function settleWires(current: () => Graph): void {
    boardGraph = current
    setSkeletonWireLookup(nodeId => skeletonWires(current()).get(nodeId) ?? null)
    for (const [nodeId, skeletonNodeId] of skeletonWires(current())) {
        const id = peekMeshForNode(nodeId)
        if (id === undefined || magerie.mesh?.wornFrom(id) === skeletonNodeId) continue
        wearSkeleton(nodeId, skeletonNodeId, true)
    }
}

/** A graph step that made or cut a Skeleton wire: each Mesh node on it
 *  wears its new skeleton or none, in the same step. A wire to a node that
 *  went with it leaves the mesh (an undo brings both back). */
export function wearForWires(log: ActionLog | undefined, before: Graph, after: Graph): void {
    if (before === after) return
    const was = skeletonWires(before), now = skeletonWires(after)
    if (was.size === 0 && now.size === 0) return
    const present = nodeIds(after)
    const made: MeshWearing[] = []
    for (const [nodeId, skeletonNodeId] of now) {
        if (was.get(nodeId) === skeletonNodeId) continue
        const worn = wearStep(log, nodeId, skeletonNodeId)
        if (worn && worn.outcome.edit) made.push(worn)
    }
    for (const nodeId of was.keys()) {
        if (now.has(nodeId) || !present.has(nodeId) || peekMeshForNode(nodeId) === undefined) continue
        const worn = wearStep(log, nodeId, null)
        if (worn && worn.outcome.edit) made.push(worn)
    }
    if (made.length === 0) return
    const labels = new Map<string, string>()
    forEachLevel(after, level => { for (const n of level.nodes) labels.set(n.id, n.label ?? "") })
    forEachLevel(before, level => { for (const n of level.nodes) if (!labels.has(n.id)) labels.set(n.id, n.label ?? "") })
    for (const w of made) w.names = { body: labels.get(w.nodeId) ?? "", skeleton: labels.get(w.skeletonNodeId ?? "") ?? "" }
    noteWearings(made, true)
}

function appendMeshStep(log: ActionLog, nodeId: string, label: string): void {
    const step = (run: (id: string) => boolean): boolean => {
        const id = peekMeshForNode(nodeId)
        if (id === undefined) return false
        const ok = run(id)
        noteMeshChanged(nodeId)
        wearBuiltAgain(nodeId)
        return ok
    }
    const scope = `node:${nodeId}` as const
    log.setScopeCap(scope, MESH_HISTORY_STEPS)
    log.append({
        id: `mesh-${Date.now()}-${nextMeshActionId++}`,
        scope,
        kind: "mesh-edit",
        label,
        timestamp: Date.now(),
        apply: () => step(id => magerie.mesh!.redo(id)),
        revert: () => step(id => magerie.mesh!.undo(id)),
    })
}

/** One undo step on the node's mesh in the board's history. Given ops (an
 *  agent's call), runs them, stopping at the first the engine refuses: the
 *  ops before it stay, still one step, and `error` says why. Given `made`,
 *  the label of an edit the engine has already made (the 3D editor's
 *  viewport runs its ops natively), records that one, so the board's Undo
 *  walks the editor's edits too. Given `selected`, a selection step the
 *  viewport made in the mesh's own history: no board step, but a redo it
 *  ended ends on the board too. */
export function meshStep(log: ActionLog, nodeId: string, change: readonly MeshOp[] | { made: string; renamedClip?: { from: string; to: string } } | { selected: true }): { applied: MeshOpOutcome[]; error?: string } {
    if ("selected" in change) {
        endMeshRedo(log, nodeId)
        return { applied: [] }
    }
    if ("made" in change) {
        runAsOneStep(() => {
            appendMeshStep(log, nodeId, change.made)
            wearAgain(log, nodeId, change.made)
            if (change.renamedClip) renameInScenes(log, nodeId, change.renamedClip.from, change.renamedClip.to, change.made)
        })
        return { applied: [] }
    }
    const ops = change
    return runAsOneStep(() => {
        const applied: MeshOpOutcome[] = []
        for (const op of ops) {
            const out = commitMeshOp(log, nodeId, op)
            if (out === null && (op as { op: string }).op === "takeInput") return { applied, error: "Nothing waits on the node's Mesh input: it follows its input, or none is wired." }
            if (out === null) return { applied, error: magerie.mesh?.lastError() || "The mesh engine is unavailable." }
            applied.push(out)
        }
        return { applied }
    })
}

/** A selection step ends the mesh's redo branch, its edits too (Blender's
 *  and Maya's rule): the board drops the node's mesh-edit steps waiting to
 *  be redone, so the two histories stay together. */
function endMeshRedo(log: ActionLog | undefined, nodeId: string): void {
    const meshId = peekMeshForNode(nodeId)
    if (!log || meshId === undefined || !log.canRedo || (magerie.mesh?.history(meshId)?.redo ?? 0) > 0) return
    const scope = `node:${nodeId}`
    const cursor = log.getCursor()
    log.truncate((a, i) => i >= cursor && a.scope === scope && a.kind === "mesh-edit")
}

/** A held Mesh node takes the input waiting on its Mesh wire (#1449,
 *  docs/design/3d-mesh.md 8.4): its mesh becomes the input, one undo step
 *  ("Take Input"), and Undo brings the edits back. False when nothing
 *  waits. */
export function takeMeshInput(log: ActionLog | undefined, nodeId: string): boolean {
    return takeInputStep(log, nodeId) !== null
}

function takeInputStep(log: ActionLog | undefined, nodeId: string): MeshOpOutcome | null {
    if (!takeMeshInputNow(nodeId)) return null
    const label = "Take Input"
    if (log) appendMeshStep(log, nodeId, label)
    return { op: "takeInput", label, made: { verts: [], edges: [], faces: [] }, edit: true }
}

/** Replaces the node's mesh with a primitive: one undo step, which also
 *  restores the old mesh's origin (the engine keeps it with the mesh). The
 *  confirm rule is the caller's (mesh/primitives.ts replaceNeedsConfirm). */
export function replaceWithPrimitive(log: ActionLog | undefined, nodeId: string, shape: MeshShape): boolean {
    return commitMeshOp(log, nodeId, { op: "primitive", shape }) !== null
}

/** A clip of the Skeleton node's rig renamed `from` to `to`: on each Scene
 *  node, the blocks playing it on an object wired from the Skeleton or one
 *  of its wearers play the new name, a step each in the caller's, labelled
 *  `label` (what the person did). Undo renames them back rather than
 *  restoring a capture: the Scene takes the renamed rig on its next wire,
 *  and a capture does not restore over new meshes. */
function renameInScenes(log: ActionLog, skeletonNodeId: string, from: string, to: string, label: string): void {
    const graph = boardGraph?.()
    if (!graph || !magerie.scene) return
    const feeders = new Set([skeletonNodeId])
    for (const [nodeId, skeleton] of skeletonWires(graph)) if (skeleton === skeletonNodeId) feeders.add(nodeId)
    forEachLevel(graph, level => {
        for (const node of level.nodes) {
            if (node.type !== "scene") continue
            const prefix = `${node.id}-`
            const ports = new Set((level.connections ?? []).filter(c => c.toNodeId === node.id && feeders.has(c.fromNodeId) && c.toPortId.startsWith(prefix)).map(c => c.toPortId.slice(prefix.length)))
            if (ports.size === 0) continue
            const sceneId = liveSceneForNode(node.id)
            if (sceneId === undefined) continue
            const playing = new Set((magerie.scene!.clipBlocks(sceneId) ?? []).filter(b => b.clip === from).map(b => b.object))
            const objects = (magerie.scene!.objects(sceneId) ?? []).filter(o => o.port !== null && ports.has(o.port) && playing.has(o.id)).map(o => o.id)
            if (objects.length === 0) continue
            const sceneNodeId = node.id
            const rename = (a: string, b: string): boolean => {
                const id = liveSceneForNode(sceneNodeId)
                if (id === undefined) return false
                for (const object of objects) magerie.scene!.apply(id, { op: "renameClip", object, from: a, to: b })
                noteSceneChanged(sceneNodeId)
                return true
            }
            rename(from, to)
            log.append({
                id: `scene-clip-${Date.now()}-${nextMeshActionId++}`,
                scope: `node:${sceneNodeId}`,
                kind: "scene-edit",
                label,
                timestamp: Date.now(),
                apply: () => rename(from, to),
                revert: () => rename(to, from),
            })
        }
    })
}
