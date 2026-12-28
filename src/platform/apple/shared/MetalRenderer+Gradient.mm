// The gradient generator, split out of MetalRenderer.mm (#190): the
// `generateGradient` compute kernel and GenerateGradientTexture, which runs
// it. Its CPU twin is core/renderer/GradientRamp.h and its D3D11 twin
// platform/windows/D2DRenderer+Gradient.cpp.

#import "platform/apple/shared/MetalRenderer.h"
#import "platform/apple/shared/MetalRendererInternal.h"
#import <Metal/Metal.h>
#include <algorithm>

namespace magerie {

// Appended to the unified compute library (CompileComputePipelines), after
// its prelude: magerieDither8 comes from there.
const char* const kGradientKernelMSL = R"(
// Multi-stop gradient (#575). stopColor[i] is straight rgba,
// stopPos[i].x its position in 0..1 (sorted). Up to 16 stops;
// noDither = every stop identical (a solid fill), or a 32F output with no
// 8-bit store to dither for (Bit Depth 32) -> skip dither.
constant constexpr int kMaxGradientStops = 16;
struct GradientParams {
    float angle;
    float centerX;
    float centerY;
    int gradientType;
    int width;
    int height;
    int stopCount;
    int noDither;
    // User-space mode (#125): a Canvas 2D gradient's geometry
    // (GradientGeometry in GradientRamp.h). geom0/geom1 hold its
    // p[0..3] / p[4..5]; toUser0/toUser1 the rows (a, c, e) and
    // (b, d, f) mapping a pixel into user space. originX/Y (#794):
    // the canvas pixel this texture's (0, 0) stands for.
    int userSpace;
    int originX;
    int originY;
    int pad2;
    float4 geom0;
    float4 geom1;
    float4 toUser0;
    float4 toUser1;
    float4 stopColor[kMaxGradientStops];
    float4 stopPos[kMaxGradientStops];
};

// Twin of GradientGeometryT (GradientRamp.h): false where the
// gradient paints nothing.
static bool gradientUserT(constant GradientParams& params, float2 px, thread float& t) {
    float2 u = float2(dot(params.toUser0.xyz, float3(px, 1.0)),
                      dot(params.toUser1.xyz, float3(px, 1.0)));
    float4 g0 = params.geom0;
    float4 g1 = params.geom1;
    if (params.gradientType == 0) {
        float2 d = g0.zw - g0.xy;
        float dd = dot(d, d);
        if (dd == 0.0) return false;
        t = dot(u - g0.xy, d) / dd;
        return true;
    }
    if (params.gradientType == 1) {
        // The largest omega whose circle passes through the point
        // with a radius >= 0: a omega^2 - 2 b omega + c = 0.
        float r0 = g0.z;
        float2 cd = float2(g0.w, g1.x) - g0.xy;
        float dr = g1.y - r0;
        if (cd.x == 0.0 && cd.y == 0.0 && dr == 0.0) return false;
        float2 pd = u - g0.xy;
        float a = dot(cd, cd) - dr * dr;
        float b = dot(pd, cd) + r0 * dr;
        float c = dot(pd, pd) - r0 * r0;
        float w = 0.0;
        if (abs(a) < 1e-6) {
            if (abs(b) < 1e-6) return false;
            w = c / (2.0 * b);
            if (r0 + w * dr < 0.0) return false;
        } else {
            float disc = b * b - a * c;
            if (disc < 0.0) return false;
            float sq = sqrt(disc);
            float w1 = (b + sq) / a;
            float w2 = (b - sq) / a;
            float hi = max(w1, w2);
            float lo = min(w1, w2);
            if (r0 + hi * dr >= 0.0) w = hi;
            else if (r0 + lo * dr >= 0.0) w = lo;
            else return false;
        }
        t = w;
        return true;
    }
    float ta = (atan2(u.y - g0.y, u.x - g0.x) - g0.z) / 6.28318530718;
    t = ta - floor(ta);
    return true;
}

kernel void generateGradient(
    texture2d<float, access::write> output [[texture(0)]],
    constant GradientParams& params [[buffer(0)]],
    uint2 gid [[thread_position_in_grid]]
) {
    if (gid.x >= uint(params.width) || gid.y >= uint(params.height)) return;
    // The canvas pixel (#794): integer, so a window at an origin maps and
    // dithers exactly as the full texture does there.
    uint2 canvasPx = uint2(int2(gid) + int2(params.originX, params.originY));

    // Pixel CENTRE (#575). Without the +0.5 the ramp is biased
    // half a texel and t never reaches 1.0 - the last column tops
    // out at (w-1)/w, so the end stop is never actually reached and
    // a narrow gradient is asymmetric. Every sibling kernel in this
    // file already samples at centres; this one was the outlier.
    float2 uv = (float2(gid) + 0.5) / float2(params.width, params.height);
    float t = 0.0;

    if (params.userSpace != 0) {
        if (!gradientUserT(params, float2(canvasPx) + 0.5, t)) {
            output.write(float4(0.0), gid);
            return;
        }
    } else if (params.gradientType == 0) {
        float c = cos(params.angle);
        float s = sin(params.angle);
        float2 center = float2(0.5, 0.5);
        float2 p = uv - center;
        float rotatedX = p.x * c + p.y * s;
        t = rotatedX + 0.5;
    } else if (params.gradientType == 1) {
        float2 center = float2(params.centerX, params.centerY);
        float dist = length(uv - center);
        t = clamp(dist * 2.0, 0.0, 1.0);
    } else {
        float2 center = float2(params.centerX, params.centerY);
        float2 d = uv - center;
        float a = atan2(d.y, d.x);
        t = (a + 3.14159265359) / (2.0 * 3.14159265359);
        t = fract(t + params.angle / (2.0 * 3.14159265359));
    }

    t = clamp(t, 0.0, 1.0);

    // Interpolate in PREMULTIPLIED space (#578). Mixing straight
    // (unpremultiplied) colours drags RGB toward the end stop's
    // colour as its alpha falls, so the standard `#fff ->
    // transparent` highlight - where `transparent` is CSS's
    // rgba(0,0,0,0) - dipped ~16 levels DARKER than the backdrop
    // before disappearing. Browsers premultiply for exactly this
    // reason. Output is premultiplied anyway, so this is also one
    // multiply cheaper than the old straight-then-premultiply.
    // Multi-stop interpolation (#575), in PREMULTIPLIED space
    // (#578): mixing straight colours drags RGB toward a stop's
    // colour as its alpha falls, so a `#fff -> transparent` fade
    // dips darker before vanishing. Premultiply each stop, then
    // lerp the bracketing pair by the position window.
    auto premul = [](float4 c) { return float4(c.rgb * c.a, c.a); };
    int sc = params.stopCount;
    float4 grad = premul(params.stopColor[0]);
    if (sc >= 2) {
        if (t <= params.stopPos[0].x) {
            grad = premul(params.stopColor[0]);
        } else if (t >= params.stopPos[sc - 1].x) {
            grad = premul(params.stopColor[sc - 1]);
        } else {
            for (int i = 0; i < sc - 1; i++) {
                float p0 = params.stopPos[i].x;
                float p1 = params.stopPos[i + 1].x;
                if (t >= p0 && t <= p1) {
                    float range = p1 - p0;
                    float tt = range > 0.0 ? (t - p0) / range : 0.0;
                    grad = mix(premul(params.stopColor[i]),
                               premul(params.stopColor[i + 1]), tt);
                    break;
                }
            }
        }
    }
    // Dither before the 8-bit store (#574). This write IS the
    // quantization boundary, and a gradient is the worst case:
    // a shallow ramp lands in flat bands with a hard step between.
    // Output is PREMULTIPLIED, so the dithered RGB is clamped back
    // to alpha (a fully transparent pixel must not round up to a
    // stray rgb=1/255). A CONSTANT field (noDither: every stop the
    // same, e.g. solidColor) has no bands, so dithering it is pure
    // harm - a Levels histogram of a solid fill must land in one bin.
    float3 gradOut = params.noDither != 0 ? grad.rgb
                            : min(magerieDither8(grad.rgb, canvasPx), grad.a);
    output.write(float4(gradOut, grad.a), gid);
}
)";

