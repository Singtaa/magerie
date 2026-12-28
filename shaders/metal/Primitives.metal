#include <metal_stdlib>
using namespace metal;

// Vertex Structures

struct VertexIn {
    float2 position [[attribute(0)]];
    float4 color [[attribute(1)]];
};

struct VertexOut {
    float4 position [[position]];
    float4 color;
};

struct Uniforms {
    float2 viewportSize;
};

// Vertex Shader

vertex VertexOut vertexShader(VertexIn in [[stage_in]],
                              constant Uniforms& uniforms [[buffer(1)]]) {
    VertexOut out;

    // Convert pixel coordinates to normalized device coordinates
    // Input: (0, 0) is top-left, (width, height) is bottom-right
    // Output: (-1, -1) is bottom-left, (1, 1) is top-right
    float2 pixelPos = in.position;
    float2 clipPos = (pixelPos / uniforms.viewportSize) * 2.0 - 1.0;

    // Flip Y to match screen coordinates (top = 0)
    clipPos.y = -clipPos.y;

    out.position = float4(clipPos, 0.0, 1.0);
    out.color = in.color;

    return out;
}

// SDF-based Rounded Clip Support

struct SdfClipRect {
    float boundsX, boundsY, boundsW, boundsH;
    float cornerRadius;
    float _pad1, _pad2, _pad3;
};

struct ClipUniforms {
    uint clipCount;
    uint _pad1, _pad2, _pad3;
    SdfClipRect clips[8];
};

float sdRoundedRectClip(float2 p, float2 center, float2 halfSize, float radius) {
    float2 d = abs(p - center) - halfSize + radius;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;
}

float computeClipAlpha(float2 pixelPos, constant ClipUniforms& clipData) {
    float alpha = 1.0;
    for (uint i = 0; i < clipData.clipCount && i < 8; i++) {
        float2 center = float2(clipData.clips[i].boundsX + clipData.clips[i].boundsW * 0.5,
                               clipData.clips[i].boundsY + clipData.clips[i].boundsH * 0.5);
        float2 halfSize = float2(clipData.clips[i].boundsW * 0.5, clipData.clips[i].boundsH * 0.5);
        float dist = sdRoundedRectClip(pixelPos, center, halfSize, clipData.clips[i].cornerRadius);
        alpha = min(alpha, smoothstep(0.75, -0.75, dist));
    }
    return alpha;
}

// Fragment Shader

fragment float4 fragmentShader(VertexOut in [[stage_in]],
                                constant ClipUniforms& clipData [[buffer(2)]]) {
    float4 color = in.color;
    if (clipData.clipCount > 0) {
        color.a *= computeClipAlpha(in.position.xy, clipData);
    }
    return color;
}

// Textured Vertex Structures (for text rendering)

struct TexturedVertexIn {
    float2 position [[attribute(0)]];
    float2 texCoord [[attribute(1)]];
    float4 color [[attribute(2)]];
};

struct TexturedVertexOut {
    float4 position [[position]];
    float2 texCoord;
    float4 color;
};

// Textured Vertex Shader

vertex TexturedVertexOut texturedVertexShader(TexturedVertexIn in [[stage_in]],
                                               constant Uniforms& uniforms [[buffer(1)]]) {
    TexturedVertexOut out;

    float2 pixelPos = in.position;
    float2 clipPos = (pixelPos / uniforms.viewportSize) * 2.0 - 1.0;
    clipPos.y = -clipPos.y;

    out.position = float4(clipPos, 0.0, 1.0);
    out.texCoord = in.texCoord;
    out.color = in.color;

    return out;
}

// Textured Fragment Shader

fragment float4 texturedFragmentShader(TexturedVertexOut in [[stage_in]],
                                        texture2d<float> tex [[texture(0)]]) {
    constexpr sampler texSampler(mag_filter::linear, min_filter::linear);
    float4 texColor = tex.sample(texSampler, in.texCoord);

    // DEBUG: Show red where text should be (alpha > 0)
    if (texColor.a > 0.01) {
        return float4(1.0, 0.0, 0.0, 1.0);
    }
    return float4(0.0);
}

// Grayscale Text Fragment Shader (for CoreText rendered text)

fragment float4 grayscaleTextFragmentShader(TexturedVertexOut in [[stage_in]],
                                             texture2d<float> tex [[texture(0)]]) {
    constexpr sampler texSampler(mag_filter::linear, min_filter::linear);
    float4 texColor = tex.sample(texSampler, in.texCoord);

    // Use red channel as alpha (grayscale texture)
    return float4(in.color.rgb, in.color.a * texColor.r);
}
