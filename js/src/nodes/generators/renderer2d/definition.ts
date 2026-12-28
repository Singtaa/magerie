// Owns the target texture between code renderers (JavaScript, Plot) and the
// image graph: allocates it, runs the upstream Renderable's paint into it,
// emits the image. No knobs: resolution and viewport come from the
// Renderable's `metadata`, filled from the generator's own directives
// (`//@resolution`, Plot's `//@xrange` / `//@yrange`), so Plot's viewport
// edits propagate without Renderer2D knowing anything about plotting.

import type { NodeDefinition } from "../../types"
import type {
    DrawOpts,
    ExecutionContext,
    GPUContext,
    PortOutput,
    Renderable,
    Renderer2DMetadata,
    ThemeSnapshot,
} from "../../../pipeline"
import { CanvasRenderingContext2D, CanvasRenderingContext2DRecorder, type Canvas2DContext } from "../../../canvas2d"
import { createGPUImageHandle } from "../../imageHandles"
import { DEFAULT_RESOLUTION } from "../../sourceDirectives"
import { waitingFor } from "../../_waiting"
import type { Renderer2DParams } from "../../../node-types"
import { isWindowsPlatform } from "../../../utils"

// A placeholder: pipeline code cannot read the active theme (only React can,
// via useTheme).
const PLACEHOLDER_THEME: ThemeSnapshot = {
    text: "#ffffff",
    textSecondary: "#a0a0a0",
    border: "#3c3c3c",
    background: "#161616",
    gridColor: "rgba(255,255,255,0.07)",
    gridColorMajor: "rgba(255,255,255,0.13)",
}

const DEFAULT_VIEWPORT = { xmin: -10, xmax: 10, ymin: -10, ymax: 10 }

/** Per axis. Devices cap at 16384; 8192 keeps the worst case at 256 MB RGBA8. */
const MAX_BACKING_DIM = 8192

// The recorder replays a canvas2d recipe in one native pass
// (gpu.drawCanvas2D), no per-primitive lowering, no readback. On by default on
// Windows, where D2D turns a ~36 ms readback-heavy frame into ~0.3 ms. Off on
// macOS: Metal's lowering only enqueues async dispatches (~0.5 ms/frame),
// while CoreGraphics rasterizes synchronously and uploads the canvas
// (~3.6 ms), and the lowering renders text too. strokeText is unsupported on
// both paths. See docs/canvas2d-rearchitecture.md.
let canvas2DRecorderEnabled = isWindowsPlatform()
export function setCanvas2DRecorderEnabled(enabled: boolean): void { canvas2DRecorderEnabled = enabled }
export function isCanvas2DRecorderEnabled(): boolean { return canvas2DRecorderEnabled }

/** Paints at pixel ratio 2 into a fresh target. The caller owns the returned
 *  texture. null on allocation or paint failure. */
