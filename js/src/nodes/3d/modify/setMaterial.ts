// Set Material (docs/design/painted-textures.md 4): a Material onto a mesh partway
// down a chain, where no Mesh node holds it. A Bake reads the low, a Shader
// paints its picture, and Set Material puts that picture back on the same
// low without a loop through the Mesh node at the chain's head. The mesh
// itself passes through untouched: the output holds its own reference to
// the input's snapshot, and to each picture.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { MeshSetMaterialParams } from "../../../node-types"
import { MODIFIER_IN, MODIFIER_OUT, carryLook } from "./modifier"
import { waitingFor } from "../../_waiting"

const TAKES_A_MESH = "Wire a Mesh here: Set Material takes one mesh, not a Skeleton or an Effect. A Skeleton's Mesh output fits."

export const meshSetMaterialNode: NodeDefinition<"meshSetMaterial"> = {
    type: "meshSetMaterial",
    displayName: "Set Material",
    searchAliases: ["3d", "mesh", "modifier", "material", "texture", "apply material", "assign material", "skin"],
    description: "Puts a Material on the mesh coming in, after a chain of Modifiers.",
    category: "3D",
    family: "modifiers",
    capabilities: { characterRefusal: TAKES_A_MESH },
    ports: {
        inputs: [
            { id: MODIFIER_IN, name: "Mesh", type: "mesh" },
            { id: "in-material", name: "Material", type: "material" },
        ],
        outputs: [{ id: MODIFIER_OUT, name: "Mesh", type: "mesh" }],
    },
    parameters: {},
    getDefaultParams: () => ({}),
    async execute(_params: MeshSetMaterialParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput(MODIFIER_IN)
        if (input?.type === "skeleton" || input?.type === "effect") return [{ portId: MODIFIER_OUT, output: { type: "error", message: TAKES_A_MESH } }]
        if (!input || input.type !== "mesh") return waitingFor(MODIFIER_IN, MODIFIER_OUT)
        if (!magerie.mesh?.retainSnapshot(input.handle)) return [{ portId: MODIFIER_OUT, output: { type: "error", message: "Set Material: the mesh coming in is gone" } }]
        const wired = context.getInput("in-material")
        // No Material wired: the mesh keeps the one it came with.
        const material = wired?.type === "material" ? wired : input.material
        const look = carryLook(input, context.gpu, material)
        // No bytes: the snapshot is the input's, held twice, not copied.
        return [{ portId: MODIFIER_OUT, output: { type: "mesh", handle: input.handle, ...look } }]
    },
}
