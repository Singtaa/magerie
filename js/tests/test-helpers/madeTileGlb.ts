// The made tile as a .glb file (docs/design/3d-scene-node.md, 14 question
// 14: the real tile is private and never a fixture). Two shapes, from the
// counts a real tile's manifest gives and nothing else of it:
//
//   light: the ground grid (65,522 triangles), 86 trees of eight models,
//          13 pictures: about 74 k triangles placed.
//   full:  the light tile plus 8 buildings of about 115 k triangles each,
//          1,225 props of 62 models, 16 rocks and 1,290 clutter: about
//          1.05 M triangles placed, 78 models, 297 pictures.
//   matched: the full tile in the real one's shape where it costs (the
//          counts its manifest and a count script give): a terrain of about
//          877 k triangles in 2,284 primitives on 165 materials (one source
//          of 165 slots), 395 materials on the 297 pictures (65 MASK at
//          0.5, 6 BLEND, 67 double-sided), every placement a matrix, the
//          buildings plainer so the held triangles are about 1 M as there.
//
// Placements are plain nodes under a folder a kind (Trees, Props, ...),
// each node naming a shared mesh, or with `instanced` one node a model
// carrying EXT_mesh_gpu_instancing. Pictures are small seeded PNGs (stored,
// not compressed), so the file is near the real one's size at `pictureSize`
// 128. Seeded: the same options always write the same bytes.

import { TILE_SIZE, TREE_MODELS, groundBuild, groundHeight, treeBuild } from "./madeTile"

type BuildOp = { op: "build"; verts: Array<[number, number, number]>; faces: number[][] }

export interface MadeTileOptions {
    full?: boolean
    instanced?: boolean
    /** A picture's side in pixels (default 128); 0 writes no pictures. */
    pictureSize?: number
    /** The ground's and each building's faces in this many primitives, each
     *  on its own material (default 1): a terrain in layers, a building of
     *  many surfaces, as converted scenes are. */
    primitivesPerMesh?: number
    /** The full tile in the real one's shape (above); implies full. */
    matched?: boolean
    seed?: number
}

/** models, sourceTriangles and usedPictures count what some node places
 *  (an import keeps only those); pictures, what the file holds. */
export interface MadeTileFacts {
    bytes: ArrayBuffer
    models: number
    pictures: number
    usedPictures: number
    placements: number
    placedTriangles: number
    sourceTriangles: number
}

interface GlbMesh { name: string; build: BuildOp; uv: (x: number, y: number, z: number) => [number, number]; material: number; materials?: number[] }
interface GlbNode { name: string; mesh?: number; children?: number[]; t?: number[]; r?: number[]; s?: number[]; matrix?: number[]; instances?: Float32Array }

function mulberry32(seed: number): () => number {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6D2B79F5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}

const CRC_TABLE = (() => {
    const t = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
        let c = n
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
        t[n] = c >>> 0
    }
    return t
})()

function crc32(bytes: Uint8Array, start: number, end: number): number {
    let c = 0xFFFFFFFF
    for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8)
    return (c ^ 0xFFFFFFFF) >>> 0
}

/** An opaque RGB PNG of a seeded two-tone pattern, zlib "stored" blocks. */
export function madePng(size: number, seed: number): Uint8Array {
    const rand = mulberry32(seed)
    const base = [40 + rand() * 120, 60 + rand() * 120, 30 + rand() * 100]
    const rowBytes = 1 + size * 3
    const raw = new Uint8Array(rowBytes * size)
    for (let y = 0; y < size; y++) {
        raw[y * rowBytes] = 0
        for (let x = 0; x < size; x++) {
            const v = ((x >> 3) + (y >> 3)) & 1 ? 1.15 : 0.85
            for (let k = 0; k < 3; k++) raw[y * rowBytes + 1 + x * 3 + k] = Math.max(0, Math.min(255, Math.round(base[k] * v)))
        }
    }
    return rgbPng(size, size, raw)
}

/** An opaque RGB PNG of `pixel(x, y)`: a test's exact colours. */
export function pngOf(width: number, height: number, pixel: (x: number, y: number) => [number, number, number]): Uint8Array {
    const rowBytes = 1 + width * 3
    const raw = new Uint8Array(rowBytes * height)
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * rowBytes + 1 + x * 3)
    return rgbPng(width, height, raw)
}

