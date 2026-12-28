// The Bake node (docs/design/3d-pipeline.md 7.2; 3d-character-gap.md, the
// bake section): a mesh in, maps of its surface in its UVs out. Position is
// the surface's place in metres (RGBA32F), Normal its shading normal in the
// mesh's own axes (0.5 + 0.5 n), Occlusion how open the sky is over it
// (white open), Island where in its island a texel sits (r, g) and which
// island (b), Part the face's part as two bytes (r the low, g the high),
// Curvature how the surface bends (0.5 flat, brighter where it bulges) and
// Height how far out of the mesh the High lies (0.5 on it). Alpha is 1
// where the layout or its bleed covers a texel.
//
// A High mesh wired in (docs/design/painted-textures.md) is what Normal,
// Occlusion, Curvature and Height read: its surface under each texel,
// found by a ray from Reach out back in along the mesh's normal (a cage).
// With none, the mesh is its own High: Normal and Occlusion as they always
// were, Curvature its own, Height a flat 0.5.
//
// GPU only: native lays the mesh out as one float picture
// (magerie.mesh.bakeData) and the kernels in kernels.ts compute every texel.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { BakeNodeParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { MESH_MAX_SLOTS } from "../../../mesh"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { waitingFor } from "../../_waiting"
import { BAKE_MAP_KERNEL, BAKE_OCCLUSION_KERNEL, BAKE_TRANSFER_KERNEL, BAKE_HIGH_OCCLUSION_KERNEL } from "./kernels"
import type { BakeResult } from "./types"

export const BAKE_PORTS = ["out-position", "out-normal", "out-occlusion", "out-island", "out-part", "out-curvature", "out-height"] as const

/** Rays one occlusion run may cast over the whole picture: a run stays well
 *  inside what a GPU does in one go, whatever the size. */
const RAYS_A_RUN = 8 * 1024 * 1024

/** A mesh's bake data (magerie.mesh.bakeData): its layout as one float picture. */
type MeshBakeData = NonNullable<ReturnType<NonNullable<typeof magerie.mesh>["bakeData"]>>

/** A snapshot's bake data for one slot (null: all), its High's detail read
 *  from `high`. With no High, the mesh is its own: Curvature and Height read it. */
function buildBakeData(snapshot: string, slot: number | null, high: string | undefined): MeshBakeData | undefined {
    return magerie.mesh?.bakeData(snapshot, slot === null ? { high: high ?? snapshot } : { slot, high: high ?? snapshot }) ?? undefined
}

/** The seven maps of a mesh snapshot, or why not; `high` the snapshot of
 *  a High mesh whose detail they carry. `prebuilt`: bake data the caller
 *  built for this snapshot, slot and High (the node's kept data), used as is
 *  and not released here. */
