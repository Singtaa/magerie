// The mesh view pass's HLSL (D2DRenderer+Mesh.cpp, the D3D11 twin of
// platform/apple/shared/MetalRenderer+Mesh.mm): one source string, compiled
// stage by stage on the first mesh pass. Split out of D2DRenderer+Mesh.cpp at
// its size cap (#1279).
#include "platform/windows/D2DRenderer.h"
#include "platform/windows/D2DRendererInternal.h"

namespace magerie {

// The HLSL twin of kMeshMSL, entry for entry: meshSurfaceVertex ->
// meshSurfaceVS, meshSurfaceFragment -> meshSurfacePS, meshSurfaceTexVertex ->
// meshSurfaceTexVS, and the same for the line, join and resolve stages. Matrices are column-major in the cbuffer
// (D3DCompile's default packing) and applied as mul(M, v), Metal's M * v.
const char* const kMeshViewHLSL = R"hlsl(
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
    float4 inks[12];         // straight alpha; 0 and 1 are lineColor and selectedColor
    float4 inkHalfWidths[3]; // target pixels, ink i at [i / 4][i % 4]
    int    shading;          // MeshShading
    int    weightStops;      // Weights: weightRamp's stops in use
    int    shadingPad1;
    int    shadingPad2;
    float4 weightRamp[8];    // Weights: rgb, then the weight the stop sits at (MeshView.h)
    // MeshLightBlock (MeshView.h), in view space; sunDirection.w 1: on. sunColor.w 1: lightFirst. skyBelow.w 1: the sky pass.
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

cbuffer MeshCB : register(b0) {
    MeshUniforms u;
};

uint meshInk(float v) { return min(uint(v + 0.5), 11u); }
float meshInkHalfWidth(uint ink) { return u.inkHalfWidths[ink / 4][ink % 4]; }

struct SurfaceIn {
    float3 position : POSITION;
    float3 normal   : NORMAL;
    float  selected : TEXCOORD0;
    float  weight   : TEXCOORD2;  // the corner's eighth float: the Weights view's
    float4 color    : COLOR0;     // the painted colour, read when the slot is `painted`
};

struct SurfaceOut {
    float4 position : SV_Position;
    float3 normal   : NORMAL;
    float  selected : TEXCOORD0;
    float3 viewPos  : TEXCOORD2;
    float  weight   : TEXCOORD3;
    float4 color    : COLOR0;
};

SurfaceOut meshSurfaceVS(SurfaceIn c) {
    float4 viewPos = mul(u.view, float4(c.position, 1.0));
    SurfaceOut o;
    o.position = mul(u.projection, viewPos);
    o.viewPos = viewPos.xyz;
    o.normal = mul(u.view, float4(c.normal, 0.0)).xyz;
    o.selected = c.selected;
    o.weight = c.weight;
    o.color = c.color;
    return o;
}

// A weight through the Weights ramp (Metal's meshWeightColor).
float3 meshWeightColor(float w) {
    float3 rgb = u.weightRamp[0].rgb;
    [loop] for (int i = 1; i < u.weightStops; ++i) {
        const float4 a = u.weightRamp[i - 1], b = u.weightRamp[i];
        if (w >= a.a) rgb = lerp(a.rgb, b.rgb, clamp((w - a.a) / max(b.a - a.a, 1e-5), 0.0, 1.0));
    }
    return rgb;
}

// The selected or hovered face's tint over a colour.
float3 meshTint(float3 rgb, float selected) {
    uint ink = meshInk(selected);
    if (ink == 1u) rgb = lerp(rgb, u.selectedColor.rgb, u.selectedFaceMix);
    else if (ink == 2u) rgb = lerp(rgb, u.inks[2].rgb, u.hoverFaceMix);
    return rgb;
}

// The point and spot lights at view-space p (Metal's meshPointLights).
float3 meshPointLights(float3 n, float3 p) {
    float3 sum = float3(0.0, 0.0, 0.0);
    const int count = min(int(u.lightInfo.x + 0.5), 8);
    for (int i = 0; i < count; ++i) {
        float3 d = u.lightPosition[i].xyz - p;
        float d2 = max(dot(d, d), 1e-6);
        float reach = max(u.lightPosition[i].w, 1e-3);
        float x = d2 / (reach * reach);
        float win = saturate(1.0 - x * x);
        float3 l = d * rsqrt(d2);
        float k = win * win / (1.0 + d2) * max(dot(n, l), 0.0);
        if (u.lightSpot[i].w > -1.5) k *= smoothstep(u.lightSpot[i].w, u.lightColor[i].w, dot(-l, u.lightSpot[i].xyz));
        sum += u.lightColor[i].rgb * k;
    }
    return sum;
}

float3 meshShadeBase(float3 base, float3 n, float3 p, float selected) {
    float3 lights = meshPointLights(n, p);
    if (u.sunDirection.w > 0.5) {
        // The scene's light: the sky's and the ground's by how far n faces up, and the sun.
        float3 ambient = lerp(u.groundLight.rgb, u.skyLight.rgb, dot(n, u.up.xyz) * 0.5 + 0.5);
        float3 k = ambient + u.sunColor.rgb * max(dot(n, u.sunDirection.xyz), 0.0) + lights;
        // sunColor.w: the light clamped before the albedo takes it (lightFirst).
        if (u.sunColor.w > 0.5) return meshTint(base * saturate(k), selected);
        return meshTint(min(base * k, float3(1.0, 1.0, 1.0)), selected);
    }
    const float3 L = normalize(float3(-0.45, 0.6, 0.66));
    float rim = 1.0 - clamp(n.z, 0.0, 1.0);
    float3 k = 0.38 + 0.62 * max(dot(n, L), 0.0) + 0.10 * rim * rim + lights;
    return meshTint(min(base * k, float3(1.0, 1.0, 1.0)), selected);
}

// A glow sprite (MeshView.h, MeshSprite; Metal's meshSpriteVertex /
// meshSpriteFragment): six corners an instance, the sprite's 24 floats as
// six per-instance float4s, drawn into the glow target (16F), round or
// long along its stretch, its picture (t4 the built-in noise, its whole
// tile from the sprite's window on, t5 to t12 the pass's sprite textures,
// t13 the built-in flame sheet) turned by its angle; a sheet (SheetCB, b3:
// each slot's columns, rows, frames) shows the frame for the sprite's age.
struct SpriteIn {
    float4 a : SPRITE0;   // center xyz, size
    float4 b : SPRITE1;   // core
    float4 c : SPRITE2;   // edge
    float4 d : SPRITE3;   // coreRadius, additive, hardness, texture
    float4 e : SPRITE4;   // stretch xyz, erosion
    float4 f : SPRITE5;   // window xy, angle, age
};

struct SpriteOut {
    float4 position                : SV_Position;
    float2 corner                  : TEXCOORD0;
    float2 picture                 : TEXCOORD1;
    nointerpolation float4 core    : TEXCOORD2;
    nointerpolation float4 edge    : TEXCOORD3;
    nointerpolation float4 look    : TEXCOORD4;   // coreRadius, additive, hardness, texture
    nointerpolation float4 wear    : TEXCOORD5;   // erosion, window xy, age
};

Texture2D<float4> spriteNoise : register(t4);
Texture2D<float4> spriteP1 : register(t5);
Texture2D<float4> spriteP2 : register(t6);
Texture2D<float4> spriteP3 : register(t7);
Texture2D<float4> spriteP4 : register(t8);
Texture2D<float4> spriteP5 : register(t9);
Texture2D<float4> spriteP6 : register(t10);
Texture2D<float4> spriteP7 : register(t11);
Texture2D<float4> spriteP8 : register(t12);
Texture2D<float4> spriteFlame : register(t13);
SamplerState spriteWrap : register(s1);
SamplerState spriteClamp : register(s2);

SpriteOut meshSpriteVS(SpriteIn s, uint vid : SV_VertexID) {
    float2 c = float2((vid == 1u || vid == 2u || vid == 4u) ? 1.0 : -1.0, (vid == 2u || vid == 4u || vid == 5u) ? 1.0 : -1.0);
    float4 vc = mul(u.view, float4(s.a.xyz, 1.0));
    float2 streak = mul(u.view, float4(s.e.xyz, 0.0)).xy;
    float len = length(streak);
    float2 along = len > 1e-6 ? streak / len : float2(1.0, 0.0);
    float2 across = float2(-along.y, along.x);
    float halfSize = s.a.w * 0.5;
    vc.xy += along * (c.x * (halfSize + 0.5 * len)) + across * (c.y * halfSize);
    SpriteOut o;
    o.position = mul(u.projection, vc);
    o.corner = c;
    float ca = cos(s.f.z), sa = sin(s.f.z);
    o.picture = float2(ca * c.x + sa * c.y, -sa * c.x + ca * c.y);
    o.core = s.b;
    o.edge = s.c;
    o.look = s.d;
    o.wear = float4(s.e.w, s.f.x, s.f.y, s.f.w);
    return o;
}

cbuffer SheetCB : register(b3) {
    float4 sheets[10];   // by slot: 0 the noise, 1 to 8 the pictures, 9 the flame
};

// A sprite texture's texel by its slot (1 to 8, 9 the flame; Metal's spritePicture).
float4 spritePicture(int k, float2 uv) {
    switch (k) {
        case 9: return spriteFlame.Sample(spriteClamp, uv);
        case 1: return spriteP1.Sample(spriteClamp, uv);
        case 2: return spriteP2.Sample(spriteClamp, uv);
        case 3: return spriteP3.Sample(spriteClamp, uv);
        case 4: return spriteP4.Sample(spriteClamp, uv);
        case 5: return spriteP5.Sample(spriteClamp, uv);
        case 6: return spriteP6.Sample(spriteClamp, uv);
        case 7: return spriteP7.Sample(spriteClamp, uv);
        default: return spriteP8.Sample(spriteClamp, uv);
    }
}

// Where uv falls in frame `frame` of a sheet, a little inside the cell
// (Metal's sheetCell).
float2 sheetCell(float2 uv, float4 sheet, float frame) {
    float columns = max(sheet.x, 1.0), rows = max(sheet.y, 1.0);
    float2 at = float2(fmod(frame, columns), floor(frame / columns));
    return (at + clamp(uv, 0.004, 0.996)) / float2(columns, rows);
}

float4 meshSpritePS(SpriteOut i) : SV_Target {
    float r = length(i.corner);
    float aa = max(fwidth(r), 1e-3);
    if (r >= 1.0) discard;
    float cr = i.look.x, h = i.look.z;
    float t = cr > 0.0 ? smoothstep(max(min(h * cr, cr - aa), 0.0), cr, r) : 1.0;
    float4 c = lerp(i.core, i.edge, t);
    float fall = 1.0 - r * r;
    float full = max(max(i.core.a, i.edge.a), 1e-4);
    float shape = (c.a / full) * lerp(fall * fall, 1.0, h);
    int k = int(round(i.look.w));
    if (k >= 0) {
        float2 uv = float2(0.5 + 0.5 * i.picture.x, 0.5 - 0.5 * i.picture.y);
        float4 texel;
        if (k == 0) texel = spriteNoise.Sample(spriteWrap, i.wear.yz + uv);
        else {
            // A sheet plays once over the sprite's life, each frame fading
            // into the next.
            float4 sheet = sheets[min(k, 9)];
            float last = max(sheet.z, 1.0) - 1.0;
            float at = saturate(i.wear.w) * last;
            float f0 = floor(at);
            texel = spritePicture(k, sheetCell(uv, sheet, f0));
            if (at > f0) texel = lerp(texel, spritePicture(k, sheetCell(uv, sheet, min(f0 + 1.0, last))), at - f0);
        }
        shape *= dot(texel.rgb, float3(0.299, 0.587, 0.114));
    }
    float e = i.wear.x;
    if (e > 0.0) shape *= smoothstep(e, e + min(0.15, e), shape);
    float a = full * shape;
    return float4(c.rgb * a, i.look.y > 0.5 ? 0.0 : a);
}

// The sky behind the scene (MeshSceneLight::sky): one triangle over the
// target, each pixel's colour by its view direction's height (Metal's
// meshSkyVertex / meshSkyFragment).
struct SkyOut {
    float4 position : SV_Position;
    float2 ndc      : TEXCOORD0;
};

SkyOut meshSkyVS(uint vid : SV_VertexID) {
    float2 p = float2(vid == 1u ? 3.0 : -1.0, vid == 2u ? 3.0 : -1.0);
    SkyOut o;
    o.position = float4(p, 1.0, 1.0);
    o.ndc = p;
    return o;
}

float4 meshSkyPS(SkyOut i) : SV_Target {
    float4 nearP = mul(u.inverseViewProjection, float4(i.ndc, 0.0, 1.0));
    float4 farP = mul(u.inverseViewProjection, float4(i.ndc, 1.0, 1.0));
    float3 dir = normalize(farP.xyz / farP.w - nearP.xyz / nearP.w);
    float3 rgb = dir.y >= 0.0 ? lerp(u.skyHorizon.rgb, u.skyZenith.rgb, sqrt(dir.y))
                              : lerp(u.skyHorizon.rgb, u.skyBelow.rgb, sqrt(min(-dir.y * 4.0, 1.0)));
    return float4(rgb, 1.0);
}

// A material slot's draw (MeshView.h, MeshSlotSpec): its own cbuffer (b2),
// so MeshUniforms stays the view's. Metal's SlotUniforms at buffer(3).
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

cbuffer SlotCB : register(b2) {
    SlotUniforms s;
};

// The view's shading (MeshView.h's MeshShading) over the lit colour: Lit
// keeps it; Unlit takes the colour as stored, Value its Rec. 709 luma, both
// with the tints meshShadeBase mixes in (Metal's meshApplyShading).
float3 meshApplyShading(float3 base, float3 lit, float selected) {
    if (u.shading == 0 || u.shading == 4) return lit;
    float3 rgb = u.shading == 2 ? dot(base, float3(0.2126, 0.7152, 0.0722)).xxx : base;
    uint ink = meshInk(selected);
    if (ink == 1u) rgb = lerp(rgb, u.selectedColor.rgb, u.selectedFaceMix);
    else if (ink == 2u) rgb = lerp(rgb, u.inks[2].rgb, u.hoverFaceMix);
    return min(rgb, float3(1.0, 1.0, 1.0));
}

// An encoded colour as light, and back (sRGB).
float3 meshToLinear(float3 c) {
    return c <= 0.04045 ? c / 12.92 : pow(max((c + 0.055) / 1.055, 0.0), 2.4);
}
float3 meshToEncoded(float3 c) {
    c = saturate(c);
    return c <= 0.0031308 ? c * 12.92 : 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}

// The surface with no picture: surfaceColor, a stand-in, while nothing colours
// it; white under a colour (the slot's own, or painted), which is then the
// whole colour.
float3 meshPlain() {
    return (s.ownColor | s.painted | s.coloured) != 0u ? float3(1.0, 1.0, 1.0) : u.surfaceColor.rgb;
}

// base under a painted colour (linear, as glTF's COLOR_0 multiplies it).
float3 meshPainted(float3 base, float3 color) {
    return meshToEncoded(meshToLinear(base) * color);
}

// base and cover (the picture's alpha times the slot's) into the pixel.
float4 meshSlotPixel(float3 base, float3 glow, float cover, float3 n, float3 p, bool front, float selected) {
    if (s.mode == 1u && cover < s.cutoff) discard;
    // A two-sided slot's back face, lit as its front.
    if (!front) n = -n;
    // An unlit slot is its colour as it is under the Lit view; the view's
    // Unlit and Value (meshApplyShading) hold for every slot.
    float3 rgb = (s.unlit != 0u && u.shading == 0) ? meshTint(min(base, float3(1.0, 1.0, 1.0)), selected)
                                                   : meshApplyShading(base, meshShadeBase(base, n, p, selected), selected);
    if (s.glow.w > 0.5 && u.shading == 0) rgb = s.mode == 3u ? min(rgb + glow, float3(1.0, 1.0, 1.0)) : meshToEncoded(meshToLinear(rgb) + glow);
    float a = u.surfaceColor.a * (s.mode >= 2u ? cover : 1.0);
    return float4(rgb * a, s.mode == 3u ? 0.0 : a);
}

)hlsl"
// Two literals joined: MSVC caps one at 16,380 bytes (C2026); keep each piece under it.
R"hlsl(
// The textured surface: the corners' UVs in a second vertex buffer beside
// the corners, the albedo (premultiplied) over surfaceColor. t0 and t1 are
// the resolve's and the joins'; the albedo is t2, its sampler s0.
struct SurfaceTexIn {
    float3 position : POSITION;
    float3 normal   : NORMAL;
    float  selected : TEXCOORD0;
    float2 uv       : TEXCOORD1;
    float4 color    : COLOR0;
};

