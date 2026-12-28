// The mesh view pass (docs/design/3d-mesh.md, 7.1; the spec both backends
// follow is core/MeshView.h): surfaces with a Depth32Float target,
// overlay lines as butt-ended screen-space quads with round joins, all drawn
// single-sample at the supersample size and box-filtered into the output.
// Its own command buffer and render encoders: it never touches the frame's
// encoder or its MSAA target. The pipelines compile on first use, so a board
// without meshes pays nothing.
//
// Its D3D11 twin is platform/windows/D2DRenderer+Mesh.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>
#include "MeshSpriteFlame.h"
#include "MeshSpriteNoise.h"
#include <algorithm>
#include <cmath>
#include <cstring>

namespace magerie {

namespace {

const char* const kMeshMSL = R"(
#include <metal_stdlib>
using namespace metal;

struct MeshUniforms {
    float4x4 view;
    float4x4 projection;
    float4 surfaceColor;     // straight alpha
    float4 selectedColor;
    float4 lineColor;
    float2 viewport;         // target pixels
    float  lineHalfWidth;    // target pixels (ink 0 and 1)
    float  selectedFaceMix;
    float  lineDepthBias;
    float  hoverFaceMix;
    float  ortho;            // 1: an orthographic projection
    float  pad2;
    float4 inks[MESH_INK_LAST + 1];  // straight alpha; 0 and 1 are lineColor and selectedColor
    float4 inkHalfWidths[3]; // target pixels, ink i at [i / 4][i % 4]
    int    shading;          // MeshShading
    int    weightStops;      // Weights: weightRamp's stops in use
    int    shadingPad1;
    int    shadingPad2;
    float4 weightRamp[8];    // Weights: rgb, then the weight the stop sits at (MeshView.h)
    // MeshSceneLight, in view space; sunDirection.w 1: on. sunColor.w 1: lightFirst. skyBelow.w 1: the sky pass.
    float4 sunDirection;
    float4 sunColor;
    float4 skyLight;
    float4 groundLight;
    float4 up;
    float4 skyZenith;
    float4 skyHorizon;
    float4 skyBelow;
    float4x4 inverseViewProjection;
    // MeshLightBlock's point and spot lights (8), view space; lightInfo.x the count.
    float4 lightInfo;
    float4 lightPosition[8];  // xyz, reach
    float4 lightColor[8];     // rgb times strength, cosInner
    float4 lightSpot[8];      // direction it shines, cosOuter (-2: a point light)
};

uint meshInk(float v) { return min(uint(v + 0.5), uint(MESH_INK_LAST)); }
float meshInkHalfWidth(constant MeshUniforms& u, uint ink) { return u.inkHalfWidths[ink / 4][ink % 4]; }

struct SurfaceOut {
    float4 position [[position, invariant]];  // x-ray's pre-pass and colour pass meet on equal depth
    float3 normal;
    float3 viewPos;
    float  selected;
    float  weight;           // the corner's eighth float: the Weights view's
    float4 color;            // the painted colour, read when the slot is `painted`
};

vertex SurfaceOut meshSurfaceVertex(uint vid [[vertex_id]],
                                    device const float* surface [[buffer(0)]],
                                    constant MeshUniforms& u [[buffer(1)]],
                                    device const float* colors [[buffer(4)]]) {
    device const float* c = surface + vid * 8;
    float4 viewPos = u.view * float4(c[0], c[1], c[2], 1.0);
    SurfaceOut o;
    o.position = u.projection * viewPos;
    o.viewPos = viewPos.xyz;
    o.normal = (u.view * float4(c[3], c[4], c[5], 0.0)).xyz;
    o.selected = c[6];
    o.weight = c[7];
    o.color = float4(colors[vid * 4], colors[vid * 4 + 1], colors[vid * 4 + 2], colors[vid * 4 + 3]);
    return o;
}

// A weight through the Weights ramp: the stops below and above it blended.
float3 meshWeightColor(float w, constant MeshUniforms& u) {
    float3 rgb = u.weightRamp[0].rgb;
    for (int i = 1; i < u.weightStops; ++i) {
        const float4 a = u.weightRamp[i - 1], b = u.weightRamp[i];
        if (w >= a.a) rgb = mix(a.rgb, b.rgb, clamp((w - a.a) / max(b.a - a.a, 1e-5), 0.0, 1.0));
    }
    return rgb;
}

// The selected or hovered face's tint over a colour.
float3 meshTint(float3 rgb, constant MeshUniforms& u, float selected) {
    uint ink = meshInk(selected);
    if (ink == 1u) rgb = mix(rgb, u.selectedColor.rgb, u.selectedFaceMix);
    else if (ink == 2u) rgb = mix(rgb, u.inks[2].rgb, u.hoverFaceMix);
    return rgb;
}

// The point and spot lights at view-space p: each falls off as 1 / (1 + d^2)
// windowed smoothly to nothing at its reach; a spot fades from cosInner to
// cosOuter about its direction.
float3 meshPointLights(float3 n, float3 p, constant MeshUniforms& u) {
    float3 sum = float3(0.0);
    const int count = min(int(u.lightInfo.x + 0.5), 8);
    for (int i = 0; i < count; ++i) {
        float3 d = u.lightPosition[i].xyz - p;
        float d2 = max(dot(d, d), 1e-6);
        float reach = max(u.lightPosition[i].w, 1e-3);
        float x = d2 / (reach * reach);
        float win = clamp(1.0 - x * x, 0.0, 1.0);
        float3 l = d * rsqrt(d2);
        float k = win * win / (1.0 + d2) * max(dot(n, l), 0.0);
        if (u.lightSpot[i].w > -1.5) k *= smoothstep(u.lightSpot[i].w, u.lightColor[i].w, dot(-l, u.lightSpot[i].xyz));
        sum += u.lightColor[i].rgb * k;
    }
    return sum;
}

float3 meshShadeBase(float3 base, float3 n, float3 p, constant MeshUniforms& u, float selected) {
    float3 lights = meshPointLights(n, p, u);
    if (u.sunDirection.w > 0.5) {
        // The scene's light: the sky's and the ground's by how far n faces up, and the sun.
        float3 ambient = mix(u.groundLight.rgb, u.skyLight.rgb, dot(n, u.up.xyz) * 0.5 + 0.5);
        float3 k = ambient + u.sunColor.rgb * max(dot(n, u.sunDirection.xyz), 0.0) + lights;
        // sunColor.w: the light clamped before the albedo takes it (lightFirst).
        if (u.sunColor.w > 0.5) return meshTint(base * clamp(k, 0.0, 1.0), u, selected);
        return meshTint(min(base * k, float3(1.0)), u, selected);
    }
    const float3 L = normalize(float3(-0.45, 0.6, 0.66));
    float rim = 1.0 - clamp(n.z, 0.0, 1.0);
    float3 k = 0.38 + 0.62 * max(dot(n, L), 0.0) + 0.10 * rim * rim + lights;
    return meshTint(min(base * k, float3(1.0)), u, selected);
}

// A material slot's draw (MeshView.h, MeshSlotSpec): its own buffer, so
// MeshUniforms stays the view's.
struct SlotUniforms {
    float4 color;    // straight alpha
    float  cutoff;
    uint   mode;     // 0 opaque, 1 alphaTest, 2 alphaBlend, 3 additive
    uint   unlit;
    uint   ownColor; // 1: a file material: white under it whatever its colour, its picture never mixed over that
    float4 glow;     // rgb linear; w 0 none, 1 plain, 2 with its picture, 3 its picture and no albedo
    uint   painted;  // 1: the corners carry painted colours
    uint   coloured; // 1: the slot was given a colour
};

// The view's shading (MeshView.h's MeshShading) over the lit colour: Lit
// keeps it; Unlit takes the colour as stored, Value its Rec. 709 luma, both
// with the tints meshShadeBase mixes in.
float3 meshApplyShading(float3 base, float3 lit, constant MeshUniforms& u, float selected) {
    if (u.shading == 0 || u.shading == 4) return lit;
    float3 rgb = u.shading == 2 ? float3(dot(base, float3(0.2126, 0.7152, 0.0722))) : base;
    uint ink = meshInk(selected);
    if (ink == 1u) rgb = mix(rgb, u.selectedColor.rgb, u.selectedFaceMix);
    else if (ink == 2u) rgb = mix(rgb, u.inks[2].rgb, u.hoverFaceMix);
    return min(rgb, float3(1.0));
}

// An encoded colour as light, and back (sRGB).
float3 meshToLinear(float3 c) {
    return select(pow((c + 0.055) / 1.055, float3(2.4)), c / 12.92, c <= 0.04045);
}
float3 meshToEncoded(float3 c) {
    c = clamp(c, 0.0, 1.0);
    return select(1.055 * pow(c, float3(1.0 / 2.4)) - 0.055, c * 12.92, c <= 0.0031308);
}

// The surface with no picture: surfaceColor, a stand-in, while nothing colours
// it; white under a colour (the slot's own, or painted), which is then the
// whole colour.
float3 meshPlain(constant MeshUniforms& u, constant SlotUniforms& s) {
    return (s.ownColor | s.painted | s.coloured) != 0u ? float3(1.0) : u.surfaceColor.rgb;
}

// base under a painted colour (linear, as glTF's COLOR_0 multiplies it).
float3 meshPainted(float3 base, float3 color) {
    return meshToEncoded(meshToLinear(base) * color);
}

// base and cover (the picture's alpha times the slot's) into the pixel.
float4 meshSlotPixel(float3 base, float3 glow, float cover, float3 n, float3 p, bool front, float selected,
                     constant MeshUniforms& u, constant SlotUniforms& s) {
    if (s.mode == 1u && cover < s.cutoff) discard_fragment();
    // A two-sided slot's back face, lit as its front.
    if (!front) n = -n;
    // An unlit slot is its colour as it is under the Lit view; the view's
    // Unlit and Value (meshApplyShading) hold for every slot.
    float3 rgb = (s.unlit != 0u && u.shading == 0) ? meshTint(min(base, float3(1.0)), u, selected)
                                                   : meshApplyShading(base, meshShadeBase(base, n, p, u, selected), u, selected);
    if (s.glow.w > 0.5 && u.shading == 0) rgb = s.mode == 3u ? min(rgb + glow, float3(1.0)) : meshToEncoded(meshToLinear(rgb) + glow);
    float a = u.surfaceColor.a * (s.mode >= 2u ? cover : 1.0);
    return float4(rgb * a, s.mode == 3u ? 0.0 : a);
}

// The sky behind the scene (MeshSceneLight::sky): one triangle over the
// target, each pixel's colour by its view direction's height.
struct SkyOut {
    float4 position [[position]];
    float2 ndc;
};

vertex SkyOut meshSkyVertex(uint vid [[vertex_id]]) {
    float2 p = float2(vid == 1u ? 3.0 : -1.0, vid == 2u ? 3.0 : -1.0);
    SkyOut o;
    o.position = float4(p, 1.0, 1.0);
    o.ndc = p;
    return o;
}

fragment float4 meshSkyFragment(SkyOut in [[stage_in]], constant MeshUniforms& u [[buffer(1)]]) {
    float4 nearP = u.inverseViewProjection * float4(in.ndc, 0.0, 1.0);
    float4 farP = u.inverseViewProjection * float4(in.ndc, 1.0, 1.0);
    float3 dir = normalize(farP.xyz / farP.w - nearP.xyz / nearP.w);
    float3 rgb = dir.y >= 0.0 ? mix(u.skyHorizon.rgb, u.skyZenith.rgb, sqrt(dir.y))
                              : mix(u.skyHorizon.rgb, u.skyBelow.rgb, sqrt(min(-dir.y * 4.0, 1.0)));
    return float4(rgb, 1.0);
}

// A glow sprite (MeshView.h, MeshSprite): a camera-facing quad a sprite,
// six corners an instance from the sprites' buffer, drawn into the glow
// target (16F: no clamp until the resolve's shoulder). Round, or long along
// its streak (its stretch, world metres, centred on it): an ellipse whose
// short axis is the sprite's size. Its picture (texture 0 the built-in
// noise, its whole tile from the sprite's window on, 1 to 8 the pass's
// sprite textures, kMeshSpriteFlame the built-in flame sheet) is laid on
// the quad turned by its angle, x along the streak; a sheet shows the
// frame for the sprite's age.
struct SpriteOut {
    float4 position [[position]];
    float2 corner;
    float2 picture;                 // the corner turned by the picture's angle
    float4 core [[flat]];
    float4 edge [[flat]];
    float4 look [[flat]];           // coreRadius, additive, hardness, texture
    float4 wear [[flat]];           // erosion, window xy, age
};

vertex SpriteOut meshSpriteVertex(uint vid [[vertex_id]], uint iid [[instance_id]],
                                  device const float* sprites [[buffer(0)]],
                                  constant MeshUniforms& u [[buffer(1)]]) {
    device const float* s = sprites + iid * 24;
    float2 c = float2((vid == 1u || vid == 2u || vid == 4u) ? 1.0 : -1.0, (vid == 2u || vid == 4u || vid == 5u) ? 1.0 : -1.0);
    float4 vc = u.view * float4(s[0], s[1], s[2], 1.0);
    float2 streak = (u.view * float4(s[16], s[17], s[18], 0.0)).xy;
    float len = length(streak);
    float2 along = len > 1e-6 ? streak / len : float2(1.0, 0.0);
    float2 across = float2(-along.y, along.x);
    float halfSize = s[3] * 0.5;
    vc.xy += along * (c.x * (halfSize + 0.5 * len)) + across * (c.y * halfSize);
    SpriteOut o;
    o.position = u.projection * vc;
    o.corner = c;
    float ca = cos(s[22]), sa = sin(s[22]);
    o.picture = float2(ca * c.x + sa * c.y, -sa * c.x + ca * c.y);
    o.core = float4(s[4], s[5], s[6], s[7]);
    o.edge = float4(s[8], s[9], s[10], s[11]);
    o.look = float4(s[12], s[13], s[14], s[15]);
    o.wear = float4(s[19], s[20], s[21], s[23]);
    return o;
}

// A sprite texture's texel by its slot (1 to 8, kMeshSpriteFlame).
static float4 spritePicture(int k, float2 uv, sampler smp, texture2d<float> p1, texture2d<float> p2, texture2d<float> p3,
                            texture2d<float> p4, texture2d<float> p5, texture2d<float> p6, texture2d<float> p7, texture2d<float> p8,
                            texture2d<float> flame) {
    switch (k) {
        case 9: return flame.sample(smp, uv);
        case 1: return p1.sample(smp, uv);
        case 2: return p2.sample(smp, uv);
        case 3: return p3.sample(smp, uv);
        case 4: return p4.sample(smp, uv);
        case 5: return p5.sample(smp, uv);
        case 6: return p6.sample(smp, uv);
        case 7: return p7.sample(smp, uv);
        default: return p8.sample(smp, uv);
    }
}

// Where `uv` (0..1 over the sprite) falls in frame `frame` of a sheet
// (MeshSpriteSheet: columns, rows, frames), held a little inside the cell so
// a neighbour never bleeds in.
static float2 sheetCell(float2 uv, float4 sheet, float frame) {
    float columns = max(sheet.x, 1.0), rows = max(sheet.y, 1.0);
    float2 at = float2(fmod(frame, columns), floor(frame / columns));
    return (at + clamp(uv, 0.004, 0.996)) / float2(columns, rows);
}

// MeshSprite's colour, shape and erosion (MeshView.h has the formula).
fragment float4 meshSpriteFragment(SpriteOut in [[stage_in]],
                                   texture2d<float> noise [[texture(0)]], texture2d<float> p1 [[texture(1)]],
                                   texture2d<float> p2 [[texture(2)]], texture2d<float> p3 [[texture(3)]],
                                   texture2d<float> p4 [[texture(4)]], texture2d<float> p5 [[texture(5)]],
                                   texture2d<float> p6 [[texture(6)]], texture2d<float> p7 [[texture(7)]],
                                   texture2d<float> p8 [[texture(8)]], texture2d<float> flame [[texture(9)]],
                                   constant float4* sheets [[buffer(0)]],
                                   sampler wrap [[sampler(0)]], sampler clampEdge [[sampler(1)]]) {
    float r = length(in.corner);
    float aa = max(fwidth(r), 1e-3);
    if (r >= 1.0) discard_fragment();
    float cr = in.look.x, h = in.look.z;
    float t = cr > 0.0 ? smoothstep(max(min(h * cr, cr - aa), 0.0), cr, r) : 1.0;
    float4 c = mix(in.core, in.edge, t);
    float fall = 1.0 - r * r;
    // The shape (0..1): the dot's falloff, times the picture's brightness.
    float full = max(max(in.core.a, in.edge.a), 1e-4);
    float shape = (c.a / full) * mix(fall * fall, 1.0, h);
    int k = int(round(in.look.w));
    if (k >= 0) {
        float2 uv = float2(0.5 + 0.5 * in.picture.x, 0.5 - 0.5 * in.picture.y);
        float4 texel;
        if (k == 0) texel = noise.sample(wrap, in.wear.yz + uv);
        else {
            // A sheet plays once over the sprite's life, each frame fading
            // into the next.
            float4 sheet = sheets[min(k, 9)];
            float last = max(sheet.z, 1.0) - 1.0;
            float at = clamp(in.wear.w, 0.0, 1.0) * last;
            float f0 = floor(at);
            texel = spritePicture(k, sheetCell(uv, sheet, f0), clampEdge, p1, p2, p3, p4, p5, p6, p7, p8, flame);
            if (at > f0) {
                float4 next = spritePicture(k, sheetCell(uv, sheet, min(f0 + 1.0, last)), clampEdge, p1, p2, p3, p4, p5, p6, p7, p8, flame);
                texel = mix(texel, next, at - f0);
            }
        }
        shape *= dot(texel.rgb, float3(0.299, 0.587, 0.114));
    }
    // Erosion eats the shape from its faint end.
    float e = in.wear.x;
    if (e > 0.0) shape *= smoothstep(e, e + min(0.15, e), shape);
    float a = full * shape;
    return float4(c.rgb * a, in.look.y > 0.5 ? 0.0 : a);
}

// The textured surface: the corners' UVs from a buffer beside the corners,
// the albedo (premultiplied) over surfaceColor.
struct SurfaceTexOut {
    float4 position [[position, invariant]];  // x-ray's pre-pass and colour pass meet on equal depth
    float3 normal;
    float3 viewPos;
    float  selected;
    float2 uv;
    float4 color;
};

vertex SurfaceTexOut meshSurfaceTexVertex(uint vid [[vertex_id]],
                                          device const float* surface [[buffer(0)]],
                                          constant MeshUniforms& u [[buffer(1)]],
                                          device const float* uvs [[buffer(2)]],
                                          device const float* colors [[buffer(4)]]) {
    device const float* c = surface + vid * 8;
    float4 viewPos = u.view * float4(c[0], c[1], c[2], 1.0);
    SurfaceTexOut o;
    o.position = u.projection * viewPos;
    o.viewPos = viewPos.xyz;
    o.normal = (u.view * float4(c[3], c[4], c[5], 0.0)).xyz;
    o.selected = c[6];
    o.uv = float2(uvs[vid * 2], 1.0 - uvs[vid * 2 + 1]);
    o.color = float4(colors[vid * 4], colors[vid * 4 + 1], colors[vid * 4 + 2], colors[vid * 4 + 3]);
    return o;
}

// The instanced surfaces (MeshView.h, MeshSurfaceDraw): a kept source drawn
// at each instance's model matrix (three columns and a translation). The
// normal goes by the matrix's cofactor, negated when it mirrors: the inverse
// transpose up to a scale, which the fragment's normalize removes. For the
// identity both are exact, so a scene of one gives meshSurfaceVertex's pixels.
struct MeshPlaced {
    float3 position;
    float3 normal;
};

MeshPlaced meshPlace(device const float* c, device const float* m) {
    const float3 c0 = float3(m[0], m[1], m[2]), c1 = float3(m[3], m[4], m[5]), c2 = float3(m[6], m[7], m[8]);
    const float3 t = float3(m[9], m[10], m[11]);
    MeshPlaced o;
    o.position = c0 * c[0] + c1 * c[1] + c2 * c[2] + t;
    const float3 k0 = cross(c1, c2), k1 = cross(c2, c0), k2 = cross(c0, c1);
    float3 n = k0 * c[3] + k1 * c[4] + k2 * c[5];
    if (dot(c0, k0) < 0.0) n = -n;
    o.normal = n;
    return o;
}

vertex SurfaceOut meshSurfaceInstVertex(uint vid [[vertex_id]], uint iid [[instance_id]],
                                        device const float* surface [[buffer(0)]],
                                        constant MeshUniforms& u [[buffer(1)]],
                                        device const float* instances [[buffer(3)]],
                                        device const float* colors [[buffer(4)]]) {
    device const float* c = surface + vid * 8;
    const MeshPlaced w = meshPlace(c, instances + iid * 12);
    float4 viewPos = u.view * float4(w.position, 1.0);
    SurfaceOut o;
    o.position = u.projection * viewPos;
    o.viewPos = viewPos.xyz;
    o.normal = (u.view * float4(w.normal, 0.0)).xyz;
    o.selected = c[6];
    o.weight = c[7];
    o.color = float4(colors[vid * 4], colors[vid * 4 + 1], colors[vid * 4 + 2], colors[vid * 4 + 3]);
    return o;
}

vertex SurfaceTexOut meshSurfaceTexInstVertex(uint vid [[vertex_id]], uint iid [[instance_id]],
                                              device const float* surface [[buffer(0)]],
                                              constant MeshUniforms& u [[buffer(1)]],
                                              device const float* uvs [[buffer(2)]],
                                              device const float* instances [[buffer(3)]],
                                              device const float* colors [[buffer(4)]]) {
    device const float* c = surface + vid * 8;
    const MeshPlaced w = meshPlace(c, instances + iid * 12);
    float4 viewPos = u.view * float4(w.position, 1.0);
    SurfaceTexOut o;
    o.position = u.projection * viewPos;
    o.viewPos = viewPos.xyz;
    o.normal = (u.view * float4(w.normal, 0.0)).xyz;
    o.selected = c[6];
    o.uv = float2(uvs[vid * 2], 1.0 - uvs[vid * 2 + 1]);
    o.color = float4(colors[vid * 4], colors[vid * 4 + 1], colors[vid * 4 + 2], colors[vid * 4 + 3]);
    return o;
}

fragment float4 meshSurfaceTexFragment(SurfaceTexOut in [[stage_in]], bool front [[front_facing]], constant MeshUniforms& u [[buffer(1)]],
                                       constant SlotUniforms& s [[buffer(3)]],
                                       texture2d<float> albedo [[texture(0)]], texture2d<float> glowMap [[texture(1)]],
                                       sampler albedoSampler [[sampler(0)]]) {
    float3 plain = meshPlain(u, s);
    float4 t = s.glow.w > 2.5 ? float4(plain, 1.0) : albedo.sample(albedoSampler, in.uv);
    float3 glow = s.glow.rgb;
    if (s.glow.w > 1.5) {
        float4 g = glowMap.sample(albedoSampler, in.uv);
        // A file's ignores alpha (glTF); a material's painted one fades with it.
        glow *= meshToLinear(clamp(s.ownColor != 0u ? g.rgb / max(g.a, 1e-4) : g.rgb, 0.0, 1.0));
    }
    float3 picture = t.rgb / max(t.a, 1e-4);
    // A file material: the texel's own colour wherever it keeps any (glTF: an
    // opaque one ignores alpha; a cutout or blend takes alpha as the cover).
    float3 base = (s.ownColor != 0u ? (t.a > 0.0 ? picture : plain) : mix(plain, picture, t.a)) * s.color.rgb;
    float cover = t.a * s.color.a;
    if (s.painted != 0u) {
        base = meshPainted(base, in.color.rgb);
        cover *= in.color.a;
    }
    return meshSlotPixel(base, glow, cover, normalize(in.normal), in.viewPos, front, in.selected, u, s);
}

fragment float4 meshSurfaceFragment(SurfaceOut in [[stage_in]], bool front [[front_facing]], constant MeshUniforms& u [[buffer(1)]],
                                    constant SlotUniforms& s [[buffer(3)]]) {
    float3 plain = u.shading == 4 ? meshWeightColor(in.weight, u) : meshPlain(u, s);
    float3 base = plain * s.color.rgb;
    float cover = s.color.a;
    if (s.painted != 0u) {
        base = meshPainted(base, in.color.rgb);
        cover *= in.color.a;
    }
    return meshSlotPixel(base, s.glow.rgb, cover, normalize(in.normal), in.viewPos, front, in.selected, u, s);
}

// A view-space point moved towards the camera (the origin) by the bias, then
// projected: lines and joins win the depth test against their own faces.
// Orthographic, only the depth moves (x and y would slide on screen).
float4 meshBiasedClip(float3 p, constant MeshUniforms& u) {
    float4 viewPos = u.view * float4(p, 1.0);
    if (u.ortho > 0.5) viewPos.z *= (1.0 - u.lineDepthBias);
    else viewPos.xyz *= (1.0 - u.lineDepthBias);
    return u.projection * viewPos;
}

struct LineOut {
    float4 position [[position]];
    float  across [[center_no_perspective]];   // pixels from the line's centre
    float  selected;                           // the ink
    float  opacity;
};

// Six corners per line instance: two triangles over the quad from end 0 to
// end 1, (halfWidth + 1) px either side. Butt ends: the quad stops exactly at
// the two vertices along the line.
vertex LineOut meshLineVertex(uint vid [[vertex_id]], uint iid [[instance_id]],
                              device const float* lines [[buffer(0)]],
                              constant MeshUniforms& u [[buffer(1)]]) {
    device const float* l = lines + iid * 8;
    float4 c0 = meshBiasedClip(float3(l[0], l[1], l[2]), u);
    float4 c1 = meshBiasedClip(float3(l[3], l[4], l[5]), u);
    LineOut o;
    o.selected = l[6];
    o.opacity = l[7];
    o.across = 0.0;
    if (c0.w <= 1e-5 || c1.w <= 1e-5) {
        o.position = float4(0.0, 0.0, 2.0, 1.0);   // behind the camera: clipped
        return o;
    }
    float2 s0 = (c0.xy / c0.w * 0.5 + 0.5) * u.viewport;
    float2 s1 = (c1.xy / c1.w * 0.5 + 0.5) * u.viewport;
    float2 d = s1 - s0;
    float len = length(d);
    d = len > 1e-6 ? d / len : float2(1.0, 0.0);
    float2 perp = float2(-d.y, d.x);
    const uint endOf[6] = {0, 1, 1, 0, 1, 0};
    const float sideOf[6] = {-1.0, -1.0, 1.0, -1.0, 1.0, 1.0};
    uint end = endOf[vid];
    float side = sideOf[vid];
    float reach = meshInkHalfWidth(u, meshInk(l[6])) + 1.0;
    float2 s = (end == 0 ? s0 : s1) + perp * side * reach;
    float4 c = end == 0 ? c0 : c1;
    float2 ndc = s / u.viewport * 2.0 - 1.0;
    o.position = float4(ndc * c.w, c.z, c.w);
    o.across = side * reach;
    return o;
}

float4 meshOverlayColor(constant MeshUniforms& u, float selected, float coverage) {
    float4 col = u.inks[meshInk(selected)];
    float a = col.a * coverage;
    return float4(col.rgb * a, a);
}

fragment float4 meshLineFragment(LineOut in [[stage_in]], constant MeshUniforms& u [[buffer(1)]]) {
    float coverage = clamp(meshInkHalfWidth(u, meshInk(in.selected)) + 0.5 - abs(in.across), 0.0, 1.0) * in.opacity;
    if (coverage <= 0.0) discard_fragment();
    return meshOverlayColor(u, in.selected, coverage);
}

struct JoinOut {
    float4 position [[position]];
    float2 offset [[center_no_perspective]];   // pixels from the vertex
    float  selected;
};

// A square of (halfWidth + 1) px around each line end; its fragments keep a
// disc of the line's width. A join is seen or hidden whole: its centre is
// tested against the surface's depth (read here, the depth test is off), so
// a face that slopes towards the camera never cuts a vertex dot in half.
vertex JoinOut meshJoinVertex(uint vid [[vertex_id]], uint iid [[instance_id]],
                              device const float* joins [[buffer(0)]],
                              constant MeshUniforms& u [[buffer(1)]],
                              depth2d<float, access::read> surfaceDepth [[texture(0)]]) {
    device const float* j = joins + iid * 4;
    float4 c = meshBiasedClip(float3(j[0], j[1], j[2]), u);
    JoinOut o;
    o.selected = j[3];
    o.offset = float2(0.0);
    if (c.w <= 1e-5) {
        o.position = float4(0.0, 0.0, 2.0, 1.0);
        return o;
    }
    const float2 corner[6] = {float2(-1, -1), float2(1, -1), float2(1, 1), float2(-1, -1), float2(1, 1), float2(-1, 1)};
    float reach = meshInkHalfWidth(u, meshInk(j[3])) + 1.0;
    float2 centre = (c.xy / c.w * 0.5 + 0.5) * u.viewport;
    float2 pixel = float2(centre.x, u.viewport.y - centre.y);
    if (all(pixel >= 0.0) && all(pixel < u.viewport) && c.z / c.w > surfaceDepth.read(uint2(pixel))) {
        o.position = float4(0.0, 0.0, 2.0, 1.0);
        return o;
    }
    float2 s = centre + corner[vid] * reach;
    float2 ndc = s / u.viewport * 2.0 - 1.0;
    o.position = float4(ndc * c.w, c.z, c.w);
    o.offset = corner[vid] * reach;
    return o;
}

fragment float4 meshJoinFragment(JoinOut in [[stage_in]], constant MeshUniforms& u [[buffer(1)]]) {
    float coverage = clamp(meshInkHalfWidth(u, meshInk(in.selected)) + 0.5 - length(in.offset), 0.0, 1.0);
    if (coverage <= 0.0) discard_fragment();
    return meshOverlayColor(u, in.selected, coverage);
}

// The box filter: one output pixel is the mean of its factor x factor block
// (premultiplied, so a plain mean is right). With glow, each sample first
// takes the glow target over it: the glow's light added, its alpha (the
// alpha sprites' cover) over, then where there is glow a shoulder instead of
// the clamp. Where the glow itself is over-bright (past 1 to 2 times white,
// a fire's stack) the shoulder rolls off brightness and keeps hue: the
// brightest channel runs linear to kGlowKnee and rolls off to 1 above it,
// and the other two keep their ratio to it, so a stack of orange stays
// orange as it brightens rather than draining to yellow-white channel by
// channel. Fainter glow rolls off channel by channel (meshGlowRoll) and
// never below what is under it, so its light adds over a bright backdrop. Past
// kGlowBurnFrom times white a stack burns as fire does: each channel's
// shortfall from the brightest is raised to a power growing with the
// overdrive, so the middle channel fills before the low one (orange, then
// yellow, then white), and the white is a small hot centre inside a
// coloured body (meshGlowShoulder; D2DRenderer+MeshShaders.cpp has the
// same).
struct ResolveOut {
    float4 position [[position]];
};

// X-ray's depth reset: one triangle over the target at the far plane, so
// the lines and joins after it see the depth the surfaces never wrote.
vertex float4 meshDepthFarVertex(uint vid [[vertex_id]]) {
    const float2 p[3] = {float2(-1, -1), float2(3, -1), float2(-1, 3)};
    return float4(p[vid], 1.0, 1.0);
}

vertex ResolveOut meshResolveVertex(uint vid [[vertex_id]]) {
    const float2 p[3] = {float2(-1, -1), float2(3, -1), float2(-1, 3)};
    ResolveOut o;
    o.position = float4(p[vid], 0.0, 1.0);
    return o;
}

struct ResolveParams {
    uint factor;
    uint glow;
};

constant float kGlowKnee = 0.5;
constant float kGlowBurnFrom = 2.5;
constant float kGlowBurnRate = 1.0;

// Channel by channel, linear to the knee and rolling off to 1: faint glow.
float3 meshGlowRoll(float3 x) {
    float3 over = max(x - kGlowKnee, 0.0);
    return min(x, kGlowKnee) + (1.0 - kGlowKnee) * (1.0 - exp(-over / (1.0 - kGlowKnee)));
}

// Keeping hue: over-bright glow.
float3 meshGlowShoulder(float3 x) {
    float m = max(x.r, max(x.g, x.b));
    if (m <= kGlowKnee) return x;
    float top = kGlowKnee + (1.0 - kGlowKnee) * (1.0 - exp(-(m - kGlowKnee) / (1.0 - kGlowKnee)));
    float power = 1.0 + kGlowBurnRate * max(m - kGlowBurnFrom, 0.0);
    return top * (1.0 - pow(max(1.0 - x / m, float3(0.0)), float3(power)));
}

fragment float4 meshResolveFragment(ResolveOut in [[stage_in]],
                                    texture2d<float, access::read> big [[texture(0)]],
                                    texture2d<float, access::read> glow [[texture(1)]],
                                    constant ResolveParams& rp [[buffer(0)]]) {
    uint2 base = uint2(in.position.xy) * rp.factor;
    float4 sum = float4(0.0);
    for (uint y = 0; y < rp.factor; y++) {
        for (uint x = 0; x < rp.factor; x++) {
            float4 s = big.read(base + uint2(x, y));
            if (rp.glow != 0u) {
                float4 g = glow.read(base + uint2(x, y));
                float3 under = s.rgb * (1.0 - g.a);
                float3 c = under + g.rgb;
                float w = clamp(max(g.r, max(g.g, g.b)) * 8.0, 0.0, 1.0);
                // Hue is kept where the glow itself is over-bright (a fire's
                // stack: its colour stands in for what is under it); faint
                // glow rolls off channel by channel and only adds, no
                // channel below what is under it, so an ember's light
                // still shows over a bright sky.
                float hot = smoothstep(1.0, 2.0, max(g.r, max(g.g, g.b)));
                float3 lit = mix(max(meshGlowRoll(c), min(under, float3(1.0))), meshGlowShoulder(c), hot);
                s = float4(mix(min(c, float3(1.0)), lit, w), s.a * (1.0 - g.a) + g.a);
            }
            sum += s;
        }
    }
    return sum / float(rp.factor * rp.factor);
}
)";

struct MeshUniformsCPU {
    float view[16];
    float projection[16];
    float surfaceColor[4];
    float selectedColor[4];
    float lineColor[4];
    float viewport[2];
    float lineHalfWidth;
    float selectedFaceMix;
    float lineDepthBias;
    float hoverFaceMix;
    float ortho;
    float pad;
    float inks[kMeshInkCount][4];
    float inkHalfWidths[12];
    int32_t shading;
    int32_t weightStops;
    int32_t shadingPad[2];
    float weightRamp[kMeshWeightRampStops][4];

