// One native editable mesh per Mesh node, by node id (docs/design/3d-mesh.md
// section 5), the Spreadsheet's rule (sheet/sheetDirectory.ts).
//
// The mesh outlives its component: the board remounts nodes, and an undone
// delete brings a node back under the same id. So a node's mesh is made on
// first use and kept while anything can bring the node back: a removed node's
// goes once no undo step and no copy holds the node (releaseMesh, from app's
// useRemovedModels), and every mesh goes when the document does
// (releaseAllMeshes).
//
// An opened document parks each saved mesh's bytes by node id
// (parkMeshBytes); the first use loads them. A node with no saved bytes is
// a new Cube: it is never stored until a save. A Skeleton node keeps its
// joints in a mesh of its own here too, with no geometry, only a rig
// (docs/design/3d-rigging-plan.md section 2): skeletonForNode seeds it empty.
// Bytes that do not load leave the node an empty mesh and mark it, so a save
// never overwrites the saved bytes with it (keepsSavedMesh), and say so in
// a toast naming the node and why. A load that set something aside or
// mended it (a clip it could not read, a weight that was not a number:
// docs/design/mmesh-bad-layer.md) says that too, and a save keeps the saved
// bytes until the mesh's first edit, which says what
// saving will drop.

import type { MeshOpOutcome } from "../magerie"
import type { MeshChange } from "./types"
import { clearMeshViewLooks } from "./viewLook"
import { NEW_MESH_SHAPE } from "./primitives"

/** The engine's own undo steps per mesh; the ActionLog scope keeps as many. */
export const MESH_HISTORY_STEPS = 200

const byNode = new Map<string, string>()
// The nodes whose mesh a body part builds from its params (generatedMeshForNode).
const built = new Set<string>()
// The snapshot each such mesh holds now: the build's output, or the one a cache hit recalled.
const builtAs = new Map<string, string>()
const parked = new Map<string, { read: () => ArrayBuffer | null; label: string }>()
// The nodes whose mesh came from the document's saved bytes.
const opened = new Set<string>()
// A wired Mesh node's input at its last run (#1449): the snapshot (not
// retained: the upstream node's output holds it) and its content hash.
const inputs = new Map<string, { snapshot: string; hash: string | null }>()
// The snapshot each wired node last took, this session: the same one again
// (a material's change) is nothing to take.
const tookSnapshot = new Map<string, string>()
const unloadable = new Set<string>()
// Opened with a gap: the content revision it opened at, and what it lacks.
const lossy = new Map<string, { content: number; label: string; notice: string }>()
const listeners = new Set<(nodeId: string, change: MeshChange) => void>()

/** The node's mesh from now on; native readers that know only the node
 *  (Record Mode's board hash) find it too. */
function own(nodeId: string, id: string): void {
    byNode.set(nodeId, id)
    magerie.mesh!.bindNode(id, nodeId)
}

function make(): string | null {
    const id = magerie.mesh?.create() ?? null
    if (id !== null) magerie.mesh!.setHistoryCap(id, MESH_HISTORY_STEPS)
    return id
}

function load(nodeId: string): string | null {
    const saved = parked.get(nodeId)
    if (!saved) return null
    parked.delete(nodeId)
    const bytes = saved.read()
    const id = make()
    if (id === null) return null
    if (!bytes || !magerie.mesh!.load(id, bytes)) {
        unloadable.add(nodeId)
        opened.add(nodeId)
        const why = (bytes ? magerie.mesh!.lastError() : "") || "its saved bytes are missing"
        console.warn(`mesh: the saved mesh of node ${nodeId} did not load (${why}); it is kept as saved`)
        toast(`Can't open ${saved.label}`, `${capital(why)}. It shows empty; saving keeps the saved mesh.`)
    } else {
        opened.add(nodeId)
        const notice = magerie.mesh!.lastNotice()
        wearOnLoad(nodeId, id)
        if (notice) {
            toast(`${capital(saved.label)} opened with a gap`, `${capital(notice)}.`)
            lossy.set(nodeId, { content: magerie.mesh!.info(id)?.contentRevision ?? -1, label: saved.label, notice })
        }
    }
    own(nodeId, id)
    return id
}

