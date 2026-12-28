// The Bake node's two kernels. Both read one picture, the mesh's bake data
// (src/core/mesh/MeshBake.h has its layout), at t0: every texel of every map
// is computed on the GPU from it.
//
// A texel's surface is the triangle whose UVs hold the texel's centre, or,
// within the bleed distance, the nearest one: the bleed past an island's
// edge is the value at the nearest point of that edge, with no second pass.
//
// Uniform slots:
//   0  x UV tree base, y ray tree base, z ray triangles base (texel numbers),
//      w which map: 0 Position, 1 Normal, 2 Island, 3 Part
//   1  x bleed distance squared (UV units), y a ray's reach, z how far off
//      the surface a ray starts, w how many islands
//   2  x which turn of the occlusion this is (from 0), y rays a turn
//
// The High kernels (a High mesh's sections follow the bake data's own,
// MeshBake.h) use the slots their own way:
//   0  x UV tree base, y high ray tree base, z high ray triangles base,
//      w which map: 0 Normal, 1 Curvature, 2 Height
//   1  x bleed distance squared, y the reach (how far in or out the High is
//      looked for), z high shading base, w the curvature's scale (metres)
//   2  x which turn of the occlusion, y rays a turn, z a ray's reach,
//      w how far off the surface a ray starts

import { defineFilterKernel } from "../../_kernel"

/** The bake data's width in texels (kBakeDataWidth). */
const BAKE_DATA_WIDTH = 1024

/** bakeAt, bakeNearest and bakeFind (the UV tree): what a kernel reading
 *  the bake data needs to find a texel's triangle. */
export const BAKE_PRELUDE = `
float4 bakeAt(TEX_READ_T d, int i) {
    return READ_TEX(d, int2(i % ${BAKE_DATA_WIDTH}, i / ${BAKE_DATA_WIDTH}));
}

// The weights of a, b and c at the triangle's nearest place to p; w is 1
// when p is inside.
float4 bakeNearest(float2 p, float2 a, float2 b, float2 c) {
    float2 ab = b - a;
    float2 ac = c - a;
    float2 ap = p - a;
    float d1 = dot(ab, ap);
    float d2 = dot(ac, ap);
    if (d1 <= 0.0 && d2 <= 0.0) return float4(1.0, 0.0, 0.0, 0.0);
    float2 bp = p - b;
    float d3 = dot(ab, bp);
    float d4 = dot(ac, bp);
    if (d3 >= 0.0 && d4 <= d3) return float4(0.0, 1.0, 0.0, 0.0);
    float vc = d1 * d4 - d3 * d2;
    if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) {
        float k = d1 / (d1 - d3);
        return float4(1.0 - k, k, 0.0, 0.0);
    }
    float2 cp = p - c;
    float d5 = dot(ab, cp);
    float d6 = dot(ac, cp);
    if (d6 >= 0.0 && d5 <= d6) return float4(0.0, 0.0, 1.0, 0.0);
    float vb = d5 * d2 - d1 * d6;
    if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) {
        float k = d2 / (d2 - d6);
        return float4(1.0 - k, 0.0, k, 0.0);
    }
    float va = d3 * d6 - d5 * d4;
    if (va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0) {
        float k = (d4 - d3) / ((d4 - d3) + (d5 - d6));
        return float4(0.0, 1.0 - k, k, 0.0);
    }
    float total = va + vb + vc;
    float kb = vb / total;
    float kc = vc / total;
    return float4(1.0 - kb - kc, kb, kc, 1.0);
}

// The triangle at uv, or the nearest within sqrt(reach2); -1 for none.
// weights gets the corner weights of the place found.
int bakeFind(TEX_READ_T d, float2 uv, int uvBase, float reach2, INOUT(float3) weights) {
    int pending[32];
    int top = 1;
    pending[0] = 0;
    float best = reach2;
    int found = -1;
    LOOP for (int guard = 0; guard < 8192; guard++) {
        if (top <= 0 || (found >= 0 && best <= 0.0)) break;
        top--;
        int node = pending[top];
        float4 box = bakeAt(d, uvBase + node * 2);
        float2 away = max(max(box.xy - uv, uv - box.zw), float2(0.0, 0.0));
        if (dot(away, away) > best) continue;
        float4 link = bakeAt(d, uvBase + node * 2 + 1);
        if (link.x >= 0.0) {
            if (top < 30) {
                pending[top] = int(link.x);
                pending[top + 1] = int(link.y);
                top += 2;
            }
            continue;
        }
        int first = int(-link.x) - 1;
        int count = int(link.y);
        LOOP for (int k = 0; k < 4; k++) {
            if (k >= count) break;
            int t = first + k;
            float4 pa = bakeAt(d, t * 9);
            float4 pb = bakeAt(d, t * 9 + 1);
            float4 pc = bakeAt(d, t * 9 + 2);
            float2 a = float2(pa.w, bakeAt(d, t * 9 + 3).w);
            float2 b = float2(pb.w, bakeAt(d, t * 9 + 4).w);
            float2 c = float2(pc.w, bakeAt(d, t * 9 + 5).w);
            float4 near4 = bakeNearest(uv, a, b, c);
            float2 off = a * near4.x + b * near4.y + c * near4.z - uv;
            float dist2 = near4.w > 0.5 ? 0.0 : dot(off, off);
            if (dist2 < best || (found < 0 && dist2 <= best)) {
                best = dist2;
                found = t;
                weights = near4.xyz;
            }
        }
    }
    return found;
}
`

