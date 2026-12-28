// Route: the cheapest way from one spot to another across a cost picture
// (steep ground, water, anything painted dear), as a road or a trail takes
// it. The search is exact and on the CPU on purpose (native ImagingRoute; the
// why is in its file). The pack before it and the line after it are GPU
// passes.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext, PathPoint } from "../../../pipeline"
import type { RouteParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { inputsOnGPU, sharePx } from "../../_drainage"
import { waitingFor } from "../../_waiting"
import { ROUTE_PACK_KERNEL, ROUTE_MASK_KERNEL, routePointScale } from "./kernels"

const OUTPUTS = ["out-path", "out-mask"] as const

export const ROUTE_DEFAULTS: RouteParams = {
    startX: 0.1, startY: 0.9, endX: 0.9, endY: 0.1,
    distanceCost: 0.05, wallAt: 1, detail: 512, lineWidth: 0.006, smooth: 0.5,
}

/** The search grid for a picture: its longer side `detail` pixels at most. */
function searchSize(width: number, height: number, detail: number): { w: number; h: number } {
    const k = Math.min(1, Math.max(16, Math.round(detail)) / Math.max(width, height))
    return { w: Math.max(1, Math.round(width * k)), h: Math.max(1, Math.round(height * k)) }
}

/** The route's points in pixels of a `w` by `h` search grid, start to end;
 *  empty when walls cut the end off. */
async function searchRoute(
    context: ExecutionContext,
    gpu: GPUContext,
    costId: string,
    w: number,
    h: number,
    p: RouteParams,
): Promise<{ points: Float32Array } | { error: string }> {
    if (!gpu.computeRoute) return { error: "this build has no route search" }
    const packed = gpu.compileAndRunShader(
        ROUTE_PACK_KERNEL.forPlatform(), costId, w, h, 0, 0, 0, 0,
        undefined, undefined, ShaderOutputFormat.RGBA8,
    )
    if (!packed?.textureId) return { error: packed?.error || "the pack pass failed" }
    const at = (share: number, size: number) => Math.min(size - 1, Math.max(0, Math.floor(share * size)))
    const start: [number, number] = [at(p.startX, w), at(p.startY, h)]
    const end: [number, number] = [at(p.endX, w), at(p.endY, h)]
    const base = Math.max(1e-4, p.distanceCost)
    // 1 is no walls: past the binding's 0..1.
    const block = p.wallAt >= 1 ? 2 : Math.max(0, p.wallAt)
    const result = context.blockingAssetLoads || !gpu.computeRouteAsync
        ? gpu.computeRoute(packed.textureId, start[0], start[1], end[0], end[1], base, block, p.smooth)
        : await gpu.computeRouteAsync(packed.textureId, start, end, base, block, p.smooth)
    gpu.releaseTexture(packed.textureId)
    if (!result) return { error: "the search failed" }
    return { points: new Float32Array(result) }
}

/** The route drawn on a `width` by `height` picture: a texture the caller
 *  owns, or "". `points` are in pixels of a grid `scaleX` by `scaleY`
 *  times smaller. */
function drawRoute(
    gpu: GPUContext,
    costId: string,
    points: Float32Array,
    scaleX: number,
    scaleY: number,
    width: number,
    height: number,
    halfWidth: number,
): string {
    const count = points.length / 2
    if (count === 0) {
        return gpu.compileAndRunShader(
            ROUTE_MASK_KERNEL.forPlatform(), costId, width, height, 0, halfWidth, 1, 0,
            [costId], undefined, ShaderOutputFormat.RGBA8,
        )?.textureId ?? ""
    }
    const fixed = routePointScale(Math.max(width, height))
    const bytes = new Uint8Array(count * 4)
    for (let i = 0; i < count; i++) {
        const x = Math.min(65535, Math.max(0, Math.round(points[i * 2] * scaleX * fixed)))
        const y = Math.min(65535, Math.max(0, Math.round(points[i * 2 + 1] * scaleY * fixed)))
        bytes[i * 4] = x >> 8
        bytes[i * 4 + 1] = x & 255
        bytes[i * 4 + 2] = y >> 8
        bytes[i * 4 + 3] = y & 255
    }
    const pointsId = gpu.createTextureFromRGBA(bytes, count, 1)
    if (!pointsId) return ""
    const mask = gpu.compileAndRunShader(
        ROUTE_MASK_KERNEL.forPlatform(), costId, width, height, count, halfWidth, fixed, 0,
        [pointsId], undefined, ShaderOutputFormat.RGBA8,
    )
    gpu.releaseTexture(pointsId)
    return mask?.textureId ?? ""
}

export const routeNode: NodeDefinition<"route"> = {
    type: "route",
    displayName: "Route",
    description: "The cheapest way between two spots across a cost picture, as a road would take it.",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },
    icon: "arrow-up-right",

    ports: {
        inputs: [
            { id: "in-image", name: "Cost", type: "image" },
        ],
        outputs: [
            { id: "out-path", name: "Path", type: "path" },
            { id: "out-mask", name: "Mask", type: "image" },
        ],
    },

    parameters: {
        startX: {
            type: "slider", label: "Start X", display: "percent",
            description: "Where the route starts, across the picture: 0% the left edge, 100% the right.",
            default: ROUTE_DEFAULTS.startX, min: 0, max: 1, step: 0.001,
        },
        startY: {
            type: "slider", label: "Start Y", display: "percent",
            description: "Where the route starts, down the picture: 0% the top, 100% the bottom.",
            default: ROUTE_DEFAULTS.startY, min: 0, max: 1, step: 0.001,
        },
        endX: {
            type: "slider", label: "End X", display: "percent",
            description: "Where the route ends, across the picture.",
            default: ROUTE_DEFAULTS.endX, min: 0, max: 1, step: 0.001,
        },
        endY: {
            type: "slider", label: "End Y", display: "percent",
            description: "Where the route ends, down the picture.",
            default: ROUTE_DEFAULTS.endY, min: 0, max: 1, step: 0.001,
        },
        distanceCost: {
            type: "slider", label: "Distance Cost",
            description: "What each step costs on free ground, beside the cost picture (white costs 1 a step). Low lets the route wind far around anything dear; high draws it straighter. 0.05 makes a road that bends around hills but crosses a valley.",
            default: ROUTE_DEFAULTS.distanceCost, min: 0.001, max: 1, step: 0.001,
        },
        wallAt: {
            type: "slider", label: "Wall At", display: "percent",
            description: "Ground at least this costly cannot be crossed at all, as deep water or a cliff. 100% is no walls. With the end walled off, the route is empty.",
            default: ROUTE_DEFAULTS.wallAt, min: 0, max: 1, step: 0.01,
        },
        detail: {
            type: "slider", label: "Detail", unit: "px",
            description: "How finely the route reads the cost picture: the longer side of the grid it searches. 512 is quick and follows hills well; raise it for a route that must thread narrow gaps.",
            default: ROUTE_DEFAULTS.detail, min: 64, max: 2048, step: 1,
        },
        smooth: {
            type: "slider", label: "Smooth", display: "percent",
            description: "Straightens the route and rounds its corners, as a road is laid out, but only where that costs little more and never through a wall, so it still keeps off what the route kept off. 0% keeps the search's own zigzag steps; 50% reads as a road.",
            default: ROUTE_DEFAULTS.smooth, min: 0, max: 1, step: 0.01,
        },
        lineWidth: {
            type: "slider", label: "Line Width", display: "percent",
            description: "How wide the route's line is, as a share of the picture's longer side. 0.6% reads as a road on a map.",
            default: ROUTE_DEFAULTS.lineWidth, min: 0.001, max: 0.05, step: 0.001,
        },
    },

    getDefaultParams(): RouteParams {
        return { ...ROUTE_DEFAULTS }
    },

    async execute(params: RouteParams, context: ExecutionContext): Promise<PortOutput[]> {
        const all = (output: PortOutput["output"]): PortOutput[] => OUTPUTS.map(portId => ({ portId, output }))
        const input = context.getInput("in-image")
        if (!input || input.type !== "image") return waitingFor("in-image", OUTPUTS)
        const gpu = context.gpu
        if (!gpu) return all({ type: "error", message: "Route needs the GPU" })
        if (context.isCancelled()) return all({ type: "empty" })
        const p = { ...ROUTE_DEFAULTS, ...params }
        const inputs = inputsOnGPU(gpu, "route-in")
        const cost = inputs.onGPU(input.handle)
        if (!cost.isGPU) {
            inputs.release()
            return all({ type: "error", message: "Route: the cost could not reach the GPU" })
        }
        const W = cost.width, H = cost.height
        const grid = searchSize(W, H, p.detail)
        const found = await searchRoute(context, gpu, cost.textureId, grid.w, grid.h, p)
        if ("error" in found) {
            inputs.release()
            return all({ type: "error", message: `Route: ${found.error}` })
        }
        if (context.isCancelled()) {
            inputs.release()
            return all({ type: "empty" })
        }
        // Shares of the picture, as the path type keeps them: the same route
        // at any size.
        const points: PathPoint[] = []
        for (let i = 0; i + 1 < found.points.length; i += 2) {
            points.push({ x: found.points[i] / grid.w, y: found.points[i + 1] / grid.h })
        }
        const mask = drawRoute(gpu, cost.textureId, found.points, W / grid.w, H / grid.h, W, H, sharePx(p.lineWidth, W, H) / 2)
        inputs.release()
        if (!mask) return all({ type: "error", message: "Route: the line pass failed" })
        return [
            { portId: "out-path", output: { type: "path", points } },
            { portId: "out-mask", output: { type: "image", handle: createGPUImageHandle("route-mask", mask, W, H) } },
        ]
    },
}
