// SL parity with OneJS (docs/archive/design/sl-node-design.md section 4): the same `.sl`
// drawn by Magerie's kernel matches what a Linear OneJS game stores.
//
// The goldens ship in the pinned package (`onejs-sl/goldens.json`): every
// corpus fixture drawn at 64 x 64 into an rgba8unorm-srgb target on WebGPU
// and WebGL2 (which agree within 1/255), sampled on a 16 x 16 grid at
// x = 2 + 4i, y = 2 + 4j, rows from the top, straight alpha. Magerie renders
// the same program with its own kernel on the real GPU (Metal here, HLSL on
// Windows) and compares within 2/255 per channel. A fixture the goldens mark
// `exact` (onejs-sl 0.1.12: hex.sl, probe-hash.sl) is compared at 0/255.
//
// The hash probes (goldens.json `probes`, onejs-sl 0.1.12) hold the library's
// two hashes to the bit in Magerie's own compilers: each probe is a function
// of one pixel of a 64 x 64 frame, run here in the same kernel frame and with
// the same library text a Shader node gets. It draws three of a hash's bits
// per pixel as channels of exactly 0 or 1; every pixel must match.
//
// The comparison is PREMULTIPLIED, the form Magerie stores: the golden's
// straight colour is multiplied by its alpha and set against the stored byte.
// For an opaque pixel that is the straight comparison. For a translucent one
// it weighs a colour error the way compositing does, and it does not ask for
// colour that no premultiplied 8-bit store keeps: ember.sl's (8, 1, 0) at
// alpha 15 premultiplies to 0.47, which stores as 0, and unpremultiplying that
// read back would call a correct pixel 8 levels off.
//
// A program that reads at a mip level (tex2Dlod) is bound its input's chain
// after the plain inputs, as the executor does. The goldens' texture has
// AUTHORED levels 1 to 3 (goldens.json `texture`: one solid colour each, so
// lod.sl shows which level a band read), which no filter would make, so the
// chain here is built with them in place of the generated ones. A slot
// declared `edge` (onejs-sl 0.9.2, lod-alpha.sl) gets the goldens' second
// texture, whose four levels are each one colour with alpha.
//
// A STEPPED fixture (onejs-sl 0.7.0: counter, drift, frame-delta, trail reads
// `previous`, `frame` or `deltaTime`) is drawn as goldens.json `steps` says:
// 8 frames, frame k at time k / 30 with deltaTime 1 / 30 (0 on frame 0), the
// history starting clear. It runs through the Shader node's own executor with
// the engine's fixed step at 1 / 30, as a bake drives it, so the frame
// bookkeeping and the RGBA16F history are the node's, not a copy of them.
// `frames` holds the picture's samples at frames 0, 1 and 7; `history` the
// raw history's, as floats, read back exactly (gpu.readbackTextureFloat). A
// fixture marked `historyExact` holds its history to the bit; trail.sl is
// held within 1/255.

// @js-twin generators/sl/kernel
// This suite is the Shader kernel's cross-platform fixture: Mac (MSL) and
// Windows (HLSL) are each held to the same goldens within 2/255, so the two
// dialects cannot drift apart without one of them failing here.

import { describe, describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable } from "../src/pipeline"
import type { GPUContext } from "../src/pipeline"
import { compileSL } from "../src/sl"
import type { SLProgram } from "../src/sl"
import { slKernel } from "../src/nodes/generators/sl"
import { slMipChain } from "../src/nodes/generators/sl/mipChain"
import { executeSL } from "../src/nodes/generators/sl/execute"
import { createMockContext } from "./test-helpers"
import { defineFilterKernel } from "../src/nodes/_kernel"
import { emitLibrary } from "onejs-sl/emit/hlsl-body"
import goldens from "onejs-sl/goldens.json"

interface GoldenFixture {
    hash: string
    source: string
    /** Drawn at goldens.times; absent on a stepped fixture. */
    samples?: Record<string, number[]>
    /** A stepped fixture: the picture's samples at each of goldens.stepFrames,
     *  and the raw history's, as floats. */
    frames?: Record<string, number[]>
    history?: Record<string, number[]>
    historyExact?: boolean
    /** Compared at 0/255, not within the usual tolerance. */
    exact?: boolean
}

