// The Skeleton node (docs/design/3d-skeleton-wiring.md,
// 3d-skeleton-mesh-ports.md): bones, their clips, and the meshes that wear
// them. They live in the native engine as one mesh per node by node id
// (mesh/meshDirectory.ts skeletonForNode), saved as an asset as a Mesh
// node's mesh is: the rig, and the node's own mesh when it has one (made in
// its Model view). The Mesh nodes that wear it wire into its Mesh inputs
// (Mesh 1 to 16, a spare past the highest wired); a wired Mesh 1 stands in
// for the own mesh. A Skeleton wired into its Skeleton input (a body
// part's, another Skeleton node's) becomes its rig and own mesh, as an Image
// node feeds another and a Mesh node a Mesh node (#1449): followed until an
// edit holds it, kept when the wire goes (js/src/mesh/skeletonFed.ts).
// Two outputs: Skeleton, the bones and those meshes as one thing for a Scene
// Object input or another Skeleton node; Mesh, the same meshes merged into
// one, weights kept.

import type { NodeDefinition, PortDefinition } from "../../types"
import type { PortOutput, ExecutionContext, ImageHandle, CharacterMesh, NodeOutput } from "../../../pipeline"
import { gpuTextureId, meshPictures } from "../../../pipeline-core"
import type { MeshPictures } from "../../../pipeline-core"
import { passThroughGPUHandle } from "../../imageHandles"
import type { SkeletonNodeParams } from "../../../node-types"
import { skeletonForNode, SKELETON_MAX_MESHES, skeletonMeshPort, followSkeletonInput, forgetSkeletonInput } from "../../../mesh"
import { MESH_OUTPUT, SKELETON_OUTPUT, riggedFailure } from "./riggedOutputs"

/** A Skeleton to build on: its rig and meshes become the node's. Last of
 *  the inputs: Mesh 1 stays first, the port a bare connect takes. */
const SKELETON_INPUT: PortDefinition = { id: "in-skeleton", name: "Skeleton", type: "skeleton" }

function inputs(): PortDefinition[] {
    const ports: PortDefinition[] = []
    for (let n = 1; n <= SKELETON_MAX_MESHES; n++) {
        ports.push({ id: skeletonMeshPort(n), name: `Mesh ${n}`, type: "mesh", ...(n > 1 ? { visibleWhen: { param: "meshes", min: n } } : {}) })
    }
    return [...ports, SKELETON_INPUT]
}

/** A mesh the node outputs: its snapshot, its slots' pictures and glows (not
 *  yet referenced by an output) and its name, the folder it goes under when merged. */
interface Worn extends MeshPictures { handle: string; name: string; bytes: number }

/** What each slot shows, for a merge to join the slots that show the same
 *  ("" for nothing): the picture's texture, and the glow's when it has one. */
function slotKeys(of: MeshPictures): string[] {
    const albedos = Array.from(of.albedos, gpuTextureId), glows = Array.from(of.glows, gpuTextureId)
    return Array.from({ length: Math.max(albedos.length, glows.length) }, (_, s) => (glows[s] ? `${albedos[s] ?? ""}+${glows[s]}` : albedos[s] ?? ""))
}

/** The meshes' pictures by the slots of the one they became: `slotOf[i][s]`
 *  is where mesh i's slot s went. */
function gathered(slotOf: ReadonlyArray<readonly number[]>, from: readonly MeshPictures[]): MeshPictures {
    const out: MeshPictures = { albedos: [], glows: [] }
    slotOf.forEach((row, i) => row.forEach((to, s) => {
        out.albedos[to] = out.albedos[to] ?? from[i].albedos[s]
        out.glows[to] = out.glows[to] ?? from[i].glows[s]
    }))
    return out
}

/** The meshes the node outputs, in order: its own mesh (`own`, a snapshot,
 *  with the pictures a wired Skeleton brought) while Mesh 1 is not wired,
 *  then each wired Mesh input's. */
function wornMeshes(context: ExecutionContext, own: Omit<Worn, "name"> | null): Worn[] {
    const out: Worn[] = []
    for (let n = 1; n <= SKELETON_MAX_MESHES; n++) {
        const port = skeletonMeshPort(n)
        const input = context.getInput(port)
        if (n === 1 && input?.type !== "mesh" && own !== null) out.push({ ...own, name: "Skeleton" })
        if (!input || input.type !== "mesh") continue
        out.push({ handle: input.handle, ...meshPictures(input), name: context.getInputName?.(port) ?? `Mesh ${n}`, bytes: input.bytes ?? 1024 })
    }
    return out
}

/** The wired Skeleton taken (followSkeletonInput), or the wire gone: the
 *  own mesh's slot pictures it brought, or why it could not be taken. */
function takeFed(context: ExecutionContext): MeshPictures | { error: string } {
    const fed = context.getInput(SKELETON_INPUT.id)
    if (fed?.type !== "skeleton") {
        forgetSkeletonInput(context.nodeId)
        return { albedos: [], glows: [] }
    }
    const meshes = (fed.meshes ?? []).map(m => ({ ...m, glows: m.glows ?? [] }))
    const answer = followSkeletonInput(context.nodeId, {
        rig: fed.handle,
        meshes: meshes.map(m => ({ snapshot: m.handle, pictures: slotKeys(m) })),
    })
    return "error" in answer ? answer : gathered(answer.slotOf, meshes)
}