export function renderRenderableToTexture(
    renderable: Renderable,
    metadata: Renderer2DMetadata | undefined,
    gpu: GPUContext,
    time: number,
): { textureId: string; width: number; height: number } | null {
    const width = metadata?.suggestedResolution?.width ?? DEFAULT_RESOLUTION.width
    const height = metadata?.suggestedResolution?.height ?? DEFAULT_RESOLUTION.height
    // The validator caps the DECLARED size at 8192, and ratio 2 would make a
    // 16384 backing (~1 GB RGBA8). Past the cap drop to 1x: retina sharpening
    // is invisible at those sizes.
    let pixelRatio = 2
    if (pixelRatio > 1 && (width * pixelRatio > MAX_BACKING_DIM || height * pixelRatio > MAX_BACKING_DIM)) {
        console.warn(
            `[Renderer2D] ${width}x${height} at pixelRatio ${pixelRatio} exceeds the ` +
            `${MAX_BACKING_DIM}px backing cap; rendering at 1x`,
        )
        pixelRatio = 1
    }
    const backingW = width * pixelRatio
    const backingH = height * pixelRatio

    const targetTexId = gpu.createBlankTexture(backingW, backingH, 0, 0, 0, 0)
    if (!targetTexId) return null

    const viewport = metadata?.suggestedViewport ?? DEFAULT_VIEWPORT

    const opts: DrawOpts = {
        width,
        height,
        pixelRatio,
        time,
        viewport,
        theme: PLACEHOLDER_THEME,
        gpu,
    }

    // The wrapper REPLACES its output texture on every fill/stroke, so read
    // the final id from the ctx after paint: `targetTexId` is dead by then.
    let finalTexId = targetTexId
    let ctx: CanvasRenderingContext2D | null = null
    try {
        // A recipe using something the backend can't render (a rich blend
        // mode) flags a fallback and re-runs through the lowering.
        let recorded = false
        if (canvas2DRecorderEnabled) {
            const rec = new CanvasRenderingContext2DRecorder({ width, height })
            ;(renderable.paint as (ctx: Canvas2DContext, opts: DrawOpts) => void)(rec, opts)
            if (!rec.needsFallback()) {
                const list = rec.finish()
                gpu.drawCanvas2D(
                    targetTexId, width, height, pixelRatio,
                    list.ops, list.textures.map(t => t.textureId),
                )
                finalTexId = targetTexId  // drawn in place; the target id is still live
                recorded = true
            }
        }
        if (!recorded) {
            ctx = new CanvasRenderingContext2D(gpu, {
                outputTextureId: targetTexId,
                width: backingW,
                height: backingH,
            })
            ctx.scale(pixelRatio, pixelRatio)
            // Renderable.paint takes `unknown` to avoid a canvas2d -> pipeline
            // import cycle.
            ;(renderable.paint as (ctx: Canvas2DContext, opts: DrawOpts) => void)(ctx, opts)
            finalTexId = ctx.getTextureId()
        }
    } catch (e) {
        if (typeof console !== "undefined") {
            console.warn("[Renderer2D] renderable.paint threw:", e instanceof Error ? e.message : String(e))
        }
        const liveTex = ctx ? ctx.getTextureId() : targetTexId
        gpu.releaseTexture(liveTex)
        return null
    }

    return { textureId: finalTexId, width: backingW, height: backingH }
}

/** Empty output without a GPU or on failure. */
function dispatchRenderable(
    renderable: Renderable,
    metadata: Renderer2DMetadata | undefined,
    context: ExecutionContext,
): PortOutput[] {
    const gpu = context.gpu
    if (!gpu) return [{ portId: "out-image", output: { type: "empty" } }]

    const rendered = renderRenderableToTexture(renderable, metadata, gpu, context.time ?? 0)
    if (!rendered) return [{ portId: "out-image", output: { type: "empty" } }]

    const handle = createGPUImageHandle("renderer2d", rendered.textureId, rendered.width, rendered.height)
    return [{ portId: "out-image", output: { type: "image", handle } }]
}

export const renderer2dNode: NodeDefinition<"renderer2d"> = {
    type: "renderer2d",
    displayName: "Renderer 2D",
    description: "Turns a live 2D scene into an image",
    category: "GENERATORS",
    width: 480,
    height: 360,
    minWidth: 240,
    minHeight: 200,
    paramsVersion: 1,
    capabilities: {
        sizing: { kind: "resizable" },
        sideFloatingPorts: true,
        suppressAutoHeader: true,
        userSized: true,
        timeDependent: true,
        // It paints its code renderer's recipe at the current time, so the
        // picture is as long as that renderer (a script's //@duration).
        lengthFromInputs: true,
        hasOwnPreview: true,
    },

    ports: {
        inputs: [{ id: "in-renderer2d", name: "In", type: "renderer2d" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {},

    getDefaultParams(): Renderer2DParams {
        return {}
    },

    async execute(
        _params: Renderer2DParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-renderer2d")
        if (!input || input.type !== "renderer2d") return waitingFor("in-renderer2d")
        return dispatchRenderable(input.renderable, input.metadata, context)
    },
}