void* MetalRenderer::GenerateGradientTexture(int width, int height, int gradientType,
                                             float angle, float centerX, float centerY,
                                             const float* stops, int stopCount,
                                             const GradientGeometry* geometry,
                                             bool float32) {
    @autoreleasepool {
        id<MTLDevice> device = (__bridge id<MTLDevice>)_device;
        id<MTLCommandQueue> commandQueue = (__bridge id<MTLCommandQueue>)_commandQueue;
        if (!device || !commandQueue || width <= 0 || height <= 0) return nullptr;

        // Create compute pipeline lazily
        // Create output texture
        MTLTextureDescriptor* desc = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:(float32 ? MTLPixelFormatRGBA32Float : MTLPixelFormatRGBA8Unorm)
            width:(NSUInteger)width
            height:(NSUInteger)height
            mipmapped:NO];
        desc.usage = MTLTextureUsageShaderRead | MTLTextureUsageShaderWrite;

        id<MTLTexture> outputTexture = [device newTextureWithDescriptor:desc];
        if (!outputTexture) {
            NSLog(@"Failed to create gradient output texture");
            return nullptr;
        }

        // Create parameter buffer
        // Twin of the kernel's GradientParams (kMaxGradientStops = 16). stops
        // is a flat [pos, r, g, b, a] x stopCount, straight (un-premultiplied).
        constexpr int kMaxStops = 16;
        struct GradientParams {
            float angle;
            float centerX;
            float centerY;
            int gradientType;
            int width;
            int height;
            int stopCount;
            int noDither;
            int userSpace;
            int originX;
            int originY;
            int pad;
            float geom0[4];
            float geom1[4];
            float toUser0[4];  // a, c, e
            float toUser1[4];  // b, d, f
            float stopColor[kMaxStops][4];  // twin of the kernel's float4[16]
            float stopPos[kMaxStops][4];    // position in [0]
        };

        int n = std::max(1, std::min(kMaxStops, stopCount));
        GradientParams params = {};
        params.angle = angle;
        params.centerX = centerX;
        params.centerY = centerY;
        params.gradientType = gradientType;
        params.width = width;
        params.height = height;
        params.stopCount = n;
        if (geometry) {
            const float* p = geometry->p;
            const float* m = geometry->toUser;
            params.userSpace = 1;
            params.originX = geometry->origin[0];
            params.originY = geometry->origin[1];
            params.geom0[0] = p[0]; params.geom0[1] = p[1]; params.geom0[2] = p[2]; params.geom0[3] = p[3];
            params.geom1[0] = p[4]; params.geom1[1] = p[5];
            params.toUser0[0] = m[0]; params.toUser0[1] = m[2]; params.toUser0[2] = m[4];
            params.toUser1[0] = m[1]; params.toUser1[1] = m[3]; params.toUser1[2] = m[5];
        }
        bool flat = true;
        for (int i = 0; i < kMaxStops; i++) {
            int j = std::min(i, n - 1);
            const float* s = stops + j * 5;
            params.stopPos[i][0] = s[0];
            params.stopColor[i][0] = s[1]; params.stopColor[i][1] = s[2];
            params.stopColor[i][2] = s[3]; params.stopColor[i][3] = s[4];
            if (i > 0 && i < n) {
                const float* p = stops + (i - 1) * 5;
                if (s[1] != p[1] || s[2] != p[2] || s[3] != p[3] || s[4] != p[4]) flat = false;
            }
        }
        // Dither belongs to an 8-bit store (#574): a 32F output keeps the ramp.
        params.noDither = (flat || float32) ? 1 : 0;

        // Execute compute shader
        void* batch = CurrentComputeBatch();
        const bool batchMode = (batch != nullptr);
        id<MTLCommandBuffer> cmdBuffer = batchMode
            ? (__bridge id<MTLCommandBuffer>)batch
            : [commandQueue commandBuffer];
        MetalComputePass pass(cmdBuffer, *_kernels);
        id<MTLComputeCommandEncoder> encoder = pass.encoder;

        id<MTLComputePipelineState> pipeline = (__bridge id<MTLComputePipelineState>)_gradientComputePipeline;
        pass.Pipeline(pipeline);
        [encoder setTexture:outputTexture atIndex:0];
        pass.Bytes(&params, sizeof(params), 0);

        MTLSize threadGroupSize = MTLSizeMake(16, 16, 1);
        MTLSize threadGroups = MTLSizeMake(
            (width + threadGroupSize.width - 1) / threadGroupSize.width,
            (height + threadGroupSize.height - 1) / threadGroupSize.height,
            1
        );

        pass.Dispatch(threadGroups, threadGroupSize);
        [encoder endEncoding];

        if (!batchMode) { [cmdBuffer commit]; [cmdBuffer waitUntilCompleted]; }

        return (__bridge_retained void*)outputTexture;
    }
}

} // namespace magerie
