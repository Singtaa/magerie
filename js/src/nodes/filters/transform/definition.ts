// Translate, scale, rotate, flip.

import type { NodeDefinition } from "../../types"
import type { PortOutput, ExecutionContext } from "../../../pipeline"
import type { TransformParams } from "../../../node-types"
import { createCPUImageHandle, createGPUImageHandle } from "../../imageHandles"
import { waitingFor } from "../../_waiting"

export const transformNode: NodeDefinition<"transform"> = {
    type: "transform",
    displayName: "Transform",
    searchAliases: ["move", "rotate", "scale", "flip", "position"],
    description: "Moves, rotates, scales or flips the image",
    category: "FILTERS",

    // Direct manipulation over the output preview: drag translates, corners
    // scale, the stalk knob rotates. The sliders stay the precise, drivable
    // surface.
    capabilities: {
        followsInput: true,
        transformGizmo: { translateX: "translateX", translateY: "translateY", scale: "scale", rotation: "rotation" },
    },

    ports: {
        inputs: [{ id: "in-image", name: "Image", type: "image" }],
        outputs: [{ id: "out-image", name: "Image", type: "image" }],
    },

    parameters: {
        translateX: {
            animatable: true,
            type: "number",
            label: "Translate X",
            description: "Horizontal offset in pixels",
            default: 0,
        },
        translateY: {
            animatable: true,
            type: "number",
            label: "Translate Y",
            description: "Vertical offset in pixels",
            default: 0,
        },
        scale: {
            animatable: true,
            type: "slider",
            label: "Scale",
            description: "Scale factor (1.0 = 100%)",
            default: 1,
            min: 0.1,
            max: 4,
            step: 0.01,
        },
        rotation: {
            animatable: true,
            type: "slider",
            label: "Rotation",
            description: "Rotation angle in degrees",
            default: 0,
            min: -180,
            max: 180,
            step: 1,
        },
        flipX: {
            type: "checkbox",
            label: "Flip X",
            description: "Flip horizontally",
            default: false,
        },
        flipY: {
            type: "checkbox",
            label: "Flip Y",
            description: "Flip vertically",
            default: false,
        },
    },

    getDefaultParams(): TransformParams {
        return {
            translateX: 0,
            translateY: 0,
            scale: 1,
            rotation: 0,
            flipX: false,
            flipY: false,
        }
    },

    async execute(
        params: TransformParams,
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
        const translateX = params.translateX ?? 0
        const translateY = params.translateY ?? 0
        const scale = params.scale ?? 1
        const rotation = params.rotation ?? 0
        const flipX = params.flipX ?? false
        const flipY = params.flipY ?? false

        if (context.gpu && inputHandle.isGPU && inputHandle.textureId) {
            const textureId = context.gpu.applyTransform(
                inputHandle.textureId, translateX, translateY, scale, rotation, flipX, flipY
            )

            if (textureId && textureId.length > 0) {
                const handle = createGPUImageHandle("transform", textureId, inputHandle.width, inputHandle.height)
                return [{ portId: "out-image", output: { type: "image", handle } }]
            }
            // Fall through to CPU if the GPU failed.
        }

        // CPU fallback, inverse-mapped like the GPU kernel (flip, rotate by -r,
        // /scale, -translate, +0.5, bilinear, transparent outside); not bit-exact.
        if (inputHandle.isGPU) {
            return [{ portId: "out-image", output: { type: "error", message: "Transform: GPU input but GPU path unavailable" } }]
        }
        const w = inputHandle.width
        const h = inputHandle.height
        const src = inputHandle.data
        const handle = createCPUImageHandle("transform", w, h)
        const rad = (rotation * Math.PI) / 180
        const cosR = Math.cos(-rad)
        const sinR = Math.sin(-rad)
        const invScale = 1 / Math.max(1e-6, scale)

        const aspect = w / h
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                let u = (x + 0.5) / w - 0.5
                let v = (y + 0.5) / h - 0.5
                if (flipX) u = -u
                if (flipY) v = -v
                // Aspect-corrected, as in the GPU kernel: raw UV rotation squishes
                // non-square images.
                u *= aspect
                let rx = (u * cosR - v * sinR) * invScale
                let ry = (u * sinR + v * cosR) * invScale
                rx /= aspect
                rx += 0.5 - translateX / w
                ry += 0.5 - translateY / h

                const o = (y * w + x) * 4
                if (rx < 0 || rx > 1 || ry < 0 || ry > 1) continue // stays transparent black

                const sx = Math.min(w - 1, Math.max(0, rx * w - 0.5))
                const sy = Math.min(h - 1, Math.max(0, ry * h - 0.5))
                const x0 = Math.floor(sx)
                const y0 = Math.floor(sy)
                const x1 = Math.min(w - 1, x0 + 1)
                const y1 = Math.min(h - 1, y0 + 1)
                const fx = sx - x0
                const fy = sy - y0
                const i00 = (y0 * w + x0) * 4
                const i10 = (y0 * w + x1) * 4
                const i01 = (y1 * w + x0) * 4
                const i11 = (y1 * w + x1) * 4
                for (let c = 0; c < 4; c++) {
                    const top = src[i00 + c] * (1 - fx) + src[i10 + c] * fx
                    const bot = src[i01 + c] * (1 - fx) + src[i11 + c] * fx
                    handle.data[o + c] = Math.max(0, Math.min(255, Math.round(top * (1 - fy) + bot * fy)))
                }
            }
        }

        return [{ portId: "out-image", output: { type: "image", handle } }]
    },
}
