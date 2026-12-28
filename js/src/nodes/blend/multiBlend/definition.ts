// Blends up to 8 layers, each with its own blend mode and opacity.

import type { NodeDefinition, PortDefinition, ParameterSchema, GPUOpResult } from "../../types"
import type { PortOutput, ExecutionContext, ImageHandle, GPUImageHandle, GPUContext } from "../../../pipeline"
import type { MultiBlendParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle, cloneHandle } from "../../imageHandles"
import { BLEND_MODE_MAP, blendChannel, type BlendMode } from "../blendUtils"
import { fitInputs } from "../../_mixSize"
import { waitingFor } from "../../_waiting"

const BLEND_MODE_OPTIONS = [
    { label: "Normal", value: "normal" },
    { label: "Multiply", value: "multiply" },
    { label: "Screen", value: "screen" },
    { label: "Overlay", value: "overlay" },
    { label: "Soft Light", value: "softLight" },
    { label: "Hard Light", value: "hardLight" },
    { label: "Add", value: "add" },
    { label: "Darken", value: "darken" },
    { label: "Lighten", value: "lighten" },
    { label: "Color Dodge", value: "colorDodge" },
    { label: "Color Burn", value: "colorBurn" },
    { label: "Linear Burn", value: "linearBurn" },
    { label: "Vivid Light", value: "vividLight" },
    { label: "Linear Light", value: "linearLight" },
    { label: "Pin Light", value: "pinLight" },
    { label: "Difference", value: "difference" },
    { label: "Exclusion", value: "exclusion" },
    { label: "Subtract", value: "subtract" },
    { label: "Hue", value: "hue" },
    { label: "Saturation", value: "saturation" },
    { label: "Color", value: "color" },
    { label: "Luminosity", value: "luminosity" },
]

const MAX_LAYERS = 8

// The layerCount values at which layer `min` is visible.
function layerCountValuesForMin(min: number): number[] {
    const values: number[] = []
    for (let i = min; i <= MAX_LAYERS; i++) {
        values.push(i)
    }
    return values
}

function makeInputPorts(): PortDefinition[] {
    const ports: PortDefinition[] = []
    for (let i = 1; i <= 8; i++) {
        ports.push({
            id: `in-layer${i}`,
            name: `Layer ${i}`,
            type: "image",
            // In the ports section, not on its Mode row: a param-row port
            // is a diamond that drives its row, and a layer drives no row.
            // Layers 1-2 always show; the rest grow as they are wired.
            ...(i > 2 ? { visibleWhen: { param: "layerCount", min: i } } : {}),
        })
    }
    return ports
}

function makeLayerParams(): Record<string, ParameterSchema> {
    const params: Record<string, ParameterSchema> = {}
    for (let i = 1; i <= 8; i++) {
        const group = `Layer ${i}`
        // A layer past the shown ones hides its rows; the values stay, so a
        // layer wired again gets its Mode and Opacity back.
        const visibleWhen = i > 2
            ? { param: "layerCount", values: layerCountValuesForMin(i) }
            : undefined
        // Layer 1 is the bottom of the stack: nothing under it to blend
        // with, so its Mode and Opacity draw nothing and show no row. The
        // keys stay, so a saved or scripted value still loads.
        const bottom = i === 1 ? { deprecated: true } : {}

        params[`mode${i}`] = {
            type: "select",
            label: "Mode",
            default: "normal",
            options: BLEND_MODE_OPTIONS,
            group,
            ...(visibleWhen ? { visibleWhen } : {}),
            ...bottom,
        }
        params[`opacity${i}`] = {
            type: "slider",
            label: "Opacity",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
            group,
            ...(visibleWhen ? { visibleWhen } : {}),
            ...bottom,
        }
    }
    return params
}