// The Skeleton node a Mesh node is wired into on the board, set by the board's history
// (node-graph useGraphHistory): a mesh that loads after the board mounted,
// from a file made before wearing, wears what it is wired to.
let wireOf: (nodeId: string) => string | null = () => null

/** Tells the directory how to find the Skeleton a Mesh node is wired into. */
export function setSkeletonWireLookup(lookup: (nodeId: string) => string | null): void {
    wireOf = lookup
}

/** The node's mesh wears Skeleton node `skeletonNodeId`'s rig, or cuts the
 *  wire with null (src/core/mesh/MeshWear.h). An empty Skeleton node first
 *  wired to a body rigged elsewhere takes the body's rig first (`adopted`),
 *  clips and all, so wearing it loses nothing. `settle`: no step on a mesh
 *  with no history (a wear as it opens). Null without the engine. */
export function wearSkeleton(nodeId: string, skeletonNodeId: string | null, settle = false): { outcome: MeshOpOutcome; adopted: MeshOpOutcome | null } | null {
    const id = byNode.get(nodeId) ?? ensure(nodeId, true)
    if (id === null) return null
    const engine = magerie.mesh!
    if (skeletonNodeId === null) {
        const outcome = engine.wear(id, null)
        return outcome ? { outcome, adopted: null } : null
    }
    const skeleton = ensure(skeletonNodeId, false)
    if (skeleton === null) return null
    let adopted: MeshOpOutcome | null = null
    if (!engine.wornFrom(id) && (engine.info(skeleton)?.skeleton?.length ?? 0) === 0 && (engine.info(id)?.skeleton?.length ?? 0) > 0) {
        adopted = engine.adoptRig(skeleton, id, settle)
        if (adopted) noteMeshChanged(skeletonNodeId)
    }
    const outcome = engine.wear(id, skeleton, skeletonNodeId, settle)
    if (outcome?.changed) noteMeshChanged(nodeId)
    return outcome ? { outcome, adopted } : null
}

/** A mesh as it opens wears its Skeleton node again (a wearer's file holds
 *  its joints and no clips), or the one it is wired to (a file from before
 *  wearing), with no step: the node is the truth. */
function wearOnLoad(nodeId: string, id: string): void {
    const from = magerie.mesh!.wornFrom(id) || wireOf(nodeId)
    if (!from) return
    own(nodeId, id)
    wearSkeleton(nodeId, from, true)
}

/** The nodes whose loaded meshes wear Skeleton node `skeletonNodeId`. A
 *  wearer not loaded yet wears it as it loads. */
export function wearersOf(skeletonNodeId: string): string[] {
    const out: string[] = []
    for (const [nodeId, id] of byNode) if (magerie.mesh!.wornFrom(id) === skeletonNodeId) out.push(nodeId)
    return out
}

/** The node's mesh id: its saved mesh on first use, else a new Cube resting
 *  on the ground, with no undo step. Null if the engine is missing or failed (magerie.mesh.lastError
 *  says why). */
export function meshForNode(nodeId: string): string | null {
    return ensure(nodeId, true)
}

/** A Skeleton node's engine mesh: its saved one on first use, else an
 *  empty one (no joints yet), with no undo step. */
export function skeletonForNode(nodeId: string): string | null {
    return ensure(nodeId, false)
}

function ensure(nodeId: string, cube: boolean): string | null {
    const known = byNode.get(nodeId) ?? load(nodeId)
    if (known !== null && known !== undefined) return known
    const id = make()
    if (id === null) return null
    // Built resting on the ground, as every primitive is.
    if (cube) magerie.mesh!.apply(id, { op: "primitive", shape: NEW_MESH_SHAPE })
    // The seed is where the node starts, not a step to undo.
    magerie.mesh!.clearHistory(id)
    own(nodeId, id)
    if (cube) wearOnLoad(nodeId, id)
    return id
}