/** pngOf with straight alpha: an RGBA PNG. */
export function rgbaPngOf(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Uint8Array {
    const rowBytes = 1 + width * 4
    const raw = new Uint8Array(rowBytes * height)
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) raw.set(pixel(x, y), y * rowBytes + 1 + x * 4)
    return rgbPng(width, height, raw, 6)
}

/** RGB (colour type 2) or RGBA (6) rows, each led by its filter byte (0), as
 *  a PNG: zlib "stored" blocks. */
function rgbPng(width: number, height: number, raw: Uint8Array, colourType = 2): Uint8Array {
    // zlib: header, stored blocks of at most 65535, adler32.
    const blocks = Math.max(1, Math.ceil(raw.length / 65535))
    const z = new Uint8Array(2 + raw.length + blocks * 5 + 4)
    z[0] = 0x78
    z[1] = 0x01
    let at = 2
    for (let b = 0; b < blocks; b++) {
        const from = b * 65535, len = Math.min(65535, raw.length - from)
        z[at++] = b === blocks - 1 ? 1 : 0
        z[at++] = len & 0xFF
        z[at++] = len >> 8
        z[at++] = ~len & 0xFF
        z[at++] = (~len >> 8) & 0xFF
        z.set(raw.subarray(from, from + len), at)
        at += len
    }
    let s1 = 1, s2 = 0
    for (let i = 0; i < raw.length; i++) {
        s1 = (s1 + raw[i]) % 65521
        s2 = (s2 + s1) % 65521
    }
    const adler = ((s2 << 16) | s1) >>> 0
    z[at++] = adler >>> 24
    z[at++] = (adler >>> 16) & 0xFF
    z[at++] = (adler >>> 8) & 0xFF
    z[at++] = adler & 0xFF
    const chunks: Array<[string, Uint8Array]> = []
    const ihdr = new Uint8Array(13)
    const dv = new DataView(ihdr.buffer)
    dv.setUint32(0, width)
    dv.setUint32(4, height)
    ihdr[8] = 8
    ihdr[9] = colourType
    chunks.push(["IHDR", ihdr], ["IDAT", z], ["IEND", new Uint8Array(0)])
    const total = 8 + chunks.reduce((n, [, d]) => n + 12 + d.length, 0)
    const out = new Uint8Array(total)
    out.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A], 0)
    const ov = new DataView(out.buffer)
    let o = 8
    for (const [type, data] of chunks) {
        ov.setUint32(o, data.length)
        for (let k = 0; k < 4; k++) out[o + 4 + k] = type.charCodeAt(k)
        out.set(data, o + 8)
        ov.setUint32(o + 8 + data.length, crc32(out, o + 4, o + 8 + data.length))
        o += 12 + data.length
    }
    return out
}

/** A box w x h x d on its origin, each side an n x n grid: 12 n^2 triangles. */
function buildingBuild(w: number, h: number, d: number, n: number): BuildOp {
    const verts: Array<[number, number, number]> = []
    const faces: number[][] = []
    // Each side: origin, u axis, v axis (u x v points out).
    const sides: Array<[number[], number[], number[]]> = [
        [[-w / 2, 0, d / 2], [w, 0, 0], [0, h, 0]],
        [[w / 2, 0, -d / 2], [-w, 0, 0], [0, h, 0]],
        [[w / 2, 0, d / 2], [0, 0, -d], [0, h, 0]],
        [[-w / 2, 0, -d / 2], [0, 0, d], [0, h, 0]],
        [[-w / 2, h, d / 2], [w, 0, 0], [0, 0, -d]],
        [[-w / 2, 0, -d / 2], [w, 0, 0], [0, 0, d]],
    ]
    for (const [o, u, v] of sides) {
        const first = verts.length
        for (let j = 0; j <= n; j++) {
            for (let i = 0; i <= n; i++) {
                verts.push([o[0] + u[0] * i / n + v[0] * j / n, o[1] + u[1] * i / n + v[1] * j / n, o[2] + u[2] * i / n + v[2] * j / n])
            }
        }
        for (let j = 0; j < n; j++) {
            for (let i = 0; i < n; i++) {
                const a = first + j * (n + 1) + i
                faces.push([a, a + 1, a + n + 2, a + n + 1])
            }
        }
    }
    return { op: "build", verts, faces }
}

/** Two crossed quads standing on the origin: 4 triangles. */
function clutterBuild(size: number): BuildOp {
    const r = size / 2
    return {
        op: "build",
        verts: [[-r, 0, 0], [r, 0, 0], [r, size, 0], [-r, size, 0], [0, 0, -r], [0, 0, r], [0, size, r], [0, size, -r]],
        faces: [[0, 1, 2, 3], [4, 5, 6, 7]],
    }
}