export const multiBlendNode: NodeDefinition<"multiBlend"> = {
    type: "multiBlend",
    displayName: "Multi-Blend",
    description: "Stacks up to 8 layers, each with its own blend mode and opacity",
    category: "BLEND",
    searchAliases: ["composite", "stack"],
    // Layers 1-2 show, then one spare past the highest wired, to Layer 8 (the
    // hidden `layerCount` count, a dropdown before port review B6).
    capabilities: {
        followsInput: true,
        growingInputs: { param: "layerCount", prefix: "in-layer", max: MAX_LAYERS, always: 2 },
    },
    // Reads only its own pixel: a tiling input stays tiling (keepsTiles).
    keepsTiles: true,

    // Composite was this at Normal 100% with a Base under three layers:
    // Base, Layer 1-3 are Layer 1-4 here, in the same order.
    formerTypes: {
        composite: {
            ports: { "in-base": "in-layer1", "in-layer1": "in-layer2", "in-layer2": "in-layer3", "in-layer3": "in-layer4" },
            // Its only param was the hidden layer count, which the wires set.
            params: () => ({}),
        },
    },

    ports: {
        inputs: makeInputPorts(),
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: makeLayerParams(),

    getDefaultParams(): MultiBlendParams {
        return {
            mode1: "normal", opacity1: 1,
            mode2: "normal", opacity2: 1,
            mode3: "normal", opacity3: 1,
            mode4: "normal", opacity4: 1,
            mode5: "normal", opacity5: 1,
            mode6: "normal", opacity6: 1,
            mode7: "normal", opacity7: 1,
            mode8: "normal", opacity8: 1,
        }
    },

    async execute(
        params: MultiBlendParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        // Every wired layer: the count follows the wires, so none is hidden.
        const layers: { handle: ImageHandle; mode: BlendMode; opacity: number }[] = []

        for (let i = 1; i <= MAX_LAYERS; i++) {
            const input = context.getInput(`in-layer${i}`)
            if (input && input.type === "image") {
                const modeKey = `mode${i}` as keyof MultiBlendParams
                const opacityKey = `opacity${i}` as keyof MultiBlendParams
                layers.push({
                    handle: input.handle,
                    mode: (params[modeKey] as BlendMode) ?? "normal",
                    opacity: (params[opacityKey] as number) ?? 1,
                })
            }
        }

        if (layers.length === 0) {
            return waitingFor("in-layer1")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        // Single layer: clone it, NEVER pass upstream through: cache eviction would
        // free the upstream node's texture under us.
        if (layers.length === 1) {
            const only = layers[0].handle
            if (context.gpu && only.isGPU) {
                const textureId = context.gpu.blendTextures(
                    only.textureId, only.textureId, 0, 0
                )
                if (textureId && textureId.length > 0) {
                    const handle = createGPUImageHandle("multiBlend", textureId, only.width, only.height)
                    return [{ portId: "out-image", output: { type: "image", handle } }]
                }
            }
            if (!only.isGPU) {
                const handle = cloneHandle("multiBlend", only)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            // Said, not blank: a GPU input has no CPU path.
            return [{ portId: "out-image", output: { type: "error", message: "Failed to create owned copy of input image" } }]
        }

        const fit = fitInputs(layers.map(l => l.handle), context.gpu)!
        try {
            return multiBlendFitted(layers.map((l, i) => ({ ...l, handle: fit.handles[i]! })), fit.width, fit.height, context)
        } finally {
            fit.release()
        }
    },
}

interface MultiBlendLayer<H = ImageHandle> { handle: H; mode: BlendMode; opacity: number }

/** The GPU path, shared by the executor and the script API: each layer
 *  blended onto the stack below it in order, by its mode and opacity (Normal
 *  is premultiplied Porter-Duff over). The layers are one size (fitInputs);
 *  the first one's mode and opacity are not read. Two or more layers. */
export function runMultiBlendGPU(
    gpu: GPUContext,
    layers: ReadonlyArray<{ textureId: string; mode: BlendMode; opacity: number }>,
    width: number,
    height: number,
): GPUOpResult {
    if (layers.length < 2) return { error: "Multi-Blend: two layers or more" }
    let current = layers[0].textureId
    let owns = false
    for (let i = 1; i < layers.length; i++) {
        const next = gpu.blendTextures(current, layers[i].textureId, BLEND_MODE_MAP[layers[i].mode] ?? 0, layers[i].opacity ?? 1)
        // The previous intermediate, never an input.
        if (owns) gpu.releaseTexture(current)
        if (!next || next.length === 0) return { error: "Multi-Blend: blendTextures failed" }
        current = next
        owns = true
    }
    return { textureId: current, width, height, tiles: false }
}

function multiBlendFitted(
    layers: MultiBlendLayer[],
    width: number,
    height: number,
    context: ExecutionContext,
): PortOutput[] {
    if (context.gpu && layers.every((l): l is MultiBlendLayer<GPUImageHandle> => l.handle.isGPU)) {
        const r = runMultiBlendGPU(context.gpu, layers.map(l => ({ textureId: l.handle.textureId, mode: l.mode, opacity: l.opacity })), width, height)
        if (!("error" in r)) {
            const handle = createGPUImageHandle("multiBlend", r.textureId, width, height)
            return [{ portId: "out-image", output: { type: "image", handle } }]
        }
    }

    // CPU fallback
    const handle = createCPUImageHandle("multiBlend", width, height)

    // GPU-only layers, and CPU ones without pixels, are skipped.
    const baseHandle = layers[0].handle
    if (!baseHandle.isGPU) {
        if (baseHandle.data) handle.data.set(baseHandle.data)

        for (let layerIdx = 1; layerIdx < layers.length; layerIdx++) {
            const overlay = layers[layerIdx]
            if (overlay.handle.isGPU || !overlay.handle.data) continue

            const mode = overlay.mode
            const opacity = overlay.opacity
            const overlayData = overlay.handle.data

            if (mode === "normal") {
                overStraight(handle.data, overlayData, opacity)
                continue
            }
            for (let i = 0; i < handle.data.length; i += 4) {
                const blendedR = blendChannel(handle.data[i], overlayData[i], mode)
                const blendedG = blendChannel(handle.data[i + 1], overlayData[i + 1], mode)
                const blendedB = blendChannel(handle.data[i + 2], overlayData[i + 2], mode)

                handle.data[i] = Math.floor(handle.data[i] + (blendedR - handle.data[i]) * opacity)
                handle.data[i + 1] = Math.floor(handle.data[i + 1] + (blendedG - handle.data[i + 1]) * opacity)
                handle.data[i + 2] = Math.floor(handle.data[i + 2] + (blendedB - handle.data[i + 2]) * opacity)
                handle.data[i + 3] = Math.max(handle.data[i + 3], overlayData[i + 3])
            }
        }
    }

    return [{ portId: "out-image", output: { type: "image", handle } }]
}

/** Normal on the CPU (straight-alpha bytes): Porter-Duff over, the top's
 *  alpha scaled by the opacity, as the GPU's premultiplied over draws it. */
function overStraight(base: Uint8Array, top: Uint8Array, opacity: number): void {
    for (let i = 0; i < base.length; i += 4) {
        const ta = (top[i + 3] / 255) * opacity
        const ba = base[i + 3] / 255
        const outA = ta + ba * (1 - ta)
        for (let c = 0; c < 3; c++) {
            base[i + c] = outA > 0.001 ? Math.floor((top[i + c] * ta + base[i + c] * ba * (1 - ta)) / outA) : 0
        }
        base[i + 3] = Math.floor(outA * 255)
    }
}
