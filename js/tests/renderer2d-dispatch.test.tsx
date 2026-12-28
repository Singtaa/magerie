// Renderer2D dispatcher (T3).
// Verifies that the renderer2d node's executor correctly dispatches both
// shapes of its input: the legacy `{handle}` pass-through and the new
// Renderable `{renderable, metadata?}` path. End-to-end pixel checks on a
// synthetic canvas2d Renderable confirm:
//   • Renderer2D allocates the target texture (was upstream's job).
//   • The CanvasRenderingContext2D is wrapped + pre-scaled at pixelRatio=2.
//   • DrawOpts carry the right width/height/time/viewport.
//   • Paint errors don't leak textures or crash the pipeline.

import { describe, describeIf, test, expect, beforeEach, afterEach, assertGPUPixel } from "./framework"
import {
    createGPUContext,
    isGPUAvailable,
    type Canvas2DRenderable,
    type DrawOpts,
    type ExecutionContext,
    type GPUContext,
    type NodeOutput,
} from "../src/pipeline"
import { renderer2dNode, setCanvas2DRecorderEnabled } from "../src/nodes/generators/renderer2d"
import { isWindowsPlatform } from "../src/utils"
import { createMockContext } from "./test-helpers"

const RECORDER_DEFAULT = isWindowsPlatform()

function createGpuCtx(
    gpu: GPUContext,
    overrides?: Partial<ExecutionContext>,
): ExecutionContext {
    return createMockContext({ gpu, ...overrides })
}

// Renderable dispatch — capture-only (no GPU needed)