struct SurfaceTexOut {
    float4 position : SV_Position;
    float3 normal   : NORMAL;
    float  selected : TEXCOORD0;
    float2 uv       : TEXCOORD1;
    float3 viewPos  : TEXCOORD2;
    float4 color    : COLOR0;
};

SurfaceTexOut meshSurfaceTexVS(SurfaceTexIn c) {
    float4 viewPos = mul(u.view, float4(c.position, 1.0));
    SurfaceTexOut o;
    o.position = mul(u.projection, viewPos);
    o.viewPos = viewPos.xyz;
    o.normal = mul(u.view, float4(c.normal, 0.0)).xyz;
    o.selected = c.selected;
    o.uv = float2(c.uv.x, 1.0 - c.uv.y);
    o.color = c.color;
    return o;
}

// The instanced surfaces (core/MeshView.h, MeshSurfaceDraw), Metal's
// meshSurfaceInstVertex and meshSurfaceTexInstVertex: a kept source drawn at
// each instance's model matrix (three columns and a translation, 12 floats
// an instance, per-instance data in slot 2). The normal goes by the matrix's
// cofactor, negated when it mirrors: the inverse transpose up to a scale,
// which the pixel shader's normalize removes. For the identity both are
// exact, so a scene of one gives meshSurfaceVS's pixels.
struct MeshInstance {
    float3 c0 : INSTANCE0;
    float3 c1 : INSTANCE1;
    float3 c2 : INSTANCE2;
    float3 t  : INSTANCE3;
};

