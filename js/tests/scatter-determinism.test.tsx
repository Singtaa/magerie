// Scatter gives one answer per input, every run (Record Mode replays a take's
// Scatter and expects the same bytes). On Windows the executors sweep saw
// scatter's out-image move between runs on one input: 15 single pixels where
// stamps overlap, RGB up to 3 off, alpha the same, late in a long full.
//
// The kernel's order is fixed by construction (each tile's list is compacted
// serially in instance order, csApplyScatter and the MSL twin), so the
// suspects are the float math giving two answers (driver recompiles of
// refactoring-allowed bytecode, #1130's class: csApplyScatter now compiles
// IEEE-strict) and a silent switch to the Windows native CPU fallback (gone:
// a failed dispatch returns false as on Metal, logs "[scatter] compute path
// failed", and the JS CPU path runs, warns and is counted, which the node
// case below asserts is 0).
//
// Each case runs one input hundreds of times in this process and compares the
// bytes of every run with the first. Heavy overlap, rotations, per-axis
// scales, partial opacity and a semi-transparent stamp put as many pixels as
// possible on a divide or a nearest-texel floor near a rounding step.

import { test, expect, describeIf, readTexture } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import { getNodeRegistry, SCATTER_INSTANCE_FLOATS } from "../src/nodes"
import { _kernelFallbackCountForTests, _resetKernelFallbackCountForTests } from "../src/nodes/testing"
import { createMockContext } from "./test-helpers"

type Gpu = NonNullable<ReturnType<typeof createGPUContext>>

const RUNS = 200
const S = 128

function fnv(data: Uint8Array): string {
    let h = 0x811c9dc5
    for (let i = 0; i < data.length; i++) {
        h ^= data[i]
        h = Math.imul(h, 0x01000193)
    }
    return (h >>> 0).toString(16)
}

/** A fixed stream of numbers in [0, 1). */
function stream(seed: number): () => number {
    let s = seed >>> 0
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0
        return s / 4294967296
    }
}

/** A 24 px stamp of varied colour with alpha from clear to opaque. */
function noisyStamp(): string {
    const size = 24
    const next = stream(7)
    const bytes = new Uint8Array(size * size * 4)
    for (let i = 0; i < bytes.length; i += 4) {
        bytes[i] = Math.floor(next() * 256)
        bytes[i + 1] = Math.floor(next() * 256)
        bytes[i + 2] = Math.floor(next() * 256)
        bytes[i + 3] = Math.floor(next() * 256)
    }
    const id = magerie.gpu!.createTextureFromRGBA(bytes, size, size)
    if (!id) throw new Error("createTextureFromRGBA failed")
    return id
}

/** 200 overlapping copies: any rotation, per-axis scale, opacity, tint. */
function instances(): number[] {
    const next = stream(1132)
    const flat: number[] = []
    for (let i = 0; i < 200; i++) {
        const r = new Array<number>(SCATTER_INSTANCE_FLOATS).fill(0)
        r[0] = next() * S; r[1] = next() * S
        r[2] = 0.6 + next() * 1.4
        r[3] = next() * Math.PI * 2
        r[4] = 0.3 + next() * 0.7
        r[5] = (i & 255) / 255; r[6] = ((i >> 8) & 255) / 255; r[7] = 1
        r[8] = 0.6 + next() * 1.4
        r[9] = 0.5 + next() * 0.5; r[10] = 0.5 + next() * 0.5; r[11] = 0.5 + next() * 0.5
        flat.push(...r)
    }
    return flat
}

/** Runs whose bytes differ from the first run's, as "run: diff". */
function drifted(prints: string[]): string[] {
    return prints.flatMap((p, i) => (p === prints[0] ? [] : [`run ${i + 1}: ${p}`]))
}

/** How many pixels of `b` differ from `a`, and the largest step per channel. */
function diffOf(a: Uint8Array, b: Uint8Array): string {
    let n = 0
    const maxD = [0, 0, 0, 0]
    for (let i = 0; i < a.length; i += 4) {
        let differ = false
        for (let k = 0; k < 4; k++) {
            const d = Math.abs(a[i + k] - b[i + k])
            if (d > 0) differ = true
            maxD[k] = Math.max(maxD[k], d)
        }
        if (differ) n++
    }
    return `${n} px, max RGBA step ${maxD.join("/")}`
}

