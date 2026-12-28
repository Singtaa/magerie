// k-means in OKLCH: natively (GPU resize + readback + native k-means), in JS
// without a GPU. The board's own passes read the downsample back on a later
// frame (#1307), so an upstream drag never waits on the GPU here; a pass run
// to answer a read (an export, a picture: blockingAssetLoads) reads it now,
// so what leaves the board is never an earlier palette.

import type { NodeDefinition, PortDefinition } from "../../types"
import type { PortOutput, ExecutionContext, GPUContext } from "../../../pipeline"
import type { ColorPaletteParams } from "../../../node-types"
import { extractPalette, type SortMode } from "./kmeans"
import { createGPUImageHandle } from "../../imageHandles"
import { renderPaletteImage, isPaletteImageStyle, DEFAULT_PALETTE_IMAGE_STYLE } from "./paletteImage"
import { runKernelOrFallback, gpuTextureId } from "../../_kernelFallback"
import type { PaletteImageColor } from "./types"

function makeColorOutputs(): PortDefinition[] {
    const ports: PortDefinition[] = []
    for (let i = 1; i <= 12; i++) {
        ports.push({
            id: `out-color-${i}`,
            name: `Color ${i}`,
            type: "color",
            ...(i > 1 ? { visibleWhen: { param: "outputCount", min: i } } : {}),
        })
    }
    return ports
}

const IMAGE_PORT = "out-image"

type NativePalette = ReturnType<GPUContext["extractColorPalette"]>

// The square the GPU resizes to for native k-means.
const QUALITY_DOWNSAMPLE: Record<string, number> = {
    fast: 32,
    balanced: 64,
    accurate: 128,
}

// Matches C++ PaletteSortMode.
const SORT_MODE_MAP: Record<string, number> = {
    frequency: 0,
    hue: 1,
    lightness: 2,
    chroma: 3,
}

const QUALITY_SAMPLES: Record<string, number> = {
    fast: 5000,
    balanced: 20000,
    accurate: 50000,
}

