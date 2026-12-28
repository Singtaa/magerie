// Dab-batch integrity (#533): a single BeginDabBatch/EndDabBatch flush must
// stamp EVERY dab it was given, at any batch size.
//
// Found while building MCP fill primitives: a synchronous agent stroke drains
// hundreds of dabs in one lift batch, and later dabs faded to ~1-4% coverage
// or vanished entirely (nondeterministically). Production strokes drain per
// display frame (small batches), but the #488 stall-backlog path (autosave
// bake / GC mid-stroke queues hundreds of samples, next frame drains them in
// ONE batch) produces exactly this shape - so this is a real, rare stroke
// dropout under load, not an agent-only concern.
//
// Drives the native canvas API directly (no coordinator, no React): the
// batch dispatch is the only variable.

import { skip, describe, test, expect, missing } from "./framework"
import { isGPUAvailable } from "../src/pipeline"

const CANVAS = 512
const RADIUS = 6

interface Probe { x: number; y: number }

/** Stamp `count` dabs along a horizontal line inside ONE dab batch, then
 *  read back the layer and report how many landed opaque. */
function stampBatchAndCount(count: number): { landed: number; total: number } {
    const canvas = magerie.canvas!.create(CANVAS, CANVAS)!
    try {
        const layer = canvas.addLayer()
        canvas.beginStroke(layer, {
            r: 1, g: 0, b: 0, a: 1,
            opacity: 1, hardness: 1, blendMode: 0,
        } as unknown as Parameters<typeof canvas.beginStroke>[1])

        // Spread the dabs over a serpentine path so each has its own
        // footprint (no overlap masking a dropout).
        const probes: Probe[] = []
        const cols = Math.ceil(Math.sqrt(count))
        const step = Math.max(2 * RADIUS + 2, Math.floor((CANVAS - 40) / cols))
        canvas.beginDabBatch()
        for (let i = 0; i < count; i++) {
            const x = 20 + (i % cols) * step
            const y = 20 + Math.floor(i / cols) * step
            if (x >= CANVAS - 10 || y >= CANVAS - 10) break
            canvas.dab(x, y, RADIUS, 1, 0)
            probes.push({ x, y })
        }
        canvas.endDabBatch()
        canvas.commitStroke()

        const px = magerie.gpu!.readbackTexture(canvas.layerTextureId(layer))
        if (!px) throw new Error("layer readback failed")
        let landed = 0
        for (const p of probes) {
            const idx = (Math.round(p.y) * px.width + Math.round(p.x)) * 4
            if (px.data[idx + 3] > 200) landed++
        }
        return { landed, total: probes.length }
    } finally {
        canvas.release()
    }
}

/** The REAL stroke shape: dense OVERLAPPING dabs along a path (spacing is a
 *  fraction of the diameter), all in one batch. Returns coverage along the
 *  path so a partial fade is visible. */
function stampDenseLineAndProbe(count: number): { probes: number[]; first: number; last: number } {
    const canvas = magerie.canvas!.create(CANVAS, CANVAS)!
    try {
        const layer = canvas.addLayer()
        canvas.beginStroke(layer, {
            r: 1, g: 0, b: 0, a: 1,
            opacity: 1, hardness: 1, blendMode: 0,
        } as unknown as Parameters<typeof canvas.beginStroke>[1])
        const stepPx = RADIUS * 2 * 0.15   // default brush spacing
        canvas.beginDabBatch()
        const xs: number[] = []
        for (let i = 0; i < count; i++) {
            const x = 20 + i * stepPx
            if (x >= CANVAS - 10) break
            canvas.dab(x, 256, RADIUS, 1, 0)
            xs.push(x)
        }
        canvas.endDabBatch()
        canvas.commitStroke()
        const px = magerie.gpu!.readbackTexture(canvas.layerTextureId(layer))
        if (!px) throw new Error("layer readback failed")
        const alphaAt = (x: number) => px.data[(256 * px.width + Math.round(x)) * 4 + 3]
        const probes = xs.map(alphaAt)
        return { probes, first: probes[0], last: probes[probes.length - 1] }
    } finally {
        canvas.release()
    }
}

describe("dab batch integrity (#533)", () => {
    test("dense overlapping dabs in one batch stay opaque along the whole path", () => {
        if (!isGPUAvailable() || !magerie.canvas) return skip(missing("canvas", "gpu"))
        for (const count of [50, 150, 300]) {
            const { probes } = stampDenseLineAndProbe(count)
            const weak = probes.filter(a => a <= 200)
            if (weak.length > 0) {
                throw new Error(`dense batch of ${count}: ${weak.length}/${probes.length} probes under alpha 200 (min ${Math.min(...probes)}, sample ${probes.slice(0, 8).join(",")} ... ${probes.slice(-8).join(",")})`)
            }
        }
    })

    test("every dab in a batch lands, from small batches to 400", () => {
        if (!isGPUAvailable() || !magerie.canvas) return skip(missing("canvas", "gpu"))
        // Ascending sizes: the field failure appeared from ~90 dabs up and
        // was certain by 150+. A regression here means the batch dispatch
        // silently dropped work again.
        for (const count of [10, 50, 90, 150, 250, 400]) {
            const { landed, total } = stampBatchAndCount(count)
            if (landed !== total) {
                throw new Error(`batch of ${count}: only ${landed}/${total} dabs landed`)
            }
        }
    })
})

// The fused kernels' work counter (#770, src/core/canvas/DabTileBins.h
// FusedDabWork), which js/tests/bench/stroke-engine-ab.bench.tsx compares the
// stroke engines on. Each dab's region is the platform's own, so the work is
// pinned between the regions' area (every region pixel loops at least once)
// and the bins the regions touch (16 px bins, a dab this size spans at most
// two a side).
describe("fused dab work counter (#770)", () => {
    test("counts a fused batch's dabs and kernel work while on, nothing while off", () => {
        if (!isGPUAvailable() || !magerie.canvas) return skip(missing("canvas", "gpu"))
        const api = magerie.canvas
        const canvas = api.create(CANVAS, CANVAS)!
        try {
            const layer = canvas.addLayer()
            canvas.beginStroke(layer, {
                r: 1, g: 0, b: 0, a: 1,
                opacity: 1, hardness: 1, blendMode: 0,
            } as unknown as Parameters<typeof canvas.beginStroke>[1])
            const batch = () => {
                canvas.beginDabBatch()
                canvas.dab(100, 100, RADIUS, 1, 0)
                canvas.dab(300, 300, RADIUS, 1, 0)
                canvas.endDabBatch()
            }

            api._fusedDabWork(true)
            batch()
            const on = api._fusedDabWorkTake()
            expect(on.batches).toBe(1)
            expect(on.dabs).toBe(2)
            expect(on.maxBinTile).toBe(16)
            const side = 2 * RADIUS
            expect(on.iterations >= 2 * side * side).toBe(true)
            expect(on.iterations <= 2 * 4 * 16 * 16).toBe(true)
            // The union rect spans both dabs.
            expect(on.regionPixels >= 200 * 200).toBe(true)
            // A take restarts the count.
            expect(api._fusedDabWorkTake().batches).toBe(0)

            api._fusedDabWork(false)
            batch()
            expect(api._fusedDabWorkTake().batches).toBe(0)
            canvas.commitStroke()
        } finally {
            api._fusedDabWork(false)
            canvas.release()
        }
    })
})
