// The kernels of a stroke on the model (docs/design/3d-paint-on-model.md).
// A stroke is painted in SCREEN space, on a canvas the size of the 3D view,
// with the board's own brush; these carry it onto the picture. Each texel
// of the picture has a surface point (the Bake node's kernels find it), and
// takes the screen stroke's colour where that point lands on screen, when
// the eye sees the point and its face looks back at the eye. Two islands
// that meet in 3D land on the same screen spot, so a seam is nothing special.
//
//   PAINT_SURFACE_KERNEL  per mesh revision and picture size: the texel's
//                         point (xyz, w = 1 + its part) and its face's normal
//   PAINT_MAP_KERNEL      per stroke: where the texel lands on the screen
//                         canvas (x, y) and how much paint it takes (z)
//   PAINT_TILES_KERNEL    per stroke: each tile's reach on screen, so a frame
//                         refreshes only the tiles its dabs reach
//   PAINT_PROJECT_KERNEL  per frame: the screen stroke onto the picture

import { defineFilterKernel } from "../nodes"
import { BAKE_PRELUDE, BAKE_RAY_PRELUDE, BAKE_UV } from "../nodes/3d/bake"

/** Texels a side of the tiles PAINT_TILES_KERNEL sums (a power of two). */
export const PAINT_TILE = 32

/** Slots 0 and 1 as the bake's (UV tree base, bleed squared); w of slot 0
 *  says which: 0 the point and part, 1 the face's normal. */
export const PAINT_SURFACE_KERNEL = defineFilterKernel({
    name: "meshPaintSurface",
    uniforms: 2,
    prelude: BAKE_PRELUDE,
    body: BAKE_UV + `
    if (uniforms[0].w > 0.5) {
        // The triangle's own normal, on the shading normal's side.
        float3 face = flat4.xyz;
        if (dot(face, nrm) < 0.0) face = -face;
        WRITE_OUTPUT(float4(face, 1.0));
        return;
    }
    float part = bakeAt(inTex, tri * 9 + 8).x;
    WRITE_OUTPUT(float4(place, 1.0 + part));`,
})

/** Where a texel lands on the screen canvas, and how much paint it takes.
 *  t0 the bake data (for the ray tree), t3 the surface points, t4 the
 *  normals. Uniform slots:
 *    0  eye, ortho (1 or 0)
 *    1  forward, tan(fovY / 2)
 *    2  right, the view's width / height
 *    3  up, the camera's distance
 *    4  view width, view height (points), canvas pixels a point, mirror
 *       axis (-1 none, 0 x, 1 y, 2 z)
 *    5  ray tree base, ray triangles base, how far off the surface a ray
 *       starts, grazing fade (1 on)
 *    6  all parts (1), a ray's reach orthographic, 0, 0
 *    7, 8  the parts taken, 24 to a float (parts 0 to 191)
 *  Out: x, y on the canvas, z the weight (0 none), w 1. */
