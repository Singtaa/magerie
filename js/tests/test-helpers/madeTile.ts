// A made world tile for the scene view's tests and bench
// (docs/design/3d-scene-node.md, 7.2): the shape of a real streamed tile
// with none of its content. A ground grid of about 65 k triangles over a
// 488 m square with gentle hills, eight tree models of 60 to 160 triangles
// (a prism trunk under stacked cones), and placements in groves: each a
// model at the ground's height, turned about Y, scaled 0.8 to 1.25. Seeded,
// so the same count always makes the same tile.

export const TILE_SIZE = 488
const GROUND_QUADS = 181   // per side: 2 x 181 x 181 = 65,522 triangles

/** The eight models: (sides, tiers) give 2 n + t (2 n - 2) triangles. */
export const TREE_MODELS: ReadonlyArray<{ sides: number; tiers: number; height: number }> = [
    { sides: 9, tiers: 3, height: 9 },
    { sides: 10, tiers: 3, height: 11 },
    { sides: 11, tiers: 3, height: 13 },
    { sides: 12, tiers: 3, height: 15 },
    { sides: 12, tiers: 4, height: 18 },
    { sides: 14, tiers: 4, height: 21 },
    { sides: 15, tiers: 4, height: 24 },
    { sides: 16, tiers: 4, height: 28 },
]

export function treeTriangles(sides: number, tiers: number): number {
    return 2 * sides + tiers * (2 * sides - 2)
}

/** Ground height at (x, z), metres. */
export function groundHeight(x: number, z: number): number {
    return 6 * Math.sin(x * 0.013) * Math.cos(z * 0.011) + 2.5 * Math.sin((x + z) * 0.031)
}

type BuildOp = { op: "build"; verts: Array<[number, number, number]>; faces: number[][] }

export function groundBuild(quads = GROUND_QUADS): BuildOp {
    const n = quads
    const verts: Array<[number, number, number]> = []
    for (let j = 0; j <= n; j++) {
        for (let i = 0; i <= n; i++) {
            const x = -TILE_SIZE / 2 + TILE_SIZE * i / n
            const z = -TILE_SIZE / 2 + TILE_SIZE * j / n
            verts.push([x, groundHeight(x, z), z])
        }
    }
    const faces: number[][] = []
    for (let j = 0; j < n; j++) {
        for (let i = 0; i < n; i++) {
            const a = j * (n + 1) + i
            // Counter-clockwise seen from above (+Y), so the top faces up.
            faces.push([a, a + n + 1, a + n + 2, a + 1])
        }
    }
    return { op: "build", verts, faces }
}

/** A tree standing on its origin: a prism trunk (no caps) and `tiers`
 *  cones, each with its base. Faces wind counter-clockwise seen from out. */
export function treeBuild(sides: number, tiers: number, height: number): BuildOp {
    const verts: Array<[number, number, number]> = []
    const faces: number[][] = []
    const ring = (y: number, r: number) => {
        const first = verts.length
        for (let k = 0; k < sides; k++) {
            const a = 2 * Math.PI * k / sides
            verts.push([r * Math.cos(a), y, -r * Math.sin(a)])
        }
        return first
    }
    const trunkTop = height * 0.3, trunkR = height * 0.035
    const lo = ring(0, trunkR), hi = ring(trunkTop, trunkR)
    for (let k = 0; k < sides; k++) {
        const k1 = (k + 1) % sides
        faces.push([lo + k, lo + k1, hi + k1, hi + k])
    }
    for (let t = 0; t < tiers; t++) {
        const y0 = trunkTop * (0.8 + t * 0.9 / tiers) + (height - trunkTop) * t / (tiers + 1)
        const r = height * 0.28 * (1 - t / (tiers + 0.6))
        const base = ring(y0, r)
        const apex = verts.length
        verts.push([0, Math.min(height, y0 + (height - trunkTop) * 1.6 / (tiers + 1)), 0])
        for (let k = 0; k < sides; k++) faces.push([base + k, base + (k + 1) % sides, apex])
        // The base, facing down.
        const under: number[] = []
        for (let k = sides - 1; k >= 0; k--) under.push(base + k)
        faces.push(under)
    }
    return { op: "build", verts, faces }
}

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