/** A body's start: the texel's triangle (tri, -1 none: the body returns),
 *  its corner weights, its place (place), shading normal (nrm) and the
 *  triangle's own normal (flat4.xyz). Uniform slots 0 and 1 as above. */
export const BAKE_UV = `
    float2 uv = float2((float(gid.x) + 0.5) / float(OUT_W), 1.0 - (float(gid.y) + 0.5) / float(OUT_H));
    float3 wts = float3(0.0, 0.0, 0.0);
    int tri = bakeFind(inTex, uv, int(uniforms[0].x), uniforms[1].x, wts);
    if (tri < 0) {
        WRITE_OUTPUT(float4(0.0, 0.0, 0.0, 0.0));
        return;
    }
    float4 pa = bakeAt(inTex, tri * 9);
    float4 pb = bakeAt(inTex, tri * 9 + 1);
    float4 pc = bakeAt(inTex, tri * 9 + 2);
    float4 na = bakeAt(inTex, tri * 9 + 3);
    float4 nb = bakeAt(inTex, tri * 9 + 4);
    float4 nc = bakeAt(inTex, tri * 9 + 5);
    float4 flat4 = bakeAt(inTex, tri * 9 + 6);
    float3 place = pa.xyz * wts.x + pb.xyz * wts.y + pc.xyz * wts.z;
    float3 nrm = na.xyz * wts.x + nb.xyz * wts.y + nc.xyz * wts.z;
    float nrmLen = length(nrm);
    if (nrmLen > 1e-12) nrm = nrm / nrmLen;
    else nrm = flat4.xyz;
`

/** Position (w 0), Normal (w 1), Island (w 2) or Part (w 3), one a run. */
export const BAKE_MAP_KERNEL = defineFilterKernel({
    name: "bakeMap",
    uniforms: 3,
    prelude: BAKE_PRELUDE,
    body: BAKE_UV + `
    int which = int(uniforms[0].w);
    float4 color = float4(place, 1.0);
    if (which == 1) {
        // Snapped to the byte here: 0.5 is a tie at 8 bits, which Metal
        // stores as 128 and D3D11 as 127; a whole level stores the same on both.
        color = float4(floor((nrm * 0.5 + float3(0.5, 0.5, 0.5)) * 255.0 + float3(0.5, 0.5, 0.5)) / 255.0, 1.0);
    } else if (which == 2) {
        float4 box = bakeAt(inTex, tri * 9 + 7);
        float2 at = float2(pa.w, na.w) * wts.x + float2(pb.w, nb.w) * wts.y + float2(pc.w, nc.w) * wts.z;
        float2 span = max(box.zw - box.xy, float2(1e-9, 1e-9));
        color = float4((at - box.xy) / span, (flat4.w + 0.5) / max(uniforms[1].w, 1.0), 1.0);
    } else if (which == 3) {
        // The part's number as two bytes: red the low one, green the high.
        float part = bakeAt(inTex, tri * 9 + 8).x;
        float high = floor(part / 256.0);
        color = float4((part - high * 256.0) / 255.0, high / 255.0, 0.0, 1.0);
    }
    WRITE_OUTPUT(color);`,
})

