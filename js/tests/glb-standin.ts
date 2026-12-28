// A stand-in for a game character .glb in many parts (built here so no
// private model is opened): metres, +Y up; ONE skin; one mesh node per
// swappable part, all skinned to it, each with extras { group, variant,
// visible_by_default }; a socket joint in the skin's list (unweighted) and
// one only in the node tree; clips at 30 fps. Two parts meet along an edge (a
// glove cuff on the arm): import welds them.

type P = [number, number, number]

export interface StandinPart {
    name: string
    group: string
    variant: string
    visible: boolean
    /** Under a mesh-less node of this name (a "Hair" over its styles), with no
     *  group extra; "Gear/Hands" nests a node in a node. */
    folder?: string
    /** Faces as quads over corners, each corner on one joint (by index in JOINTS). */
    quads: Array<{ at: [P, P, P, P]; joint: [number, number, number, number] }>
    /** Its primitive's material (an index in StandinOptions.materials). */
    material?: number
    /** Its last `quads` quads in a second primitive on `material`. */
    second?: { material: number; quads: number }
    /** More node extras, past group, variant and visible_by_default. */
    extras?: Record<string, unknown>
}

/** A glTF material for StandinOptions. `picture` is stored as its base colour image. */
export interface StandinMaterial {
    name: string
    alphaMode?: "OPAQUE" | "MASK" | "BLEND"
    alphaCutoff?: number
    doubleSided?: boolean
    unlit?: boolean
    color?: [number, number, number, number]
    picture?: Uint8Array
    /** The light it gives off: emissiveFactor (white when only a picture is
     *  given), its picture, that picture's UV set, and
     *  KHR_materials_emissive_strength. */
    glow?: { color?: [number, number, number]; picture?: Uint8Array; texCoord?: number; strength?: number }
}

export interface StandinOptions {
    materials?: StandinMaterial[]
    /** TEXCOORD_0 a corner, its x and y (so an export writes the pictures). */
    uvs?: boolean
    /** With `uvs`, a corner's TEXCOORD_0 from its place and its part (by
     *  index): the default is its x and y. */
    uv?: (at: P, part: number) => [number, number]
    /** The clip "Stand" carries the whole body this far (the root joint's
     *  place, every frame): its pose and the rest lie apart. No armature. */
    shift?: P
    /** A mesh-less node over the root joint (Blender's "Armature"). The clip
     *  "Stand" then moves the root joint too, a place key a frame. */
    armature?: { name: string; translation: P; rotation: [number, number, number, number]; scale: P }
}

/** A few bytes that read as a PNG (its signature), told apart by `tag`. */
/** A real 1x1 PNG the GPU decodes: 0 clear, 1 red. fakePng's bytes are a
 *  PNG only by their signature, so an import skips them as unreadable. */
export function realPng(which: 0 | 1): Uint8Array {
    const b64 = which === 0
        ? "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
        : "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg=="
    return new Uint8Array(magerie.crypto.base64Decode(b64)!)
}

export function fakePng(tag: number): Uint8Array {
    return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, tag, tag + 1, tag + 2, 7])
}

/** Skin joints in order; parent by index. socket_hand_R is in the skin, unweighted. */
export const STANDIN_JOINTS: Array<{ name: string; parent: number; at: P }> = [
    { name: "hips", parent: -1, at: [0, 0.9, 0] },
    { name: "spine", parent: 0, at: [0, 1.2, 0] },
    { name: "head", parent: 1, at: [0, 1.6, 0] },
    { name: "upperarm.L", parent: 1, at: [0.2, 1.4, 0] },
    { name: "hand.L", parent: 3, at: [0.6, 1.4, 0] },
    { name: "socket_hand_R", parent: 1, at: [-0.6, 1.4, 0] },
]
/** A socket only in the node tree, a child of spine, in no skin's list. */
export const STANDIN_TREE_SOCKET = "socket_back"

function box(x0: number, x1: number, y0: number, y1: number, z: number, joint: [number, number, number, number], columns = 2): StandinPart["quads"] {
    // A flat panel facing +Z split into columns: quads side by side.
    const quads: StandinPart["quads"] = []
    for (let c = 0; c < columns; c++) {
        const a = x0 + (x1 - x0) * c / columns, b = x0 + (x1 - x0) * (c + 1) / columns
        quads.push({ at: [[a, y0, z], [b, y0, z], [b, y1, z], [a, y1, z]], joint })
    }
    return quads
}

/** A heavier stand-in, as large as a full character: the parts `copies`
 *  times over (each named with its copy, set back a little), each panel
 *  `columns` quads wide. */