    MeshLightBlock light;
};
static_assert(sizeof(MeshUniformsCPU) == 16 * 4 * 2 + 16 * 3 + 32 + 16 * kMeshInkCount + 16 * 3 + 16 + 16 * kMeshWeightRampStops + sizeof(MeshLightBlock), "MeshUniforms layout");
static_assert(kMeshWeightRampStops == 8, "the MSL declares weightRamp[8]: grow it with the table");
// The MSL takes its ink count from MESH_INK_LAST (set at compile, below);
// the half-widths hold up to 12, three float4s.
static_assert(kMeshInkCount <= 12, "MeshUniforms holds 12 ink half-widths: grow inkHalfWidths with kMeshInkCount");

struct SlotUniformsCPU {
    float color[4];
    float cutoff;
    uint32_t mode;
    uint32_t unlit;
    uint32_t ownColor;
    float glow[4];
    uint32_t painted;
    uint32_t coloured;
    uint32_t pad[2];
};
static_assert(sizeof(SlotUniformsCPU) == 64, "SlotUniforms layout");

id<MTLRenderPipelineState> MakePipeline(id<MTLDevice> device, id<MTLLibrary> lib, NSString* vs, NSString* fs,
                                        bool blend, bool depth, MTLPixelFormat format = MTLPixelFormatRGBA8Unorm) {
    MTLRenderPipelineDescriptor* d = [[MTLRenderPipelineDescriptor alloc] init];
    d.vertexFunction = [lib newFunctionWithName:vs];
    d.fragmentFunction = [lib newFunctionWithName:fs];
    d.colorAttachments[0].pixelFormat = format;
    if (blend) {
        d.colorAttachments[0].blendingEnabled = YES;
        d.colorAttachments[0].rgbBlendOperation = MTLBlendOperationAdd;
        d.colorAttachments[0].alphaBlendOperation = MTLBlendOperationAdd;
        d.colorAttachments[0].sourceRGBBlendFactor = MTLBlendFactorOne;
        d.colorAttachments[0].sourceAlphaBlendFactor = MTLBlendFactorOne;
        d.colorAttachments[0].destinationRGBBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
        d.colorAttachments[0].destinationAlphaBlendFactor = MTLBlendFactorOneMinusSourceAlpha;
    }
    if (depth) d.depthAttachmentPixelFormat = MTLPixelFormatDepth32Float;
    NSError* error = nil;
    id<MTLRenderPipelineState> p = [device newRenderPipelineStateWithDescriptor:d error:&error];
    if (!p) NSLog(@"[mesh] pipeline %@ failed: %@", vs, error);
    return p;
}

// Depth only, no colour written: x-ray's pre-pass and its reset.
id<MTLRenderPipelineState> MakeDepthPipeline(id<MTLDevice> device, id<MTLLibrary> lib, NSString* vs) {
    MTLRenderPipelineDescriptor* d = [[MTLRenderPipelineDescriptor alloc] init];
    d.vertexFunction = [lib newFunctionWithName:vs];
    d.colorAttachments[0].pixelFormat = MTLPixelFormatRGBA8Unorm;
    d.colorAttachments[0].writeMask = MTLColorWriteMaskNone;
    d.depthAttachmentPixelFormat = MTLPixelFormatDepth32Float;
    NSError* error = nil;
    id<MTLRenderPipelineState> p = [device newRenderPipelineStateWithDescriptor:d error:&error];
    if (!p) NSLog(@"[mesh] depth pipeline %@ failed: %@", vs, error);
    return p;
}

} // namespace