export const PAINT_MAP_KERNEL = defineFilterKernel({
    name: "meshPaintMap",
    uniforms: 9,
    extraInputs: 2,
    prelude: BAKE_PRELUDE + BAKE_RAY_PRELUDE + `
float meshPaintPartBit(float4 a, float4 b, int part) {
    if (part < 0 || part >= 192) return 0.0;
    int slot = part / 24;
    float bits = slot == 0 ? a.x : slot == 1 ? a.y : slot == 2 ? a.z : slot == 3 ? a.w : slot == 4 ? b.x : slot == 5 ? b.y : slot == 6 ? b.z : b.w;
    float shifted = floor(bits / exp2(float(part - slot * 24)));
    return fmod(shifted, 2.0);
}
`,
    body: `
    float4 sp = READ_INPUT_N(3, gid);
    float4 none = float4(-1.0e6, -1.0e6, 0.0, 1.0);
    if (sp.w < 0.5) { WRITE_OUTPUT(none); return; }
    int part = int(sp.w - 1.0 + 0.5);
    if (uniforms[6].x < 0.5 && meshPaintPartBit(uniforms[7], uniforms[8], part) < 0.5) { WRITE_OUTPUT(none); return; }
    float3 p = sp.xyz;
    float3 n = READ_INPUT_N(4, gid).xyz;
    int axis = int(uniforms[4].w);
    if (axis == 0) { p.x = -p.x; n.x = -n.x; }
    else if (axis == 1) { p.y = -p.y; n.y = -n.y; }
    else if (axis == 2) { p.z = -p.z; n.z = -n.z; }
    float3 eye = uniforms[0].xyz;
    bool ortho = uniforms[0].w > 0.5;
    float3 fwd = uniforms[1].xyz;
    float3 d = p - eye;
    float depth = dot(d, fwd);
    if (!ortho && depth <= 1e-6) { WRITE_OUTPUT(none); return; }
    // The way back to the eye.
    float3 back = ortho ? -fwd : normalize(eye - p);
    float facing = dot(n, back);
    if (facing <= 0.0) { WRITE_OUTPUT(none); return; }
    float scale = ortho ? uniforms[3].w : depth;
    float t = uniforms[1].w;
    float aspect = uniforms[2].w;
    float ndcX = dot(d, uniforms[2].xyz) / (scale * t * aspect);
    float ndcY = dot(d, uniforms[3].xyz) / (scale * t);
    float k = uniforms[4].z;
    float sx = (ndcX + 1.0) * 0.5 * uniforms[4].x * k;
    float sy = (1.0 - ndcY) * 0.5 * uniforms[4].y * k;
    if (sx < 0.0 || sy < 0.0 || sx > uniforms[4].x * k || sy > uniforms[4].y * k) { WRITE_OUTPUT(none); return; }
    // Something between the point and the eye hides it.
    float3 from = p + n * uniforms[5].z;
    float reach = ortho ? uniforms[6].y : max(length(eye - from) - uniforms[5].z, 0.0);
    if (bakeBlocked(inTex, from, back, reach, int(uniforms[5].x), int(uniforms[5].y)) > 0.5) { WRITE_OUTPUT(none); return; }
    float w = uniforms[5].w > 0.5 ? smoothstep(0.05, 0.5, facing) : 1.0;
    WRITE_OUTPUT(float4(sx, sy, w, 1.0));`,
})

/** Each PAINT_TILE square of a map's reach on screen: (min x, min y, max x,
 *  max y) over its texels that take paint, or an empty box. t0 the map. */
export const PAINT_TILES_KERNEL = defineFilterKernel({
    name: "meshPaintTiles",
    body: `
    uint w = 0u;
    uint h = 0u;
    INPUT_SIZE(w, h);
    float4 box = float4(1.0e9, 1.0e9, -1.0e9, -1.0e9);
    uint x0 = gid.x * ${PAINT_TILE}u;
    uint y0 = gid.y * ${PAINT_TILE}u;
    LOOP for (uint y = y0; y < y0 + ${PAINT_TILE}u; y++) {
        if (y >= h) break;
        LOOP for (uint x = x0; x < x0 + ${PAINT_TILE}u; x++) {
            if (x >= w) break;
            float4 m = READ_INPUT(uint2(x, y));
            if (m.z <= 0.0) continue;
            box = float4(min(box.xy, m.xy), max(box.zw, m.xy));
        }
    }
    WRITE_OUTPUT(box);`,
})

/** The screen stroke (t0, premultiplied, the canvas's in-flight buffer) onto
 *  the picture: each texel takes it where its map (t3, and the mirror's at
 *  t4) lands, by the map's weight; of the two, the one with more paint.
 *  Uniform slot 0: canvas width, height, Pixel brush (1: the texel takes
 *  the pixel under its centre, unblended), mirror (1: t4 is there). */
export const PAINT_PROJECT_KERNEL = defineFilterKernel({
    name: "meshPaintProject",
    uniforms: 1,
    extraInputs: 2,
    prelude: `
float4 meshPaintTake(TEX_READ_T screen, float4 m, float2 size, bool pixel, float4 sampled) {
    if (m.z <= 0.0) return float4(0.0, 0.0, 0.0, 0.0);
    if (pixel) {
        int2 at = int2(clamp(floor(m.xy), float2(0.0, 0.0), size - float2(1.0, 1.0)));
        return READ_TEX(screen, at);
    }
    return sampled * m.z;
}
`,
    body: `
    float2 size = uniforms[0].xy;
    bool pixel = uniforms[0].z > 0.5;
    float4 m = READ_INPUT_N(3, gid);
    float4 c = meshPaintTake(inTex, m, size, pixel, SAMPLE_INPUT(m.xy / size));
    if (uniforms[0].w > 0.5) {
        float4 m2 = READ_INPUT_N(4, gid);
        float4 c2 = meshPaintTake(inTex, m2, size, pixel, SAMPLE_INPUT(m2.xy / size));
        if (c2.a > c.a) c = c2;
    }
    WRITE_OUTPUT(c);`,
})