struct MeshPlaced {
    float3 position;
    float3 normal;
};

MeshPlaced meshPlace(float3 p, float3 n, MeshInstance m) {
    MeshPlaced o;
    o.position = m.c0 * p.x + m.c1 * p.y + m.c2 * p.z + m.t;
    const float3 k0 = cross(m.c1, m.c2), k1 = cross(m.c2, m.c0), k2 = cross(m.c0, m.c1);
    float3 w = k0 * n.x + k1 * n.y + k2 * n.z;
    if (dot(m.c0, k0) < 0.0) w = -w;
    o.normal = w;
    return o;
}

SurfaceOut meshSurfaceInstVS(SurfaceIn c, MeshInstance m) {
    const MeshPlaced w = meshPlace(c.position, c.normal, m);
    float4 viewPos = mul(u.view, float4(w.position, 1.0));
    SurfaceOut o;
    o.position = mul(u.projection, viewPos);
    o.viewPos = viewPos.xyz;
    o.normal = mul(u.view, float4(w.normal, 0.0)).xyz;
    o.selected = c.selected;
    o.weight = c.weight;
    o.color = c.color;
    return o;
}

SurfaceTexOut meshSurfaceTexInstVS(SurfaceTexIn c, MeshInstance m) {
    const MeshPlaced w = meshPlace(c.position, c.normal, m);
    float4 viewPos = mul(u.view, float4(w.position, 1.0));
    SurfaceTexOut o;
    o.position = mul(u.projection, viewPos);
    o.viewPos = viewPos.xyz;
    o.normal = mul(u.view, float4(w.normal, 0.0)).xyz;
    o.selected = c.selected;
    o.uv = float2(c.uv.x, 1.0 - c.uv.y);
    o.color = c.color;
    return o;
}