export function runBakeGPU(gpu: GPUContext, snapshot: string, params: Partial<BakeNodeParams>, high?: string, prebuilt?: MeshBakeData): BakeResult | { error: string } {
    const size = Math.max(16, Math.min(4096, Math.round(Number(params.size ?? 1024)) || 1024))
    const bleed = Math.max(0, Math.min(64, params.bleed ?? 8))
    const samples = Math.max(1, Math.min(256, Math.round(params.samples ?? 32)))
    // One slot's picture lays out that slot's parts alone: each slot's UVs
    // fill their own 0..1, so another slot's faces would overlap it.
    const slot = params.slot === undefined || params.slot === "all" ? null : Number(params.slot)
    const data = prebuilt ?? buildBakeData(snapshot, slot, high)
    if (!data) return { error: magerie.mesh?.lastError() || "Bake needs the mesh engine" }
    const highLo = data.highLo ?? data.lo, highHi = data.highHi ?? data.hi
    const made: string[] = []
    try {
        const span = Math.hypot(data.hi[0] - data.lo[0], data.hi[1] - data.lo[1], data.hi[2] - data.lo[2]) || 1
        const reach = params.distance && params.distance > 0 ? params.distance : span * 2
        // A hundredth of a texel always counts as inside: a centre on the
        // edge two triangles share belongs to one of them.
        const bleedUV = Math.max(bleed, 0.01) / size
        const uniforms = (which: number, turn: number, rays: number) => [
            data.uvNodes, data.rayNodes, data.rayTriangles, which,
            bleedUV * bleedUV, reach, span * 1e-4, data.islands,
            turn, rays, 0, 0,
        ]
        const map = (which: number, format: number): string => {
            const r = gpu.compileAndRunShader(BAKE_MAP_KERNEL.forPlatform(), data.textureId, size, size, 0, 0, 0, 0, [], uniforms(which, 0, 0), format)
            if (!r || !r.textureId) throw new Error(r?.error || "the bake kernel failed")
            made.push(r.textureId)
            return r.textureId
        }
        const highSpan = Math.hypot(highHi[0] - highLo[0], highHi[1] - highLo[1], highHi[2] - highLo[2]) || span
        const cage = params.reach && params.reach > 0 ? params.reach : span * 0.05
        const highUniforms = (which: number, turn: number, rays: number) => [
            data.uvNodes, data.highNodes ?? 0, data.highTris ?? 0, which,
            bleedUV * bleedUV, cage, data.highShading ?? 0, highSpan * 0.05,
            turn, rays, params.distance && params.distance > 0 ? params.distance : highSpan * 2, highSpan * 1e-4,
        ]
        const transfer = (which: number, format: number): string => {
            const r = gpu.compileAndRunShader(BAKE_TRANSFER_KERNEL.forPlatform(), data.textureId, size, size, 0, 0, 0, 0, [], highUniforms(which, 0, 0), format)
            if (!r || !r.textureId) throw new Error(r?.error || "the bake kernel failed")
            made.push(r.textureId)
            return r.textureId
        }
        const position = map(0, ShaderOutputFormat.RGBA32F)
        const normal = high ? transfer(0, ShaderOutputFormat.RGBA8) : map(1, ShaderOutputFormat.RGBA8)
        const island = map(2, ShaderOutputFormat.RGBA16F)
        const part = map(3, ShaderOutputFormat.RGBA8)
        const curvature = transfer(1, ShaderOutputFormat.RGBA16F)
        const height = transfer(2, ShaderOutputFormat.RGBA16F)
        const rays = Math.max(1, Math.min(16, Math.floor(RAYS_A_RUN / (size * size))))
        const turns = Math.ceil(samples / rays)
        let occlusion = ""
        for (let turn = 0; turn < turns; turn++) {
            const r = high
                ? gpu.compileAndRunShader(BAKE_HIGH_OCCLUSION_KERNEL.forPlatform(), data.textureId, size, size, 0, 0, 0, 0,
                    [occlusion], highUniforms(0, turn, rays), ShaderOutputFormat.RGBA16F)
                : gpu.compileAndRunShader(BAKE_OCCLUSION_KERNEL.forPlatform(), data.textureId, size, size, 0, 0, 0, 0,
                    [occlusion], uniforms(0, turn, rays), ShaderOutputFormat.RGBA16F)
            if (!r || !r.textureId) throw new Error(r?.error || "the occlusion kernel failed")
            if (occlusion) {
                gpu.releaseTexture(occlusion)
                made.splice(made.indexOf(occlusion), 1)
            }
            occlusion = r.textureId
            made.push(occlusion)
        }
        return { position, normal, occlusion, island, part, curvature, height, size, triangles: data.triangles, islands: data.islands, rays: turns * rays, highTriangles: high ? data.highTriangles ?? 0 : 0 }
    } catch (e) {
        for (const id of made) gpu.releaseTexture(id)
        return { error: e instanceof Error ? e.message : String(e) }
    } finally {
        if (!prebuilt) gpu.releaseTexture(data.textureId)
    }
}

/** While a dial is held (ExecutionContext.draft, #1381): a quarter of the
 *  size (not under 256 px) and at most 16 occlusion samples, about 17 ms for
 *  a 1024 bake of a dense torus that takes 1000 in full. Its grain is then
 *  smoothed by DRAFT_SMOOTH_PX (draftOcclusion). The release runs the bake
 *  as set. */
function draftBake(params: BakeNodeParams): BakeNodeParams {
    const size = Math.round(Number(params.size ?? 1024)) || 1024
    return { ...params, size: String(Math.max(256, Math.min(size, Math.round(size / 4)))) as BakeNodeParams["size"], samples: Math.min(params.samples ?? 32, 16) }
}

/** A Bake keeps its mesh's bake data between runs (#1381): building it is
 *  most of a held dial's draft (8 ms of 16 on a Mac, about 25 on the PC),
 *  and the mesh does not change while the Bake's own dials move. Kept for
 *  every Bake node together up to this many bytes, the least recently used
 *  dropped first (kept small by rule; about 70k triangles at 230 bytes a
 *  triangle). A bigger mesh's data is built for each run and not kept. */
const KEPT_BAKE_BYTES = 16 * 1024 * 1024

