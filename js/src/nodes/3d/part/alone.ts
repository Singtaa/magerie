// A standalone body part (docs/design/3d-body-parts.md, DESIGN section 2):
// built alone by the native bodyPart op from its own plug rim, into the
// node's own mesh (by node id, never saved: the params are the document),
// then each wired part attached at its socket (assemble.ts).

import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { MeshTorsoSettings, MeshArmSettings, MeshLegSettings, MeshHandSettings, MeshFootSettings, MeshHeadSettings, MeshWeaponSettings } from "../../../magerie"
import { generatedMeshForNode, noteMeshChanged, wearBuilt, noteBuiltAs } from "../../../mesh"
import { attachParts } from "./assemble"
import type { AloneOptions, PartInput } from "./types"
import { riggedOutputs, riggedFailure, MESH_OUTPUT } from "../skeleton"

type Alone = { part: "torso"; settings: MeshTorsoSettings } | { part: "arm"; settings: MeshArmSettings } | { part: "leg"; settings: MeshLegSettings } | { part: "hand"; settings: MeshHandSettings } | { part: "foot"; settings: MeshFootSettings } | { part: "head"; settings: MeshHeadSettings } | { part: "weapon"; settings: MeshWeaponSettings }

/** Builds the part and attaches the wired `parts`; `name` says it in a
 *  message ("arm"). */
export function buildAlone(alone: Alone, name: string, context: ExecutionContext, parts: readonly PartInput[] = [], options: AloneOptions = {}): PortOutput[] {
    const engine = magerie.mesh
    const id = engine ? generatedMeshForNode(context.nodeId) : null
    const title = name.charAt(0).toUpperCase() + name.slice(1)
    const fail = (output: { type: "empty" } | { type: "error"; message: string }): PortOutput[] =>
        options.meshOnly ? [{ portId: MESH_OUTPUT.id, output }] : riggedFailure(output)
    if (!engine || id === null) return fail({ type: "error", message: `The ${title} needs the mesh engine` })
    const outcome = engine.apply(id, { op: "bodyPart", ...alone })
    if (!outcome) return fail({ type: "error", message: engine.lastError() || `The ${name} could not be built` })
    const refused = (parts.length ? attachParts(id, parts, context) : null) ?? (options.then ? options.then(id, outcome, context) : null)
    if (refused) return fail({ type: "error", message: refused })
    // The params and the wires are the undo: the engine keeps no step of its own.
    engine.clearHistory(id)
    // Wired into a Skeleton: its joints follow the dials, and the part wears its pose.
    wearBuilt(context.nodeId)
    // Its run made the change: the output has it, nothing re-runs.
    noteMeshChanged(context.nodeId, { ran: true })
    const snapshot = engine.snapshot(id)
    if (snapshot === null) return fail({ type: "empty" })
    noteBuiltAs(context.nodeId, snapshot)
    const info = engine.info(id)
    // About what the .mmesh body holds before deflate, as the Mesh node counts it.
    const bytes = info ? 64 + info.vertices * 17 + info.edges * 14 + info.faces * 15 + info.edges * 2 * 8 : 1024
    if (options.meshOnly) return [{ portId: MESH_OUTPUT.id, output: { type: "mesh", handle: snapshot, bytes } }]
    return riggedOutputs(snapshot, bytes)
}