Texture2D<float4> albedo : register(t2);
Texture2D<float4> glowMap : register(t14);   // t3 is the resolve's glow target
SamplerState albedoSampler : register(s0);

float4 meshSurfaceTexPS(SurfaceTexOut i, bool front : SV_IsFrontFace) : SV_Target {
    float3 plain = meshPlain();
    float4 t = albedo.Sample(albedoSampler, i.uv);
    if (s.glow.w > 2.5) t = float4(plain, 1.0);
    float3 glow = s.glow.rgb;
    if (s.glow.w > 1.5) {
        float4 g = glowMap.Sample(albedoSampler, i.uv);
        // A file's ignores alpha (glTF); a material's painted one fades with it.
        glow *= meshToLinear(saturate(s.ownColor != 0u ? g.rgb / max(g.a, 1e-4) : g.rgb));
    }
    float3 picture = t.rgb / max(t.a, 1e-4);
    // A file material: the texel's own colour wherever it keeps any (glTF: an
    // opaque one ignores alpha; a cutout or blend takes alpha as the cover).
    float3 base = (s.ownColor != 0u ? (t.a > 0.0 ? picture : plain) : lerp(plain, picture, t.a)) * s.color.rgb;
    float cover = t.a * s.color.a;
    if (s.painted != 0u) {
        base = meshPainted(base, i.color.rgb);
        cover *= i.color.a;
    }
    return meshSlotPixel(base, glow, cover, normalize(i.normal), i.viewPos, front, i.selected);
}

