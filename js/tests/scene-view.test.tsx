// Scene views (docs/design/3d-scene-node.md, 7.2; src/core/scene/): mesh
// sources kept on the GPU, drawn at many placements, one instanced draw a
// source over the cells the camera sees. A scene of one draws its mesh's
// pixels to the byte; culling never changes the picture.

import { describe, test, expect, afterEach, readTexture } from "./framework"
import { makeTileView, TREE_MODELS, treeTriangles } from "./test-helpers/madeTile"

const meshes: string[] = []
const views: string[] = []
const textures: string[] = []

function cleanup(): void {
    for (const t of textures.splice(0)) magerie.gpu!.releaseTexture(t)
    for (const v of views.splice(0)) magerie.sceneView!.release(v)
    for (const m of meshes.splice(0)) magerie.mesh!.release(m)
}

function mesh(...ops: Parameters<NonNullable<typeof magerie.mesh>["apply"]>[1][]): string {
    const id = magerie.mesh!.create()!
    meshes.push(id)
    for (const op of ops) {
        const out = magerie.mesh!.apply(id, op)
        expect(out === null ? magerie.mesh!.lastError() : "applied").toBe("applied")
    }
    return id
}

function view(): string {
    const v = magerie.sceneView!.create()!
    views.push(v)
    return v
}

const identity = (source: number) => new Float32Array([source, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1])

function pixels(textureId: string): Uint8Array {
    textures.push(textureId)
    return readTexture(textureId).data
}

function sceneRender(v: string, options: Parameters<NonNullable<typeof magerie.sceneView>["render"]>[1]) {
    const r = magerie.sceneView!.render(v, options)
    expect(r === null ? magerie.sceneView!.lastError() : "rendered").toBe("rendered")
    return { ...r!, px: pixels(r!.textureId) }
}

function meshRender(id: string, options: Parameters<NonNullable<typeof magerie.mesh>["render"]>[1]) {
    const r = magerie.mesh!.render(id, options)
    expect(r === null ? magerie.mesh!.lastError() : "rendered").toBe("rendered")
    return { ...r!, px: pixels(r!.textureId) }
}

/** Bytes that differ, and the largest difference. */
function diff(a: Uint8Array, b: Uint8Array): { count: number; max: number } {
    expect(a.length).toBe(b.length)
    let count = 0, max = 0
    for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i])
        if (d) {
            count++
            max = Math.max(max, d)
        }
    }
    return { count, max }
}

function opaque(px: Uint8Array): number {
    let n = 0
    for (let i = 3; i < px.length; i += 4) if (px[i] === 255) n++
    return n
}

describe("scene view: placements and their errors", () => {
    afterEach(cleanup)

    test("place takes 11 floats a placement and refuses a source the view has not, placing nothing", () => {
        const sv = magerie.sceneView!
        const v = view()
        expect(sv.count()).toBeGreaterThan(0)
        expect(sv.place(v, identity(0))).toBe(false)
        expect(sv.lastError()).toContain("no source")
        expect(sv.place(v, new Float32Array(10))).toBe(false)
        expect(sv.lastError()).toContain("11 numbers")
        expect(sv.info(v)).toEqual({ sources: 0, placements: 0, bounds: null })
    })

    test("release frees the view; its id answers nothing after", () => {
        const sv = magerie.sceneView!
        const v = sv.create()!
        const before = sv.count()
        expect(sv.release(v)).toBe(true)
        expect(sv.count()).toBe(before - 1)
        expect(sv.release(v)).toBe(false)
        expect(sv.info(v)).toBe(null)
    })
})

