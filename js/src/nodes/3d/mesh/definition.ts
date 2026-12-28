// The Mesh node (docs/design/3d-mesh.md section 8): one 3D object, a polygon
// mesh in the native engine (magerie.mesh), one per node by node id
// (mesh/meshDirectory.ts), saved as an asset with its origin (what the
// replace rule reads). The mesh is not a param; params hold the preview
// camera. A new node starts as a Cube. Its one output is the mesh as an immutable snapshot, with
// the material wired into its Material input (docs/design/3d-pipeline.md 7.1), and
// a further slot's picture and glow from its own Material input (3d-material-slots.md).
// A mesh wired into its Mesh input becomes its mesh: it follows the input
// until an edit holds it (#1449, 3d-mesh.md 8.4). Held, the edits stay,
// saved with the mesh, and a changed input waits for Take Input; with the
// wire gone it keeps what it has (a part's Mesh output dragged to the board
// makes one).

import type { NodeDefinition, PortDefinition } from "../../types"
import type { PortOutput, ExecutionContext, ImageHandle, MeshMaterial } from "../../../pipeline"
import { passThroughGPUHandle } from "../../imageHandles"
import type { MeshNodeParams } from "../../../node-types"
import { followMeshInput, forgetMeshInput, meshForNode, MESH_MAX_SLOTS, meshMaterialPort } from "../../../mesh"

/** The wired material's channels, each with a reference of its own: the
 *  mesh output holds them past the material's own entry. Needs an albedo
 *  on the GPU; anything else is no material. With none wired, the material
 *  the fed mesh carries (a Terrain's draped Color, a Modifier's), so a mesh
 *  wired in shows as it came. */
function carried(context: ExecutionContext): MeshMaterial | undefined {
    const gpu = context.gpu
    if (!gpu) return undefined
    const wired = context.getInput("in-material")
    const fed = context.getInput("in-mesh")
    const from = wired?.type === "material" && wired.albedo.isGPU ? wired
        : fed?.type === "mesh" && fed.material?.albedo.isGPU ? fed.material
        : undefined
    if (!from || !from.albedo.isGPU) return undefined
    const pass = (h: ImageHandle | undefined) => (h && h.isGPU ? passThroughGPUHandle("meshMat", h, gpu) : undefined)
    return {
        albedo: passThroughGPUHandle("meshMat", from.albedo, gpu),
        normal: pass(from.normal), roughness: pass(from.roughness), metallic: pass(from.metallic),
        height: pass(from.height), ao: pass(from.ao), emissive: pass(from.emissive), opacity: pass(from.opacity),
    }
}

function inputs(): PortDefinition[] {
    const ports: PortDefinition[] = [{ id: "in-material", name: "Material", type: "material" }, { id: "in-mesh", name: "Mesh", type: "mesh" }]
    for (let n = 2; n <= MESH_MAX_SLOTS; n++) {
        ports.push({ id: `in-material-${n}`, name: `Material ${n}`, type: "material", visibleWhen: { param: "materialSlots", min: n } })
    }
    return ports
}

/** Each further slot's picture and the light it gives off, by slot (index 0 empty). */
function slotLooks(context: ExecutionContext): { slotAlbedos?: Array<ImageHandle | undefined>; slotGlows?: Array<ImageHandle | undefined> } {
    const gpu = context.gpu
    if (!gpu) return {}
    const albedos: Array<ImageHandle | undefined> = [], glows: Array<ImageHandle | undefined> = []
    for (let slot = 1; slot < MESH_MAX_SLOTS; slot++) {
        const input = context.getInput(meshMaterialPort(slot))
        if (!input || input.type !== "material" || !input.albedo.isGPU) continue
        albedos[slot] = passThroughGPUHandle("meshMat", input.albedo, gpu)
        if (input.emissive?.isGPU) glows[slot] = passThroughGPUHandle("meshMat", input.emissive, gpu)
    }
    return { ...(albedos.length > 0 ? { slotAlbedos: albedos } : {}), ...(glows.length > 0 ? { slotGlows: glows } : {}) }
}

export const meshNode: NodeDefinition<"mesh"> = {
    type: "mesh",
    displayName: "Mesh",
    searchAliases: ["3d", "model", "geometry", "cube", "sphere", "cylinder", "cone", "torus", "plane", "primitive", "polygon"],
    description: "A 3D mesh. Starts as a cube.",
    category: "3D",
    width: 240,
    height: 240,
    minWidth: 120,
    minHeight: 120,
    capabilities: {
        sizing: { kind: "floor" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        repeatedInputs: { ids: Array.from({ length: MESH_MAX_SLOTS }, (_, slot) => meshMaterialPort(slot)), shown: 1 },
        userSized: true,
    },

    ports: {
        // A mesh wears a Skeleton by its own output wired into the
        // Skeleton's Mesh input (docs/design/3d-skeleton-wiring.md).
        inputs: inputs(),
        outputs: [
            { id: "out-mesh", name: "Mesh", type: "mesh" },
        ],
    },

    // The mesh lives outside the params, by node id.
    ownState: true,

    // Fully custom body (node-graph/mesh).
    parameters: {},

    getDefaultParams(): MeshNodeParams {
        return {}
    },

    async execute(_params: MeshNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        // The Mesh input: followed while the node is unedited; an edit holds
        // it and a new input waits (the rule and its record live with the
        // mesh: mesh/meshDirectory.ts followMeshInput). The wire gone, the
        // node keeps what it has.
        const fed = context.getInput("in-mesh")
        if (fed?.type === "mesh" && magerie.mesh) followMeshInput(context.nodeId, fed.handle)
        else if (magerie.mesh) forgetMeshInput(context.nodeId)
        const id = magerie.mesh ? meshForNode(context.nodeId) : null
        const snapshot = id !== null ? magerie.mesh!.snapshot(id) : null
        if (snapshot === null) return [{ portId: "out-mesh", output: { type: "empty" } }]
        const info = magerie.mesh!.info(id!)
        // About what the .mmesh body holds before deflate.
        const bytes = info ? 64 + info.vertices * 17 + info.edges * 14 + info.faces * 15 + info.edges * 2 * 8 : 1024
        const material = carried(context)
        return [{ portId: "out-mesh", output: { type: "mesh", handle: snapshot, bytes, ...(material ? { material } : {}), ...slotLooks(context) } }]
    },
}