float4 meshSurfacePS(SurfaceOut i, bool front : SV_IsFrontFace) : SV_Target {
    float3 plain = u.shading == 4 ? meshWeightColor(i.weight) : meshPlain();
    float3 base = plain * s.color.rgb;
    float cover = s.color.a;
    if (s.painted != 0u) {
        base = meshPainted(base, i.color.rgb);
        cover *= i.color.a;
    }
    return meshSlotPixel(base, s.glow.rgb, cover, normalize(i.normal), i.viewPos, front, i.selected);
}

// A view-space point moved towards the camera (the origin) by the bias, then
// projected: lines and joins win the depth test against their own faces.
// Orthographic, only the depth moves (x and y would slide on screen).
float4 meshBiasedClip(float3 p) {
    float4 viewPos = mul(u.view, float4(p, 1.0));
    if (u.ortho > 0.5) viewPos.z *= (1.0 - u.lineDepthBias);
    else viewPos.xyz *= (1.0 - u.lineDepthBias);
    return mul(u.projection, viewPos);
}

// One line instance: x0 y0 z0 x1 | y1 z1 ink opacity.
struct LineIn {
    float4 a   : TEXCOORD0;
    float4 b   : TEXCOORD1;
    uint   vid : SV_VertexID;
};

struct LineOut {
    float4 position : SV_Position;
    noperspective float across : TEXCOORD0;   // pixels from the line's centre
    float  selected : TEXCOORD1;              // the ink
    float  opacity  : TEXCOORD2;
};