/** A body-part node's mesh (docs/design/3d-body-parts.md): made empty on
 *  first use, kept by node id as a Mesh node's is so every reader of a
 *  node's mesh finds it, never parked or saved (the node builds it again
 *  from its params), with no undo of its own (the params are what undo).
 *  Null without the engine. */
export function generatedMeshForNode(nodeId: string): string | null {
    const known = byNode.get(nodeId)
    if (known !== undefined) return known
    const id = magerie.mesh?.create() ?? null
    if (id === null) return null
    magerie.mesh!.setHistoryCap(id, 1)
    own(nodeId, id)
    built.add(nodeId)
    return id
}

/** True for a node whose mesh a body part builds (generatedMeshForNode):
 *  its wears make no step, as its params are its undo. */
export function isBuiltMesh(nodeId: string): boolean {
    return built.has(nodeId)
}

/** A body part's mesh just built: wired into a Skeleton node, the Skeleton's
 *  joints fit the body (the dials moved them; its pose, clips and joints of
 *  its own kept) and the body wears it again, none of it a step, as the
 *  dials are the undo. An empty Skeleton takes the body's rig. */
export function wearBuilt(nodeId: string): void {
    const from = wireOf(nodeId)
    const id = byNode.get(nodeId)
    if (!from || id === undefined) return
    const skeleton = ensure(from, false)
    if (skeleton === null) return
    if ((magerie.mesh!.info(skeleton)?.skeleton?.length ?? 0) > 0 && (magerie.mesh!.fitRig(skeleton, id) ?? 0) > 0) noteMeshChanged(from)
    // A Skeleton that has just taken the body's joints: a fit notes where
    // they are (it moves none), so a joint moved by hand from here keeps
    // its move through the next build.
    if (wearSkeleton(nodeId, from, true)?.adopted) magerie.mesh!.fitRig(skeleton, id)
}

/** A body part's build gave `snapshot` as its output: what its mesh holds now. */
export function noteBuiltAs(nodeId: string, snapshot: string): void {
    builtAs.set(nodeId, snapshot)
}

/** A body part's earlier output shown again by a cache hit (an undo, a dial
 *  put back: no build runs): its engine mesh takes that snapshot, with no
 *  step, and a Skeleton wired to it fits it again (wearBuilt). A part whose
 *  first output is a hit (a second Torso with the first one's dials: one
 *  cache entry serves both) has no mesh yet: it starts from that output,
 *  so its preview draws and a Skeleton finds it. */
export function recallBuilt(nodeId: string, snapshot: string): void {
    if (builtAs.get(nodeId) === snapshot) return
    const known = byNode.get(nodeId)
    if (known !== undefined && !built.has(nodeId)) return
    const id = known ?? generatedMeshForNode(nodeId)
    if (id === null || !magerie.mesh!.copyFrom(id, snapshot)) return
    builtAs.set(nodeId, snapshot)
    magerie.mesh!.clearHistory(id)
    wearBuilt(nodeId)
    noteMeshChanged(nodeId)
}

/** After Skeleton node `skeletonNodeId`'s undo or redo: the built bodies
 *  wearing it wear it again, with no step (their meshes keep no history to
 *  walk with it). */
export function wearBuiltAgain(skeletonNodeId: string): void {
    for (const nodeId of wearersOf(skeletonNodeId)) if (built.has(nodeId)) wearSkeleton(nodeId, skeletonNodeId, true)
}

/** The node's mesh id if it has one, without making or loading it. */
export function peekMeshForNode(nodeId: string): string | undefined {
    return byNode.get(nodeId)
}

/** The node's mesh id if it has one or its saved bytes load; never builds
 *  one (a save writes what exists). */
export function liveMeshForNode(nodeId: string): string | undefined {
    return byNode.get(nodeId) ?? load(nodeId) ?? undefined
}

/** True when a save must keep the node's saved mesh: it did not load, or
 *  it opened with a gap and is not edited yet. */
export function keepsSavedMesh(nodeId: string): boolean {
    return unloadable.has(nodeId) || stillLossy(nodeId)
}