/** A picture with a reference of the output's own. */
function passOn(h: ImageHandle | undefined, context: ExecutionContext): ImageHandle | undefined {
    return h && h.isGPU && context.gpu ? passThroughGPUHandle("character", h, context.gpu) : undefined
}

/** The Skeleton output's wearers, each with references of its own. */
function characterMeshes(worn: Worn[], context: ExecutionContext): CharacterMesh[] {
    const out: CharacterMesh[] = []
    for (const w of worn) {
        if (!magerie.mesh?.retainSnapshot(w.handle)) continue
        const albedos = w.albedos.map(h => passOn(h, context)), glows = w.glows.map(h => passOn(h, context))
        out.push({ handle: w.handle, albedos: albedos.some(h => h) ? albedos : [], ...(glows.some(h => h) ? { glows } : {}) })
    }
    return out
}

/** The Mesh output: the one mesh worn, or all of them merged (native
 *  magerie.mesh.merge), its slots' pictures and glows following. */
function mergedMesh(worn: Worn[], context: ExecutionContext): NodeOutput {
    const engine = magerie.mesh!
    let handle: string, slots: MeshPictures, bytes: number
    if (worn.length === 1) {
        if (!engine.retainSnapshot(worn[0].handle)) return { type: "empty" }
        handle = worn[0].handle
        slots = worn[0]
        bytes = worn[0].bytes
    } else {
        const merged = engine.merge(worn.map(w => ({ snapshot: w.handle, name: w.name, pictures: slotKeys(w) })))
        if (!merged) return { type: "error", message: engine.lastError() || "The meshes could not be merged" }
        handle = merged.snapshot
        bytes = worn.reduce((sum, w) => sum + w.bytes, 0)
        slots = gathered(merged.slotOf, worn)
    }
    const albedo = passOn(slots.albedos[0], context)
    // A material has an albedo, so slot 0's glow goes with one.
    const emissive = albedo ? passOn(slots.glows[0], context) : undefined
    const further = (of: Array<ImageHandle | undefined>) => of.map((h, i) => (i === 0 ? undefined : passOn(h, context)))
    const slotAlbedos = further(slots.albedos), slotGlows = further(slots.glows)
    return {
        type: "mesh", handle, bytes,
        ...(albedo ? { material: { albedo, ...(emissive ? { emissive } : {}) } } : {}),
        ...(slotAlbedos.some(h => h) ? { slotAlbedos } : {}), ...(slotGlows.some(h => h) ? { slotGlows } : {}),
    }
}

export const skeletonNode: NodeDefinition<"skeleton"> = {
    type: "skeleton",
    displayName: "Skeleton",
    searchAliases: ["3d", "rig", "rigging", "joints", "bones", "armature", "humanoid", "character"],
    description: "Joints for 3D meshes. Wire Meshes in, or a Skeleton to build on; double-click to edit.",
    category: "3D",
    width: 200,
    height: 240,
    minWidth: 120,
    minHeight: 120,
    capabilities: {
        characterRefusal: "A Mesh input takes a Mesh. Wire the Skeleton into this node's Skeleton input.",
        sizing: { kind: "floor" },
        sideFloatingPorts: true,
        autoHidePorts: true,
        userSized: true,
        growingInputs: { param: "meshes", prefix: "in-mesh-", max: SKELETON_MAX_MESHES },
    },

    ports: {
        inputs: inputs(),
        // Skeleton first: the port saved boards wire, in its place.
        outputs: [SKELETON_OUTPUT, MESH_OUTPUT],
    },

    // The joints live outside the params, by node id.
    ownState: true,

    // Fully custom body (node-graph/skeleton).
    parameters: {},

    getDefaultParams(): SkeletonNodeParams {
        return {}
    },

    async execute(_params: SkeletonNodeParams, context: ExecutionContext): Promise<PortOutput[]> {
        const empty = riggedFailure({ type: "empty" })
        if (!magerie.mesh) return empty
        const fedPictures = takeFed(context)
        if ("error" in fedPictures) return riggedFailure({ type: "error", message: fedPictures.error })
        const id = skeletonForNode(context.nodeId)
        if (id === null) return empty
        const info = magerie.mesh!.info(id)
        const joints = info?.skeleton?.length ?? 0
        const hasOwn = (info?.faces ?? 0) > 0
        const anyWired = Array.from({ length: SKELETON_MAX_MESHES }, (_, i) => context.getInput(skeletonMeshPort(i + 1))).some(x => x?.type === "mesh")
        if (joints === 0 && !hasOwn && !anyWired) return empty
        const snapshot = magerie.mesh!.snapshot(id)
        if (snapshot === null) return empty
        // About what the .mmesh holds: a joint is under 100 bytes; the own
        // mesh's body as the Mesh node counts it.
        const ownBytes = hasOwn && info ? 64 + info.vertices * 17 + info.edges * 14 + info.faces * 15 + info.edges * 2 * 8 : 0
        const bytes = 64 + joints * 96 + ownBytes
        const worn = wornMeshes(context, hasOwn ? { handle: snapshot, bytes, ...fedPictures } : null)
        const meshes = characterMeshes(worn, context)
        const mesh = worn.length > 0 ? mergedMesh(worn, context) : { type: "empty" as const }
        return [
            { portId: SKELETON_OUTPUT.id, output: { type: "skeleton", handle: snapshot, bytes, ...(meshes.length > 0 ? { meshes } : {}) } },
            { portId: MESH_OUTPUT.id, output: mesh },
        ]
    },
}
