// Bundles the eight channels of a Substance-style PBR material. Kinds differ:
//   albedo, emissive  COLOUR: sRGB-encoded, decoded in the lit shader
//   normal            tangent-space vector, Y-flipped on unpack
//   roughness, metallic, ao, opacity, height   grayscale DATA, read from R
//
// `height` does NOT shade the flat 2D preview (no parallax or self-shadowing):
// it rides the bundle for export and downstream consumers.

import type { NodeDefinition } from "../types"
import type { PortOutput, ExecutionContext, ImageHandle, NodeOutput } from "../../pipeline"
import type { MaterialParams } from "../../node-types"
import { cloneHandle, createCPUImageHandle, createGPUImageHandle, passThroughGPUHandle } from "../imageHandles"
import { renderLitPreview, DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION, type LitPreviewExtras } from "./litPreview"
import { waitingFor } from "../_waiting"
import { bakeEmissive, NO_EMISSIVE } from "./emissive"

function rebundleHandle(
    label: string,
    handle: ImageHandle,
    gpu: ExecutionContext["gpu"],
): ImageHandle {
    if (handle.isGPU) {
        if (gpu) return passThroughGPUHandle(label, handle, gpu)
        // An empty placeholder keeps the bundle well-formed without a GPU.
        return createCPUImageHandle(label, handle.width, handle.height)
    }
    return cloneHandle(label, handle)
}

/**
 * The wired image, or else the slider baked into a 1x1 texture: consumers read
 * only channel textures, never a scalar param. undefined only without a GPU.
 * The bundle owns the 1x1 (released via its sibling entry in
 * nativeOutputCodec).
 */
function channelWithScalar(
    label: string,
    input: NodeOutput | null | undefined,
    scalar: number,
    gpu: ExecutionContext["gpu"],
): ImageHandle | undefined {
    if (input && input.type === "image") return rebundleHandle(label, input.handle, gpu)
    const v = Math.max(0, Math.min(1, scalar))
    return oneColour(label, v, v, v, gpu)
}

/** A 1x1 of one colour, the bundle's own; undefined only without a GPU. */
function oneColour(label: string, r: number, g: number, b: number, gpu: ExecutionContext["gpu"]): ImageHandle | undefined {
    const texId = gpu?.createBlankTexture(1, 1, r, g, b, 1.0)
    return texId ? createGPUImageHandle(label, texId, 1, 1) : undefined
}

/** The thumbnail shows what Material Preview shows at default lighting.
 *  undefined for CPU inputs or a shader failure: the preview falls back to
 *  albedo. */
function bakeDefaultLitPreview(
    label: string,
    albedo: ImageHandle,
    normal: ImageHandle | undefined,
    roughness: ImageHandle | undefined,
    metallic: ImageHandle | undefined,
    gpu: ExecutionContext["gpu"],
    extras?: LitPreviewExtras,
): ImageHandle | undefined {
    if (!gpu) return undefined
    const result = renderLitPreview(
        gpu, albedo, normal, DEFAULT_LIGHT_ANGLE, DEFAULT_LIGHT_ELEVATION, roughness, metallic,
        undefined, undefined, extras,
    )
    if ("error" in result) return undefined
    return createGPUImageHandle(label, result.textureId, result.width, result.height)
}