function kernelRuns(wrap: boolean): { prints: string[]; diffs: string[]; covered: number } {
    const gpu = createGPUContext() as Gpu
    const stamp = noisyStamp()
    const flat = instances()
    const prints: string[] = []
    const diffs: string[] = []
    let first: Uint8Array | undefined
    let covered = 0
    for (let run = 0; run < RUNS; run++) {
        const res = gpu.applyScatter(stamp, S, S, flat, 0.1, 0.2, 0.3, 0.25, 0, wrap)
        if (!res) throw new Error(`applyScatter failed on run ${run + 1}`)
        const img = readTexture(res.imageId)
        const id = readTexture(res.idId)
        prints.push(`${fnv(img.data)}/${fnv(id.data)}`)
        if (!first) {
            first = new Uint8Array(img.data)
            for (let i = 3; i < first.length; i += 4) if (first[i] > 64) covered++
        } else if (prints[run] !== prints[0]) {
            diffs.push(`run ${run + 1}: ${diffOf(first, img.data)}`)
        }
        gpu.releaseTexture(res.imageId)
        gpu.releaseTexture(res.idId)
    }
    gpu.releaseTexture(stamp)
    return { prints, diffs, covered }
}

describeIf(isGPUAvailable(), "scatter determinism - one input, one answer, every run", () => {
    test(`the kernel, clamped edges: ${RUNS} runs give the same bytes`, () => {
        const { prints, diffs, covered } = kernelRuns(false)
        // Liveness: the copies cover most of the canvas.
        expect(covered).toBeGreaterThan(S * S / 2)
        if (diffs.length > 0) console.log(`[scatter-determinism] clamp: ${diffs.join("; ")}`)
        expect(drifted(prints)).toEqual([])
    })

    test(`the kernel, wrapped edges: ${RUNS} runs give the same bytes`, () => {
        const { prints, diffs, covered } = kernelRuns(true)
        expect(covered).toBeGreaterThan(S * S / 2)
        if (diffs.length > 0) console.log(`[scatter-determinism] wrap: ${diffs.join("; ")}`)
        expect(drifted(prints)).toEqual([])
    })

    test(`the node: ${RUNS} runs give the same bytes, never off the kernel`, async () => {
        // The executors sweep's path: the node's GPU kernel, its out-random
        // pass, and the JS CPU fallback if the kernel ever gives nothing,
        // which this test counts (its bytes are not the kernel's).
        const gpu = createGPUContext() as Gpu
        const stamp = noisyStamp()
        const def = getNodeRegistry().get("scatter")!
        const params = { ...def.getDefaultParams(), count: 60, width: S, height: S }
        const ctx = createMockContext({
            gpu,
            outputSize: { width: S, height: S },
            getInput: (port: string) => (port === "in-image"
                ? { type: "image", handle: { id: "stamp", width: 24, height: 24, refCount: 1, textureId: stamp, isGPU: true as const } }
                : null),
        })
        _resetKernelFallbackCountForTests()
        const prints: string[] = []
        for (let run = 0; run < RUNS; run++) {
            const outs = await def.execute(params as never, ctx)
            const parts: string[] = []
            for (const portId of ["out-image", "out-id", "out-random"]) {
                const o = outs.find(p => p.portId === portId)?.output
                if (!o || o.type !== "image" || !o.handle.isGPU) throw new Error(`run ${run + 1}: ${portId} is not a GPU image`)
                parts.push(fnv(readTexture(o.handle.textureId).data))
            }
            prints.push(parts.join("/"))
            for (const o of outs) if (o.output.type === "image" && o.output.handle.isGPU) gpu.releaseTexture(o.output.handle.textureId)
        }
        gpu.releaseTexture(stamp)
        expect(_kernelFallbackCountForTests()).toBe(0)
        expect(drifted(prints)).toEqual([])
    })
})
