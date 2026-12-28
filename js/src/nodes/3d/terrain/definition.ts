// The Terrain node: a height picture in, a mesh out, live. White stands
// Height metres up, black lies at 0; the grid is Size metres across with Grid
// cells a side, and a Color picture wired in drapes over it as its material.
// A Holes picture cuts it open where it is white (cave mouths).
//
// Every run rebuilds the mesh from the picture as it is now, so the terrain
// follows any change upstream (a seed, sea level, a brush stroke on the
// height). The work splits in three, none of it a JS loop:
//   1. kernel.ts: the GPU box-filters the picture down to the grid and packs
//      each height in 16 bits (one small texture);
//   2. magerie.mesh.terrainAsync reads that texture back without a GPU wait
//      and builds the grid on a worker (src/core/mesh/MeshTerrain.cpp); a
//      pass answering a script's picture or an export builds it in place
//      (magerie.mesh.terrain), so the read gets this run's mesh;
//   3. the new snapshot is the output, and the node's own engine mesh shares
//      it so the board's preview (and the 3D editor) draw it.
// The params are the document: the mesh is never saved, a board that opens
// builds it again.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, MeshMaterial, NodeOutput, GPUContext } from "../../../pipeline"
import type { TerrainParams } from "../../../node-types"
import type { MeshModified } from "../../../magerie"
import { passThroughGPUHandle } from "../../imageHandles"
import { waitingFor } from "../../_waiting"
import { generatedMeshForNode, noteMeshChanged, noteBuiltAs, recallBuilt } from "../../../mesh"
import { packHeights } from "./kernel"

const HEIGHT_IN = "in-height"
const COLOR_IN = "in-color"
const HOLES_IN = "in-holes"
const MESH_OUT = "out-mesh"

const DEFAULTS: TerrainParams = { grid: 256, size: 10, height: 1.5 }

/** The fewest cells a side, whatever the working size. */
const MIN_GRID = 8

/** Cells a side for this run: Grid at Full working size, scaled with it, and
 *  halved while a dial is held (a quarter of the vertices) so a drag stays
 *  quick; the release builds it whole. */
export function gridFor(grid: number, workingScale: number, draft: boolean): number {
    const scaled = Math.round(grid * workingScale * (draft ? 0.5 : 1))
    return Math.max(MIN_GRID, Math.min(Math.round(grid), scaled))
}

/** The working size the document runs at (Full 1, Half 0.5 ...). */
function workingScaleOf(context: ExecutionContext): number {
    const scale = (context as ExecutionContext & { workingScale?: number }).workingScale
    return typeof scale === "number" && scale > 0 ? scale : 1
}

/** The Color picture as the mesh's material, with a reference of its own. */
function drape(color: NodeOutput | null, gpu: GPUContext): MeshMaterial | undefined {
    if (!color || color.type !== "image" || !color.handle.isGPU) return undefined
    return { albedo: passThroughGPUHandle("terrain", color.handle, gpu) }
}

function failed(message: string): PortOutput[] {
    return [{ portId: MESH_OUT, output: { type: "error", message } }]
}

