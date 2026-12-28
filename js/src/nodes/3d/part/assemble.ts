// A part's wired inputs (docs/design/3d-body-parts.md, DESIGN sections 3 to
// 5): each wired part is attached at its socket by the general attachPart
// mesh op, on the part's own mesh, after it is built. The wire is a mesh (a
// part's own build, a Mesh node's edit of it, or any mesh with a plug and a
// skeleton); the attach reads only that mesh, never a part's table or dials.

import type { ExecutionContext } from "../../../pipeline"
import type { PartInput } from "./types"

/** Attaches every wired part to the mesh `id` holds, in the inputs' order.
 *  A part input with nothing on it (unwired, or its node waiting or in
 *  error, which that node shows) leaves its socket open. Returns the first
 *  attach's refusal as the Torso's message, or null. */
export function attachParts(id: string, inputs: readonly PartInput[], context: ExecutionContext): string | null {
    const engine = magerie.mesh
    if (!engine) return "The parts need the mesh engine"
    for (const input of inputs) {
        let wire = context.getInput(input.port)
        if ((!wire || wire.type !== "mesh") && input.fallback) wire = context.getInput(input.fallback)
        if (!wire || wire.type !== "mesh") continue
        const outcome = engine.apply(id, { op: "attachPart", from: wire.handle, socket: input.socket })
        if (!outcome) return `The ${input.name} input: ${engine.lastError() || "it could not attach"}`
    }
    return null
}
