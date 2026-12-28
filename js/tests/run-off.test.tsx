// Run-off (#1400, docs/design/run-off.md section 9): stains where water runs,
// from a height. Each test builds a small height in JS, runs the node's real
// executor on the GPU and reads the outputs back. Rows count down the
// picture, so "below a lip" is a larger y. The same numeric assertions run on
// Metal and on D3D11, one oracle for both platforms' kernels:
// @js-twin filters/runOff/kernels

import { describe, test, expect, skip, missing, readTexture } from "./framework"
import type { Pixels } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext, NodeOutput } from "../src/pipeline"
import { runOffNode, RUN_OFF_DEFAULTS } from "../src/nodes/filters/runOff"
import type { RunOffParams } from "../src/node-types"
import { createMockContext, isWaiting } from "./test-helpers"

const N = 128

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

function image(textureId: string, tiles = false): NodeOutput {
    return { type: "image", handle: { id: textureId, width: N, height: N, refCount: 1, textureId, isGPU: true, ...(tiles ? { tiles: true } : {}) } } as NodeOutput
}

interface Run { stains: Pixels; pools: Pixels }

/** Runs the executor and reads every output back (0..1 in `.v(x, y)`). */
async function runOff(gpu: GPUContext, height: string, params: Partial<RunOffParams>, start?: string, tiles = false): Promise<Run> {
    const outputs = await runOffNode.execute({ ...RUN_OFF_DEFAULTS, ...params }, createMockContext({
        nodeId: "runoff",
        gpu,
        outputSize: { width: N, height: N },
        getInput: (port: string) => port === "in-image" ? image(height, tiles) : (port === "in-start" && start ? image(start) : null),
    }))
    const read = (port: string): Pixels => {
        const out = outputs.find(o => o.portId === port)?.output
        if (!out || out.type !== "image" || !out.handle.isGPU) throw new Error(`run-off: ${port} gave ${out?.type}`)
        const pixels = readTexture(out.handle.textureId)
        gpu.releaseTexture(out.handle.textureId)
        return pixels
    }
    return { stains: read("out-stains"), pools: read("out-pools") }
}

const v = (p: Pixels, x: number, y: number): number => p.at(x, y).r / 255

/** A level ledge: high above row `lip`, low from it down. */
const ledge = (lip: number, hi = 200, lo = 100) => (_x: number, y: number) => y < lip ? hi : lo

/** No Gather, no Spread, no pool: the streaks alone, an even sheet off every
 *  lip, so Stains is the streaks. */
const PLAIN: Partial<RunOffParams> = { gather: 0, spread: 0, poolSize: 0 }

function withGPU(name: string, body: (gpu: Gpu) => Promise<void>): void {
    test(name, async () => {
        if (!isGPUAvailable() || !magerie.gpu) return skip(missing("gpu"))
        await body(createGPUContext()!)
    })
}