function triangleCount(b: BuildOp): number {
    let n = 0
    for (const f of b.faces) n += f.length - 2
    return n
}

/** The .glb bytes of a list of meshes and nodes (one buffer, triangles as
 *  fans of each face, UVs by the mesh's function). */
export function writeGlb(meshes: GlbMesh[], nodes: GlbNode[], roots: number[], pictures: Uint8Array[], materials?: object[]): ArrayBuffer {
    const chunks: Uint8Array[] = []
    let binLength = 0
    const bufferViews: object[] = []
    const accessors: object[] = []
    const push = (bytes: Uint8Array): number => {
        const pad = (4 - (binLength % 4)) % 4
        if (pad) {
            chunks.push(new Uint8Array(pad))
            binLength += pad
        }
        bufferViews.push({ buffer: 0, byteOffset: binLength, byteLength: bytes.length })
        chunks.push(bytes)
        binLength += bytes.length
        return bufferViews.length - 1
    }
    const accessor = (data: Float32Array | Uint32Array, type: string, count: number, minMax?: [number[], number[]]): number => {
        const view = push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
        const a: Record<string, unknown> = { bufferView: view, componentType: data instanceof Float32Array ? 5126 : 5125, count, type }
        if (minMax) {
            a.min = minMax[0]
            a.max = minMax[1]
        }
        accessors.push(a)
        return accessors.length - 1
    }
    const gltfMeshes = meshes.map(m => {
        const pos = new Float32Array(m.build.verts.length * 3)
        const uv = new Float32Array(m.build.verts.length * 2)
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
        m.build.verts.forEach(([x, y, z], i) => {
            pos.set([x, y, z], i * 3)
            uv.set(m.uv(x, y, z), i * 2)
            const p = [x, y, z]
            for (let k = 0; k < 3; k++) {
                lo[k] = Math.min(lo[k], p[k])
                hi[k] = Math.max(hi[k], p[k])
            }
        })
        const attributes: Record<string, number> = { POSITION: accessor(pos, "VEC3", m.build.verts.length, [lo, hi]) }
        attributes.TEXCOORD_0 = accessor(uv, "VEC2", m.build.verts.length)
        // One primitive a material, the faces in equal runs, sharing the attributes.
        const groups = m.materials?.length ? m.materials : [m.material]
        const faces = m.build.faces
        const primitives = groups.map((material, g) => {
            const from = Math.floor(faces.length * g / groups.length), to = Math.floor(faces.length * (g + 1) / groups.length)
            const run = faces.slice(from, to)
            const idx = new Uint32Array(run.reduce((n, f) => n + f.length - 2, 0) * 3)
            let at = 0
            for (const f of run) {
                for (let k = 1; k + 1 < f.length; k++) {
                    idx[at++] = f[0]
                    idx[at++] = f[k]
                    idx[at++] = f[k + 1]
                }
            }
            const primitive: Record<string, unknown> = { attributes, indices: accessor(idx, "SCALAR", idx.length) }
            if (material >= 0) primitive.material = material
            return primitive
        })
        return { name: m.name, primitives }
    })
    const images = pictures.map(p => ({ bufferView: push(p), mimeType: "image/png" }))
    const gltfNodes = nodes.map(n => {
        const out: Record<string, unknown> = { name: n.name }
        if (n.mesh !== undefined) out.mesh = n.mesh
        if (n.children?.length) out.children = n.children
        if (n.t) out.translation = n.t
        if (n.r) out.rotation = n.r
        if (n.s) out.scale = n.s
        if (n.matrix) out.matrix = n.matrix
        if (n.instances) {
            const count = n.instances.length / 10
            const t = new Float32Array(count * 3), r = new Float32Array(count * 4), s = new Float32Array(count * 3)
            for (let i = 0; i < count; i++) {
                t.set(n.instances.subarray(i * 10, i * 10 + 3), i * 3)
                r.set(n.instances.subarray(i * 10 + 3, i * 10 + 7), i * 4)
                s.set(n.instances.subarray(i * 10 + 7, i * 10 + 10), i * 3)
            }
            out.extensions = {
                EXT_mesh_gpu_instancing: {
                    attributes: { TRANSLATION: accessor(t, "VEC3", count), ROTATION: accessor(r, "VEC4", count), SCALE: accessor(s, "VEC3", count) },
                },
            }
        }
        return out
    })
    const json: Record<string, unknown> = {
        asset: { version: "2.0", generator: "Magerie made tile" },
        scene: 0,
        scenes: [{ nodes: roots }],
        nodes: gltfNodes,
        meshes: gltfMeshes,
        accessors,
        bufferViews,
        buffers: [{ byteLength: binLength }],
    }
    if (pictures.length) {
        json.images = images
        json.textures = pictures.map((_, i) => ({ source: i }))
        json.materials = materials ?? pictures.map((_, i) => ({ pbrMetallicRoughness: { baseColorTexture: { index: i } } }))
    }
    if (nodes.some(n => n.instances)) {
        json.extensionsUsed = ["EXT_mesh_gpu_instancing"]
        json.extensionsRequired = ["EXT_mesh_gpu_instancing"]
    }
    const text = JSON.stringify(json)
    const jsonBytes = new Uint8Array(Math.ceil(text.length / 4) * 4).fill(0x20)
    for (let i = 0; i < text.length; i++) jsonBytes[i] = text.charCodeAt(i)
    const binPadded = Math.ceil(binLength / 4) * 4
    const total = 12 + 8 + jsonBytes.length + 8 + binPadded
    const out = new Uint8Array(total)
    const dv = new DataView(out.buffer)
    dv.setUint32(0, 0x46546C67, true)
    dv.setUint32(4, 2, true)
    dv.setUint32(8, total, true)
    dv.setUint32(12, jsonBytes.length, true)
    dv.setUint32(16, 0x4E4F534A, true)
    out.set(jsonBytes, 20)
    let at = 20 + jsonBytes.length
    dv.setUint32(at, binPadded, true)
    dv.setUint32(at + 4, 0x004E4942, true)
    at += 8
    for (const c of chunks) {
        out.set(c, at)
        at += c.length
    }
    return out.buffer
}

