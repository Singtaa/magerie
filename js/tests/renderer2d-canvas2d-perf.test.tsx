// Renderer2D / Canvas2D per-frame cost instrument (Windows lag investigation).
//
// Drives the EXACT production scenario the user hit — a JavaScript node emitting
// a canvas2d draw recipe, re-run every playback frame by the downstream
// Renderer2D — at the real 960x720 backing (480x360 declared x pixelRatio 2),
// NOT the 32x32 test default (Renderer2D sizes from the //@output directive, so
// this measures true production cost).
//
// It does two things:
//   1. Counts every gpu.* primitive call per frame via a spy Proxy over the
//      REAL renderer context (D2DRenderer on Windows / MetalRenderer on Mac),
//      so the readback-heavy CPU fallbacks actually execute. Op counts are
//      asserted as a regression guard ("6 blitTextureAffine per frame").
//   2. Times each Renderer2D.execute (where the canvas2d paint lowers to GPU
//      ops) and logs a [PERF] block. Read the numbers from the raw stdout
//      file (build/Release/magerie_test_output.txt) — test.ps1's summary
//      filters non-marker lines.
//
// Three scene variants attribute the cost:
//   A  default spinning rects  (drawImage + 6 rotated fillRects)
//   B  rotated fillRects only   (isolates BlitTextureAffine — no compute path on Windows)
//   C  drawImage only           (isolates ResizeTexture + BlitTexture)

import { describeIf, test, beforeEach, afterEach, expect } from "./framework"
import { createMockContext, runJavaScriptNode } from "./test-helpers"
import {
    createGPUContext,
    isGPUAvailable,
    getGPUTextureCount,
    type ExecutionContext,
    type GPUContext,
    type NodeOutput,
} from "../src/pipeline"
import {
    DEFAULT_JS_CODE,
    clearJavaScriptArm,
    bumpJavaScriptPlayEpoch,
} from "../src/nodes"
import { renderer2dNode, setCanvas2DRecorderEnabled } from "../src/nodes/generators/renderer2d"
import { isWindowsPlatform } from "../src/utils"

// Production default for the recorder flag; restore to this (not bare false) so
// flag state doesn't leak across test files.
const RECORDER_DEFAULT = isWindowsPlatform()
import type { JavaScriptNodeParams } from "../src/node-types"

// GPU op spy — counts every method call on the real context.

interface GpuSpy {
    gpu: GPUContext
    counts: Record<string, number>
    reset(): void
}

function spyGpu(real: GPUContext): GpuSpy {
    const counts: Record<string, number> = {}
    const wrappers = new Map<string, unknown>()
    const handler: ProxyHandler<GPUContext> = {
        get(target, prop, receiver) {
            const val = Reflect.get(target, prop, receiver)
            if (typeof val !== "function") return val
            const key = String(prop)
            let wrapped = wrappers.get(key)
            if (!wrapped) {
                wrapped = (...args: unknown[]) => {
                    counts[key] = (counts[key] ?? 0) + 1
                    return (val as (...a: unknown[]) => unknown).apply(target, args)
                }
                wrappers.set(key, wrapped)
            }
            return wrapped
        },
    }
    return {
        gpu: new Proxy(real, handler),
        counts,
        reset() { for (const k of Object.keys(counts)) delete counts[k] },
    }
}

// Execution context (mirrors javascript-node-pixel-baseline.test.tsx).

function createCtx(gpu: GPUContext, overrides?: Partial<ExecutionContext>): ExecutionContext {
    return createMockContext({ nodeId: "perf-js", outputSize: { width: 480, height: 360 }, gpu, ...overrides })
}

const JS_ID = "perf-js"
const FRAMES = 30
const WARMUP = 3
const DT = 1 / 60

interface SceneMetrics {
    counts: Record<string, number>   // per-frame (totals / FRAMES)
    avgMs: number
    minMs: number
    maxMs: number
    fps: number
}

async function tickJSNode(gpu: GPUContext, time: number): Promise<NodeOutput> {
    const out = await runJavaScriptNode(
        { code: "__SET_BY_CALLER__", _runNonce: 1 } as JavaScriptNodeParams,
        createCtx(gpu, { nodeId: JS_ID, time, isPlaying: true }),
    )
    const o = out.find(p => p.portId === "out-out")?.output
    if (!o) throw new Error("JS node produced no out-out port")
    return o
}

