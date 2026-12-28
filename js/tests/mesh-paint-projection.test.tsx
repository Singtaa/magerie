// Paint on the model, item 6 of docs/design/3d-hand-paint-workflow.md: the
// spike behind docs/design/3d-paint-on-model.md. A dab is placed in SCREEN
// space and lands on every texel whose surface point (the Bake node's
// Position map) projects under it and faces the eye (its Normal map), so a
// stroke crossing a UV seam paints both islands, each up to the edge they
// share in 3D. Proven on a cube made by hand with every face its own island
// (a seam on every edge), stroked straight across the edge between +X and
// +Z. The projection here is CPU over a readback, a spike's shortcut only:
// the design runs it as a GPU kernel with a depth test.

import { describeIf, test, expect, afterEach } from "./framework"
import type { MeshOp } from "../src/magerie"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { runBakeGPU } from "../src/nodes/3d/bake"
import type { BakeNodeParams } from "../src/node-types"

const SIZE = 128
const made: { meshes: string[]; snapshots: string[]; textures: string[] } = { meshes: [], snapshots: [], textures: [] }

/** The cube (-1..1), corners CCW from outside, each face a cell of a 3 by 2
 *  atlas with a margin: six islands, no two touching in the UVs. */
function seamCube(): MeshOp {
    const verts: Array<[number, number, number]> = []
    for (let i = 0; i < 8; i++) verts.push([i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1])
    // +X, -X, +Y, -Y, +Z, -Z
    const faces = [[5, 1, 3, 7], [0, 4, 6, 2], [2, 6, 7, 3], [0, 1, 5, 4], [4, 5, 7, 6], [0, 2, 3, 1]]
    const m = 0.02
    const uvs = faces.map((_, f) => {
        const col = f % 3, row = Math.floor(f / 3)
        const u0 = col / 3 + m, u1 = (col + 1) / 3 - m, v0 = row / 2 + m, v1 = (row + 1) / 2 - m
        return [[u0, v0], [u1, v0], [u1, v1], [u0, v1]] as Array<[number, number]>
    })
    return { op: "build", verts, faces, uvs }
}

describeIf(isGPUAvailable(), "paint on the model: a screen-space stroke across a UV seam (item 6 spike)", () => {
    afterEach(() => {
        for (const t of made.textures.splice(0)) magerie.gpu?.releaseTexture(t)
        for (const s of made.snapshots.splice(0)) magerie.mesh!.releaseSnapshot(s)
        for (const id of made.meshes.splice(0)) magerie.mesh!.release(id)
    })

    test("both islands take the stroke, each up to the edge they share, and the hidden faces none", () => {
        const id = magerie.mesh!.create()!
        made.meshes.push(id)
        expect(magerie.mesh!.apply(id, seamCube()) === null ? magerie.mesh!.lastError() : "built").toBe("built")
        const snap = magerie.mesh!.snapshot(id)!
        made.snapshots.push(snap)
        const baked = runBakeGPU(createGPUContext()!, snap, { size: String(SIZE) as BakeNodeParams["size"], bleed: 0, samples: 1 })
        if ("error" in baked) throw new Error(baked.error)
        made.textures.push(baked.position, baked.normal, baked.occlusion, baked.island, baked.part, baked.curvature, baked.height)
        const position = magerie.gpu!.readbackTextureFloat(baked.position)!
        const normal = magerie.gpu!.readbackTexture(baked.normal)!

        // An orthographic eye along (1, 0, 1): screen right (1, 0, -1)/√2, up +Y.
        // The stroke: screen y 0, from x -0.5 to 0.5, radius 0.2 (metres on
        // the screen plane). The +X / +Z edge is at screen x 0.
        const s2 = Math.SQRT1_2
        const toEye = [s2, 0, s2], right = [s2, 0, -s2]
        const radius = 0.2, x0 = -0.5, x1 = 0.5
        const texelMetres = 2 / (SIZE / 3)

        const painted: Record<string, Array<[number, number, number]>> = {}
        let surfaced = 0
        for (let t = 0; t < SIZE * SIZE; t++) {
            if (position.data[t * 4 + 3] < 0.5) continue
            surfaced++
            const p = [position.data[t * 4], position.data[t * 4 + 1], position.data[t * 4 + 2]]
            const n = [0, 1, 2].map(k => normal.data[t * 4 + k] / 255 * 2 - 1)
            if (n[0] * toEye[0] + n[1] * toEye[1] + n[2] * toEye[2] <= 0) continue  // faces away: the design's depth test
            const sx = p[0] * right[0] + p[1] * right[1] + p[2] * right[2]
            const sy = p[1]
            const cx = Math.max(x0, Math.min(x1, sx))
            if (Math.hypot(sx - cx, sy) > radius) continue
            const face = Math.abs(n[0]) > 0.9 ? (n[0] > 0 ? "+X" : "-X") : Math.abs(n[2]) > 0.9 ? (n[2] > 0 ? "+Z" : "-Z") : n[1] > 0 ? "+Y" : "-Y"
            ;(painted[face] ??= []).push(p as [number, number, number])
        }
        expect(surfaced).toBeGreaterThan(SIZE * SIZE / 3)

        // Two islands, nothing else.
        expect(Object.keys(painted).sort().join(" ")).toBe("+X +Z")
        const px = painted["+X"], pz = painted["+Z"]
        expect(px.length).toBeGreaterThan(40)
        expect(pz.length).toBeGreaterThan(40)
        // Each reaches the shared edge (x = 1, z = 1) within a texel and a half ...
        expect(1 - Math.max(...px.map(p => p[2]))).toBeLessThan(1.5 * texelMetres)
        expect(1 - Math.max(...pz.map(p => p[0]))).toBeLessThan(1.5 * texelMetres)
        // ... and is the same band there: as tall on both sides of the seam.
        const tallAtEdge = (ps: Array<[number, number, number]>, across: 0 | 2) => {
            const near = ps.filter(p => 1 - p[across] < 2 * texelMetres).map(p => p[1])
            return Math.max(...near) - Math.min(...near)
        }
        const left = tallAtEdge(px, 2), rightBand = tallAtEdge(pz, 0)
        expect(Math.abs(left - rightBand)).toBeLessThan(2 * texelMetres)
        expect(Math.abs(left - 2 * radius)).toBeLessThan(2 * texelMetres)
        // ... and the stroke's two halves are the same length on screen.
        const reach = (ps: Array<[number, number, number]>) => Math.max(...ps.map(p => Math.abs(p[0] * right[0] + p[2] * right[2])))
        expect(Math.abs(reach(px) - reach(pz))).toBeLessThan(2 * texelMetres)
    })
})
