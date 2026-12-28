// Parts that meet at a seam shade as one surface (a starter body: six
// parts of one Mesh, each owning its vertices so a glove swaps for a
// forearm). Each part keeps a vertex at the seam; the smooth normal there
// is summed across those twins, so lit from the side the seam leaves no
// line. A crease stays a crease, and so does a split inside one part.

import { describe, describeIf, test, expect, afterEach, readTexture } from "./framework"
import type { Pixels } from "./framework"
import type { MeshCamera } from "../src/magerie"

const RENDERS = typeof magerie !== "undefined" && (magerie.platform === "macos" || magerie.platform === "windows")

const SIDES = 8, RINGS = 4, RADIUS = 0.5, HEIGHT = 1.2
const W = 240, H = 240
// From +z, a little to the side: the seam at angle 0 faces the camera,
// the light falls across it.
const CAMERA: MeshCamera = { yaw: 25, pitch: 0, distance: 3, target: [0, HEIGHT / 2, 0], fovY: 40 }

type P = [number, number, number]

/** An open tube up y, `cut`: two parts, each half its own vertices, the
 *  seams at angles 0 and 180 degrees. */
function tube(id: string, cut: boolean): void {
    const verts: P[] = []
    const faces: number[][] = []
    const at = (j: number, r: number): P => {
        const a = (2 * Math.PI * j) / SIDES
        return [RADIUS * Math.sin(a), (HEIGHT * r) / (RINGS - 1), RADIUS * Math.cos(a)]
    }
    // Columns `from` to `to` (inclusive) as one sheet of its own vertices.
    const sheet = (from: number, to: number): number[] => {
        const base = verts.length, cols = to - from + 1
        for (let j = from; j <= to; j++) for (let r = 0; r < RINGS; r++) verts.push(at(j % SIDES, r))
        const made: number[] = []
        for (let c = 0; c + 1 < cols; c++)
            for (let r = 0; r + 1 < RINGS; r++) {
                const v = (cc: number, rr: number) => base + cc * RINGS + rr
                made.push(faces.length)
                faces.push([v(c, r), v(c + 1, r), v(c + 1, r + 1), v(c, r + 1)])
            }
        return made
    }
    let second: number[] = []
    if (cut) {
        sheet(0, SIDES / 2)
        second = sheet(SIDES / 2, SIDES)
    } else {
        // One part: the last column is the first's vertices.
        sheet(0, SIDES - 1)
        for (let r = 0; r + 1 < RINGS; r++) faces.push([(SIDES - 1) * RINGS + r, r, r + 1, (SIDES - 1) * RINGS + r + 1])
    }
    const mesh = magerie.mesh!
    if (!mesh.apply(id, { op: "build", verts, faces, smooth: true })) throw new Error(mesh.lastError())
    if (cut) {
        const ids = mesh.elements(id)!.faces.map(f => f.id)
        if (!mesh.apply(id, { op: "part", part: "new", faces: second.map(i => ids[i]) })) throw new Error(mesh.lastError())
    }
}

const made: string[] = []
const textures: string[] = []
function cleanup(): void {
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    for (const id of made.splice(0)) magerie.mesh!.release(id)
}

function render(id: string): Pixels {
    const out = magerie.mesh!.render(id, { width: W, height: H, supersample: 1, camera: CAMERA, shading: "lit" })
    if (!out) throw new Error(magerie.mesh!.lastError())
    textures.push(out.textureId)
    return readTexture(out.textureId)
}

function made1(cut: boolean): string {
    const id = magerie.mesh!.create()!
    made.push(id)
    tube(id, cut)
    return id
}

/** The screen column of the seam at angle 0: the point (0, y, RADIUS)
 *  seen through CAMERA (square, so fovY spans the width too). */
function seamColumn(): number {
    const yaw = (CAMERA.yaw * Math.PI) / 180
    const eye = [CAMERA.distance * Math.sin(yaw), 0, CAMERA.distance * Math.cos(yaw)]
    // The seam point relative to the eye, in the camera's right / forward.
    const p = [0 - eye[0], 0, RADIUS - eye[2]]
    const forward = [-Math.sin(yaw), 0, -Math.cos(yaw)]
    const right = [Math.cos(yaw), 0, -Math.sin(yaw)]
    const z = p[0] * forward[0] + p[2] * forward[2]
    const x = p[0] * right[0] + p[2] * right[2]
    const half = Math.tan((CAMERA.fovY! * Math.PI) / 360)
    return Math.round(W / 2 + ((x / z) / half) * (H / 2))
}

