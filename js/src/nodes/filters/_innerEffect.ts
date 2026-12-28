// Inner Shadow and Inner Glow: a shadow (darken) or glow (lighten) in a band
// just inside the edge of the input's ALPHA. Invert the alpha (offset for a
// directional shadow), blur, intersect with the original alpha, composite.
// The intersect keeps it INSIDE the shape; the naive invert -> blur ->
// multiply darkens the centre.

import type { PortOutput, ExecutionContext } from "../../pipeline"
import { createGPUImageHandle, cloneHandle } from "../imageHandles"
import { hexToRgba } from "../../utils"
import { defineFilterKernel } from "../_kernel"
import { waitingFor } from "../_waiting"

// 1 - alpha at (gid - offset): the outside field, offset away from the light.
export const INNER_INVERT_KERNEL = defineFilterKernel({
    name: "innerEffectInvert",
    body: `
    int w = int(OUT_W);
    int h = int(OUT_H);
    int2 src = int2(int(gid.x) - int(params.x), int(gid.y) - int(params.y));
    src = clamp(src, int2(0, 0), int2(w - 1, h - 1));
    float a = READ_INPUT(src).a;
    float v = 1.0 - a;
    WRITE_OUTPUT(float4(v, v, v, 1.0));`,
})

// t0 = original, t3 = blurred outside field, t4 = solid color.
// params = (opacity, choke, mode[0 shadow /1 glow], shadowOnly).
// Premultiplied in and out, like every texture in the pipeline: the colour
// is scaled by the alpha it lands on. Written straight, Shadow Only's
// rgb = col at a near-zero alpha was added whole to every layer a Composite
// put under it (#1231).
export const INNER_COMPOSITE_KERNEL = defineFilterKernel({
    name: "innerEffectComposite",
    extraInputs: 2,
    body: `
    float opacity = params.x;
    float choke = params.y;
    bool glow = params.z >= 0.5;
    bool only = params.w >= 0.5;
    float4 src = READ_INPUT(gid);
    float3 col = READ_INPUT_N(4, gid).rgb;
    float raw = READ_INPUT_N(3, gid).r * src.a;            // intersect: only inside the shape
    float intensity = (choke > 0.0) ? clamp((raw - choke) / max(1.0 - choke, 1e-3), 0.0, 1.0) : raw;
    float k = clamp(intensity * opacity, 0.0, 1.0);
    float3 tint = col * src.a;
    float3 rgb; float a;
    if (only) { a = k * src.a; rgb = col * a; }
    else if (glow) { rgb = clamp(src.rgb + tint * k, float3(0.0, 0.0, 0.0), float3(src.a, src.a, src.a)); a = src.a; }
    else { rgb = mix(src.rgb, tint, k); a = src.a; }
    WRITE_OUTPUT(float4(rgb, a));`,
})

export interface InnerEffectParams {
    offsetX?: number
    offsetY?: number
    blur?: number
    color?: string
    opacity?: number
    choke?: number
    effectOnly?: boolean
}

/** mode: 0 = shadow (darken toward color), 1 = glow (add). */
export function executeInnerEffect(
    context: ExecutionContext,
    params: InnerEffectParams,
    mode: 0 | 1,
    prefix: string,
): PortOutput[] {
    const input = context.getInput("in-image")
    if (!input || input.type !== "image") {
        return waitingFor("in-image")
    }
    const handle = input.handle
    const w = handle.width, h = handle.height
    const offsetX = Math.round(params.offsetX ?? 0)
    const offsetY = Math.round(params.offsetY ?? 0)
    const blur = Math.max(0, params.blur ?? 8)
    const opacity = Math.max(0, Math.min(1, params.opacity ?? 0.75))
    const choke = Math.max(0, Math.min(0.95, params.choke ?? 0))
    const only = params.effectOnly ? 1 : 0
    const col = hexToRgba(params.color ?? (mode === 1 ? "#ffffff" : "#000000"))

    const gpu = context.gpu
    if (gpu?.compileAndRunShader && handle.isGPU && handle.textureId) {
        const inv = gpu.compileAndRunShader(INNER_INVERT_KERNEL.forPlatform(), handle.textureId, w, h, offsetX, offsetY, 0, 0)
        if (inv?.textureId) {
            let field = inv.textureId
            if (blur >= 0.5) {
                const b = gpu.applyBlur(field, blur, 2)
                if (b) { gpu.releaseTexture(field); field = b }
            }
            const colTex = gpu.createBlankTexture(w, h, col.r, col.g, col.b, 1)
            const out = gpu.compileAndRunShader(
                INNER_COMPOSITE_KERNEL.forPlatform(), handle.textureId, w, h,
                opacity, choke, mode, only, [field, colTex],
            )
            gpu.releaseTexture(field)
            gpu.releaseTexture(colTex)
            if (out?.textureId) {
                return [{ portId: "out-image", output: { type: "image", handle: createGPUImageHandle(prefix, out.textureId, w, h) } }]
            }
        }
        return [{ portId: "out-image", output: { type: "error", message: `${prefix} GPU path failed` } }]
    }

    // Mocked GPU: a cheap box blur.
    if (handle.isGPU || !handle.data) return [{ portId: "out-image", output: { type: "image", handle } }]
    const src = handle.data
    const inv = new Float32Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const sx = Math.min(w - 1, Math.max(0, x - offsetX)), sy = Math.min(h - 1, Math.max(0, y - offsetY))
        inv[y * w + x] = 1 - src[(sy * w + sx) * 4 + 3] / 255
    }
    const r = Math.max(0, Math.round(blur))
    const field = new Float32Array(w * h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let s = 0, n = 0
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
            const nx = x + dx, ny = y + dy
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue
            s += inv[ny * w + nx]; n++
        }
        field[y * w + x] = n > 0 ? s / n : 0
    }
    const out = new Uint8Array(w * h * 4)
    for (let i = 0; i < w * h; i++) {
        const a = src[i * 4 + 3] / 255
        const raw = field[i] * a
        const intensity = choke > 0 ? Math.max(0, Math.min(1, (raw - choke) / Math.max(1 - choke, 1e-3))) : raw
        const k = Math.max(0, Math.min(1, intensity * opacity))
        const sr = src[i * 4] / 255, sg = src[i * 4 + 1] / 255, sb = src[i * 4 + 2] / 255
        let rr: number, gg: number, bb: number, oa: number
        if (only) { rr = col.r; gg = col.g; bb = col.b; oa = k * a }
        else if (mode === 1) { rr = Math.min(1, sr + col.r * k); gg = Math.min(1, sg + col.g * k); bb = Math.min(1, sb + col.b * k); oa = a }
        else { rr = sr + (col.r - sr) * k; gg = sg + (col.g - sg) * k; bb = sb + (col.b - sb) * k; oa = a }
        out[i * 4] = rr * 255; out[i * 4 + 1] = gg * 255; out[i * 4 + 2] = bb * 255; out[i * 4 + 3] = oa * 255
    }
    return [{ portId: "out-image", output: { type: "image", handle: { ...cloneHandle(prefix, handle), data: out } } }]
}
