// One native scene per Scene node, by node id (docs/design/3d-scene-node.md
// 4.1), the Mesh node's rule (mesh/meshDirectory.ts): made on first use,
// kept while anything can bring the node back (a remount or an undone delete
// finds it; releaseScene once nothing can), all released when the document
// goes. A removed node's scene keeps its
// content only (objects, held meshes, the pictures' bytes): its GPU view goes
// with the node and is made again on a worker when an undo brings it back
// (settleScenes, #1488).
//
// An opened document parks each saved scene's readers by node id; the first
// use loads the tables, then every held mesh and picture. A scene whose
// bytes do not load is marked, so a save keeps the saved bytes.
//
// A drop imports on a worker (startSceneImport): the node is on the board at
// once, its body shows the import's progress and a Cancel, and the scene
// takes the file when the worker is done. The board never waits.

import type { SceneImportFacts, SceneImportResult } from "../magerie"
import type { ParkedScene, SceneImportState } from "./types"

const byNode = new Map<string, string>()
const parked = new Map<string, ParkedScene>()
const unloadable = new Set<string>()
const listeners = new Set<(nodeId: string) => void>()
const imports = new Map<string, SceneImportState>()
// Nodes with a scene that are not in the document now: removed, undoable.
const away = new Set<string>()

function own(nodeId: string, id: string): void {
    byNode.set(nodeId, id)
    magerie.scene!.bindNode(id, nodeId)
}

function load(nodeId: string): string | null {
    const saved = parked.get(nodeId)
    if (!saved || !magerie.scene) return null
    parked.delete(nodeId)
    const id = magerie.scene.create()
    if (id === null) return null
    const bytes = saved.scene()
    let ok = bytes !== null && magerie.scene.load(id, bytes)
    if (ok) {
        for (const source of magerie.scene.sources(id) ?? []) {
            const mesh = saved.source(source.id)
            if (!mesh || !magerie.scene.loadSource(id, source.id, mesh)) {
                ok = false
                break
            }
        }
        const pictures = magerie.scene.info(id)?.pictures ?? 0
        for (let i = 0; i < pictures; i++) {
            // A missing picture draws its pieces plain; the scene still loads.
            const picture = saved.picture(i)
            if (picture) magerie.scene.loadPicture(id, i, picture)
        }
    }
    if (!ok) {
        unloadable.add(nodeId)
        console.warn(`scene: the saved scene of node ${nodeId} did not load (${magerie.scene.lastError() || "no bytes"}); it is kept as saved`)
    }
    own(nodeId, id)
    // Its GPU view made on a worker, the body showing it, so an open never waits.
    if (ok) prepareView(nodeId, id)
    return id
}

function prepareView(nodeId: string, id: string): void {
    const number = magerie.scene!.prepareAsync(id, () => {
        const state = imports.get(nodeId)
        if (state?.kind !== "running" || state.number !== number) return
        imports.delete(nodeId)
        noteSceneChanged(nodeId)
    })
    if (number !== 0) imports.set(nodeId, { kind: "running", number, cancelable: false })
}

/** An edit: a scene whose node it removed drops its GPU view, and one whose
 *  node came back makes it again on a worker. `before` and `after` give the
 *  node ids of the level edited and those under it, so a scene in neither is
 *  on a level above and stays. Asked only when there is a scene. */
export function settleScenes(before: () => ReadonlySet<string>, after: () => ReadonlySet<string>): void {
    if (byNode.size === 0 || !magerie.scene) return
    const now = after()
    let was: ReadonlySet<string> | null = null
    for (const [nodeId, id] of byNode) {
        if (now.has(nodeId)) {
            // An import still out brings its own view.
            if (away.delete(nodeId) && !sceneImportRunning(nodeId)) prepareView(nodeId, id)
        } else if (!away.has(nodeId) && (was ??= before()).has(nodeId)) {
            away.add(nodeId)
            magerie.scene.dropView(id)
        }
    }
}

function sceneImportRunning(nodeId: string): boolean {
    const state = imports.get(nodeId)
    return state?.kind === "running" && state.cancelable
}

/** The node's scene id: its saved scene on first use, else a new empty
 *  one. Null when the engine is missing. */
export function sceneForNode(nodeId: string): string | null {
    const known = byNode.get(nodeId) ?? load(nodeId)
    if (known !== null && known !== undefined) return known
    const id = magerie.scene?.create() ?? null
    if (id === null) return null
    own(nodeId, id)
    return id
}

/** The node's scene id if it has one, without making or loading it. */
export function peekSceneForNode(nodeId: string): string | undefined {
    return byNode.get(nodeId)
}

/** The node's scene if it exists or its saved bytes load; never makes one. */
export function liveSceneForNode(nodeId: string): string | undefined {
    return byNode.get(nodeId) ?? load(nodeId) ?? undefined
}

/** True when the node's saved scene did not load: a save must keep it. */
export function hasUnloadableScene(nodeId: string): boolean {
    return unloadable.has(nodeId)
}