/** bakeBlocked: a ray against the ray tree (needs BAKE_PRELUDE's bakeAt). */
export const BAKE_RAY_PRELUDE = `
// 1 when something lies along from + k * dir for k in (0, reach), else 0.
float bakeBlocked(TEX_READ_T d, float3 from, float3 dir, float reach, int nodeBase, int triBase) {
    float3 safe = float3(abs(dir.x) < 1e-8 ? 1e-8 : dir.x, abs(dir.y) < 1e-8 ? 1e-8 : dir.y, abs(dir.z) < 1e-8 ? 1e-8 : dir.z);
    float3 inv = float3(1.0, 1.0, 1.0) / safe;
    int pending[32];
    int top = 1;
    pending[0] = 0;
    LOOP for (int guard = 0; guard < 8192; guard++) {
        if (top <= 0) break;
        top--;
        int node = pending[top];
        float4 lo = bakeAt(d, nodeBase + node * 2);
        float4 hi = bakeAt(d, nodeBase + node * 2 + 1);
        float3 k0 = (lo.xyz - from) * inv;
        float3 k1 = (hi.xyz - from) * inv;
        float3 kn = min(k0, k1);
        float3 kf = max(k0, k1);
        float enter = max(max(kn.x, kn.y), max(kn.z, 0.0));
        float leave = min(min(kf.x, kf.y), min(kf.z, reach));
        if (enter > leave) continue;
        if (lo.w >= 0.0) {
            if (top < 30) {
                pending[top] = int(lo.w);
                pending[top + 1] = int(hi.w);
                top += 2;
            }
            continue;
        }
        int first = int(-lo.w) - 1;
        int count = int(hi.w);
        LOOP for (int k = 0; k < 4; k++) {
            if (k >= count) break;
            int t = triBase + (first + k) * 3;
            float3 a = bakeAt(d, t).xyz;
            float3 e1 = bakeAt(d, t + 1).xyz;
            float3 e2 = bakeAt(d, t + 2).xyz;
            float3 p = cross(dir, e2);
            float det = dot(e1, p);
            if (abs(det) < 1e-20) continue;
            float f = 1.0 / det;
            float3 s = from - a;
            float u = dot(s, p) * f;
            if (u < 0.0 || u > 1.0) continue;
            float3 q = cross(s, e1);
            float v = dot(dir, q) * f;
            if (v < 0.0 || u + v > 1.0) continue;
            float dist = dot(e2, q) * f;
            if (dist > 0.0 && dist < reach) return 1.0;
        }
    }
    return 0.0;
}
`

/** One turn of the occlusion: `rays` more rays a texel, averaged into the
 *  turns before (t3, read from the second turn on). */
export const BAKE_OCCLUSION_KERNEL = defineFilterKernel({
    name: "bakeOcclusion",
    uniforms: 3,
    extraInputs: 1,
    prelude: BAKE_PRELUDE + BAKE_RAY_PRELUDE,
    body: BAKE_UV + `
    // The triangle's own normal, on the shading normal's side: rays start
    // just off it, and one aimed under it is turned back over.
    float3 face = flat4.xyz;
    if (dot(face, nrm) < 0.0) face = -face;
    float3 from = place + face * uniforms[1].z;
    float3 up = abs(nrm.y) < 0.99 ? float3(0.0, 1.0, 0.0) : float3(1.0, 0.0, 0.0);
    float3 tx = normalize(cross(up, nrm));
    float3 ty = cross(nrm, tx);
    uint h = gid.x * 0x9E3779B1u ^ (gid.y + 0x7F4A7C15u) * 0x85EBCA6Bu;
    h ^= h >> 15;
    h *= 0x2C1B3C6Du;
    h ^= h >> 12;
    h *= 0x297A2D39u;
    h ^= h >> 15;
    float2 turn2 = float2(float(h & 0xFFFFu), float(h >> 16)) / 65536.0;
    int turn = int(uniforms[2].x);
    int rays = int(uniforms[2].y);
    float open = 0.0;
    LOOP for (int s = 0; s < 64; s++) {
        if (s >= rays) break;
        float nth = float(turn * rays + s) + 1.0;
        float2 xi = frac(float2(0.7548776662, 0.5698402910) * nth + turn2);
        float r = sqrt(xi.x);
        float phi = 6.2831853 * xi.y;
        float3 dir = tx * (r * cos(phi)) + ty * (r * sin(phi)) + nrm * sqrt(max(0.0, 1.0 - xi.x));
        float under = dot(dir, face);
        if (under < 0.0) dir = dir - face * (2.0 * under);
        open += 1.0 - bakeBlocked(inTex, from, dir, uniforms[1].y, int(uniforms[0].y), int(uniforms[0].z));
    }
    float mean = open / float(max(rays, 1));
    if (turn > 0) {
        float before = READ_INPUT_N(3, gid).r;
        mean = (before * float(turn) + mean) / float(turn + 1);
    }
    WRITE_OUTPUT(float4(mean, mean, mean, 1.0));`,
})

