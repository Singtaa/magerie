// Each part drawn with its material slot (docs/design/3d-material-slots.md):
// the slot's colour, picture, mode (alphaTest cut, alphaBlend, additive), two
// sides and unlit, in the render() a Mesh node's preview and the editor use.
// Also the Mesh node's further Material inputs and the codec's slot entries.
// Every mesh here is made by the test.

import { describe, describeIf, test, expect, afterEach, readTexture } from "./framework"
import { isGPUAvailable } from "../src/pipeline"
import type { ImageHandle, NodeOutput } from "../src/pipeline/types"
import { encodeNodeOutputToNative, translateNativeOutputToNodeOutput } from "../src/pipeline/nativeOutputCodec"
import { meshPictures } from "../src/pipeline-core"
import { nodeRegistry } from "../src/nodes"
import { meshMaterialPort } from "../src/mesh"
import type { MeshOp, MeshSlotInfo } from "../src/magerie"

type Pixel = { r: number; g: number; b: number; a: number }
type SlotSet = Partial<Omit<MeshSlotInfo, "slot">>

const made: string[] = []
const textures: string[] = []

function run(id: string, op: MeshOp): void {
    if (magerie.mesh!.apply(id, op) === null) throw new Error(magerie.mesh!.lastError())
}

/** Two quads facing the camera, left (part 1, slot 0) and right (part 2,
 *  on slot 1 when it is given); the right one faces away when `away`. */
function twoQuads(slot1?: SlotSet, away = false, uvs = true): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    const right = away ? [5, 4, 7, 6] : [4, 5, 6, 7]
    run(id, {
        op: "build",
        verts: [[-0.9, 0.1, 0], [-0.1, 0.1, 0], [-0.1, 0.9, 0], [-0.9, 0.9, 0], [0.1, 0.1, 0], [0.9, 0.1, 0], [0.9, 0.9, 0], [0.1, 0.9, 0]],
        faces: [[0, 1, 2, 3], right],
        ...(uvs ? { uvs: [[[0, 0], [1, 0], [1, 1], [0, 1]], [[0, 0], [1, 0], [1, 1], [0, 1]]] } : {}),
    } as MeshOp)
    const faces = magerie.mesh!.elements(id)!.faces.map(f => f.id)
    run(id, { op: "part", part: 1, faces: [faces[0]] })
    run(id, { op: "part", part: 2, faces: [faces[1]] })
    if (slot1) {
        run(id, { op: "slots", set: [{ slot: 1, name: "second", ...slot1 }] })
        run(id, { op: "parts", set: [{ part: 2, slot: 1 }] })
    }
    return id
}

const CAMERA = { yaw: 0, pitch: 0, distance: 3, fovY: 35, ortho: true, target: [0, 0.5, 0] as [number, number, number] }

/** The front view's pixels: left quad, right quad and the empty corner. */
function drawn(id: string, options: { albedo?: string; slots?: Array<string | null>; glows?: Array<string | null>; background?: number[]; surfaceColor?: number[] } = {}): { left: Pixel; right: Pixel; empty: Pixel; all: number[] } {
    const out = magerie.mesh!.render(id, { width: 64, height: 64, camera: CAMERA, ...options })!
    textures.push(out.textureId)
    const t = readTexture(out.textureId)!
    const all: number[] = []
    for (let y = 0; y < 64; y += 4) for (let x = 0; x < 64; x += 4) {
        const p = t.at(x, y)
        all.push(p.r, p.g, p.b, p.a)
    }
    return { left: t.at(16, 32), right: t.at(48, 32), empty: t.at(1, 1), all }
}

function picture(r: number, g: number, b: number, a = 255): string {
    const t = magerie.gpu!.createBlankTexture(4, 4, r, g, b, a)
    textures.push(t)
    return t
}

