// The glTF reader against the spec, on made files (the Khronos sample models
// are public but stay out of the repo): triangle strips and fans,
// KHR_mesh_quantization's whole-number positions, the material's texCoord
// and KHR_texture_transform on the picture, an extension the file cannot be
// read without refused by name, and a material's look on the Scene's pieces
// (alphaMode and its cutoff, doubleSided, baseColorFactor, unlit, the
// sampler's wrap kept, its glow added as light).

import { describe, test, expect, afterEach, readTexture } from "./framework"
import { pngOf, rgbaPngOf } from "./test-helpers/madeTileGlb"

const scenes: string[] = []
const textures: string[] = []
function cleanup(): void {
    for (const t of textures.splice(0)) magerie.gpu?.releaseTexture(t)
    for (const s of scenes.splice(0)) magerie.scene?.release(s)
}

/** A .glb of this JSON and binary chunk. */
function glbOf(gltf: object, bin: Uint8Array): ArrayBuffer {
    let text = JSON.stringify(gltf)
    while (text.length % 4 !== 0) text += " "
    const binLength = Math.ceil(bin.length / 4) * 4
    const out = new Uint8Array(12 + 8 + text.length + 8 + binLength)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, 0x46546c67, true)
    dv.setUint32(4, 2, true)
    dv.setUint32(8, out.length, true)
    dv.setUint32(12, text.length, true)
    dv.setUint32(16, 0x4e4f534a, true)
    for (let i = 0; i < text.length; i++) out[20 + i] = text.charCodeAt(i)
    dv.setUint32(20 + text.length, binLength, true)
    dv.setUint32(24 + text.length, 0x004e4942, true)
    out.set(bin, 28 + text.length)
    return out.buffer
}

/** Byte runs laid end to end at 4-byte steps, each one's offset kept. */
function pack(parts: Uint8Array[]): { bin: Uint8Array; at: number[] } {
    const at: number[] = []
    let size = 0
    for (const p of parts) {
        at.push(size)
        size += Math.ceil(p.length / 4) * 4
    }
    const bin = new Uint8Array(size)
    parts.forEach((p, i) => bin.set(p, at[i]))
    return { bin, at }
}

const bytesOf = (a: Float32Array | Int16Array | Uint16Array) => new Uint8Array(a.buffer, a.byteOffset, a.byteLength)

// A unit quad facing +Z as a strip: (-1,-1) (1,-1) (-1,1) (1,1).
const QUAD = new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0])

/** A strip's four corners (n floats each) as a plain list of its two
 *  triangles, so a test reads what it means to and not the strip. */
function list<T extends Float32Array>(a: T, n: number): Float32Array {
    const out = new Float32Array(6 * n)
    ;[0, 1, 2, 2, 1, 3].forEach((v, i) => out.set(a.subarray(v * n, v * n + n), i * n))
    return out
}

function importOf(file: ArrayBuffer): { id: string; facts: ReturnType<NonNullable<typeof magerie.scene>["importGlb"]> } {
    const id = magerie.scene!.create()!
    scenes.push(id)
    return { id, facts: magerie.scene!.importGlb(id, file) }
}

/** One mesh of one primitive over a few accessors, a node placing it. */
function oneMesh(accessors: object[], primitive: object, parts: Uint8Array[], extra: object = {}): ArrayBuffer {
    const { bin, at } = pack(parts)
    return glbOf({
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.length }],
        bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: at[i], byteLength: p.length })),
        accessors,
        meshes: [{ primitives: [primitive] }],
        nodes: [{ mesh: 0 }],
        scenes: [{ nodes: [0] }],
        ...extra,
    }, bin)
}