static const uint kLineEndOf[6] = { 0, 1, 1, 0, 1, 0 };
static const float kLineSideOf[6] = { -1.0, -1.0, 1.0, -1.0, 1.0, 1.0 };

// Six corners per line instance: two triangles over the quad from end 0 to
// end 1, (halfWidth + 1) px either side. Butt ends: the quad stops exactly at
// the two vertices along the line.
LineOut meshLineVS(LineIn l) {
    float4 c0 = meshBiasedClip(l.a.xyz);
    float4 c1 = meshBiasedClip(float3(l.a.w, l.b.x, l.b.y));
    LineOut o;
    o.selected = l.b.z;
    o.opacity = l.b.w;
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
    uint end = kLineEndOf[l.vid];
    float side = kLineSideOf[l.vid];
    float reach = meshInkHalfWidth(meshInk(l.b.z)) + 1.0;
    float2 s = (end == 0 ? s0 : s1) + perp * side * reach;
    float4 c = end == 0 ? c0 : c1;
    float2 ndc = s / u.viewport * 2.0 - 1.0;
    o.position = float4(ndc * c.w, c.z, c.w);
    o.across = side * reach;
    return o;
}

float4 meshOverlayColor(float selected, float coverage) {
    float4 col = u.inks[meshInk(selected)];
    float a = col.a * coverage;
    return float4(col.rgb * a, a);
}

