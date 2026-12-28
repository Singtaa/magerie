// A stepped Shader program (previous, frame, deltaTime; onejs-sl 0.7.0) on
// Magerie's clock: history.ts decides each execute's step, execute.ts keeps
// the RGBA16F history. The parity suite holds the pictures to OneJS's
// goldens at a fixed step; this holds the rules around it:
//
// - a new time step advances, while playing or in a bake (fixedStepDt);
// - the same time redraws: the same previous and frame, deltaTime 0;
// - anything else clears: the first draw, a seek on a paused board, a loop
//   wrap, a new size or program, and a bake starting or ending;
// - a filter interior clears every time and keeps nothing;
// - history textures are released as they are replaced, when a program
//   stops reading previous, and with the node.
//
// COUNTER adds 1/256 to what it drew last frame, so its raw history holds
// (steps since the last clear + 1) / 256 exactly, read back as floats.

// @js-twin generators/sl/kernel
// Cross-platform fixture: the history is RGBA16F on every host (Metal and
// D3D), read back exactly through gpu.readbackTextureFloat.

import { describe, describeIf, test, expect } from "./framework"
import { createGPUContext, isGPUAvailable, NativePipelineEngine } from "../src/pipeline"
import type { ExecutionContext, GPUContext } from "../src/pipeline"
import type { ExecutableNode } from "../src/pipeline/types"
import { executeSL } from "../src/nodes/generators/sl/execute"
import { nextSLStep, slStepState } from "../src/nodes/generators/sl/history"
import type { SLStepNow } from "../src/nodes/generators/sl/history"
import { slNodeReadsTime } from "../src/nodes/generators/sl/definition"
import { slKernel } from "../src/nodes/generators/sl"
import { compileSL, slFromGLSL } from "../src/sl"
import { createMockContext } from "./test-helpers"

const SIZE = 16

const COUNTER = `float4 main() {
    float4 last = tex2D(previous, uv);
    return float4(last.rgb + 1.0 / 256.0, 1);
}
`
/** Counts frames with no history: red is 1 on frame 2, else 0. */
const FRAME_TWO = "float4 main() { return float4(frame == 2 ? 1 : 0, 0, 0, 1); }\n"
const PLAIN = "float4 main() { return float4(uv, 0, 1); }\n"

const now = (over: Partial<SLStepNow> = {}): SLStepNow => ({
    time: 1, width: 64, height: 64, hash: "h", isPlaying: true, fixedStepDt: undefined, ...over,
})

describe("SL history: the step each execute is", () => {
    const at1 = slStepState(now(), { kind: "clear", frame: 4, deltaTime: 0 })

    test("the first draw clears", () => {
        expect(nextSLStep(undefined, now())).toEqual({ kind: "clear", frame: 0, deltaTime: 0 })
    })
    test("a later time while playing advances by the time between", () => {
        expect(nextSLStep(at1, now({ time: 1.25 }))).toEqual({ kind: "step", frame: 5, deltaTime: 0.25 })
    })
    test("a bake advances by its fixed step, whatever the times", () => {
        const baking = slStepState(now({ fixedStepDt: 1 / 30 }), { kind: "step", frame: 4, deltaTime: 1 / 30 })
        expect(nextSLStep(baking, now({ time: 2, isPlaying: false, fixedStepDt: 1 / 30 }))).toEqual({ kind: "step", frame: 5, deltaTime: 1 / 30 })
    })
    test("the same time redraws: the same frame, deltaTime 0", () => {
        expect(nextSLStep(at1, now({ isPlaying: false }))).toEqual({ kind: "redraw", frame: 4, deltaTime: 0 })
    })
    test("a seek on a paused board clears, forward or back", () => {
        expect(nextSLStep(at1, now({ time: 3, isPlaying: false })).kind).toBe("clear")
        expect(nextSLStep(at1, now({ time: 0.5, isPlaying: false })).kind).toBe("clear")
    })
    test("time going back while playing (a loop wrap) clears", () => {
        expect(nextSLStep(at1, now({ time: 0 })).kind).toBe("clear")
    })
    test("a new size or a new program clears", () => {
        expect(nextSLStep(at1, now({ time: 1.25, width: 32 })).kind).toBe("clear")
        expect(nextSLStep(at1, now({ time: 1.25, hash: "other" })).kind).toBe("clear")
    })
    test("a bake starting or ending clears", () => {
        expect(nextSLStep(at1, now({ time: 1.25, fixedStepDt: 1 / 30 })).kind).toBe("clear")
        const baking = slStepState(now({ fixedStepDt: 1 / 30 }), { kind: "step", frame: 4, deltaTime: 1 / 30 })
        expect(nextSLStep(baking, now({ time: 1.25 })).kind).toBe("clear")
    })
    test("a pasted Shadertoy's iFrame and iTimeDelta become frame and deltaTime", () => {
        const sl = slFromGLSL("void mainImage(out vec4 o, in vec2 p) { o = vec4(float(iFrame % 2), iTimeDelta, 0.0, 1.0); }")
        const compiled = compileSL(sl)
        if (!compiled.ok) throw new Error(`does not compile: ${compiled.error.message}\n${sl}`)
        const built = slKernel(compiled.program)
        if (!built.ok) throw new Error(built.error)
        expect(built.reads).toEqual({ previous: false, frame: true, deltaTime: true })
    })

    test("a stepped program ticks with playback; a plain one does not", () => {
        expect(slNodeReadsTime({ code: COUNTER })).toBe(true)
        expect(slNodeReadsTime({ code: FRAME_TWO })).toBe(true)
        expect(slNodeReadsTime({ code: PLAIN })).toBe(false)
    })
})