describe("glTF primitives and accessors", () => {
    afterEach(cleanup)

    test("a triangle strip and a fan come in as their triangles, front faces kept", () => {
        const strip = oneMesh([{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] }], { attributes: { POSITION: 0 }, mode: 5 }, [bytesOf(QUAD)])
        expect(importOf(strip).facts?.sourceTriangles).toBe(2)
        // A fan of six round its first corner: four triangles.
        const fan = new Float32Array([0, 0, 0, 1, 0, 0, 0.5, 0.8, 0, -0.5, 0.8, 0, -1, 0, 0, -0.5, -0.8, 0])
        const made = importOf(oneMesh([{ bufferView: 0, componentType: 5126, count: 6, type: "VEC3", min: [-1, -0.8, 0], max: [1, 0.8, 0] }], { attributes: { POSITION: 0 }, mode: 6 }, [bytesOf(fan)]))
        expect(made.facts?.sourceTriangles).toBe(4)
        // Both strips' triangles face +Z: drawn from the front, culled from behind.
        const front = magerie.scene!.render(importOf(strip).id, { width: 32, height: 32, supersample: 1, camera: { yaw: 0, pitch: 0 } })!
        textures.push(front.textureId)
        expect(front.stats.triangles).toBe(2)
        expect(readTexture(front.textureId).at(16, 16).a).toBeGreaterThan(200)
    })

    test("KHR_mesh_quantization: whole-number positions, the node's scale bringing them back", () => {
        const q = new Int16Array([-100, -100, 0, 100, -100, 0, -100, 100, 0, 100, 100, 0])
        const file = oneMesh(
            [{ bufferView: 0, componentType: 5122, count: 4, type: "VEC3", min: [-100, -100, 0], max: [100, 100, 0] }],
            { attributes: { POSITION: 0 }, mode: 5 }, [bytesOf(q)],
            { extensionsUsed: ["KHR_mesh_quantization"], extensionsRequired: ["KHR_mesh_quantization"], nodes: [{ mesh: 0, scale: [0.01, 0.01, 0.01] }] },
        )
        const { id, facts } = importOf(file)
        expect(facts?.sourceTriangles).toBe(2)
        const box = magerie.scene!.info(id)!.bounds!
        expect(box.min[0]).toBeCloseTo(-1, 4)
        expect(box.max[1]).toBeCloseTo(1, 4)
    })

    test("an extension the file needs and Magerie does not read is refused by name", () => {
        const file = oneMesh([{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] }], { attributes: { POSITION: 0 }, mode: 5 }, [bytesOf(QUAD)],
            { extensionsUsed: ["KHR_draco_mesh_compression"], extensionsRequired: ["KHR_draco_mesh_compression"] })
        const { facts } = importOf(file)
        expect(facts).toBeNull()
        expect(magerie.scene!.lastError()).toContain("Draco")
        // One it only uses is read around.
        const used = oneMesh([{ bufferView: 0, componentType: 5126, count: 4, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] }], { attributes: { POSITION: 0 }, mode: 5 }, [bytesOf(QUAD)],
            { extensionsUsed: ["KHR_materials_sheen"] })
        expect(importOf(used).facts?.sourceTriangles).toBe(2)
    })
})

describe("the base colour picture's UVs", () => {
    afterEach(cleanup)

    // A picture red on its left half, blue on its right; the quad's UVs span
    // its left half (u 0 to 0.5), so it draws red unless the material moves them.
    const picture = pngOf(16, 4, x => (x < 8 ? [255, 0, 0] : [0, 0, 255]))
    const positions = list(QUAD, 3)
    const uv0 = list(new Float32Array([0, 1, 0.5, 1, 0, 0, 0.5, 0]), 2)
    const uv1 = list(new Float32Array([0.5, 1, 1, 1, 0.5, 0, 1, 0]), 2)

    function quad(baseColorTexture: object, uvSets: Float32Array[]): ArrayBuffer {
        const accessors: object[] = [{ bufferView: 0, componentType: 5126, count: 6, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] }]
        const attributes: Record<string, number> = { POSITION: 0 }
        uvSets.forEach((_, k) => {
            accessors.push({ bufferView: 1 + k, componentType: 5126, count: 6, type: "VEC2" })
            attributes[`TEXCOORD_${k}`] = 1 + k
        })
        const parts = [bytesOf(positions), ...uvSets.map(bytesOf), picture]
        const { bin, at } = pack(parts)
        return glbOf({
            asset: { version: "2.0" },
            extensionsUsed: ["KHR_texture_transform"],
            buffers: [{ byteLength: bin.length }],
            bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: at[i], byteLength: p.length })),
            accessors,
            images: [{ bufferView: parts.length - 1, mimeType: "image/png" }],
            textures: [{ source: 0 }],
            materials: [{ pbrMetallicRoughness: { baseColorTexture } }],
            meshes: [{ primitives: [{ attributes, material: 0 }] }],
            nodes: [{ mesh: 0 }],
            scenes: [{ nodes: [0] }],
        }, bin)
    }

    /** The middle of the drawn quad: "red" or "blue". */
    function middle(file: ArrayBuffer): string {
        const { id, facts } = importOf(file)
        expect(facts?.pictures).toBe(1)
        const r = magerie.scene!.render(id, { width: 32, height: 32, supersample: 1, camera: { yaw: 0, pitch: 0 } })!
        textures.push(r.textureId)
        const p = readTexture(r.textureId).at(16, 16)
        return p.r > p.b ? "red" : "blue"
    }

    test("TEXCOORD_0 by default", () => {
        expect(middle(quad({ index: 0 }, [uv0, uv1]))).toBe("red")
    })

    test("texCoord 1 reads TEXCOORD_1", () => {
        expect(middle(quad({ index: 0, texCoord: 1 }, [uv0, uv1]))).toBe("blue")
    })

    test("KHR_texture_transform's offset moves the UVs; its texCoord picks the set", () => {
        expect(middle(quad({ index: 0, extensions: { KHR_texture_transform: { offset: [0.5, 0] } } }, [uv0]))).toBe("blue")
        expect(middle(quad({ index: 0, extensions: { KHR_texture_transform: { texCoord: 1 } } }, [uv0, uv1]))).toBe("blue")
        // A half-turn about the UV origin, then an offset back into the picture: u 0..0.5 becomes 0.5..1.
        expect(middle(quad({ index: 0, extensions: { KHR_texture_transform: { rotation: Math.PI, offset: [1, 1] } } }, [uv0]))).toBe("blue")
    })
})

