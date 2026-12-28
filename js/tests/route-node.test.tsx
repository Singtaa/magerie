// Route: the cheapest way across a cost picture (nodes/filters/route). Each
// test builds a small cost in JS, runs the node's real executor (the GPU
// pack, the native search, the GPU line) or the binding itself, and reads
// the answer back. The executor takes the async search here (the board's
// path) unless a test asks for blockingAssetLoads (the export's), and one
// test pins the two equal.
// @js-twin filters/route/kernels
// Both platforms are held to the same exact points and line pixels.

import { describe, test, expect, skip, missing, readTexture, settle } from "./framework"
import type { Pixels } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, NodeOutput, PathPoint, PortOutput } from "../src/pipeline"
import { routeNode, ROUTE_DEFAULTS } from "../src/nodes/filters/route"
import type { RouteParams } from "../src/node-types"
import { createMockContext, isWaiting } from "./test-helpers"

const N = 64

type Gpu = NonNullable<ReturnType<typeof createGPUContext>>

/** A grey picture from `v(x, y)` in 0..255. */
function picture(gpu: Gpu, v: (x: number, y: number) => number): string {
    const px = new Uint8Array(N * N * 4)
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            const i = (y * N + x) * 4
            const g = Math.max(0, Math.min(255, Math.round(v(x, y))))
            px[i] = g; px[i + 1] = g; px[i + 2] = g; px[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(px, N, N)
}

function image(textureId: string): NodeOutput {
    return { type: "image", handle: { id: textureId, width: N, height: N, refCount: 1, textureId, isGPU: true } } as NodeOutput
}

function read(gpu: GPUContext, outputs: PortOutput[], port: string): Pixels {
    const out = outputs.find(o => o.portId === port)?.output
    if (!out || out.type !== "image" || !out.handle.isGPU) {
        throw new Error(`${port} gave ${out?.type}${out?.type === "error" ? `: ${out.message}` : ""}`)
    }
    const pixels = readTexture(out.handle.textureId)
    gpu.releaseTexture(out.handle.textureId)
    return pixels
}

/** A spot's share for the dials: the middle of pixel `px`. */
const share = (px: number) => (px + 0.5) / N

async function route(gpu: GPUContext, cost: string, params: Partial<RouteParams>, blocking = false): Promise<Pixels> {
    return (await routeBoth(gpu, cost, params, blocking)).mask
}

/** The node's two outputs: the path's points and the mask. Smooth is off
 *  unless a test sets it, so the points are the search's own. */
async function routeBoth(gpu: GPUContext, cost: string, params: Partial<RouteParams>, blocking = false): Promise<{ path: PathPoint[]; mask: Pixels }> {
    const outputs = await routeNode.execute({ ...ROUTE_DEFAULTS, lineWidth: 3 / N, smooth: 0, ...params }, createMockContext({
        nodeId: "route",
        gpu,
        outputSize: { width: N, height: N },
        blockingAssetLoads: blocking,
        getInput: (port: string) => port === "in-image" ? image(cost) : null,
    }))
    const path = outputs.find(o => o.portId === "out-path")?.output
    if (!path || path.type !== "path") throw new Error(`out-path gave ${path?.type}`)
    return { path: path.points, mask: read(gpu, outputs, "out-mask") }
}

/** The binding's points for a packed cost, as [x, y] pairs. */
function points(buffer: ArrayBuffer | null): Array<[number, number]> {
    if (!buffer) throw new Error("the search failed")
    const f = new Float32Array(buffer)
    const out: Array<[number, number]> = []
    for (let i = 0; i < f.length; i += 2) out.push([f[i], f[i + 1]])
    return out
}

/** A packed cost straight from JS: R the high byte, G the low. */
function packed(gpu: Gpu, cost: (x: number, y: number) => number): string {
    const px = new Uint8Array(N * N * 4)
    for (let y = 0; y < N; y++) {
        for (let x = 0; x < N; x++) {
            const i = (y * N + x) * 4
            const c = Math.round(Math.max(0, Math.min(1, cost(x, y))) * 65535)
            px[i] = c >> 8; px[i + 1] = c & 255; px[i + 2] = 0; px[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(px, N, N)
}

const on = (p: Pixels, x: number, y: number) => p.at(x, y).r

/** A wall down column 32, with a gap at rows 50 to 55. */
const wallWithGap = (x: number, y: number) => (x >= 31 && x <= 33 && !(y >= 50 && y <= 55)) ? 255 : 0
/** A costly round hill in the middle, 14 px across the radius. */
const hill = (x: number, y: number) => Math.hypot(x - 32, y - 32) < 14 ? 230 : 0

/** The wall's gap carries the line: some row of it is lit at the middle. */
function gapCarries(mask: Pixels): boolean {
    for (let y = 50; y <= 55; y++) if (on(mask, 32, y) === 255) return true
    return false
}

/** The raw bindings, for the tests that call the search directly. */
function native(): NonNullable<typeof magerie.gpu> {
    const gpu = magerie.gpu
    if (!gpu) throw new Error("no magerie.gpu")
    return gpu
}

function withGPU(name: string, body: (gpu: Gpu) => Promise<void>): void {
    test(name, async () => {
        if (!isGPUAvailable() || !magerie.gpu?.computeRoute) return skip(missing("gpu"))
        await body(createGPUContext()!)
    })
}

describe("Route", () => {
    test("waits for a cost", async () => {
        const outputs = await routeNode.execute({ ...ROUTE_DEFAULTS }, createMockContext({ nodeId: "route" }))
        expect(outputs.every(o => isWaiting(o.output))).toBe(true)
    })

    withGPU("on free ground the route is the straight line, kept as its two ends", async gpu => {
        const cost = packed(gpu, () => 0)
        try {
            const pts = points(native().computeRoute(cost, 4, 10, 60, 10, 0.05, 2, 0))
            expect(pts).toEqual([[4.5, 10.5], [60.5, 10.5]])
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("the line is drawn where the route runs, and nowhere else", async gpu => {
        const cost = picture(gpu, () => 0)
        try {
            const mask = await route(gpu, cost, { startX: share(4), startY: share(10), endX: share(60), endY: share(10) })
            expect(on(mask, 32, 10)).toBe(255)
            expect(on(mask, 32, 11)).toBe(255)
            expect(on(mask, 32, 14)).toBe(0)
            // Past the ends: nothing.
            expect(on(mask, 63, 10)).toBe(0)
            expect(on(mask, 0, 10)).toBe(0)
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("the Path output is the route's corners as shares of the picture", async gpu => {
        const cost = picture(gpu, () => 0)
        try {
            const { path } = await routeBoth(gpu, cost, { startX: share(4), startY: share(10), endX: share(60), endY: share(10) })
            expect(path).toEqual([{ x: share(4), y: share(10) }, { x: share(60), y: share(10) }])
            // A Detail half the picture: the same shares.
            const half = await routeBoth(gpu, cost, {
                startX: share(4), startY: share(10), endX: share(60), endY: share(10), detail: 32,
            })
            expect(half.path.length).toBe(2)
            expect(Math.abs(half.path[1].x - share(60))).toBeLessThan(1 / 32)
            // Walled off: an empty path, not an error.
            const ring = picture(gpu, (x, y) => Math.abs(Math.hypot(x - 48, y - 48) - 8) < 2 ? 255 : 0)
            try {
                const shut = await routeBoth(gpu, ring, { startX: share(4), startY: share(4), endX: share(48), endY: share(48), wallAt: 0.9 })
                expect(shut.path).toEqual([])
            } finally { gpu.releaseTexture(ring) }
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("a wall is crossed only at its gap", async gpu => {
        const cost = picture(gpu, wallWithGap)
        try {
            const mask = await route(gpu, cost, {
                startX: share(8), startY: share(10), endX: share(56), endY: share(10), wallAt: 0.9,
            })
            expect(gapCarries(mask)).toBe(true)
            for (let y = 0; y < 48; y++) expect(on(mask, 32, y)).toBe(0)
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("with no walls the same picture is only dear: a cheap step goes around, a dear one crosses", async gpu => {
        const cost = picture(gpu, hill)
        try {
            const around = await route(gpu, cost, {
                startX: share(2), startY: share(32), endX: share(61), endY: share(32), distanceCost: 0.01,
            })
            expect(on(around, 32, 32)).toBe(0)
            // Some row above or below the hill carries it at the middle column.
            let carried = false
            for (let y = 0; y < N; y++) if (on(around, 32, y) === 255) carried = true
            expect(carried).toBe(true)

            const wall = picture(gpu, wallWithGap)
            try {
                // The same wall, no Wall At: a step of 1 per spot over 3 spots
                // is cheaper than the long way to the gap.
                const through = await route(gpu, wall, {
                    startX: share(8), startY: share(10), endX: share(56), endY: share(10), distanceCost: 1,
                })
                expect(on(through, 32, 10)).toBe(255)
            } finally { gpu.releaseTexture(wall) }
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("an end walled off gives an empty route, not an error", async gpu => {
        const ring = (x: number, y: number) => Math.abs(Math.hypot(x - 48, y - 48) - 8) < 2 ? 255 : 0
        const cost = picture(gpu, ring)
        try {
            const mask = await route(gpu, cost, {
                startX: share(4), startY: share(4), endX: share(48), endY: share(48), wallAt: 0.9,
            })
            for (let y = 0; y < N; y += 3) for (let x = 0; x < N; x += 3) expect(on(mask, x, y)).toBe(0)
            const walls = packed(gpu, (x, y) => ring(x, y) / 255)
            try {
                expect(points(native().computeRoute(walls, 4, 4, 48, 48, 0.05, 0.9, 0)).length).toBe(0)
            } finally { gpu.releaseTexture(walls) }
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("a smaller Detail searches a smaller grid and still draws at full size", async gpu => {
        const cost = picture(gpu, wallWithGap)
        try {
            const mask = await route(gpu, cost, {
                startX: share(8), startY: share(10), endX: share(56), endY: share(10), wallAt: 0.9, detail: 32,
            })
            expect(mask.width).toBe(N)
            expect(gapCarries(mask)).toBe(true)
            for (let y = 0; y < 46; y++) expect(on(mask, 32, y)).toBe(0)
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("the async search and the in-place one draw the same line", async gpu => {
        const cost = picture(gpu, hill)
        try {
            const params = { startX: share(2), startY: share(40), endX: share(61), endY: share(20), distanceCost: 0.02, smooth: 0.5 }
            const a = await route(gpu, cost, params)
            const b = await route(gpu, cost, params, true)
            let same = true
            for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (on(a, x, y) !== on(b, x, y)) same = false
            expect(same).toBe(true)
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("Smooth straightens the search's 8-direction steps: on free ground, one straight run", async gpu => {
        const cost = packed(gpu, () => 0)
        try {
            // The search mixes diagonal and straight steps: corners.
            expect(points(native().computeRoute(cost, 4, 4, 60, 40, 0.05, 2, 0)).length).toBeGreaterThan(2)
            expect(points(native().computeRoute(cost, 4, 4, 60, 40, 0.05, 2, 0.5))).toEqual([[4.5, 4.5], [60.5, 40.5]])
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("a smoothed route never crosses a wall, and still takes the gap", async gpu => {
        const cost = packed(gpu, (x, y) => wallWithGap(x, y) / 255)
        try {
            const pts = points(native().computeRoute(cost, 8, 10, 56, 10, 0.05, 0.9, 1))
            expect(pts.length).toBeGreaterThan(2)
            let crossed = 0, throughGap = false
            for (let i = 1; i < pts.length; i++) {
                const [ax, ay] = pts[i - 1], [bx, by] = pts[i]
                const steps = Math.ceil(Math.hypot(bx - ax, by - ay) * 10)
                for (let k = 0; k <= steps; k++) {
                    const x = Math.floor(ax + (bx - ax) * k / steps), y = Math.floor(ay + (by - ay) * k / steps)
                    if (wallWithGap(x, y) > 0) crossed++
                    if (x === 32 && y >= 50 && y <= 55) throughGap = true
                }
            }
            expect(crossed).toBe(0)
            expect(throughGap).toBe(true)
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("a smoothed route still keeps off dear ground: it rounds the hill, not cuts it", async gpu => {
        const cost = packed(gpu, (x, y) => hill(x, y) / 255)
        try {
            const pts = points(native().computeRoute(cost, 2, 32, 61, 32, 0.01, 2, 1))
            // Rounded: more than the search's few corners would leave after straightening.
            expect(pts.length).toBeGreaterThan(3)
            let nearest = Infinity
            for (let i = 1; i < pts.length; i++) {
                const [ax, ay] = pts[i - 1], [bx, by] = pts[i]
                for (let k = 0; k <= 100; k++) {
                    const x = ax + (bx - ax) * k / 100, y = ay + (by - ay) * k / 100
                    nearest = Math.min(nearest, Math.hypot(x - 32.5, y - 32.5))
                }
            }
            // The hill's spots have centres under 14 from its middle: a line
            // that kept off them stays at least about 13 away.
            expect(nearest).toBeGreaterThan(13)
        } finally { gpu.releaseTexture(cost) }
    })

    withGPU("a cancelled search never answers", async gpu => {
        const cost = packed(gpu, hill)
        try {
            let answered = false
            const job = native().computeRouteAsync(cost, 2, 32, 61, 32, 0.01, 2, 0, () => { answered = true })
            expect(job).toBeGreaterThan(0)
            native().cancelRoute(job)
            // One left alone, started after it, answers: the cancelled one
            // has had its turn by then.
            const got: { points: ArrayBuffer | null; done: boolean } = { points: null, done: false }
            native().computeRouteAsync(cost, 2, 32, 61, 32, 0.01, 2, 0, p => { got.points = p; got.done = true })
            await settle("the second route search answers", () => got.done)
            expect(points(got.points).length).toBeGreaterThan(1)
            expect(answered).toBe(false)
        } finally { gpu.releaseTexture(cost) }
    })
})
