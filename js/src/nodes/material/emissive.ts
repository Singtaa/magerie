// The light a material gives off, one texture for every reader: its Emissive
// map, its Emissive colour, or the two multiplied (#1483). The Material node
// and the script API's materialLight both make it here.

import type { ExecutionContext, ImageHandle } from "../../pipeline"
import { cloneHandle, createCPUImageHandle, createGPUImageHandle, passThroughGPUHandle } from "../imageHandles"
import { markTiles } from "../_edges"
import { defineFilterKernel } from "../_kernel"
import { KERNEL_SRGB_PRELUDE } from "../_srgb"
import { hexToRgba, srgbToLinear } from "../../utils"

/** The colour that means none: the map as it is, no glow without one. */
export const NO_EMISSIVE = "#00000000"

/** The map's light times a colour (params, linear), as a glTF file's emissive
 *  picture times its emissive colour. The light is the premultiplied colour,
 *  as the lit shaders read it: clear pixels give none. */
const EMISSIVE_TINT_KERNEL = defineFilterKernel({
    name: "materialEmissiveTint",
    prelude: KERNEL_SRGB_PRELUDE,
    body: `
    float3 light = srgbToLinear(saturate(READ_INPUT(gid).rgb)) * params.xyz;
    WRITE_OUTPUT(float4(linearToSrgb(light), 1.0));`,
})

/** The map tinted by `color` (hex), the map as it is (None or white), one
 *  pixel of the colour with no map, or undefined for no light. The texture is
 *  the caller's to release, a reference of its own on a map as it is. Throws
 *  when the tint cannot be drawn. */
export function bakeEmissive(map: ImageHandle | undefined, color: string, gpu: ExecutionContext["gpu"]): ImageHandle | undefined {
    const label = "material-emissive"
    const { r, g, b, a } = hexToRgba(color)
    const none = a === 0, black = r + g + b === 0
    if (!map) {
        const texId = none || black ? undefined : gpu?.createBlankTexture(1, 1, r, g, b, 1.0)
        return texId ? createGPUImageHandle(label, texId, 1, 1) : undefined
    }
    if (!map.isGPU) return cloneHandle(label, map)
    // As the bundle's other maps without a GPU: an empty placeholder.
    if (!gpu) return createCPUImageHandle(label, map.width, map.height)
    if (none || (r === 1 && g === 1 && b === 1)) return passThroughGPUHandle(label, map, gpu)
    if (black) return undefined
    const { width, height } = map
    const drawn = gpu.compileAndRunShader(
        EMISSIVE_TINT_KERNEL.forPlatform(), map.textureId, width, height,
        srgbToLinear(r), srgbToLinear(g), srgbToLinear(b), 0,
    )
    if (!drawn?.textureId) throw new Error(drawn?.error || "The Emissive colour could not be applied")
    return markTiles(createGPUImageHandle(label, drawn.textureId, width, height), map.tiles === true)
}
