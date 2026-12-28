// The wears the board made (node-graph's meshHistory: a Skeleton step wears
// its wearers again, a wire made or cut wears or unwears its Mesh node), for
// what reports them: the Skeleton editor's line after a step (takeWearings),
// the app's card after a wire (subscribeWireWearings).

import type { MeshWearing } from "./types"

let last: MeshWearing[] = []
const wireListeners = new Set<(wearings: readonly MeshWearing[]) => void>()

/** Records wears the board just made; `byWire`: a wire step made them, so
 *  the wire listeners hear of them too. */
export function noteWearings(wearings: readonly MeshWearing[], byWire: boolean): void {
    if (wearings.length === 0) return
    last.push(...wearings)
    if (byWire) for (const listener of wireListeners) listener(wearings)
}

/** The wears since the last call, for a card to report; each call starts
 *  the list again. */
export function takeWearings(): MeshWearing[] {
    const out = last
    last = []
    return out
}

/** Calls `listener` with the wears each wire step made; returns the unsubscribe. */
export function subscribeWireWearings(listener: (wearings: readonly MeshWearing[]) => void): () => void {
    wireListeners.add(listener)
    return () => { wireListeners.delete(listener) }
}