interface GoldenProbe {
    /** The probe function, and how to call it on `pixel`. */
    entry: string
    call: string
    /** The probe code in the HLSL/Metal shared subset; it calls the library. */
    hlsl: string
    /** One octal digit per pixel, rows from the top: 4r + 2g + b. */
    bits: string
}

const FIXTURES = goldens.fixtures as unknown as Record<string, GoldenFixture>
const SIZE = 64
const GRID = 16
const TOLERANCE = 2

/** The texture every sampled slot gets (goldens.json `texture`): 8 x 8,
 *  texel (x, y) with y from the top = (32x + 16, 32y + 16, (x + y) even ?
 *  200 : 40, 255), stored sRGB. Opaque, so premultiplied is the same bytes. */
function goldenTexture(gpu: GPUContext): string {
    const bytes = new Uint8Array(8 * 8 * 4)
    for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
            const i = (y * 8 + x) * 4
            bytes[i] = 32 * x + 16
            bytes[i + 1] = 32 * y + 16
            bytes[i + 2] = (x + y) % 2 === 0 ? 200 : 40
            bytes[i + 3] = 255
        }
    }
    return gpu.createTextureFromRGBA(bytes, 8, 8)
}

/** A size x size texture of one straight sRGB colour, stored premultiplied
 *  as Magerie stores every image. */
function solidTexture(gpu: GPUContext, size: number, rgba: number[]): { textureId: string; width: number; height: number } {
    const a = rgba[3] / 255
    const bytes = new Uint8Array(size * size * 4)
    for (let i = 0; i < size * size; i++) bytes.set([Math.round(rgba[0] * a), Math.round(rgba[1] * a), Math.round(rgba[2] * a), rgba[3]], i * 4)
    return { textureId: gpu.createTextureFromRGBA(bytes, size, size), width: size, height: size }
}

/** The goldens' authored mip levels 1 to 3: 4 x 4, 2 x 2 and 1 x 1, each
 *  one opaque sRGB colour. */
const AUTHORED_LEVELS = [
    { size: 4, rgba: [224, 64, 32, 255] },
    { size: 2, rgba: [32, 224, 64, 255] },
    { size: 1, rgba: [64, 32, 224, 255] },
]

/** A slot declared `edge` gets the goldens' edge texture instead (onejs-sl
 *  0.9.2, lod-alpha.sl): 8 x 8, its levels 0 to 3 each one colour with
 *  straight alpha: transparent black, opaque, half transparent, transparent
 *  white. Stored premultiplied, the white under zero alpha is 0, which the
 *  premultiplied comparison weighs as nothing. */
const EDGE_LEVELS = [
    { size: 8, rgba: [0, 0, 0, 0] },
    { size: 4, rgba: [224, 64, 32, 255] },
    { size: 2, rgba: [32, 224, 64, 128] },
    { size: 1, rgba: [255, 255, 255, 0] },
]

/** An 8 x 8 level 0's mip chain with `authored` as its levels 1 to 3. The
 *  caller releases it. */
function goldenMipChain(gpu: GPUContext, level0: string, authored: ReadonlyArray<{ size: number; rgba: number[] }>): string {
    const levels = authored.map(({ size, rgba }) => solidTexture(gpu, size, rgba))
    try {
        return slMipChain(gpu, { textureId: level0, width: 8, height: 8 }, levels)
    } finally {
        for (const l of levels) gpu.releaseTexture(l.textureId)
    }
}

/** Each uniform's declared default in its float4 slot. A colour uniform's
 *  default is sRGB as written; its reads convert it in the program. */
function defaultUniforms(program: SLProgram): number[] {
    const blob: number[] = []
    for (const u of program.uniforms) {
        for (let c = 0; c < 4; c++) blob.push(u.value[c] ?? 0)
    }
    return blob
}