type Ctx = ExecutionContext & { time: number; isPlaying: boolean }

function stepContext(gpu: GPUContext, over: Partial<ExecutionContext> = {}): Ctx {
    return createMockContext({ gpu, outputSize: { width: SIZE, height: SIZE }, time: 0, isPlaying: true, ...over }) as Ctx
}

/** Run `code` at `time` and release the picture. */
function drawAt(ctx: Ctx, time: number, code = COUNTER): void {
    ctx.time = time
    const out = executeSL({ code, width: SIZE, height: SIZE }, ctx)[0].output
    if (out.type !== "image" || !out.handle.isGPU) throw new Error(`time ${time}: no picture`)
    ctx.gpu!.releaseTexture(out.handle.textureId)
}

/** The counter's value in its kept history (red at the centre), in 256ths. */
function counterValue(ctx: Ctx): number {
    const id = ctx.getState<string>("historyTextureId:cur")
    if (!id) throw new Error("no history kept")
    const read = ctx.gpu!.readbackTextureFloat!(id)
    if (!read) throw new Error("no float readback")
    return read.data[((SIZE / 2) * SIZE + SIZE / 2) * 4] * 256
}

function releaseKept(ctx: Ctx): void {
    for (const key of ["historyTextureId:prev", "historyTextureId:cur"]) {
        const id = ctx.getState<string>(key)
        if (id) ctx.gpu!.releaseTexture(id)
    }
}

