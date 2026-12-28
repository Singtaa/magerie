// In graph-model (#316): both the document layer and node executors mint
// graph ids, and keeping these in document/ made nodes and document a mutual
// value-import pair.

import { takeGuid } from "../determinism"

const HEX = "0123456789abcdef"

/** A UUID v4: the take's next while one records or replays, so a replay
 *  mints the ids its take did; random otherwise. */
export function generateGuid(): string {
    return takeGuid("guid") ?? randomGuid()
}

/** From Math.random: not cryptographically secure, but 122 random bits are
 *  collision-safe at billions of ids. */
function randomGuid(): string {
    let out = ""
    for (let i = 0; i < 36; i++) {
        if (i === 8 || i === 13 || i === 18 || i === 23) {
            out += "-"
        } else if (i === 14) {
            out += "4"
        } else if (i === 19) {
            out += HEX[((Math.random() * 4) | 0) + 8]
        } else {
            out += HEX[(Math.random() * 16) | 0]
        }
    }
    return out
}

// A replay window hands out the take's ids in creation order, so its deltas
// and checkpoints match by id (record/replay.ts). Null: random.
let nodeIdSource: (() => string | undefined) | null = null
let connectionIdSource: (() => string | undefined) | null = null

/** The ids new nodes and connections get; null sources go back to random. */
export function setIdSources(nodes: (() => string | undefined) | null, connections: (() => string | undefined) | null): void {
    nodeIdSource = nodes
    connectionIdSource = connections
}

export function generateNodeId(): string {
    return nodeIdSource?.() ?? takeGuid("node") ?? randomGuid()
}

export function generateConnectionId(): string {
    return connectionIdSource?.() ?? takeGuid("wire") ?? randomGuid()
}