/** Opened with a gap and unedited; the first edit drops the mark. */
function stillLossy(nodeId: string): boolean {
    const gap = lossy.get(nodeId)
    const meshId = byNode.get(nodeId)
    if (!gap || meshId === undefined) return false
    if ((magerie.mesh!.info(meshId)?.contentRevision ?? -1) === gap.content) return true
    lossy.delete(nodeId)
    toast(`Saving ${gap.label} drops what it opened without`, `${capital(gap.notice)}.`)
    return false
}

/** Parks a saved mesh's bytes for its node; read on the node's first use.
 *  `label` names the node in a toast if they do not load. */
export function parkMeshBytes(nodeId: string, read: () => ArrayBuffer | null, label = "a Mesh node"): void {
    parked.set(nodeId, { read, label })
}

function toast(title: string, detail: string): void {
    if (magerie.progress) magerie.progress.fail(magerie.progress.start(title, 100), detail)
}

function capital(s: string): string {
    return s.charAt(0).toUpperCase() + s.slice(1).replace(/\.$/, "")
}

/** A duplicated or pasted node: its own mesh, sharing the source's data
 *  until either is edited (copy-on-write natively). False when the source
 *  has no mesh yet (the copy then builds from its origin like a new node). */
export function copyMeshToNode(nodeId: string, sourceNodeId: string): boolean {
    const source = liveMeshForNode(sourceNodeId)
    if (source === undefined || nodeId === sourceNodeId) return false
    return takeMesh(nodeId, source, {})
}

/** A wired Mesh node's run with `snapshotId` on its Mesh input (#1449,
 *  docs/design/3d-mesh.md 8.4): an edit holds the node. Unedited, with
 *  nothing of an edit left to redo, it follows: its mesh becomes the input
 *  (shared until its first edit, no history), remembered as fed (the
 *  engine's fed record, saved with the mesh). Edited, it keeps its mesh and
 *  the input waits (meshInputWaiting) until Take Input (takeMeshInput). A
 *  Skeleton node's Skeleton input (`kind` "skeleton") follows the same way:
 *  the rig and its meshes become the node's. A
 *  node never fed (a new one, or a file from before the record) follows
 *  when its mesh is the input's already, or is untouched this session (a
 *  new Cube, a primitive picked, no step); edited work, or bytes from the
 *  document that differ, hold. The listeners hear a take as a change from
 *  the run, already in its output, and a wait as a change too, so the body
 *  shows it. */
export function followMeshInput(nodeId: string, snapshotId: string, kind: "mesh" | "skeleton" = "mesh"): void {
    // A Skeleton node's mesh starts empty (skeletonForNode), never a Cube.
    const id = ensure(nodeId, kind === "mesh")
    if (id === null) return
    const engine = magerie.mesh!
    const was = inputs.get(nodeId)
    const hash = was?.snapshot === snapshotId ? was.hash : engine.snapshotHash(snapshotId)
    inputs.set(nodeId, { snapshot: snapshotId, hash })
    const waitingBefore = was !== undefined && waiting(nodeId, id, was.hash)
    if (follows(nodeId, id, hash)) {
        if (tookSnapshot.get(nodeId) === snapshotId && engine.info(id)?.fed?.hash === hash) return
        if (feed(nodeId, id, snapshotId, false)) noteMeshChanged(nodeId, { ran: true })
        return
    }
    if (waiting(nodeId, id, hash) !== waitingBefore) noteMeshChanged(nodeId, { ran: true })
}

/** The wire into a node's Mesh input gone: it keeps its mesh, and nothing
 *  waits. */
export function forgetMeshInput(nodeId: string): void {
    if (!inputs.delete(nodeId)) return
    tookSnapshot.delete(nodeId)
    noteMeshChanged(nodeId, { ran: true })
}

/** True when a wired node's input differs from what its mesh took, and the
 *  node holds its edits instead of following (the body's Take Input). */
export function meshInputWaiting(nodeId: string): boolean {
    const id = byNode.get(nodeId)
    const input = inputs.get(nodeId)
    return id !== undefined && input !== undefined && waiting(nodeId, id, input.hash)
}

/** The node's mesh becomes its waiting input as one engine undo step
 *  ("Take Input"); the caller records the board's step (node-graph
 *  meshHistory.takeMeshInput). False when nothing waits or the input is no
 *  longer there (its upstream output went: the board runs it again). */