export const materialNode: NodeDefinition<"material"> = {
    type: "material",
    displayName: "Material",
    description: "Bundles texture maps (color, normal, roughness...) into one material",
    category: "FILTERS",
    family: "material",
    icon: "layers",

    ports: {
        inputs: [
            { id: "in-albedo", name: "Albedo", type: "image" },
            { id: "in-normal", name: "Normal", type: "image" },
            { id: "in-roughness", name: "Roughness", type: "image" },
            { id: "in-metallic", name: "Metallic", type: "image" },
            { id: "in-height", name: "Height", type: "image" },
            { id: "in-ao", name: "AO", type: "image" },
            { id: "in-emissive", name: "Emissive", type: "image" },
            { id: "in-opacity", name: "Opacity", type: "image" },
        ],
        outputs: [
            { id: "out-material", name: "Material", type: "material" },
        ],
    },

    parameters: {
        // Used while the matching image port is unwired.
        roughness: {
            type: "slider",
            label: "Roughness",
            description: "Surface roughness when no Roughness map is connected (0 = mirror, 1 = matte)",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        metallic: {
            type: "slider",
            label: "Metallic",
            description: "Metalness when no Metallic map is connected (0 = dielectric, 1 = metal)",
            default: 0,
            min: 0,
            max: 1,
            step: 0.01,
        },
        ao: {
            type: "slider",
            label: "AO",
            description: "Ambient occlusion when no AO map is connected (1 = unoccluded). Scales the ambient term only, never the key light",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
        opacity: {
            type: "slider",
            label: "Opacity",
            description: "Opacity when no Opacity map is connected (1 = solid)",
            default: 1,
            min: 0,
            max: 1,
            step: 0.01,
        },
        // Unlike the sliders, it works with its map as well as without one.
        emissive: {
            type: "color",
            label: "Emissive",
            description: "The color the surface glows in, on its dark side too. It tints a connected Emissive map: white keeps the map as it is, a darker color dims it. None keeps the map's own colors; with no map, None means no glow",
            default: NO_EMISSIVE,
            allowNone: true,
        },
    },

    getDefaultParams(): MaterialParams {
        // No `height` scalar: a flat height does nothing.
        return { roughness: 0.5, metallic: 0, ao: 1, opacity: 1, emissive: NO_EMISSIVE }
    },

    async execute(
        params: MaterialParams,
        context: ExecutionContext,
    ): Promise<PortOutput[]> {
        if (context.isCancelled()) {
            return [{ portId: "out-material", output: { type: "empty" } }]
        }

        // First: it is the one channel that can throw, and a glow is reason
        // enough for a material with no Albedo (a lamp), white under it.
        const emissiveInput = context.getInput("in-emissive")
        const emissive = bakeEmissive(emissiveInput?.type === "image" ? emissiveInput.handle : undefined, params.emissive ?? NO_EMISSIVE, context.gpu)
        const albedoInput = context.getInput("in-albedo")
        // Own references, as a pass-through node: an upstream eviction must not
        // free a channel while the bundle is in flight.
        const albedo = albedoInput && albedoInput.type === "image" ? rebundleHandle("material-albedo", albedoInput.handle, context.gpu)
            : emissive ? oneColour("material-albedo", 1, 1, 1, context.gpu)
            : undefined
        if (!albedo) return waitingFor("in-albedo", "out-material")

        const normalInput = context.getInput("in-normal")
        const normal = normalInput && normalInput.type === "image"
            ? rebundleHandle("material-normal", normalInput.handle, context.gpu)
            : undefined

        const roughness = channelWithScalar("material-roughness", context.getInput("in-roughness"), params.roughness ?? 0.5, context.gpu)
        const metallic = channelWithScalar("material-metallic", context.getInput("in-metallic"), params.metallic ?? 0, context.gpu)
        const ao = channelWithScalar("material-ao", context.getInput("in-ao"), params.ao ?? 1, context.gpu)
        const opacity = channelWithScalar("material-opacity", context.getInput("in-opacity"), params.opacity ?? 1, context.gpu)

        // Unwired: undefined, and the shader binds its own default.
        const heightInput = context.getInput("in-height")
        const height = heightInput && heightInput.type === "image"
            ? rebundleHandle("material-height", heightInput.handle, context.gpu)
            : undefined

        const preview = bakeDefaultLitPreview(
            "material-preview", albedo, normal, roughness, metallic, context.gpu,
            { ao, emissive, opacity },
        )

        return [{
            portId: "out-material",
            output: { type: "material", albedo, normal, roughness, metallic, height, ao, emissive, opacity, preview },
        }]
    },
}