/** The node's state key for its kept data's texture: the engine releases it
 *  when the node goes (removed, dropped, the engine disposed), so a deleted
 *  Bake does not wait for the cap to free it. */
const KEPT_STATE_KEY = "keptTextureId:bakeData"

type Kept = { snapshot: string, slot: string, high: string | undefined, data: MeshBakeData, gpu: GPUContext, bytes: number }

/** Each Bake node's kept data, least recently used first. */
const kept = new Map<string, Kept>()

function keptBytes(): number {
    let n = 0
    for (const k of kept.values()) n += k.bytes
    return n
}

/** Drop one node's kept data (its texture released unless the engine already
 *  did, the node gone). */
function dropKept(nodeId: string): void {
    const k = kept.get(nodeId)
    if (!k) return
    kept.delete(nodeId)
    if (k.gpu.hasTexture(k.data.textureId)) k.gpu.releaseTexture(k.data.textureId)
}

/** The bake data for this node's mesh and slot: kept from an earlier run, or
 *  built now and kept when it fits under KEPT_BAKE_BYTES. `own` false: built
 *  for this run alone, the caller's to release (runBakeGPU does). */
function bakeDataFor(context: ExecutionContext, gpu: GPUContext, snapshot: string, high: string | undefined, params: BakeNodeParams): { data: MeshBakeData, own: boolean } | undefined {
    for (const [id, k] of [...kept]) if (!k.gpu.hasTexture(k.data.textureId)) kept.delete(id)
    const slot = params.slot === undefined ? "all" : String(params.slot)
    const held = kept.get(context.nodeId)
    if (held && held.snapshot === snapshot && held.slot === slot && held.high === high) {
        kept.delete(context.nodeId)
        kept.set(context.nodeId, held)
        return { data: held.data, own: true }
    }
    dropKept(context.nodeId)
    const data = buildBakeData(snapshot, slot === "all" ? null : Number(slot), high)
    if (!data) return undefined
    const bytes = data.width * data.height * 16
    if (bytes > KEPT_BAKE_BYTES) return { data, own: false }
    while (kept.size > 0 && keptBytes() + bytes > KEPT_BAKE_BYTES) dropKept(kept.keys().next().value!)
    kept.set(context.nodeId, { snapshot, slot, high, data, gpu, bytes })
    context.setState(KEPT_STATE_KEY, data.textureId)
    return { data, own: true }
}

/** A draft occlusion's blur in pixels: the few samples' grain gone, well
 *  inside the bleed (8 px at any size), so no island mixes with the empty
 *  picture around it. */
const DRAFT_SMOOTH_PX = 1.5

/** The draft's occlusion smoothed; the grainy one released. */
function draftOcclusion(gpu: GPUContext, occlusion: string): string {
    const smooth = gpu.applyBlur(occlusion, DRAFT_SMOOTH_PX, 1)
    gpu.releaseTexture(occlusion)
    return smooth
}

function all(output: PortOutput["output"]): PortOutput[] {
    return BAKE_PORTS.map(portId => ({ portId, output }))
}

/** What a Character on the Mesh input says (docs/design/3d-skeleton-wiring.md 5):
 *  the wire's refusal, and the run-time error on an old board that holds one. */
const BAKE_TAKES_ONE_MESH = "Bake takes one Mesh, not a Skeleton. Wire the Skeleton's Mesh output here."
/** What an Effect on the Mesh input says: particles have no surface to bake. */
const BAKE_TAKES_NO_EFFECT = "Bake takes a Mesh node, not an Effect. Wire a Mesh node here."
/** What anything but one mesh on the High input says. */
const BAKE_HIGH_IS_ONE_MESH = "High takes one mesh (a dense, detailed version of the Mesh), not a Skeleton or an Effect."