async function measureScene(realGpu: GPUContext, code: string, label: string): Promise<SceneMetrics> {
    const spy = spyGpu(realGpu)
    const gpu = spy.gpu

    // Arm once: nonce bump runs setup (generators etc.) and registers onFrame.
    const armT0 = Date.now()
    const armOut = await runJavaScriptNode(
        { code, _runNonce: 1 } as JavaScriptNodeParams,
        createCtx(gpu, { nodeId: JS_ID, time: 0, isPlaying: true }),
    )
    const armMs = Date.now() - armT0
    const firstRenderable = armOut.find(p => p.portId === "out-out")?.output
    if (!firstRenderable || firstRenderable.type !== "renderer2d") {
        throw new Error(`${label}: JS node armed to ${firstRenderable?.type}, expected renderer2d`)
    }

    // A faithful frame: re-tick the JS node (advances onFrame, returns the
    // live renderable), then run Renderer2D (where the paint recipe lowers to
    // GPU primitives). We time the Renderer2D.execute — that is the per-frame
    // GPU render cost that diverges across platforms.
    const runFrame = async (frameIdx: number, measure: boolean): Promise<number> => {
        const time = frameIdx * DT
        // Re-tick JS node with the scene code so onFrame advances `spin`.
        const out = await runJavaScriptNode(
            { code, _runNonce: 1 } as JavaScriptNodeParams,
            createCtx(gpu, { nodeId: JS_ID, time, isPlaying: true }),
        )
        const renderable = out.find(p => p.portId === "out-out")?.output
        if (!renderable || renderable.type !== "renderer2d") throw new Error(`${label}: lost renderable`)

        const t0 = measure ? Date.now() : 0
        const r2d = await renderer2dNode.execute(
            renderer2dNode.getDefaultParams(),
            createCtx(gpu, {
                nodeId: "perf-r2d",
                time,
                isPlaying: true,
                getInput: id => (id === "in-renderer2d" ? renderable : null),
            }),
        )
        const dt = measure ? Date.now() - t0 : 0
        // Release the per-frame backing so we don't accumulate 960x720 textures.
        const o0 = r2d[0]?.output
        if (o0 && o0.type === "image" && o0.handle.textureId) {
            realGpu.releaseTexture(o0.handle.textureId)
        }
        return dt
    }

    for (let i = 0; i < WARMUP; i++) await runFrame(i, false)

    spy.reset()
    let total = 0, min = Infinity, max = 0
    for (let i = 0; i < FRAMES; i++) {
        const dt = await runFrame(WARMUP + i, true)
        total += dt
        if (dt < min) min = dt
        if (dt > max) max = dt
    }

    const perFrame: Record<string, number> = {}
    for (const [k, v] of Object.entries(spy.counts)) perFrame[k] = v / FRAMES

    const avgMs = total / FRAMES
    const m: SceneMetrics = {
        counts: perFrame,
        avgMs,
        minMs: min === Infinity ? 0 : min,
        maxMs: max,
        fps: avgMs > 0 ? 1000 / avgMs : 0,
    }

    // Emit a human-readable block to raw stdout.
    const opLine = Object.entries(perFrame)
        .filter(([, v]) => v >= 0.01)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => `${k}=${v.toFixed(1)}`)
        .join("  ")
    console.log(`[PERF] ===== ${label} @ 960x720 backing =====`)
    console.log(`[PERF] arm(setup)=${armMs}ms  frames=${FRAMES}`)
    console.log(`[PERF] render/frame: avg=${avgMs.toFixed(1)}ms  min=${m.minMs}ms  max=${m.maxMs}ms  => ${m.fps.toFixed(1)} fps`)
    console.log(`[PERF] gpu ops/frame: ${opLine}`)

    clearJavaScriptArm(JS_ID)
    bumpJavaScriptPlayEpoch()  // force a fresh arm for the next scene
    return m
}

const SCENE_B_FILLRECTS = `// @output renderer2d out 480x360
let spin = 0
onFrame((time, dt) => { spin += dt })
out.draw((ctx, time) => {
    ctx.save()
    ctx.translate(out.width / 2, out.height / 2)
    ctx.rotate(spin)
    for (let i = 0; i < 6; i++) {
        ctx.rotate(Math.PI / 3)
        ctx.fillStyle = \`hsl(\${i * 60 + time * 30}, 70%, 60%)\`
        ctx.fillRect(40, -10, 60, 20)
    }
    ctx.restore()
})
`