/** `count` tree placements in groves over the tile, 11 floats each (source
 *  index, t, q, s) for magerie.sceneView.place; tree models are sources
 *  `firstSource` to `firstSource + 7`. About 30 trees a grove. */
export function grovePlacements(count: number, firstSource = 1, seed = 1): Float32Array {
    const rand = mulberry32(seed)
    const rows = new Float32Array(count * 11)
    let made = 0
    while (made < count) {
        const cx = (rand() - 0.5) * TILE_SIZE * 0.9
        const cz = (rand() - 0.5) * TILE_SIZE * 0.9
        const radius = 15 + rand() * 30
        const trees = Math.min(count - made, 15 + Math.floor(rand() * 30))
        const model = Math.floor(rand() * TREE_MODELS.length)
        for (let i = 0; i < trees; i++) {
            const a = rand() * 2 * Math.PI, d = Math.sqrt(rand()) * radius
            const x = Math.max(-TILE_SIZE / 2, Math.min(TILE_SIZE / 2, cx + d * Math.cos(a)))
            const z = Math.max(-TILE_SIZE / 2, Math.min(TILE_SIZE / 2, cz + d * Math.sin(a)))
            // Mostly the grove's model, some of a neighbour's.
            const m = rand() < 0.75 ? model : Math.floor(rand() * TREE_MODELS.length)
            const yaw = rand() * 2 * Math.PI, s = 0.8 + rand() * 0.45
            rows.set([firstSource + m, x, groundHeight(x, z), z, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2), s, s, s], made * 11)
            made++
        }
    }
    return rows
}

/** Every placement's model matrix applied to its tree's vertices: the
 *  same tile as one mesh, for the path that draws one (magerie.mesh.render). */
export function flattenedBuild(rows: Float32Array, firstSource = 1): BuildOp {
    const ground = groundBuild()
    const trees = TREE_MODELS.map(t => treeBuild(t.sides, t.tiers, t.height))
    const verts = ground.verts.slice()
    const faces = ground.faces.slice()
    for (let p = 0; p < rows.length / 11; p++) {
        const r = rows.subarray(p * 11, p * 11 + 11)
        const tree = trees[r[0] - firstSource]
        const [qx, qy, qz, qw] = [r[4], r[5], r[6], r[7]]
        const m = [
            1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw),
            2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw),
            2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy),
        ]
        const at = verts.length
        for (const [x, y, z] of tree.verts) {
            const sx = x * r[8], sy = y * r[9], sz = z * r[10]
            verts.push([m[0] * sx + m[3] * sy + m[6] * sz + r[1], m[1] * sx + m[4] * sy + m[7] * sz + r[2], m[2] * sx + m[5] * sy + m[8] * sz + r[3]])
        }
        for (const f of tree.faces) faces.push(f.map(i => i + at))
    }
    return { op: "build", verts, faces }
}

/** A scene view holding the made tile: the ground (source 0, one
 *  placement) and the eight trees (sources 1 to 8) at `trees` placements.
 *  The meshes are released once their sources are kept. */
export function makeTileView(trees: number, seed = 1): { view: string; rows: Float32Array } {
    const sv = magerie.sceneView!
    const view = sv.create()!
    const builds = [groundBuild(), ...TREE_MODELS.map(t => treeBuild(t.sides, t.tiers, t.height))]
    builds.forEach((b, i) => {
        const mesh = magerie.mesh!.create()!
        magerie.mesh!.apply(mesh, b)
        const index = sv.addSource(view, mesh)
        magerie.mesh!.release(mesh)
        if (index !== i) throw new Error(`source ${i}: ${sv.lastError()}`)
    })
    const rows = grovePlacements(trees, 1, seed)
    if (!sv.place(view, new Float32Array([0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1]))) throw new Error(sv.lastError())
    if (!sv.place(view, rows)) throw new Error(sv.lastError())
    return { view, rows }
}
