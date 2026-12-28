// Stamp: one landform put on a height: a peak, a crater, a mesa, a flat for a
// town. A shape (built in, or a picture), a footprint (centre, size, turn), an
// absolute height span, a combine, and one falloff whose rim noise moves only
// the edge. kernel.ts holds the pass.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { StampParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { ShaderOutputFormat } from "../../shaderOutputFormat"
import { STAMP_KERNEL, STAMP_COMBINES } from "./kernel"

const STAMP_DEFAULTS: StampParams = {
    shape: "radial",
    combine: "max",
    centerX: 0.5,
    centerY: 0.5,
    size: 0.4,
    aspect: 1,
    rotation: 0,
    base: 0,
    span: 0.6,
    falloff: 0.6,
    ease: "smooth",
    strength: 1,
    edgeNoise: 0.15,
    edgeScale: 6,
    seed: 1,
}

/** The kernel's uniforms and params for a picture of w x h. A length is a
 *  share of the picture's longer side, as every map node's (sharePx, when it
 *  lands). */
function stampUniforms(p: StampParams, w: number, h: number): { params: [number, number, number, number]; uniforms: number[] } {
    const width = p.size * Math.max(w, h)
    const aspect = Math.max(0.01, p.aspect)
    const turn = p.rotation * Math.PI / 180
    return {
        params: [Math.max(0, STAMP_COMBINES.indexOf(p.combine)), p.shape === "box" ? 1 : 0, 0, 0],
        uniforms: [
            p.centerX * w, p.centerY * h, width / 2, width / aspect / 2,
            Math.cos(turn), Math.sin(turn), p.base, p.span,
            p.falloff, p.ease === "linear" ? 0 : 1, p.strength, p.edgeNoise,
            p.edgeScale, Math.round(p.seed), 0, 0,
        ],
    }
}

const share = { type: "slider", min: 0, max: 1, step: 0.001, display: "percent" } as const