describeIf(isGPUAvailable(), "SL history: the Shader node keeps what previous reads", () => {
    test("playback advances the history one step per tick", () => {
        const ctx = stepContext(createGPUContext()!)
        try {
            for (const t of [0, 0.1, 0.2, 0.3]) drawAt(ctx, t)
            expect(`counter ${counterValue(ctx)}`).toBe("counter 4")
        } finally { releaseKept(ctx) }
    })

    test("a redraw at the same time reads the same previous: nothing is counted twice", () => {
        const ctx = stepContext(createGPUContext()!)
        try {
            drawAt(ctx, 0)
            drawAt(ctx, 0.1)
            ctx.isPlaying = false
            drawAt(ctx, 0.1)
            drawAt(ctx, 0.1)
            expect(`counter ${counterValue(ctx)}`).toBe("counter 2")
        } finally { releaseKept(ctx) }
    })

    test("a seek on a paused board and a loop wrap each start clear", () => {
        const ctx = stepContext(createGPUContext()!)
        try {
            for (const t of [0, 0.1, 0.2]) drawAt(ctx, t)
            // Liveness: the counter got past a clear's value first.
            expect(`counter ${counterValue(ctx)}`).toBe("counter 3")
            ctx.isPlaying = false
            drawAt(ctx, 1.5)
            expect(`after a seek: ${counterValue(ctx)}`).toBe("after a seek: 1")
            ctx.isPlaying = true
            drawAt(ctx, 1.6)
            drawAt(ctx, 0.05)
            expect(`after a loop wrap: ${counterValue(ctx)}`).toBe("after a loop wrap: 1")
        } finally { releaseKept(ctx) }
    })

    test("a bake steps by its fixed step from a clear start", () => {
        const ctx = stepContext(createGPUContext()!)
        try {
            for (const t of [0, 0.1, 0.2]) drawAt(ctx, t)
            expect(`live counter ${counterValue(ctx)}`).toBe("live counter 3")
            ctx.isPlaying = false
            ctx.fixedStepDt = 1 / 30
            // From the playhead's own time: only the bake starting clears here
            // (the same time would otherwise redraw on the live history).
            for (let k = 0; k < 5; k++) drawAt(ctx, 0.2 + k / 30)
            expect(`bake counter ${counterValue(ctx)}`).toBe("bake counter 5")
        } finally { releaseKept(ctx) }
    })

    test("a filter interior clears every time and keeps nothing", () => {
        const gpu = createGPUContext()!
        const ctx = stepContext(gpu, { isFilterInterior: true })
        let red = -1
        for (const t of [0, 0.1, 0.2]) {
            ctx.time = t
            const out = executeSL({ code: COUNTER, width: SIZE, height: SIZE }, ctx)[0].output
            if (out.type !== "image" || !out.handle.isGPU) throw new Error("no picture")
            const read = gpu.readbackTexture(out.handle.textureId)!
            red = read.data[((SIZE / 2) * SIZE + SIZE / 2) * 4]
            gpu.releaseTexture(out.handle.textureId)
        }
        // 1/256 linear, sRGB-encoded: byte 13, as counter.sl's first golden frame.
        expect(`red ${red}`).toBe("red 13")
        expect([ctx.getState("historyTextureId:cur"), ctx.getState("historyTextureId:prev"), ctx.getState("slStep")]).toEqual([undefined, undefined, undefined])
    })

    test("frame counts without keeping a picture", () => {
        const gpu = createGPUContext()!
        const ctx = stepContext(gpu)
        const reds: number[] = []
        for (const t of [0, 0.1, 0.2, 0.3]) {
            ctx.time = t
            const out = executeSL({ code: FRAME_TWO, width: SIZE, height: SIZE }, ctx)[0].output
            if (out.type !== "image" || !out.handle.isGPU) throw new Error("no picture")
            reds.push(gpu.readbackTexture(out.handle.textureId)!.data[0])
            gpu.releaseTexture(out.handle.textureId)
        }
        expect(reds).toEqual([0, 0, 255, 0])
        expect(ctx.getState("historyTextureId:cur")).toBe(undefined)
    })

    test("a replaced history is released, and so is all of it when previous is no longer read", () => {
        const ctx = stepContext(createGPUContext()!)
        drawAt(ctx, 0)
        const first = ctx.getState<string>("historyTextureId:cur")!
        drawAt(ctx, 0.1)
        drawAt(ctx, 0.2)
        // The first step's picture was previous for one step, then let go.
        expect(`first ${magerie.gpu!.hasTexture(first) ? "HELD" : "released"}`).toBe("first released")
        const kept = [ctx.getState<string>("historyTextureId:prev")!, ctx.getState<string>("historyTextureId:cur")!]
        expect(kept.map(id => magerie.gpu!.hasTexture(id))).toEqual([true, true])
        drawAt(ctx, 0.3, PLAIN)
        expect(kept.map(id => magerie.gpu!.hasTexture(id))).toEqual([false, false])
        expect(ctx.getState("slStep")).toBe(undefined)
    })

    test("removeNode releases a Shader node's history", () => {
        const engine = new NativePipelineEngine({ autoExecute: false, debounceMs: 0 })
        const node = {
            id: "sl1", type: "sl", label: "sl1", inputs: [],
            outputs: [{ id: "out-image", name: "Image", type: "image" }],
            params: { code: COUNTER, width: null, height: null },
        } as unknown as ExecutableNode
        engine.setGraph([node], [])
        const prev = magerie.gpu!.createBlankTexture(8, 8, 1, 0, 0, 1)
        const cur = magerie.gpu!.createBlankTexture(8, 8, 0, 1, 0, 1)
        engine.setNodeInstanceState("sl1", "historyTextureId:prev", prev)
        engine.setNodeInstanceState("sl1", "historyTextureId:cur", cur)
        engine.removeNode("sl1")
        expect([magerie.gpu!.hasTexture(prev), magerie.gpu!.hasTexture(cur)]).toEqual([false, false])
        engine.dispose()
    })
})