struct MetalMeshPipelines {
    id<MTLRenderPipelineState> surface;
    id<MTLRenderPipelineState> surfaceTextured;
    id<MTLRenderPipelineState> surfaceBlend;          // alphaBlend and additive slots
    id<MTLRenderPipelineState> surfaceTexturedBlend;
    id<MTLRenderPipelineState> surfaceInst;          // a kept surface at its instances
    id<MTLRenderPipelineState> surfaceTexturedInst;
    id<MTLRenderPipelineState> surfaceInstBlend;
    id<MTLRenderPipelineState> surfaceTexturedInstBlend;
    id<MTLSamplerState> albedoSampler;       // bilinear, repeating
    id<MTLSamplerState> albedoNearest;       // nearest, repeating: MeshViewSpec::pixels
    id<MTLRenderPipelineState> line;
    id<MTLRenderPipelineState> join;
    id<MTLRenderPipelineState> resolve;
    id<MTLRenderPipelineState> sky;
    id<MTLRenderPipelineState> sprite;
    // The sprites' built-in noise (MeshSpriteNoise.h), a white texel bound
    // for a picture slot with none, and their samplers (repeating for the
    // noise, clamped for a whole picture): made by the first pass with
    // sprites. The flame sheet (MeshSpriteFlame.h): by the first pass whose
    // sprites draw it.
    id<MTLTexture> spriteNoise, spriteWhite, spriteFlame;
    id<MTLSamplerState> spriteWrap, spriteClamp;
    id<MTLDepthStencilState> surfaceDepth;   // less, write
    id<MTLDepthStencilState> overlayDepth;   // less-equal, no write
    id<MTLDepthStencilState> groundDepth;    // always, no write: the grid under the mesh
    // X-ray (MeshView.h): the surfaces' depth first, so a see-through body
    // shows its nearest layer, not whichever part drew last; then the far
    // plane again for the lines and joins.
    id<MTLRenderPipelineState> surfacePrepass, surfaceInstPrepass, depthFar;
    id<MTLDepthStencilState> farDepth;       // always, write
    bool failed = false;
    // The last pass's depth and supersample targets, kept for the next pass
    // at the same size (the editor's viewport renders every camera move), each
    // with the frame it was last drawn into (#1279). One no pass drew into for
    // kMeshTargetIdleFrames is freed at BeginFrame.
    // glow: the sprites' light (RGBA16Float, at the supersampled size), made
    // only by a pass with sprites.
    id<MTLTexture> depth, big, glow;
    uint64_t depthUsed = 0, bigUsed = 0, glowUsed = 0;
    // Whether the pass that last drew into each had more pixels than the
    // window (a script's or an export's render, no view on screen), and the
    // one trim for those: kMeshTargetLargeHold after the last such pass, moved
    // on by each, so renders back to back keep them and an idle session with
    // no frames still frees them. A window-sized pass that draws into a target
    // clears its flag, and the frame rule has it again.
    bool depthLarge = false, bigLarge = false, glowLarge = false;
    std::optional<std::chrono::steady_clock::time_point> largeTrimAt;
};