describeIf(RENDERS, "a seam between two parts", () => {
    afterEach(cleanup)

    test("a tube cut into two parts shades as the whole tube: the pixels either side of the seam match within 2", () => {
        const whole = render(made1(false))
        const seamed = made1(true)
        expect(magerie.mesh!.info(seamed)!.parts!.length).toBe(2)
        const cut = render(seamed)
        const x = seamColumn()
        const y = Math.round(H / 2)
        let worst = 0
        for (const dx of [-3, -2, 2, 3])
            for (const dy of [-10, 0, 10]) {
                const a = whole.at(x + dx, y + dy), b = cut.at(x + dx, y + dy)
                worst = Math.max(worst, Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b))
            }
        const mid = whole.at(x, y)
        console.log(`seam at column ${x}: worst difference beside it ${worst}; the tube there ${mid.r},${mid.g},${mid.b}`)
        // The tube is drawn there (not the backdrop).
        expect(mid.a).toBeGreaterThan(200)
        expect(worst).toBeLessThanOrEqual(2)
    })

    test("the twins found are dropped on an edit: a part drawn off the seam, then moved onto it, joins it", () => {
        const whole = render(made1(false))
        const seamed = made1(true)
        const mesh = magerie.mesh!
        const els = mesh.elements(seamed)!
        // The second part's vertices (face verts are vertex ids).
        const ids = [...new Set(els.faces.filter(f => (f.part ?? 0) !== 0).flatMap(f => f.verts))]
        const nudge = (d: number) => {
            if (!mesh.apply(seamed, { op: "transform", verts: ids, translate: [d, 0, 0] })) throw new Error(mesh.lastError())
        }
        nudge(0.01)
        render(seamed)
        nudge(-0.01)
        const cut = render(seamed)
        const x = seamColumn(), y = Math.round(H / 2)
        let worst = 0
        for (const dx of [-3, -2, 2, 3])
            for (const dy of [-10, 0, 10]) {
                const a = whole.at(x + dx, y + dy), b = cut.at(x + dx, y + dy)
                worst = Math.max(worst, Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b))
            }
        console.log(`moved back onto the seam: worst difference beside it ${worst}`)
        expect(worst).toBeLessThanOrEqual(2)
    })
}, { platformGated: !RENDERS })

describe("seam gaps in the Mesh check", () => {
    afterEach(cleanup)

    test("twins with equal weights are no gap; one twin weighted otherwise is a gap at its place", () => {
        const id = made1(true)
        const mesh = magerie.mesh!
        if (!mesh.apply(id, { op: "skeleton", joints: [{ name: "root", at: [0, 0, 0] }, { name: "top", parent: "root", at: [0, HEIGHT, 0] }] })) throw new Error(mesh.lastError())
        const els = mesh.elements(id)!
        if (!mesh.apply(id, { op: "weights", verts: els.verts.map(v => v.id), weights: [["root", 1]] })) throw new Error(mesh.lastError())
        const before = mesh.check(id)!
        expect([before.seamGaps, before.seamGapVerts]).toEqual([0, 0])
        // The two vertices at the seam's foot (0, 0, RADIUS): one each side.
        const foot = els.verts.filter(v => Math.abs(v.co[0]) < 1e-6 && Math.abs(v.co[1]) < 1e-6 && Math.abs(v.co[2] - RADIUS) < 1e-6)
        expect(foot.length).toBe(2)
        if (!mesh.apply(id, { op: "weights", verts: [foot[1].id], weights: [["root", 0.5], ["top", 0.5]] })) throw new Error(mesh.lastError())
        const after = mesh.check(id)!
        expect([after.seamGaps, after.seamGapVerts]).toEqual([1, 2])
        expect(after.seamGapsIds.slice().sort((a, b) => a - b)).toEqual(foot.map(v => v.id).sort((a, b) => a - b))
    })
})