describe("a material's look on the Scene's pieces", () => {
    afterEach(cleanup)

    // Two quads facing +Z: a 2 x 2 one in front at z 0 (its own material,
    // UVs over a picture), a 3 x 3 one behind at z -1 (blue by its factor).
    // The front one is the file's first mesh, so drawn by file order it
    // would go first.
    const camera = { yaw: 0, pitch: 0, distance: 6, fovY: 40, target: [0, 0, 0] as [number, number, number] }
    const sideways = list(QUAD, 3)
    const uvs = list(new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]), 2)
    // Left half see-through, right half red; a half-alpha red; plain white.
    const cutout = rgbaPngOf(16, 4, x => (x < 8 ? [255, 0, 0, 0] : [255, 0, 0, 255]))
    const halfRed = rgbaPngOf(4, 4, () => [255, 0, 0, 128])

    function pair(front: object, picture: Uint8Array | null, sampler?: object): ArrayBuffer {
        const backMaterial = { pbrMetallicRoughness: { baseColorFactor: [0, 0, 1, 1] } }
        const parts = [bytesOf(sideways), bytesOf(uvs), ...(picture ? [picture] : [])]
        const { bin, at } = pack(parts)
        const pbr = (front as { pbrMetallicRoughness?: object }).pbrMetallicRoughness ?? {}
        return glbOf({
            asset: { version: "2.0" },
            extensionsUsed: ["KHR_materials_unlit"],
            buffers: [{ byteLength: bin.length }],
            bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: at[i], byteLength: p.length })),
            accessors: [
                { bufferView: 0, componentType: 5126, count: 6, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] },
                { bufferView: 1, componentType: 5126, count: 6, type: "VEC2" },
            ],
            ...(picture ? { images: [{ bufferView: 2, mimeType: "image/png" }], textures: [{ source: 0, ...(sampler ? { sampler: 0 } : {}) }], ...(sampler ? { samplers: [sampler] } : {}) } : {}),
            materials: [
                { ...front, pbrMetallicRoughness: { ...(picture ? { baseColorTexture: { index: 0 } } : {}), ...pbr } },
                backMaterial,
            ],
            meshes: [
                { name: "front", primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] },
                { name: "back", primitives: [{ attributes: { POSITION: 0 }, material: 1 }] },
            ],
            nodes: [{ mesh: 0 }, { mesh: 1, translation: [0, 0, -1], scale: [1.5, 1.5, 1] }],
            scenes: [{ nodes: [0, 1] }],
        }, bin)
    }

    function pixels(file: ArrayBuffer, cam: typeof camera = camera) {
        const { id, facts } = importOf(file)
        expect(facts?.sources).toBe(2)
        const r = magerie.scene!.render(id, { width: 32, height: 32, supersample: 1, camera: cam })!
        textures.push(r.textureId)
        const t = readTexture(r.textureId)
        return { id, left: t.at(12, 16), right: t.at(20, 16), middle: t.at(16, 16) }
    }

    test("MASK: a texel under the cutoff shows what stands behind it; one over it draws solid", () => {
        const { id, left, right } = pixels(pair({ alphaMode: "MASK", alphaCutoff: 0.5 }, cutout))
        expect(magerie.scene!.sources(id)![0].looks[0].mode).toBe("alphaTest")
        // The blue quad behind, through the cut-away half.
        expect(left.b).toBeGreaterThan(100)
        expect(left.r).toBeLessThan(40)
        expect(right.r).toBeGreaterThan(100)
        expect(right.b).toBeLessThan(40)
    })

    test("BLEND: a half-alpha picture mixes over the piece behind it, drawn after it whatever the file's order", () => {
        const { middle } = pixels(pair({ alphaMode: "BLEND" }, halfRed))
        expect(middle.r).toBeGreaterThan(60)
        expect(middle.b).toBeGreaterThan(60)
        // Red over blue: no green (the plain grey surface would bring some).
        expect(middle.g).toBeLessThan(30)
        expect(middle.a).toBe(255)
    })

    test("OPAQUE (the default) ignores the picture's alpha: nothing behind shows", () => {
        // A see-through texel draws the plain surface (a premultiplied
        // picture keeps no colour under alpha 0), never the blue behind.
        const { left } = pixels(pair({}, cutout))
        expect(left.a).toBe(255)
        expect(Math.abs(left.b - left.r)).toBeLessThan(30)
    })

    test("doubleSided: a one-sided quad is culled from behind, a two-sided one drawn", () => {
        const behind = { ...camera, yaw: 180 }
        const lonely = (sided: boolean) => {
            const parts = [bytesOf(sideways)]
            const { bin, at } = pack(parts)
            const file = glbOf({
                asset: { version: "2.0" },
                buffers: [{ byteLength: bin.length }],
                bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: at[i], byteLength: p.length })),
                accessors: [{ bufferView: 0, componentType: 5126, count: 6, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] }],
                materials: [{ doubleSided: sided }],
                meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
                nodes: [{ mesh: 0 }],
                scenes: [{ nodes: [0] }],
            }, bin)
            const { id } = importOf(file)
            const r = magerie.scene!.render(id, { width: 32, height: 32, supersample: 1, camera: behind })!
            textures.push(r.textureId)
            return readTexture(r.textureId).at(16, 16).a
        }
        expect(lonely(false)).toBe(0)
        expect(lonely(true)).toBe(255)
    })

    test("baseColorFactor: linear, drawn encoded (an unlit 0.214 grey reads as 128)", () => {
        const grey = 0.214
        const { middle, id } = pixels(pair({ pbrMetallicRoughness: { baseColorFactor: [grey, grey, grey, 1] }, extensions: { KHR_materials_unlit: {} } }, null))
        const look = magerie.scene!.sources(id)![0].looks[0]
        expect(look.unlit).toBe(true)
        expect(look.color[0]).toBeCloseTo(grey, 3)
        expect(Math.abs(middle.r - 128)).toBeLessThanOrEqual(2)
        expect(Math.abs(middle.g - 128)).toBeLessThanOrEqual(2)
    })

    /** An encoded channel's value after light is added to it: decoded, summed, encoded. */
    const plus = (value: number, light: number): number => {
        const c = value / 255
        const sum = Math.min(1, (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)) + light)
        return 255 * (sum <= 0.0031308 ? sum * 12.92 : 1.055 * Math.pow(sum, 1 / 2.4) - 0.055)
    }
    const near = (got: number, want: number, by = 4) => expect(Math.abs(got - want)).toBeLessThanOrEqual(by)

    test("a material that is only a glow (a flame) draws its emissive picture, never black", () => {
        const flame = rgbaPngOf(16, 4, x => (x < 8 ? [255, 160, 0, 255] : [255, 0, 0, 255]))
        const { left, right, id } = pixels(pair({
            pbrMetallicRoughness: { baseColorTexture: undefined, baseColorFactor: [0, 0, 0, 1] },
            emissiveTexture: { index: 0 }, emissiveFactor: [1, 1, 1],
        } as object, flame))
        const source = magerie.scene!.sources(id)![0]
        expect(source.looks[0].glow).toEqual([1, 1, 1])
        expect(source.looks[0].glowPicture).toBe(0)
        expect(source.pictures[0] ?? -1).toBe(-1)
        near(left.r, 255)
        near(left.g, 160)
        near(left.b, 0)
        near(right.r, 255)
        near(right.g, 0)
    })

    test("a glow with no picture is added to the surface as light", () => {
        const unlit = { extensions: { KHR_materials_unlit: {} } }
        const grey = { pbrMetallicRoughness: { baseColorFactor: [0.05, 0.05, 0.05, 1] }, ...unlit }
        const dark = pixels(pair(grey, null)).middle
        const lit = pixels(pair({ ...grey, emissiveFactor: [0.4, 0, 0] }, null)).middle
        near(lit.r, plus(dark.r, 0.4))
        near(lit.g, dark.g)
        const strong = pixels(pair({ ...grey, emissiveFactor: [0.1, 0, 0], extensions: { ...unlit.extensions, KHR_materials_emissive_strength: { emissiveStrength: 4 } } }, null)).middle
        near(strong.r, lit.r)
    })

    test("a glow picture by the base picture's UVs lights only where it is painted", () => {
        // One picture as base and glow: its red half gains red, its black half nothing.
        const half = rgbaPngOf(16, 4, x => (x < 8 ? [128, 0, 0, 255] : [0, 0, 0, 255]))
        const base = { extensions: { KHR_materials_unlit: {} } }
        const dark = pixels(pair(base, half))
        const lit = pixels(pair({ ...base, emissiveTexture: { index: 0 }, emissiveFactor: [1, 1, 1] }, half))
        near(lit.left.r, plus(dark.left.r, 0.2159))
        near(lit.right.r, dark.right.r)
        expect(lit.left.r).toBeGreaterThan(dark.left.r + 30)
    })

    test("a glow picture by UVs of its own is a layer over the faces, not counted in the triangles", () => {
        // The base reads the UVs as they are, the glow turned half round in x.
        const half = rgbaPngOf(16, 4, x => (x < 8 ? [128, 0, 0, 255] : [0, 0, 0, 255]))
        const file = pair({
            extensions: { KHR_materials_unlit: {} }, emissiveFactor: [1, 1, 1],
            emissiveTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.5, 0] } } },
        }, half)
        const { left, right, id } = pixels(file)
        const source = magerie.scene!.sources(id)![0]
        expect(source.triangles).toBe(2)
        expect(source.looks).toHaveLength(2)
        expect(source.looks[1].mode).toBe("additive")
        near(left.r, 128)
        near(right.r, 0.2159 * 255)
        // Kept in the saved scene.
        const loaded = magerie.scene!.create()!
        scenes.push(loaded)
        expect(magerie.scene!.load(loaded, magerie.scene!.toBytes(id)!)).toBe(true)
        expect(magerie.scene!.sources(loaded)![0].looks[1].glow).toEqual([1, 1, 1])
    })

    test("the looks are kept in the saved scene; a sampler's wrap is read and kept", () => {
        const file = pair({ alphaMode: "MASK", alphaCutoff: 0.25, doubleSided: true }, cutout, { wrapS: 33071, wrapT: 33648 })
        const { id } = importOf(file)
        const saved = magerie.scene!.toBytes(id)!
        const again = magerie.scene!.create()!
        scenes.push(again)
        expect(magerie.scene!.load(again, saved)).toBe(true)
        const look = magerie.scene!.sources(again)![0].looks[0]
        expect(look.mode).toBe("alphaTest")
        expect(look.cutoff).toBeCloseTo(0.25, 5)
        expect(look.twoSided).toBe(true)
        expect(look.wrap).toEqual(["clamp", "mirror"])
        expect(magerie.scene!.sources(id)![0].looks[0]).toEqual(look)
    })

    test("a mesh whose materials all draw alike stays one piece", () => {
        // Two primitives, two materials, the same look and no picture.
        const parts = [bytesOf(sideways)]
        const { bin, at } = pack(parts)
        const file = glbOf({
            asset: { version: "2.0" },
            buffers: [{ byteLength: bin.length }],
            bufferViews: parts.map((p, i) => ({ buffer: 0, byteOffset: at[i], byteLength: p.length })),
            accessors: [{ bufferView: 0, componentType: 5126, count: 6, type: "VEC3", min: [-1, -1, 0], max: [1, 1, 0] }],
            materials: [{ name: "a" }, { name: "b" }, { name: "c", alphaMode: "BLEND" }],
            meshes: [
                { primitives: [{ attributes: { POSITION: 0 }, material: 0 }, { attributes: { POSITION: 0 }, material: 1 }] },
                { primitives: [{ attributes: { POSITION: 0 }, material: 0 }, { attributes: { POSITION: 0 }, material: 2 }] },
            ],
            nodes: [{ mesh: 0 }, { mesh: 1, translation: [3, 0, 0] }],
            scenes: [{ nodes: [0, 1] }],
        }, bin)
        const { id } = importOf(file)
        const rows = magerie.scene!.sources(id)!
        expect(rows[0].looks.length).toBe(0)
        expect(rows[1].looks.map(l => l.mode)).toEqual(["opaque", "alphaBlend"])
        const r = magerie.scene!.render(id, { width: 32, height: 32, supersample: 1 })!
        textures.push(r.textureId)
        expect(r.stats.draws).toBe(3)
    })
})