export function standinParts(copies: number, columns: number): StandinPart[] {
    const out: StandinPart[] = []
    for (let k = 0; k < copies; k++) {
        for (const p of STANDIN_PARTS) {
            const first = p.quads[0].at, last = p.quads[p.quads.length - 1].at
            const z = first[0][2] - k * 0.01
            out.push({ ...p, name: `${p.name}_${k}`, quads: box(first[0][0], last[1][0], first[0][1], first[2][1], z, p.quads[0].joint, columns) })
        }
    }
    return out
}

export const STANDIN_PARTS: StandinPart[] = [
    { name: "body_torso", group: "body", variant: "bare", visible: true, quads: box(-0.2, 0.2, 0.9, 1.5, 0.1, [0, 0, 1, 1]) },
    { name: "body_head", group: "body", variant: "bare", visible: true, quads: box(-0.1, 0.1, 1.5, 1.8, 0.1, [2, 2, 2, 2]) },
    // The arm and its cuff meet along x = 0.5: the cuff's left edge is the arm's right.
    { name: "arm_L", group: "body", variant: "bare", visible: true, quads: box(0.2, 0.5, 1.35, 1.45, 0.05, [3, 3, 3, 3]) },
    { name: "glove_cuff_L", group: "gloves", variant: "leather", visible: true, quads: box(0.5, 0.65, 1.35, 1.45, 0.05, [4, 4, 4, 4]) },
    { name: "cape_long", group: "back", variant: "long", visible: false, quads: box(-0.25, 0.25, 0.6, 1.5, -0.15, [1, 1, 1, 1]) },
    { name: "hair_long", group: "hair", variant: "long", visible: false, quads: box(-0.12, 0.12, 1.45, 1.85, -0.12, [2, 2, 2, 2]) },
]

export const STANDIN_CLIPS = ["Stand", "Walk"]

/** A body in panels side by side, each on its own material, "m<n>" when
 *  `materialOf` does not say; only the first `used` materials have a panel. */
export function manyMaterialGlb(count: number, materialOf?: (i: number) => StandinMaterial, used = count): ArrayBuffer {
    const parts: StandinPart[] = Array.from({ length: used }, (_, i) => ({
        name: `panel_${i + 1}`, group: "body", variant: "bare", visible: true, material: i,
        quads: box(-1 + i * 0.2, -0.85 + i * 0.2, 0.9, 1.5, 0.1, [0, 0, 1, 1], 1),
    }))
    const plain = (i: number): StandinMaterial => ({ name: `m${i + 1}`, color: [i / count, 0.5, 0.5, 1] })
    return standinGlb(parts, { uvs: true, materials: Array.from({ length: count }, (_, i) => (materialOf ?? plain)(i)) })
}

/** The middle of manyMaterialGlb's panel `i`, x and y. */
export const manyMaterialPanel = (i: number): [number, number] => [-0.925 + i * 0.2, 1.2]