describe("scene view: drawing", () => {
    afterEach(cleanup)

    test("a scene of one draws its mesh's pixels, byte for byte, plain and framed", () => {
        for (const shape of ["cube", "sphere", "torus"] as const) {
            const m = mesh({ op: "primitive", shape })
            const v = view()
            expect(magerie.sceneView!.addSource(v, m)).toBe(0)
            expect(magerie.sceneView!.place(v, identity(0))).toBe(true)
            const a = meshRender(m, { width: 160, height: 120 })
            const b = sceneRender(v, { width: 160, height: 120 })
            expect(b.camera).toEqual(a.camera)
            expect(opaque(a.px)).toBeGreaterThan(2000)
            expect({ shape, ...diff(a.px, b.px) }).toEqual({ shape, count: 0, max: 0 })
        }
    })

    test("a scene of one wears its mesh's picture by its UVs as magerie.mesh.render does, byte for byte", () => {
        const side = 32
        const rgba = new Uint8Array(side * side * 4)
        for (let i = 0; i < side * side; i++) {
            rgba[i * 4] = (i % side) * 8
            rgba[i * 4 + 1] = Math.floor(i / side) * 8
            rgba[i * 4 + 2] = 90
            rgba[i * 4 + 3] = 255
        }
        const albedo = magerie.gpu!.createTextureFromRGBA(rgba, side, side)
        textures.push(albedo)
        const m = mesh({ op: "primitive", shape: "cube" }, { op: "uv", projection: "box" })
        const v = view()
        expect(magerie.sceneView!.addSource(v, m, albedo)).toBe(0)
        magerie.sceneView!.place(v, identity(0))
        const camera = { yaw: 30, pitch: 25 }
        const plain = meshRender(m, { width: 128, height: 128, camera })
        const a = meshRender(m, { width: 128, height: 128, camera, albedo })
        const b = sceneRender(v, { width: 128, height: 128, camera })
        // The picture shows: the textured draw is not the plain one.
        expect(diff(plain.px, a.px).count).toBeGreaterThan(1000)
        expect(diff(a.px, b.px)).toEqual({ count: 0, max: 0 })
    })

    test("a placement moves its source: a cube placed 3 m along X draws as the cube moved there", () => {
        const moved = mesh({ op: "primitive", shape: "cube" }, { op: "transform", translate: [3, 0, 0] })
        const m = mesh({ op: "primitive", shape: "cube" })
        const v = view()
        magerie.sceneView!.addSource(v, m)
        magerie.sceneView!.place(v, new Float32Array([0, 3, 0, 0, 0, 0, 0, 1, 1, 1, 1]))
        expect(magerie.sceneView!.info(v)!.bounds).toEqual({ min: [2.5, 0, -0.5], max: [3.5, 1, 0.5] })
        const a = meshRender(moved, { width: 128, height: 128 })
        const b = sceneRender(v, { width: 128, height: 128 })
        expect(diff(a.px, b.px)).toEqual({ count: 0, max: 0 })
    })

    test("a turned and scaled placement draws as the mesh turned and scaled (to the rounding of the matrix)", () => {
        // 90 degrees about Y, then 2 along X: the cube's X extent becomes its Z
        // (the primitive stands on the ground, Y 0 to 1).
        const turned = mesh({ op: "primitive", shape: "cube" }, { op: "transform", matrix: [0, 0, -2, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1], pivot: [0, 0, 0] })
        const m = mesh({ op: "primitive", shape: "cube" })
        const v = view()
        magerie.sceneView!.addSource(v, m)
        const h = Math.SQRT1_2
        magerie.sceneView!.place(v, new Float32Array([0, 0, 0, 0, 0, h, 0, h, 2, 1, 1]))
        const bounds = magerie.sceneView!.info(v)!.bounds!
        expect(bounds.min.map(x => Math.round(x * 1000) / 1000)).toEqual([-0.5, 0, -1])
        expect(bounds.max.map(x => Math.round(x * 1000) / 1000)).toEqual([0.5, 1, 1])
        const camera = { yaw: 35, pitch: 20, distance: 6, target: [0, 0, 0] as [number, number, number] }
        const a = meshRender(turned, { width: 128, height: 128, camera })
        const b = sceneRender(v, { width: 128, height: 128, camera })
        expect(opaque(b.px)).toBe(opaque(a.px))
        const d = diff(a.px, b.px)
        expect(d.max).toBeLessThanOrEqual(2)
    })

    test("each source is one draw however many placements it has", () => {
        const { view: v } = makeTileView(300)
        views.push(v)
        const r = sceneRender(v, { width: 64, height: 64, cull: false })
        expect(r.stats.sources).toBe(1 + TREE_MODELS.length)
        expect(r.stats.instances).toBe(301)
        expect(r.stats.visibleInstances).toBe(301)
        expect(r.stats.draws).toBe(1 + TREE_MODELS.length)
        // Ground 2 x 181 x 181; every tree's own count, at its placements.
        expect(r.stats.triangles).toBeGreaterThan(65522 + 300 * treeTriangles(9, 3) - 1)
        expect(r.stats.triangles).toBeLessThan(65522 + 300 * treeTriangles(16, 4) + 1)
    })

    test("a camera inside the tile culls the cells behind it, and the picture is the unculled one, byte for byte", () => {
        const { view: v } = makeTileView(800)
        views.push(v)
        const camera = { yaw: 20, pitch: 12, distance: 40, target: [60, 6, 40] as [number, number, number] }
        const culled = sceneRender(v, { width: 320, height: 200, camera })
        const all = sceneRender(v, { width: 320, height: 200, camera, cull: false })
        expect(all.stats.visibleCells).toBe(all.stats.cells)
        expect(culled.stats.visibleCells).toBeLessThan(culled.stats.cells / 2)
        expect(culled.stats.visibleInstances).toBeLessThan(801 / 2)
        expect(culled.stats.visibleInstances).toBeGreaterThan(0)
        expect(opaque(culled.px)).toBeGreaterThan(320 * 200 / 4)
        expect(diff(culled.px, all.px)).toEqual({ count: 0, max: 0 })
    })

    test("framed, the whole tile is in view: no cell culled", () => {
        const { view: v } = makeTileView(800)
        views.push(v)
        const r = sceneRender(v, { width: 200, height: 200 })
        expect(r.stats.visibleCells).toBe(r.stats.cells)
        expect(r.stats.visibleInstances).toBe(801)
    })
})
