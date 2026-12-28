// The public types of a part node (index.ts).

import type { ExecutionContext } from "../../../pipeline"
import type { MeshOpOutcome } from "../../../magerie"

/** A part input of the Torso and the socket it fills. `fallback` is the port
 *  a right socket takes, mirrored, when its own is not wired. */
export interface PartInput {
    port: string
    name: string
    socket: string
    fallback?: string
}

/** How a part's build ends: `then` runs on its mesh after the attaches (a
 *  Hand's Weapon join), its message the node's refusal; `meshOnly` for a
 *  part with no skeleton (the Weapon), whose one output is its Mesh. */
export interface AloneOptions {
    then?: (id: string, outcome: MeshOpOutcome, context: ExecutionContext) => string | null
    meshOnly?: boolean
}
