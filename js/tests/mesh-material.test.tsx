// The Mesh node's Material input (docs/design/3d-pipeline.md 7.1): the mesh
// output carries the material wired in, each channel with a reference of its
// own; the output crosses the native cache whole; the mesh draws with the
// albedo on its surface; the .glb holds it as the base colour texture.

import { describe, describeIf, test, expect, afterEach, readTexture } from "./framework"
import { createMockContext, createMockGPU } from "./test-helpers"
import { nodeRegistry } from "../src/nodes"
import { isGPUAvailable } from "../src/pipeline"
import type { ImageHandle, NodeOutput } from "../src/pipeline/types"
import { encodeNodeOutputToNative, translateNativeOutputToNodeOutput } from "../src/pipeline/nativeOutputCodec"
import { meshForNode, releaseAllMeshes } from "../src/mesh"

const gpuHandle = (id: string, size = 8): ImageHandle => ({ id, width: size, height: size, refCount: 1, textureId: id, isGPU: true })

/** The further Material inputs' numbers. */
const FURTHER = Array.from({ length: 31 }, (_, i) => i + 2)

describe("the Mesh node carries its material", () => {
    afterEach(() => releaseAllMeshes())

    test("the node has a Material input a slot (2 to 32 shown as materialSlots grows) and its Mesh input, no other", () => {
        const def = nodeRegistry.get("mesh")!
        expect(def.ports.inputs.map(p => `${p.id}:${p.type}`)).toEqual(
            ["in-material:material", "in-mesh:mesh", ...FURTHER.map(n => `in-material-${n}:material`)])
        expect(def.ports.inputs.filter(p => !p.visibleWhen).map(p => p.id)).toEqual(["in-material", "in-mesh"])
    })

    test("a wired material rides the mesh output, every channel retained once; none wired, none carried", async () => {
        const def = nodeRegistry.get("mesh")!
        const { gpu, calls } = createMockGPU()
        const material: NodeOutput = { type: "material", albedo: gpuHandle("tex_a"), roughness: gpuHandle("tex_r"), preview: gpuHandle("tex_p") }
        const wired = await def.execute({}, createMockContext({ nodeId: "m1", gpu, getInput: id => (id === "in-material" ? material : null) }))
        const out = wired[0].output
        expect(out.type).toBe("mesh")
        if (out.type !== "mesh") return
        expect(Object.entries(out.material ?? {}).filter(([, h]) => h).map(([k, h]) => `${k}=${(h as ImageHandle).id !== "" && (h as { textureId: string }).textureId}`))
            .toEqual(["albedo=tex_a", "roughness=tex_r"])
        // The lit preview is the Material node's own; the mesh does not hold it.
        expect(calls.filter(c => c.method === "retainTexture").map(c => c.args[0]).sort()).toEqual(["tex_a", "tex_r"])

        const bare = await def.execute({}, createMockContext({ nodeId: "m2", gpu }))
        expect(bare[0].output.type).toBe("mesh")
        expect((bare[0].output as { material?: unknown }).material).toBeUndefined()
        expect(meshForNode("m1")).not.toBe(null)
    })

    test("the output crosses the native cache whole: the handle, the albedo on its entry, a sibling a channel", () => {
        const out: NodeOutput = { type: "mesh", handle: "snap-1", bytes: 500, material: { albedo: gpuHandle("tex_a", 16), normal: gpuHandle("tex_n", 16) } }
        const native = encodeNodeOutputToNative({ portId: "out-mesh", output: out })
        expect(native.map(n => `${n.portId} ${n.textureId} ${n.handleId ?? ""}`.trim())).toEqual(["out-mesh tex_a snap-1", "out-mesh#normal tex_n"])
        expect(native[0].byteSize).toBe(500 + 16 * 16 * 4)
        const back = translateNativeOutputToNodeOutput(native[0], "mesh")
        expect(back.type).toBe("mesh")
        if (back.type !== "mesh") return
        expect(`${back.handle} ${back.material?.albedo.id} ${back.material?.albedo.width} ${back.material?.normal?.id} ${back.material?.roughness}`).toBe("snap-1 tex_a 16 tex_n undefined")

        // No material: exactly what it was before a mesh could carry one.
        const plain = encodeNodeOutputToNative({ portId: "out-mesh", output: { type: "mesh", handle: "snap-2", bytes: 64 } })
        expect(plain).toEqual([{ portId: "out-mesh", textureId: "", valueJson: "", handleKind: "mesh", handleId: "snap-2", byteSize: 64 }])
        expect(translateNativeOutputToNodeOutput(plain[0], "mesh")).toEqual({ type: "mesh", handle: "snap-2", bytes: 64 })
    })
})