export const terrainNode: NodeDefinition<"terrain"> = {
    type: "terrain",
    displayName: "Terrain",
    searchAliases: ["3d", "heightmap", "height map", "landscape", "displace", "relief", "map", "island", "ground", "mesh from height"],
    description: "A height picture raised into a 3D landscape mesh. Follows every change upstream.",
    category: "3D",
    width: 240,
    capabilities: { meshPreview: { pitch: 35 } },

    ports: {
        inputs: [
            { id: HEIGHT_IN, name: "Height", type: "image" },
            { id: COLOR_IN, name: "Color", type: "image" },
            { id: HOLES_IN, name: "Holes", type: "image" },
        ],
        outputs: [{ id: MESH_OUT, name: "Mesh", type: "mesh" }],
    },

    parameters: {
        grid: {
            type: "slider", label: "Grid",
            description: "Squares a side. 256 holds the shape of a 2048 px map; more shows finer detail and costs more to draw. A smaller Working Size uses fewer, and so does a drag.",
            default: DEFAULTS.grid, min: 8, max: 1024, step: 1,
        },
        size: {
            type: "slider", label: "Size", unit: " m",
            description: "How wide and deep the terrain is, in metres. The height picture fits it exactly, corner to corner.",
            default: DEFAULTS.size, min: 0.1, max: 1000, step: 0.1, allowUnbounded: "above",
            // Linear, a point of track was 5 m, half the default. Each decade gets its share.
            curve: "log",
        },
        height: {
            type: "slider", label: "Height", unit: " m",
            description: "How high white stands, in metres; black stays at the ground. About a sixth of Size reads as hills; a third as mountains.",
            default: DEFAULTS.height, min: 0, max: 100, step: 0.01, allowUnbounded: "above",
            // Linear, 2 px of drag was +1 m on a 1.5 m default and the land
            // jumped. A log track from 0: a point is about 5%.
            curve: "log",
        },
    },

    getDefaultParams: () => ({ ...DEFAULTS }),

    // An undo or a dial put back shows an earlier build: the node's mesh follows it.
    recall(nodeId, outputs) {
        const shown = outputs.find(o => o.portId === MESH_OUT)?.output
        if (shown?.type === "mesh") recallBuilt(nodeId, shown.handle)
    },

    async execute(params: TerrainParams, context: ExecutionContext): Promise<PortOutput[]> {
        const p = { ...DEFAULTS, ...params }
        const height = context.getInput(HEIGHT_IN)
        if (!height || height.type !== "image") return waitingFor(HEIGHT_IN, MESH_OUT)
        const gpu = context.gpu
        const engine = magerie.mesh
        if (!gpu || !engine) return failed("Terrain needs the GPU and the mesh engine")
        if (!height.handle.isGPU) return failed("Terrain reads a picture on the GPU")

        const samples = gridFor(p.grid, workingScaleOf(context), context.draft === true) + 1
        const holesIn = context.getInput(HOLES_IN)
        const holes = holesIn?.type === "image" && holesIn.handle.isGPU ? holesIn.handle.textureId : undefined
        const packed = packHeights(gpu, height.handle, samples, holes)
        if ("error" in packed) return failed(packed.error)
        const settings = { samples, size: p.size, height: p.height }
        // A read leaving the board (a script's picture, an export) waits for
        // the mesh in place; the board's passes take it a frame or so later.
        const made = context.blockingAssetLoads
            ? engine.terrain(packed.textureId, settings)
            : await new Promise<MeshModified | null>(resolve => engine.terrainAsync(packed.textureId, settings, resolve))
        // terrainAsync holds the texture until its copy lands.
        gpu.releaseTexture(packed.textureId)
        if (!made) return failed(engine.lastError() || "Terrain could not build the mesh")
        if (context.isCancelled()) {
            engine.releaseSnapshot(made.snapshot)
            return [{ portId: MESH_OUT, output: { type: "empty" } }]
        }

        // The node's own mesh shares the snapshot: the preview draws it.
        const id = generatedMeshForNode(context.nodeId)
        if (id !== null && engine.copyFrom(id, made.snapshot)) {
            engine.clearHistory(id)
            // Its run made the change: the output has it, nothing re-runs.
            noteMeshChanged(context.nodeId, { ran: true })
            noteBuiltAs(context.nodeId, made.snapshot)
        }
        const material = drape(context.getInput(COLOR_IN), gpu)
        // About what the .mmesh body holds before deflate, as the Mesh node
        // counts it: a grid of c cells a side has 2c(c + 1) edges.
        const edges = 2 * (samples - 1) * samples
        const bytes = 64 + made.vertices * 17 + edges * 14 + made.faces * 15 + edges * 2 * 8
        return [{ portId: MESH_OUT, output: { type: "mesh", handle: made.snapshot, bytes, ...(material ? { material } : {}) } }]
    },
}