const SCENE_C_DRAWIMAGE = `// @output renderer2d out 480x360
let { noise } = magerie.generators
let size = { width: out.width, height: out.height }
let tex = noise("simplex", 3, size)
out.draw((ctx) => {
    ctx.drawImage(tex, 0, 0, out.width, out.height)
})
`

describeIf(isGPUAvailable(), "Renderer2D canvas2d per-frame cost (960x720)", () => {
    let realGpu: GPUContext
    let texBefore = 0

    beforeEach(() => {
        realGpu = createGPUContext()!
        texBefore = getGPUTextureCount()
        // A/B/C measure the per-primitive LOWERING as the baseline; force it off
        // regardless of the platform default (ON for Windows). The A-recorder
        // test re-enables it.
        setCanvas2DRecorderEnabled(false)
    })

    afterEach(() => {
        setCanvas2DRecorderEnabled(RECORDER_DEFAULT)  // restore prod default, don't leak
        clearJavaScriptArm(JS_ID)
        bumpJavaScriptPlayEpoch()
    })

    test("A: default spinning rects (drawImage + 6 rotated fillRects)", async () => {
        const m = await measureScene(realGpu, DEFAULT_JS_CODE, "A default spinning rects")
        // Each rotated fillRect lowers to one BlitTextureAffine (CPU on Windows:
        // full 960x720 readback + pixel loop + full upload). 6 per frame.
        expect(Math.round(m.counts.blitTextureAffine ?? 0)).toBe(6)
        // drawImage lowers to one resize (static tex re-resized EVERY frame) + one blit.
        expect(Math.round(m.counts.resizeTexture ?? 0)).toBe(1)
        expect(Math.round(m.counts.blitTexture ?? 0)).toBe(1)
        // No per-frame texture leak (within a small allocator slop).
        const leaked = getGPUTextureCount() - texBefore
        expect(leaked).toBeLessThan(8)
    })

    test("B: rotated fillRects only (isolates BlitTextureAffine)", async () => {
        const m = await measureScene(realGpu, SCENE_B_FILLRECTS, "B rotated fillRects only")
        expect(Math.round(m.counts.blitTextureAffine ?? 0)).toBe(6)
        // No drawImage in this scene.
        expect(Math.round(m.counts.resizeTexture ?? 0)).toBe(0)
    })

    test("C: drawImage only (isolates ResizeTexture + BlitTexture)", async () => {
        const m = await measureScene(realGpu, SCENE_C_DRAWIMAGE, "C drawImage only")
        // The noise texture is STATIC (built once in setup) yet drawImage
        // re-resizes it to the 960x720 device rect every single frame.
        expect(Math.round(m.counts.resizeTexture ?? 0)).toBe(1)
        expect(Math.round(m.counts.blitTexture ?? 0)).toBe(1)
        expect(Math.round(m.counts.blitTextureAffine ?? 0)).toBe(0)
    })

    // Phase 3 (#348): the SAME default recipe routed through the recorder +
    // native DrawCanvas2D. The entire frame collapses to ONE native pass — the
    // per-primitive lowering ops (blitTextureAffine x6, resizeTexture,
    // blitTexture, the 1x1 blank-per-rect allocs) all vanish. Compare the
    // [PERF] render/frame against test A's number for the real win.
    test("A-recorder: default spinning rects via DrawCanvas2D (one native pass)", async () => {
        setCanvas2DRecorderEnabled(true)
        try {
            const m = await measureScene(realGpu, DEFAULT_JS_CODE, "A-recorder spinning rects (DrawCanvas2D)")
            // One drawCanvas2D replaces the whole lowering pile.
            expect(Math.round(m.counts.drawCanvas2D ?? 0)).toBe(1)
            expect(Math.round(m.counts.blitTextureAffine ?? 0)).toBe(0)
            expect(Math.round(m.counts.resizeTexture ?? 0)).toBe(0)
            expect(Math.round(m.counts.blitTexture ?? 0)).toBe(0)
            // Only the Renderer2D target alloc remains (vs 7 createBlankTexture
            // in the lowering path: 1 target + 6 one-by-one rect stamps).
            expect(Math.round(m.counts.createBlankTexture ?? 0)).toBe(1)
        } finally {
            setCanvas2DRecorderEnabled(false)
        }
    })
})
