// Inputs that grow as they are wired (NodeCapabilities.growingInputs: the
// Scene's Objects, the Skeleton's Meshes, Multi-Blend's Layers, Switch's
// Inputs): the spec's inputs in order, the first `always`
// shown from the start, the rest up to one spare past the highest wired, the
// count held in a hidden param (absent while it is `always`).

import type { GrowingInputs } from "./types"

/** A node's growing families as a list: one spec, or several (an Effect's
 *  Textures and Frames), each with its own count param. */
export function growingInputSpecs(specs: GrowingInputs | readonly GrowingInputs[] | undefined): readonly GrowingInputs[] {
    return specs === undefined ? [] : "param" in specs ? [specs] : specs
}

/** The spec's inputs in order: `ids`, or `<prefix>1` to `<prefix><max>`. */
export function growingInputIds(spec: GrowingInputs): readonly string[] {
    return spec.ids ?? Array.from({ length: spec.max }, (_, i) => `${spec.prefix ?? ""}${i + 1}`)
}

/** The count the wires ask for: one past the highest wired input, at least
 *  `always`, at most `max`. A port on the board carries its node's id in
 *  front ("<id>-in-object-2"); a stored wire may name it bare. */
export function growingInputsWanted(
    spec: GrowingInputs,
    connections: ReadonlyArray<{ toNodeId: string; toPortId: string }>,
    nodeId: string,
): number {
    const ids = growingInputIds(spec)
    const own = `${nodeId}-`
    let highest = 0
    for (const c of connections) {
        if (c.toNodeId !== nodeId) continue
        const local = c.toPortId.startsWith(own) ? c.toPortId.slice(own.length) : c.toPortId
        highest = Math.max(highest, ids.indexOf(local) + 1)
    }
    return Math.min(Math.max(highest + 1, spec.always ?? 1), spec.max)
}

/** The count param for a node's wires, stored as a number and absent at
 *  `always`. Null when `stored` already says so. Anything else stored (a
 *  script's "4", a count the wires do not ask for) is replaced: the count
 *  follows the wires, never a write. */
export function growingInputsChange(
    stored: unknown,
    connections: ReadonlyArray<{ toNodeId: string; toPortId: string }>,
    nodeId: string,
    spec: GrowingInputs,
): { value: number | undefined } | null {
    const want = growingInputsWanted(spec, connections, nodeId)
    const value = want > (spec.always ?? 1) ? want : undefined
    return stored === value ? null : { value }
}
