// Path: a line over a picture (a road, a river) as a field the nodes after it
// read. Four channels: distance to the line, distance past its edge, the
// line's height there (graded to a maximum slope), its width there. So carve,
// paint and clear are each one simple node after it. kernel.ts holds the two
// passes.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext, PathPoint } from "../../../pipeline"
import type { PathParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { waitingFor } from "../../_waiting"
import { PATH_FIELD_KERNEL, PATH_MAX_POINTS, PATH_PREVIEW_KERNEL, PATH_PREVIEW_MAX, PATH_PROFILE_KERNEL, PATH_UNIFORM_SLOTS } from "./kernel"

const PATH_DEFAULTS: PathParams = {
    width: 0.03,
    maxSlope: 0.5,
    grade: "cut",
}

const GRADES: readonly PathParams["grade"][] = ["cut", "fill", "both"]

/** The points the passes take: the finite ones, thinned evenly to
 *  PATH_MAX_POINTS with both ends kept. */
function usablePoints(points: readonly PathPoint[]): PathPoint[] {
    const ok = points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y))
    if (ok.length <= PATH_MAX_POINTS) return ok
    const out: PathPoint[] = []
    for (let k = 0; k < PATH_MAX_POINTS; k++) out.push(ok[Math.round(k * (ok.length - 1) / (PATH_MAX_POINTS - 1))])
    return out
}

/** The passes' uniforms for a picture of w x h: a share becomes pixels, a
 *  missing width takes the dial, a missing height says "the ground" (-1). */
function pathUniforms(p: PathParams, points: readonly PathPoint[], w: number, h: number, hasGround: boolean): number[] {
    const longer = Math.max(w, h)
    const u = new Array<number>(PATH_UNIFORM_SLOTS * 4).fill(0)
    u[0] = points.length
    u[1] = longer
    u[2] = Math.max(0, p.maxSlope)
    u[3] = hasGround ? 1 : 0
    points.forEach((pt, i) => {
        const o = 4 * (1 + i)
        u[o] = pt.x * w
        u[o + 1] = pt.y * h
        u[o + 2] = Math.max(0, pt.width ?? p.width) * longer
        u[o + 3] = typeof pt.height === "number" && Number.isFinite(pt.height) ? Math.max(0, pt.height) : -1
    })
    return u
}

export const pathNode: NodeDefinition<"path"> = {
    type: "path",
    displayName: "Path",
    description: "A road or river as a field: distance, past the edge, graded height, width",
    searchAliases: ["road", "river", "trail", "line", "distance", "spline", "terrain"],
    category: "FILTERS",
    family: "heightNormal",
    // The field is one picture: a video ground is not carried on.
    capabilities: { followsInput: false },
    // The line has no picture: only the ground sets the size.
    sizeInputs: ["in-image"],

    ports: {
        inputs: [
            { id: "in-path", name: "Path", type: "path" },
            { id: "in-image", name: "Height", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Field", type: "image" }],
    },

    parameters: {
        width: {
            type: "slider", label: "Width", default: PATH_DEFAULTS.width, min: 0, max: 0.25, step: 0.001, display: "percent",
            description: "How wide the line is where its points give no width, a share of the picture's longer side. 3% is a road on a whole map; 10% a broad river.",
            animatable: true,
        },
        maxSlope: {
            type: "slider", label: "Max Slope", default: PATH_DEFAULTS.maxSlope, min: 0, max: 4, step: 0.01, display: "percent",
            description: "How steeply the line may climb or fall: the most its height changes over the picture's longer side. 0 keeps it level; 50% rises at most half the height scale across the whole picture.",
            animatable: true,
        },
        grade: {
            type: "select", label: "Grade", default: PATH_DEFAULTS.grade,
            options: [{ label: "Cut", value: "cut" }, { label: "Fill", value: "fill" }, { label: "Both", value: "both" }],
            description: "Where the line goes when the ground is steeper than Max Slope. Cut digs through rises and never lifts the line over the ground (a river, a trench). Fill bridges dips and never sinks it under (a causeway). Both goes halfway, as a road does.",
        },
    },

    getDefaultParams(): PathParams {
        return { ...PATH_DEFAULTS }
    },

    async execute(params: PathParams, context: ExecutionContext): Promise<PortOutput[]> {
        const gpu = context.gpu
        if (!gpu) return [{ portId: "out-image", output: { type: "error", message: "Path needs the GPU" } }]
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]

        const line = context.getInput("in-path")
        const points = line?.type === "path" ? usablePoints(line.points) : []
        if (points.length === 0) return waitingFor("in-path")

        const p: PathParams = { ...PATH_DEFAULTS, ...params }
        const groundIn = context.getInput("in-image")
        const ground = groundIn?.type === "image" ? groundIn.handle : null
        if (ground && !ground.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Path: the Height is not on the GPU" } }]
        }
        const w = ground?.width ?? context.outputSize.width
        const h = ground?.height ?? context.outputSize.height
        const uniforms = pathUniforms(p, points, w, h, !!ground)

        const profile = gpu.compileAndRunShader(
            PATH_PROFILE_KERNEL.forPlatform(), ground?.isGPU ? ground.textureId : "",
            points.length, 1, w, h, Math.max(0, GRADES.indexOf(p.grade)), 0, [], uniforms, ShaderOutputFormat.RGBA32F,
        )
        if (!profile?.textureId) {
            return [{ portId: "out-image", output: { type: "error", message: `Path: ${profile?.error || "the profile pass failed"}` } }]
        }
        const field = gpu.compileAndRunShader(
            PATH_FIELD_KERNEL.forPlatform(), profile.textureId,
            w, h, 0, 0, 0, 0, [], uniforms, ShaderOutputFormat.RGBA32F,
        )
        gpu.releaseTexture(profile.textureId)
        if (!field?.textureId) {
            return [{ portId: "out-image", output: { type: "error", message: `Path: ${field?.error || "the field pass failed"}` } }]
        }
        const handle = createGPUImageHandle("path", field.textureId, w, h)
        // The board shows the distance, opaque: the field's alpha is the width, near clear.
        const fit = Math.min(1, PATH_PREVIEW_MAX / Math.max(w, h))
        const pw = Math.max(1, Math.round(w * fit))
        const ph = Math.max(1, Math.round(h * fit))
        const shown = gpu.compileAndRunShader(PATH_PREVIEW_KERNEL.forPlatform(), field.textureId, pw, ph, w, h, 0, 0, [], [], ShaderOutputFormat.RGBA8)
        const preview = shown?.textureId ? createGPUImageHandle("pathPreview", shown.textureId, pw, ph) : undefined
        return [{ portId: "out-image", output: preview ? { type: "image", handle, preview } : { type: "image", handle } }]
    },
}