describeIf(isGPUAvailable(), "a part drawn with its slot (GPU)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    })

    test("a second slot no part uses changes no pixel; a part on it takes its colour", () => {
        const plain = drawn(twoQuads())
        expect(plain.left.a).toBe(255)
        expect(plain.right).toEqual(plain.left)
        const unused = twoQuads()
        run(unused, { op: "slots", set: [{ slot: 1, color: [1, 0, 0, 1] }] })
        expect(drawn(unused).all).toEqual(plain.all)

        const red = drawn(twoQuads({ color: [1, 0, 0, 1] }))
        expect(red.left).toEqual(plain.left)
        expect(red.right.r).toBeGreaterThan(80)
        expect(red.right.g).toBe(0)
        expect(red.right.b).toBe(0)
    })

    test("each slot draws its own picture: slot 0's albedo, the further slot's from slots", () => {
        const id = twoQuads({})
        const both = drawn(id, { albedo: picture(255, 0, 0), slots: [null, picture(0, 255, 0)] })
        expect(both.left.r).toBeGreaterThan(80)
        expect(both.left.g).toBe(0)
        expect(both.right.g).toBeGreaterThan(80)
        expect(both.right.r).toBe(0)
        // Slot 1 with none draws the plain surface; slot 0 keeps the albedo.
        const plain = drawn(twoQuads())
        const one = drawn(id, { albedo: picture(255, 0, 0) })
        expect(one.right).toEqual(plain.right)
        expect(one.left).toEqual(both.left)
    })

    test("alphaTest cuts below the cutoff and keeps above it", () => {
        const cut = drawn(twoQuads({ mode: "alphaTest", cutoff: 0.5, color: [1, 1, 1, 0.3] }))
        expect(cut.left.a).toBe(255)
        expect(cut.right).toEqual(cut.empty)
        // The picture's alpha counts: a half-cover picture under a 0.4 cutoff stays.
        const id = twoQuads({ mode: "alphaTest", cutoff: 0.4 })
        const kept = drawn(id, { slots: [null, picture(0, 128, 0, 128)] })
        expect(kept.right.a).toBe(255)
        expect(kept.right.g).toBeGreaterThan(40)
    })

    test("a face turned away shows only on a two-sided slot, lit as its front", () => {
        const front = drawn(twoQuads())
        const oneSided = drawn(twoQuads({}, true))
        expect(oneSided.right).toEqual(oneSided.empty)
        const twoSided = drawn(twoQuads({ twoSided: true }, true))
        expect(twoSided.right).toEqual(front.right)
    })

    test("alphaBlend lays the slot over what is behind at its alpha; additive adds its colour", () => {
        const blend = drawn(twoQuads({ mode: "alphaBlend", color: [0, 0, 1, 0.5] }))
        expect(blend.right.a).toBeGreaterThan(110)
        expect(blend.right.a).toBeLessThan(145)
        expect(blend.right.r).toBe(0)
        expect(blend.right.b).toBeGreaterThan(30)

        const black = [0, 0, 0, 1]
        const add = drawn(twoQuads({ mode: "additive", color: [1, 0, 0, 1] }), { background: black })
        expect(add.empty).toEqual({ r: 0, g: 0, b: 0, a: 255 })
        expect(add.right.a).toBe(255)
        expect(add.right.r).toBeGreaterThan(80)
        expect(add.right.g).toBe(0)
    })

    test("an unlit slot draws its colour flat, with no light", () => {
        // On a white surface, the slot's half grey exactly.
        const white = [1, 1, 1, 1]
        const flat = drawn(twoQuads({ unlit: true, color: [0.5, 0.5, 0.5, 1] }), { surfaceColor: white })
        expect(Math.abs(flat.right.r - 128)).toBeLessThanOrEqual(1)
        // Lit, the light moves it off that grey.
        const lit = drawn(twoQuads({ color: [0.5, 0.5, 0.5, 1] }), { surfaceColor: white })
        expect(Math.abs(lit.right.r - 128)).toBeGreaterThan(4)
    })

    /** "near" when each channel is within 2 of `want`, else the pixel. */
    const near = (p: Pixel, want: number[]): string =>
        [p.r, p.g, p.b].every((c, k) => Math.abs(c - want[k]) <= 2) ? "near" : `${p.r},${p.g},${p.b} for ${want}`
    const PLUM: [number, number, number, number] = [0.5, 0.25, 0.8, 1]

    test("a slot given a colour draws it in full, white too; one nobody coloured keeps the editor's grey", () => {
        expect(near(drawn(twoQuads({ unlit: true, color: PLUM })).right, [128, 64, 204])).toBe("near")
        expect(near(drawn(twoQuads({ unlit: true, color: [1, 1, 0.5, 1] })).right, [255, 255, 128])).toBe("near")
        expect(near(drawn(twoQuads({ unlit: true, color: [1, 1, 1, 1] })).right, [255, 255, 255])).toBe("near")
        expect(near(drawn(twoQuads({ unlit: true })).right, [184, 184, 184])).toBe("near")
    })

    test("a coloured slot shows its colour where its picture is clear, and tints it where it is not", () => {
        const id = twoQuads({ unlit: true, color: PLUM })
        expect(near(drawn(id, { slots: [null, picture(0, 0, 0, 0)] }).right, [128, 64, 204])).toBe("near")
        expect(near(drawn(id, { slots: [null, picture(255, 0, 255)] }).right, [128, 0, 204])).toBe("near")
    })
})

/** A handle's texture id, undefined for none or a CPU one. */
const texOf = (h: ImageHandle | undefined) => (h && h.isGPU ? h.textureId : undefined)
const gpuHandle = (id: string, size = 8): ImageHandle => ({ id, width: size, height: size, refCount: 1, textureId: id, isGPU: true })