describe("renderer2d dispatcher — Renderable opts plumbing", () => {
    // Capture-only mock gpu (no drawCanvas2D), so pin the lowering dispatch
    // path; the recorder dispatch is covered by the real-GPU + recorder e2e
    // suites.
    beforeEach(() => setCanvas2DRecorderEnabled(false))
    afterEach(() => setCanvas2DRecorderEnabled(RECORDER_DEFAULT))

    test("canvas2d kind allocates retina backing (pixelRatio=2) and threads opts", async () => {
        // Mock GPU just enough to capture the allocation + paint call.
        let allocSize: { w: number; h: number } | null = null
        const mockGpu = {
            createBlankTexture: (w: number, h: number) => { allocSize = { w, h }; return "tex-target" },
            releaseTexture: () => {},
            retainTexture: () => {},
            hasTexture: () => true,
            getTextureSize: () => ({ width: 200, height: 160 }),
            // Stubs for everything the Canvas2D wrapper might touch — we
            // never actually rasterise in this test (paint records opts and
            // returns without drawing).
        } as unknown as GPUContext

        let capturedOpts: DrawOpts | null = null
        let paintCalled = false
        const renderable: Canvas2DRenderable = {
            kind: "canvas2d",
            paint: (_ctx, opts) => {
                paintCalled = true
                capturedOpts = opts
            },
        }
        // Resolution flows through `metadata.suggestedResolution` (set by
        // the upstream generator from its own params or directives).
        // Renderer2D itself has no resolution knobs anymore.
        const upstream: NodeOutput = {
            type: "renderer2d",
            renderable,
            metadata: { suggestedResolution: { width: 100, height: 80 } },
        }
        const ctx = createGpuCtx(mockGpu, {
            getInput: (id) => id === "in-renderer2d" ? upstream : null,
            time: 1.5,
        })
        const result = await renderer2dNode.execute({}, ctx)
        expect(paintCalled).toBe(true)
        expect(allocSize).not.toBe(null)
        expect(allocSize!.w).toBe(200)  // 100 × pixelRatio 2
        expect(allocSize!.h).toBe(160)
        expect(capturedOpts).not.toBe(null)
        expect(capturedOpts!.width).toBe(100)
        expect(capturedOpts!.height).toBe(80)
        expect(capturedOpts!.pixelRatio).toBe(2)
        expect(capturedOpts!.time).toBe(1.5)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type === "image") {
            expect(result[0].output.handle.textureId).toBe("tex-target")
            expect(result[0].output.handle.width).toBe(200)
            expect(result[0].output.handle.height).toBe(160)
        }
    })

    test("huge canvas2d declared size drops to 1x backing instead of 2x (#284)", async () => {
        let allocSize: { w: number; h: number } | null = null
        const mockGpu = {
            createBlankTexture: (w: number, h: number) => { allocSize = { w, h }; return "tex-huge" },
            releaseTexture: () => {},
            retainTexture: () => {},
            hasTexture: () => true,
            getTextureSize: () => allocSize ? { width: allocSize.w, height: allocSize.h } : { width: 0, height: 0 },
        } as unknown as GPUContext

        let capturedOpts: DrawOpts | null = null
        const renderable: Canvas2DRenderable = {
            kind: "canvas2d",
            paint: (_ctx, opts) => { capturedOpts = opts },
        }
        // 8192 is the directive validator's max declared size; at the retina
        // ratio of 2 the backing would be 16384 (Metal's 2D limit, ~1 GB).
        const upstream: NodeOutput = {
            type: "renderer2d",
            renderable,
            metadata: { suggestedResolution: { width: 8192, height: 64 } },
        }
        const ctx = createGpuCtx(mockGpu, {
            getInput: (id) => id === "in-renderer2d" ? upstream : null,
        })
        const result = await renderer2dNode.execute({}, ctx)
        expect(allocSize).not.toBe(null)
        expect(allocSize!.w).toBe(8192)   // clamped: 1x, not 16384
        expect(allocSize!.h).toBe(64)
        expect(capturedOpts!.pixelRatio).toBe(1)
        expect(capturedOpts!.width).toBe(8192)  // declared size unchanged
        expect(result[0].output.type).toBe("image")
    })

    test("paint() throwing releases the target texture and returns empty", async () => {
        let released = false
        const mockGpu = {
            createBlankTexture: () => "tex-doomed",
            releaseTexture: (id: string) => { if (id === "tex-doomed") released = true },
            retainTexture: () => {},
            hasTexture: () => true,
            getTextureSize: () => ({ width: 960, height: 720 }),
        } as unknown as GPUContext

        const upstream: NodeOutput = {
            type: "renderer2d",
            renderable: {
                kind: "canvas2d",
                paint: () => { throw new Error("simulated paint failure") },
            },
        }
        const ctx = createGpuCtx(mockGpu, {
            getInput: (id) => id === "in-renderer2d" ? upstream : null,
        })
        const result = await renderer2dNode.execute(renderer2dNode.getDefaultParams(), ctx)
        expect(released).toBe(true)
        expect(result[0].output.type).toBe("empty")
    })

    test("no metadata → falls back to default resolution + viewport", async () => {
        let allocSize: { w: number; h: number } | null = null
        let capturedOpts: DrawOpts | null = null
        const mockGpu = {
            createBlankTexture: (w: number, h: number) => { allocSize = { w, h }; return "tex-target" },
            releaseTexture: () => {},
            retainTexture: () => {},
            hasTexture: () => true,
            getTextureSize: () => ({ width: 100, height: 100 }),
        } as unknown as GPUContext

        const upstream: NodeOutput = {
            type: "renderer2d",
            renderable: {
                kind: "canvas2d",
                paint: (_ctx, opts) => { capturedOpts = opts },
            },
            // metadata omitted on purpose
        }
        const ctx = createGpuCtx(mockGpu, {
            getInput: (id) => id === "in-renderer2d" ? upstream : null,
        })
        await renderer2dNode.execute(renderer2dNode.getDefaultParams(), ctx)
        expect(allocSize).not.toBe(null)
        expect(capturedOpts).not.toBe(null)
        // DEFAULT_RESOLUTION is the source-directive default; whatever it is,
        // backing is display × pixelRatio.
        expect(allocSize!.w).toBe(capturedOpts!.width * capturedOpts!.pixelRatio)
        expect(allocSize!.h).toBe(capturedOpts!.height * capturedOpts!.pixelRatio)
        // Viewport defaulted to [-10, 10] × [-10, 10] until task #7 wires
        // node-level viewport params.
        expect(capturedOpts!.viewport.xmin).toBe(-10)
        expect(capturedOpts!.viewport.xmax).toBe(10)
        expect(capturedOpts!.viewport.ymin).toBe(-10)
        expect(capturedOpts!.viewport.ymax).toBe(10)
    })

    test("metadata.suggestedViewport flows through to paint opts", async () => {
        let capturedOpts: DrawOpts | null = null
        const mockGpu = {
            createBlankTexture: () => "tex",
            releaseTexture: () => {},
            retainTexture: () => {},
            hasTexture: () => true,
            getTextureSize: () => ({ width: 100, height: 100 }),
        } as unknown as GPUContext
        const upstream: NodeOutput = {
            type: "renderer2d",
            renderable: {
                kind: "canvas2d",
                paint: (_ctx, opts) => { capturedOpts = opts },
            },
            metadata: {
                suggestedResolution: { width: 200, height: 150 },
                suggestedViewport: { xmin: -5, xmax: 5, ymin: -3, ymax: 3 },
            },
        }
        const ctx = createGpuCtx(mockGpu, {
            getInput: (id) => id === "in-renderer2d" ? upstream : null,
        })
        await renderer2dNode.execute({}, ctx)
        expect(capturedOpts).not.toBe(null)
        expect(capturedOpts!.width).toBe(200)
        expect(capturedOpts!.height).toBe(150)
        expect(capturedOpts!.viewport).toEqual({ xmin: -5, xmax: 5, ymin: -3, ymax: 3 })
    })

    test("no GPU on context → emits empty", async () => {
        const upstream: NodeOutput = {
            type: "renderer2d",
            renderable: { kind: "canvas2d", paint: () => {} },
        }
        const ctx = createMockContext({
            gpu: undefined,
            getInput: (id) => id === "in-renderer2d" ? upstream : null,
        })
        const result = await renderer2dNode.execute(renderer2dNode.getDefaultParams(), ctx)
        expect(result[0].output.type).toBe("empty")
    })

    test("nothing on its input: it waits for it, a note the pipeline reports (#1404)", async () => {
        const result = await renderer2dNode.execute(renderer2dNode.getDefaultParams(), createMockContext({ getInput: () => null }))
        const out = result[0].output
        expect(out.type === "empty" ? out.waitingFor : out.type).toEqual(["in-renderer2d"])
    })

    test("createBlankTexture returns empty string → emits empty (no leak)", async () => {
        let paintCalled = false
        const mockGpu = {
            createBlankTexture: () => "",
            releaseTexture: () => {},
            retainTexture: () => {},
            hasTexture: () => true,
        } as unknown as GPUContext
        const upstream: NodeOutput = {
            type: "renderer2d",
            renderable: { kind: "canvas2d", paint: () => { paintCalled = true } },
        }
        const ctx = createGpuCtx(mockGpu, {
            getInput: (id) => id === "in-renderer2d" ? upstream : null,
        })
        const result = await renderer2dNode.execute(renderer2dNode.getDefaultParams(), ctx)
        expect(paintCalled).toBe(false)
        expect(result[0].output.type).toBe("empty")
    })
})

