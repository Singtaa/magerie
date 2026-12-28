// #1130: the same dabs paint the same pixels however they are split into dab
// batches. A live stroke's frames cut its dabs into batches wherever they
// fall, so a replay (or the same stroke on a busier frame) batches them
// differently; the stroke buffer must not care. Held on the 16F stroke buffer
// itself, before the commit rounds it to 8 bits: a split that moves a float
// by one 16F step crosses an 8-bit step only now and then, which is how the
// Record Mode take sweep saw it (one lone pixel, about a run in four).
//
// On Windows the single-dab and fused stamps are separate kernels; with the
// driver free to rewrite their float math (no IEEE strictness), an ink tip
// landed one 16F step off on a few texels depending on the split.

import { describeIf, test, expect, skip, runState } from "./framework"
import { brushSettingsToCanvasStrokeOpts } from "../src/canvas"
import type { BrushSettings } from "../src/brush"
import { bytesOf } from "./test-helpers/dragBoard"

const W = 512
const H = 512
const N = 120

type Handle = NonNullable<ReturnType<NonNullable<typeof magerie.canvas>["create"]>>
interface Dab { x: number; y: number; r: number; o: number; rot: number }

function lcg(seed: number): () => number {
    let s = seed >>> 0
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0
        return s / 4294967296
    }
}

/** A wandering stroke of take-sized dabs, each turned to its heading. */
function stroke(seed: number): Dab[] {
    const rnd = lcg(seed)
    const out: Dab[] = []
    let x = 100 + rnd() * 300
    let y = 100 + rnd() * 300
    let a = rnd() * Math.PI * 2
    for (let i = 0; i < N; i++) {
        a += (rnd() - 0.5) * 0.4
        const r = 14 + rnd() * 10
        x = Math.min(W - 40, Math.max(40, x + Math.cos(a) * r * 0.3))
        y = Math.min(H - 40, Math.max(40, y + Math.sin(a) * r * 0.3))
        out.push({ x, y, r, o: 0.5 + 0.5 * rnd(), rot: a })
    }
    return out
}

/** How the stroke's dabs reach the canvas: 0 = no batches (each dab stamps
 *  as it comes), otherwise this many dabs a batch. */
const SPLITS: [string, number][] = [
    ["no batches", 0],
    ["a batch per dab", 1],
    ["batches of 3", 3],
    ["one batch", N],
]

/** The stroke buffer's bits, and the committed layer's 8-bit digest. */
interface Painted { buffer: Uint32Array; layer: string }

function paint(dabs: Dab[], split: number, settings: BrushSettings): Painted {
    const handle: Handle = magerie.canvas!.create(W, H)!
    try {
        const layer = handle.addLayer()
        expect(handle.beginStroke(layer, brushSettingsToCanvasStrokeOpts(settings))).toBe(true)
        if (split === 0) {
            for (const d of dabs) handle.dab(d.x, d.y, d.r, d.o, d.rot)
        } else {
            for (let i = 0; i < dabs.length; i += split) {
                handle.beginDabBatch()
                for (let j = i; j < Math.min(dabs.length, i + split); j++) handle.dab(dabs[j].x, dabs[j].y, dabs[j].r, dabs[j].o, dabs[j].rot)
                handle.endDabBatch()
            }
        }
        const read = handle.strokeBufferForTests()
        if (!read) throw new Error("no stroke buffer mid-stroke")
        // The bits, so -0 and NaN compare as stored.
        const buffer = new Uint32Array(read.data.buffer.slice(read.data.byteOffset, read.data.byteOffset + read.data.byteLength))
        handle.commitStroke()
        return { buffer, layer: bytesOf(handle.layerTextureId(layer)) }
    } finally {
        handle.release()
    }
}

/** Pixels the stroke reached: its alpha is above 0. */
function inked(buffer: Uint32Array): number {
    let n = 0
    for (let p = 3; p < buffer.length; p += 4) if (buffer[p] !== 0) n++
    return n
}

/** Texel channels that differ, and the first one. */
function differ(a: Uint32Array, b: Uint32Array): { count: number; first: string } {
    let count = 0
    let first = ""
    for (let i = 0; i < a.length; i++) {
        if (a[i] === b[i]) continue
        count++
        if (!first) first = `pixel ${Math.floor(i / 4) % W},${Math.floor(i / 4 / W)}`
    }
    return { count, first }
}

const TIPS: [string, string | undefined][] = [
    ["round", undefined],
    ["hard tip", "assets/brush-shapes/hard.png"],
    ["ink tip", "assets/brush-shapes/ink.jpg"],
]

// Metal shader validation (test.sh --shader-validation) builds the stamp
// kernels instrumented, and there the single-dab and fused kernels part by a
// 16F step on a few texels, every run (round and ink tip, the gate on
// 69732af91); the same tree without it is green. The property held here is the
// shipped kernels', so that run skips, and mustRun has the merge want a normal
// full of the same tree that passed (#934).
const SPLIT = { mustRun: "#1130: the shipped stamp kernels paint the same however a stroke batches" }

describeIf(!!magerie.canvas && !!magerie.gpu, "a stroke's dabs paint the same bytes however they batch (#1130)", () => {
    for (const [tip, shapeTexturePath] of TIPS) {
        test(`${tip}: no batches, a batch per dab, batches of 3 and one batch leave the same stroke buffer`, SPLIT, () => {
            if (magerie.getenv?.("MTL_SHADER_VALIDATION") === "1") return skip(runState("shader validation", "Metal shader validation builds the stamp kernels instrumented"))
            const settings: BrushSettings = { size: 40, color: { r: 1, g: 0, b: 0 }, opacity: 1, spacing: 0.15, blendMode: "normal", shapeTexturePath }
            const dabs = stroke(7919)
            const [ref, ...rest] = SPLITS.map(([, split]) => paint(dabs, split, settings))
            // Liveness: the stroke inked a good part of the canvas.
            expect(inked(ref.buffer)).toBeGreaterThan(5000)
            rest.forEach((r, i) => {
                const name = `${tip}, ${SPLITS[i + 1][0]} vs ${SPLITS[0][0]}`
                const buf = differ(ref.buffer, r.buffer)
                expect(`${name}: stroke buffer ${buf.count} texel channels differ${buf.first ? `, first at ${buf.first}` : ""}`)
                    .toBe(`${name}: stroke buffer 0 texel channels differ`)
                expect(`${name}: layer ${r.layer}`).toBe(`${name}: layer ${ref.layer}`)
            })
        })
    }
})