describeIf(isGPUAvailable(), "a mesh drawn with its material (GPU)", () => {
    const made: string[] = []
    const textures: string[] = []
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    })

    function cube(): string {
        const id = magerie.mesh!.create()!
        made.push(id)
        magerie.mesh!.apply(id, { op: "primitive", shape: "cube" })
        return id
    }

    /** The centre pixel of a front view, at the cube's middle (it rests on the ground). */
    function centre(id: string, albedo?: string): { r: number; g: number; b: number; a: number } {
        const out = magerie.mesh!.render(id, { width: 64, height: 64, camera: { yaw: 0, pitch: 0, distance: 3, fovY: 35, ortho: true, target: [0, 0.5, 0] }, ...(albedo ? { albedo } : {}) })!
        textures.push(out.textureId)
        return readTexture(out.textureId)!.at(32, 32)
    }

    test("the albedo is on the surface, shaded as the plain surface is", () => {
        const id = cube()
        const plain = centre(id)
        const red = magerie.gpu!.createBlankTexture(4, 4, 255, 0, 0, 255)
        textures.push(red)
        const drawn = centre(id, red)
        expect(plain.r).toBe(plain.g)
        expect(drawn.a).toBe(255)
        // Grey clay at 0.72 against pure red: the same light, the albedo's
        // colour, on both passes (Metal's and D3D11's meshSurfaceTex).
        const lit = Math.min(255, Math.round(plain.r / 0.72))
        expect(drawn.g).toBe(0)
        expect(drawn.b).toBe(0)
        expect(Math.abs(drawn.r - lit)).toBeLessThan(3)
    })

    test("the .glb holds the albedo as its base colour texture, and none without one", () => {
        const id = cube()
        const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5])
        const read = (bytes: ArrayBuffer) => {
            const view = new DataView(bytes)
            const jsonLength = view.getUint32(12, true)
            const json = JSON.parse(String.fromCharCode(...new Uint8Array(bytes, 20, jsonLength))) as {
                materials: Array<{ pbrMetallicRoughness: { baseColorTexture?: { index: number }; baseColorFactor?: number[] } }>
                textures?: Array<{ source: number; sampler: number }>
                images?: Array<{ bufferView: number; mimeType: string }>
                bufferViews: Array<{ byteOffset: number; byteLength: number }>
                buffers: Array<{ byteLength: number }>
            }
            return { json, view, binAt: 20 + jsonLength + 8, binLength: view.getUint32(20 + jsonLength, true), total: view.getUint32(8, true) }
        }
        const with_ = magerie.mesh!.toGlb(id, "Crate", png)!
        expect(with_.textured).toBe(true)
        const g = read(with_.bytes)
        expect(g.total).toBe(with_.bytes.byteLength)
        expect(g.binLength).toBe(g.json.buffers[0].byteLength)
        expect(g.json.materials[0].pbrMetallicRoughness.baseColorTexture).toEqual({ index: 0 })
        expect(g.json.materials[0].pbrMetallicRoughness.baseColorFactor).toBeUndefined()
        const image = g.json.images![0]
        expect(image.mimeType).toBe("image/png")
        const bv = g.json.bufferViews[image.bufferView]
        expect(bv.byteLength).toBe(png.length)
        expect(Array.from(new Uint8Array(with_.bytes, g.binAt + bv.byteOffset, bv.byteLength))).toEqual(Array.from(png))

        const without = magerie.mesh!.toGlb(id, "Crate")!
        expect(without.textured).toBe(false)
        const p = read(without.bytes)
        expect(p.json.images).toBeUndefined()
        expect(p.json.materials[0].pbrMetallicRoughness.baseColorFactor).toEqual([0.8, 0.8, 0.8, 1])
    })
})
