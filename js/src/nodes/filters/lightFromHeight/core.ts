// Light From Height's shading, written once in the kernel's dialect
// (LIGHT_FROM_HEIGHT_BODY) and once here as the CPU twin the tests hold the
// GPU to.
//
// The slope is a Sobel over the height's luma, divided by 4 so a smooth ramp
// gives its plain per-pixel step. The surface normal is
// (-dx * strength, dy * strength, 1) in a frame whose x runs right and y runs
// up the picture. The light comes from Angle (0 = right, 90 = down, the
// picture's clockwise degrees, as Directional Warp counts) at Elevation above
// the surface. The grey is ambient + (1 - ambient) * max(dot(n, L), 0),
// premultiplied by the height's alpha.

import type { LightFromHeightParams } from "../../../node-types"
import { computeLuminance } from "../../colorUtils"
import { edgeIndex } from "../../_edges"

/** params.x Strength, params.y Ambient, params.z Angle (radians),
 *  params.w Elevation (radians). Reads its 3x3 through EDGE_COORD. */
export const LIGHT_FROM_HEIGHT_BODY = `
    float strength = params.x;
    float ambient = params.y;
    float ce = cos(params.w);
    float3 L = float3(cos(params.z) * ce, -sin(params.z) * ce, sin(params.w));
    int2 g = int2(gid);
    float tl = luma(READ_INPUT(EDGE_COORD(g + int2(-1, -1), OUT_W, OUT_H)).rgb);
    float t  = luma(READ_INPUT(EDGE_COORD(g + int2( 0, -1), OUT_W, OUT_H)).rgb);
    float tr = luma(READ_INPUT(EDGE_COORD(g + int2( 1, -1), OUT_W, OUT_H)).rgb);
    float l  = luma(READ_INPUT(EDGE_COORD(g + int2(-1,  0), OUT_W, OUT_H)).rgb);
    float r  = luma(READ_INPUT(EDGE_COORD(g + int2( 1,  0), OUT_W, OUT_H)).rgb);
    float bl = luma(READ_INPUT(EDGE_COORD(g + int2(-1,  1), OUT_W, OUT_H)).rgb);
    float b  = luma(READ_INPUT(EDGE_COORD(g + int2( 0,  1), OUT_W, OUT_H)).rgb);
    float br = luma(READ_INPUT(EDGE_COORD(g + int2( 1,  1), OUT_W, OUT_H)).rgb);
    float dx = ((tr + 2.0 * r + br) - (tl + 2.0 * l + bl)) * 0.25;
    float dy = ((bl + 2.0 * b + br) - (tl + 2.0 * t + tr)) * 0.25;
    float3 n = normalize(float3(-dx * strength, dy * strength, 1.0));
    float v = ambient + (1.0 - ambient) * max(dot(n, L), 0.0);
    float a = READ_INPUT(g).a;
    WRITE_OUTPUT(float4(v * a, v * a, v * a, a));`

const RAD = Math.PI / 180
const f32 = Math.fround

/** The light's direction in the slope frame (x right, y up the picture). */
function lightVector(angleDeg: number, elevationDeg: number): [number, number, number] {
    const a = angleDeg * RAD, e = elevationDeg * RAD
    return [Math.cos(a) * Math.cos(e), -Math.sin(a) * Math.cos(e), Math.sin(e)]
}

/** The kernel on the CPU: RGBA bytes in, RGBA bytes out, the same size. */
export function lightFromHeightCPU(src: Uint8Array | Uint8ClampedArray, w: number, h: number, p: LightFromHeightParams, wrap: boolean): Uint8Array {
    const out = new Uint8Array(w * h * 4)
    const [lx, ly, lz] = lightVector(p.angle, p.elevation)
    const lum = (x: number, y: number) => {
        const i = (edgeIndex(y, h, wrap) * w + edgeIndex(x, w, wrap)) * 4
        return computeLuminance(src[i], src[i + 1], src[i + 2]) / 255
    }
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const tl = lum(x - 1, y - 1), t = lum(x, y - 1), tr = lum(x + 1, y - 1)
            const l = lum(x - 1, y), r = lum(x + 1, y)
            const bl = lum(x - 1, y + 1), b = lum(x, y + 1), br = lum(x + 1, y + 1)
            const dx = ((tr + 2 * r + br) - (tl + 2 * l + bl)) * 0.25
            const dy = ((bl + 2 * b + br) - (tl + 2 * t + tr)) * 0.25
            const nx = -dx * p.strength, ny = dy * p.strength
            const len = Math.hypot(nx, ny, 1)
            const d = Math.max((nx * lx + ny * ly + lz) / len, 0)
            const v = f32(p.ambient + (1 - p.ambient) * d)
            const i = (y * w + x) * 4
            const a = src[i + 3] / 255
            const c = Math.round(Math.min(1, Math.max(0, v * a)) * 255)
            out[i] = c; out[i + 1] = c; out[i + 2] = c; out[i + 3] = src[i + 3]
        }
    }
    return out
}