/** bakeHit: the nearest triangle along a ray in a ray tree (needs
 *  BAKE_PRELUDE's bakeAt). */
const BAKE_HIT_PRELUDE = `
// The nearest hit along from + k * dir for k in (0, reach): the ray
// triangle's number (leaf order), or -1. hit gets (k, u, v), u and v the
// weights of the triangle's second and third corners.
int bakeHit(TEX_READ_T d, float3 from, float3 dir, float reach, int nodeBase, int triBase, INOUT(float3) hit) {
    float3 safe = float3(abs(dir.x) < 1e-8 ? 1e-8 : dir.x, abs(dir.y) < 1e-8 ? 1e-8 : dir.y, abs(dir.z) < 1e-8 ? 1e-8 : dir.z);
    float3 inv = float3(1.0, 1.0, 1.0) / safe;
    int pending[32];
    int top = 1;
    pending[0] = 0;
    float best = reach;
    int found = -1;
    LOOP for (int guard = 0; guard < 8192; guard++) {
        if (top <= 0) break;
        top--;
        int node = pending[top];
        float4 lo = bakeAt(d, nodeBase + node * 2);
        float4 hi = bakeAt(d, nodeBase + node * 2 + 1);
        float3 k0 = (lo.xyz - from) * inv;
        float3 k1 = (hi.xyz - from) * inv;
        float3 kn = min(k0, k1);
        float3 kf = max(k0, k1);
        float enter = max(max(kn.x, kn.y), max(kn.z, 0.0));
        float leave = min(min(kf.x, kf.y), min(kf.z, best));
        if (enter > leave) continue;
        if (lo.w >= 0.0) {
            if (top < 30) {
                pending[top] = int(lo.w);
                pending[top + 1] = int(hi.w);
                top += 2;
            }
            continue;
        }
        int first = int(-lo.w) - 1;
        int count = int(hi.w);
        LOOP for (int k = 0; k < 4; k++) {
            if (k >= count) break;
            int t = triBase + (first + k) * 3;
            float3 a = bakeAt(d, t).xyz;
            float3 e1 = bakeAt(d, t + 1).xyz;
            float3 e2 = bakeAt(d, t + 2).xyz;
            float3 p = cross(dir, e2);
            float det = dot(e1, p);
            if (abs(det) < 1e-20) continue;
            float f = 1.0 / det;
            float3 s = from - a;
            float u = dot(s, p) * f;
            if (u < 0.0 || u > 1.0) continue;
            float3 q = cross(s, e1);
            float v = dot(dir, q) * f;
            if (v < 0.0 || u + v > 1.0) continue;
            float dist = dot(e2, q) * f;
            if (dist > 0.0 && dist < best) {
                best = dist;
                found = first + k;
                hit = float3(dist, u, v);
            }
        }
    }
    return found;
}
`

/** After BAKE_UV: the High under the texel, found by a ray from Reach out
 *  along the shading normal back in, 2 x Reach long (the first surface it
 *  meets, as a cage does). Sets hitPlace, hitN (the High's shading normal),
 *  hitFace (its triangle's own normal, on hitN's side), hitK (its
 *  curvature) and hitH (how far out of this surface it lies). With no hit
 *  they keep this surface's own, hitK and hitH 0. */
const BAKE_HIGH_HIT = `
    float reach = uniforms[1].y;
    float3 hitPlace = place;
    float3 hitN = nrm;
    float3 hitFace = flat4.xyz;
    if (dot(hitFace, hitN) < 0.0) hitFace = -hitFace;
    float hitK = 0.0;
    float hitH = 0.0;
    float3 hit = float3(0.0, 0.0, 0.0);
    int htri = bakeHit(inTex, place + nrm * reach, -nrm, 2.0 * reach, int(uniforms[0].y), int(uniforms[0].z), hit);
    if (htri >= 0) {
        int ht = int(uniforms[0].z) + htri * 3;
        float3 ha = bakeAt(inTex, ht).xyz;
        float3 he1 = bakeAt(inTex, ht + 1).xyz;
        float3 he2 = bakeAt(inTex, ht + 2).xyz;
        int hs = int(uniforms[1].z) + htri * 3;
        float4 sa = bakeAt(inTex, hs);
        float4 sb = bakeAt(inTex, hs + 1);
        float4 sc = bakeAt(inTex, hs + 2);
        float wa = 1.0 - hit.y - hit.z;
        hitPlace = ha + he1 * hit.y + he2 * hit.z;
        float3 hf = cross(he1, he2);
        float hfLen = length(hf);
        if (hfLen > 1e-20) hitFace = hf / hfLen;
        float3 hn = sa.xyz * wa + sb.xyz * hit.y + sc.xyz * hit.z;
        float hnLen = length(hn);
        hitN = hnLen > 1e-12 ? hn / hnLen : hitFace;
        if (dot(hitFace, hitN) < 0.0) hitFace = -hitFace;
        hitK = sa.w * wa + sb.w * hit.y + sc.w * hit.z;
        hitH = reach - hit.x;
    }
`