float4 meshLinePS(LineOut i) : SV_Target {
    float coverage = clamp(meshInkHalfWidth(meshInk(i.selected)) + 0.5 - abs(i.across), 0.0, 1.0) * i.opacity;
    if (coverage <= 0.0) discard;
    return meshOverlayColor(i.selected, coverage);
}

// One join instance: x y z ink.
struct JoinIn {
    float4 j   : TEXCOORD0;
    uint   vid : SV_VertexID;
};

struct JoinOut {
    float4 position : SV_Position;
    noperspective float2 offset : TEXCOORD0;   // pixels from the vertex
    float  selected : TEXCOORD1;
};

static const float2 kJoinCorner[6] = {
    float2(-1.0, -1.0), float2(1.0, -1.0), float2(1.0, 1.0),
    float2(-1.0, -1.0), float2(1.0, 1.0), float2(-1.0, 1.0)
};

// The surfaces' depth, read by the joins (bound to the VS after the depth
// target leaves the output merger). t1: the resolve's `big` is t0 in the PS.
Texture2D<float> surfaceDepth : register(t1);

// A square of (halfWidth + 1) px around each line end; its fragments keep a
// disc of its ink's width. A join is seen or hidden whole: its centre is
// tested against the surface's depth (read here, the join's depth test is
// off), so a face that slopes towards the camera never cuts a vertex dot in
// half. Metal's meshJoinVertex.
JoinOut meshJoinVS(JoinIn v) {
    float4 c = meshBiasedClip(v.j.xyz);
    JoinOut o;
    o.selected = v.j.w;
    o.offset = float2(0.0, 0.0);
    if (c.w <= 1e-5) {
        o.position = float4(0.0, 0.0, 2.0, 1.0);
        return o;
    }
    float reach = meshInkHalfWidth(meshInk(v.j.w)) + 1.0;
    float2 corner = kJoinCorner[v.vid];
    // s is y up (row 0 at s.y = viewport.y, see the orientation note above);
    // the texture's row 0 is the top, so the texel is (x, viewport.y - y).
    float2 centre = (c.xy / c.w * 0.5 + 0.5) * u.viewport;
    float2 pixel = float2(centre.x, u.viewport.y - centre.y);
    if (all(pixel >= 0.0) && all(pixel < u.viewport) && c.z / c.w > surfaceDepth.Load(int3(int2(uint2(pixel)), 0))) {
        o.position = float4(0.0, 0.0, 2.0, 1.0);
        return o;
    }
    float2 s = centre + corner * reach;
    float2 ndc = s / u.viewport * 2.0 - 1.0;
    o.position = float4(ndc * c.w, c.z, c.w);
    o.offset = corner * reach;
    return o;
}