// Renderable dispatch — end-to-end pixel test (requires GPU)

describeIf(isGPUAvailable(), "renderer2d dispatcher — Renderable end-to-end", () => {
    let gpu: GPUContext

    beforeEach(() => {
        gpu = createGPUContext()!
    })

    test("canvas2d Renderable paints into the dispatcher-allocated target", async () => {
        const renderable: Canvas2DRenderable = {
            kind: "canvas2d",
            paint: (ctx, opts) => {
                // Fill half + half with two known colors in display coords;
                // dispatcher scaled the ctx by pixelRatio so we draw in
                // display coords here.
                ctx.fillStyle = "rgb(220, 30, 30)"
                ctx.fillRect(0, 0, opts.width / 2, opts.height)
                ctx.fillStyle = "rgb(30, 30, 220)"
                ctx.fillRect(opts.width / 2, 0, opts.width / 2, opts.height)
            },
        }
        // Resolution flows through metadata (upstream-owned). Renderer2D
        // itself has no resolution knobs.
        const upstream: NodeOutput = {
            type: "renderer2d",
            renderable,
            metadata: { suggestedResolution: { width: 40, height: 30 } },
        }
        const ctx = createGpuCtx(gpu, {
            getInput: (id) => id === "in-renderer2d" ? upstream : null,
        })
        const result = await renderer2dNode.execute({}, ctx)
        expect(result[0].output.type).toBe("image")
        if (result[0].output.type !== "image") return
        const tex = result[0].output.handle.textureId!
        // Backing 80x60 (display 40x30 × pixelRatio 2). Sample mid-half.
        assertGPUPixel(tex, 20, 30, { r: 220, g: 30, b: 30, a: 255 }, 4)
        assertGPUPixel(tex, 60, 30, { r: 30, g: 30, b: 220, a: 255 }, 4)
    })
})