export const stampNode: NodeDefinition<"stamp"> = {
    type: "stamp",
    displayName: "Stamp",
    searchAliases: ["peak", "crater", "mesa", "hill", "plateau", "landform", "terrain"],
    description: "One landform on a height: a peak, a crater, a mesa or a flat, with a wandering rim",
    category: "FILTERS",
    family: "heightNormal",
    capabilities: { followsInput: true },
    // The Shape is a footprint: only the Height sets the picture's size.
    sizeInputs: ["in-image"],

    ports: {
        inputs: [
            { id: "in-image", name: "Height", type: "image" },
            { id: "in-shape", name: "Shape", type: "image" },
        ],
        outputs: [{ id: "out-image", name: "Height", type: "image" }],
    },

    parameters: {
        shape: {
            type: "select", label: "Shape",
            description: "The footprint: Radial is round, Box square. With a picture wired to Shape, its brightness is the stamp's height across the footprint.",
            default: STAMP_DEFAULTS.shape,
            options: [{ label: "Radial", value: "radial" }, { label: "Box", value: "box" }],
        },
        combine: {
            type: "select", label: "Combine",
            description: "How the stamp meets the height under it. Max raises (a peak), Min cuts (a crater, a lake bed), Override sets it (a flat for a town), Add and Subtract build on it, Blend goes halfway.",
            default: STAMP_DEFAULTS.combine,
            options: [
                { label: "Override", value: "override" },
                { label: "Max", value: "max" },
                { label: "Min", value: "min" },
                { label: "Add", value: "add" },
                { label: "Subtract", value: "subtract" },
                { label: "Blend", value: "blend" },
            ],
        },
        centerX: { ...share, label: "Center X", default: STAMP_DEFAULTS.centerX, description: "Where the stamp sits across the picture: 0 the left edge, 50% the middle.", animatable: true },
        centerY: { ...share, label: "Center Y", default: STAMP_DEFAULTS.centerY, description: "Where the stamp sits down the picture: 0 the top edge, 50% the middle.", animatable: true },
        size: { ...share, label: "Size", default: STAMP_DEFAULTS.size, min: 0.001, description: "How wide the footprint is, a share of the picture's longer side. 40% is a big mountain; 5% a hill.", animatable: true },
        base: { ...share, label: "Base", default: STAMP_DEFAULTS.base, description: "The stamp's lowest height, on the height's own 0 to 100% scale: a crater's floor, a mesa's foot." },
        span: { ...share, label: "Span", default: STAMP_DEFAULTS.span, description: "How far above Base the stamp's top stands. A mesa from 30% to 55% is Base 30%, Span 25%; the same numbers wherever it sits." },
        falloff: { ...share, label: "Falloff", default: STAMP_DEFAULTS.falloff, description: "How much of the radius the edge eases over. 0 is a cliff; 100% slopes from the centre, a peak." },
        seed: {
            type: "slider", label: "Seed", default: STAMP_DEFAULTS.seed, min: 0, max: 9999, step: 1,
            description: "Rolls a different wander for the rim.",
        },
        aspect: {
            group: "More",
            type: "slider", label: "Aspect", default: STAMP_DEFAULTS.aspect, min: 0.1, max: 10, step: 0.01,
            description: "Width over height. 1 is round or square; 3 a long ridge or a road's flat.",
        },
        rotation: {
            group: "More",
            type: "slider", label: "Rotation", default: STAMP_DEFAULTS.rotation, min: -180, max: 180, step: 1, unit: "°",
            description: "Turns the footprint and its Shape picture clockwise.", animatable: true,
        },
        ease: {
            group: "More",
            type: "select", label: "Ease", default: STAMP_DEFAULTS.ease,
            description: "Smooth rounds the top and foot of the slope; Linear is a straight cone or ramp.",
            options: [{ label: "Smooth", value: "smooth" }, { label: "Linear", value: "linear" }],
        },
        strength: { ...share, group: "More", label: "Strength", default: STAMP_DEFAULTS.strength, description: "How far the stamp goes toward its combine. 100% full; 50% halfway, a softened stamp." },
        edgeNoise: { ...share, group: "More", label: "Rim Noise", default: STAMP_DEFAULTS.edgeNoise, description: "How far the rim wanders in and out, a share of the radius. The top stays whole. 0 is a clean edge; around 15% reads as natural." },
        edgeScale: {
            group: "More",
            type: "slider", label: "Rim Scale", default: STAMP_DEFAULTS.edgeScale, min: 1, max: 32, step: 0.1,
            description: "How many bumps go round the rim. Around 6 for a mountain's spurs, 20 for a ragged crater.",
        },
    },

    parameterGroups: { More: { collapsed: true } },

    getDefaultParams(): StampParams {
        return { ...STAMP_DEFAULTS }
    },

    async execute(params: StampParams, context: ExecutionContext): Promise<PortOutput[]> {
        const gpu = context.gpu
        if (!gpu) return [{ portId: "out-image", output: { type: "error", message: "Stamp needs the GPU" } }]
        if (context.isCancelled()) return [{ portId: "out-image", output: { type: "empty" } }]

        const p: StampParams = { ...STAMP_DEFAULTS, ...params }
        const heightIn = context.getInput("in-image")
        const shapeIn = context.getInput("in-shape")
        const height = heightIn?.type === "image" ? heightIn.handle : null
        const shape = shapeIn?.type === "image" ? shapeIn.handle : null
        if ((height && !height.isGPU) || (shape && !shape.isGPU)) {
            return [{ portId: "out-image", output: { type: "error", message: "Stamp: a picture is not on the GPU" } }]
        }

        // A wired height sets the size and keeps its precision; with none,
        // the stamp is born here, at the document's size, in float.
        const w = height?.width ?? context.outputSize.width
        const h = height?.height ?? context.outputSize.height
        const { params: k, uniforms } = stampUniforms(p, w, h)
        k[2] = shape?.isGPU ? 1 : 0
        const result = gpu.compileAndRunShader(
            STAMP_KERNEL.forPlatform(),
            height?.isGPU ? height.textureId : "",
            w, h,
            k[0], k[1], k[2], k[3],
            [shape?.isGPU ? shape.textureId : ""],
            uniforms,
            height ? ShaderOutputFormat.MatchInput : ShaderOutputFormat.RGBA32F,
        )
        if (!result?.textureId) {
            return [{ portId: "out-image", output: { type: "error", message: `Stamp: ${result?.error || "the pass failed"}` } }]
        }
        return [{ portId: "out-image", output: { type: "image", handle: createGPUImageHandle("stamp", result.textureId, w, h) } }]
    },
}