interface Mismatch { x: number; y: number; channel: number; got: number; want: number }

/** The worst sample against the premultiplied golden grid, or null when all
 *  are within tolerance. `pixels` is the premultiplied RGBA8 readback, rows
 *  from the top. */
function compareGrid(pixels: Uint8Array, golden: number[], tolerance: number): { worst: Mismatch | null; maxDiff: number } {
    let worst: Mismatch | null = null
    let maxDiff = 0
    for (let j = 0; j < GRID; j++) {
        for (let i = 0; i < GRID; i++) {
            const x = 2 + 4 * i
            const y = 2 + 4 * j
            const p = (y * SIZE + x) * 4
            const g = (j * GRID + i) * 4
            const wantAlpha = golden[g + 3]
            for (let c = 0; c < 4; c++) {
                const got = pixels[p + c]
                const want = c === 3 ? wantAlpha : (golden[g + c] * wantAlpha) / 255
                const diff = Math.abs(got - want)
                if (diff > maxDiff) maxDiff = diff
                if (diff > tolerance && (!worst || diff > Math.abs(worst.got - worst.want))) {
                    worst = { x, y, channel: c, got, want: Math.round(want * 10) / 10 }
                }
            }
        }
    }
    return { worst, maxDiff }
}

describe("SL parity: the goldens match the pinned package", () => {
    test("every fixture compiles in QuickJS to the hash its golden was drawn from", () => {
        const names = Object.keys(FIXTURES)
        // 70 since onejs-sl 0.5.0 (the control-flow corpus: early-return, loop-break,
        // loop-cap, loop-uniform, switch, int-ops, lod and others); 74 since
        // 0.7.0 (the stepped corpus: counter, drift, frame-delta, trail); 81
        // since 0.9.1 (lod-frac, the IR 6 texture corpus, uniforms-64 and
        // select-extremes); 82 since 0.9.2 (lod-alpha).
        expect(names.length).toBe(82)
        for (const name of names) {
            const r = compileSL(FIXTURES[name].source)
            if (!r.ok) throw new Error(`${name}: ${r.error.message}`)
            expect(`${name} ${r.program.hash}`).toBe(`${name} ${FIXTURES[name].hash}`)
        }
    })
})

describeIf(isGPUAvailable(), "SL parity: Magerie's kernel draws what a Linear OneJS game stores", () => {
    for (const [name, fixture] of Object.entries(FIXTURES)) {
        if (fixture.frames) continue
        test(name, () => {
            const compiled = compileSL(fixture.source)
            if (!compiled.ok) throw new Error(compiled.error.message)
            const program = compiled.program
            const built = slKernel(program)
            if (!built.ok) throw new Error(built.error)

            const gpu = createGPUContext()!
            const isEdge = (slot: number) => program.textures[slot].name === "edge"
            const slots = program.textures.map((_, slot) => slot)
            const texture = slots.some(s => !isEdge(s)) ? goldenTexture(gpu) : ""
            const edge = slots.some(isEdge) ? solidTexture(gpu, 8, EDGE_LEVELS[0].rgba).textureId : ""
            const chains = built.lodSlots.map(s => isEdge(s) ? goldenMipChain(gpu, edge, EDGE_LEVELS.slice(1)) : goldenMipChain(gpu, texture, AUTHORED_LEVELS))
            try {
                if (chains.some(c => !c)) throw new Error("no mip chain")
                for (const time of goldens.times) {
                    const result = gpu.compileAndRunShader(
                        built.kernel.forPlatform(), "", SIZE, SIZE, time, 0, 0, 0,
                        [...slots.map(s => isEdge(s) ? edge : texture), ...chains],
                        defaultUniforms(program),
                    )
                    if (!result || !result.textureId) throw new Error(`time ${time}: ${result?.error ?? "no result"}`)
                    const read = gpu.readbackTexture(result.textureId)
                    gpu.releaseTexture(result.textureId)
                    if (!read) throw new Error(`time ${time}: no readback`)
                    expect(read.width).toBe(SIZE)
                    const { worst, maxDiff } = compareGrid(read.data, fixture.samples![String(time)], fixture.exact ? 0 : TOLERANCE)
                    if (worst) {
                        throw new Error(
                            `time ${time}: pixel (${worst.x}, ${worst.y}) channel ${"RGBA"[worst.channel]} ` +
                            `is ${worst.got}, the golden is ${worst.want} (max diff ${maxDiff})`,
                        )
                    }
                }
            } finally {
                if (texture) gpu.releaseTexture(texture)
                if (edge) gpu.releaseTexture(edge)
                for (const c of chains) if (c) gpu.releaseTexture(c)
            }
        })
    }
})

