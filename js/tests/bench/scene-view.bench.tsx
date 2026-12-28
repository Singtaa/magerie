// Scene view orbit frame time (docs/design/3d-scene-node.md, 7.2 and the
// spike in 12): the made tile (test-helpers/madeTile.ts: a 65 k triangle
// ground and eight tree models) at 1k, 4k and 16k tree placements, drawn
// by magerie.sceneView (sources kept on the GPU, one instanced draw a
// source, cells culled), against the same tile flattened into one mesh and
// drawn by magerie.mesh.render (the draw list built and uploaded every
// frame, the path the spike measured).
//
// Each call draws FRAMES frames of an orbit at 1600 x 1000 and reads the
// last back, so the GPU's work is in the time: per frame = median / FRAMES.
// Two cameras: framed (the whole tile in view, nothing culled) and ground
// (40 m from a point inside the tile, most cells behind or beside it).

import { bench, benchSuite } from "./runner"
import { makeTileView, flattenedBuild, grovePlacements } from "../test-helpers/madeTile"

const FRAMES = 12
const W = 1600
const H = 1000

const views = new Map<number, string>()
const flat = new Map<number, string>()

function tileView(trees: number): string {
    let v = views.get(trees)
    if (!v) {
        v = makeTileView(trees).view
        views.set(trees, v)
    }
    return v
}

function flatMesh(trees: number): string {
    let m = flat.get(trees)
    if (!m) {
        m = magerie.mesh!.create()!
        magerie.mesh!.apply(m, flattenedBuild(grovePlacements(trees)))
        flat.set(trees, m)
    }
    return m
}

type Camera = { yaw?: number; pitch?: number; distance?: number; target?: [number, number, number] }
const ground = (i: number): Camera => ({ yaw: 20 + i * 30 / FRAMES, pitch: 12, distance: 40, target: [60, 6, 40] })
const framed = (i: number): Camera => ({ yaw: 45 + i * 30 / FRAMES, pitch: 30 })

function orbitScene(v: string, camera: (i: number) => Camera): void {
    let last = ""
    for (let i = 0; i < FRAMES; i++) {
        const r = magerie.sceneView!.render(v, { width: W, height: H, supersample: 1, camera: camera(i) })
        if (!r) throw new Error(magerie.sceneView!.lastError())
        if (last) magerie.gpu!.releaseTexture(last)
        last = r.textureId
    }
    magerie.gpu!.readbackTexture(last)
    magerie.gpu!.releaseTexture(last)
}

function orbitMesh(m: string, camera: (i: number) => Camera): void {
    let last = ""
    for (let i = 0; i < FRAMES; i++) {
        // The scene frames its whole tile; so does the mesh (its own bounds).
        const r = magerie.mesh!.render(m, { width: W, height: H, supersample: 1, camera: camera(i) })
        if (!r) throw new Error(magerie.mesh!.lastError())
        if (last) magerie.gpu!.releaseTexture(last)
        last = r.textureId
    }
    magerie.gpu!.readbackTexture(last)
    magerie.gpu!.releaseTexture(last)
}

// One-off big renders (#1279): BIG_RENDERS renders at 4096 x 4096,
// supersample 2, back to back, the last read back. A pass whose output has
// more pixels than the window frees its depth and supersample targets after
// commit, so each render here makes two 8192 x 8192 targets (512 MiB) again;
// before #1279 the pair was kept for the next pass at the same size.
const BIG = 4096
const BIG_RENDERS = 4

function renderBig(v: string): void {
    let last = ""
    for (let i = 0; i < BIG_RENDERS; i++) {
        const r = magerie.sceneView!.render(v, { width: BIG, height: BIG, supersample: 2, camera: framed(i) })
        if (!r) throw new Error(magerie.sceneView!.lastError())
        if (last) magerie.gpu!.releaseTexture(last)
        last = r.textureId
    }
    magerie.gpu!.readbackTexture(last)
    magerie.gpu!.releaseTexture(last)
}

function report(trees: number, camera: (i: number) => Camera, label: string): void {
    const r = magerie.sceneView!.render(tileView(trees), { width: W, height: H, supersample: 1, camera: camera(0) })
    if (!r) return
    console.log(`[scene-bench] ${trees} trees ${label}: ${JSON.stringify(r.stats)}`)
    magerie.gpu!.releaseTexture(r.textureId)
}

benchSuite("scene", () => {
    for (const trees of [1000, 4000, 16000]) {
        for (const [label, camera] of [["framed", framed], ["ground", ground]] as const) {
            bench(`scene orbit x${FRAMES} ${trees / 1000}k ${label}`, () => orbitScene(tileView(trees), camera), {
                setup: () => {
                    if (!views.has(trees)) {
                        tileView(trees)
                        report(trees, camera, label)
                    }
                },
                warmup: 1,
                iterations: 5,
            })
        }
    }
    bench(`scene render ${BIG} supersample 2 x${BIG_RENDERS} 4k framed`, () => renderBig(tileView(4000)), {
        setup: () => { tileView(4000) },
        warmup: 1,
        iterations: 5,
    })
    // The old path at the two smaller counts (16k flattened is a 1.8 M
    // triangle mesh whose build alone dwarfs the bench).
    for (const trees of [1000, 4000]) {
        for (const [label, camera] of [["framed", framed], ["ground", ground]] as const) {
            bench(`scene flattened mesh.render x${FRAMES} ${trees / 1000}k ${label}`, () => orbitMesh(flatMesh(trees), camera), {
                setup: () => { flatMesh(trees) },
                warmup: 1,
                iterations: 5,
            })
        }
    }
})
