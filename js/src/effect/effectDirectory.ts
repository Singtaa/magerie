// One effect per Effect node, by node id (docs/design/effect-node.md, E1):
// made on first use, kept while anything can bring the node back (a deleted
// node's too, so an undo brings it back whole; releaseEffect once nothing
// can), all released when the document goes.
// An opened document parks each saved effect's reader; the first use loads
// it. The effect itself is native (magerie.effect).

import { setEffectPlaying, stopAllEffects } from "./effectPlayback"
import { forgetEffectLook, releaseEffectPreviews } from "./effectPreview"
import { releaseEffectSheets } from "./frameSheets"
import type { EffectChange } from "./types"

const byNode = new Map<string, string>()
const parked = new Map<string, () => string | null>()
const unloadable = new Set<string>()
const listeners = new Set<(nodeId: string, change: EffectChange) => void>()

function load(nodeId: string, id: string): void {
    const read = parked.get(nodeId)
    if (!read) return
    parked.delete(nodeId)
    const text = read()
    if (text === null || !magerie.effect!.load(id, text)) {
        unloadable.add(nodeId)
        console.warn(`effect: node ${nodeId}'s saved effect did not load (${text === null ? "missing" : magerie.effect!.lastError()})`)
    }
}

/** The node's effect id, made on first use (its saved effect loaded, or
 *  empty); undefined without the native binding. */
export function effectForNode(nodeId: string): string | undefined {
    const had = byNode.get(nodeId)
    if (had !== undefined) return had
    const id = magerie.effect?.create()
    if (!id) return undefined
    byNode.set(nodeId, id)
    load(nodeId, id)
    return id
}

/** The node's effect id if it has one; never makes one. */
export function liveEffectForNode(nodeId: string): string | undefined {
    return byNode.get(nodeId)
}

/** True when the node's saved effect did not load: a save must keep it. */
export function hasUnloadableEffect(nodeId: string): boolean {
    return unloadable.has(nodeId)
}

/** Parks a saved effect's reader (its JSON) for its node; read on its
 *  first use. */
export function parkEffectJson(nodeId: string, read: () => string | null): void {
    parked.set(nodeId, read)
}

/** A duplicated or pasted node: its own effect, the source's copied. False
 *  when the source has none. */
export function copyEffectToNode(nodeId: string, sourceNodeId: string): boolean {
    if (nodeId === sourceNodeId) return false
    const source = byNode.has(sourceNodeId) || parked.has(sourceNodeId) ? effectForNode(sourceNodeId) : undefined
    const json = source !== undefined ? magerie.effect!.toJson(source) : null
    if (json === null) return false
    const id = effectForNode(nodeId)
    if (id === undefined || !magerie.effect!.load(id, json)) return false
    unloadable.delete(nodeId)
    noteEffectChanged(nodeId)
    return true
}

/** Every node with an effect in memory, removed ones included, and its
 *  effect id. */
export function heldEffects(): ReadonlyMap<string, string> {
    return byNode
}

/** Releases one node's effect and its sheets: the node is gone and nothing
 *  can bring it back. */
export function releaseEffect(nodeId: string): void {
    const id = byNode.get(nodeId)
    if (id === undefined) return
    setEffectPlaying(nodeId, false)
    forgetEffectLook(id)
    releaseEffectSheets(nodeId)
    magerie.effect?.release(id)
    byNode.delete(nodeId)
    parked.delete(nodeId)
    unloadable.delete(nodeId)
}

/** Releases every node's effect and parked reader (the document closed or
 *  another opened). */
export function releaseAllEffects(): void {
    for (const id of byNode.values()) magerie.effect?.release(id)
    byNode.clear()
    parked.clear()
    unloadable.clear()
    stopAllEffects()
    releaseEffectPreviews()
    releaseEffectSheets()
    for (const fn of listeners) fn("*", {})
}

/** Calls `fn` with the node id after any change to a node's effect ("*":
 *  all of them); returns the unsubscribe. */
export function onEffectChange(fn: (nodeId: string, change: EffectChange) => void): () => void {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
}

export function noteEffectChanged(nodeId: string, change: EffectChange = {}): void {
    for (const fn of [...listeners]) fn(nodeId, change)
}