/** Frames a stepped fixture is drawn for (goldens.json `steps`). */
const STEP_COUNT = 8
const STEP_DT = 1 / 30
/** trail.sl, the one stepped fixture not held to the bit: 1/255. */
const HISTORY_TOLERANCE = 1 / 255
const STEP_FRAMES = (goldens as unknown as { stepFrames: number[] }).stepFrames

/** The worst of the raw history's grid samples against the golden's floats. */
function compareHistory(data: Float32Array, golden: number[], tolerance: number): string | null {
    for (let j = 0; j < GRID; j++) {
        for (let i = 0; i < GRID; i++) {
            const x = 2 + 4 * i
            const y = 2 + 4 * j
            for (let c = 0; c < 4; c++) {
                const got = data[(y * SIZE + x) * 4 + c]
                const want = golden[(j * GRID + i) * 4 + c]
                if (!(Math.abs(got - want) <= tolerance)) return `pixel (${x}, ${y}) channel ${"RGBA"[c]} is ${got}, the golden is ${want}`
            }
        }
    }
    return null
}

describe("SL parity: the stepped goldens (onejs-sl 0.7.0)", () => {
    test("counter, drift, frame-delta and trail are stepped at frames 0, 1 and 7", () => {
        const stepped = Object.keys(FIXTURES).filter(n => FIXTURES[n].frames).sort()
        expect(stepped).toEqual(["counter.sl", "drift.sl", "frame-delta.sl", "trail.sl"])
        expect(stepped.filter(n => FIXTURES[n].historyExact)).toEqual(["counter.sl", "drift.sl", "frame-delta.sl"])
        expect(STEP_FRAMES).toEqual([0, 1, 7])
    })
})

describeIf(isGPUAvailable(), "SL parity: the Shader node steps a program as a Linear OneJS game does", () => {
    for (const [name, fixture] of Object.entries(FIXTURES)) {
        const { frames, history: histories } = fixture
        if (!frames || !histories) continue
        test(name, () => {
            const gpu = createGPUContext()!
            const readFloat = gpu.readbackTextureFloat
            if (!readFloat) throw new Error("no readbackTextureFloat on this host")
            let time = 0
            const context = createMockContext({ gpu, outputSize: { width: SIZE, height: SIZE }, fixedStepDt: STEP_DT })
            try {
                for (let k = 0; k < STEP_COUNT; k++) {
                    time = k * STEP_DT
                    context.time = time
                    const out = executeSL({ code: fixture.source, width: SIZE, height: SIZE }, context)[0].output
                    if (out.type !== "image" || !out.handle.isGPU) throw new Error(`frame ${k}: no picture`)
                    if (STEP_FRAMES.includes(k)) {
                        const read = gpu.readbackTexture(out.handle.textureId)
                        if (!read) throw new Error(`frame ${k}: no readback`)
                        const { worst, maxDiff } = compareGrid(read.data, frames[String(k)], TOLERANCE)
                        if (worst) {
                            throw new Error(`frame ${k}: pixel (${worst.x}, ${worst.y}) channel ${"RGBA"[worst.channel]} is ${worst.got}, the golden is ${worst.want} (max diff ${maxDiff})`)
                        }
                        const history = context.getState<string>("historyTextureId:cur")
                        if (history) {
                            const raw = readFloat.call(gpu, history)
                            if (!raw) throw new Error(`frame ${k}: no history readback`)
                            const bad = compareHistory(raw.data, histories[String(k)], fixture.historyExact ? 0 : HISTORY_TOLERANCE)
                            if (bad) throw new Error(`frame ${k} history: ${bad}`)
                        } else if (/\bprevious\b/.test(fixture.source)) {
                            throw new Error(`frame ${k}: the node kept no history`)
                        }
                    }
                    gpu.releaseTexture(out.handle.textureId)
                }
            } finally {
                for (const key of ["historyTextureId:prev", "historyTextureId:cur"]) {
                    const id = context.getState<string>(key)
                    if (id) gpu.releaseTexture(id)
                }
            }
        })
    }
})