export function takeMeshInputNow(nodeId: string): boolean {
    const id = byNode.get(nodeId)
    const input = inputs.get(nodeId)
    if (id === undefined || input === undefined || !waiting(nodeId, id, input.hash)) return false
    if (!feed(nodeId, id, input.snapshot, true)) return false
    noteMeshChanged(nodeId)
    return true
}

function follows(nodeId: string, id: string, inputHash: string | null): boolean {
    const engine = magerie.mesh!
    const info = engine.info(id)
    if (!info) return false
    const history = engine.history(id)
    // An edit undone is still the person's while it can be redone.
    if ((history?.redo ?? 0) > 0) return false
    if (info.fed) return !info.fed.edited
    if (unloadable.has(nodeId)) return false
    if (inputHash !== null && info.hash === inputHash) return true
    return !opened.has(nodeId) && info.origin.kind !== "edited" && (history?.undo ?? 0) === 0
}

function waiting(nodeId: string, id: string, inputHash: string | null): boolean {
    if (follows(nodeId, id, inputHash)) return false
    const info = magerie.mesh!.info(id)
    return !!info && inputHash !== (info.fed?.hash ?? info.hash)
}

function feed(nodeId: string, id: string, snapshotId: string, step: boolean): boolean {
    if (!magerie.mesh!.feed(id, snapshotId, step)) return false
    tookSnapshot.set(nodeId, snapshotId)
    parked.delete(nodeId)
    unloadable.delete(nodeId)
    lossy.delete(nodeId)
    return true
}

function takeMesh(nodeId: string, source: string, change: MeshChange): boolean {
    // The node's body may have built its seed already: replace it.
    const existing = byNode.get(nodeId)
    const id = existing ?? make()
    if (id === null) return false
    if (!magerie.mesh!.copyFrom(id, source)) {
        if (existing === undefined) magerie.mesh!.release(id)
        return false
    }
    parked.delete(nodeId)
    unloadable.delete(nodeId)
    lossy.delete(nodeId)
    own(nodeId, id)
    noteMeshChanged(nodeId, change)
    return true
}

/** Every node with a mesh in memory, removed ones included, and its mesh id. */
export function heldMeshes(): ReadonlyMap<string, string> {
    return byNode
}

/** Releases one node's mesh: the node is gone and nothing can bring it back.
 *  The listeners hear it as `gone`. */
export function releaseMesh(nodeId: string): void {
    const id = byNode.get(nodeId)
    if (id === undefined) return
    magerie.mesh?.release(id)
    byNode.delete(nodeId)
    built.delete(nodeId)
    builtAs.delete(nodeId)
    parked.delete(nodeId)
    opened.delete(nodeId)
    inputs.delete(nodeId)
    tookSnapshot.delete(nodeId)
    unloadable.delete(nodeId)
    lossy.delete(nodeId)
    for (const fn of listeners) fn(nodeId, { gone: true })
}

/** Releases every node's mesh and parked bytes: the document closed or
 *  another opened. */
export function releaseAllMeshes(): void {
    clearMeshViewLooks()
    for (const id of byNode.values()) magerie.mesh?.release(id)
    byNode.clear()
    built.clear()
    builtAs.clear()
    parked.clear()
    opened.clear()
    inputs.clear()
    tookSnapshot.clear()
    unloadable.clear()
    lossy.clear()
    for (const fn of listeners) fn("*", {})
}

/** Calls `fn` with the node id after any change to a node's mesh (an op, an
 *  undo, a load, a wired input's run: `change.ran`; its release:
 *  `change.gone`); "*" when every mesh went. Returns the unsubscribe. */
export function onMeshChange(fn: (nodeId: string, change: MeshChange) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
}

/** Tells every listener the node's mesh changed. */
export function noteMeshChanged(nodeId: string, change: MeshChange = {}): void {
    // An edit to a mesh that opened with a gap: say what saving drops.
    stillLossy(nodeId)
    for (const fn of listeners) fn(nodeId, change)
}