/** Parks a saved scene's readers for its node; read on its first use. */
export function parkSceneBytes(nodeId: string, saved: ParkedScene): void {
    parked.set(nodeId, saved)
}

/** A .glb's scene into the node's scene (6.2): the node's content replaced.
 *  Null with the reason when the file does not import. */
export function importGlbToNode(nodeId: string, bytes: ArrayBuffer): { ok: true; facts: SceneImportFacts } | { ok: false; error: string } {
    const id = magerie.scene ? sceneForNode(nodeId) : null
    if (id === null) return { ok: false, error: "The 3D engine is not available." }
    const facts = magerie.scene!.importGlb(id, bytes)
    if (!facts) return { ok: false, error: magerie.scene!.lastError() || "The file is not a model Magerie can read." }
    parked.delete(nodeId)
    unloadable.delete(nodeId)
    noteSceneChanged(nodeId)
    return { ok: true, facts }
}

/** A .glb's scene into the node's scene on a worker (importGlb's twin that
 *  never blocks): the node's import state is running at once, and `done`
 *  hears the end after the scene took it. Null, or why it did not start. */
export function startSceneImport(nodeId: string, bytes: ArrayBuffer, done?: (result: SceneImportResult) => void): string | null {
    const id = magerie.scene ? sceneForNode(nodeId) : null
    if (id === null) return "The 3D engine is not available."
    cancelSceneImport(nodeId)
    const number = magerie.scene!.importGlbAsync(id, bytes, result => {
        const state = imports.get(nodeId)
        if (!state || state.kind !== "running" || state.number !== number) return
        if ("facts" in result) {
            imports.delete(nodeId)
            parked.delete(nodeId)
            unloadable.delete(nodeId)
            if (away.has(nodeId)) magerie.scene!.dropView(id)   // its node went meanwhile
        } else {
            imports.set(nodeId, { kind: result.cancelled ? "cancelled" : "failed", error: result.error })
        }
        noteSceneChanged(nodeId)
        done?.(result)
    })
    if (number === 0) return magerie.scene!.lastError() || "The file is not a model Magerie can read."
    imports.set(nodeId, { kind: "running", number, cancelable: true })
    noteSceneChanged(nodeId)
    return null
}

/** The node's import: running (read its progress by `number`), or how the
 *  last one ended when it did not open. Undefined: none, or it opened. */
export function sceneImportState(nodeId: string): SceneImportState | undefined {
    return imports.get(nodeId)
}

/** Stops the node's running import; the scene stays as it was. */
export function cancelSceneImport(nodeId: string): boolean {
    const state = imports.get(nodeId)
    return state?.kind === "running" && state.cancelable && magerie.scene!.cancelImport(state.number)
}

/** A duplicated or pasted node: its own scene sharing the source's held
 *  meshes. False when the source has no scene. */
export function copySceneToNode(nodeId: string, sourceNodeId: string): boolean {
    const source = liveSceneForNode(sourceNodeId)
    if (source === undefined || nodeId === sourceNodeId) return false
    const id = sceneForNode(nodeId)
    if (id === null || !magerie.scene!.copyFrom(id, source)) return false
    parked.delete(nodeId)
    unloadable.delete(nodeId)
    noteSceneChanged(nodeId)
    return true
}

/** Every node with a scene in memory, removed ones included, and its scene id. */
export function heldScenes(): ReadonlyMap<string, string> {
    return byNode
}

/** Releases one node's scene, an import still out stopped: the node is gone
 *  and nothing can bring it back. */
export function releaseScene(nodeId: string): void {
    const id = byNode.get(nodeId)
    if (id === undefined) return
    cancelSceneImport(nodeId)
    imports.delete(nodeId)
    magerie.scene?.release(id)
    byNode.delete(nodeId)
    away.delete(nodeId)
    parked.delete(nodeId)
    unloadable.delete(nodeId)
}

/** Releases every node's scene and parked bytes: the document closed or
 *  another opened. */
export function releaseAllScenes(): void {
    for (const nodeId of imports.keys()) cancelSceneImport(nodeId)
    imports.clear()
    for (const id of byNode.values()) magerie.scene?.release(id)
    byNode.clear()
    away.clear()
    parked.clear()
    unloadable.clear()
    for (const fn of listeners) fn("*")
}

/** Calls `fn` with the node id after any change to a node's scene (an
 *  import, an eye, a load); "*" when every scene went. */
export function onSceneChange(fn: (nodeId: string) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
}

export function noteSceneChanged(nodeId: string): void {
    for (const fn of listeners) fn(nodeId)
}

/** The eye on one object: the native op, then the listeners. */
export function setSceneObjectShown(nodeId: string, objectId: number, shown: boolean): boolean {
    const id = byNode.get(nodeId)
    if (id === undefined || !magerie.scene!.show(id, objectId, shown)) return false
    noteSceneChanged(nodeId)
    return true
}