/** The .glb's bytes. Each part: its quads as two triangles each (0,1,2)(0,2,3), as an exporter writes them. */
export function standinGlb(parts: StandinPart[] = STANDIN_PARTS, options: StandinOptions = {}): ArrayBuffer {
    const views: Array<{ buffer: 0; byteOffset: number; byteLength: number }> = []
    const accessors: object[] = []
    const chunks: Array<{ kind: "f"; data: number[] } | { kind: "b"; data: number[] }> = []
    const add = (kind: "f" | "b", data: number[], accessor: object) => {
        chunks.push(kind === "f" ? { kind, data } : { kind, data })
        accessors.push(accessor)
        return accessors.length - 1
    }
    const nodes: object[] = []
    const meshes: object[] = []
    const jointNode = (j: number) => parts.length + j
    parts.forEach((part, i) => {
        const split = part.second ? part.quads.length - part.second.quads : part.quads.length
        const primitive = (quads: StandinPart["quads"], material: number | undefined) => {
            const pos: number[] = [], jts: number[] = [], wts: number[] = [], uv: number[] = []
            const min: P = [Infinity, Infinity, Infinity], max: P = [-Infinity, -Infinity, -Infinity]
            for (const q of quads) {
                for (const k of [0, 1, 2, 0, 2, 3]) {
                    pos.push(...q.at[k])
                    uv.push(...(options.uv ? options.uv(q.at[k], i) : [q.at[k][0], q.at[k][1]]))
                    q.at[k].forEach((c, a) => { min[a] = Math.min(min[a], c); max[a] = Math.max(max[a], c) })
                    jts.push(q.joint[k], 0, 0, 0)
                    wts.push(1, 0, 0, 0)
                }
            }
            const count = pos.length / 3
            const POSITION = add("f", pos, { componentType: 5126, count, type: "VEC3", min, max })
            const JOINTS_0 = add("b", jts, { componentType: 5121, count, type: "VEC4" })
            const WEIGHTS_0 = add("f", wts, { componentType: 5126, count, type: "VEC4" })
            const TEXCOORD_0 = options.uvs ? add("f", uv, { componentType: 5126, count, type: "VEC2" }) : undefined
            return { attributes: { POSITION, JOINTS_0, WEIGHTS_0, ...(TEXCOORD_0 !== undefined ? { TEXCOORD_0 } : {}) }, mode: 4, ...(material !== undefined ? { material } : {}) }
        }
        const primitives = [primitive(part.quads.slice(0, split), part.material)]
        if (part.second) primitives.push(primitive(part.quads.slice(split), part.second.material))
        meshes.push({ name: part.name, primitives })
        nodes.push({ name: part.name, mesh: i, skin: 0, extras: {
            ...(part.folder ? {} : { group: part.group }), variant: part.variant, visible_by_default: part.visible, ...(part.extras ?? {}),
        } })
    })
    // Joints: translations relative to the parent; inverse binds undo the rest place.
    const binds: number[] = []
    STANDIN_JOINTS.forEach((j, i) => {
        const parentAt: P = j.parent >= 0 ? STANDIN_JOINTS[j.parent].at : [0, 0, 0]
        const children = STANDIN_JOINTS.map((c, ci) => c.parent === i ? jointNode(ci) : -1).filter(n => n >= 0)
        if (j.name === "spine") children.push(parts.length + STANDIN_JOINTS.length)
        nodes.push({ name: j.name, translation: [j.at[0] - parentAt[0], j.at[1] - parentAt[1], j.at[2] - parentAt[2]], ...(children.length ? { children } : {}) })
        binds.push(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -j.at[0], -j.at[1], -j.at[2], 1)
    })
    nodes.push({ name: STANDIN_TREE_SOCKET, translation: [0, 0.2, -0.15] })
    // The folders: a mesh-less node over the parts that name it and the
    // folders in it; the scene holds the outermost.
    const folders = [...new Set(parts.flatMap(p => p.folder ? p.folder.split("/").map((_, k, all) => all.slice(0, k + 1).join("/")) : []))]
    const base = nodes.length
    for (const f of folders) {
        const kids = [
            ...parts.flatMap((p, i) => p.folder === f ? [i] : []),
            ...folders.flatMap((g, k) => g.slice(0, g.lastIndexOf("/")) === f && g.includes("/") ? [base + k] : []),
        ]
        nodes.push({ name: f.slice(f.lastIndexOf("/") + 1), children: kids })
    }
    const folderNodes = folders.flatMap((f, k) => f.includes("/") ? [] : [base + k])
    let rootNode = jointNode(0)
    if (options.armature) {
        const a = options.armature
        nodes.push({ name: a.name, translation: a.translation, rotation: a.rotation, scale: a.scale, children: [jointNode(0)] })
        rootNode = nodes.length - 1
    }
    const bindAccessor = add("f", binds, { componentType: 5126, count: STANDIN_JOINTS.length, type: "MAT4" })
    // Clips at 30 a second: the spine turns a little about Y over 10 frames.
    const animations = STANDIN_CLIPS.map((name, c) => {
        const frames = 10
        const times = Array.from({ length: frames }, (_, f) => f / 30)
        const turns: number[] = []
        for (let f = 0; f < frames; f++) {
            const a = (c + 1) * 0.05 * f / (frames - 1)
            turns.push(0, Math.sin(a / 2), 0, Math.cos(a / 2))
        }
        const input = add("f", times, { componentType: 5126, count: frames, type: "SCALAR", min: [0], max: [times[frames - 1]] })
        const output = add("f", turns, { componentType: 5126, count: frames, type: "VEC4" })
        const channels: object[] = [{ sampler: 0, target: { node: jointNode(1), path: "rotation" } }]
        const samplers: object[] = [{ input, output, interpolation: "LINEAR" }]
        if (options.armature && c === 0) {
            // The root joint rises 1 cm a frame and turns a little about Z, in the armature's space.
            const places: number[] = [], rootTurns: number[] = []
            for (let f = 0; f < frames; f++) {
                places.push(0, 0.9 + 0.01 * f, 0)
                rootTurns.push(0, 0, Math.sin(0.02 * f), Math.cos(0.02 * f))
            }
            samplers.push({ input, output: add("f", places, { componentType: 5126, count: frames, type: "VEC3" }), interpolation: "LINEAR" })
            channels.push({ sampler: 1, target: { node: jointNode(0), path: "translation" } })
            samplers.push({ input, output: add("f", rootTurns, { componentType: 5126, count: frames, type: "VEC4" }), interpolation: "LINEAR" })
            channels.push({ sampler: 2, target: { node: jointNode(0), path: "rotation" } })
        }
        if (options.shift && !options.armature && c === 0) {
            const root = STANDIN_JOINTS[0].at, d = options.shift
            const places: number[] = []
            for (let f = 0; f < frames; f++) places.push(root[0] + d[0], root[1] + d[1], root[2] + d[2])
            samplers.push({ input, output: add("f", places, { componentType: 5126, count: frames, type: "VEC3" }), interpolation: "LINEAR" })
            channels.push({ sampler: samplers.length - 1, target: { node: jointNode(0), path: "translation" } })
        }
        return { name, channels, samplers }
    })
    // The pictures, after every accessor's chunk: a view each, no accessor.
    const images: object[] = [], textures: object[] = []
    const materials = (options.materials ?? []).map(m => {
        const stored = (picture: Uint8Array | undefined): number | undefined => {
            if (!picture) return undefined
            chunks.push({ kind: "b", data: [...picture] })
            images.push({ bufferView: chunks.length - 1, mimeType: "image/png" })
            textures.push({ source: images.length - 1 })
            return textures.length - 1
        }
        const texture = stored(m.picture)
        const glowTexture = stored(m.glow?.picture)
        const extensions = {
            ...(m.unlit ? { KHR_materials_unlit: {} } : {}),
            ...(m.glow?.strength !== undefined ? { KHR_materials_emissive_strength: { emissiveStrength: m.glow.strength } } : {}),
        }
        return {
            name: m.name,
            pbrMetallicRoughness: { ...(m.color ? { baseColorFactor: m.color } : {}), ...(texture !== undefined ? { baseColorTexture: { index: texture } } : {}) },
            ...(m.alphaMode ? { alphaMode: m.alphaMode } : {}), ...(m.alphaCutoff !== undefined ? { alphaCutoff: m.alphaCutoff } : {}),
            ...(m.doubleSided ? { doubleSided: true } : {}), ...(Object.keys(extensions).length ? { extensions } : {}),
            ...(m.glow ? { emissiveFactor: m.glow.color ?? [1, 1, 1] } : {}),
            ...(glowTexture !== undefined ? { emissiveTexture: { index: glowTexture, ...(m.glow!.texCoord ? { texCoord: m.glow!.texCoord } : {}) } } : {}),
        }
    })
    // Lay the chunks out, 4-byte aligned.
    let length = 0
    const offsets: number[] = []
    for (const ch of chunks) {
        offsets.push(length)
        length += ch.kind === "f" ? ch.data.length * 4 : Math.ceil(ch.data.length / 4) * 4
    }
    const bin = new Uint8Array(length)
    const dv = new DataView(bin.buffer)
    chunks.forEach((ch, i) => {
        if (ch.kind === "f") ch.data.forEach((v, k) => dv.setFloat32(offsets[i] + k * 4, v, true))
        else ch.data.forEach((v, k) => { bin[offsets[i] + k] = v })
        views.push({ buffer: 0, byteOffset: offsets[i], byteLength: ch.kind === "f" ? ch.data.length * 4 : ch.data.length })
    })
    accessors.forEach((a, i) => { (a as { bufferView: number }).bufferView = i })
    const gltf = {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [...parts.flatMap((p, i) => p.folder ? [] : [i]), ...folderNodes, rootNode] }],
        nodes,
        meshes,
        ...(materials.length ? { materials } : {}),
        ...(images.length ? { images, textures } : {}),
        skins: [{ joints: STANDIN_JOINTS.map((_, j) => jointNode(j)), inverseBindMatrices: bindAccessor }],
        animations,
        buffers: [{ byteLength: bin.length }],
        bufferViews: views,
        accessors,
    }
    let text = JSON.stringify(gltf)
    while (text.length % 4 !== 0) text += " "
    const out = new Uint8Array(12 + 8 + text.length + 8 + bin.length)
    const o = new DataView(out.buffer)
    o.setUint32(0, 0x46546c67, true)
    o.setUint32(4, 2, true)
    o.setUint32(8, out.length, true)
    o.setUint32(12, text.length, true)
    o.setUint32(16, 0x4e4f534a, true)
    for (let i = 0; i < text.length; i++) out[20 + i] = text.charCodeAt(i)
    o.setUint32(20 + text.length, bin.length, true)
    o.setUint32(24 + text.length, 0x004e4942, true)
    out.set(bin, 28 + text.length)
    return out.buffer
}
