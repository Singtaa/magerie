// What every Modifier shares (docs/design/painted-textures.md): a Mesh in, a Mesh
// out, the work one native call. magerie.mesh.modify copies the input
// snapshot's mesh, runs the node's ops on it and keeps the result as a new
// snapshot, which the pipeline releases when the output goes. The params are
// the undo: no engine, no history. The mesh keeps the material it came with
// (a Mesh node's, or Set Material's), each picture with a reference of its
// own, except through UV Project: its new UVs do not fit the old picture.

import type { NodeDefinition, ParameterSchema } from "../../types"
import type { PortOutput, ExecutionContext, NodeOutput, ImageHandle, MeshMaterial, GPUContext } from "../../../pipeline"
import { passThroughGPUHandle } from "../../imageHandles"
import { waitingFor } from "../../_waiting"
import type { MeshModifierParamsMap } from "../../../node-types"
import type { MeshOp } from "../../../magerie"

type ModifierType = keyof MeshModifierParamsMap

export const MODIFIER_IN = "in-mesh"
export const MODIFIER_OUT = "out-mesh"

/** What a Skeleton or an Effect on the Mesh input says. */
const TAKES_A_MESH = "Wire a Mesh here: a Modifier takes one mesh, not a Skeleton or an Effect. A Skeleton's Mesh output fits."

type MeshValue = Extract<NodeOutput, { type: "mesh" }>

/** A mesh value's material and slot pictures and glows, each picture with a reference
 *  of its own for the output that carries them on. */
export function carryLook(input: MeshValue, gpu: GPUContext | undefined, material: MeshMaterial | undefined = input.material): Pick<MeshValue, "material" | "slotAlbedos" | "slotGlows"> {
    if (!gpu) return {}
    const pass = (h: ImageHandle | undefined) => (h && h.isGPU ? passThroughGPUHandle("modifier", h, gpu) : undefined)
    const look: Pick<MeshValue, "material" | "slotAlbedos" | "slotGlows"> = {}
    if (material && material.albedo.isGPU) {
        look.material = {
            albedo: passThroughGPUHandle("modifier", material.albedo, gpu),
            normal: pass(material.normal), roughness: pass(material.roughness), metallic: pass(material.metallic),
            height: pass(material.height), ao: pass(material.ao), emissive: pass(material.emissive), opacity: pass(material.opacity),
        }
    }
    if (input.slotAlbedos?.some(h => h)) look.slotAlbedos = input.slotAlbedos.map(pass)
    if (input.slotGlows?.some(h => h)) look.slotGlows = input.slotGlows.map(pass)
    return look
}

/** The mesh through the ops, as the node's output. */
function runModifier(ops: MeshOp[], context: ExecutionContext, name: string, keepsLook = true): PortOutput[] {
    const input = context.getInput(MODIFIER_IN)
    if (input?.type === "skeleton" || input?.type === "effect") return [{ portId: MODIFIER_OUT, output: { type: "error", message: TAKES_A_MESH } }]
    if (!input || input.type !== "mesh") return waitingFor(MODIFIER_IN, MODIFIER_OUT)
    if (context.isCancelled()) return [{ portId: MODIFIER_OUT, output: { type: "empty" } }]
    const engine = magerie.mesh
    if (!engine) return [{ portId: MODIFIER_OUT, output: { type: "error", message: `${name} needs the mesh engine` } }]
    const made = engine.modify(input.handle, ops)
    if (!made) return [{ portId: MODIFIER_OUT, output: { type: "error", message: engine.lastError() || `${name} could not change the mesh` } }]
    // About what the .mmesh body holds before deflate, as the Mesh node counts it.
    const bytes = 64 + made.vertices * 17 + made.faces * 15 + made.triangles * 40
    return [{ portId: MODIFIER_OUT, output: { type: "mesh", handle: made.snapshot, bytes, ...(keepsLook ? carryLook(input, context.gpu) : {}) } }]
}

/** A Modifier's definition: its name, what it does, its dials and its ops. */
export function defineModifier<T extends ModifierType>(spec: {
    type: T
    displayName: string
    description: string
    searchAliases: string[]
    parameters: Record<keyof MeshModifierParamsMap[T] & string, ParameterSchema>
    defaults: MeshModifierParamsMap[T]
    ops: (params: MeshModifierParamsMap[T]) => MeshOp[]
    /** False when the ops lay new UVs, which the input's pictures do not fit. */
    keepsLook?: boolean
}): NodeDefinition<T> {
    return {
        type: spec.type,
        displayName: spec.displayName,
        searchAliases: ["3d", "mesh", "modifier", ...spec.searchAliases],
        description: spec.description,
        category: "3D",
        family: "modifiers",
        capabilities: { characterRefusal: TAKES_A_MESH },
        ports: {
            inputs: [{ id: MODIFIER_IN, name: "Mesh", type: "mesh" }],
            outputs: [{ id: MODIFIER_OUT, name: "Mesh", type: "mesh" }],
        },
        parameters: spec.parameters,
        getDefaultParams: () => ({ ...spec.defaults }),
        async execute(params: MeshModifierParamsMap[T], context: ExecutionContext): Promise<PortOutput[]> {
            return runModifier(spec.ops({ ...spec.defaults, ...params }), context, spec.displayName, spec.keepsLook ?? true)
        },
    } as NodeDefinition<T>
}