export const colorPaletteNode: NodeDefinition<"colorPalette"> = {
    type: "colorPalette",
    displayName: "Color Palette",
    description: "Picks the main colors out of an image",
    category: "FILTERS",
    // Not a follower: its colour outputs read one picture (port review B4).
    capabilities: { followsInput: false },
    icon: "palette",

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [...makeColorOutputs(), { id: IMAGE_PORT, name: "Image", type: "image" }],
    },

    parameters: {
        outputCount: {
            type: "slider",
            label: "Colors",
            description: "How many palette colors to extract (drives the output ports)",
            default: 4,
            min: 1,
            max: 12,
            step: 1,
        },
        sortBy: {
            type: "select",
            label: "Sort By",
            default: "frequency",
            options: [
                { label: "Frequency", value: "frequency" },
                { label: "Hue", value: "hue" },
                { label: "Lightness", value: "lightness" },
                { label: "Chroma", value: "chroma" },
            ],
        },
        quality: {
            type: "select",
            label: "Quality",
            default: "balanced",
            options: [
                { label: "Fast", value: "fast" },
                { label: "Balanced", value: "balanced" },
                { label: "Accurate", value: "accurate" },
            ],
        },
        ignoreTransparent: {
            type: "toggle",
            label: "Ignore Transparent",
            default: true,
        },
        imageStyle: {
            type: "select",
            label: "Style",
            description: "How the Image output paints the palette. Gradient: soft blended blobs. Strokes: brush strokes in a swirling flow. Shapes: translucent circles and rings. Bands: marbled bands, each as wide as its color's share",
            default: DEFAULT_PALETTE_IMAGE_STYLE,
            options: [
                { label: "Gradient", value: "gradient" },
                { label: "Strokes", value: "strokes" },
                { label: "Shapes", value: "shapes" },
                { label: "Bands", value: "bands" },
            ],
        },
    },

    paramsVersion: 2,
    migrateParams(fromVersion: number, params: Record<string, unknown>): Record<string, unknown> {
        if (fromVersion < 2) {
            // v1 stored outputCount as a select string "1".."12".
            const n = parseInt(String(params.outputCount ?? "4"), 10)
            params.outputCount = Number.isFinite(n) ? Math.max(1, Math.min(12, n)) : 4
        }
        return params
    },

    getDefaultParams(): ColorPaletteParams {
        return {
            outputCount: 4,
            sortBy: "frequency",
            quality: "balanced",
            ignoreTransparent: true,
            imageStyle: DEFAULT_PALETTE_IMAGE_STYLE,
        }
    },

    async execute(
        params: ColorPaletteParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-image")

        if (!input || input.type !== "image") {
            const count = Math.max(1, Math.min(12, Math.round(Number(params.outputCount ?? 4)) || 4))
            return [
                ...Array.from({ length: count }, (_, i) => ({
                    portId: `out-color-${i + 1}`,
                    output: { type: "empty" as const },
                })),
                { portId: IMAGE_PORT, output: { type: "empty" } },
            ]
        }

        if (context.isCancelled()) {
            return [{ portId: "out-color-1", output: { type: "empty" } }, { portId: IMAGE_PORT, output: { type: "empty" } }]
        }

        const inputHandle = input.handle
        const count = Math.max(1, Math.min(12, Math.round(Number(params.outputCount ?? 4)) || 4))
        const sortBy = params.sortBy ?? "frequency"
        const sortMode = SORT_MODE_MAP[sortBy] ?? 0
        const ignoreTransparent = params.ignoreTransparent ?? true

        const textureId = gpuTextureId(inputHandle)
        const downsampleSize = QUALITY_DOWNSAMPLE[params.quality ?? "balanced"] ?? 64
        const nativeOutputs = (palette: NativePalette | undefined): PortOutput[] | undefined => {
            if (!palette || palette.length === 0) return undefined
            return [
                ...palette.map((color, i) => ({
                    portId: `out-color-${i + 1}`,
                    output: {
                        type: "color" as const,
                        r: color.r,
                        g: color.g,
                        b: color.b,
                        a: color.a,
                    },
                })),
                paletteImageOutput(palette, params, context, inputHandle),
            ]
        }

        // The board's pass: the palette lands on a later frame, and the node
        // waits parked meanwhile (its last output stays on the board).
        const gpu = context.gpu
        if (textureId && gpu?.extractColorPaletteAsync && !context.blockingAssetLoads) {
            const palette = await gpu.extractColorPaletteAsync(textureId, downsampleSize, count, sortMode, ignoreTransparent)
            if (context.isCancelled()) {
                return [{ portId: "out-color-1", output: { type: "empty" } }, { portId: IMAGE_PORT, output: { type: "empty" } }]
            }
            const outputs = nativeOutputs(palette)
            if (outputs) return outputs
        }

        const kernel = textureId ? (gpu: GPUContext): PortOutput[] | undefined => {
            if (!gpu.extractColorPalette) return undefined
            return nativeOutputs(gpu.extractColorPalette(textureId, downsampleSize, count, sortMode, ignoreTransparent))
        } : null

        return runKernelOrFallback(context, "Color Palette", kernel, () => {
            let pixelData: Uint8Array | undefined
            const sampleCount = QUALITY_SAMPLES[params.quality ?? "balanced"] ?? 20000

            if (context.gpu && inputHandle.isGPU) {
                const readback = context.gpu.readbackTexture(inputHandle.textureId)
                if (readback) pixelData = readback.data
            }
            if (!pixelData && !inputHandle.isGPU) pixelData = inputHandle.data

            if (!pixelData) {
                return [
                    ...Array.from({ length: count }, (_, i) => ({
                        portId: `out-color-${i + 1}`,
                        output: { type: "error" as const, message: "Could not read image data" },
                    })),
                    { portId: IMAGE_PORT, output: { type: "error", message: "Could not read image data" } },
                ]
            }

            const palette = extractPalette(pixelData, count, sampleCount, ignoreTransparent, sortBy as SortMode)
            return [
                ...palette.map((color, i) => ({
                    portId: `out-color-${i + 1}`,
                    output: { type: "color" as const, r: color.r, g: color.g, b: color.b, a: 1 },
                })),
                paletteImageOutput(palette, params, context, inputHandle),
            ]
        })
    },
}

/** At the input's size, like any filter. */
function paletteImageOutput(
    palette: readonly PaletteImageColor[],
    params: ColorPaletteParams,
    context: ExecutionContext,
    inputHandle: { width: number; height: number },
): PortOutput {
    if (palette.length === 0) return { portId: IMAGE_PORT, output: { type: "empty" } }
    if (!context.gpu) {
        return { portId: IMAGE_PORT, output: { type: "error", message: "Color Palette: the Image output needs the GPU" } }
    }
    const width = context.outputSize?.width || inputHandle.width
    const height = context.outputSize?.height || inputHandle.height
    const style = isPaletteImageStyle(params.imageStyle) ? params.imageStyle : DEFAULT_PALETTE_IMAGE_STYLE
    const textureId = renderPaletteImage(context.gpu, palette, style, width, height)
    if (!textureId) {
        return { portId: IMAGE_PORT, output: { type: "error", message: "Color Palette: could not draw the Image output" } }
    }
    return { portId: IMAGE_PORT, output: { type: "image", handle: createGPUImageHandle("colorPalette", textureId, width, height) } }
}