describe("Run-off: streaks", () => {
    withGPU("a ledge streaks below its lip, never above, and fades to 5% at Length", async gpu => {
        const h = picture(gpu, ledge(40))
        try {
            const { stains: streaks } = await runOff(gpu, h, { ...PLAIN, length: 0.25 })
            // Length 25% of 128 is 32 rows. The lip is rows 38 and 39.
            // Two rows on: 0.05^(2/32) = 0.83.
            expect(v(streaks, 64, 41)).toBeGreaterThan(0.8)
            const atLength = v(streaks, 64, 39 + 32)
            expect(atLength).toBeGreaterThan(0.02)
            expect(atLength).toBeLessThan(0.09)
            expect(v(streaks, 64, 39 + 16)).toBeGreaterThan(atLength * 2)
            for (const y of [5, 20, 35]) expect(v(streaks, 64, y)).toBeLessThan(0.01)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("Threshold: 8-bit terraces start nothing at 0.02 and a streak under each at 0.005", async gpu => {
        // Steps of 4/255 every 8 rows, the terraces of an 8-bit height.
        const h = picture(gpu, (_x, y) => 200 - 4 * Math.floor(y / 8))
        try {
            const quiet = await runOff(gpu, h, { ...PLAIN, threshold: 0.02 })
            const loud = await runOff(gpu, h, { ...PLAIN, threshold: 0.005 })
            let quietMax = 0
            for (let y = 0; y < N; y++) quietMax = Math.max(quietMax, v(quiet.stains, 64, y))
            expect(quietMax).toBeLessThan(0.02)
            // Under the lips at rows 7, 15, 23 ... each next terrace is stained.
            for (const y of [9, 17, 49]) expect(v(loud.stains, 64, y)).toBeGreaterThan(0.5)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("Gather: the water drains to a notch in the lip and leaves there", async gpu => {
        // A 4 px notch, 20 lower, in the top face just above the lip.
        const h = picture(gpu, (x, y) => y >= 40 ? 100 : (y >= 32 && x >= 62 && x < 66 ? 180 : 200))
        try {
            const gathered = await runOff(gpu, h, { ...PLAIN, gather: 1 })
            const even = await runOff(gpu, h, { ...PLAIN, gather: 0 })
            // The notch streams; beside it, within the gather reach, the lip
            // is dry: its water went to the notch.
            // Three rows under the lip: 0.05^(3/32) = 0.75 from a full source.
            expect(v(gathered.stains, 63, 42)).toBeGreaterThan(0.6)
            expect(v(gathered.stains, 59, 42)).toBeLessThan(0.05)
            expect(v(gathered.stains, 68, 42)).toBeLessThan(0.05)
            // At Gather 0 the lip is even again.
            expect(Math.abs(v(even.stains, 63, 50) - v(even.stains, 20, 50))).toBeLessThan(0.03)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("Gather parts a level lip into streaks at Seed's places; Seed moves them, the same Seed keeps them", async gpu => {
        const h = picture(gpu, ledge(40))
        try {
            const params = { ...PLAIN, gather: 1 }
            const a = await runOff(gpu, h, { ...params, seed: 1 })
            const again = await runOff(gpu, h, { ...params, seed: 1 })
            const b = await runOff(gpu, h, { ...params, seed: 2 })
            const row = (r: Run) => Array.from({ length: N }, (_, x) => v(r.stains, x, 44))
            const ra = row(a), rb = row(b), r2 = row(again)
            expect(Math.max(...ra) - Math.min(...ra)).toBeGreaterThan(0.4)
            expect(ra.reduce((s, x, i) => s + Math.abs(x - r2[i]), 0)).toBe(0)
            expect(ra.reduce((s, x, i) => s + Math.abs(x - rb[i]), 0) / N).toBeGreaterThan(0.05)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("Spread widens a streak as it runs, and 0 keeps it straight", async gpu => {
        const flat = picture(gpu, () => 128)
        // A 3 px dot of Start near the top.
        const dot = picture(gpu, (x, y) => x >= 63 && x < 66 && y >= 10 && y < 13 ? 255 : 0)
        try {
            const width = (r: Run, y: number) => {
                let n = 0
                for (let x = 0; x < N; x++) if (v(r.stains, x, y) > 0.1) n++
                return n
            }
            const straight = await runOff(gpu, flat, { ...PLAIN, spread: 0, length: 0.5 }, dot)
            const fan = await runOff(gpu, flat, { ...PLAIN, spread: 1, length: 0.5 }, dot)
            expect(width(straight, 15)).toBe(3)
            expect(width(straight, 45)).toBe(3)
            expect(width(fan, 45)).toBeGreaterThan(width(fan, 15) + 4)
        } finally { gpu.releaseTexture(flat); gpu.releaseTexture(dot) }
    })

    withGPU("two lips one above the other: below both, the stain is the nearer one's, not their sum", async gpu => {
        // Lips at rows 48-49 and 58-59.
        const two = picture(gpu, (_x, y) => y < 50 ? 250 : (y < 60 ? 180 : 100))
        const one = picture(gpu, ledge(60, 180))
        try {
            const both = await runOff(gpu, two, PLAIN)
            const lower = await runOff(gpu, one, PLAIN)
            // Liveness: the upper lip's streak reaches the lower lip's rows.
            expect(v(both.stains, 64, 55)).toBeGreaterThan(0.5)
            // Row 75, where nothing clamps: the lower lip's 0.22 alone; a sum
            // would add the upper lip's 0.09.
            expect(v(lower.stains, 64, 75)).toBeGreaterThan(0.15)
            expect(Math.abs(v(both.stains, 64, 75) - v(lower.stains, 64, 75))).toBeLessThan(3 / 255)
        } finally { gpu.releaseTexture(two); gpu.releaseTexture(one) }
    })
})

describe("Run-off: pools, Start, Angle, Edges", () => {
    withGPU("a pool band sits under the lip, Pool Size deep", async gpu => {
        const h = picture(gpu, ledge(40))
        try {
            const { pools } = await runOff(gpu, h, { ...PLAIN, poolSize: 0.03 })
            // 3% of 128 is about 4 rows: full for the first half, gone by 4.
            expect(v(pools, 64, 41)).toBeGreaterThan(0.9)
            expect(v(pools, 64, 39 + 5)).toBeLessThan(0.05)
            expect(v(pools, 64, 39 + 12)).toBeLessThan(0.05)
            expect(v(pools, 64, 30)).toBeLessThan(0.01)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("a small lip pools faint grime, a deep one full; Pool Size 0 pools none", async gpu => {
        // Falls of 0.08 (four thresholds) on the left, 0.39 on the right.
        const h = picture(gpu, (x, y) => y < 40 ? (x < 64 ? 120 : 200) : 100)
        try {
            const { pools } = await runOff(gpu, h, { ...PLAIN, poolSize: 0.03 })
            const none = await runOff(gpu, h, { ...PLAIN, poolSize: 0 })
            const deep = v(pools, 96, 41), small = v(pools, 32, 41)
            expect(deep).toBeGreaterThan(0.9)
            expect(small).toBeGreaterThan(0.3)
            expect(small).toBeLessThan(0.65)
            expect(v(none.pools, 96, 41)).toBeLessThan(0.01)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("Start: a line of mask on a flat height streaks from it", async gpu => {
        const flat = picture(gpu, () => 128)
        const line = picture(gpu, (x, y) => y === 20 && x >= 20 && x < 100 ? 255 : 0)
        try {
            const r = await runOff(gpu, flat, PLAIN, line)
            const none = await runOff(gpu, flat, PLAIN)
            expect(v(r.stains, 60, 26)).toBeGreaterThan(0.5)
            expect(v(r.stains, 60, 10)).toBeLessThan(0.01)
            expect(v(r.stains, 10, 30)).toBeLessThan(0.01)
            expect(v(none.stains, 60, 30)).toBeLessThan(0.01)
        } finally { gpu.releaseTexture(flat); gpu.releaseTexture(line) }
    })

    withGPU("Angle 90 runs the streaks to the right", async gpu => {
        // High on the left, low on the right: a lip only when down is right.
        const h = picture(gpu, x => x < 64 ? 200 : 100)
        try {
            const side = await runOff(gpu, h, { ...PLAIN, angle: 90 })
            const down = await runOff(gpu, h, { ...PLAIN, angle: 0 })
            expect(v(side.stains, 66, 64)).toBeGreaterThan(0.7)
            expect(v(side.stains, 56, 64)).toBeLessThan(0.01)
            expect(v(down.stains, 70, 64)).toBeLessThan(0.01)
        } finally { gpu.releaseTexture(h) }
    })

    withGPU("on Wrap a streak leaving the foot comes back in at the top; on Clamp it does not", async gpu => {
        const h = picture(gpu, ledge(100))
        try {
            const wrap = await runOff(gpu, h, { ...PLAIN, length: 0.5, edges: "wrap" })
            const clamp = await runOff(gpu, h, { ...PLAIN, length: 0.5, edges: "clamp" })
            // Row 5 is 34 rows on from the lip round the edge: about 0.2 left.
            expect(v(wrap.stains, 64, 5)).toBeGreaterThan(0.1)
            expect(v(clamp.stains, 64, 5)).toBeLessThan(0.01)
            // A Tile input picks Wrap on Auto.
            const auto = await runOff(gpu, h, { ...PLAIN, length: 0.5 }, undefined, true)
            expect(v(auto.stains, 64, 5)).toBeGreaterThan(0.1)
        } finally { gpu.releaseTexture(h) }
    })
})

describe("Run-off: the node", () => {
    withGPU("runs with no readback and gives two opaque outputs", async gpu => {
        const h = picture(gpu, ledge(40))
        let readbacks = 0
        const counting = new Proxy(gpu, {
            get(target, key, receiver) {
                if (key === "readbackTexture") readbacks++
                return Reflect.get(target, key, receiver)
            },
        })
        try {
            const outputs = await runOffNode.execute({ ...RUN_OFF_DEFAULTS }, createMockContext({
                gpu: counting, outputSize: { width: N, height: N },
                getInput: (port: string) => port === "in-image" ? image(h) : null,
            }))
            expect(readbacks).toBe(0)
            expect(outputs.map(o => o.portId)).toEqual(["out-stains", "out-pools"])
            for (const o of outputs) {
                if (o.output.type !== "image" || !o.output.handle.isGPU) throw new Error(`${o.portId}: ${o.output.type}`)
                // Liveness for the absence claim above: the outputs are real.
                expect(readTexture(o.output.handle.textureId).at(64, 41).a).toBe(255)
                gpu.releaseTexture(o.output.handle.textureId)
            }
        } finally { gpu.releaseTexture(h) }
    })

    test("with no GPU every output says so", async () => {
        const outputs = await runOffNode.execute({ ...RUN_OFF_DEFAULTS }, createMockContext({
            getInput: () => ({ type: "image", handle: { id: "c", width: 4, height: 4, refCount: 1, isGPU: false, data: new Uint8ClampedArray(64) } } as unknown as NodeOutput),
        }))
        expect(outputs.length).toBe(2)
        for (const o of outputs) expect(o.output.type === "error" && o.output.message).toBe("Run-off needs the GPU")
    })

    test("four dials on its face, Seed among them; the rest in one closed group", () => {
        const params = runOffNode.parameters
        const face = Object.keys(params).filter(k => !(params as Record<string, { group?: string }>)[k].group)
        expect(face).toEqual(["length", "spread", "strength", "seed"])
        const groups = new Set(Object.values(params as Record<string, { group?: string }>).map(p => p.group).filter(Boolean))
        expect([...groups]).toEqual(["More"])
        expect(runOffNode.parameterGroups?.More?.collapsed).toBe(true)
    })
})

// #1402: nothing on its height input is a wait, not a red chip.
describe("Run-off with nothing on its height input", () => {
    test("waits for in-image on both outputs", async () => {
        const outs = await runOffNode.execute({ ...RUN_OFF_DEFAULTS }, createMockContext({ getInput: () => null }))
        expect(outs.map(o => `${o.portId} ${isWaiting(o.output) ? (o.output as { waitingFor?: string[] }).waitingFor!.join(",") : o.output.type}`))
            .toEqual(["out-stains in-image", "out-pools in-image"])
    })
})