/** A column-major 4x4 from translation, quaternion and scale (glTF's T * R * S). */
function trsMatrix(row: number[]): number[] {
    const [tx, ty, tz, x, y, z, w, sx, sy, sz] = row
    return [
        (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
        2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
        2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
        tx, ty, tz, 1,
    ]
}

/** The made tile's .glb. */
export function madeTileGlb(options: MadeTileOptions = {}): MadeTileFacts {
    const matched = options.matched === true
    if (matched) options = { ...options, full: true }
    const rand = mulberry32(options.seed ?? 1)
    const pictureSize = options.pictureSize ?? 128
    const pictureCount = pictureSize > 0 ? (options.full ? 297 : 13) : 0
    const pictures: Uint8Array[] = []
    for (let i = 0; i < pictureCount; i++) pictures.push(madePng(pictureSize, (options.seed ?? 1) * 1000 + i))
    // Matched: 395 materials over the pictures, the first 65 MASK, the next 6
    // BLEND, 67 double-sided (the leaves and the glass of a converted place).
    const materialCount = matched && pictureCount ? 395 : pictureCount
    const material = (i: number) => (materialCount ? i % materialCount : -1)
    const materialDefs = matched && pictureCount
        ? Array.from({ length: materialCount }, (_, i) => ({
            pbrMetallicRoughness: { baseColorTexture: { index: i % pictureCount }, metallicFactor: 0, roughnessFactor: 0.9 },
            ...(i < 65 ? { alphaMode: "MASK", alphaCutoff: 0.5 } : i < 71 ? { alphaMode: "BLEND" } : {}),
            ...(i < 67 ? { doubleSided: true } : {}),
        }))
        : undefined
    const split = Math.max(1, Math.floor(options.primitivesPerMesh ?? 1))
    // A split mesh's materials: `split` of them from `first`, wrapping.
    const layers = (first: number) => (split > 1 && pictureCount ? Array.from({ length: split }, (_, k) => material(first + k)) : undefined)
    const planar = (x: number, _y: number, z: number): [number, number] => [x / TILE_SIZE + 0.5, z / TILE_SIZE + 0.5]
    const around = (x: number, y: number, z: number): [number, number] => [Math.atan2(z, x) / (2 * Math.PI) + 0.5, y / 30]

    // Matched: the terrain of 662 x 662 quads (876,488 triangles) in 2,284
    // primitives, its materials 165 of them from 230 on, cycling.
    const terrainLayers = matched && pictureCount ? Array.from({ length: 2284 }, (_, k) => material(230 + (k % 165))) : layers(0)
    const meshes: GlbMesh[] = [{ name: "Ground", build: groundBuild(matched ? 662 : undefined), uv: planar, material: material(0), materials: terrainLayers }]
    const kinds: Array<{ folder: string; models: number[]; count: number }> = []
    const trees = TREE_MODELS.map((t, i) => {
        meshes.push({ name: `Tree ${i + 1}`, build: treeBuild(t.sides, t.tiers, t.height), uv: around, material: material(1 + i) })
        return meshes.length - 1
    })
    kinds.push({ folder: "Trees", models: trees, count: 86 })
    if (options.full) {
        const buildings: number[] = []
        for (let i = 0; i < 8; i++) {
            meshes.push({ name: `Building ${i + 1}`, build: buildingBuild(14 + i * 2, 18 + i * 3, 12 + i, matched ? 16 : 98), uv: around, material: material(9 + i), materials: layers(9 + i * split) })
            buildings.push(meshes.length - 1)
        }
        const props: number[] = []
        for (let i = 0; i < 46; i++) {
            const sides = 4 + (i % 9)
            meshes.push({ name: `Prop ${i + 1}`, build: treeBuild(sides, 1, 1 + (i % 5) * 0.4), uv: around, material: material(17 + i) })
            props.push(meshes.length - 1)
        }
        const rocks: number[] = []
        for (let i = 0; i < 8; i++) {
            meshes.push({ name: `Rock ${i + 1}`, build: treeBuild(6 + i, 1, 2 + i * 0.3), uv: around, material: material(63 + i) })
            rocks.push(meshes.length - 1)
        }
        const clutter: number[] = []
        for (let i = 0; i < 8; i++) {
            meshes.push({ name: `Clutter ${i + 1}`, build: clutterBuild(0.6 + i * 0.1), uv: around, material: material(71 + i) })
            clutter.push(meshes.length - 1)
        }
        kinds.push({ folder: "Buildings", models: buildings, count: 8 }, { folder: "Props", models: props, count: 1225 },
            { folder: "Rocks", models: rocks, count: 16 }, { folder: "Clutter", models: clutter, count: 1290 })
    }

    const nodes: GlbNode[] = [{ name: "Tile", children: [] }, { name: "Ground", mesh: 0 }]
    nodes[0].children!.push(1)
    let placements = 1
    let placedTriangles = triangleCount(meshes[0].build)
    for (const kind of kinds) {
        const folder = nodes.length
        nodes.push({ name: kind.folder, children: [] })
        nodes[0].children!.push(folder)
        const byModel = new Map<number, number[]>()
        for (let i = 0; i < kind.count; i++) {
            const m = kind.models[kind.folder === "Buildings" ? i % kind.models.length : Math.floor(rand() * kind.models.length)]
            const x = (rand() - 0.5) * TILE_SIZE * 0.9, z = (rand() - 0.5) * TILE_SIZE * 0.9
            const yaw = rand() * 2 * Math.PI, s = 0.8 + rand() * 0.45
            const row = [x, groundHeight(x, z), z, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2), s, s, s]
            if (!byModel.has(m)) byModel.set(m, [])
            byModel.get(m)!.push(...row)
            placements++
            placedTriangles += triangleCount(meshes[m].build)
        }
        for (const [m, rows] of byModel) {
            if (options.instanced) {
                nodes[folder].children!.push(nodes.length)
                nodes.push({ name: meshes[m].name, mesh: m, instances: new Float32Array(rows) })
            } else {
                for (let k = 0; k < rows.length; k += 10) {
                    nodes[folder].children!.push(nodes.length)
                    const name = `${meshes[m].name}.${k / 10 + 1}`
                    if (matched) nodes.push({ name, mesh: m, matrix: trsMatrix(rows.slice(k, k + 10)) })
                    else nodes.push({ name, mesh: m, t: rows.slice(k, k + 3), r: rows.slice(k + 3, k + 7), s: rows.slice(k + 7, k + 10) })
                }
            }
        }
    }
    const used = new Set(nodes.filter(n => n.mesh !== undefined).map(n => n.mesh!))
    const sourceTriangles = [...used].reduce((n, m) => n + triangleCount(meshes[m].build), 0)
    const usedPictures = new Set([...used].flatMap(m => meshes[m].materials ?? [meshes[m].material]).filter(p => p >= 0)).size
    return { bytes: writeGlb(meshes, nodes, [0], pictures, materialDefs), models: used.size, pictures: pictureCount, usedPictures, placements, placedTriangles, sourceTriangles }
}