const PROBES = (goldens as unknown as { probes: Record<string, GoldenProbe> }).probes
/** The library functions the probes call. */
const PROBE_LIBRARY = ["onejsHash21", "sl_hash22"]

describe("SL parity: the goldens carry the hash probes", () => {
    test("hash21 and hash22, a digit for each of the 64 x 64 pixels", () => {
        expect(Object.keys(PROBES).sort()).toEqual(["hash21", "hash22"])
        for (const probe of Object.values(PROBES)) expect(probe.bits.length).toBe(SIZE * SIZE)
        // The exact fixtures (onejs-sl 0.5.0): the probe program, hex.sl's colour
        // store, int-ops.sl's integer maths and the fbm, ramp and sdf values;
        // since 0.9.1 also the IR 6 corpus, uniforms-64 and select-extremes.
        expect(Object.keys(FIXTURES).filter(n => FIXTURES[n].exact).sort()).toEqual([
            "fbm-values.sl", "fetch.sl", "filter-point.sl", "hex.sl", "int-ops.sl", "probe-hash.sl",
            "ramp-values.sl", "sdf-values.sl", "select-extremes.sl", "uniforms-64.sl",
        ])
    })
})

describeIf(isGPUAvailable(), "SL parity: the library's hashes draw the probes' bits in Magerie's kernel (0/255)", () => {
    for (const [name, probe] of Object.entries(PROBES)) {
        test(name, () => {
            const kernel = defineFilterKernel({
                name: `sl-probe-${name}`,
                prelude: [emitLibrary(PROBE_LIBRARY, "linear"), probe.hlsl].join("\n"),
                // gid counts from the top left, as the probe's pixel does.
                body: [
                    "    float2 pixel = float2(float(gid.x), float(gid.y));",
                    `    WRITE_OUTPUT(${probe.call});`,
                ].join("\n"),
            })
            const gpu = createGPUContext()!
            const result = gpu.compileAndRunShader(kernel.forPlatform(), "", SIZE, SIZE, 0, 0, 0, 0)
            if (!result || !result.textureId) throw new Error(result?.error ?? "no result")
            const read = gpu.readbackTexture(result.textureId)
            gpu.releaseTexture(result.textureId)
            if (!read) throw new Error("no readback")
            expect(read.width).toBe(SIZE)
            const wrong: string[] = []
            let off = 0
            for (let y = 0; y < SIZE; y++) {
                for (let x = 0; x < SIZE; x++) {
                    const i = (y * SIZE + x) * 4
                    const px = read.data.subarray(i, i + 4)
                    // Each channel exactly 0 or 255, alpha 255: no rounding anywhere.
                    const clean = [0, 1, 2].every(c => px[c] === 0 || px[c] === 255) && px[3] === 255
                    const digit = clean ? String((px[0] ? 4 : 0) + (px[1] ? 2 : 0) + (px[2] ? 1 : 0)) : "?"
                    const want = probe.bits[y * SIZE + x]
                    if (digit !== want) {
                        off++
                        if (wrong.length < 5) wrong.push(`(${x}, ${y}) drew ${digit} [${Array.from(px).join(", ")}], wants ${want}`)
                    }
                }
            }
            expect(off === 0 ? "every pixel matches" : `${off} of ${SIZE * SIZE} pixels differ: ${wrong.join("; ")}`).toBe("every pixel matches")
        })
    }
})