// MetalBufferPool's idle rule: a buffer no frame used for 60 frames is freed.
constexpr uint64_t kMeshTargetIdleFrames = 60;
// A large pass's targets: one more such pass within this keeps them (a 4096 x
// 4096 pair at supersample 2 costs about 15 ms to make again).
constexpr auto kMeshTargetLargeHold = std::chrono::seconds(1);

void MetalRenderer::TrimMeshTargets() {
    if (!_meshPipelines) return;
    MetalMeshPipelines& P = *_meshPipelines;
    if (P.big && _retainFrame - P.bigUsed >= kMeshTargetIdleFrames) P.big = nil;
    if (P.depth && _retainFrame - P.depthUsed >= kMeshTargetIdleFrames) P.depth = nil;
    if (P.glow && _retainFrame - P.glowUsed >= kMeshTargetIdleFrames) P.glow = nil;
    ServiceDeadline();
}

std::optional<std::chrono::steady_clock::time_point> MetalRenderer::NextDeadline() const {
    if (!_meshPipelines) return std::nullopt;
    return _meshPipelines->largeTrimAt;
}

// Tests: the kept targets' bytes, RGBA8 and Depth32Float 4 a pixel, the
// glow's RGBA16Float 8.
double MetalRenderer::MeshTargetBytesForTests() const {
    if (!_meshPipelines) return 0;
    const MetalMeshPipelines& P = *_meshPipelines;
    double bytes = 0;
    if (P.big) bytes += double(P.big.width) * P.big.height * 4;
    if (P.depth) bytes += double(P.depth.width) * P.depth.height * 4;
    if (P.glow) bytes += double(P.glow.width) * P.glow.height * 8;
    return bytes;
}