float4 meshJoinPS(JoinOut i) : SV_Target {
    float coverage = clamp(meshInkHalfWidth(meshInk(i.selected)) + 0.5 - length(i.offset), 0.0, 1.0);
    if (coverage <= 0.0) discard;
    return meshOverlayColor(i.selected, coverage);
}

// The box filter: one output pixel is the mean of its factor x factor block
// (premultiplied, so a plain mean is right). With glow, each sample first
// takes the glow target over it through the shoulder (Metal's
// meshResolveFragment and meshGlowShoulder).
Texture2D<float4> big : register(t0);
Texture2D<float4> glowTarget : register(t3);

cbuffer ResolveCB : register(b1) {
    uint factor;
    uint useGlow;
    uint resolvePad1;
    uint resolvePad2;
};

static const float kGlowKnee = 0.5;
static const float kGlowBurnFrom = 2.5;
static const float kGlowBurnRate = 1.0;

// Channel by channel, linear to the knee and rolling off to 1: faint glow
// (Metal's meshGlowRoll).
float3 meshGlowRoll(float3 x) {
    float3 over = max(x - kGlowKnee, 0.0);
    return min(x, kGlowKnee) + (1.0 - kGlowKnee) * (1.0 - exp(-over / (1.0 - kGlowKnee)));
}

// Rolls off brightness, keeps hue; past kGlowBurnFrom a stack burns through
// yellow to white (Metal's meshGlowShoulder).
float3 meshGlowShoulder(float3 x) {
    float m = max(x.r, max(x.g, x.b));
    if (m <= kGlowKnee) return x;
    float top = kGlowKnee + (1.0 - kGlowKnee) * (1.0 - exp(-(m - kGlowKnee) / (1.0 - kGlowKnee)));
    float power = 1.0 + kGlowBurnRate * max(m - kGlowBurnFrom, 0.0);
    return top * (1.0 - pow(max(1.0 - x / m, float3(0.0, 0.0, 0.0)), float3(power, power, power)));
}

static const float2 kResolveCorner[3] = { float2(-1.0, -1.0), float2(3.0, -1.0), float2(-1.0, 3.0) };

float4 meshResolveVS(uint vid : SV_VertexID) : SV_Position {
    return float4(kResolveCorner[vid], 0.0, 1.0);
}

// X-ray's depth reset (Metal's meshDepthFarVertex): one triangle at the far
// plane, so the lines and joins after it see the depth the surfaces never wrote.
float4 meshDepthFarVS(uint vid : SV_VertexID) : SV_Position {
    return float4(kResolveCorner[vid], 1.0, 1.0);
}

float4 meshResolvePS(float4 position : SV_Position) : SV_Target {
    uint2 base = uint2(position.xy) * factor;
    float4 sum = float4(0.0, 0.0, 0.0, 0.0);
    [loop] for (uint y = 0; y < factor; y++) {
        [loop] for (uint x = 0; x < factor; x++) {
            int3 at = int3(int2(base + uint2(x, y)), 0);
            float4 s = big.Load(at);
            if (useGlow != 0u) {
                float4 g = glowTarget.Load(at);
                float3 under = s.rgb * (1.0 - g.a);
                float3 c = under + g.rgb;
                float w = saturate(max(g.r, max(g.g, g.b)) * 8.0);
                // Hue kept where the glow itself is over-bright; faint glow
                // rolls off channel by channel and only adds.
                float hot = smoothstep(1.0, 2.0, max(g.r, max(g.g, g.b)));
                float3 lit = lerp(max(meshGlowRoll(c), min(under, float3(1.0, 1.0, 1.0))), meshGlowShoulder(c), hot);
                s = float4(lerp(min(c, float3(1.0, 1.0, 1.0)), lit, w), s.a * (1.0 - g.a) + g.a);
            }
            sum += s;
        }
    }
    return sum / float(factor * factor);
}
)hlsl";

}  // namespace magerie