export const bakeNode: NodeDefinition<"bake"> = {
    type: "bake",
    displayName: "Bake",
    searchAliases: ["3d", "ambient occlusion", "ao", "position map", "normal map", "mesh maps", "curvature", "texture bake", "high to low", "high poly", "height map"],
    description: "Maps of a mesh's surface, in its UVs; a dense version in High gives them its detail.",
    category: "3D",
    capabilities: { characterRefusal: BAKE_TAKES_ONE_MESH },

    ports: {
        inputs: [
            { id: "in-mesh", name: "Mesh", type: "mesh" },
            { id: "in-high", name: "High", type: "mesh" },
        ],
        outputs: [
            { id: "out-position", name: "Position", type: "image" },
            { id: "out-normal", name: "Normal", type: "image" },
            { id: "out-occlusion", name: "Occlusion", type: "image" },
            { id: "out-island", name: "Island", type: "image" },
            { id: "out-part", name: "Part", type: "image" },
            { id: "out-curvature", name: "Curvature", type: "image" },
            { id: "out-height", name: "Height", type: "image" },
        ],
    },

    parameters: {
        slot: {
            type: "select",
            label: "Slot",
            description: "Whose picture the maps are for: one material slot, or every slot in one layout",
            // Absent reads as All, as a node saved before the param baked;
            // a new node takes the first slot (getDefaultParams).
            default: "all",
            options: [
                { label: "All slots", value: "all" },
                ...Array.from({ length: MESH_MAX_SLOTS }, (_, i) => ({ label: `Slot ${i + 1}`, value: String(i) })),
            ],
        },
        size: {
            type: "select",
            label: "Size",
            description: "The maps' width and height, in pixels",
            default: "1024",
            options: [
                // A select shows its option alone, with no name beside it: the
                // unit says what the number is.
                { label: "256 px", value: "256" },
                { label: "512 px", value: "512" },
                { label: "1024 px", value: "1024" },
                { label: "2048 px", value: "2048" },
                { label: "4096 px", value: "4096" },
            ],
        },
        bleed: {
            type: "slider",
            label: "Bleed",
            description: "How far past an island's edge its values carry, in pixels",
            default: 8,
            min: 0,
            max: 64,
            step: 1,
        },
        samples: {
            type: "slider",
            label: "Samples",
            description: "Occlusion rays a pixel (more = smoother, more GPU work)",
            default: 32,
            min: 1,
            max: 256,
            step: 1,
        },
        distance: {
            type: "slider",
            label: "Distance",
            description: "How far an occlusion ray looks, in metres. 0 looks past the whole mesh",
            default: 0,
            min: 0,
            max: 10,
            step: 0.01,
            allowUnbounded: "above",
        },
        reach: {
            type: "slider",
            label: "Reach",
            unit: "m",
            description: "How far in or out of the mesh the High is looked for, in metres. It wants to cover the deepest chip and the highest bump; too much and a far side of the High shows through. 0 picks a twentieth of the mesh's size",
            default: 0,
            min: 0,
            max: 2,
            step: 0.005,
            allowUnbounded: "above",
        },
    },

    getDefaultParams(): BakeNodeParams {
        return { slot: "0", size: "1024", bleed: 8, samples: 32, distance: 0, reach: 0 }
    },

    async execute(params: BakeNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        const input = context.getInput("in-mesh")
        // A Character's meshes are several: no silent pick of one.
        if (input?.type === "skeleton") return all({ type: "error", message: BAKE_TAKES_ONE_MESH })
        if (input?.type === "effect") return all({ type: "error", message: BAKE_TAKES_NO_EFFECT })
        if (!input || input.type !== "mesh") return waitingFor("in-mesh", BAKE_PORTS)
        if (context.isCancelled()) return all({ type: "empty" })
        const highIn = context.getInput("in-high")
        if (highIn && highIn.type !== "mesh" && highIn.type !== "empty") return all({ type: "error", message: BAKE_HIGH_IS_ONE_MESH })
        if (!context.gpu) return all({ type: "error", message: "Bake needs the GPU" })
        const high = highIn?.type === "mesh" ? highIn.handle : undefined
        const draft = context.draft === true
        const data = bakeDataFor(context, context.gpu, input.handle, high, params)
        if (!data) return all({ type: "error", message: magerie.mesh?.lastError() || "Bake needs the mesh engine" })
        const baked = runBakeGPU(context.gpu, input.handle, draft ? draftBake(params) : params, high, data.data)
        if (!data.own) context.gpu.releaseTexture(data.data.textureId)
        if ("error" in baked) return all({ type: "error", message: baked.error })
        if (draft) baked.occlusion = draftOcclusion(context.gpu, baked.occlusion)
        const image = (id: string): PortOutput["output"] => ({ type: "image", handle: createGPUImageHandle("bake", id, baked.size, baked.size) })
        return [
            { portId: "out-position", output: image(baked.position) },
            { portId: "out-normal", output: image(baked.normal) },
            { portId: "out-occlusion", output: image(baked.occlusion) },
            { portId: "out-island", output: image(baked.island) },
            { portId: "out-part", output: image(baked.part) },
            { portId: "out-curvature", output: image(baked.curvature) },
            { portId: "out-height", output: image(baked.height) },
        ]
    },
}
