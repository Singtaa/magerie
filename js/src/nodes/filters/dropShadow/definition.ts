// 3 dispatches, 2 intermediates:
//   Pass A (SHADOW_ALPHA_KERNEL): offset + alpha extract + opacity in one
//     kernel - bilinear alpha sample at (gid - offset), out-of-bounds = 0,
//     scaled by opacity, written to all channels.
//   applyBlur: the native separable blur on that alpha map.
//   Pass B (SHADOW_COMPOSITE_KERNEL): tint the blurred alpha with the
//     shadow color (premultiplied) and composite the original over it
//     (or emit shadow-only).
// The offset is applied BEFORE the blur (they commute, bar immaterial border
// clamping), leaving pass B's params room for the colour + shadowOnly.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { DropShadowParams } from "../../../node-types"
import { createGPUImageHandle } from "../../imageHandles"
import { hexToRgba } from "../../../utils"
import { defineFilterKernel } from "../../_kernel"
import { waitingFor } from "../../_waiting"

// params: x = offsetX, y = offsetY, z = opacity
export const SHADOW_ALPHA_KERNEL = defineFilterKernel({
    name: "dropShadowAlpha",
    prelude: `
float readAlpha(TEX_READ_T t, int2 p, int w, int h) {
    if (p.x < 0 || p.y < 0 || p.x >= w || p.y >= h) return 0.0;
    return READ_TEX(t, p).a;
}`,
    body: `
    float2 p = float2(gid) - params.xy;
    float2 f0 = floor(p);
    float2 t = p - f0;
    int2 i0 = int2(f0);
    int iw = int(OUT_W), ih = int(OUT_H);
    float a00 = readAlpha(inTex, i0,               iw, ih);
    float a10 = readAlpha(inTex, i0 + int2(1, 0), iw, ih);
    float a01 = readAlpha(inTex, i0 + int2(0, 1), iw, ih);
    float a11 = readAlpha(inTex, i0 + int2(1, 1), iw, ih);
    float a = mix(mix(a00, a10, t.x), mix(a01, a11, t.x), t.y) * params.z;
    WRITE_OUTPUT(float4(a, a, a, a));`,
})

// params: rgb = shadow color, w = shadowOnly flag.
// texture(0)/t0 = original input, texture(3)/t3 = blurred alpha map.
export const SHADOW_COMPOSITE_KERNEL = defineFilterKernel({
    name: "dropShadowComposite",
    extraInputs: 1,
    body: `
    float a = READ_INPUT_N(3, gid).r;
    float4 shadow = float4(params.rgb * a, a);
    if (params.w > 0.5) {
        WRITE_OUTPUT(shadow);
        return;
    }
    float4 src = READ_INPUT(gid);
    WRITE_OUTPUT(src + shadow * (1.0 - src.a));`,
})

export const dropShadowNode: NodeDefinition<"dropShadow"> = {
    type: "dropShadow",
    displayName: "Drop Shadow",
    description: "Adds a colored, blurred shadow behind the image",
    category: "FILTERS",
    family: "shadowGlow",
    capabilities: { followsInput: true },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        offsetX: {
            animatable: true,
            type: "slider",
            label: "Offset X",
            description: "Horizontal shadow offset in pixels",
            default: 5,
            min: -100,
            max: 100,
            step: 1,
            allowUnbounded: true,
        },
        offsetY: {
            animatable: true,
            type: "slider",
            label: "Offset Y",
            description: "Vertical shadow offset in pixels",
            default: 5,
            min: -100,
            max: 100,
            step: 1,
            allowUnbounded: true,
        },
        blur: {
            animatable: true,
            type: "slider",
            label: "Blur",
            description: "Blur radius for shadow softness",
            default: 10,
            min: 0,
            max: 100,
            step: 1,
            allowUnbounded: "above",
        },
        color: {
            type: "color",
            label: "Color",
            description: "Shadow color",
            default: "#000000",
        },
        opacity: {
            animatable: true,
            type: "slider",
            label: "Opacity",
            description: "Shadow opacity",
            default: 0.5,
            min: 0,
            max: 1,
            step: 0.01,
        },
        shadowOnly: {
            type: "checkbox",
            label: "Shadow Only",
            description: "Output shadow only without original image",
            default: false,
        },
    },

    getDefaultParams(): DropShadowParams {
        return {
            offsetX: 5,
            offsetY: 5,
            blur: 10,
            color: "#000000",
            opacity: 0.5,
            shadowOnly: false,
        }
    },

    async execute(
        params: DropShadowParams,
        context: ExecutionContext
    ): Promise<PortOutput[]> {
        const input = context.getInput("in-image")

        if (!input || input.type !== "image") {
            return waitingFor("in-image")
        }

        if (context.isCancelled()) {
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const inputHandle = input.handle
        const offsetX = params.offsetX ?? 5
        const offsetY = params.offsetY ?? 5
        const blurRadius = params.blur ?? 10
        const shadowColor = hexToRgba(params.color ?? "#000000")
        const opacity = params.opacity ?? 0.5
        const shadowOnly = params.shadowOnly ?? false

        if (!context.gpu?.compileAndRunShader || !inputHandle.isGPU || !inputHandle.textureId) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "Drop Shadow requires GPU context" },
            }]
        }

        const gpu = context.gpu
        const { width, height } = inputHandle
        const textureId = inputHandle.textureId

        const alphaMap = gpu.compileAndRunShader(
            SHADOW_ALPHA_KERNEL.forPlatform(),
            textureId,
            width, height,
            offsetX, offsetY, opacity, 0,
        )
        if (!alphaMap?.textureId || alphaMap.textureId.length === 0) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "Failed to build shadow alpha map" },
            }]
        }

        if (context.isCancelled()) {
            gpu.releaseTexture(alphaMap.textureId)
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const blurredId = blurRadius > 0
            ? gpu.applyBlur(alphaMap.textureId, blurRadius, 2)
            : alphaMap.textureId
        if (blurRadius > 0) gpu.releaseTexture(alphaMap.textureId)
        if (!blurredId || blurredId.length === 0) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "Failed to blur shadow" },
            }]
        }

        if (context.isCancelled()) {
            gpu.releaseTexture(blurredId)
            return [{ portId: "out-image", output: { type: "empty" } }]
        }

        const final = gpu.compileAndRunShader(
            SHADOW_COMPOSITE_KERNEL.forPlatform(),
            textureId,
            width, height,
            shadowColor.r, shadowColor.g, shadowColor.b, shadowOnly ? 1 : 0,
            [blurredId],
        )
        gpu.releaseTexture(blurredId)
        const finalId = final?.textureId
        if (!finalId || finalId.length === 0) {
            return [{
                portId: "out-image",
                output: { type: "error", message: "Failed to composite shadow" },
            }]
        }

        const handle = createGPUImageHandle("dropShadow", finalId, width, height)
        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