// Main thread, between passes: every pass runs on the main thread (the JS
// bindings and the mesh elements), and this runs only from BeginFrame and
// App::Update / App::Service, never inside one. A pass moves the deadline on
// before it returns, so a trim due beside it either runs first (the pass
// makes its targets anew) or finds the deadline moved and frees nothing.
void MetalRenderer::ServiceDeadline() {
    if (!_meshPipelines) return;
    MetalMeshPipelines& P = *_meshPipelines;
    if (!P.largeTrimAt || std::chrono::steady_clock::now() < *P.largeTrimAt) return;
    P.largeTrimAt.reset();
    if (P.bigLarge) P.big = nil;
    if (P.depthLarge) P.depth = nil;
    if (P.glowLarge) P.glow = nil;
    P.bigLarge = P.depthLarge = P.glowLarge = false;
}

// The albedo's sampler for a pass: nearest under Pixels, else bilinear.
static id<MTLSamplerState> SamplerFor(const MetalMeshPipelines& P, const MeshViewSpec& spec) {
    return spec.pixels ? P.albedoNearest : P.albedoSampler;
}

void MetalRenderer::DestroyMeshPipelines(MetalMeshPipelines* p) {
    delete p;
}

// A kept surface: its buffers, shared storage (one memory on Apple silicon),
// written once.
struct MetalMeshSurface {
    id<MTLBuffer> corners, triangles, uvs, colors;
    NSUInteger indexCount = 0;
    std::vector<MeshDrawRange> ranges;   // the list's, by slot
};

void* MetalRenderer::CreateMeshSurface(const MeshDrawList& list) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        if (!device || list.triangles.empty() || list.surface.empty()) return nullptr;
        auto* s = new MetalMeshSurface();
        s->corners = [device newBufferWithBytes:list.surface.data() length:list.surface.size() * sizeof(float) options:MTLResourceStorageModeShared];
        s->triangles = [device newBufferWithBytes:list.triangles.data() length:list.triangles.size() * sizeof(uint32_t)
                                          options:MTLResourceStorageModeShared];
        // Textured only when every corner has its UV (RenderMeshView's rule).
        if (list.uvs.size() == list.surface.size() / 4)
            s->uvs = [device newBufferWithBytes:list.uvs.data() length:list.uvs.size() * sizeof(float) options:MTLResourceStorageModeShared];
        if (list.colors.size() == list.surface.size() / 2)
            s->colors = [device newBufferWithBytes:list.colors.data() length:list.colors.size() * sizeof(float) options:MTLResourceStorageModeShared];
        s->indexCount = list.triangles.size();
        s->ranges = list.ranges;
        if (!s->corners || !s->triangles) {
            delete s;
            return nullptr;
        }
        return s;
    }
}

void MetalRenderer::ReleaseMeshSurface(void* surface) {
    delete static_cast<MetalMeshSurface*>(surface);
}

void* MetalRenderer::RenderMeshView(const MeshDrawList& list, const MeshViewSpec& spec) {
    return RenderMeshPass(list, nullptr, 0, spec, nullptr);
}

void* MetalRenderer::RenderMeshViewReusing(const MeshDrawList& list, const MeshViewSpec& spec, void* reuse) {
    return RenderMeshPass(list, nullptr, 0, spec, reuse);
}

void* MetalRenderer::RenderMeshViewDraws(const MeshDrawList& overlay, const MeshSurfaceDraw* draws, size_t drawCount,
                                         const MeshViewSpec& spec, void* reuse) {
    return RenderMeshPass(overlay, draws, drawCount, spec, reuse);
}