/** The High's Normal (w 0, as the Normal map: 0.5 + 0.5 n in the mesh's
 *  axes), Curvature (w 1: 0.5 flat, brighter where it bulges, darker in a
 *  hollow) or Height (w 2: 0.5 on this surface, 0 and 1 at Reach in and out). */
export const BAKE_TRANSFER_KERNEL = defineFilterKernel({
    name: "bakeTransfer",
    uniforms: 3,
    prelude: BAKE_PRELUDE + BAKE_HIT_PRELUDE,
    body: BAKE_UV + BAKE_HIGH_HIT + `
    int which = int(uniforms[0].w);
    float4 color = float4(floor((hitN * 0.5 + float3(0.5, 0.5, 0.5)) * 255.0 + float3(0.5, 0.5, 0.5)) / 255.0, 1.0);
    if (which == 1) {
        float c = 0.5 + 0.5 * tanh(clamp(hitK * uniforms[1].w, -10.0, 10.0));
        color = float4(c, c, c, 1.0);
    } else if (which == 2) {
        float hv = clamp(0.5 + hitH / (2.0 * max(reach, 1e-9)), 0.0, 1.0);
        color = float4(hv, hv, hv, 1.0);
    }
    WRITE_OUTPUT(color);`,
})

/** One turn of the High's occlusion: rays from the High's surface under
 *  the texel against the High alone (t3 the turns before, as
 *  BAKE_OCCLUSION_KERNEL's). */
export const BAKE_HIGH_OCCLUSION_KERNEL = defineFilterKernel({
    name: "bakeHighOcclusion",
    uniforms: 3,
    extraInputs: 1,
    prelude: BAKE_PRELUDE + BAKE_RAY_PRELUDE + BAKE_HIT_PRELUDE,
    body: BAKE_UV + BAKE_HIGH_HIT + `
    float3 from = hitPlace + hitFace * uniforms[2].w;
    float3 up = abs(hitN.y) < 0.99 ? float3(0.0, 1.0, 0.0) : float3(1.0, 0.0, 0.0);
    float3 tx = normalize(cross(up, hitN));
    float3 ty = cross(hitN, tx);
    uint h = gid.x * 0x9E3779B1u ^ (gid.y + 0x7F4A7C15u) * 0x85EBCA6Bu;
    h ^= h >> 15;
    h *= 0x2C1B3C6Du;
    h ^= h >> 12;
    h *= 0x297A2D39u;
    h ^= h >> 15;
    float2 turn2 = float2(float(h & 0xFFFFu), float(h >> 16)) / 65536.0;
    int turn = int(uniforms[2].x);
    int rays = int(uniforms[2].y);
    float open = 0.0;
    LOOP for (int s = 0; s < 64; s++) {
        if (s >= rays) break;
        float nth = float(turn * rays + s) + 1.0;
        float2 xi = frac(float2(0.7548776662, 0.5698402910) * nth + turn2);
        float r = sqrt(xi.x);
        float phi = 6.2831853 * xi.y;
        float3 dir = tx * (r * cos(phi)) + ty * (r * sin(phi)) + hitN * sqrt(max(0.0, 1.0 - xi.x));
        float under = dot(dir, hitFace);
        if (under < 0.0) dir = dir - hitFace * (2.0 * under);
        open += 1.0 - bakeBlocked(inTex, from, dir, uniforms[2].z, int(uniforms[0].y), int(uniforms[0].z));
    }
    float mean = open / float(max(rays, 1));
    if (turn > 0) {
        float before = READ_INPUT_N(3, gid).r;
        mean = (before * float(turn) + mean) / float(turn + 1);
    }
    WRITE_OUTPUT(float4(mean, mean, mean, 1.0));`,
})