describeIf(isGPUAvailable(), "a slot's glow (GPU, #1483)", () => {
    afterEach(() => {
        for (const id of made.splice(0)) magerie.mesh!.release(id)
        for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    })
    const within = (p: Pixel, want: number[]): string =>
        [p.r, p.g, p.b].every((c, k) => Math.abs(c - want[k]) <= 2) ? "near" : `${p.r},${p.g},${p.b} for ${want}`

    test("it is added to the slot's colour as light, on its own slot only", () => {
        const id = twoQuads({ unlit: true, color: [0.5, 0.5, 0.5, 1] })
        const plain = drawn(id)
        expect(within(plain.right, [128, 128, 128])).toBe("near")
        // Half grey is 0.214 of the light: twice that is 175 on screen, not 255.
        const lit = drawn(id, { glows: [null, picture(0.5, 0.5, 0.5, 1)] })
        expect(within(lit.right, [175, 175, 175])).toBe("near")
        expect(lit.left).toEqual(plain.left)
        // Slot 0's own.
        const first = drawn(id, { glows: [picture(0, 1, 0, 1)] })
        expect(first.left.g).toBe(255)
        expect(Math.abs(first.left.r - plain.left.r)).toBeLessThanOrEqual(1)
        expect(first.right).toEqual(plain.right)
    })

    test("a glow with no picture under it, and one over a picture: each takes its own texture", () => {
        const id = twoQuads({ unlit: true, color: [1, 1, 1, 1] })
        const both = drawn(id, { slots: [null, picture(1, 0, 0, 1)], glows: [null, picture(0, 0, 1, 1)] })
        expect(within(both.right, [255, 0, 255])).toBe("near")
        const black = twoQuads({ unlit: true, color: [0, 0, 0, 1] })
        expect(within(drawn(black, { glows: [null, picture(0, 0, 1, 1)] }).right, [0, 0, 255])).toBe("near")
    })

    test("a glow of one colour needs no UVs; a picture without UVs shows none", () => {
        const id = twoQuads({ unlit: true, color: [0, 0, 0, 1] }, false, false)
        const pixel = magerie.gpu!.createBlankTexture(1, 1, 0, 1, 0, 1)
        textures.push(pixel)
        expect(within(drawn(id, { glows: [null, pixel] }).right, [0, 255, 0])).toBe("near")
        expect(within(drawn(id, { glows: [null, picture(0, 1, 0, 1)] }).right, [0, 0, 0])).toBe("near")
    })
})

describe("the Mesh node's further material slots", () => {
    test("Material 2 to 32 show as materialSlots grows", () => {
        const def = nodeRegistry.get("mesh")!
        const inputs = def.ports.inputs.filter(p => p.type === "material")
        expect(inputs.map(p => p.id)).toEqual(["in-material", ...Array.from({ length: 31 }, (_, i) => `in-material-${i + 2}`)])
        expect(inputs[1].visibleWhen).toEqual({ param: "materialSlots", min: 2 })
        expect([0, 1, 31].map(meshMaterialPort)).toEqual(["in-material", "in-material-2", "in-material-32"])
    })

    test("the codec carries each further slot's picture, with and without slot 0's material", () => {
        const slotAlbedos = [undefined, gpuHandle("tex-hair", 16), undefined, gpuHandle("tex-eyes")]
        const bare: NodeOutput = { type: "mesh", handle: "snap-1", bytes: 64, slotAlbedos }
        const entries = encodeNodeOutputToNative({ portId: "out-mesh", output: bare })
        expect(entries.map(e => e.portId)).toEqual(["out-mesh", "out-mesh#slot1", "out-mesh#slot3"])
        expect(entries[1]).toEqual({ portId: "out-mesh#slot1", textureId: "tex-hair", valueJson: "", byteSize: 16 * 16 * 4 })
        const back = translateNativeOutputToNodeOutput(entries[0], "mesh")
        expect(back.type === "mesh" ? back.slotAlbedos?.map(texOf) : null).toEqual([undefined, "tex-hair", undefined, "tex-eyes"])

        const withMaterial: NodeOutput = { ...bare, material: { albedo: gpuHandle("tex-skin") } }
        const both = encodeNodeOutputToNative({ portId: "out-mesh", output: withMaterial })
        const decoded = translateNativeOutputToNodeOutput(both[0], "mesh")
        expect(decoded.type === "mesh" ? texOf(decoded.material?.albedo) : null).toBe("tex-skin")
        expect(decoded.type === "mesh" ? texOf(decoded.slotAlbedos?.[1]) : null).toBe("tex-hair")
    })

    test("the codec carries each further slot's glow beside its picture, and slot 0's in its material", () => {
        const output: NodeOutput = {
            type: "mesh", handle: "snap-1", bytes: 64,
            material: { albedo: gpuHandle("tex-skin"), emissive: gpuHandle("glow-skin") },
            slotAlbedos: [undefined, gpuHandle("tex-hair")], slotGlows: [undefined, undefined, gpuHandle("glow-eyes")],
        }
        const entries = encodeNodeOutputToNative({ portId: "out-mesh", output })
        // Each held texture has its entry, so the engine frees it with the output.
        expect(entries.filter(e => e.textureId).map(e => e.textureId).sort()).toEqual(["glow-eyes", "glow-skin", "tex-hair", "tex-skin"])
        const back = translateNativeOutputToNodeOutput(entries[0], "mesh")
        if (back.type !== "mesh") throw new Error(back.type)
        expect(back.slotGlows?.map(texOf)).toEqual([undefined, undefined, "glow-eyes"])
        const by = meshPictures(back)
        expect(by.albedos.map(texOf)).toEqual(["tex-skin", "tex-hair"])
        expect(by.glows.map(texOf)).toEqual(["glow-skin", undefined, "glow-eyes"])
    })
})