void* MetalRenderer::RenderMeshPass(const MeshDrawList& list, const MeshSurfaceDraw* draws, size_t drawCount,
                                    const MeshViewSpec& spec, void* reuse) {
    @autoreleasepool {
        if (spec.width <= 0 || spec.height <= 0 || spec.width > 8192 || spec.height > 8192) return nullptr;
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> queue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !queue) return nullptr;
        if (!_meshPipelines) {
            auto* p = new MetalMeshPipelines();
            NSError* error = nil;
            // The ink count comes from MeshView.h, so the shader's clamp and
            // array size follow kMeshInkCount.
            MTLCompileOptions* options = [MTLCompileOptions new];
            options.preprocessorMacros = @{@"MESH_INK_LAST": @(kMeshInkCount - 1)};
            options.preserveInvariance = YES;
            id<MTLLibrary> lib = [device newLibraryWithSource:[NSString stringWithUTF8String:kMeshMSL] options:options error:&error];
            if (!lib) {
                NSLog(@"[mesh] shader library failed: %@", error);
                p->failed = true;
            } else {
                p->surface = MakePipeline(device, lib, @"meshSurfaceVertex", @"meshSurfaceFragment", false, true);
                p->surfaceTextured = MakePipeline(device, lib, @"meshSurfaceTexVertex", @"meshSurfaceTexFragment", false, true);
                p->surfaceBlend = MakePipeline(device, lib, @"meshSurfaceVertex", @"meshSurfaceFragment", true, true);
                p->surfaceTexturedBlend = MakePipeline(device, lib, @"meshSurfaceTexVertex", @"meshSurfaceTexFragment", true, true);
                p->surfaceInst = MakePipeline(device, lib, @"meshSurfaceInstVertex", @"meshSurfaceFragment", false, true);
                p->surfaceTexturedInst = MakePipeline(device, lib, @"meshSurfaceTexInstVertex", @"meshSurfaceTexFragment", false, true);
                p->surfaceInstBlend = MakePipeline(device, lib, @"meshSurfaceInstVertex", @"meshSurfaceFragment", true, true);
                p->surfaceTexturedInstBlend = MakePipeline(device, lib, @"meshSurfaceTexInstVertex", @"meshSurfaceTexFragment", true, true);
                MTLSamplerDescriptor* smp = [[MTLSamplerDescriptor alloc] init];
                smp.minFilter = MTLSamplerMinMagFilterLinear;
                smp.magFilter = MTLSamplerMinMagFilterLinear;
                smp.sAddressMode = MTLSamplerAddressModeRepeat;
                smp.tAddressMode = MTLSamplerAddressModeRepeat;
                p->albedoSampler = [device newSamplerStateWithDescriptor:smp];
                smp.minFilter = MTLSamplerMinMagFilterNearest;
                smp.magFilter = MTLSamplerMinMagFilterNearest;
                p->albedoNearest = [device newSamplerStateWithDescriptor:smp];
                p->line = MakePipeline(device, lib, @"meshLineVertex", @"meshLineFragment", true, true);
                p->sky = MakePipeline(device, lib, @"meshSkyVertex", @"meshSkyFragment", false, true);
                p->sprite = MakePipeline(device, lib, @"meshSpriteVertex", @"meshSpriteFragment", true, true, MTLPixelFormatRGBA16Float);
                p->join = MakePipeline(device, lib, @"meshJoinVertex", @"meshJoinFragment", true, false);
                p->resolve = MakePipeline(device, lib, @"meshResolveVertex", @"meshResolveFragment", false, false);
                MTLDepthStencilDescriptor* sd = [[MTLDepthStencilDescriptor alloc] init];
                sd.depthCompareFunction = MTLCompareFunctionLess;
                sd.depthWriteEnabled = YES;
                p->surfaceDepth = [device newDepthStencilStateWithDescriptor:sd];
                MTLDepthStencilDescriptor* od = [[MTLDepthStencilDescriptor alloc] init];
                od.depthCompareFunction = MTLCompareFunctionLessEqual;
                od.depthWriteEnabled = NO;
                p->overlayDepth = [device newDepthStencilStateWithDescriptor:od];
                MTLDepthStencilDescriptor* gd = [[MTLDepthStencilDescriptor alloc] init];
                gd.depthCompareFunction = MTLCompareFunctionAlways;
                gd.depthWriteEnabled = NO;
                p->groundDepth = [device newDepthStencilStateWithDescriptor:gd];
                p->surfacePrepass = MakeDepthPipeline(device, lib, @"meshSurfaceVertex");
                p->surfaceInstPrepass = MakeDepthPipeline(device, lib, @"meshSurfaceInstVertex");
                p->depthFar = MakeDepthPipeline(device, lib, @"meshDepthFarVertex");
                MTLDepthStencilDescriptor* fd = [[MTLDepthStencilDescriptor alloc] init];
                fd.depthCompareFunction = MTLCompareFunctionAlways;
                fd.depthWriteEnabled = YES;
                p->farDepth = [device newDepthStencilStateWithDescriptor:fd];
                p->failed = !p->surfacePrepass || !p->surfaceInstPrepass || !p->depthFar || !p->farDepth || !p->surface || !p->surfaceTextured || !p->surfaceBlend || !p->surfaceTexturedBlend || !p->surfaceInst || !p->surfaceTexturedInst || !p->surfaceInstBlend || !p->surfaceTexturedInstBlend || !p->albedoSampler || !p->albedoNearest || !p->line || !p->join || !p->resolve;
            }
            _meshPipelines.reset(p);
        }
        MetalMeshPipelines& P = *_meshPipelines;
        if (P.failed) return nullptr;

        const int factor = spec.supersample >= 2 ? 2 : 1;
        const NSUInteger bw = static_cast<NSUInteger>(spec.width * factor);
        const NSUInteger bh = static_cast<NSUInteger>(spec.height * factor);
        // More pixels out than the window: no view on screen (a script's or an
        // export's render). The output, not the supersampled size: a
        // full-window view supersamples on a 1x display and keeps its pair.
        const bool large = uint64_t(spec.width) * uint64_t(spec.height) >
                           uint64_t(std::max(_drawableWidth, 1)) * uint64_t(std::max(_drawableHeight, 1));

        MTLTextureDescriptor* outDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                                          width:(NSUInteger)spec.width
                                                                                         height:(NSUInteger)spec.height
                                                                                      mipmapped:NO];
        outDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite | MTLTextureUsageRenderTarget;
        id<MTLTexture> output = nil;
        if (reuse) {
            id<MTLTexture> old = (__bridge id<MTLTexture>)reuse;
            if (old.width == (NSUInteger)spec.width && old.height == (NSUInteger)spec.height && old.pixelFormat == MTLPixelFormatRGBA8Unorm) output = old;
        }
        if (!output) output = [device newTextureWithDescriptor:outDesc];
        if (!output) return nullptr;
        const bool glowing = spec.sprites && spec.spriteCount > 0 && P.sprite;
        const bool resolve = factor > 1 || glowing;
        id<MTLTexture> target = output;
        if (resolve && P.big && P.big.width == bw && P.big.height == bh) {
            target = P.big;
        } else if (resolve) {
            MTLTextureDescriptor* bigDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                                              width:bw
                                                                                             height:bh
                                                                                          mipmapped:NO];
            bigDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageRenderTarget;
            bigDesc.storageMode = MTLStorageModePrivate;
            target = [device newTextureWithDescriptor:bigDesc];
            if (!target) return nullptr;
            P.big = target;
        }
        if (resolve) {
            P.bigUsed = _retainFrame;
            P.bigLarge = large;
        }
        id<MTLTexture> glow = nil;
        if (glowing) {
            if (P.glow && P.glow.width == bw && P.glow.height == bh) {
                glow = P.glow;
            } else {
                MTLTextureDescriptor* glowDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA16Float
                                                                                                   width:bw
                                                                                                  height:bh
                                                                                               mipmapped:NO];
                glowDesc.usage = MTLTextureUsageShaderRead | MTLTextureUsageRenderTarget;
                glowDesc.storageMode = MTLStorageModePrivate;
                glow = [device newTextureWithDescriptor:glowDesc];
                if (!glow) return nullptr;
                P.glow = glow;
            }
            P.glowUsed = _retainFrame;
            P.glowLarge = large;
        }
        MTLTextureDescriptor* depthDesc = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatDepth32Float
                                                                                            width:bw
                                                                                           height:bh
                                                                                        mipmapped:NO];
        depthDesc.usage = MTLTextureUsageRenderTarget | MTLTextureUsageShaderRead;
        depthDesc.storageMode = MTLStorageModePrivate;
        id<MTLTexture> depth = (P.depth && P.depth.width == bw && P.depth.height == bh) ? P.depth : [device newTextureWithDescriptor:depthDesc];
        if (!depth) return nullptr;
        P.depth = depth;
        P.depthUsed = _retainFrame;
        P.depthLarge = large;

        MeshUniformsCPU u;
        std::memset(&u, 0, sizeof u);
        std::memcpy(u.view, spec.view, sizeof u.view);
        std::memcpy(u.projection, spec.projection, sizeof u.projection);
        std::memcpy(u.surfaceColor, spec.surfaceColor, sizeof u.surfaceColor);
        std::memcpy(u.selectedColor, spec.selectedColor, sizeof u.selectedColor);
        std::memcpy(u.lineColor, spec.lineColor, sizeof u.lineColor);
        u.viewport[0] = static_cast<float>(bw);
        u.viewport[1] = static_cast<float>(bh);
        u.lineHalfWidth = std::max(0.25f, spec.lineWidth) * 0.5f * static_cast<float>(factor);
        u.selectedFaceMix = spec.selectedFaceMix;
        u.lineDepthBias = spec.lineDepthBias;
        u.hoverFaceMix = spec.hoverFaceMix;
        u.ortho = spec.ortho ? 1.0f : 0.0f;
        u.shading = spec.shading;
        u.weightStops = MeshWeightRampOf(spec, u.weightRamp);
        FillMeshLightBlock(spec, u.light);
        std::memcpy(u.inks, spec.inks, sizeof u.inks);
        std::memcpy(u.inks[0], spec.lineColor, sizeof u.inks[0]);
        std::memcpy(u.inks[1], spec.selectedColor, sizeof u.inks[1]);
        for (int i = 0; i < kMeshInkCount; ++i) {
            const float w = i < 2 ? spec.lineWidth : spec.inkWidths[i];
            u.inkHalfWidths[i] = std::max(0.25f, w) * 0.5f * static_cast<float>(factor);
        }

        id<MTLCommandBuffer> cmd = [queue commandBuffer];
        MTLRenderPassDescriptor* pass = [MTLRenderPassDescriptor renderPassDescriptor];
        pass.colorAttachments[0].texture = target;
        pass.colorAttachments[0].loadAction = MTLLoadActionClear;
        pass.colorAttachments[0].storeAction = MTLStoreActionStore;
        const float ba = spec.background[3];
        pass.colorAttachments[0].clearColor = MTLClearColorMake(spec.background[0] * ba, spec.background[1] * ba, spec.background[2] * ba, ba);
        pass.depthAttachment.texture = depth;
        pass.depthAttachment.loadAction = MTLLoadActionClear;
        const bool joins = spec.drawLines && !list.joins.empty();
        pass.depthAttachment.storeAction = joins || glowing ? MTLStoreActionStore : MTLStoreActionDontCare;
        pass.depthAttachment.clearDepth = 1.0;

        id<MTLRenderCommandEncoder> enc = [cmd renderCommandEncoderWithDescriptor:pass];
        MTLViewport vp = {0, 0, static_cast<double>(bw), static_cast<double>(bh), 0, 1};
        [enc setViewport:vp];
        // The sky behind it all.
        if (spec.light.sky && P.sky) {
            [enc setRenderPipelineState:P.sky];
            [enc setDepthStencilState:P.groundDepth];
            [enc setCullMode:MTLCullModeNone];
            [enc setFragmentBytes:&u length:sizeof u atIndex:1];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        }
        // The ground first, untested, so the surfaces cover it.
        if (spec.drawLines && !list.ground.empty()) {
            id<MTLBuffer> gb = [device newBufferWithBytes:list.ground.data() length:list.ground.size() * sizeof(float)
                                                  options:MTLResourceStorageModeShared];
            [enc setRenderPipelineState:P.line];
            [enc setDepthStencilState:P.groundDepth];
            [enc setCullMode:MTLCullModeNone];
            [enc setVertexBuffer:gb offset:0 atIndex:0];
            [enc setVertexBytes:&u length:sizeof u atIndex:1];
            [enc setFragmentBytes:&u length:sizeof u atIndex:1];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:list.ground.size() / 8];
        }
        // One source's triangles by its slots (MeshView.h): opaque and
        // alphaTest, then alphaBlend, then additive, each range with its
        // slot's picture, mode, sides and light. Its corners, UVs and
        // instances are bound; a slot with no picture falls back to
        // `fallback` for slot 0.
        // `prepass`: x-ray's depth pre-pass, the opaque and alphaTest ranges'
        // depth only. `painted`: the corners' colours are bound at 4 (else
        // the corners are, for a buffer to read and drop).
        const auto drawSlots = [&](id<MTLBuffer> ib, size_t indexCount, const std::vector<MeshDrawRange>& given, const MeshSlotSpec* slots,
                                   int slotCount, void* fallback, bool uvsOk, bool painted, bool instanced, NSUInteger instanceCount, bool prepass) {
            std::vector<MeshDrawRange> ranges = given;
            if (ranges.empty()) ranges.push_back({0, static_cast<uint32_t>(indexCount), 0});
            for (int phase = 0; phase < (prepass ? 1 : 3); ++phase) {
                for (const MeshDrawRange& r : ranges) {
                    const int si = r.slot < static_cast<uint32_t>(slotCount) ? static_cast<int>(r.slot) : 0;
                    const MeshSlotSpec& slot = slots[si];
                    const int want = slot.mode == MeshSlotMode::Additive ? 2 : slot.mode == MeshSlotMode::AlphaBlend ? 1 : 0;
                    if (want != phase || r.count == 0 || static_cast<size_t>(r.first) + r.count > indexCount) continue;
                    if (prepass) {
                        [enc setRenderPipelineState:instanced ? P.surfaceInstPrepass : P.surfacePrepass];
                        [enc setDepthStencilState:P.surfaceDepth];
                        [enc setCullMode:slot.twoSided ? MTLCullModeNone : MTLCullModeBack];
                        [enc drawIndexedPrimitives:MTLPrimitiveTypeTriangle indexCount:r.count indexType:MTLIndexTypeUInt32 indexBuffer:ib
                                 indexBufferOffset:static_cast<NSUInteger>(r.first) * sizeof(uint32_t) instanceCount:instanceCount];
                        continue;
                    }
                    void* picture = !uvsOk ? nullptr : slot.albedo ? slot.albedo : si == 0 ? fallback : nullptr;
                    void* glowMap = uvsOk ? slot.glowMap : nullptr;
                    const bool bare = glowMap && !picture;   // only a glow picture
                    if (bare) picture = glowMap;
                    const bool blended = phase > 0;
                    id<MTLRenderPipelineState> state = instanced
                        ? (picture ? (blended ? P.surfaceTexturedInstBlend : P.surfaceTexturedInst) : (blended ? P.surfaceInstBlend : P.surfaceInst))
                        : (picture ? (blended ? P.surfaceTexturedBlend : P.surfaceTextured) : (blended ? P.surfaceBlend : P.surface));
                    [enc setRenderPipelineState:state];
                    if (picture) {
                        [enc setFragmentTexture:(__bridge id<MTLTexture>)picture atIndex:0];
                        [enc setFragmentTexture:(__bridge id<MTLTexture>)(glowMap ? glowMap : picture) atIndex:1];
                        [enc setFragmentSamplerState:SamplerFor(P, spec) atIndex:0];
                    }
                    // X-ray, and every blended slot: tested, never written.
                    [enc setDepthStencilState:(spec.xray || blended) ? P.overlayDepth : P.surfaceDepth];
                    [enc setCullMode:slot.twoSided ? MTLCullModeNone : MTLCullModeBack];
                    SlotUniformsCPU su;
                    std::memset(&su, 0, sizeof su);
                    std::memcpy(su.color, slot.color, sizeof su.color);
                    su.cutoff = slot.cutoff;
                    su.mode = static_cast<uint32_t>(slot.mode);
                    su.unlit = slot.unlit ? 1u : 0u;
                    su.ownColor = slot.ownColor ? 1u : 0u;
                    std::memcpy(su.glow, slot.glow, sizeof slot.glow);
                    const bool glows = slot.glow[0] > 0 || slot.glow[1] > 0 || slot.glow[2] > 0;
                    su.painted = painted ? 1u : 0u;
                    su.coloured = slot.coloured ? 1u : 0u;
                    su.glow[3] = bare ? 3.0f : !glows ? 0.0f : glowMap ? 2.0f : 1.0f;
                    [enc setFragmentBytes:&su length:sizeof su atIndex:3];
                    [enc drawIndexedPrimitives:MTLPrimitiveTypeTriangle indexCount:r.count indexType:MTLIndexTypeUInt32 indexBuffer:ib
                             indexBufferOffset:static_cast<NSUInteger>(r.first) * sizeof(uint32_t) instanceCount:instanceCount];
                }
            }
        };
        const bool drawsColors = spec.vertexColors && spec.shading != kMeshShadingWeights;
        // Every surface, the kept ones then the list's; `prepass`: depth only.
        const auto drawSurfaces = [&](bool prepass) {
        // The kept surfaces at their instances, every instance of the pass in
        // one buffer, each draw at its offset.
        if (drawCount > 0) {
            size_t floats = 0;
            for (size_t i = 0; i < drawCount; ++i)
                if (draws[i].surface && draws[i].instances && draws[i].instanceCount > 0) floats += size_t(draws[i].instanceCount) * kMeshInstanceFloats;
            id<MTLBuffer> instances = nil;
            if (floats > 0) {
                instances = [device newBufferWithLength:floats * sizeof(float) options:MTLResourceStorageModeShared];
            }
            float* dst = instances ? static_cast<float*>(instances.contents) : nullptr;
            size_t at = 0;
            static const float kIdentity[kMeshInstanceFloats] = {1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0};
            [enc setDepthStencilState:spec.xray ? P.overlayDepth : P.surfaceDepth];
            [enc setCullMode:MTLCullModeBack];
            [enc setFrontFacingWinding:MTLWindingCounterClockwise];
            [enc setVertexBytes:&u length:sizeof u atIndex:1];
            [enc setFragmentBytes:&u length:sizeof u atIndex:1];
            for (size_t i = 0; i < drawCount; ++i) {
                const MeshSurfaceDraw& d = draws[i];
                const auto* s = static_cast<const MetalMeshSurface*>(d.surface);
                if (!s || s->indexCount == 0) continue;
                NSUInteger count = 1;
                if (d.instances) {
                    if (d.instanceCount == 0 || !dst) continue;
                    count = d.instanceCount;
                    std::memcpy(dst + at, d.instances, size_t(count) * kMeshInstanceFloats * sizeof(float));
                    [enc setVertexBuffer:instances offset:at * sizeof(float) atIndex:3];
                    at += size_t(count) * kMeshInstanceFloats;
                } else {
                    [enc setVertexBytes:kIdentity length:sizeof kIdentity atIndex:3];
                }
                // Its slots, else one plain slot with its picture.
                MeshSlotSpec plain;
                plain.albedo = d.albedo;
                const bool own = d.slots && d.slotCount > 0;
                if (s->uvs) [enc setVertexBuffer:s->uvs offset:0 atIndex:2];
                [enc setVertexBuffer:s->corners offset:0 atIndex:0];
                const bool painted = s->colors && drawsColors;
                [enc setVertexBuffer:painted ? s->colors : s->corners offset:0 atIndex:4];
                drawSlots(s->triangles, s->indexCount, s->ranges, own ? d.slots : &plain, own ? std::min(d.slotCount, kMeshMaxSlots) : 1, d.albedo,
                          s->uvs != nil, painted, true, count, prepass);
            }
        }
        // Index and vertex data go up as fresh shared buffers: a preview
        // re-renders only when its mesh or view changes.
        if (!list.triangles.empty() && !list.surface.empty()) {
            id<MTLBuffer> vb = [device newBufferWithBytes:list.surface.data() length:list.surface.size() * sizeof(float)
                                                  options:MTLResourceStorageModeShared];
            id<MTLBuffer> ib = [device newBufferWithBytes:list.triangles.data() length:list.triangles.size() * sizeof(uint32_t)
                                                  options:MTLResourceStorageModeShared];
            // The slots (MeshView.h): none set is one plain slot, `albedo` its picture.
            MeshSlotSpec plain;
            plain.albedo = spec.albedo;
            const int slotCount = spec.slotCount > 0 ? std::min(spec.slotCount, kMeshMaxSlots) : 1;
            const MeshSlotSpec* slots = spec.slotCount > 0 ? spec.slots : &plain;
            // Textured only when every corner has its UV.
            const bool uvsOk = list.uvs.size() == list.surface.size() / 4;
            bool anyTextured = false;
            for (int i = 0; i < slotCount; ++i) anyTextured = anyTextured || (uvsOk && (slots[i].albedo || slots[i].glowMap || (i == 0 && spec.albedo)));
            if (anyTextured) {
                id<MTLBuffer> ub = [device newBufferWithBytes:list.uvs.data() length:list.uvs.size() * sizeof(float)
                                                      options:MTLResourceStorageModeShared];
                [enc setVertexBuffer:ub offset:0 atIndex:2];
                [enc setFragmentSamplerState:SamplerFor(P, spec) atIndex:0];
            }
            [enc setFrontFacingWinding:MTLWindingCounterClockwise];
            [enc setVertexBuffer:vb offset:0 atIndex:0];
            const bool painted = drawsColors && list.colors.size() == list.surface.size() / 2;
            id<MTLBuffer> cb = painted ? [device newBufferWithBytes:list.colors.data() length:list.colors.size() * sizeof(float)
                                                            options:MTLResourceStorageModeShared] : vb;
            [enc setVertexBuffer:cb offset:0 atIndex:4];
            [enc setVertexBytes:&u length:sizeof u atIndex:1];
            [enc setFragmentBytes:&u length:sizeof u atIndex:1];
            drawSlots(ib, list.triangles.size(), list.ranges, slots, slotCount, spec.albedo, uvsOk, painted, false, 1, prepass);
        }
        };
        // X-ray: the surfaces' depth first, so each pixel shows the body's
        // nearest layer (tested, not written, as before), then the far plane
        // again, so every line and join still shows, the hidden ones too.
        if (spec.xray) drawSurfaces(true);
        drawSurfaces(false);
        if (spec.xray) {
            [enc setRenderPipelineState:P.depthFar];
            [enc setDepthStencilState:P.farDepth];
            [enc setCullMode:MTLCullModeNone];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
        }
        [enc setCullMode:MTLCullModeNone];
        if (spec.drawLines && !list.lines.empty()) {
            id<MTLBuffer> lb = [device newBufferWithBytes:list.lines.data() length:list.lines.size() * sizeof(float)
                                                  options:MTLResourceStorageModeShared];
            [enc setRenderPipelineState:P.line];
            [enc setDepthStencilState:P.overlayDepth];
            [enc setVertexBuffer:lb offset:0 atIndex:0];
            [enc setVertexBytes:&u length:sizeof u atIndex:1];
            [enc setFragmentBytes:&u length:sizeof u atIndex:1];
            [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:list.lines.size() / 8];
        }
        [enc endEncoding];
        // The joins, in a second pass over the same colour: each reads the
        // surface depth at its centre (meshJoinVertex), with no depth test.
        if (joins) {
            MTLRenderPassDescriptor* jp = [MTLRenderPassDescriptor renderPassDescriptor];
            jp.colorAttachments[0].texture = target;
            jp.colorAttachments[0].loadAction = MTLLoadActionLoad;
            jp.colorAttachments[0].storeAction = MTLStoreActionStore;
            id<MTLRenderCommandEncoder> je = [cmd renderCommandEncoderWithDescriptor:jp];
            [je setViewport:vp];
            id<MTLBuffer> jb = [device newBufferWithBytes:list.joins.data() length:list.joins.size() * sizeof(float)
                                                  options:MTLResourceStorageModeShared];
            [je setRenderPipelineState:P.join];
            [je setCullMode:MTLCullModeNone];
            [je setVertexBuffer:jb offset:0 atIndex:0];
            [je setVertexBytes:&u length:sizeof u atIndex:1];
            [je setVertexTexture:depth atIndex:0];
            [je setFragmentBytes:&u length:sizeof u atIndex:1];
            [je drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:list.joins.size() / 4];
            [je endEncoding];
        }
        // The glow sprites into their own target, tested against the
        // surfaces' depth, writing none; the resolve lays them over.
        if (glowing) {
            MTLRenderPassDescriptor* gp = [MTLRenderPassDescriptor renderPassDescriptor];
            gp.colorAttachments[0].texture = glow;
            gp.colorAttachments[0].loadAction = MTLLoadActionClear;
            gp.colorAttachments[0].storeAction = MTLStoreActionStore;
            gp.colorAttachments[0].clearColor = MTLClearColorMake(0, 0, 0, 0);
            gp.depthAttachment.texture = depth;
            gp.depthAttachment.loadAction = MTLLoadActionLoad;
            gp.depthAttachment.storeAction = MTLStoreActionDontCare;
            id<MTLRenderCommandEncoder> ge = [cmd renderCommandEncoderWithDescriptor:gp];
            [ge setViewport:vp];
            id<MTLBuffer> sb = [device newBufferWithBytes:spec.sprites length:size_t(spec.spriteCount) * sizeof(MeshSprite)
                                                  options:MTLResourceStorageModeShared];
            if (!P.spriteNoise) {
                const std::vector<uint8_t> noise = MeshSpriteNoise();
                MTLTextureDescriptor* td = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                                              width:kMeshSpriteNoiseSize height:kMeshSpriteNoiseSize mipmapped:NO];
                td.usage = MTLTextureUsageShaderRead;
                P.spriteNoise = [device newTextureWithDescriptor:td];
                [P.spriteNoise replaceRegion:MTLRegionMake2D(0, 0, kMeshSpriteNoiseSize, kMeshSpriteNoiseSize) mipmapLevel:0
                                   withBytes:noise.data() bytesPerRow:kMeshSpriteNoiseSize * 4];
                MTLTextureDescriptor* wd = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm width:1 height:1 mipmapped:NO];
                wd.usage = MTLTextureUsageShaderRead;
                P.spriteWhite = [device newTextureWithDescriptor:wd];
                const uint8_t white[4] = {255, 255, 255, 255};
                [P.spriteWhite replaceRegion:MTLRegionMake2D(0, 0, 1, 1) mipmapLevel:0 withBytes:white bytesPerRow:4];
                MTLSamplerDescriptor* smp = [[MTLSamplerDescriptor alloc] init];
                smp.minFilter = MTLSamplerMinMagFilterLinear;
                smp.magFilter = MTLSamplerMinMagFilterLinear;
                smp.sAddressMode = MTLSamplerAddressModeRepeat;
                smp.tAddressMode = MTLSamplerAddressModeRepeat;
                P.spriteWrap = [device newSamplerStateWithDescriptor:smp];
                smp.sAddressMode = MTLSamplerAddressModeClampToEdge;
                smp.tAddressMode = MTLSamplerAddressModeClampToEdge;
                P.spriteClamp = [device newSamplerStateWithDescriptor:smp];
            }
            bool flames = false;
            for (uint32_t i = 0; i < spec.spriteCount && !flames; ++i) flames = int(spec.sprites[i].texture) == kMeshSpriteFlame;
            if (flames && !P.spriteFlame) {
                const std::vector<uint8_t> sheet = MeshSpriteFlame();
                MTLTextureDescriptor* fd = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
                                                                                              width:kMeshSpriteFlameWidth height:kMeshSpriteFlameHeight mipmapped:NO];
                fd.usage = MTLTextureUsageShaderRead;
                P.spriteFlame = [device newTextureWithDescriptor:fd];
                [P.spriteFlame replaceRegion:MTLRegionMake2D(0, 0, kMeshSpriteFlameWidth, kMeshSpriteFlameHeight) mipmapLevel:0
                                   withBytes:sheet.data() bytesPerRow:kMeshSpriteFlameWidth * 4];
            }
            // Each picture slot's frames (0 the noise, 1 to 8 the pass's
            // pictures, kMeshSpriteFlame the flame sheet).
            MeshSpriteSheet sheets[kMeshSpriteFlame + 1];
            for (int k = 0; k < kMeshMaxSpriteTextures; ++k) sheets[k + 1] = spec.spriteSheets[k];
            sheets[kMeshSpriteFlame] = {float(kMeshSpriteFlameColumns), float(kMeshSpriteFlameRows), float(kMeshSpriteFlameFrames), 0};
            [ge setRenderPipelineState:P.sprite];
            [ge setDepthStencilState:P.overlayDepth];
            [ge setCullMode:MTLCullModeNone];
            [ge setVertexBuffer:sb offset:0 atIndex:0];
            [ge setVertexBytes:&u length:sizeof u atIndex:1];
            [ge setFragmentTexture:P.spriteNoise atIndex:0];
            for (int k = 0; k < kMeshMaxSpriteTextures; ++k)
                [ge setFragmentTexture:spec.spriteTextures[k] ? (__bridge id<MTLTexture>)spec.spriteTextures[k] : P.spriteWhite atIndex:NSUInteger(k + 1)];
            [ge setFragmentTexture:flames ? P.spriteFlame : P.spriteWhite atIndex:NSUInteger(kMeshSpriteFlame)];
            [ge setFragmentBytes:sheets length:sizeof sheets atIndex:0];
            [ge setFragmentSamplerState:P.spriteWrap atIndex:0];
            [ge setFragmentSamplerState:P.spriteClamp atIndex:1];
            [ge drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:6 instanceCount:spec.spriteCount];
            [ge endEncoding];
        }

        if (resolve) {
            MTLRenderPassDescriptor* rp = [MTLRenderPassDescriptor renderPassDescriptor];
            rp.colorAttachments[0].texture = output;
            rp.colorAttachments[0].loadAction = MTLLoadActionDontCare;
            rp.colorAttachments[0].storeAction = MTLStoreActionStore;
            id<MTLRenderCommandEncoder> r = [cmd renderCommandEncoderWithDescriptor:rp];
            [r setRenderPipelineState:P.resolve];
            [r setFragmentTexture:target atIndex:0];
            [r setFragmentTexture:(glowing ? glow : target) atIndex:1];
            const uint32_t rp2[2] = {static_cast<uint32_t>(factor), glowing ? 1u : 0u};
            [r setFragmentBytes:rp2 length:sizeof rp2 atIndex:0];
            [r drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:3];
            [r endEncoding];
        }
        // Same queue as the frame and every compute op: anything that reads
        // the texture later is ordered after this.
        [cmd commit];
        // A large pass moves the one trim on (ServiceDeadline): no frame may
        // run after it, since an idle session renders none, and one 4096 x
        // 4096 render at supersample 2 kept 512 MiB until a pass of another
        // size (#1279). The command buffer retains what it uses until its work
        // is done, so the trim may free them before the GPU has finished.
        if (large) P.largeTrimAt = std::chrono::steady_clock::now() + kMeshTargetLargeHold;
        if (reuse && (__bridge id<MTLTexture>)reuse == output) return reuse;
        return (__bridge_retained void*)output;
    }
}

} // namespace magerie
